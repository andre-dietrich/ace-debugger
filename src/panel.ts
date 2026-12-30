import type { DebugController } from './controller'
import { element } from './dom'
import { format, type Labels } from './labels'
import { markChanged, type VariableRow } from './tree'
import type { Capabilities, Scope, StackFrame, StoppedInfo, Variable } from './types'

type Options = {
  container: HTMLElement
  controller: DebugController
  labels: Labels
  capabilities: Capabilities | undefined
  /** without the call stack */
  simple?: boolean
  /** called after every stop, as soon as the open variables are there */
  onValues?: (changed: VariableRow[]) => void
}

type Watch = { expression: string; row: HTMLElement; value: HTMLElement }

/** Call stack, variables and watches of the position where the program has stopped. */
export class Panel {
  readonly element: HTMLElement
  private stack: HTMLElement
  private tree: HTMLElement
  private watchList = element('ul')
  private watches: Watch[] = []

  private info: StoppedInfo | null = null
  /** false while the program runs and after its end: the values are old then */
  private isLive = false
  private scopes: Scope[] = []
  private expanded = new Set<string>()
  private previous = new Map<string, string>()
  private current = new Map<string, string>()
  private loaded = new Map<number, Promise<Variable[]>>()
  private renders = 0
  private changed: VariableRow[] = []
  private evaluations = 0
  private unsubscribe: (() => void)[]

  constructor(private options: Options) {
    const { container, controller, labels, capabilities, simple } = options
    this.stack = element('ul', { role: 'listbox', 'aria-label': labels.callStack })
    this.tree = element('ul', { role: 'tree', 'aria-label': labels.variables })
    this.element = element('div', { class: 'acedbg-panel' }, this.section(labels.variables, this.tree))
    if (!simple) this.element.append(this.section(labels.callStack, this.stack))
    if (capabilities?.supportsEvaluate)
      this.element.append(this.section(labels.watch, this.watchList, this.createWatchForm(), 'acedbg-section--wide'))
    container.append(this.element)

    // the page may use the same keys, LiaScript switches slides with the arrows
    this.element.addEventListener('keydown', event => event.stopPropagation())
    this.stack.addEventListener('keydown', this.onStackKey)
    this.tree.addEventListener('keydown', this.onTreeKey)

    this.unsubscribe = [
      controller.events.on('stopped', info => this.onStopped(info)),
      controller.events.on('frameSelected', ({ scopes }) => {
        this.scopes = scopes
        this.renderStack()
        void this.renderTree()
        void this.evaluateAll()
      }),
      controller.events.on('resumeFailed', () => this.setLive(true)),
      controller.events.on('stateChange', state => {
        if (state === 'starting') {
          this.previous.clear()
          this.current.clear()
        }
        if (state !== 'stopped') this.setLive(false)
        if (state === 'terminated') this.tree.setAttribute('aria-disabled', 'true')
      }),
    ]
  }

  destroy(): void {
    this.renders++
    this.evaluations++
    for (const off of this.unsubscribe) off()
    this.element.remove()
  }

  private section(title: string, ...parts: (HTMLElement | string)[]) {
    const children = parts.filter((part): part is HTMLElement => typeof part !== 'string')
    const extra = parts.find((part): part is string => typeof part === 'string') ?? ''
    return element('section', { class: `acedbg-section ${extra}`.trim() }, element('h3', {}, title), ...children)
  }

  private setLive(isLive: boolean): void {
    this.isLive = isLive
    this.element.classList.toggle('acedbg-panel--stale', !isLive)
  }

  private onStopped(info: StoppedInfo): void {
    this.info = info
    this.scopes = info.scopes
    this.loaded.clear()
    for (const [key, value] of this.current) this.previous.set(key, value)
    this.current.clear()
    this.tree.removeAttribute('aria-disabled')
    this.setLive(true)
    info.scopes.forEach((scope, i) => {
      const isLocal = scope.presentationHint === 'locals' || scope.presentationHint === 'arguments'
      if ((i === 0 || isLocal) && !scope.expensive) this.expanded.add(this.scopeKey(scope))
    })
    this.renderStack()
    const { renders } = this
    void this.renderTree().then(() => {
      if (this.isLive && this.renders === renders + 1) this.options.onValues?.(this.changed)
    })
    void this.evaluateAll()
  }

