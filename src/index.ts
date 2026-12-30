import { getRange, resolveAce } from './ace'
import type { AceEditorLike, RangeCtor } from './ace-types'
import { announceSession, stoppedText, unusualReason, watchCursor } from './announcements'
import { Announcer } from './announcer'
import { BreakpointStore } from './breakpoints'
import { findAction, registerCommands, resolveKeys } from './commands'
import { DebugController } from './controller'
import { element } from './dom'
import { DEFAULT_LABELS, format, type Labels } from './labels'
import { CurrentLineMarker } from './marker'
import { Panel } from './panel'
import { injectStyles, removeStyles } from './style'
import { Toolbar } from './toolbar'
import type { VariableRow } from './tree'
import type { DebugAdapter, KeyMap, OutputEvent, SessionState, StoppedInfo } from './types'

export * from './types'
export type { AceEditorLike } from './ace-types'
export { DEFAULT_LABELS, type Labels } from './labels'

/** The parts around the editors, they can be recreated on other editors with `attach`. */
export type ViewOptions = {
  /** element for stack and variables, default: a new element below the first editor */
  panelContainer?: HTMLElement
  /** element for the buttons, default: they float in the upper right corner of the first editor */
  toolbarContainer?: HTMLElement
  panel?: boolean
  toolbar?: boolean
  /** false: no keys, or other keys than the default ones */
  keyboard?: boolean | Partial<KeyMap>
  /** for beginners: no steps into and out of functions, no call stack */
  simple?: boolean
}

export type AttachOptions = ViewOptions & {
  /** runs the program */
  adapter: DebugAdapter
  /** the ace module, default: the global `ace` */
  ace?: unknown
  /** the names of the files in the editors, in their order; the adapter calls them so. Default: one file without a name */
  files?: string[]
  labels?: Partial<Labels>
  onOutput?: (event: OutputEvent) => void
  onStateChange?: (state: SessionState) => void
}

export type HandleEvents = {
  stateChange: SessionState
  /** 1-based lines of the first file */
  breakpointsChange: number[]
  stopped: StoppedInfo
  output: OutputEvent
}

export type DebuggerHandle = {
  start(): Promise<void>
  stop(): Promise<void>
  continue(): Promise<void>
  next(): Promise<void>
  stepIn(): Promise<void>
  stepOut(): Promise<void>
  pause(): Promise<void>
  readonly state: SessionState
  /** 1-based lines of the first file */
  breakpoints: number[]
  /** 1-based lines */
  breakpointsOf(file: number): number[]
  /** default: the line of the cursor in the first file */
  toggleBreakpoint(line?: number, file?: number): void
  selectFrame(frameId: number): Promise<void>
  on<K extends keyof HandleEvents>(event: K, listener: (payload: HandleEvents[K]) => void): () => void
  /** Removes everything from the editor of a file, default: from all. The program goes on, `start` needs the editors again. */
  detach(file?: number): void
  /** Shows a file (default: the first) in an editor, a stopped program is announced again. Default options: the last ones. */
  attach(editor: AceEditorLike, options?: ViewOptions & { file?: number }): void
  /** removes everything and ends the session */
  destroy(): void
}

let attached = 0

export function attachDebugger(editors: AceEditorLike | AceEditorLike[], options: AttachOptions): DebuggerHandle {
  const Range = getRange(resolveAce(options.ace))
  const { adapter, files, onOutput, onStateChange } = options
  const labels: Labels = { ...DEFAULT_LABELS, ...options.labels }
  const controller = new DebugController({ adapter, labels, files })
  if (onOutput) controller.events.on('output', onOutput)
  if (onStateChange) controller.events.on('stateChange', onStateChange)

  let view: ViewOptions = options
  let shared: Shared | null = null
  const mounted = new Map<number, () => void>()
  let isDestroyed = false
  const detach = (file?: number) => {
    for (const [index, unmount] of [...mounted]) {
      if (file !== undefined && index !== file) continue
      unmount()
      mounted.delete(index)
    }
    if (!mounted.size) {
      shared?.unmount()
      shared = null
    }
  }

  const handle: DebuggerHandle = {
    start: () => controller.start(),
    stop: () => controller.stop(),
    pause: () => controller.pause(),
    continue: controller.continue,
    next: controller.next,
    stepIn: controller.stepIn,
    stepOut: controller.stepOut,
    get state() {
      return controller.state
    },
    get breakpoints() {
      return controller.breakpoints
    },
    set breakpoints(lines) {
      controller.breakpoints = lines
    },
    breakpointsOf: file => controller.breakpointsOf(file),
    toggleBreakpoint: (line, file) => controller.toggleBreakpoint(line, file),
    selectFrame: id => controller.selectFrame(id),
    on: (event, listener) => controller.events.on(event, listener as any),
    detach,
    attach(editor, { file = 0, ...options } = view) {
      if (isDestroyed) return
      detach(file)
      view = options
      // the first editor carries toolbar, panel and the live region
      shared ??= mountShared({ editor, controller, adapter, labels, options })
      mounted.set(file, mountEditor({ editor, file, Range, controller, labels, options, announcer: shared.announcer }))
    },
    destroy() {
      detach()
      isDestroyed = true
      controller.destroy()
    },
  }
  ;[editors].flat().forEach((editor, file) => handle.attach(editor, { ...options, file }))
  return handle
}

type Shared = { announcer: Announcer; unmount: () => void }

