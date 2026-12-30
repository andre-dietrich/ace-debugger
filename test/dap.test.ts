import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDapAdapter, type DapAdapterOptions } from '../src/adapters/dap'
import type { DebugAdapter, DebugEvent } from '../src/types'
import { settle } from './fake-adapter'
import { createFakeDapServer, type FakeDapServer, type Handlers } from './fake-dap-server'

// Like gdb: `launch` is answered only after `configurationDone`
function gdbLike(overrides: Handlers = {}): Handlers {
  let launched = () => {}
  const step: Handlers[string] = (_, reply, emit) => {
    reply()
    emit('continued', { threadId: 7 })
    emit('stopped', { reason: 'step', threadId: 7 })
  }
  return {
    initialize: (_, reply) => reply({ supportsConfigurationDoneRequest: true, supportsTerminateRequest: true }),
    launch(_, reply, emit) {
      launched = reply
      emit('initialized')
    },
    setBreakpoints: ({ breakpoints }, reply) =>
      reply({ breakpoints: breakpoints.map(({ line }: any) => ({ line, verified: true })) }),
    configurationDone(_, reply, emit) {
      reply()
      launched()
      emit('stopped', { reason: 'entry', threadId: 7 })
    },
    threads: (_, reply) => reply({ threads: [{ id: 7, name: 'main' }] }),
    stackTrace: (_, reply) =>
      reply({
        stackFrames: [
          { id: 1, name: 'f', line: 3, column: 0, source: { name: 'main.c', path: '/runs/x/main.c' } },
          { id: 2, name: 'qsort', line: 9, column: 0, source: { path: '/usr/lib/libc.so' } },
          { id: 3, name: '_start', line: 0, column: 0 },
        ],
      }),
    scopes: (_, reply) => reply({ scopes: [{ name: 'Locals', variablesReference: 5, expensive: false }] }),
    variables: (_, reply) => reply({ variables: [{ name: 'x', value: '3', variablesReference: 0 }] }),
    evaluate: (_, reply) => reply({ result: '4', variablesReference: 0 }),
    next: step,
    stepIn: step,
    stepOut: step,
    continue: step,
    pause: step,
    terminate(_, reply, emit) {
      reply()
      emit('exited', { exitCode: 3 })
      emit('terminated')
    },
    disconnect: (_, reply) => reply(),
    ...overrides,
  }
}

let server: FakeDapServer
let adapter: DebugAdapter
let events: DebugEvent[]

function create(handlers: Handlers = {}, options: Partial<DapAdapterOptions> = {}) {
  server = createFakeDapServer(gdbLike(handlers))
  adapter = createDapAdapter({
    transport: server.transport,
    launch: code => ({ program: 'a.out', code }),
    source: { path: 'main.c' },
    ...options,
  })
  events = []
  adapter.onEvent(e => events.push(e))
}
const launch = () => adapter.launch({ code: 'int main', breakpoints: [{ line: 3 }], files: [{ code: 'int main' }] })
const last = () => server.requests[server.requests.length - 1]
const count = (kind: string) => events.filter(e => e.event === kind).length

beforeEach(() => {
  vi.useFakeTimers()
  create()
})
afterEach(() => void vi.useRealTimers())

describe('launch', () => {
  it('follows the DAP sequence', async () => {
    const prepare = vi.fn(async () => expect(server.requests).toEqual([]))
    create({}, { prepare })
    await launch()
    expect(prepare).toHaveBeenCalledWith('int main')
    expect(server.commands()).toEqual(['initialize', 'launch', 'setBreakpoints', 'configurationDone', 'threads'])
    expect(server.requests[0].arguments).toMatchObject({ adapterID: 'ace-debugger', linesStartAt1: true, pathFormat: 'path' })
    expect(server.requests[1].arguments).toEqual({ program: 'a.out', code: 'int main' })
    expect(server.requests[2].arguments).toEqual({
      source: { path: 'main.c', name: 'main.c' },
      breakpoints: [{ line: 3 }],
    })
    expect(events).toEqual([{ event: 'stopped', reason: 'entry', description: undefined }])
  })

  it('can attach', async () => {
    create(
      { attach: (_, reply, emit) => (reply(), emit('initialized')) },
      { launch: undefined, attach: () => ({ pid: 5 }) }
    )
    await launch()
    expect(server.requests[1]).toEqual({ command: 'attach', arguments: { pid: 5 } })
  })

  it('skips configurationDone if the server does not know it', async () => {
    create({ initialize: (_, reply) => reply({}), launch: (_, reply, emit) => (reply(), emit('initialized')) })
    await launch()
    expect(server.commands()).not.toContain('configurationDone')
  })

  it('pauses a program that does not stop by itself, unless told otherwise', async () => {
    const silent: Handlers = {
      launch: (_, reply, emit) => (reply(), emit('initialized')),
      configurationDone: (_, reply) => reply(),
    }
    create(silent)
    await launch()
    expect(server.commands()).not.toContain('pause')
    vi.advanceTimersByTime(500)
    expect(last()).toEqual({ command: 'pause', arguments: { threadId: 7 } })

    create(silent, { launch: () => ({ stopOnEntry: false }) })
    await launch()
    vi.advanceTimersByTime(500)
    expect(server.commands()).not.toContain('pause')

    create()
    await launch()
    vi.advanceTimersByTime(500)
    expect(server.commands()).not.toContain('pause')
  })

  it('rejects with the message of the server and closes the connection', async () => {
    create({ launch: (_, reply) => reply(undefined, false, 'no such file') })
    await expect(launch()).rejects.toThrow('no such file')
    expect(server.transport.close).toHaveBeenCalled()
    expect(count('terminated')).toBe(0)
  })

  it('rejects if the connection fails or nobody answers', async () => {
    create({ initialize: () => {} })
    const failing = expect(launch()).rejects.toThrow('refused')
    await settle()
    server.close('refused')
    await failing

    create({ initialize: () => {} })
    const silent = expect(launch()).rejects.toThrow('initialize')
    await settle()
    vi.advanceTimersByTime(10000)
    await silent
  })

  it('connects again for every launch', async () => {
    const servers: FakeDapServer[] = []
    create({}, {
      transport: () => {
        servers.push(createFakeDapServer(gdbLike()))
        return servers[servers.length - 1].transport
      },
    })
    await launch()
    await adapter.terminate()
    await launch()
    expect(servers).toHaveLength(2)
    expect(servers[1].commands()).toContain('launch')
    servers[0].emit('stopped', { reason: 'late' })
    expect(events[events.length - 1]).toMatchObject({ reason: 'entry' })
  })

  it('a leftover session does not end the new one', async () => {
    create({}, { transport: () => createFakeDapServer(gdbLike()).transport })
    await launch()
    events.length = 0
    await launch()
    expect(events.map(e => e.event)).toEqual(['stopped'])
  })

  it('explains why a single connection cannot restart', async () => {
    await launch()
    await adapter.terminate()
    await expect(launch()).rejects.toThrow('transport')
  })
})

