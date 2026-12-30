import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createJsInterpreterAdapter, type JsInterpreterOptions } from '../src/adapters/js-interpreter'
import type { DebugAdapter, DebugEvent, Variable } from '../src/types'

const PROGRAM = `function square(x) {
  var result = x * x;
  return result;
}
var sum = 0;
for (var i = 1; i <= 3; i++) {
  sum = sum + square(i);
}
console.log('sum', sum);`

let adapter: DebugAdapter
let events: DebugEvent[]
let position: number

function create(options?: JsInterpreterOptions) {
  adapter = createJsInterpreterAdapter(options)
  events = []
  position = 0
  adapter.onEvent(e => events.push(e))
}

/** The next event of this kind since the last call. */
async function until<K extends DebugEvent['event']>(kind: K): Promise<Extract<DebugEvent, { event: K }>> {
  for (let i = 0; i < 500; i++) {
    const index = events.findIndex((e, n) => n >= position && e.event === kind)
    if (index >= 0) {
      position = index + 1
      return events[index] as any
    }
    await new Promise(r => setTimeout(r, 2))
  }
  throw new Error(`no ${kind}: ${JSON.stringify(events)}`)
}

const launch = async (code: string, ...lines: number[]) => {
  await adapter.launch({ code, breakpoints: lines.map(line => ({ line })), files: [{ code }] })
  return until('stopped')
}
const go = async (command: 'next' | 'stepIn' | 'stepOut' | 'continue') => {
  await adapter[command]()
  return until('stopped')
}
const trace = async () => (await adapter.stackTrace()).map(f => `${f.name}:${f.line}`)
const show = (variables: Variable[]) => Object.fromEntries(variables.map(v => [v.name, v.value]))
const scope = async (name: string, frame = 1) => {
  const found = (await adapter.scopes(frame)).find(s => s.name === name)!
  return adapter.variables(found.variablesReference)
}
const output = () =>
  events.flatMap(e => (e.event === 'output' ? [[e.category, e.output]] : []))

beforeEach(() => create())

describe('stepping', () => {
  it('stops at the first statement that runs', async () => {
    expect((await launch(PROGRAM)).reason).toBe('entry')
    expect(await adapter.stackTrace()).toEqual([{ id: 1, name: '(program)', line: 5 }])
  })

  it('steps over calls, and through the header of a loop', async () => {
    await launch(PROGRAM)
    const lines = []
    for (let i = 0; i < 5; i++) {
      expect((await go('next')).reason).toBe('step')
      lines.push(await trace())
    }
    expect(lines.flat()).toEqual([6, 7, 6, 7, 6].map(l => `(program):${l}`))
  })

  it('steps into a function and out again', async () => {
    await launch(PROGRAM)
    await go('next')
    await go('next')
    await go('stepIn')
    expect(await trace()).toEqual(['square:2', '(program):7'])
    expect(show(await scope('Local'))).toEqual({ x: '1', result: 'undefined' })
    await go('stepOut')
    expect(await trace()).toEqual(['(program):7'])
    expect(show(await scope('Global')).sum).toBe('0')
    await go('next')
    expect(show(await scope('Global')).sum).toBe('1')
  })

  it('returns to the caller at the end of a function', async () => {
    await launch(PROGRAM, 3)
    await go('continue')
    await go('next')
    expect(await trace()).toEqual(['(program):7'])
  })

  it('a try with a catch is no call', async () => {
    await launch('try {\n  null.x;\n} catch (e) {\n  var a = 1;\n}')
    await go('next')
    await go('next')
    expect(await trace()).toEqual(['(program):4'])
    expect((await adapter.scopes(1)).map(s => s.name)).toEqual(['Catch', 'Global'])
  })

  it('steps through callbacks of built-in functions', async () => {
    await launch('var s = 0;\n[1, 2].forEach(function add(n) {\n  s += n;\n});\ns;')
    await go('next')
    await go('stepIn')
    expect(await trace()).toEqual(['add:3', '(program):2'])
    await go('next')
    await go('next')
    expect(show(await scope('Global')).s).toBe('3')
  })
})