  // ---- call stack ----

  private renderStack(): void {
    const { controller, labels } = this.options
    const hadFocus = this.stack.contains(document.activeElement)
    const options = controller.frames.map((frame: StackFrame) => {
      const isSelected = frame.id === controller.selectedFrameId
      const isOther = frame.source !== undefined
      const name = isOther ? format(labels.otherSource, { name: frame.name, source: frame.source! }) : frame.name
      const option = element(
        'li',
        {
          role: 'option',
          class: 'acedbg-frame' + (isOther ? ' acedbg-frame--other' : ''),
          'aria-selected': String(isSelected),
          tabindex: isSelected ? '0' : '-1',
        },
        `${name} `,
        element('span', { class: 'acedbg-line' }, String(frame.line))
      )
      option.addEventListener('click', () => this.isLive && void controller.selectFrame(frame.id))
      return option
    })
    this.stack.replaceChildren(...options)
    if (hadFocus) options.find(o => o.tabIndex === 0)?.focus()
  }

  private onStackKey = (event: KeyboardEvent) => {
    const options = [...this.stack.children] as HTMLElement[]
    const target = event.target as HTMLElement
    if (event.key === 'ArrowDown') options[options.indexOf(target) + 1]?.focus()
    else if (event.key === 'ArrowUp') options[options.indexOf(target) - 1]?.focus()
    else if (event.key === 'Enter' || event.key === ' ') target.click()
    else return
    event.preventDefault()
  }

  // ---- variables ----

  /** Unique per call: a recursive function has the same name on every level. */
  private scopeKey(scope: Scope): string {
    const { frames, selectedFrameId } = this.options.controller
    const index = frames.findIndex(({ id }) => id === selectedFrameId)
    return `${frames.length - index}:${frames[index]?.name ?? ''}/${scope.name}`
  }

  // the old tree stays until all values are there, so nothing flickers
  private async renderTree(): Promise<void> {
    const render = ++this.renders
    this.changed = []
    const items = await Promise.all(
      this.scopes.map(scope =>
        this.createItem(this.scopeKey(scope), scope.variablesReference, [
          element('span', { class: 'acedbg-name acedbg-scope' }, scope.name),
        ])
      )
    )
    if (render !== this.renders) return

    const focused = this.tree.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.key
      : undefined
    this.tree.replaceChildren(...items)
    const all = this.treeItems()
    const active = all.find(item => item.dataset.key === focused) ?? all[0]
    if (active) active.tabIndex = 0
    if (focused !== undefined) active?.focus()
  }

  private async createItem(key: string, reference: number, content: (Node | string)[]): Promise<HTMLElement> {
    const row = element('div', { class: 'acedbg-row' }, ...content)
    const item = element('li', { role: 'treeitem', class: 'acedbg-treeitem', tabindex: '-1', 'data-key': key }, row)
    item.setAttribute('aria-label', row.textContent!)
    if (!reference) return item

    const isExpanded = this.expanded.has(key)
    item.setAttribute('aria-expanded', String(isExpanded))
    row.addEventListener('click', () => this.toggle(key))
    if (isExpanded) item.append(element('ul', { role: 'group' }, ...(await this.createChildren(key, reference))))
    return item
  }

  private async createChildren(prefix: string, reference: number): Promise<HTMLElement[]> {
    const { labels } = this.options
    try {
      const variables = await this.load(reference)
      if (!variables.length) return [element('li', { role: 'none', class: 'acedbg-row' }, labels.noVariables)]
      return await Promise.all(
        markChanged(this.previous, this.current, prefix, variables).map(async variable => {
          const { key, name, type, value, changed, previous } = variable
          const item = await this.createItem(key, variable.variablesReference, [
            element('span', { class: 'acedbg-name' }, name),
            ' ',
            element('span', { class: 'acedbg-value' }, value),
            // the old value tells the change without the color
            ...(changed ? [' ', element('span', { class: 'acedbg-previous' }, format(labels.wasValue, { value: previous! }))] : []),
            ...(type ? [' ', element('span', { class: 'acedbg-type' }, type)] : []),
          ])
          if (changed) {
            this.changed.push(variable)
            item.classList.add('acedbg-changed')
            item.setAttribute('aria-description', labels.changed)
          }
          return item
        })
      )
    } catch (error) {
      return [element('li', { role: 'none', class: 'acedbg-row' }, messageOf(error))]
    }
  }