describe('requests', () => {
  beforeEach(launch)

  it.each(['next', 'stepIn', 'stepOut', 'continue', 'pause'] as const)('%s', async command => {
    await adapter[command]()
    expect(last()).toEqual({ command, arguments: { threadId: 7 } })
  })

  it('uses the thread that has stopped', async () => {
    server.emit('stopped', { reason: 'breakpoint', threadId: 9 })
    await adapter.next()
    expect(last().arguments).toEqual({ threadId: 9 })
  })

  it('knows the frames of the editor', async () => {
    expect(await adapter.stackTrace()).toEqual([
      { id: 1, name: 'f', line: 3, column: 0, source: undefined },
      { id: 2, name: 'qsort', line: 9, column: 0, source: '/usr/lib/libc.so' },
      { id: 3, name: '_start', line: 0, column: 0, source: 'unknown' },
    ])
    expect(last().arguments).toEqual({ threadId: 7, startFrame: 0, levels: 50 })
  })

  it('passes scopes, variables and expressions', async () => {
    expect(await adapter.scopes(1)).toMatchObject([{ name: 'Locals', variablesReference: 5 }])
    expect(last().arguments).toEqual({ frameId: 1 })
    expect(await adapter.variables(5)).toEqual([{ name: 'x', value: '3', variablesReference: 0 }])
    expect(last().arguments).toEqual({ variablesReference: 5 })
    expect(await adapter.evaluate!('x+1', 1)).toEqual({ result: '4', variablesReference: 0 })
    expect(last().arguments).toEqual({ expression: 'x+1', frameId: 1, context: 'watch' })
  })

  it('declines requests of the server', () => {
    server.deliver({ type: 'request', seq: 4, command: 'runInTerminal' })
    expect(server.responses).toMatchObject([{ request_seq: 4, command: 'runInTerminal', success: false }])
  })
})

it('rejects with the error of the server', async () => {
  create({
    next: (_, reply) => reply(undefined, false, 'nope'),
    stepIn: (_, reply) => reply({ error: { format: 'no {what}', variables: { what: 'symbols' } } }, false),
  })
  await launch()
  await expect(adapter.next()).rejects.toThrow('nope')
  await expect(adapter.stepIn()).rejects.toThrow('no symbols')
})

describe('source', () => {
  const frames = async (source: DapAdapterOptions['source'], sources: object[]) => {
    create(
      { stackTrace: (_, reply) => reply({ stackFrames: sources.map((s, id) => ({ id, name: '', line: 1, source: s })) }) },
      { source }
    )
    await launch()
    return (await adapter.stackTrace()).map(f => f.source === undefined)
  }

  it('compares full paths, references, or asks', async () => {
    expect(await frames({ path: '/a/m.c' }, [{ path: '/a/m.c' }, { path: '/b/m.c' }])).toEqual([true, false])
    expect(await frames({ path: 'm.c' }, [{ path: 'C:\\b\\m.c' }, { path: '/b/xm.c' }])).toEqual([true, false])
    expect(await frames({ sourceReference: 3 }, [{ sourceReference: 3 }, { path: 'm.c' }])).toEqual([true, false])
    expect(await frames(s => s.name === 'x', [{ name: 'x' }, { name: 'y' }])).toEqual([true, false])
  })

  it('needs a source for breakpoints', async () => {
    create({}, { source: () => true })
    await launch()
    expect(server.commands()).not.toContain('setBreakpoints')
    expect(await adapter.setBreakpoints([{ line: 3 }])).toEqual([{ line: 3, verified: false }])
    create({}, { source: () => true, breakpointSource: { path: '/a/m.c' } })
    await launch()
    expect(server.requests[2].arguments.source).toEqual({ path: '/a/m.c' })
  })
})

