import type { RangeCtor } from './ace-types'

export type AceModule = { require(name: string): any }

export function resolveAce(explicit?: unknown): AceModule {
  const ace = explicit ?? (globalThis as any).ace
  if (!ace) throw new Error('ace-debugger: pass the ace module in options.ace or load ace-builds before attaching')
  return ace as AceModule
}

export function getRange(ace: AceModule): RangeCtor {
  return ace.require('ace/range').Range
}
