import type { Breakpoint, Capabilities, DebugAdapter, DebugEvent, EvaluateResult, Scope, SourceBreakpoint, Variable } from '../types'
import type { Transport } from './dap-transport'

export * from './dap-transport'

export type DapSource = { name?: string; path?: string; sourceReference?: number }

export type DapAdapterOptions = {
  /**
   * The connection to the server. A function is called for every launch, after
   * `prepare`; with a single connection the program cannot be restarted.
   */
  transport: Transport | (() => Transport | Promise<Transport>)
  /** Arguments of the `launch` request, they depend on the server. */
  launch?: (code: string) => object
  /** Arguments of the `attach` request, instead of `launch`. */
  attach?: (code: string) => object
  /**
   * The source of the first file, if the file names of `launch` do not match
   * it: `{ path }`, `{ sourceReference }` or a function. A path without a
   * directory matches the file name only.
   */
  source?: { path: string } | { sourceReference: number } | ((source: DapSource) => boolean)
  /** The source for `setBreakpoints` of the first file, if `source` is a function. */
  breakpointSource?: DapSource
  /** Runs before every launch, e.g. to upload and compile the code. */
  prepare?: (code: string) => Promise<void>
  /** default: the thread that has stopped */
  threadId?: number
  clientID?: string
}

const REQUEST_TIMEOUT = 10000
const CLOSE_TIMEOUT = 1000
/** Servers that stop at the entry do it by then, others are asked to pause. */
const ENTRY_TIMEOUT = 500

const basename = (path: string) => path.split(/[\\/]/).pop()!

function createMatcher(source: NonNullable<DapAdapterOptions['source']>): (source: DapSource) => boolean {
  if (typeof source === 'function') return source
  if ('sourceReference' in source) return ({ sourceReference }) => sourceReference === source.sourceReference
  const { path } = source
  return basename(path) === path ? s => !!s.path && basename(s.path) === path : s => s.path === path
}

type Pending = { resolve: (body: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

/** One connection: requests, their responses, and events. */
class Connection {
  private seq = 1
  private pending = new Map<number, Pending>()
  private unsubscribe: ((() => void) | undefined)[]
  private closed: string | null = null

  constructor(
    private transport: Transport,
    private onEvent: (event: string, body: any) => void,
    onClose: (reason: string) => void
  ) {
    this.unsubscribe = [
      transport.onMessage(message => this.receive(message)),
      transport.onClose?.(reason => {
        const text = 'Connection closed' + (reason ? `: ${reason}` : '')
        this.dispose(text)
        onClose(text)
      }),
    ]
  }

  request(command: string, args?: object, timeout = REQUEST_TIMEOUT): Promise<any> {
    if (this.closed) return Promise.reject(new Error(this.closed))
    return new Promise((resolve, reject) => {
      const seq = this.seq++
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new Error(`No answer to "${command}"`))
      }, timeout)
      this.pending.set(seq, { resolve, reject, timer })
      this.transport.send({ seq, type: 'request', command, arguments: args })
    })
  }

  close(): void {
    if (this.closed) return
    this.dispose('Connection closed')
    this.transport.close()
  }

  private dispose(reason: string): void {
    this.closed = reason
    for (const off of this.unsubscribe) off?.()
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(new Error(reason))
    }
    this.pending.clear()
  }

  private receive(message: any): void {
    if (message.type === 'event') return this.onEvent(message.event, message.body ?? {})
    if (message.type === 'request') {
      // e.g. runInTerminal, which the client has not offered
      const { seq, command } = message
      return this.transport.send({ seq: this.seq++, type: 'response', request_seq: seq, command, success: false, message: 'not supported' })
    }
    const pending = this.pending.get(message.request_seq)
    if (!pending) return
    this.pending.delete(message.request_seq)
    clearTimeout(pending.timer)
    if (message.success) pending.resolve(message.body ?? {})
    else pending.reject(new Error(errorText(message)))
  }
}

function errorText({ message, command, body }: any): string {
  const error = body?.error
  if (error?.format) return error.format.replace(/\{(\w+)\}/g, (all: string, name: string) => error.variables?.[name] ?? all)
  return message || `"${command}" failed`
}

type Session = {
  connection: Connection
  threadId: number | undefined
  isRunning: boolean
  hasStopped: boolean
  canTerminate: boolean
  exitCode?: number
  /** files that have breakpoints on the server */
  sent: Set<string | undefined>
}

