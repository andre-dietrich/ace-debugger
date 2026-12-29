// The part of JS-Interpreter that the adapter uses, internals included

export interface AstNode {
  type: string
  loc?: { start: { line: number; column: number }; source?: string }
  [key: string]: any
}
export interface InterpreterObject {
  properties: Record<string, unknown>
  getter: Record<string, unknown>
  class: string
  data?: unknown
  proto: InterpreterObject | null
  node?: AstNode
  nativeFunc?: Function
  asyncFunc?: Function
}
export interface Scope {
  object: InterpreterObject
  parentScope: Scope | null
}
export interface State {
  node: AstNode
  scope: Scope
  done?: boolean
  doneExec_?: boolean
  func_?: InterpreterObject
}
export interface Interpreter {
  step(): boolean
  getStateStack(): State[]
  getGlobalScope(): Scope
  createNativeFunction(fn: Function): InterpreterObject
  createAsyncFunction(fn: Function): InterpreterObject
  nativeToPseudo(value: unknown): unknown
  pseudoToNative(value: unknown): unknown
  getProperty(object: unknown, name: string): unknown
  setProperty(object: InterpreterObject, name: string, value: unknown): void
  unwind(type: number, value: unknown, label?: string): void
  ast: AstNode
  paused_: boolean
  POLYFILL_TIMEOUT: number
}

export type InterpreterConstructor = new (
  code: string,
  init?: (interpreter: Interpreter, global: InterpreterObject) => void
) => Interpreter
