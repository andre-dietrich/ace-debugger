import { describe, it, expect } from 'vitest'
import { markChanged } from '../src/tree'

const variables = [
  { name: 'x', value: '3', variablesReference: 0 },
  { name: 'result', value: '9', variablesReference: 0 },
]

describe('markChanged', () => {
  it('new variables are not changed, but remembered', () => {
    const current = new Map<string, string>()
    const rows = markChanged(new Map(), current, 'square/Local', variables)
    expect(rows.map(r => [r.key, r.changed])).toEqual([
      ['square/Local/x', false],
      ['square/Local/result', false],
    ])
    expect(current.get('square/Local/x')).toBe('3')
  })

  it('finds other values than before', () => {
    const previous = new Map([
      ['square/Local/x', '3'],
      ['square/Local/result', '0'],
    ])
    expect(markChanged(previous, new Map(), 'square/Local', variables).map(r => r.changed)).toEqual([false, true])
  })
})
