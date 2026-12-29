import untyped from 'js-interpreter'
import type { AstNode, Interpreter, InterpreterConstructor, InterpreterObject, Scope as JsScope, State } from './js-interpreter-types'
import type { Breakpoint, DebugAdapter, DebugEvent, Scope, SourceBreakpoint, StackFrame, Variable } from '../types'

export type { Interpreter, InterpreterObject }

export type JsInterpreterOptions = {
  /** milliseconds until the page gets its turn */
  timeSlice?: number
  /** shown entries of an array or object */
  maxChildren?: number
  /** calls until an endless recursion is reported */
  maxDepth?: number
  /** Adds functions for the programs, might be called more than once. */
  globals?: (interpreter: Interpreter, global: InterpreterObject) => void
}

const JsInterpreter: InterpreterConstructor = untyped

type Mode = 'entry' | 'next' | 'stepIn' | 'stepOut' | 'continue'

/** The statements that have started since the program came to the line. */
type Visit = { line: number; nodes: Set<AstNode> }

/** The stack where the program has stopped; `calls` are the indexes of the calling states. */
type Snapshot = { stack: State[]; calls: number[] }

const MAX_FRAMES = 100
/** steps between two looks at the clock */
const STEPS_PER_CHECK = 200
const COMPLETION_THROW = 4
const HIDDEN = new Set(['arguments', 'this'])

const isUserCode = ({ loc }: AstNode) => loc?.source === 'code'

/** Statements where a step can end. */
const isStatement = (node: AstNode) =>
  /Statement$|^VariableDeclaration$/.test(node.type) && node.type !== 'BlockStatement' && node.type !== 'EmptyStatement'

/** The program jumps back to the header of a loop, although no statement starts there. */
const isLoopHeader = (node: AstNode, parent: AstNode | undefined) =>
  !!parent && /^(For|While|DoWhile)Statement$/.test(parent.type) && (node === parent.test || node === parent.update)

type Analysis = {
  /** where a breakpoint is possible */
  lines: Set<number>
  /** body of a function -> its name */
  functions: Map<AstNode, string>
}

function analyze(node: AstNode, result: Analysis, parent?: AstNode): Analysis {
  if (isStatement(node) || isLoopHeader(node, parent)) result.lines.add(node.loc!.start.line)
  if (node.type.startsWith('Function') && node.id) result.functions.set(node.body, node.id.name)
  for (const name of Object.keys(node)) {
    const child = node[name]
    if (name === 'loc' || !child || typeof child !== 'object') continue
    for (const part of Array.isArray(child) ? child : [child])
      if (typeof part?.type === 'string') analyze(part, result, node)
  }
  return result
}

const isObject = (value: unknown): value is InterpreterObject =>
  typeof value === 'object' && value !== null && 'properties' in value

const isFunction = (value: InterpreterObject) => value.class === 'Function'

function preview(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (!isObject(value)) return String(value)
  if (isFunction(value)) return `ƒ ${value.node?.id?.name ?? value.properties.name ?? ''}()`
  if (value.class === 'Array') return `Array(${value.properties.length})`
  if (value.class === 'Error') return errorText(value)
  if (value.data instanceof Date) return isNaN(+value.data) ? 'Invalid Date' : value.data.toISOString()
  if (value.data !== undefined && value.data !== null) return String(value.data)
  return value.class === 'Object' ? '{…}' : value.class
}

function errorText(error: InterpreterObject): string {
  const get = (name: string) => {
    for (let o: InterpreterObject | null = error; o; o = o.proto) if (name in o.properties) return o.properties[name]
  }
  return `${get('name')}: ${get('message')}`
}

/** A named function expression has a scope that holds only its name. */
const isOwnName = ({ properties }: InterpreterObject, name: string) => {
  const value = properties[name]
  return isObject(value) && isFunction(value) && value.node?.type === 'FunctionExpression' && value.node.id?.name === name
}

const typeOf = (value: unknown) =>
  value === null ? 'null' : isObject(value) ? (isFunction(value) ? 'function' : value.class) : typeof value