describe('breakpoints', () => {
  it('stops at every pass', async () => {
    await launch(PROGRAM, 3)
    expect((await go('continue')).reason).toBe('breakpoint')
    expect(show(await scope('Local'))).toEqual({ x: '1', result: '1' })
    await go('continue')
    expect(show(await scope('Local'))).toEqual({ x: '2', result: '4' })
    expect(await trace()).toEqual(['square:3', '(program):7'])
  })

  it('stops while stepping over a call', async () => {
    await launch(PROGRAM, 2)
    await go('next')
    await go('next')
    expect((await go('next')).reason).toBe('breakpoint')
    expect(await trace()).toEqual(['square:2', '(program):7'])
  })

  it('stops once per iteration at the header of a loop', async () => {
    await launch('var i = 0;\nwhile (i < 3) {\n  i++;\n}', 2)
    const values = []
    for (let n = 0; n < 4; n++) {
      await go('continue')
      values.push(show(await scope('Global')).i)
    }
    expect(values).toEqual(['0', '1', '2', '3'])
  })

  const hits = async (code: string, line: number) => {
    await launch(code, line)
    let count = 0
    for (;;) {
      await adapter.continue()
      await new Promise(r => setTimeout(r, 5))
      const last = events[events.length - 1]
      if (last.event !== 'stopped') return count
      expect(last.reason).toBe('breakpoint')
      count++
    }
  }

  it.each([
    ['a callback with one line', '0;\n[1, 2, 3].forEach(function (x) {\n  x + 1;\n});', 3, 3],
    ['for in', 'var n = 0;\nfor (var k in { a: 1, b: 2, c: 3 }) {\n  n++;\n}', 3, 3],
    ['for (;;)', 'var i = 0;\nfor (;;) {\n  if (++i > 2) break;\n}', 3, 3],
    ['two calls in one line', 'function id(x) {\n  return x;\n}\n0;\nid(1) + id(2);', 2, 2],
    ['recursion', 'function fib(n) {\n  return n < 2 ? n : fib(n - 1) + fib(n - 2);\n}\n0;\nfib(4);', 2, 9],
    ['a loop in one line', '0;\nfor (var i = 0; i < 3; i++) i;', 2, 4],
    ['two statements in one line, with calls', 'function f() {\n  return 1;\n}\n0;\nf(); f();', 5, 1],
  ])('hits every pass: %s', async (_, code, line, expected) => {
    expect(await hits(code, line)).toBe(expected)
  })

  it('steps through every pass of a loop', async () => {
    await launch('var n = 0;\nfor (var k in { a: 1, b: 2 }) {\n  n++;\n}\nn;')
    const lines = []
    for (let i = 0; i < 4; i++) {
      await go('next')
      lines.push((await adapter.stackTrace())[0].line)
    }
    expect(lines).toEqual([2, 3, 3, 5])
  })

  it('moves to the next line with code', async () => {
    await launch('var a = 1;\n\n// nothing\nvar b = 2;\n')
    expect(await adapter.setBreakpoints([{ line: 1 }, { line: 2 }, { line: 5 }])).toEqual([
      { line: 1, verified: true },
      { line: 4, verified: true },
      { line: 5, verified: false },
    ])
    await go('continue')
    expect(await trace()).toEqual(['(program):4'])
  })
})

describe('values', () => {
  it('shows only the variables of the program', async () => {
    await launch(PROGRAM)
    expect(show(await scope('Global'))).toEqual({ square: 'ƒ square()', sum: 'undefined', i: 'undefined' })
  })

  it('previews and expands objects', async () => {
    await launch(
      `var a = [1, 'b'], o = { n: 1, s: 'x' }, f = function named() {}, u, z = null, e = new TypeError('t'), d = new Date(0);\n0;`
    )
    await go('next')
    const globals = await scope('Global')
    expect(show(globals)).toEqual({
      a: 'Array(2)',
      o: '{…}',
      f: 'ƒ named()',
      u: 'undefined',
      z: 'null',
      e: 'TypeError: t',
      d: '1970-01-01T00:00:00.000Z',
    })
    const children = async (name: string) =>
      show(await adapter.variables(globals.find(v => v.name === name)!.variablesReference))
    expect(await children('a')).toEqual({ 0: '1', 1: '"b"' })
    expect(await children('o')).toEqual({ n: '1', s: '"x"' })
    expect(globals.find(v => v.name === 'u')).toMatchObject({ type: 'undefined', variablesReference: 0 })
  })

  it('cuts long lists', async () => {
    create({ maxChildren: 3 })
    await launch('var a = [1, 2, 3, 4, 5];\n0;')
    await go('next')
    const [a] = await scope('Global')
    expect((await adapter.variables(a.variablesReference)).map(v => v.name)).toEqual(['0', '1', '2', '…'])
  })

  it('shows the variables of callers and of closures', async () => {
    await launch('function outer(a) {\n  return function inner(b) {\n    return a + b;\n  };\n}\nvar f = outer(1);\nf(2);', 3)
    await go('continue')
    expect((await adapter.scopes(1)).map(s => s.name)).toEqual(['Local', 'Closure', 'Global'])
    expect(show(await scope('Closure'))).toEqual({ a: '1' })
    expect((await adapter.scopes(2)).map(s => s.name)).toEqual(['Global'])
  })
})

