import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BreakpointStore } from '../src/breakpoints'
import { DebugController } from '../src/controller'
import { DEFAULT_LABELS } from '../src/labels'
import { CurrentLineMarker } from '../src/marker'
import type { OutputEvent, SessionState, StoppedInfo } from '../src/types'
import { createFakeAdapter, settle, type FakeAdapter } from './fake-adapter'
import { createFakeEditor, FakeRange, type FakeEditor } from './fake-ace'

let editor: FakeEditor
let adapter: FakeAdapter
let controller: DebugController
let states: SessionState[]
let stops: StoppedInfo[]
let outputs: OutputEvent[]

function setup(options: Parameters<typeof createFakeEditor>[0] = {}) {
  editor = createFakeEditor(options)
  adapter = createFakeAdapter()
  controller = new DebugController({
    editor,
    adapter,
    breakpoints: new BreakpointStore(editor),
    marker: new CurrentLineMarker(editor, FakeRange),
    labels: DEFAULT_LABELS,
  })
  states = []
  stops = []
  outputs = []
  controller.events.on('stateChange', s => states.push(s))
  controller.events.on('stopped', s => stops.push(s))
  controller.events.on('output', o => outputs.push(o))
}

const marked = () => Object.values(editor.session.getMarkers()).map(m => [m.clazz, m.range.startRow])
const stopAt = async (reason = 'step') => {
  adapter.emit({ event: 'stopped', reason })
  await settle()
}
const run = async () => {
  await controller.start()
  await stopAt('entry')
}

beforeEach(() => {
  vi.useFakeTimers()
  setup()
})
afterEach(() => void vi.useRealTimers())

describe('a session', () => {
  it('launches the code with 1-based breakpoints and locks the editor', async () => {
    controller.breakpoints = [2, 5]
    await controller.start()
    expect(controller.state).toBe('starting')
    expect(editor.getReadOnly()).toBe(true)
    expect(adapter.launch).toHaveBeenCalledWith({
      code: editor.session.getValue(),
      breakpoints: [{ line: 2 }, { line: 5 }],
      files: [{ name: undefined, code: editor.session.getValue() }],
    })
  })

  it('shows where it has stopped', async () => {
    await run()
    expect(controller.state).toBe('stopped')
    expect(stops).toMatchObject([
      { reason: 'entry', frames: adapter.frames, frameId: 1, scopes: adapter.scopesByFrame[1] },
    ])
    expect(await stops[0].variables(10)).toEqual(adapter.variablesByRef[10])
    expect(marked()).toEqual([['acedbg-current-line', 2]])
  })

  it('counts as running from the request on, with or without a continued event', async () => {
    await run()
    const step = controller.next()
    expect(controller.state).toBe('running')
    expect(marked()).toEqual([])
    await step
    adapter.emit({ event: 'continued' })
    expect(adapter.next).toHaveBeenCalledTimes(1)
    await stopAt()
    expect(states).toEqual(['starting', 'stopped', 'running', 'stopped'])
    expect(marked()).toHaveLength(1)
  })

  it('is stopped again when the adapter rejects a step', async () => {
    await run()
    adapter.next.mockRejectedValueOnce(new Error('cannot step'))
    await controller.next()
    expect(controller.state).toBe('stopped')
    expect(marked()).toEqual([['acedbg-current-line', 2]])
    expect(outputs[0]).toMatchObject({ category: 'stderr', output: expect.stringContaining('cannot step') })
  })

  it('ignores commands that do not fit to the state', async () => {
    await controller.next()
    await controller.pause()
    await controller.stop()
    await run()
    await controller.pause()
    expect(adapter.next).not.toHaveBeenCalled()
    expect(adapter.pause).not.toHaveBeenCalled()
    expect(adapter.terminate).not.toHaveBeenCalled()
  })

  it.each([false, true])('restores readOnly=%s at the end', async readOnly => {
    setup({ readOnly })
    await run()
    adapter.emit({ event: 'terminated' })
    expect(controller.state).toBe('terminated')
    expect(marked()).toEqual([])
    expect(editor.getReadOnly()).toBe(readOnly)
  })

  it('ignores a stack that arrives after the program went on', async () => {
    await run()
    let resolve!: (frames: typeof adapter.frames) => void
    adapter.stackTrace.mockReturnValueOnce(new Promise(r => (resolve = r)))
    adapter.emit({ event: 'stopped', reason: 'step' })
    adapter.emit({ event: 'continued' })
    resolve(adapter.frames)
    await settle()
    expect(controller.state).toBe('running')
    expect(marked()).toEqual([])
    expect(stops).toHaveLength(1)
  })

  it('survives an adapter without a stack', async () => {
    await controller.start()
    adapter.stackTrace.mockRejectedValueOnce(new Error('boom'))
    await stopAt()
    expect(controller.state).toBe('stopped')
    expect(marked()).toEqual([])
    expect(stops[0].frames).toEqual([])
    expect(outputs[0]).toMatchObject({ category: 'stderr', output: expect.stringContaining('boom') })
  })

  it('ends when the launch fails', async () => {
    const errors: string[] = []
    controller.events.on('error', e => errors.push(e))
    adapter.launch.mockRejectedValueOnce(new Error('syntax'))
    await controller.start()
    expect(controller.state).toBe('terminated')
    expect(editor.getReadOnly()).toBe(false)
    expect(errors).toEqual(['Debugger: syntax'])
  })
})

