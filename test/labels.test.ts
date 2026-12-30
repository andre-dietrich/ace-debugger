import { describe, it, expect } from 'vitest'
import { DEFAULT_LABELS, format } from '../src/labels'

describe('labels', () => {
  it('fills placeholders', () => {
    expect(format('Stopped at line {line}{name}', { line: 7, name: ' in main' })).toBe('Stopped at line 7 in main')
  })

  it('leaves unknown placeholders untouched', () => {
    expect(format('{a} {b}', { a: 1 })).toBe('1 {b}')
  })

  it('has every key', () => {
    expect(Object.keys(DEFAULT_LABELS).sort()).toEqual(
      [
        'start', 'restart', 'continue', 'next', 'stepIn', 'stepOut', 'pause', 'stop', 'toggleBreakpoint', 'toolbar',
        'callStack', 'variables', 'watch', 'addWatch', 'watchPlaceholder', 'removeWatch', 'noVariables', 'idle',
        'starting', 'running', 'stoppedAt', 'finished', 'changed', 'stopped', 'inFunction', 'announceLine', 'announceChanged', 'wasValue', 'changedValue', 'breakpoint', 'breakpointSet', 'breakpointRemoved', 'breakpointMoved', 'breakpointUnreachable', 'errorPrefix', 'otherSource',
      ].sort()
    )
  })
})
