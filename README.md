# ace-debugger

Turns an [Ace](https://ace.c9.io) editor into a debugger: breakpoints in the gutter, the
current line, step buttons, call stack, variables and watches. It knows no programming
language. An *adapter* runs the program, so the same overlay works for an interpreter in
the browser and for gdb on a server.

```
┌───────────────────────── ▷ ▶ ↷ ↓ ↑ ■ Stopped at line 3 in square ┐
│   1  int square(int x) {                                         │
│ ● 2    int result = x * x;                                       │
│ ➤ 3    return result;                                            │
│   4  }                                                           │
└──────────────────────────────────────────────────────────────────┘
  Variables                          Call stack
  ▾ Local                              square 3
      x       3                        main   7
      result  9 *
```

## Install

```sh
npm install ace-debugger ace-builds js-interpreter
```

`js-interpreter` is needed only for the JavaScript adapter.

The package is not on npm yet. Until then, build it from the source: `npm install && npm run build && npm pack`
creates a file that `npm install` accepts in place of `ace-debugger`.

## Quick start

```js
import ace from 'ace-builds'
import { attachDebugger } from 'ace-debugger'
import { createJsInterpreterAdapter } from 'ace-debugger/adapters/js-interpreter'

const editor = ace.edit('editor')

const dbg = attachDebugger(editor, {
  ace,
  adapter: createJsInterpreterAdapter(),
  onOutput: ({ output }) => console.log(output),
})
```

With script tags, the builds `dist/index.iife.js`, `dist/adapters/js-interpreter.iife.js` and
`dist/adapters/dap.iife.js` define `AceDebugger`, `AceDebuggerJsInterpreter` and `AceDebuggerDap`.
The JavaScript adapter then uses the global `Interpreter`.

## Options

| Option | Default | |
|---|---|---|
| `adapter` | required | runs the program |
| `ace` | global `ace` | the Ace module |
| `panelContainer` | new element below the editor | element for call stack, variables and watches |
| `toolbarContainer` | floats in the upper right corner of the editor | element for the buttons |
| `panel`, `toolbar` | `true` | `false` leaves it out |
| `keyboard` | `true` | `false`, or an object with other keys |
| `simple` | `false` | for beginners: no steps into and out of functions, no call stack |
| `labels` | English | texts, see `DEFAULT_LABELS` |
| `onOutput` | | output of the program: `{ category, output }` |
| `onStateChange` | | `idle`, `starting`, `running`, `stopped`, `terminated` |
| `files` | one file without a name | the names of the files, one per editor, see below |

The editor element is never moved. A panel beside the code is a matter of your layout: pass
an element as `panelContainer`. Do this always if a framework like Elm or React manages the
surrounding DOM, since it does not expect a new sibling.

The editor is read-only during a session.

A program of several files gets several editors, one per file:

```js
attachDebugger([mainEditor, utilEditor], { adapter, files: ['main.c', 'util.c'] })
```

The adapter reports the file of every stack frame and breakpoint by its name, the session marks
the line in the matching editor and sends the breakpoints of every editor with the name of its
file. Toolbar and panel exist once, at the first editor. A name the session has no editor for is
shown as another source.

## Methods

| | |
|---|---|
| `start()`, `stop()` | `start()` during a session restarts the program |
| `continue()`, `next()`, `stepIn()`, `stepOut()`, `pause()` | |
| `state` | see `onStateChange` |
| `breakpoints` | lines of the first file, starting at 1, read and write |
| `breakpointsOf(file)` | lines of the file with this index |
| `toggleBreakpoint(line?, file?)` | default: the line of the cursor in the first file |
| `selectFrame(id)` | |
| `on(event, listener)` | `stateChange`, `breakpointsChange`, `stopped`, `output`; returns a function that unsubscribes |
| `detach(file?)` | removes everything from the editor of the file, default: from all; the program goes on |
| `attach(editor, options?)` | shows a file in an editor again; options: `file` (index, default 0), `panelContainer`, `toolbarContainer`, `panel`, `toolbar`, `keyboard`, default: the last ones |
| `destroy()` | removes everything and ends the session |

`detach()` and `attach()` are for pages that rebuild their DOM, like a slide that is left and
visited again: the program keeps running without an editor, and `attach()` shows it in the new
one, including the stopped line and the values. `start()` needs an editor for every file.

`stopped` carries `frames`, `scopes` and a function `variables(reference)`, enough for a panel
of your own together with `panel: false`.

## Keys

| | |
|---|---|
| F5 | start, continue |
| F10 | step over |
| F11, Shift-F11 | step into, step out |
| F6 | pause |
| Shift-F5 | stop |
| F9 | toggle a breakpoint |

They work while the editor, the panel or the buttons have the focus. Browsers can claim some of them: F11 switches to
full screen, F10 can open the menu, F6 can move the focus. Choose others if that matters:

```js
attachDebugger(editor, { adapter, keyboard: { stepIn: 'Alt-I', stepOut: 'Alt-O' } })
```

## Adapters

**JavaScript**, `ace-debugger/adapters/js-interpreter`: runs ES5 code in the browser with
[JS-Interpreter](https://github.com/NeilFraser/JS-Interpreter), isolated from the page.
Options: `globals(interpreter, global)` to add functions, `timeSlice`, `maxChildren`, `maxDepth`.

**DAP**, `ace-debugger/adapters/dap`: connects to every debugger that speaks the
[Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/), such as gdb.

```js
import { createDapAdapter, webSocketTransport } from 'ace-debugger/adapters/dap'

createDapAdapter({
  transport: () => webSocketTransport('ws://localhost:4711'),
  launch: code => ({ program: '/tmp/hello', stopAtBeginningOfMainSubprogram: true }),
  source: { path: 'hello.c' },
})
```

| Option | |
|---|---|
| `transport` | a function that connects, called for every launch; a single `Transport` works for one launch only |
| `launch` or `attach` | returns the arguments of the request, they depend on the debugger |
| `source` | the source of the first file, if its name does not match: `{ path }`, `{ sourceReference }` or a function. A path without a directory matches the file name |
| `breakpointSource` | the source for breakpoints of the first file, if `source` is a function |
| `prepare` | runs before every launch, e.g. to upload and compile the code |
| `threadId` | default: the thread that has stopped |

Files are matched by their name without directory, so `files: ['main.c']` of `attachDebugger`
finds `/tmp/build/main.c` of the debugger, and breakpoints go to the source `{ path: 'main.c' }`.

If the program has not stopped 500 ms after the launch, the adapter pauses it. Pass
`stopOnEntry: false` in the launch arguments to let it run.

`webSocketTransport(url, { framing })` expects one JSON message per frame, or the raw stream of a
debugger with `framing: 'content-length'`. For local tests, `tools/dap-stdio-bridge.mjs` in the
repository connects a debugger that uses stdin and stdout. A debugger can run any
command on its machine: never offer such a connection to the open internet without a sandbox.

**Your own**: see `docs/adapters.md` in the repository.

## Styling

Set these properties on any element around the editor:

`--acedbg-accent`, `--acedbg-bp`, `--acedbg-arrow`, `--acedbg-current-bg`, `--acedbg-frame-bg`,
`--acedbg-panel-bg`, `--acedbg-panel-fg`, `--acedbg-border`

The defaults follow the light or dark theme of the editor. The styles are inserted into the page;
if a Content Security Policy forbids this, load `ace-debugger/style.css`.

## Accessibility

Everything can be done with the keyboard. The debugger keys also work in the panel and on the buttons,
and the call stack and the variables are operated with the arrow keys, which do not scroll or
switch the page.

For screen readers, a live region tells

- where the program has stopped, with the code of the line and the values that have changed,
- errors, exceptions and the end of the program,
- breakpoints that are set, removed, moved by the debugger or cannot be reached,
- a breakpoint in the line to which the cursor moves.

The cursor follows the program, so that a screen reader can read on at the current line. Changed values
show the value they had before in addition to the color. All texts can be translated with `labels`.

## Development

```sh
npm run dev     # demo at http://localhost:4173
npm run check   # types, tests, build, size
npm run e2e     # browser tests, once before: npx playwright install chromium
```

## License

MIT