describe('events', () => {
  beforeEach(launch)

  it('translates output and breakpoints', () => {
    events.length = 0
    server.emit('output', { category: 'stdout', output: 'a' })
    server.emit('output', { output: 'b' })
    server.emit('output', { category: 'important', output: 'c' })
    server.emit('breakpoint', { reason: 'changed', breakpoint: { verified: true, line: 4 } })
    server.emit('breakpoint', { reason: 'changed', breakpoint: { verified: false } })
    server.emit('somethingNew', {})
    expect(events).toEqual([
      { event: 'output', category: 'stdout', output: 'a' },
      { event: 'output', category: 'console', output: 'b' },
      { event: 'output', category: 'console', output: 'c' },
      { event: 'breakpoint', breakpoint: { line: 4, verified: true, message: undefined } },
    ])
  })

  it('ends once, says goodbye and hangs up', async () => {
    await adapter.terminate()
    await settle()
    expect(events.filter(e => e.event === 'terminated')).toEqual([{ event: 'terminated', exitCode: 3 }])
    expect(server.commands().slice(-2)).toEqual(['terminate', 'disconnect'])
    expect(server.transport.close).toHaveBeenCalledTimes(1)
  })

  it('ends without an answer, too', async () => {
    create({ terminate: () => {}, disconnect: () => {} })
    await launch()
    const terminating = adapter.terminate()
    await vi.advanceTimersByTimeAsync(1000)
    await terminating
    expect(count('terminated')).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(server.transport.close).toHaveBeenCalledTimes(1)
  })

  it('a lost connection ends the session and all requests', async () => {
    create({ next: () => {} })
    await launch()
    const step = expect(adapter.next()).rejects.toThrow('gone')
    server.close('gone')
    await step
    expect(count('terminated')).toBe(1)
    expect(events).toContainEqual({ event: 'output', category: 'stderr', output: expect.stringContaining('gone') })
    await expect(adapter.next()).rejects.toThrow()
  })
})

describe('several files', () => {
  const files = [{ name: 'main.c', code: '' }, { name: 'lib/util.c', code: '' }]
  const setBreakpointRequests = () =>
    server.requests.filter(({ command }) => command === 'setBreakpoints').map(({ arguments: args }) => args)

  it('sends the breakpoints of every file to its source', async () => {
    create({}, { source: undefined })
    await adapter.launch({
      code: '',
      files,
      breakpoints: [
        { line: 3, source: 'main.c' },
        { line: 1, source: 'lib/util.c' },
        { line: 5, source: 'main.c', condition: 'x > 1' },
      ],
    })
    expect(setBreakpointRequests()).toEqual([
      { source: { name: 'main.c', path: 'main.c' }, breakpoints: [{ line: 3 }, { line: 5, condition: 'x > 1' }] },
      { source: { name: 'util.c', path: 'lib/util.c' }, breakpoints: [{ line: 1 }] },
    ])
    const placed = await adapter.setBreakpoints([{ line: 2, source: 'lib/util.c' }])
    expect(placed).toEqual([{ line: 2, verified: true, message: undefined }])
    // main.c lost its breakpoints
    expect(setBreakpointRequests().slice(2)).toEqual([
      { source: { name: 'util.c', path: 'lib/util.c' }, breakpoints: [{ line: 2 }] },
      { source: { name: 'main.c', path: 'main.c' }, breakpoints: [] },
    ])
  })

  it('names the file of frames and breakpoints by the file name', async () => {
    create(
      {
        stackTrace: (_, reply) =>
          reply({
            stackFrames: [
              { id: 1, name: 'f', line: 3, source: { path: '/runs/x/lib/util.c' } },
              { id: 2, name: 'main', line: 9, source: { name: 'main.c', path: '/runs/x/main.c' } },
              { id: 3, name: 'qsort', line: 1, source: { path: '/usr/lib/libc.so' } },
            ],
          }),
      },
      { source: undefined }
    )
    await adapter.launch({ code: '', files, breakpoints: [] })
    expect((await adapter.stackTrace()).map(({ source }) => source)).toEqual(['lib/util.c', 'main.c', '/usr/lib/libc.so'])
    server.emit('breakpoint', { reason: 'changed', breakpoint: { line: 4, verified: true, source: { path: '/runs/x/lib/util.c' } } })
    server.emit('breakpoint', { reason: 'changed', breakpoint: { line: 4, verified: true, source: { path: '/usr/lib/libc.so' } } })
    expect(events.filter(e => e.event === 'breakpoint')).toEqual([
      { event: 'breakpoint', breakpoint: { line: 4, verified: true, message: undefined, source: 'lib/util.c' } },
    ])
  })
})
