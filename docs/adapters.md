# Writing a debug adapter

An adapter runs the program and answers questions about it. The interface is
`DebugAdapter` in [src/types.ts](../src/types.ts). It uses the terms of the
[Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/)
(DAP), but with plain async methods.

## The rules

- Lines start at 1. The first frame of `stackTrace()` is the innermost one.
- `launch` starts the program and stops it at the first line. It resolves when
  the program was accepted and rejects, for example, with a syntax error. It gets
  `code` of the first file and `files`, all of them with their names; an adapter
  for one language without files needs `code` only.
- After `next`, `stepIn`, `stepOut` and `continue` the program counts as
  running, until the adapter emits `stopped` or `terminated`. The methods
  resolve at once, they do not wait for the stop.
- After a new `launch`, no event of an earlier program may arrive: it would be taken for one of the new program.
- `setBreakpoints` always gets the complete list and answers in the same order.
  Report the line where the breakpoint really is, the dot in the editor moves
  there. `verified: false` draws a hollow dot.
- `variablesReference` is a number of your choice that stands for the children of a
  value, 0 for none. It has to be valid until the program continues.
- The `source` of a frame or breakpoint is the name of its file, as given in
  `files`; `undefined` stands for the first file. A name that is not in `files`
  is shown to the user as another source. Breakpoints of `setBreakpoints` carry
  the `source` of their file in the same way.
- `capabilities` are read when the overlay is attached.
- Yield to the event loop in long runs (`await new Promise(r => setTimeout(r))`),
  otherwise the page freezes and `pause` never arrives.

`src/adapters/js-interpreter.ts` is a complete example.

## A generic pattern for interpreters

Interpreters that can execute single steps need one loop for all commands:

```ts
async function run(mode, start = { line, depth }) {
  while (step()) {
    if (!atNewStatement()) continue
    if (breakpoints.has(line)) return stop('breakpoint')
    if (mode === 'stepIn' && (line !== start.line || depth > start.depth)) return stop('step')
    if (mode === 'next' && (depth < start.depth || (depth === start.depth && line !== start.line))) return stop('step')
    if (mode === 'stepOut' && depth < start.depth) return stop('step')
  }
  emit({ event: 'terminated' })
}
```

The following sections are starting points for planned adapters. They are
derived from the sources of these projects and **not implemented yet**.

## JSCPP (C++ in the browser)

The template [LiaTemplates/JSCPP](https://github.com/LiaTemplates/JSCPP) steps through
programs already, in `src/debug.js`:

| Adapter | JSCPP |
|---|---|
| `launch` | `JSCPP.run(code, null, { ...config, debug: true })` returns the debugger |
| one step | `debugger.next()`, anything but `false` means that the program has ended |
| current line | `debugger.nextNode().sLine` |
| depth, frames | entries of `debugger.rt.scope` whose `$name` starts with `function `, `method `, `constructor ` or `destructor ` |
| `scopes` | the entries of `rt.scope` from this function on, and `rt.scope[0]` for the global variables |
| `variables` | `scope.variables`, with `formatValue` of the template as `value` |

The lines of the calling functions are not part of `rt.scope`: remember the current
line whenever the depth grows. `evaluate` can be left out.

## Skulpt (Python in the browser)

Skulpt can interrupt a program before every statement:

- `Sk.configure({ debugging: true, breakpoints: (filename, line, column) => boolean })`:
  the function is asked before every statement, `true` suspends the program.
- `Sk.misceval.asyncToPromise(run, { 'Sk.debug': suspension => promise })`: the
  program continues when the promise resolves.
- A suspension is a chain over `child`, one element per frame from the outermost to the
  innermost, each with `$filename` and `$lineno`.

So `breakpoints` returns `true` always while stepping and decides by line for
`continue`; the handler emits `stopped` and keeps the `resolve` function for the next
command. The length of the chain is the depth. Local variables are in `$tmps` and `$loc`
of an element, global ones in `$gbl`; the names may be mangled (`_$rw$`), use `Sk.unfixReserved`.

## gdb in the CodeRunner (C, C++, Rust, Fortran, …)

gdb speaks DAP since version 14, so `createDapAdapter` does the work. Only a transport is
missing that carries the messages through the `exec`, `stdin` and `stdout` messages of the
CodeRunner:

```js
import { createDapAdapter, ContentLengthParser, frameContentLength } from 'ace-debugger/adapters/dap'

createDapAdapter({
  prepare: code => uploadAndCompile(code), // `data`, then `compile` with `gcc -g -O0 main.c -o a.out`
  transport: () => {
    const messages = new Set()
    const parser = new ContentLengthParser(message => messages.forEach(listener => listener(message)))
    exec(`sh -c 'stty raw -echo; exec gdb -q -i=dap'`, chunk => parser.push(chunk))
    return {
      send: message => stdin(frameContentLength(message)),
      onMessage: listener => (messages.add(listener), () => messages.delete(listener)),
      close: () => stop(),
    }
  },
  launch: () => ({ program: 'a.out', stopAtBeginningOfMainSubprogram: true }),
})
```

`uploadAndCompile`, `exec`, `stdin` and `stop` stand for the CodeRunner client. In a LiaScript
course the script of the code block attaches the adapter to the editors of the block with the
names of the `data` files, in the order of `@input(0)`, `@input(1)`, …; the output goes into
the terminal:

```js
send.debug(["main.c", "util.c"], adapter)
```

To be checked there:

- The CodeRunner starts programs in a terminal (pexpect), which changes line ends and
  cuts long lines. `stty raw -echo` is meant to turn this off.
- gdb has to be installed in the image, and `ptrace` has to be allowed in the container.
- The output of the program arrives as `output` event of gdb, together with messages of gdb itself
  (`Breakpoint 1 … pending`), both as `stdout`, and often only at the end, since it is written to a pipe.
- Add `onClose` to the transport, so that the session ends when gdb does.
- Input for the program needs a way of its own.

### What was tested with gdb

gdb 18.1 and `demo/c/hello.c`, over `tools/dap-stdio-bridge.mjs`: stop in `main`, step,
breakpoint in a function, step out, `evaluate`, end and restart.

```sh
gcc -g -O0 -o /tmp/hello demo/c/hello.c
node tools/dap-stdio-bridge.mjs --port 4711 -- gdb -q -i=dap
```

```js
createDapAdapter({
  transport: () => webSocketTransport('ws://localhost:4711'),
  launch: () => ({ program: '/tmp/hello', stopAtBeginningOfMainSubprogram: true }),
  source: { path: 'hello.c' },
})
```

Without `-q` the program output starts with the welcome text of gdb.
