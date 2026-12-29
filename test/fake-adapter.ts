import { vi } from 'vitest'
import type { Breakpoint, Capabilities, DebugAdapter, DebugEvent, Scope, StackFrame, Variable } from '../src/types'

export function createFakeAdapter() {
  const listeners = new Set<(event: DebugEvent) => void>()
  const adapter = {
    capabilities: {} as Capabilities,
    frames: [
      { id: 1, name: 'square', line: 3 },
      { id: 2, name: 'main', line: 7 },
    ] as StackFrame[],
    scopesByFrame: {
      1: [
        { name: 'Local', variablesReference: 10 },
        { name: 'Global', variablesReference: 11 },
      ],
      2: [{ name: 'Global', variablesReference: 11 }],
    } as Record<number, Scope[]>,
    variablesByRef: {
      10: [
        { name: 'x', value: '3', type: 'number', variablesReference: 0 },
        { name: 'result', value: '9', variablesReference: 0 },
      ],
      11: [{ name: 'list', value: 'Array(1)', variablesReference: 12 }],
      12: [{ name: '0', value: '5', variablesReference: 0 }],
    } as Record<number, Variable[]>,
    launch: vi.fn<DebugAdapter['launch']>(async () => {}),
    setBreakpoints: vi.fn<DebugAdapter['setBreakpoints']>(async list =>
      list.map(({ line }): Breakpoint => ({ line, verified: true }))
    ),
    continue: vi.fn(async () => {}),
    next: vi.fn(async () => {}),
    stepIn: vi.fn(async () => {}),
    stepOut: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    terminate: vi.fn(async () => {}),
    dispose: vi.fn(),
    stackTrace: vi.fn(async () => adapter.frames),
    scopes: vi.fn(async (id: number) => adapter.scopesByFrame[id] ?? []),
    variables: vi.fn(async (ref: number) => adapter.variablesByRef[ref] ?? []),
    evaluate: vi.fn<NonNullable<DebugAdapter['evaluate']>>(async () => ({ result: '4', variablesReference: 0 })),
    onEvent(listener: (event: DebugEvent) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    emit(event: DebugEvent) {
      for (const listener of [...listeners]) listener(event)
    },
    listenerCount: () => listeners.size,
  }
  return adapter satisfies DebugAdapter
}

export type FakeAdapter = ReturnType<typeof createFakeAdapter>

/** Lets all promises settle that do not wait for a timer. */
export async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