/** Client for every debugger that speaks the Debug Adapter Protocol. */
export function createDapAdapter(options: DapAdapterOptions): DebugAdapter {
  if (!options.launch === !options.attach) throw new Error('ace-debugger: the DAP adapter needs either launch or attach')
  const { source, prepare, clientID = 'ace-debugger' } = options
  const isFirstSource = source && createMatcher(source)
  const firstSource: DapSource | undefined =
    options.breakpointSource ??
    (!source || typeof source === 'function' ? undefined : 'path' in source ? { ...source, name: basename(source.path) } : source)
  /** the names of the files, from `launch` */
  let names: (string | undefined)[] = []

  /** The file of a DAP source: its name, undefined for a first file without a name, null for another source. */
  function fileOf(source: DapSource | undefined): string | undefined | null {
    if (!source) return null
    if (isFirstSource?.(source)) return names[0]
    const path = source.path && basename(source.path)
    const name = path ? names.find(name => name !== undefined && basename(name) === path) : undefined
    return name === undefined ? null : name
  }

  /** The source for `setBreakpoints` of a file, undefined if there is none. */
  function sourceOf(name: string | undefined): DapSource | undefined {
    if (name === names[0] && firstSource) return firstSource
    return name === undefined ? undefined : { name: basename(name), path: name }
  }

  const capabilities: Capabilities = {
    supportsStepIn: true,
    supportsStepOut: true,
    supportsPause: true,
    supportsEvaluate: true,
  }
  const listeners = new Set<(event: DebugEvent) => void>()
  const emit = (event: DebugEvent) => {
    for (const listener of [...listeners]) listener(event)
  }
  let session: Session | null = null
  let isUsed = false
  let entryTimer: ReturnType<typeof setTimeout> | undefined

  async function connect(): Promise<Transport> {
    const { transport } = options
    if (typeof transport === 'function') return transport()
    if (isUsed)
      throw new Error('The connection was used before, pass a function as transport that connects for every launch')
    isUsed = true
    return transport
  }

  /** Reports the end once and hangs up. */
  function finish(ended: Session): void {
    if (session !== ended) return
    hangUp(ended)
    if (ended.isRunning) emit({ event: 'terminated', exitCode: ended.exitCode })
  }

  function hangUp(ended: Session): void {
    session = null
    clearTimeout(entryTimer)
    const close = () => ended.connection.close()
    ended.connection.request('disconnect', {}, CLOSE_TIMEOUT).then(close, close)
  }

  function onEvent(current: Session, event: string, body: any): void {
    if (session !== current) return
    switch (event) {
      case 'stopped':
        current.hasStopped = true
        current.threadId = options.threadId ?? body.threadId ?? current.threadId
        return emit({ event, reason: body.reason, description: body.text ?? body.description })
      case 'continued':
        return emit({ event })
      case 'output': {
        const { category, output } = body
        return emit({ event, category: category === 'stdout' || category === 'stderr' ? category : 'console', output })
      }
      case 'breakpoint': {
        const { line, verified, message, source } = body.breakpoint
        const file = source ? fileOf(source) : names[0]
        if (line === undefined || file === null) return
        return emit({ event, breakpoint: { line, verified, message, source: file } })
      }
      case 'exited':
        current.exitCode = body.exitCode
        return
      case 'terminated':
        return finish(current)
    }
  }

  async function launch(code: string, breakpoints: SourceBreakpoint[], files: { name?: string }[]): Promise<void> {
    if (session) hangUp(session) // without an event, it would end the new session
    names = files.map(({ name }) => name)
    await prepare?.(code)
    const transport = await connect()

    let initialized!: () => void
    const isInitialized = new Promise<void>(resolve => (initialized = resolve))
    const connection = new Connection(
      transport,
      (event, body) => (event === 'initialized' ? initialized() : onEvent(current, event, body)),
      reason => {
        if (session !== current) return
        session = null
        clearTimeout(entryTimer)
        // before that, the launch is rejected
        if (!current.isRunning) return
        emit({ event: 'output', category: 'stderr', output: reason + '\n' })
        emit({ event: 'terminated' })
      }
    )
    const current: Session = {
      connection,
      threadId: options.threadId,
      isRunning: false,
      hasStopped: false,
      canTerminate: false,
      sent: new Set(),
    }
    session = current

    try {
      const server = await connection.request('initialize', {
        clientID,
        adapterID: 'ace-debugger',
        linesStartAt1: true,
        columnsStartAt1: true,
        pathFormat: 'path',
      })
      current.canTerminate = !!server.supportsTerminateRequest
      capabilities.supportsConditionalBreakpoints = !!server.supportsConditionalBreakpoints

      const args: any = (options.launch ?? options.attach!)(code)
      // many servers answer only after `configurationDone`
      const launched = connection.request(options.launch ? 'launch' : 'attach', args)
      await Promise.race([isInitialized, launched.then(() => isInitialized)])
      current.isRunning = true
      await setBreakpoints(current, breakpoints)
      if (server.supportsConfigurationDoneRequest) await connection.request('configurationDone')
      await launched

      const { threads = [] } = await connection.request('threads').catch(() => ({}))
      current.threadId ??= threads[0]?.id
      if (session === current && !current.hasStopped && args?.stopOnEntry !== false)
        entryTimer = setTimeout(() => {
          if (!current.hasStopped) connection.request('pause', { threadId: current.threadId }).catch(() => {})
        }, ENTRY_TIMEOUT)
    } catch (error) {
      if (session === current) session = null
      connection.close()
      throw error
    }
  }

  /** One request per file, a file that lost all its breakpoints gets an empty one. */
  async function setBreakpoints({ connection, sent }: Session, breakpoints: SourceBreakpoint[]): Promise<Breakpoint[]> {
    const groups = new Map<string | undefined, number[]>()
    breakpoints.forEach(({ source }, i) => {
      const name = source ?? names[0]
      groups.set(name, [...(groups.get(name) ?? []), i])
    })
    for (const name of sent) if (!groups.has(name)) groups.set(name, [])

    const placed: Breakpoint[] = breakpoints.map(({ line }) => ({ line, verified: false }))
    for (const [name, indices] of groups) {
      const source = sourceOf(name)
      if (!source) continue
      if (indices.length) sent.add(name)
      else sent.delete(name)
      const answer = await connection.request('setBreakpoints', {
        source,
        breakpoints: indices.map(i => {
          const { line, condition } = breakpoints[i]
          return condition === undefined ? { line } : { line, condition }
        }),
      })
      indices.forEach((i, k) => {
        const found = answer.breakpoints?.[k]
        placed[i] = { line: found?.line ?? breakpoints[i].line, verified: !!found?.verified, message: found?.message }
      })
    }
    return placed
  }

  function request(command: string, args?: object): Promise<any> {
    return session ? session.connection.request(command, args) : Promise.reject(new Error('No program is running'))
  }

  const command = (name: string) => async (): Promise<void> => {
    await request(name, { threadId: session?.threadId })
  }

  return {
    capabilities,
    launch: ({ code, breakpoints, files = [{ code }] }) => launch(code, breakpoints, files),

    async setBreakpoints(breakpoints) {
      if (session) return setBreakpoints(session, breakpoints)
      return breakpoints.map(({ line }) => ({ line, verified: false }))
    },

    next: command('next'),
    stepIn: command('stepIn'),
    stepOut: command('stepOut'),
    continue: command('continue'),
    pause: command('pause'),

    async terminate() {
      const current = session
      if (!current) return
      if (current.canTerminate) await current.connection.request('terminate', {}, CLOSE_TIMEOUT).catch(() => {})
      finish(current)
    },

    async stackTrace() {
      const { stackFrames = [] } = await request('stackTrace', { threadId: session?.threadId, startFrame: 0, levels: 50 })
      return stackFrames.map(({ id, name, line, column, source }: any) => {
        const file = fileOf(source)
        return { id, name, line, column, source: file === null ? (source?.name ?? source?.path ?? 'unknown') : file }
      })
    },

    scopes: async (frameId): Promise<Scope[]> => (await request('scopes', { frameId })).scopes ?? [],
    variables: async (variablesReference): Promise<Variable[]> =>
      (await request('variables', { variablesReference })).variables ?? [],
    evaluate: (expression, frameId): Promise<EvaluateResult> =>
      request('evaluate', { expression, frameId, context: 'watch' }),

    onEvent(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },

    dispose() {
      if (session) finish(session)
    },
  }
}
