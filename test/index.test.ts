// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { attachDebugger, type AttachOptions, type DebuggerHandle } from '../src/index'
import { createFakeAdapter, settle, type FakeAdapter } from './fake-adapter'
import { createFakeEditor, FakeRange, gutterClick, type FakeEditor } from './fake-ace'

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
    expect([...own()].map(e => e.className)).toEqual(['acedbg-announcer'])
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

  describe('for screen readers', () => {
    const said = async () => {
      await new Promise(r => setTimeout(r, 130))
      return $('.acedbg-announcer')!.textContent!.trim()
    }
    const stop = async (reason = 'step') => {
      adapter.emit({ event: 'stopped', reason })
      await settle()
    }

    it('tells line, function, code and changed values', async () => {
      await attach().start()
      await stop()
      expect(await said()).toBe('Line 3 in square: line 3')
      adapter.variablesByRef[10] = [
        { name: 'x', value: '3', variablesReference: 0 },
        { name: 'result', value: '16', variablesReference: 0 },
      ]
      await stop()
      expect(await said()).toBe('Line 3 in square: line 3. Changed: result 16')
    })

    it('works without toolbar and panel', async () => {
      await attach({ toolbar: false, panel: false }).start()
      await stop()
      expect(await said()).toBe('Line 3 in square: line 3')
      adapter.emit({ event: 'terminated' })
      expect(await said()).toBe('Program finished')
    })

    it('does not wait for slow variables', async () => {
      adapter.variables.mockReturnValue(new Promise(() => {}))
      await attach().start()
      await stop()
      await new Promise(r => setTimeout(r, 300))
      expect(await said()).toBe('Line 3 in square: line 3')
    })

    it('says nothing about values that come after the program went on', async () => {
      await attach().start()
      await stop()
      let answer = (_: unknown) => {}
      adapter.variables.mockReturnValue(new Promise(resolve => (answer = resolve)) as any)
      await stop()
      await new Promise(r => setTimeout(r, 300))
      $('[data-action=next]')!.click()
      answer([{ name: 'x', value: '99', variablesReference: 0 }])
      expect(await said()).not.toContain('99')
    })

    it('does not read code of other sources', async () => {
      adapter.frames = [{ id: 1, name: 'printf', line: 3, source: 'libc.c' }]
      await attach().start()
      await stop()
      expect(await said()).toBe('Stopped at line 3 in printf (libc.c)')
    })

    it('tells errors and unusual reasons', async () => {
      await attach().start()
      adapter.emit({ event: 'stopped', reason: 'exception', description: 'Error: bad' })
      await settle()
      expect(await said()).toBe('Error: bad. Line 3 in square: line 3')
      adapter.next.mockRejectedValueOnce(new Error('no'))
      $('[data-action=next]')!.click()
      expect(await said()).toBe('Debugger: no')
    })

    it('tells changes of breakpoints, but not while typing', async () => {
      const handle = attach()
      handle.toggleBreakpoint(5)
      expect(await said()).toBe('Breakpoint set, line 5')
      editor.session._emit('change', { action: 'insert', start: { row: 0, column: 0 }, end: { row: 1, column: 0 } })
      expect(await said()).toBe('Breakpoint set, line 5')
      handle.toggleBreakpoint(6)
      expect(await said()).toBe('Breakpoint removed, line 6')
      handle.toggleBreakpoint(2)
      adapter.setBreakpoints.mockResolvedValueOnce([{ line: 4, verified: true }])
      await said()
      await handle.start()
      expect(await said()).toContain('Breakpoint moved from line 2 to line 4')
    })

    it('tells when the cursor comes to a breakpoint', async () => {
      attach().breakpoints = [5]
      const move = (row: number) => {
        editor.cursor = { row, column: 0 }
        editor._emit('changeSelection', undefined)
      }
      move(3)
      expect(await said()).toBe('')
      move(4)
      expect(await said()).toBe('Breakpoint')
    })
  })

  it('the keys work in the panel and on the buttons, too', async () => {
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    await attach().start()
    adapter.emit({ event: 'stopped', reason: 'step' })
    await settle()
    const press = (target: string, key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      $(target)!.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(press('[role=treeitem]', 'F10')).toBe(true)
    expect(adapter.next).toHaveBeenCalledTimes(1)
    adapter.emit({ event: 'stopped', reason: 'step' })
    await settle()
    expect(press('[data-action=stop]', 'F11')).toBe(true)
    expect(adapter.stepIn).toHaveBeenCalledTimes(1)
    expect(press('[data-action=stop]', 'Tab')).toBe(false)
    expect(outside).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outside)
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

describe('detach and attach', () => {
  it('keeps the session while the view moves to another editor', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="second"></div><div id="second-panel"></div>')
    const second = createFakeEditor({ container: $('#second')! })
    const handle = attach()
    handle.breakpoints = [2]
    await handle.start()
    adapter.emit({ event: 'stopped', reason: 'breakpoint' })
    await settle()

    handle.detach()
    expect(own().length).toBe(0)
    expect(editor.getReadOnly()).toBe(false)
    expect(editor.session.getMarkers()).toEqual({})
    expect(handle.state).toBe('stopped')
    expect(adapter.terminate).not.toHaveBeenCalled()
    expect(handle.breakpoints).toEqual([2])
    handle.breakpoints = [2, 5]
    expect(adapter.setBreakpoints).toHaveBeenLastCalledWith([{ line: 2 }, { line: 5 }])

    const stopped = vi.fn()
    handle.on('stopped', stopped)
    handle.attach(second, { panelContainer: $('#second-panel')! })
    expect(second.getReadOnly()).toBe(true)
    expect(Object.keys(second.session.drawn())).toEqual(['1', '4'])
    expect(Object.values(second.session.getMarkers()).map(({ range }) => range.startRow)).toEqual([2])
    expect($('#second > .acedbg-toolbar .acedbg-status')!.textContent).toBe('Stopped at line 3 in square')
    expect(stopped).toHaveBeenCalledTimes(1)
    await settle()
    expect($('#second-panel')!.textContent).toContain('result')
    await handle.next()
    expect(adapter.next).toHaveBeenCalled()
    expect(second.getReadOnly()).toBe(true)
  })

  it('ends the session on destroy, also without a view', async () => {
    const handle = attach()
    await handle.start()
    adapter.emit({ event: 'stopped', reason: 'entry' })
    await settle()
    handle.detach()
    handle.destroy()
    await settle()
    expect(adapter.terminate).toHaveBeenCalled()
    expect(handle.state).toBe('terminated')
    handle.attach(editor)
    expect(own().length).toBe(0)
  })
})

describe('several files', () => {
  let second: FakeEditor
  const rows = (editor: FakeEditor) => Object.values(editor.session.getMarkers()).map(({ range }) => range.startRow)
  const said = async () => {
    await new Promise(r => setTimeout(r, 130))
    return $('.acedbg-announcer')!.textContent!.trim()
  }
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="second"></div>')
    second = createFakeEditor({ container: $('#second')!, lines: ['int helper() {', '  return 1;', '}'] })
  })
  const attachBoth = () => {
    const handle = attachDebugger([editor, second], { adapter, files: ['main.c', 'util.c'] })
    handles.push(handle)
    return handle
  }

  it('has one toolbar and one panel, at the first editor', () => {
    attachBoth()
    expect(document.querySelectorAll('.acedbg-toolbar').length).toBe(1)
    expect(document.querySelectorAll('.acedbg-panel').length).toBe(1)
    expect($('#editor > .acedbg-toolbar')).not.toBeNull()
    expect($('#editor + .acedbg-panel-host')).not.toBeNull()
    expect(document.querySelectorAll('.acedbg-announcer').length).toBe(1)
  })

  it('launches all files and names the file of every breakpoint', async () => {
    const handle = attachBoth()
    handle.breakpoints = [2]
    second._emit('guttermousedown', gutterClick(1))
    expect(handle.breakpointsOf(1)).toEqual([2])
    expect(Object.keys(second.session.drawn())).toEqual(['1'])
    await handle.start()
    expect(adapter.launch).toHaveBeenCalledWith({
      code: editor.session.getValue(),
      breakpoints: [
        { line: 2, source: 'main.c' },
        { line: 2, source: 'util.c' },
      ],
      files: [
        { name: 'main.c', code: editor.session.getValue() },
        { name: 'util.c', code: second.session.getValue() },
      ],
    })
    expect(editor.getReadOnly()).toBe(true)
    expect(second.getReadOnly()).toBe(true)
    handle.toggleBreakpoint(3, 1)
    expect(adapter.setBreakpoints).toHaveBeenLastCalledWith([
      { line: 2, source: 'main.c' },
      { line: 2, source: 'util.c' },
      { line: 3, source: 'util.c' },
    ])
    adapter.emit({ event: 'terminated' })
    expect(second.getReadOnly()).toBe(false)
  })

  it('marks and reads the line in the editor of the file', async () => {
    const handle = attachBoth()
    await handle.start()
    adapter.frames = [
      { id: 1, name: 'helper', line: 2, source: 'util.c' },
      { id: 2, name: 'main', line: 7, source: 'main.c' },
      { id: 3, name: 'start', line: 1, source: 'crt0.s' },
    ]
    adapter.emit({ event: 'stopped', reason: 'breakpoint' })
    await settle()
    expect(rows(editor)).toEqual([])
    expect(rows(second)).toEqual([1])
    expect(second.cursor.row).toBe(1)
    expect($('.acedbg-status')!.textContent).toBe('Stopped at line 2 in helper')
    expect(await said()).toBe('Line 2 in helper: return 1;')

    await handle.selectFrame(2)
    expect(rows(editor)).toEqual([6])
    expect(rows(second)).toEqual([])
    await handle.selectFrame(3)
    expect(rows(editor)).toEqual([])
    expect(rows(second)).toEqual([])
  })

  it('detaches and attaches one file', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="third"></div>')
    const third = createFakeEditor({ container: $('#third')!, lines: second.session.getValue().split('\n') })
    const handle = attachBoth()
    handle.toggleBreakpoint(2, 1)
    await handle.start()
    adapter.frames = [{ id: 1, name: 'helper', line: 2, source: 'util.c' }]
    adapter.emit({ event: 'stopped', reason: 'breakpoint' })
    await settle()

    handle.detach(1)
    expect(second.getReadOnly()).toBe(false)
    expect(rows(second)).toEqual([])
    expect($('.acedbg-toolbar')).not.toBeNull()
    expect(handle.breakpointsOf(1)).toEqual([2])

    handle.attach(third, { file: 1 })
    expect(third.getReadOnly()).toBe(true)
    expect(Object.keys(third.session.drawn())).toEqual(['1'])
    expect(rows(third)).toEqual([1])

    handle.detach()
    expect(own().length).toBe(0)
    expect(handle.state).toBe('stopped')
  })
})