describe('stop and restart', () => {
  it('stops even if the adapter does not report the end', async () => {
    await run()
    const stopping = controller.stop()
    await settle()
    expect(adapter.terminate).toHaveBeenCalledTimes(1)
    expect(controller.state).toBe('stopped')
    vi.advanceTimersByTime(2000)
    await stopping
    expect(controller.state).toBe('terminated')
  })

  it('waits for a pending launch', async () => {
    let launched!: () => void
    adapter.launch.mockReturnValueOnce(new Promise(r => (launched = r)))
    void controller.start()
    const stopping = controller.stop()
    void controller.stop()
    await settle()
    expect(adapter.terminate).not.toHaveBeenCalled()
    launched()
    await settle()
    adapter.emit({ event: 'stopped', reason: 'entry' })
    expect(controller.state).toBe('starting')
    adapter.emit({ event: 'terminated' })
    await stopping
    expect(adapter.terminate).toHaveBeenCalledTimes(1)
    expect(controller.state).toBe('terminated')
  })

  it('restarts after the old session has ended', async () => {
    await run()
    states.length = 0
    const restarting = controller.start()
    await settle()
    expect(adapter.launch).toHaveBeenCalledTimes(1)
    adapter.emit({ event: 'terminated' })
    await restarting
    expect(adapter.launch).toHaveBeenCalledTimes(2)
    expect(states).toEqual(['terminated', 'starting'])
  })

  it('stays destroyed, also in the middle of a restart', async () => {
    await run()
    const restarting = controller.start()
    controller.destroy()
    await vi.advanceTimersByTimeAsync(5000)
    await restarting
    await controller.start()
    controller.breakpoints = [3]
    expect(adapter.launch).toHaveBeenCalledTimes(1)
    expect(editor.getReadOnly()).toBe(false)
  })

  it('destroy ends the session', async () => {
    await run()
    controller.destroy()
    await settle()
    expect(adapter.terminate).toHaveBeenCalledTimes(1)
    expect(adapter.dispose).toHaveBeenCalledTimes(1)
    expect(adapter.listenerCount()).toBe(0)
    expect(marked()).toEqual([])
    expect(editor.getReadOnly()).toBe(false)
  })
})

