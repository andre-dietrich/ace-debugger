// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { attachDebugger, type AttachOptions, type DebuggerHandle } from '../src/index'
import { createFakeAdapter, settle, type FakeAdapter } from './fake-adapter'
import { createFakeEditor, FakeRange, type FakeEditor } from './fake-ace'

let editor: FakeEditor
let adapter: FakeAdapter
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
let handles: DebuggerHandle[] = []
const attach = (options: Partial<AttachOptions> = {}) => {
  const handle = attachDebugger(editor, { adapter, ...options })
  handles.push(handle)
  return handle
}
const own = () => document.querySelectorAll('body [class*=acedbg-]')

beforeEach(() => {
  ;(globalThis as any).ace = { require: () => ({ Range: FakeRange }) }
  document.body.innerHTML = '<div id="editor"></div><div id="side"></div><div id="top"></div>'
  editor = createFakeEditor({ container: $('#editor')! })
  adapter = createFakeAdapter()
})
afterEach(() => {
  for (const handle of handles.splice(0)) handle.destroy()
  delete (globalThis as any).ace
})

describe('attachDebugger', () => {
  it('puts the toolbar over the editor and the panel below it, without moving the editor', () => {
    attach()
    expect($('body > #editor > .acedbg-toolbar--overlay')).not.toBeNull()
    expect(editor.container.nextElementSibling!.className).toBe('acedbg-panel-host')
    expect($('.acedbg-panel-host > .acedbg-panel')).not.toBeNull()
  })

  it('uses the containers of the host and leaves them in place', () => {
    const handle = attach({ panelContainer: $('#side')!, toolbarContainer: $('#top')! })
    expect($('#top > .acedbg-toolbar')!.classList.contains('acedbg-toolbar--overlay')).toBe(false)
    expect($('#side > .acedbg-panel')).not.toBeNull()
    expect($('.acedbg-panel-host')).toBeNull()
    handle.destroy()
    expect($('#side')!.childElementCount + $('#top')!.childElementCount).toBe(0)
  })

  it('can leave out every part', () => {
    attach({ panel: false, toolbar: false, keyboard: false })
    expect(own()).toHaveLength(0)
    expect(editor.commands.commands).toEqual({})
  })

  it('handles breakpoints without a session', () => {
    const handle = attach()
    const changed = vi.fn()
    handle.breakpoints = [2, 5]
    handle.on('breakpointsChange', changed)
    handle.toggleBreakpoint(7)
    expect(changed).toHaveBeenCalledWith([2, 5, 7])
    expect(Object.keys(editor.session.drawn())).toEqual(['1', '4', '6'])
  })

  it('reports state and output, and tells where it has stopped', async () => {
    const onStateChange = vi.fn()
    const onOutput = vi.fn()
    const handle = attach({ onStateChange, onOutput })
    await handle.start()
    expect($('.acedbg-status')!.textContent).toBe('Starting …')
    adapter.emit({ event: 'output', category: 'stdout', output: 'hi\n' })
    adapter.emit({ event: 'stopped', reason: 'exception', description: 'Error: bad' })
    await settle()
    expect(onStateChange.mock.calls).toEqual([['starting'], ['stopped']])
    expect(handle.state).toBe('stopped')
    expect(onOutput).toHaveBeenCalledWith({ event: 'output', category: 'stdout', output: 'hi\n' })
    expect($('.acedbg-status')!.textContent).toBe('Stopped at line 3 in square: Error: bad')
    adapter.emit({ event: 'terminated' })
    expect($('.acedbg-status')!.textContent).toBe('Program finished')
  })

  it.each([
    ['signal', undefined, 'Stopped at line 3 in square: signal'],
    ['signal', 'SIGSEGV', 'Stopped at line 3 in square: SIGSEGV'],
    ['breakpoint', 'Breakpoint 1', 'Stopped at line 3 in square'],
  ])('tells unusual reasons: %s %s', async (reason, description, expected) => {
    await attach().start()
    adapter.emit({ event: 'stopped', reason, description })
    await settle()
    expect($('.acedbg-status')!.textContent).toBe(expected)
  })

  it('knows when it has stopped nowhere', async () => {
    await attach().start()
    adapter.frames = []
    adapter.emit({ event: 'stopped', reason: 'pause' })
    await settle()
    expect($('.acedbg-status')!.textContent).toBe('Stopped')
  })

  it('shows why a launch has failed', async () => {
    adapter.launch.mockRejectedValueOnce(new Error('syntax'))
    await attach().start()
    await settle()
    expect($('.acedbg-status')!.textContent).toBe('Debugger: syntax')
  })

  it('steps with buttons and keys, and translates', async () => {
    const handle = attach({ labels: { next: 'Weiter' } })
    await handle.start()
    adapter.emit({ event: 'stopped', reason: 'entry' })
    await settle()
    $('[aria-label=Weiter]')!.click()
    expect(adapter.next).toHaveBeenCalledTimes(1)
    adapter.emit({ event: 'stopped', reason: 'step' })
    await settle()
    editor.commands.commands['acedbg-stepIn'].exec()
    expect(adapter.stepIn).toHaveBeenCalledTimes(1)
  })

  it('F5 also starts the program', () => {
    attach()
    editor.commands.commands['acedbg-continue'].exec()
    expect(adapter.launch).toHaveBeenCalledTimes(1)
  })

  it('follows the theme of the editor', async () => {
    attach()
    editor.container.classList.add('ace_dark')
    await new Promise(r => setTimeout(r))
    expect($('.acedbg-panel')!.classList.contains('acedbg-dark')).toBe(true)
    expect($('.acedbg-toolbar')!.classList.contains('acedbg-dark')).toBe(true)
  })

  it('destroy leaves nothing behind', async () => {
    const handle = attach()
    handle.breakpoints = [2]
    await handle.start()
    adapter.emit({ event: 'stopped', reason: 'entry' })
    await settle()
    handle.destroy()
    handle.destroy()
    await settle()
    adapter.emit({ event: 'stopped', reason: 'step' })
    expect(adapter.terminate).toHaveBeenCalledTimes(1)
    expect(own()).toHaveLength(0)
    expect(editor.commands.commands).toEqual({})
    expect(editor.session.getMarkers()).toEqual({})
    expect(editor.session.gutterDecorations).toEqual({})
    expect(editor.session.drawn()).toEqual({})
    expect(editor.listenerCount() + editor.session.listenerCount() + adapter.listenerCount()).toBe(0)
    expect(editor.getReadOnly()).toBe(false)
    expect(document.getElementById('acedbg-style')).toBeNull()
  })

  it('needs ace', () => {
    delete (globalThis as any).ace
    expect(() => attach()).toThrow('pass the ace module')
    expect(own()).toHaveLength(0)
  })
})