  // opening one variable must not ask for all others again
  private load(reference: number): Promise<Variable[]> {
    let children = this.loaded.get(reference)
    if (!children) this.loaded.set(reference, (children = this.info!.variables(reference)))
    return children
  }

  private toggle(key: string): void {
    if (!this.isLive) return
    if (!this.expanded.delete(key)) this.expanded.add(key)
    const item = this.treeItems().find(i => i.dataset.key === key)
    if (item) this.focusItem(item)
    void this.renderTree()
  }

  private treeItems(): HTMLElement[] {
    return [...this.tree.querySelectorAll<HTMLElement>('[role=treeitem]')]
  }

  private focusItem(item: HTMLElement): void {
    for (const other of this.treeItems()) other.tabIndex = -1
    item.tabIndex = 0
    item.focus()
  }

  private onTreeKey = (event: KeyboardEvent) => {
    const items = this.treeItems()
    const item = event.target as HTMLElement
    const expanded = item.getAttribute('aria-expanded')
    const move = (offset: number) => {
      const next = items[items.indexOf(item) + offset]
      if (next) this.focusItem(next)
    }

    switch (event.key) {
      case 'ArrowDown':
        move(1)
        break
      case 'ArrowUp':
        move(-1)
        break
      case 'ArrowRight':
        if (expanded === 'false') this.toggle(item.dataset.key!)
        else if (expanded === 'true') move(1)
        break
      case 'ArrowLeft': {
        const parent = item.parentElement!.closest<HTMLElement>('[role=treeitem]')
        if (expanded === 'true') this.toggle(item.dataset.key!)
        else if (parent) this.focusItem(parent)
        break
      }
      case 'Enter':
      case ' ':
        if (expanded !== null) this.toggle(item.dataset.key!)
        break
      default:
        return
    }
    event.preventDefault()
  }

  // ---- watches ----

  private createWatchForm(): HTMLElement {
    const { labels } = this.options
    const input = element('input', {
      class: 'acedbg-watch-input',
      type: 'text',
      placeholder: labels.watchPlaceholder,
      'aria-label': labels.addWatch,
      autocomplete: 'off',
      spellcheck: 'false',
    })
    const form = element('form', {}, input)
    form.addEventListener('submit', event => {
      event.preventDefault()
      const expression = input.value.trim()
      if (expression) this.addWatch(expression)
      input.value = ''
    })
    return form
  }

  private addWatch(expression: string): void {
    const value = element('span', { class: 'acedbg-value' })
    const remove = element(
      'button',
      {
        type: 'button',
        class: 'acedbg-btn',
        'aria-label': format(this.options.labels.removeWatch, { expression }),
      },
      '×'
    )
    const row = element('li', { class: 'acedbg-watch' }, element('span', { class: 'acedbg-name' }, expression), value, remove)
    const watch = { expression, row, value }
    remove.addEventListener('click', () => {
      this.watches = this.watches.filter(w => w !== watch)
      row.remove()
    })
    this.watches.push(watch)
    this.watchList.append(row)
    void this.evaluate(watch, this.evaluations)
  }

  private async evaluateAll(): Promise<void> {
    const evaluation = ++this.evaluations
    await Promise.all(this.watches.map(watch => this.evaluate(watch, evaluation)))
  }

  private async evaluate({ expression, value }: Watch, evaluation: number): Promise<void> {
    if (!this.isLive) return
    const text = await this.options.controller.evaluate(expression).then(({ result }) => result, messageOf)
    if (evaluation === this.evaluations) value.textContent = text
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
