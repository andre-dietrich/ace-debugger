import type { AceEditorLike } from './ace-types'
import { normalize, type BreakpointStore } from './breakpoints'
import { Emitter } from './emitter'
import type { Labels } from './labels'
import type { CurrentLineMarker } from './marker'
import type {
  DebugAdapter,
  DebugEvent,
  EvaluateResult,
  OutputEvent,
  Scope,
  SessionState,
  StackFrame,
  StoppedInfo,
} from './types'

// Adapters count lines from 1, Ace counts rows from 0. Only this file converts.
export const toRow = (line: number) => line - 1
export const toLine = (row: number) => row + 1

/** How long the end of the program is awaited after `terminate`, longer than the adapters wait themselves. */
const STOP_TIMEOUT = 2000

export type ControllerEvents = {
  stateChange: SessionState
  stopped: StoppedInfo
  continued: void
  terminated: void
  /** the program is still at the position of the last `stopped` */
  resumeFailed: void
  frameSelected: { frameId: number; scopes: Scope[] }
  output: OutputEvent
  /** a failed request, as text for the user; it is also sent as output */
  error: string
  /** 1-based lines */
  breakpointsChange: number[]
  /** by the user */
  breakpointToggled: { line: number; isSet: boolean }
  /** the adapter has moved a breakpoint or cannot reach it */
  breakpointPlaced: { requested: number; line: number; verified: boolean }
}

type Failure = { error: unknown }

/** The editor-bound parts, they can change while the session goes on. */
export type View = { editor: AceEditorLike; store: BreakpointStore; marker: CurrentLineMarker }

type Dependencies = {
  adapter: DebugAdapter
  labels: Labels
  editor?: AceEditorLike
  breakpoints?: BreakpointStore
  marker?: CurrentLineMarker
}

export class DebugController {
  readonly events = new Emitter<ControllerEvents>()
  state: SessionState = 'idle'
  frames: StackFrame[] = []
  selectedFrameId: number | undefined
  /** true while the cursor follows the program */
  isMovingCursor = false

  private readonly adapter: DebugAdapter
  private readonly labels: Labels
  private view: View | null = null
  /** the breakpoints while there is no view */
  private rows: number[] = []
  private lastStop: StoppedInfo | null = null
  private readonly unsubscribe: () => void

  private isDestroyed = false
  private wasReadOnly = false
  private launching: Promise<Failure | null> | null = null
  private stopping: Promise<void> | null = null
  private onEnd: (() => void) | null = null
  /** changes with every stop, step and end: answers for an older position are dropped */
  private position = 0
  private isLaunched = false
  private isAdjusting = false
  private syncs = 0
  private verified = new Map<number, boolean>()

  constructor({ adapter, labels, editor, breakpoints, marker }: Dependencies) {
    this.adapter = adapter
    this.labels = labels
    this.unsubscribe = adapter.onEvent(event => this.onEvent(event))
    if (editor && breakpoints && marker) this.attachView({ editor, store: breakpoints, marker })
  }

  // ---- view ----

  /** Shows the session in an editor; a stopped program is announced again. */
  attachView(view: View): void {
    this.detachView()
    this.view = view
    const { editor, store } = view
    store.onToggle = (row, isSet) => this.events.emit('breakpointToggled', { line: toLine(row), isSet })
    this.isAdjusting = true
    store.set(this.rows)
    this.isAdjusting = false
    store.onChange = this.onRowsChange
    store.setVerified(this.verified)
    if (this.isActive) {
      this.wasReadOnly = editor.getReadOnly()
      editor.setReadOnly(true)
    }
    if (this.state === 'stopped') {
      this.markSelected()
      if (this.lastStop) this.events.emit('stopped', this.lastStop)
    }
  }

  /** The session goes on without an editor, `start` needs one again. */
  detachView(): void {
    const { view } = this
    if (!view) return
    this.rows = view.store.rows
    view.store.onChange = () => {}
    view.store.onToggle = () => {}
    view.marker.clear()
    if (this.isActive) view.editor.setReadOnly(this.wasReadOnly)
    this.view = null
  }

  private onRowsChange = (rows: number[]) => {
    this.events.emit('breakpointsChange', rows.map(toLine))
    if (this.isLaunched && !this.isAdjusting) void this.syncBreakpoints()
  }

  private get isActive() {
    return this.state !== 'idle' && this.state !== 'terminated'
  }

  // ---- session ----

