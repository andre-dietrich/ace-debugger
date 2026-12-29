import { describe, it, expect, vi } from 'vitest'
import { findAction, registerCommands, resolveKeys } from '../src/commands'
import { DEFAULT_KEYS } from '../src/types'
import { createFakeEditor } from './fake-ace'

describe('resolveKeys', () => {
  it('has defaults, can be turned off or changed in parts', () => {
    expect(resolveKeys(undefined)).toEqual(DEFAULT_KEYS)
    expect(resolveKeys(true)).toEqual(DEFAULT_KEYS)
    expect(resolveKeys(false)).toBeNull()
    expect(resolveKeys({ stepIn: 'Alt-I' })).toEqual({ ...DEFAULT_KEYS, stepIn: 'Alt-I' })
  })
})

describe('findAction', () => {
  const find = (event: Partial<KeyboardEvent>, keys = {}) =>
    findAction({ ...DEFAULT_KEYS, ...keys }, { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, code: '', ...event } as KeyboardEvent)

  it('tells keys with and without modifiers apart', () => {
    expect(find({ key: 'F10' })).toBe('next')
    expect(find({ key: 'F11' })).toBe('stepIn')
    expect(find({ key: 'F11', shiftKey: true })).toBe('stepOut')
    expect(find({ key: 'F10', ctrlKey: true })).toBeUndefined()
    expect(find({ key: 'a' })).toBeUndefined()
  })

  it('knows the notation of Ace', () => {
    expect(find({ key: 'J', ctrlKey: true, shiftKey: true }, { next: 'Ctrl-Shift-J' })).toBe('next')
    expect(find({ key: 'j', metaKey: true }, { next: 'Ctrl-J' })).toBe('next')
    expect(find({ key: 'ˆ', code: 'KeyI', altKey: true }, { stepIn: 'Alt-I' })).toBe('stepIn')
    expect(find({ key: 'F8' }, { next: 'F7|F8' })).toBe('next')
  })
})

describe('registerCommands', () => {
  const names = Object.keys(DEFAULT_KEYS) as (keyof typeof DEFAULT_KEYS)[]
  const actions = Object.fromEntries(names.map(n => [n, vi.fn()])) as any

  it('binds every action, also in a read-only editor, until removed', () => {
    const editor = createFakeEditor()
    const remove = registerCommands(editor, { ...DEFAULT_KEYS, next: 'Ctrl-J' }, actions)
    const { commands } = editor.commands
    expect(Object.keys(commands).sort()).toEqual(names.map(n => `acedbg-${n}`).sort())
    expect(Object.values(commands).every(c => c.readOnly)).toBe(true)
    expect(commands['acedbg-next'].bindKey).toEqual({ win: 'Ctrl-J', mac: 'Command-J' })
    commands['acedbg-next'].exec()
    expect(actions.next).toHaveBeenCalledTimes(1)
    remove()
    expect(commands).toEqual({})
  })
})