/** One run of a program. */
class Run {
  isEnded = false
  isPaused = false
  private interpreter: Interpreter
  private stack: State[]
  private calls: number[] = []
  /** stack at the last `throw`, the interpreter unwinds it before it reports the error */
  private thrown: (Snapshot & { value: unknown }) | null = null
  /** the error of a `throw` that nobody has caught */
  private uncaught: unknown
  private snapshot: Snapshot = { stack: [], calls: [] }
  private references: InterpreterObject[] = []
  private lines: number[]
  private functions: Analysis['functions']
  private breakpoints = new Set<number>()
  /** the line where every active call is, the index is its depth */
  private visits: Visit[] = []
  private hasFailed = false

  constructor(
    code: string,
    private options: Required<Pick<JsInterpreterOptions, 'timeSlice' | 'maxChildren' | 'maxDepth'>>,
    init: (interpreter: Interpreter, global: InterpreterObject) => void,
    private builtins: Set<string>,
    private emit: (event: DebugEvent) => void
  ) {
    const interpreter = (this.interpreter = new JsInterpreter(code, init))
    this.stack = interpreter.getStateStack()
    const { lines, functions } = analyze(interpreter.ast, { lines: new Set(), functions: new Map() })
    this.lines = [...lines].sort((a, b) => a - b)
    this.functions = functions
    // otherwise one step runs all of the interpreter's own JavaScript code
    interpreter.POLYFILL_TIMEOUT = 0

    const { unwind } = interpreter
    interpreter.unwind = (type, value, label) => {
      // an error that passes a `finally` is thrown again
      if (type === COMPLETION_THROW && this.thrown?.value !== value)
        this.thrown = { stack: [...this.stack], calls: [...this.calls], value }
      try {
        unwind.call(interpreter, type, value, label)
      } catch (error) {
        this.uncaught = error
        throw error
      }
    }
  }

  setBreakpoints(requested: SourceBreakpoint[]): Breakpoint[] {
    const placed = requested.map(({ line }) => {
      const actual = this.lines.find(l => l >= line)
      return { line: actual ?? line, verified: actual !== undefined }
    })
    this.breakpoints = new Set(placed.filter(b => b.verified).map(b => b.line))
    return placed
  }

  // ---- running ----

  async run(mode: Mode): Promise<void> {
    if (this.hasFailed) return this.end()
    const start = { line: this.line(this.stack.length), depth: this.calls.length }
    this.isPaused = false
    let sliceEnd = Date.now() + this.options.timeSlice

    for (let steps = 1; !this.isEnded; steps++) {
      const { length } = this.stack
      const top = this.stack[length - 1]
      let isRunning
      try {
        isRunning = this.interpreter.step()
      } catch (error) {
        return this.fail(error)
      }
      if (!isRunning) return this.end()
      this.updateCalls(length)
      if (this.calls.length > this.options.maxDepth)
        return this.fail(new RangeError('Maximum call stack size exceeded'))

      const reason = this.stopReason(mode, start, length)
      if (reason) return this.stop(reason)

      // a timer or an asynchronous function of the host is awaited
      const isWaiting = this.interpreter.paused_ || (top === this.stack[this.stack.length - 1] && top.node.type === 'Program' && top.done)
      if (isWaiting || (steps % STEPS_PER_CHECK === 0 && Date.now() >= sliceEnd)) {
        await new Promise(resolve => setTimeout(resolve))
        sliceEnd = Date.now() + this.options.timeSlice
        if (this.isPaused && !this.isEnded) return this.stop('pause')
      }
    }
  }

  end(): void {
    if (this.isEnded) return
    this.isEnded = true
    this.emit({ event: 'terminated' })
  }

  // One step pushes at most one state, but can remove many
  private updateCalls(previousLength: number): void {
    const { stack, calls } = this
    // a call that is on top again has returned
    while (calls.length && calls[calls.length - 1] >= stack.length - 1) calls.pop()
    if (stack.length <= previousLength) return
    const caller = stack[previousLength - 1]
    const isUserCall = caller.doneExec_ && caller.func_?.node && isUserCode(caller.func_.node)
    const isTimer = caller.node.type === 'Program' && caller.done
    if (isUserCall || isTimer) {
      calls.push(previousLength - 1)
      this.visits.length = calls.length
    }
  }