describe('frames', () => {
  it('marks the line of a selected caller', async () => {
    await run()
    const selected = vi.fn()
    controller.events.on('frameSelected', selected)
    await controller.selectFrame(2)
    expect(selected).toHaveBeenCalledWith({ frameId: 2, scopes: adapter.scopesByFrame[2] })
    expect(controller.selectedFrameId).toBe(2)
    expect(marked()).toEqual([['acedbg-frame-line', 6]])
    await controller.selectFrame(1)
    expect(marked()).toEqual([['acedbg-current-line', 2]])
  })

  it('marks nothing in other sources', async () => {
    adapter.frames = [{ id: 1, name: 'printf', line: 3, source: 'libc.c' }]
    await run()
    expect(controller.state).toBe('stopped')
    expect(marked()).toEqual([])
  })

  it('evaluates in the selected frame', async () => {
    await run()
    await expect(controller.evaluate('x')).rejects.toThrow()
    adapter.capabilities = { supportsEvaluate: true }
    await controller.selectFrame(2)
    expect(await controller.evaluate('x')).toMatchObject({ result: '4' })
    expect(adapter.evaluate).toHaveBeenCalledWith('x', 2)
  })
})

describe('cursor', () => {
  it('goes to the line of the selected frame', async () => {
    await run()
    expect(editor.cursor).toEqual({ row: 2, column: 0 })
    await controller.selectFrame(2)
    expect(editor.cursor).toEqual({ row: 6, column: 0 })
  })
})

describe('breakpoints', () => {
  it('drops lines that do not exist any more', async () => {
    controller.breakpoints = [2, 40]
    await controller.start()
    expect(adapter.launch.mock.calls[0][0].breakpoints).toEqual([{ line: 2 }])
    expect(controller.breakpoints).toEqual([2])
  })

  it('follows the adapter to another line, without asking it again', async () => {
    const changes: number[][] = []
    controller.breakpoints = [2]
    controller.events.on('breakpointsChange', c => changes.push(c))
    adapter.setBreakpoints.mockResolvedValueOnce([{ line: 3, verified: true }])
    await run()
    expect(changes).toEqual([[3]])
    expect(adapter.setBreakpoints).toHaveBeenCalledTimes(1)
  })

  it('tells what the user and the adapter did', async () => {
    const seen: unknown[] = []
    controller.events.on('breakpointToggled', e => seen.push(e))
    controller.events.on('breakpointPlaced', e => seen.push(e))
    controller.toggleBreakpoint(2)
    controller.toggleBreakpoint(2)
    controller.breakpoints = [2, 5]
    expect(seen).toEqual([
      { line: 2, isSet: true },
      { line: 2, isSet: false },
    ])
    seen.length = 0
    adapter.setBreakpoints.mockResolvedValue([
      { line: 3, verified: true },
      { line: 5, verified: false },
    ])
    await run()
    expect(seen).toEqual([
      { requested: 2, line: 3, verified: true },
      { requested: 5, line: 5, verified: false },
    ])
    seen.length = 0
    adapter.setBreakpoints.mockResolvedValue([
      { line: 3, verified: true },
      { line: 5, verified: false },
      { line: 8, verified: true },
    ])
    controller.toggleBreakpoint(8)
    await settle()
    expect(seen).toEqual([{ line: 8, isSet: true }])
  })

  it('sends changes during a session only', async () => {
    editor.cursor = { row: 4, column: 0 }
    controller.toggleBreakpoint()
    expect(controller.breakpoints).toEqual([5])
    expect(adapter.setBreakpoints).not.toHaveBeenCalled()
    await run()
    controller.toggleBreakpoint(8)
    await settle()
    expect(adapter.setBreakpoints).toHaveBeenLastCalledWith([{ line: 5 }, { line: 8 }])
  })

  it('shows what the adapter could not place, until the session ends', async () => {
    controller.breakpoints = [2, 4]
    adapter.setBreakpoints.mockResolvedValueOnce([
      { line: 2, verified: true },
      { line: 4, verified: false },
    ])
    const unverified = () =>
      Object.entries(editor.session.drawn()).filter(([, c]) => c.includes('--unverified')).map(([row]) => +row)
    await run()
    expect(unverified()).toEqual([3])
    adapter.emit({ event: 'breakpoint', breakpoint: { line: 2, verified: false } })
    expect(unverified()).toEqual([1, 3])
    adapter.emit({ event: 'breakpoint', breakpoint: { line: 4, verified: true } })
    expect(unverified()).toEqual([1])
    adapter.emit({ event: 'terminated' })
    expect(unverified()).toEqual([])
  })
})
