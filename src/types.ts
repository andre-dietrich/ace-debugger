// The adapter interface. Names and shapes follow the Debug Adapter Protocol
// (DAP); all lines are 1-based.

export type Capabilities = {
  /** default true */
  supportsStepIn?: boolean
  /** default true */
  supportsStepOut?: boolean
  /** default false */
  supportsPause?: boolean
  /** default false */
  supportsEvaluate?: boolean
  supportsConditionalBreakpoints?: boolean
}

/** `source`: the file by name, undefined = the first file */
export type SourceBreakpoint = { line: number; condition?: string; source?: string }

export type Breakpoint = { line: number; verified: boolean; message?: string; source?: string }

export type StackFrame = {
  id: number
  name: string
  line: number
  column?: number
  /** the file by name, undefined = the first file; a name without an editor is another source */
  source?: string
}

export type Scope = {
  name: string
  variablesReference: number
  /** is not opened by itself */
  expensive?: boolean
  /** `arguments` and `locals` are opened by themselves, like the first scope */
  presentationHint?: string
}

export type Variable = {
  name: string
  value: string
  type?: string
  /** 0 = has no children */
  variablesReference: number
}

export type EvaluateResult = { result: string; type?: string; variablesReference: number }

export type DebugEvent =
  | { event: 'stopped'; reason: string; description?: string; line?: number }
  | { event: 'continued' }
  | { event: 'terminated'; exitCode?: number }
  | { event: 'output'; category: 'stdout' | 'stderr' | 'console'; output: string }
  | { event: 'breakpoint'; breakpoint: Breakpoint }

export interface DebugAdapter {
  capabilities?: Capabilities
  /**
   * Starts the program and stops it at the first line. The adapter emits
   * `stopped` when it is ready, the promise resolves when the launch was accepted.
   */
  launch(args: {
    /** of the first file */
    code: string
    breakpoints: SourceBreakpoint[]
    /** all files; adapters for one file need `code` only */
    files: { name?: string; code: string }[]
  }): Promise<void>
  /** Replaces all breakpoints; the result has the order of the request. */
  setBreakpoints(breakpoints: SourceBreakpoint[]): Promise<Breakpoint[]>
  continue(): Promise<void>
  next(): Promise<void>
  stepIn(): Promise<void>
  stepOut(): Promise<void>
  pause(): Promise<void>
  terminate(): Promise<void>
  /** Top frame first. */
  stackTrace(): Promise<StackFrame[]>
  scopes(frameId: number): Promise<Scope[]>
  variables(variablesReference: number): Promise<Variable[]>
  evaluate?(expression: string, frameId?: number): Promise<EvaluateResult>
  /** Returns a function that unsubscribes. */
  onEvent(listener: (event: DebugEvent) => void): () => void
  dispose?(): void
}

export type SessionState = 'idle' | 'starting' | 'running' | 'stopped' | 'terminated'

export type OutputEvent = Extract<DebugEvent, { event: 'output' }>

export type StoppedInfo = {
  reason: string
  description?: string
  frames: StackFrame[]
  frameId: number | undefined
  scopes: Scope[]
  variables: (variablesReference: number) => Promise<Variable[]>
}

export type KeyMap = {
  continue: string
  next: string
  stepIn: string
  stepOut: string
  stop: string
  pause: string
  toggleBreakpoint: string
}

export const DEFAULT_KEYS: KeyMap = {
  continue: 'F5',
  next: 'F10',
  stepIn: 'F11',
  stepOut: 'Shift-F11',
  stop: 'Shift-F5',
  pause: 'F6',
  toggleBreakpoint: 'F9',
}