  private stopReason(mode: Mode, start: { line: number; depth: number }, previousLength: number) {
    const { stack } = this
    const depth = this.calls.length
    if (depth < start.depth && mode !== 'continue') {
      // back in the middle of the calling statement
      return 'step'
    }
    if (stack.length <= previousLength) return null

    const { node } = stack[stack.length - 1]
    if (!isUserCode(node) || !(isStatement(node) || isLoopHeader(node, stack[stack.length - 2]?.node))) return null
    const { line } = node.loc!.start
    // a line is entered again when one of its statements starts a second time
    const visit = this.visits[depth]
    const isNew = visit?.line !== line || visit.nodes.has(node)
    if (isNew) this.visits[depth] = { line, nodes: new Set([node]) }
    else visit.nodes.add(node)

    if (mode === 'entry') return 'entry'
    if (isNew && this.breakpoints.has(line)) return 'breakpoint'
    if (mode === 'stepIn' && (depth > start.depth || isNew)) return 'step'
    if (mode === 'next' && depth === start.depth && isNew) return 'step'
    return null
  }

  private stop(reason: string, description?: string, snapshot?: Snapshot): void {
    this.snapshot = snapshot ?? { stack: [...this.stack], calls: [...this.calls] }
    this.references = []
    this.emit({ event: 'stopped', reason, description })
  }

  private fail(error: unknown): void {
    this.hasFailed = true
    const isError = error instanceof Error
    const text = isError ? `${error.name}: ${error.message}` : String(error)
    this.emit({ event: 'output', category: 'stderr', output: text + '\n' })
    this.stop('exception', text, (error === this.uncaught && this.thrown) || undefined)
  }

  // ---- position ----

  /** Line of the innermost statement of the first `length` states. */
  private line(length: number, stack = this.stack): number {
    for (let i = length - 1; i >= 0; i--) {
      const { node } = stack[i]
      if (isUserCode(node) && (isStatement(node) || isLoopHeader(node, stack[i - 1]?.node))) return node.loc!.start.line
    }
    return 0
  }

  frames(): StackFrame[] {
    const { stack, calls } = this.snapshot
    const frames: StackFrame[] = []
    for (let i = calls.length; i >= 0 && frames.length < MAX_FRAMES; i--) {
      const line = this.line(i === calls.length ? stack.length : calls[i] + 1, stack)
      const call = calls[i - 1]
      const name = i ? this.functionName(stack[call], stack[call + 1]) : '(program)'
      // below a timer there is only the finished program, without a line
      if (line) frames.push({ id: calls.length - i + 1, name, line })
    }
    return frames
  }

  private functionName({ node }: State, body: State): string {
    // built-in functions call their callbacks from code that the user does not see
    const callee = isUserCode(node) ? node.callee : null
    return this.functions.get(body.node) ?? callee?.name ?? callee?.property?.name ?? 'anonymous'
  }

  // ---- values ----

  scopes(frameId: number): Scope[] {
    const { stack, calls } = this.snapshot
    const index = calls.length - frameId + 1
    if (index < 0 || !stack.length) return []
    const inner = stack[index === calls.length ? stack.length - 1 : calls[index]].scope
    const outer = index ? stack[calls[index - 1] + 1].scope : null
    const global = this.interpreter.getGlobalScope()

    const found: Scope[] = []
    let isOutside = false
    for (let scope: JsScope | null = inner; scope && scope !== global; scope = scope.parentScope) {
      const { object } = scope
      const entry = (name: string) => ({ name, variablesReference: this.reference(object) })
      if (scope === outer) found.unshift(entry('Local'))
      else if (!isOutside) found.push(entry('Catch'))
      else if (this.names(object).some(name => !isOwnName(object, name))) found.push(entry('Closure'))
      isOutside ||= scope === outer
    }
    return [...found, { name: 'Global', variablesReference: this.reference(global.object) }]
  }