  async start(): Promise<void> {
    if (this.isActive) await this.stop()
    if (this.isActive || this.isDestroyed || !this.view) return // e.g. a second start was faster

    const { editor, store } = this.view
    const { session } = editor
    store.set(store.rows.filter(row => row < session.getLength()))
    this.wasReadOnly = editor.getReadOnly()
    editor.setReadOnly(true)
    this.setState('starting')

    const launching = this.tryTo(() =>
      this.adapter.launch({ code: session.getValue(), breakpoints: this.requestedBreakpoints() })
    )
    this.launching = launching
    const failure = await launching
    if (this.launching !== launching) return // destroyed
    this.launching = null

    if (failure) {
      this.end()
      this.report(failure.error)
    } else if (this.isActive) {
      this.isLaunched = true
      await this.syncBreakpoints()
    }
  }

  stop(): Promise<void> {
    if (!this.isActive) return Promise.resolve()
    return (this.stopping ??= this.terminate().finally(() => (this.stopping = null)))
  }

  private async terminate(): Promise<void> {
    await this.launching
    if (!this.isActive) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const ended = new Promise<void>(resolve => (this.onEnd = resolve))
    timer = setTimeout(() => this.end(), STOP_TIMEOUT)
    void this.attempt(() => this.adapter.terminate(), undefined)
    await ended
    clearTimeout(timer)
  }

  continue = () => this.resume('continue')
  next = () => this.resume('next')
  stepIn = () => this.resume('stepIn')
  stepOut = () => this.resume('stepOut')

  async pause(): Promise<void> {
    if (this.state === 'running') await this.attempt(() => this.adapter.pause(), undefined)
  }

  // DAP adapters need not send `continued` after a request, so the program
  // counts as running at once
  private async resume(command: 'continue' | 'next' | 'stepIn' | 'stepOut'): Promise<void> {
    const { capabilities = {} } = this.adapter
    if (this.state !== 'stopped' || this.stopping) return
    if (command === 'stepIn' && capabilities.supportsStepIn === false) return
    if (command === 'stepOut' && capabilities.supportsStepOut === false) return

    this.setRunning()
    const { position } = this
    const failure = await this.tryTo(() => this.adapter[command]())
    if (!failure) return
    if (position === this.position) {
      this.setState('stopped')
      this.markSelected()
      this.events.emit('resumeFailed', undefined)
    }
    this.report(failure.error)
  }

  destroy(): void {
    const { adapter, isActive, launching } = this
    this.isDestroyed = true
    this.unsubscribe()
    this.launching = null
    if (isActive) this.end()
    this.detachView()
    this.events.clear()

    const close = async () => {
      if (isActive) await adapter.terminate()
      adapter.dispose?.()
    }
    void (launching ? launching.then(close) : close()).catch(() => adapter.dispose?.())
  }

  // ---- frames and values ----

  async selectFrame(frameId: number): Promise<void> {
    if (this.state !== 'stopped' || !this.frames.some(({ id }) => id === frameId)) return
    const position = ++this.position
    this.selectedFrameId = frameId
    this.markSelected()
    const scopes = await this.attempt(() => this.adapter.scopes(frameId), [])
    if (position === this.position) this.events.emit('frameSelected', { frameId, scopes })
  }

  async evaluate(expression: string): Promise<EvaluateResult> {
    if (!this.adapter.capabilities?.supportsEvaluate || !this.adapter.evaluate)
      throw new Error('The debug adapter does not support expressions')
    if (this.state !== 'stopped') throw new Error('The program is not stopped')
    return this.adapter.evaluate(expression, this.selectedFrameId)
  }

  private markSelected(): void {
    const frame = this.frames.find(({ id }) => id === this.selectedFrameId)
    if (frame && frame.source === undefined) this.mark(frame.line, frame === this.frames[0] ? 'current' : 'frame')
    else this.view?.marker.clear()
  }

  private mark(line: number, kind: 'current' | 'frame'): void {
    if (!this.view) return
    const { editor, marker } = this.view
    const row = toRow(line)
    if (row < 0 || row >= editor.session.getLength()) return marker.clear()
    // the cursor follows: a screen reader reads on there, F9 fits, folds open, Ace scrolls
    this.isMovingCursor = true
    editor.gotoLine(line, 0, false)
    this.isMovingCursor = false
    marker.show(row, kind)
  }

  // ---- breakpoints ----

  get breakpoints(): number[] {
    return (this.view?.store.rows ?? this.rows).map(toLine)
  }

  set breakpoints(lines: number[]) {
    if (this.view) {
      this.view.store.set(lines.map(toRow))
      return
    }
    const rows = normalize(lines.map(toRow))
    if (rows.join() === this.rows.join()) return
    this.rows = rows
    this.onRowsChange(rows)
  }

