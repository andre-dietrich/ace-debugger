import type { AceCommand, AceEditorLike } from './ace-types'
import { DEFAULT_KEYS, type KeyMap } from './types'

export function resolveKeys(option: boolean | Partial<KeyMap> | undefined): KeyMap | null {
  if (option === false) return null
  return { ...DEFAULT_KEYS, ...(typeof option === 'object' ? option : {}) }
}

/** The action of a key press outside of the editor, in the notation of Ace: `Ctrl-Shift-J`, `F7|F8`. */
export function findAction(keys: KeyMap, event: KeyboardEvent): keyof KeyMap | undefined {
  const matches = (binding: string) => {
    const parts = binding.toLowerCase().split('-')
    const key = parts.pop()!
    const has = (...names: string[]) => names.some(name => parts.includes(name))
    return (
      // with Alt, some systems report the special character instead of the letter
      (event.key.toLowerCase() === key || event.code.toLowerCase() === `key${key}`) &&
      event.shiftKey === has('shift') &&
      event.altKey === has('alt', 'option') &&
      (event.ctrlKey || event.metaKey) === has('ctrl', 'command', 'cmd')
    )
  }
  return (Object.keys(keys) as (keyof KeyMap)[]).find(action => keys[action].split('|').some(matches))
}

/** Returns a function that removes the commands. */
export function registerCommands(
  editor: AceEditorLike,
  keys: KeyMap,
  actions: Record<keyof KeyMap, () => void>
): () => void {
  const commands = (Object.keys(DEFAULT_KEYS) as (keyof KeyMap)[]).map(
    (action): AceCommand => ({
      name: `acedbg-${action}`,
      bindKey: { win: keys[action], mac: keys[action].replace('Ctrl', 'Command') },
      readOnly: true,
      exec: () => actions[action](),
    })
  )
  for (const command of commands) editor.commands.addCommand(command)
  return () => {
    for (const command of commands) editor.commands.removeCommand(command)
  }
}
