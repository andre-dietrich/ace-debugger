import type { AceCommand, AceEditorLike } from './ace-types'
import { DEFAULT_KEYS, type KeyMap } from './types'

export function resolveKeys(option: boolean | Partial<KeyMap> | undefined): KeyMap | null {
  if (option === false) return null
  return { ...DEFAULT_KEYS, ...(typeof option === 'object' ? option : {}) }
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