  /** Default: the line of the cursor, which needs a view. */
  toggleBreakpoint(line?: number): void {
    if (this.view) return this.view.store.toggle(toRow(line ?? toLine(this.view.editor.getCursorPosition().row)))
    if (line === undefined) return
    const isSet = !this.breakpoints.includes(line)
    this.breakpoints = isSet ? [...this.breakpoints, line] : this.breakpoints.filter(l => l !== line)
    this.events.emit('breakpointToggled', { line, isSet })
  }

  private requestedBreakpoints() {
    return this.breakpoints.map(line => ({ line }))
  }

  private async syncBreakpoints(): Promise<void> {
    const sync = ++this.syncs
    const requested = this.requestedBreakpoints()
    const answer = await this.attempt(() => this.adapter.setBreakpoints(requested), null)
    if (!answer || sync !== this.syncs || !this.isActive) return

    const placed = answer.slice(0, requested.length).map(({ line, verified }, i) => ({
      requested: toRow(requested[i].line),
      actual: toRow(line ?? requested[i].line),
      verified,
    }))
    // the breakpoints move to the rows where the adapter has placed them
    const moved = new Map(placed.map(({ requested, actual }) => [requested, actual]))
    this.isAdjusting = true
    this.breakpoints = this.breakpoints.map(line => toLine(moved.get(toRow(line)) ?? toRow(line)))
    this.isAdjusting = false

    const before = new Map(this.verified)
    this.verified.clear()
    for (const { actual, verified } of placed)
      this.verified.set(actual, verified || (this.verified.get(actual) ?? false))
    this.view?.store.setVerified(this.verified)

    for (const { requested, actual, verified } of placed)
      if (verified ? requested !== actual : before.get(actual) !== false)
        this.events.emit('breakpointPlaced', { requested: toLine(requested), line: toLine(actual), verified })
  }

  // ---- events of the adapter ----

  private onEvent(event: DebugEvent): void {
    if (event.event === 'output') return this.events.emit('output', event)
    if (!this.isActive) return

    switch (event.event) {
      case 'stopped':
        if (!this.stopping) void this.onStopped(event)
        break
      case 'continued':
        if (!this.stopping) this.setRunning()
        break
      case 'terminated':
        this.end()
        break
      case 'breakpoint':
        this.verified.set(toRow(event.breakpoint.line), event.breakpoint.verified)
        this.view?.store.setVerified(this.verified)
    }
  }

  private async onStopped({ reason, description, line }: Extract<DebugEvent, { event: 'stopped' }>) {
    const position = ++this.position
    this.frames = []
    this.selectedFrameId = undefined
    this.setState('stopped')

    const frames = await this.attempt(() => this.adapter.stackTrace(), [])
    if (position !== this.position) return
    const frameId = frames[0]?.id
    this.frames = frames
    this.selectedFrameId = frameId
    if (frames.length || line === undefined) this.markSelected()
    else this.mark(line, 'current')

    const scopes = frameId === undefined ? [] : await this.attempt(() => this.adapter.scopes(frameId), [])
    if (position !== this.position) return
    this.lastStop = {
      reason,
      description,
      frames,
      frameId,
      scopes,
      variables: reference => this.adapter.variables(reference),
    }
    this.events.emit('stopped', this.lastStop)
  }

  private setRunning(): void {
    if (this.state === 'running') return
    this.position++
    this.view?.marker.clear()
    this.setState('running')
    this.events.emit('continued', undefined)
  }

  private end(): void {
    if (!this.isActive) return
    this.position++
    this.isLaunched = false
    this.view?.marker.clear()
    this.verified.clear()
    this.view?.store.setVerified(this.verified)
    this.view?.editor.setReadOnly(this.wasReadOnly)
    this.setState('terminated')
    this.events.emit('terminated', undefined)
    this.onEnd?.()
    this.onEnd = null
  }

  private setState(state: SessionState): void {
    if (this.state === state) return
    this.state = state
    this.events.emit('stateChange', state)
  }

  // Errors of the adapter never reach the host as exceptions

  private async tryTo(action: () => Promise<void>): Promise<Failure | null> {
    try {
      await action()
      return null
    } catch (error) {
      return { error }
    }
  }

  private async attempt<T, F>(action: () => Promise<T>, fallback: F): Promise<T | F> {
    try {
      return await action()
    } catch (error) {
      this.report(error)
      return fallback
    }
  }

  private report(error: unknown): void {
    const text = this.labels.errorPrefix + (error instanceof Error ? error.message : String(error))
    this.events.emit('output', { event: 'output', category: 'stderr', output: text + '\n' })
    this.events.emit('error', text)
  }
}
