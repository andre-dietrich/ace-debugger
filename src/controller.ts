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
  SourceBreakpoint,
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
  /** 1-based lines of the first file */
  breakpointsChange: number[]
  /** by the user */
  breakpointToggled: { line: number; isSet: boolean }
  /** the adapter has moved a breakpoint or cannot reach it */
  breakpointPlaced: { requested: number; line: number; verified: boolean }
}

type Failure = { error: unknown }

/** The parts in the editor of one file, they can change while the session goes on. */
export type View = { editor: AceEditorLike; store: BreakpointStore; marker: CurrentLineMarker; wasReadOnly?: boolean }

type Dependencies = {
  adapter: DebugAdapter
  labels: Labels
  /** the names of the files, by index; the adapter calls them so. Default: one file without a name */
  files?: string[]
  editor?: AceEditorLike
  breakpoints?: BreakpointStore
  marker?: CurrentLineMarker
}

export class DebugController {
  readonly events = new Emitter<ControllerEvents>()
  readonly files: string[]
  state: SessionState = 'idle'
  frames: StackFrame[] = []
  selectedFrameId: number | undefined
  /** true while the cursor follows the program */
  isMovingCursor = false

  private readonly adapter: DebugAdapter
  private readonly labels: Labels
  private views = new Map<number, View>()
  /** the breakpoints of files without a view, by file */
  private rows: number[][] = []
  private verified: Map<number, boolean>[] = []
  private lastStop: StoppedInfo | null = null
  private readonly unsubscribe: () => void

  private isDestroyed = false
  private launching: Promise<Failure | null> | null = null
  private stopping: Promise<void> | null = null
  private onEnd: (() => void) | null = null
  /** changes with every stop, step and end: answers for an older position are dropped */
  private position = 0
  private isLaunched = false
  private isAdjusting = false
  private syncs = 0

  constructor({ adapter, labels, files = [], editor, breakpoints, marker }: Dependencies) {
    this.adapter = adapter
    this.labels = labels
    this.files = files
    this.unsubscribe = adapter.onEvent(event => this.onEvent(event))
    if (editor && breakpoints && marker) this.attachView({ editor, store: breakpoints, marker })
  }

  // ---- views ----

  /** at least one */
  get fileCount(): number {
    return Math.max(1, this.files.length)
  }

  /** The file of a frame or breakpoint, -1 for another source. */
  fileOf(source: string | undefined): number {
    return source === undefined ? 0 : this.files.indexOf(source)
  }

  viewOf(file: number): View | undefined {
    return this.views.get(file)
  }

  /** Shows a file of the session in an editor; a stopped program is announced again. */
  attachView(view: View, file = 0): void {
    this.detachView(file)
    this.views.set(file, view)
    const { editor, store } = view
    store.onToggle = (row, isSet) => this.events.emit('breakpointToggled', { line: toLine(row), isSet })
    this.isAdjusting = true
    store.set(this.rows[file] ?? [])
    this.isAdjusting = false
    store.onChange = rows => this.onRowsChange(file, rows)
    store.setVerified(this.verifiedOf(file))
    if (this.isActive) {
      view.wasReadOnly = editor.getReadOnly()
      editor.setReadOnly(true)
    }
    if (this.state === 'stopped') {
      this.markSelected()
      if (this.lastStop) this.events.emit('stopped', this.lastStop)
    }
  }

  /** The session goes on without the editor (default: all of them), `start` needs them again. */
  detachView(file?: number): void {
    for (const [index, view] of [...this.views]) {
      if (file !== undefined && index !== file) continue
      this.rows[index] = view.store.rows
      view.store.onChange = () => {}
      view.store.onToggle = () => {}
      view.marker.clear()
      if (this.isActive) view.editor.setReadOnly(!!view.wasReadOnly)
      this.views.delete(index)
    }
  }

  private onRowsChange(file: number, rows: number[]): void {
    if (file === 0) this.events.emit('breakpointsChange', rows.map(toLine))
    if (this.isLaunched && !this.isAdjusting) void this.syncBreakpoints()
  }

  private get isActive() {
    return this.state !== 'idle' && this.state !== 'terminated'
  }

  // ---- session ----