  variables(reference: number): Variable[] {
    const object = this.references[reference - 1]
    if (!object) return []
    const names = this.names(object)
    const { maxChildren } = this.options
    const variables = names.slice(0, maxChildren).map((name): Variable => {
      if (object.getter[name]) return { name, value: '(getter)', variablesReference: 0 }
      const value = object.properties[name]
      const hasChildren = isObject(value) && this.names(value).length > 0 && !isFunction(value)
      return { name, value: preview(value), type: typeOf(value), variablesReference: hasChildren ? this.reference(value) : 0 }
    })
    if (names.length > maxChildren)
      variables.push({ name: '…', value: `${names.length - maxChildren} more`, variablesReference: 0 })
    return variables
  }

  private names(object: InterpreterObject): string[] {
    const names = Object.keys(object.properties)
    if (object === this.interpreter.getGlobalScope().object) {
      const declared = this.interpreter.ast.variableCache_ ?? {}
      return names.filter(name => name in declared || !this.builtins.has(name))
    }
    return object.proto === null ? names.filter(name => !HIDDEN.has(name)) : names
  }

  private reference(object: InterpreterObject): number {
    const index = this.references.indexOf(object)
    return index >= 0 ? index + 1 : this.references.push(object)
  }
}

/** Debugs JavaScript (ES5) in the browser with JS-Interpreter. */
export function createJsInterpreterAdapter(options: JsInterpreterOptions = {}): DebugAdapter {
  const { timeSlice = 12, maxChildren = 100, maxDepth = 10000, globals } = options
  const listeners = new Set<(event: DebugEvent) => void>()
  const emit = (event: DebugEvent) => {
    for (const listener of [...listeners]) listener(event)
  }
  let builtins: Set<string> | null = null
  let run: Run | null = null

  function init(interpreter: Interpreter, global: InterpreterObject) {
    const text = (value: unknown) => {
      if (!isObject(value)) return String(value)
      if (isFunction(value) || value.class === 'Error') return preview(value)
      try {
        return JSON.stringify(interpreter.pseudoToNative(value)) ?? preview(value)
      } catch {
        return preview(value) // refers to itself
      }
    }
    const print = (category: 'stdout' | 'stderr') =>
      interpreter.createNativeFunction((...values: unknown[]) =>
        emit({ event: 'output', category, output: values.map(text).join(' ') + '\n' })
      )
    const console = interpreter.nativeToPseudo({}) as InterpreterObject
    for (const name of ['log', 'info', 'debug']) interpreter.setProperty(console, name, print('stdout'))
    for (const name of ['error', 'warn']) interpreter.setProperty(console, name, print('stderr'))
    interpreter.setProperty(global, 'console', console)
    interpreter.setProperty(global, 'alert', print('stdout'))
    globals?.(interpreter, global)
  }

  const resume = (mode: Mode) => async () => {
    if (!run) throw new Error('No program is running')
    emit({ event: 'continued' })
    void run.run(mode)
  }

  return {
    capabilities: { supportsStepIn: true, supportsStepOut: true, supportsPause: true, supportsEvaluate: false },

    async launch({ code, breakpoints }) {
      if (run) run.isEnded = true
      run = null
      builtins ??= new Set(Object.keys(new JsInterpreter('', init).getGlobalScope().object.properties))
      try {
        run = new Run(code, { timeSlice, maxChildren, maxDepth }, init, builtins, emit)
      } catch (error) {
        throw new Error(`${(error as Error).name}: ${(error as Error).message}`)
      }
      run.setBreakpoints(breakpoints)
      void run.run('entry')
    },

    async setBreakpoints(breakpoints) {
      return run?.setBreakpoints(breakpoints) ?? breakpoints.map(({ line }) => ({ line, verified: false }))
    },

    next: resume('next'),
    stepIn: resume('stepIn'),
    stepOut: resume('stepOut'),
    continue: resume('continue'),

    async pause() {
      if (run) run.isPaused = true
    },

    async terminate() {
      run?.end()
    },

    stackTrace: async () => run?.frames() ?? [],
    scopes: async frameId => run?.scopes(frameId) ?? [],
    variables: async reference => run?.variables(reference) ?? [],

    onEvent(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