/** The keys do what the buttons do; like in other debuggers, the same key starts the program. */
function keyActions(controller: DebugController, file: number): Record<keyof KeyMap, () => void> {
  return {
    continue: () => (controller.state === 'idle' || controller.state === 'terminated' ? controller.start() : controller.continue()),
    next: controller.next,
    stepIn: controller.stepIn,
    stepOut: controller.stepOut,
    stop: () => controller.stop(),
    pause: () => controller.pause(),
    toggleBreakpoint: () => controller.toggleBreakpoint(undefined, file),
  }
}

type SharedOptions = {
  editor: AceEditorLike
  controller: DebugController
  adapter: DebugAdapter
  labels: Labels
  options: ViewOptions
}

/** Builds the parts of the session that exist once, around the first editor. */
function mountShared({ editor, controller, adapter, labels, options }: SharedOptions): Shared {
  const { panelContainer, toolbarContainer, simple } = options
  const keys = resolveKeys(options.keyboard)
  const cleanup: (() => void)[] = []

  if (attached++ === 0) injectStyles()
  cleanup.push(() => --attached === 0 && removeStyles())

  const themed: HTMLElement[] = []

  const announcer = new Announcer(editor.container)
  const announcements = announceSession({ controller, announcer, labels, hasValues: options.panel !== false })
  cleanup.push(() => {
    announcements.destroy()
    announcer.destroy()
  })

  let toolbar: Toolbar | undefined
  if (options.toolbar !== false) {
    toolbar = new Toolbar({
      container: toolbarContainer ?? editor.container,
      overlay: !toolbarContainer,
      labels,
      keys,
      capabilities: adapter.capabilities,
      simple,
      actions: {
        start: () => controller.start(),
        stop: () => controller.stop(),
        pause: () => controller.pause(),
        continue: controller.continue,
        next: controller.next,
        stepIn: controller.stepIn,
        stepOut: controller.stepOut,
      },
    })
    themed.push(toolbar.element)
    cleanup.push(() => toolbar!.destroy())

    const texts: Record<Exclude<SessionState, 'stopped'>, string> = {
      idle: labels.idle,
      starting: labels.starting,
      running: labels.running,
      terminated: labels.finished,
    }
    toolbar.setState(controller.state)
    if (controller.state !== 'stopped') toolbar.setStatus(texts[controller.state])
    cleanup.push(
      controller.events.on('stateChange', state => {
        toolbar!.setState(state)
        if (state !== 'stopped') toolbar!.setStatus(texts[state])
      }),
      controller.events.on('stopped', info => {
        const reason = unusualReason(info)
        toolbar!.setStatus(stoppedText(info, labels) + (reason && `: ${reason}`))
      }),
      controller.events.on('error', text => toolbar!.setStatus(text))
    )
  }

  /** "Changed: i 2 → 3, s 1 → 3" below the status */
  const changesText = (changed: VariableRow[]) => {
    if (!changed.length) return ''
    const values = changed.slice(0, 5).map(({ name, previous, value }) => format(labels.changedValue, { name, before: previous!, value }))
    if (changed.length > 5) values.push('…')
    return format(labels.announceChanged, { values: values.join(', ') })
  }

  if (options.panel !== false) {
    let container = panelContainer
    if (!container) {
      const host = element('div', { class: 'acedbg-panel-host' })
      editor.container.insertAdjacentElement('afterend', host)
      cleanup.push(() => host.remove())
      container = host
    }
    const panel = new Panel({
      container,
      controller,
      labels,
      capabilities: adapter.capabilities,
      simple,
      onValues: changed => {
        announcements.onValues(changed)
        toolbar?.setChanges(changesText(changed))
      },
    })
    const { fontFamily, fontSize } = getComputedStyle(editor.container)
    Object.assign(panel.element.style, { fontFamily, fontSize })
    themed.push(panel.element)
    cleanup.push(() => panel.destroy())
  }

  if (themed.length) {
    const applyTheme = () => {
      const isDark = editor.container.classList.contains('ace_dark')
      for (const part of themed) part.classList.toggle('acedbg-dark', isDark)
    }
    applyTheme()
    const observer = new MutationObserver(applyTheme)
    observer.observe(editor.container, { attributes: true, attributeFilter: ['class'] })
    cleanup.push(() => observer.disconnect())
  }

  if (keys) {
    // the commands of Ace work in the editors only
    const actions = keyActions(controller, 0)
    for (const part of themed)
      part.addEventListener('keydown', event => {
        const action = findAction(keys, event)
        if (!action) return
        event.preventDefault()
        actions[action]()
      })
  }

  return {
    announcer,
    unmount() {
      for (const undo of cleanup.splice(0).reverse()) undo()
    },
  }
}

type EditorOptions = {
  editor: AceEditorLike
  file: number
  Range: RangeCtor
  controller: DebugController
  labels: Labels
  options: ViewOptions
  announcer: Announcer
}

/** Builds the parts in the editor of one file, returns the function that removes them. */
function mountEditor({ editor, file, Range, controller, labels, options, announcer }: EditorOptions): () => void {
  const keys = resolveKeys(options.keyboard)
  const cleanup: (() => void)[] = []

  const store = new BreakpointStore(editor)
  const marker = new CurrentLineMarker(editor, Range)
  cleanup.push(() => {
    controller.detachView(file)
    store.destroy()
    marker.destroy()
  })
  cleanup.push(watchCursor({ editor, file, controller, announcer, labels }))
  if (keys) cleanup.push(registerCommands(editor, keys, keyActions(controller, file)))

  // last, so that toolbar and panel hear a stopped program again
  controller.attachView({ editor, store, marker }, file)

  return () => {
    for (const undo of cleanup.splice(0).reverse()) undo()
  }
}
