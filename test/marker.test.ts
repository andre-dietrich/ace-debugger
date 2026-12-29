import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { getRange, resolveAce } from '../src/ace'
import { CurrentLineMarker } from '../src/marker'
import { createFakeEditor, createFakeSession, FakeRange, type FakeEditor } from './fake-ace'

describe('CurrentLineMarker', () => {
  let editor: FakeEditor
  let marker: CurrentLineMarker
  const markers = () =>
    Object.values(editor.session.getMarkers()).map(m => [m.clazz, m.type, m.range.startRow, m.range.endRow])

  beforeEach(() => {
    editor = createFakeEditor()
    marker = new CurrentLineMarker(editor, FakeRange)
  })

  it('marks the whole line and the gutter', () => {
    marker.show(4, 'current')
    expect(markers()).toEqual([['acedbg-current-line', 'fullLine', 4, 4]])
    expect(editor.session.gutterDecorations).toEqual({ 4: ['acedbg-current-gutter'] })
  })

  it('has only one position', () => {
    marker.show(4, 'current')
    marker.show(6, 'frame')
    expect(markers()).toEqual([['acedbg-frame-line', 'fullLine', 6, 6]])
    expect(editor.session.gutterDecorations).toEqual({ 6: ['acedbg-frame-gutter'] })
  })

  it('scrolls only to lines that are not visible', () => {
    marker.show(5, 'current')
    expect(editor.renderer.scrollToLine).not.toHaveBeenCalled()
    marker.show(30, 'current')
    expect(editor.renderer.scrollToLine).toHaveBeenCalledWith(30, true, true)
  })

  it('clears the session it has marked, also after a session change', () => {
    const first = editor.session
    marker.show(4, 'current')
    editor.setSession(createFakeSession())
    marker.clear()
    expect(first.getMarkers()).toEqual({})
    expect(first.gutterDecorations).toEqual({})
  })
})

describe('resolveAce', () => {
  const ace = { require: () => ({ Range: FakeRange }) }
  afterEach(() => void delete (globalThis as any).ace)

  it('prefers the given module over the global one', () => {
    ;(globalThis as any).ace = { require: () => null }
    expect(resolveAce(ace)).toBe(ace)
    expect(getRange(resolveAce(ace))).toBe(FakeRange)
  })

  it('falls back to the global one', () => {
    ;(globalThis as any).ace = ace
    expect(resolveAce()).toBe(ace)
  })

  it('explains what is missing', () => {
    expect(() => resolveAce()).toThrow(
      'ace-debugger: pass the ace module in options.ace or load ace-builds before attaching'
    )
  })
})
