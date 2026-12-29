import { describe, it, expect, vi, beforeEach } from 'vitest'
import { BreakpointStore, shiftRows } from '../src/breakpoints'
import type { Delta } from '../src/ace-types'
import { createFakeEditor, createFakeSession, gutterClick, type FakeEditor } from './fake-ace'

const delta = (action: Delta['action'], from: [number, number], to: [number, number]): Delta => ({
  action,
  start: { row: from[0], column: from[1] },
  end: { row: to[0], column: to[1] },
})

describe('shiftRows', () => {
  it.each<[string, number[], Delta, number[]]>([
    ['whole lines inserted above shift down', [3, 5], delta('insert', [1, 0], [3, 0]), [5, 7]],
    ['a line break within the line keeps it', [3], delta('insert', [3, 2], [4, 0]), [3]],
    ['a whole line inserted at the line pushes it down', [3], delta('insert', [3, 0], [4, 0]), [4]],
    ['removing the line drops it', [3, 6], delta('remove', [3, 0], [4, 0]), [5]],
    ['removing lines above shifts up', [6], delta('remove', [1, 0], [3, 0]), [4]],
    ['a removal that ends at the line keeps it', [4], delta('remove', [2, 0], [4, 0]), [2]],
    ['a dropped and a kept row do not duplicate', [2, 4], delta('remove', [2, 0], [4, 0]), [2]],
    ['joined lines with two breakpoints keep one', [2, 3], delta('remove', [2, 4], [3, 0]), [2]],
    ['edits within a line change nothing', [2], delta('insert', [1, 3], [1, 5]), [2]],
  ])('%s', (_, rows, change, expected) => expect(shiftRows(rows, change)).toEqual(expected))
})

describe('BreakpointStore', () => {
  let editor: FakeEditor
  let onChange: ReturnType<typeof vi.fn<(rows: number[]) => void>>
  let store: BreakpointStore

  beforeEach(() => {
    editor = createFakeEditor()
    onChange = vi.fn<(rows: number[]) => void>()
    store = new BreakpointStore(editor, onChange)
  })

  it('toggles and draws', () => {
    store.toggle(2)
    expect(editor.session.drawn()).toEqual({ 2: 'acedbg-breakpoint' })
    store.toggle(2)
    expect(editor.session.drawn()).toEqual({})
    expect(onChange.mock.calls).toEqual([[[2]], [[]]])
  })

  it('set sorts, removes duplicates and reports only real changes', () => {
    store.set([5, 2, 5])
    store.set([2, 5])
    expect(store.rows).toEqual([2, 5])
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('a left click on the gutter toggles instead of selecting the line', () => {
    const click = gutterClick(4)
    editor._emit('guttermousedown', click)
    expect(store.rows).toEqual([4])
    expect(click.stop).toHaveBeenCalled()
  })

  it('ignores right clicks and fold widgets', () => {
    for (const click of [gutterClick(4, { button: 2 }), gutterClick(4, { target: 'ace_fold-widget' })]) {
      editor._emit('guttermousedown', click)
      expect(click.stop).not.toHaveBeenCalled()
    }
    expect(store.rows).toEqual([])
  })

  it('follows edits', () => {
    store.set([3])
    onChange.mockClear()
    editor.session._emit('change', delta('insert', [6, 0], [7, 0]))
    expect(onChange).not.toHaveBeenCalled()
    editor.session._emit('change', delta('insert', [1, 0], [2, 0]))
    expect(onChange.mock.calls).toEqual([[[4]]])
    expect(editor.session.drawn()).toEqual({ 4: 'acedbg-breakpoint' })
  })

  it('draws unverified breakpoints differently', () => {
    store.set([2, 3])
    store.setVerified(new Map([[2, false]]))
    expect(editor.session.drawn()).toEqual({
      2: 'acedbg-breakpoint acedbg-breakpoint--unverified',
      3: 'acedbg-breakpoint',
    })
  })

  it('moves to the lines of the adapter and joins duplicates', () => {
    store.set([2, 3, 8])
    onChange.mockClear()
    store.applyAdjustment([
      { requested: 2, actual: 3 },
      { requested: 3, actual: 3 },
    ])
    expect(onChange.mock.calls).toEqual([[[3, 8]]])
    expect(Object.keys(editor.session.drawn())).toEqual(['3', '8'])
  })

  it('keeps the breakpoints of every session', () => {
    const [first, second] = [editor.session, createFakeSession()]
    store.set([2])
    editor.setSession(second)
    expect(store.rows).toEqual([])
    store.toggle(5)
    first._emit('change', delta('insert', [0, 0], [1, 0]))
    expect(store.rows).toEqual([5])
    expect(first.drawn()).toEqual({})
    expect(second.drawn()).toEqual({ 5: 'acedbg-breakpoint' })
    editor.setSession(first)
    expect(store.rows).toEqual([2])
  })

  it('destroy leaves nothing behind', () => {
    store.set([2])
    store.destroy()
    editor._emit('guttermousedown', gutterClick(4))
    store.set([5])
    expect(editor.session.drawn()).toEqual({})
    expect(editor.listenerCount() + editor.session.listenerCount()).toBe(0)
  })
})