  async start(): Promise<void> {
    if (this.isActive) await this.stop()
    if (this.isActive || this.isDestroyed) return // e.g. a second start was faster
    const views = Array.from({ length: this.fileCount }, (_, file) => this.views.get(file))
    if (!views.every(view => view !== undefined)) return

    const files = views.map(({ editor, store }, file) => {
      const { session } = editor
      store.set(store.rows.filter(row => row < session.getLength()))
      return { name: this.files[file], code: session.getValue() }
    })
    for (const view of this.views.values()) {
      view.wasReadOnly = view.editor.getReadOnly()
      view.editor.setReadOnly(true)
    }
    this.setState('starting')

    const launching = this.tryTo(() =>
      this.adapter.launch({ code: files[0].code, breakpoints: this.requestedBreakpoints(), files })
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
    if (frame) this.mark(frame.line, frame === this.frames[0] ? 'current' : 'frame', this.fileOf(frame.source))
    else this.clearMarkers()
  }

  private mark(line: number, kind: 'current' | 'frame', file: number): void {
    this.clearMarkers()
    const view = this.views.get(file)
    if (!view) return
    const { editor, marker } = view
    const row = toRow(line)
    if (row < 0 || row >= editor.session.getLength()) return
    // the cursor follows: a screen reader reads on there, F9 fits, folds open, Ace scrolls
    this.isMovingCursor = true
    editor.gotoLine(line, 0, false)
    this.isMovingCursor = false
    marker.show(row, kind)
  }

  private clearMarkers(): void {
    for (const { marker } of this.views.values()) marker.clear()
  }

  // ---- breakpoints ----

  /** of the first file */
  get breakpoints(): number[] {
    return this.breakpointsOf(0)
  }

  set breakpoints(lines: number[]) {
    this.setRows(0, lines.map(toRow))
  }

  /** 1-based lines */
  breakpointsOf(file: number): number[] {
    return this.rowsOf(file).map(toLine)
  }

  private rowsOf(file: number): number[] {
    return this.views.get(file)?.store.rows ?? this.rows[file] ?? []
  }

  private setRows(file: number, rows: number[]): void {
    const view = this.views.get(file)
    if (view) return view.store.set(rows)
    const next = normalize(rows)
    if (next.join() === this.rowsOf(file).join()) return
    this.rows[file] = next
    this.onRowsChange(file, next)
  }

  /** Default: the line of the cursor, which needs a view. */
  toggleBreakpoint(line?: number, file = 0): void {
    const view = this.views.get(file)
    if (view) return view.store.toggle(toRow(line ?? toLine(view.editor.getCursorPosition().row)))
    if (line === undefined) return
    const rows = this.rowsOf(file)
    const isSet = !rows.includes(toRow(line))
    this.setRows(file, isSet ? [...rows, toRow(line)] : rows.filter(row => row !== toRow(line)))
    this.events.emit('breakpointToggled', { line, isSet })
  }

  /** of all files, in their order */
  private requestedRows(): { file: number; row: number }[] {
    return Array.from({ length: this.fileCount }, (_, file) => file).flatMap(file =>
      this.rowsOf(file).map(row => ({ file, row }))
    )
  }

  private requestedBreakpoints(): SourceBreakpoint[] {
    return this.requestedRows().map(({ file, row }) => {
      const source = this.files[file]
      return source === undefined ? { line: toLine(row) } : { line: toLine(row), source }
    })
  }

  private verifiedOf(file: number): Map<number, boolean> {
    return (this.verified[file] ??= new Map())
  }

  private async syncBreakpoints(): Promise<void> {
    const sync = ++this.syncs
    const requested = this.requestedRows()
    const answer = await this.attempt(() => this.adapter.setBreakpoints(this.requestedBreakpoints()), null)
    if (!answer || sync !== this.syncs || !this.isActive) return

    const placed = answer.slice(0, requested.length).map(({ line, verified }, i) => ({
      ...requested[i],
      actual: toRow(line ?? toLine(requested[i].row)),
      verified,
    }))
    // the breakpoints move to the rows where the adapter has placed them
    this.isAdjusting = true
    for (let file = 0; file < this.fileCount; file++) {
      const moved = new Map(placed.filter(p => p.file === file).map(({ row, actual }) => [row, actual]))
      this.setRows(
        file,
        this.rowsOf(file).map(row => moved.get(row) ?? row)
      )
    }
    this.isAdjusting = false

    const before = this.verified.map(map => new Map(map))
    this.verified = []
    for (const { file, actual, verified } of placed) {
      const map = this.verifiedOf(file)
      map.set(actual, verified || (map.get(actual) ?? false))
    }
    for (const [file, view] of this.views) view.store.setVerified(this.verifiedOf(file))

    for (const { file, row, actual, verified } of placed)
      if (verified ? row !== actual : before[file]?.get(actual) !== false)
        this.events.emit('breakpointPlaced', { requested: toLine(row), line: toLine(actual), verified })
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
      case 'breakpoint': {
        const { line, verified, source } = event.breakpoint
        const file = this.fileOf(source)
        if (file < 0) return
        this.verifiedOf(file).set(toRow(line), verified)
        this.views.get(file)?.store.setVerified(this.verifiedOf(file))
      }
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
    else this.mark(line, 'current', 0)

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
    this.clearMarkers()
    this.setState('running')
    this.events.emit('continued', undefined)
  }

  private end(): void {
    if (!this.isActive) return
    this.position++
    this.isLaunched = false
    this.clearMarkers()
    this.verified = []
    for (const view of this.views.values()) {
      view.store.setVerified(new Map())
      view.editor.setReadOnly(!!view.wasReadOnly)
    }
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
