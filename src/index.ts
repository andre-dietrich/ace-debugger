import { getRange, resolveAce } from './ace'
import type { AceEditorLike } from './ace-types'
import { announceSession, stoppedText, unusualReason } from './announcements'
import { Announcer } from './announcer'
import { BreakpointStore } from './breakpoints'
import { findAction, registerCommands, resolveKeys } from './commands'
import { DebugController } from './controller'
import { element } from './dom'
import { DEFAULT_LABELS, type Labels } from './labels'
import { CurrentLineMarker } from './marker'
import { Panel } from './panel'
import { injectStyles, removeStyles } from './style'
import { Toolbar } from './toolbar'
import type { DebugAdapter, KeyMap, OutputEvent, SessionState, StoppedInfo } from './types'

export * from './types'
export type { AceEditorLike } from './ace-types'
export { DEFAULT_LABELS, type Labels } from './labels'

export type AttachOptions = {
  /** runs the program */
  adapter: DebugAdapter
  /** the ace module, default: the global `ace` */
  ace?: unknown
  /** element for stack and variables, default: a new element below the editor */
  panelContainer?: HTMLElement
  /** element for the buttons, default: they float in the upper right corner of the editor */
  toolbarContainer?: HTMLElement
  panel?: boolean
  toolbar?: boolean
  /** false: no keys, or other keys than the default ones */
  keyboard?: boolean | Partial<KeyMap>
  labels?: Partial<Labels>
  onOutput?: (event: OutputEvent) => void
  onStateChange?: (state: SessionState) => void
}

export type HandleEvents = {
  stateChange: SessionState
  /** 1-based lines */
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
  /** 1-based lines */
  breakpoints: number[]
  /** default: the line of the cursor */
  toggleBreakpoint(line?: number): void
  selectFrame(frameId: number): Promise<void>
  on<K extends keyof HandleEvents>(event: K, listener: (payload: HandleEvents[K]) => void): () => void
  destroy(): void
}

let attached = 0

export function attachDebugger(editor: AceEditorLike, options: AttachOptions): DebuggerHandle {
  const Range = getRange(resolveAce(options.ace))
  const { adapter, panelContainer, toolbarContainer, onOutput, onStateChange } = options
  const labels: Labels = { ...DEFAULT_LABELS, ...options.labels }
  const keys = resolveKeys(options.keyboard)
  const cleanup: (() => void)[] = []

  if (attached++ === 0) injectStyles()
  cleanup.push(() => --attached === 0 && removeStyles())

  const store = new BreakpointStore(editor)
  const marker = new CurrentLineMarker(editor, Range)
  const controller = new DebugController({ editor, adapter, breakpoints: store, marker, labels })
  cleanup.push(() => {
    controller.destroy()
    store.destroy()
  })

  if (onOutput) controller.events.on('output', onOutput)
  if (onStateChange) controller.events.on('stateChange', onStateChange)

  const actions = {
    start: () => controller.start(),
    stop: () => controller.stop(),
    pause: () => controller.pause(),
    continue: controller.continue,
    next: controller.next,
    stepIn: controller.stepIn,
    stepOut: controller.stepOut,
  }
  const themed: HTMLElement[] = []

  const announcer = new Announcer(editor.container)
  const announcements = announceSession({ editor, controller, announcer, labels, hasValues: options.panel !== false })
  cleanup.push(() => {
    announcements.destroy()
    announcer.destroy()
  })

  if (options.toolbar !== false) {
    const toolbar = new Toolbar({
      container: toolbarContainer ?? editor.container,
      overlay: !toolbarContainer,
      labels,
      keys,
      capabilities: adapter.capabilities,
      actions,
    })
    themed.push(toolbar.element)
    cleanup.push(() => toolbar.destroy())

    const texts: Record<Exclude<SessionState, 'stopped'>, string> = {
      idle: labels.idle,
      starting: labels.starting,
      running: labels.running,
      terminated: labels.finished,
    }
    toolbar.setStatus(texts.idle)
    controller.events.on('stateChange', state => {
      toolbar.setState(state)
      if (state !== 'stopped') toolbar.setStatus(texts[state])
    })
    controller.events.on('stopped', info => {
      const reason = unusualReason(info)
      toolbar.setStatus(stoppedText(info, labels) + (reason && `: ${reason}`))
    })
    controller.events.on('error', text => toolbar.setStatus(text))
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
      onValues: announcements.onValues,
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
    const keyActions: Record<keyof KeyMap, () => void> = {
      ...actions,
      // like in other debuggers, the same key starts the program
      continue: () => actions[controller.state === 'idle' || controller.state === 'terminated' ? 'start' : 'continue'](),
      toggleBreakpoint: () => controller.toggleBreakpoint(),
    }
    cleanup.push(registerCommands(editor, keys, keyActions))
    // the commands of Ace work in the editor only
    for (const part of themed)
      part.addEventListener('keydown', event => {
        const action = findAction(keys, event)
        if (!action) return
        event.preventDefault()
        keyActions[action]()
      })
  }

  return {
    ...actions,
    get state() {
      return controller.state
    },
    get breakpoints() {
      return controller.breakpoints
    },
    set breakpoints(lines) {
      controller.breakpoints = lines
    },
    toggleBreakpoint: line => controller.toggleBreakpoint(line),
    selectFrame: id => controller.selectFrame(id),
    on: (event, listener) => controller.events.on(event, listener as any),
    destroy() {
      for (const undo of cleanup.splice(0).reverse()) undo()
    },
  }
}
