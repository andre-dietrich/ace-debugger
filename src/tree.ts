import type { Variable } from './types'

export type VariableRow = Variable & { key: string; changed: boolean; previous?: string }

export const keyOf = (prefix: string, name: string) => `${prefix}/${name}`

/**
 * Compares the variables with the values of the previous stop and notes the
 * new values in `current`. Variables that are seen for the first time do not
 * count as changed.
 */
export function markChanged(
  previous: Map<string, string>,
  current: Map<string, string>,
  prefix: string,
  variables: Variable[]
): VariableRow[] {
  return variables.map(variable => {
    const key = keyOf(prefix, variable.name)
    const before = previous.get(key)
    current.set(key, variable.value)
    return { ...variable, key, changed: before !== undefined && before !== variable.value, previous: before }
  })
}
