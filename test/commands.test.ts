import { describe, it, expect, vi } from 'vitest'
import { registerCommands, resolveKeys } from '../src/commands'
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