describe('output and end', () => {
  it('prints and ends', async () => {
    await launch(PROGRAM + '\nconsole.error([1], { a: 1 });')
    await adapter.continue()
    await until('terminated')
    expect(output()).toEqual([
      ['stdout', 'sum 14\n'],
      ['stderr', '[1] {"a":1}\n'],
    ])
  })

  it('keeps the page alive in an endless loop, which can be paused and ended', async () => {
    await launch('while (true) {}')
    await adapter.continue()
    await new Promise(r => setTimeout(r, 20))
    await adapter.pause()
    expect((await until('stopped')).reason).toBe('pause')
    expect(await trace()).toEqual(['(program):1'])
    await adapter.continue()
    await adapter.terminate()
    await until('terminated')
    await new Promise(r => setTimeout(r, 20))
    expect(events.filter(e => e.event === 'terminated')).toHaveLength(1)
    expect(events[events.length - 1].event).toBe('terminated')
  })

  it('waits for timers', async () => {
    await launch('setTimeout(function later() {\n  console.log("x");\n}, 5);', 2)
    await go('continue')
    expect((await trace())[0]).toBe('later:2')
    await adapter.continue()
    await until('terminated')
    expect(output()).toEqual([['stdout', 'x\n']])
  })

  it('stops where an error was thrown', async () => {
    await launch('function f(n) {\n  throw new Error("bad " + n);\n}\nf(1);')
    const stopped = await go('continue')
    expect(stopped).toMatchObject({ reason: 'exception', description: 'Error: bad 1' })
    expect(output()).toEqual([['stderr', 'Error: bad 1\n']])
    expect(await trace()).toEqual(['f:2', '(program):4'])
    expect(show(await scope('Local'))).toEqual({ n: '1' })
    await adapter.next()
    await until('terminated')
  })

  it('does not confuse an error with an older one that was caught', async () => {
    create({
      globals: (i, g) =>
        i.setProperty(g, 'fail', i.createNativeFunction(() => {
          throw new Error('native')
        })),
    })
    await launch('function risky() {\n  throw 1;\n}\ntry {\n  risky();\n} catch (e) {}\nfail();')
    expect((await go('continue')).description).toContain('native')
    expect(await trace()).toEqual(['(program):7'])
  })

  it('prints cyclic objects', async () => {
    await launch('var a = {};\na.a = a;\nconsole.log(a);')
    await adapter.continue()
    await until('terminated')
    expect(output()).toEqual([['stdout', '{…}\n']])
  })

  it('is fast enough for long loops', async () => {
    await launch('for (var i = 0; i < 30000; i++) {}')
    const pauses = vi.spyOn(globalThis, 'setTimeout')
    const done = new Promise<void>(resolve => adapter.onEvent(e => e.event === 'terminated' && resolve()))
    await adapter.continue()
    await done
    expect(pauses.mock.calls.length).toBeLessThan(60)
    pauses.mockRestore()
  })

  it('has no wrong name for anonymous callbacks', async () => {
    await launch('[1].forEach(function () {\n  0;\n});', 2)
    await go('continue')
    expect((await trace())[0]).toBe('anonymous:2')
  })

  it('does not run out of memory in an endless recursion', async () => {
    create({ maxDepth: 50 })
    await launch('try {\n  null.x;\n} catch (e) {}\nfunction f() {\n  f();\n}\nf();')
    expect((await go('continue')).description).toContain('Maximum call stack size exceeded')
    expect((await trace())[0]).toBe('f:5')
  })

  it('rejects a syntax error', async () => {
    await expect(adapter.launch({ code: 'var x = ;', breakpoints: [], files: [{ code: 'var x = ;' }] })).rejects.toThrow(/SyntaxError: .*\(1:8\)/)
    expect(events).toEqual([])
  })

  it('ends at once if there is nothing to run', async () => {
    await adapter.launch({ code: 'function f() {}', breakpoints: [], files: [{ code: 'function f() {}' }] })
    await until('terminated')
  })

  it('runs again, without events of the first run', async () => {
    await launch('while (true) {}')
    await adapter.continue()
    await launch(PROGRAM)
    await new Promise(r => setTimeout(r, 20))
    expect(events[events.length - 1]).toMatchObject({ event: 'stopped', reason: 'entry' })
  })

  it('takes functions of the host', async () => {
    const seen: unknown[] = []
    create({
      globals(interpreter, global) {
        interpreter.setProperty(global, 'tell', interpreter.createNativeFunction((x: unknown) => void seen.push(x)))
      },
    })
    await launch('tell(7);')
    await adapter.continue()
    await until('terminated')
    expect(seen).toEqual([7])
  })
})
