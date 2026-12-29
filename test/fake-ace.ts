import { vi } from 'vitest'
import type { AceCommand, Delta } from '../src/ace-types'

function events() {
  const listeners = new Map<string, Set<(...args: any[]) => any>>()
  return {
    on(name: string, fn: (...args: any[]) => any) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(fn)
    },
    off(name: string, fn: (...args: any[]) => any) {
      listeners.get(name)?.delete(fn)
    },
    fire(name: string, payload: unknown) {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(payload)
    },
    listenerCount: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  }
}

export class FakeRange {
  constructor(
    public startRow: number,
    public startColumn: number,
    public endRow: number,
    public endColumn: number
  ) {}
}

export function createFakeSession(lines: string[] = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)) {
  const { on, off, fire, listenerCount } = events()
  const breakpoints: string[] = []
  const markers: Record<number, { range: FakeRange; clazz: string; type?: string }> = {}
  const gutterDecorations: Record<number, string[]> = {}
  let nextId = 1
  return {
    on,
    off,
    listenerCount,
    gutterDecorations,
    getValue: () => lines.join('\n'),
    getLength: () => lines.length,
    setBreakpoint: (row: number, className: string) => void (breakpoints[row] = className),
    clearBreakpoint: (row: number) => void delete breakpoints[row],
    getBreakpoints: () => breakpoints,
    /** row -> class of every drawn breakpoint */
    drawn: () => ({ ...breakpoints }) as Record<number, string>,
    addMarker(range: FakeRange, clazz: string, type?: string) {
      markers[nextId] = { range, clazz, type }
      return nextId++
    },
    removeMarker: (id: number) => void delete markers[id],
    getMarkers: () => markers,
    addGutterDecoration: (row: number, className: string) =>
      void (gutterDecorations[row] = [...(gutterDecorations[row] ?? []), className]),
    removeGutterDecoration(row: number, className: string) {
      const rest = (gutterDecorations[row] ?? []).filter(c => c !== className)
      if (rest.length) gutterDecorations[row] = rest
      else delete gutterDecorations[row]
    },
    _emit(name: 'change', delta: Delta) {
      const n = delta.end.row - delta.start.row
      if (delta.action === 'insert') lines.splice(delta.start.row, 0, ...Array(n).fill(''))
      else lines.splice(delta.start.row, n)
      fire(name, delta)
    },
  }
}

export type FakeSession = ReturnType<typeof createFakeSession>

export function createFakeEditor(options: { lines?: string[]; readOnly?: boolean; container?: HTMLElement } = {}) {
  const { on, off, fire, listenerCount } = events()
  let readOnly = options.readOnly ?? false
  const commands: Record<string, AceCommand> = {}
  const editor = {
    on,
    off,
    listenerCount,
    container: options.container ?? ({} as HTMLElement),
    session: createFakeSession(options.lines),
    cursor: { row: 0, column: 0 },
    visible: [0, 20],
    getReadOnly: () => readOnly,
    setReadOnly: (value: boolean) => void (readOnly = value),
    getCursorPosition: () => editor.cursor,
    commands: {
      commands,
      addCommand: (command: AceCommand) => void (commands[command.name] = command),
      removeCommand: (command: AceCommand | string) =>
        void delete commands[typeof command === 'string' ? command : command.name],
    },
    renderer: {
      scrollToLine: vi.fn(),
      getFirstFullyVisibleRow: () => editor.visible[0],
      getLastFullyVisibleRow: () => editor.visible[1],
    },
    /** swaps the session like Ace does */
    setSession(session: FakeSession) {
      const oldSession = editor.session
      editor.session = session
      fire('changeSession', { session, oldSession })
    },
    _emit: fire,
  }
  return editor
}

export type FakeEditor = ReturnType<typeof createFakeEditor>

export function gutterClick(row: number, { button = 0, target = '' } = {}) {
  return {
    getDocumentPosition: () => ({ row, column: 0 }),
    getButton: () => button,
    stop: vi.fn(),
    domEvent: { target: { classList: { contains: (name: string) => name === target } } },
  }
}
