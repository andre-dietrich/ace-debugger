# ace-debugger: a language-independent debugger overlay for the Ace editor

Date: 2026-12-29. Status: draft for approval.

## Intent

An npm package that turns any existing Ace editor instance into a debugger
front end. The learner sets breakpoints in the gutter, steps through the
program, sees the line that runs next highlighted in the editor itself, and
reads the current variables and the call stack in a panel next to the code.

The package knows nothing about programming languages. A *debug adapter*,
written against a small interface shaped after the Debug Adapter Protocol
(DAP), supplies the execution: it starts the program, steps, reports where it
stopped, and answers questions about stack frames, scopes and variables. The
same overlay therefore serves C++ through JSCPP, Python through Pyodide or
Skulpt, JavaScript through an in-browser interpreter, or any language that
has a real DAP debug adapter reachable over a WebSocket.

The first consumer is LiaScript. Its `lia-editor` web component wraps Ace and
today draws breakpoints and a "current line" marker on its own
(`src/typescript/webcomponents/editor.ts`, commit 626274cf). The LiaScript
JSCPP template renders a *copy* of the source in a `<pre>` for its step
debugger. Both are stopgaps that this package replaces: `lia-editor` will
import the package, and templates will provide adapters. The LiaScript
integration itself is not part of this project.

## Goals

- Attach to a plain `ace.Editor` with one call; detach cleanly with one call.
- Breakpoints: toggle by gutter click or keyboard, kept per document, moved
  along with inserted or removed lines (Ace does not do this), shown as
  verified or unverified after the adapter has looked at them.
- Current position: the line the adapter reports as "stopped at" is marked
  across its full width and in the gutter, and scrolled into view. The marker
  disappears when the program continues or ends.
- Controls: Continue, Step over, Step into, Step out, Pause, Stop (Restart is
  Stop + Start). Buttons the adapter does not support are hidden.
- Panel: call stack (clicking a frame shows its scopes and marks its line),
  scopes with lazily expandable variables (DAP `variablesReference`), changed
  values marked after a step, optional watch expressions when the adapter
  supports `evaluate`.
- Adapter interface a browser interpreter can implement in roughly 150 lines,
  and that a DAP client can implement as a thin 1:1 mapping.
- Two adapters shipped under sub-paths: `ace-debugger/adapters/js-interpreter`
  (JavaScript, runs entirely in the browser, used by the demo and the tests)
  and `ace-debugger/adapters/dap` (generic DAP over WebSocket).
- Works with keyboard only and with a screen reader: buttons with names,
  state changes announced, tree panel with proper roles.
- Styling through CSS custom properties; readable on light and dark Ace
  themes without configuration.
- Small: the core without adapters should stay well under 30 kB minified;
  `ace-builds` is a peer dependency, never bundled.

## Non-goals

- Running or compiling programs itself. The adapter does that.
- A console or terminal. Program output is forwarded to the host through
  `output` events and an `onOutput` option; the demo page renders it, a host
  like LiaScript writes it to its own terminal.
- Standard input. If a program reads input, the adapter and host arrange it.
- Several source files in one session. One editor, one source. Stack frames
  from other sources (library code) are listed but carry no marker.
- Conditional breakpoints, logpoints, data breakpoints, exception breakpoints,
  disassembly, memory views. The interface leaves room (`SourceBreakpoint`
  has an optional `condition`), the UI does not expose them in v1.
- The LiaScript side: changing `lia-editor`, templates, `send` plumbing.
- Persisting breakpoints across page loads. The host can read and set them.

## Anti-goals

- The overlay must never change the document text or the editor's undo
  history. A debugger that edits code is a failure.
- It must not break editing when no session runs: gutter clicks toggle
  breakpoints, nothing else changes, every Ace feature keeps working.
- It must not leave anything behind after `destroy()`: no markers,
  decorations, commands, listeners, DOM nodes, timers.
- It must not depend on a specific Ace build or version detail beyond the
  public API (`editor.session.setBreakpoint`, `addMarker`, `addGutterDecoration`,
  `commands.addCommand`, `on('guttermousedown')`, `renderer.scrollToLine`).

## Constraints

- Peer dependency `ace-builds` ^1.4 (LiaScript is on 1.45). The package gets
  `Range` from `ace.require('ace/range')` through the global `ace` or the
  imported module, whichever the host provides.
- TypeScript, strict. Output: ESM plus an IIFE build (`window.AceDebugger`)
  for script-tag use, with `.d.ts` files. Node 20 or newer to build.
- No framework. Plain DOM, a few hundred lines of CSS injected once.
- Licence MIT. JS-Interpreter is Apache-2.0 and is a dependency of the
  js-interpreter adapter only, not of the core.
- Lines in the adapter interface are 1-based like DAP; Ace rows are 0-based.
  The conversion happens in exactly one place, the controller.

## Approaches considered

1. **Own minimal adapter interface.** About ten methods and three events,
   invented here. Easiest for JSCPP or Pyodide to implement, but a real
   debugger (gdb, debugpy) would need a lossy translation layer, and the
   variable model would have to be reinvented.
2. **DAP-shaped interface, reduced.** Keep DAP's vocabulary and data shapes
   (`StackFrame`, `Scope`, `Variable` with `variablesReference`, verified
   `Breakpoint`, `stopped`/`continued`/`terminated`/`output` events) but only
   the dozen requests a stepping debugger needs, as plain async methods
   instead of request/response messages. Browser interpreters implement it
   directly; a DAP client maps each method to one request.
3. **Full DAP client.** Complete protocol, sequence numbers, capabilities
   negotiation, every request. Covers everything, but is large and forces
   every browser interpreter to speak the whole protocol.

**Chosen: 2**, decided by the project owner on 2026-12-29. It keeps the
core small, makes the DAP bridge a thin adapter, and gives browser
interpreters a model they can fill in gradually.

## Design

### Package layout

```
ace-debug/
  package.json            name "ace-debugger", exports: ".", "./adapters/js-interpreter", "./adapters/dap", "./style.css"
  src/
    index.ts              attachDebugger(), re-exports of types
    types.ts              adapter interface and data shapes (below)
    controller.ts         session state machine, talks to adapter and to editor/panel
    breakpoints.ts        breakpoint store bound to one EditSession
    marker.ts             current-line marker and gutter decoration
    panel.ts              toolbar, status, stack, scopes/variables tree, watches
    commands.ts           Ace commands and key bindings
    style.css             all styles, prefixed .acedbg-
    adapters/
      js-interpreter.ts   JavaScript adapter on JS-Interpreter
      dap.ts              DAP over WebSocket adapter
  demo/
    index.html, main.ts   Ace + overlay + js-interpreter adapter + output area
  test/
    *.test.ts             vitest, fake editor and fake adapter for the controller;
                          jsdom-free unit tests for breakpoints and tree model
    e2e/*.spec.ts         Playwright against the demo: set breakpoint, run, step, read a variable
  docs/superpowers/specs/ this document
```

Build with Vite in library mode (ESM + IIFE), tests with Vitest, one browser
smoke test with Playwright. Vite rather than Parcel, which the owner's other
projects use, because Vite's library mode produces the multi-entry ESM plus
IIFE outputs with type declarations in one config; the demo page is served by
the same tool. (Builder's call, can be swapped for Parcel if the owner
prefers.)

### Public API

```ts
import { attachDebugger } from 'ace-debugger'

const dbg = attachDebugger(editor, {
  adapter,                       // DebugAdapter, required to start a session
  panel: 'right' | 'bottom' | 'none',   // default 'right'; 'none' = toolbar only, host renders its own panel from events
  toolbar: true,                 // default true
  keyboard: true,                // F5 continue, F10 step over, F11 step into, Shift-F11 step out, Shift-F5 stop, F9 toggle breakpoint, F6 pause
  labels: Partial<Labels>,       // every visible string, for translation
  onOutput?: (e: OutputEvent) => void,
  onStateChange?: (s: SessionState) => void,
})

dbg.start(): Promise<void>       // adapter.launch({ code: session.getValue(), breakpoints })
dbg.stop(): Promise<void>
dbg.continue() / dbg.next() / dbg.stepIn() / dbg.stepOut() / dbg.pause()
dbg.state: 'idle' | 'starting' | 'running' | 'stopped' | 'terminated'
dbg.breakpoints: number[]        // 1-based lines, get and set
dbg.toggleBreakpoint(line?: number)
dbg.selectFrame(frameId)
dbg.on(event, listener): () => void   // 'stateChange' | 'breakpointsChange' | 'stopped' | 'output'
dbg.destroy()
```

Breakpoints live as soon as the overlay is attached, with or without a
session; `start()` passes them to the adapter, and later changes are sent
with `setBreakpoints` while a session runs. `start()` while a session runs is
Stop + Start.

### Adapter interface (`types.ts`)

Names and shapes follow DAP so that `adapters/dap.ts` maps one to one.

```ts
interface DebugAdapter {
  capabilities?: {
    supportsStepIn?: boolean; supportsStepOut?: boolean; supportsPause?: boolean;
    supportsEvaluate?: boolean; supportsConditionalBreakpoints?: boolean
  }
  // Starts the program and stops at the first line (DAP stopOnEntry). The adapter
  // emits 'stopped' when it is ready; the promise resolves when launch was accepted.
  launch(args: { code: string; breakpoints: SourceBreakpoint[] }): Promise<void>
  setBreakpoints(breakpoints: SourceBreakpoint[]): Promise<Breakpoint[]>
  continue(): Promise<void>
  next(): Promise<void>
  stepIn(): Promise<void>
  stepOut(): Promise<void>
  pause(): Promise<void>
  terminate(): Promise<void>
  stackTrace(): Promise<StackFrame[]>              // top frame first
  scopes(frameId: number): Promise<Scope[]>
  variables(variablesReference: number): Promise<Variable[]>
  evaluate?(expression: string, frameId?: number): Promise<{ result: string; type?: string; variablesReference: number }>
  onEvent(listener: (event: DebugEvent) => void): () => void   // returns unsubscribe
  dispose?(): void
}

type SourceBreakpoint = { line: number; condition?: string }
type Breakpoint = { line: number; verified: boolean; message?: string }
type StackFrame = { id: number; name: string; line: number; column?: number; source?: string }  // source undefined = the editor's document
type Scope = { name: string; variablesReference: number; expensive?: boolean }
type Variable = { name: string; value: string; type?: string; variablesReference: number }      // 0 = leaf
type DebugEvent =
  | { event: 'stopped'; reason: 'entry' | 'step' | 'breakpoint' | 'pause' | 'exception'; description?: string; line?: number }
  | { event: 'continued' }
  | { event: 'terminated'; exitCode?: number }
  | { event: 'output'; category: 'stdout' | 'stderr' | 'console'; output: string }
  | { event: 'breakpoint'; breakpoint: Breakpoint }   // verification changed asynchronously
```

Unsupported methods throw; the controller never calls one whose capability is
false. `stepIn`/`stepOut` capabilities default to true, `pause` and
`evaluate` to false. A `stopped` event without `line` makes the controller
call `stackTrace()` and take the top frame's line (the usual DAP flow); with
`line` it still calls `stackTrace()` for the panel, but can mark the line at
once.

### Controller

A small state machine: `idle → starting → stopped ⇄ running → terminated → idle`.
On `stopped`: fetch stack, select the top frame, fetch its scopes, expand
the first scope, mark the frame's line (only if `source` is undefined), scroll
it into view, remember variable values to mark changes after the next stop,
announce "Stopped at line N in name" in the status. On `continued`: clear
marker, disable step buttons, keep the panel content greyed. On `terminated`:
clear marker, status "Program finished", panel keeps the last state until the
next start; editor becomes editable again. While `starting`, `running` or
`stopped`, the editor is `readOnly` (restored to its previous value afterwards)
so that lines and breakpoints cannot drift during a session. Breakpoint
toggling stays possible while read-only.

Errors from adapter calls are shown in the status (`aria-live`), never thrown
into the host; `onStateChange` receives the state, errors go to the `output`
listeners with category `stderr`.

### Breakpoints (`breakpoints.ts`)

Bound to the editor's current `EditSession`; re-bound when `changeSession`
fires (Ace allows swapping sessions, LiaScript does not). Stored as a sorted
set of 0-based rows. Gutter click on the line-number region toggles (fold
widgets are left alone), `F9` toggles the cursor row. Rows move with document
changes using the same rules `lia-editor` implements today (whole-line
insert/remove shifts, a removed breakpoint row drops the breakpoint, duplicates
collapse). Drawn with `session.setBreakpoint(row, 'acedbg-breakpoint' + (verified ? '' : ' acedbg-breakpoint--unverified'))`.
Emits `breakpointsChange` with 1-based lines.

### Marker (`marker.ts`)

One `fullLine` marker with class `acedbg-current-line` and one gutter
decoration `acedbg-current-gutter` (an arrow drawn in CSS). `renderer.scrollToLine(row, true, true)`
when the row is out of view. A selected non-top frame gets the same marker in
a lighter variant (`acedbg-frame-line`).

### Panel (`panel.ts`)

Rendered into a wrapper the overlay inserts around `editor.container`
(so `editor.resize()` sees the narrower width when the panel is on the
right). Layout is CSS grid: toolbar row on top spanning both columns, editor
left, panel right (or editor top, panel below). The toolbar is `role="toolbar"`
with `<button>`s; the status text is `aria-live="polite"`. Stack and scopes
are one `role="tree"` with `treeitem`s and `aria-expanded`; arrow keys move
within the tree and are stopped from bubbling (LiaScript switches slides on
arrow keys otherwise). Variables expand lazily by calling `adapter.variables`.
Changed values get class `acedbg-changed` and a visible `*`, not only a colour.
Watches: an input to add an expression; each watch is re-evaluated on every
stop; remove button per watch. Hidden when `supportsEvaluate` is false.

With `panel: 'none'` the host subscribes to `stopped` (which carries frames,
scopes and a `variables()` function) and renders its own view; LiaScript's
Elm side could do that later.

### Commands (`commands.ts`)

Registered with `editor.commands.addCommand` and removed in `destroy()`.
Bound keys as listed under options; all of them are `readOnly: true` commands
so they also work while the session makes the editor read-only.

### Styles

`style.css` is injected once into `document.head` (guarded by an id) and
also exported as a file for hosts with a strict CSP. Colours come from CSS
custom properties `--acedbg-accent`, `--acedbg-bp`, `--acedbg-current-bg`, …
with defaults; `.ace_dark` on the editor switches a second set of defaults.
The panel inherits the editor's font family and size.

### Shipped adapters

**`adapters/js-interpreter.ts`**: wraps JS-Interpreter (ES5). `launch`
creates the interpreter with the code and runs `step()` until the first
statement node of the user's code, then emits `stopped: entry`. Stepping
drives `step()` in a loop; the current line is the `loc.start.line` of the
top `stateStack` node whose node type is a statement. `next` runs until the
line changes at the same or a shallower call depth, `stepIn` until the line
changes at any depth, `stepOut` until depth decreases, `continue` until a
breakpoint line is reached or the program ends; every 2000 steps the loop
yields to the event loop so the page stays responsive, and `pause` sets a
flag the loop honours. Frames come from the `stateStack` entries whose node
is a `CallExpression` (name from the callee), scopes are `Local` (the scope
object of the frame) and `Global`; objects and arrays get a
`variablesReference` and are expanded on demand with a cap of 100 entries.
`console.log`, `alert` are provided as native functions that emit `output`.
Infinite loops are interrupted by `pause`/`terminate`.

**`adapters/dap.ts`**: connects to `new WebSocket(url)`, speaks DAP
(`Content-Length` framing is not needed over WebSocket; one JSON message per
frame, matching common `dap-ws` bridges; the framing is a strategy option).
`initialize` → `launch` with user-supplied launch arguments merged with the
code (written to a temp path only if the server needs a file; the adapter
sends `program` text as `args.code` by default and lets the configuration map
it) → `setBreakpoints` for the single source → `configurationDone`. Maps
every interface method to the DAP request of the same name and translates
events. Only `source.path === configuredPath` frames count as the editor's
document. This adapter is tested against a fake server in Vitest; no real
gdb/debugpy in CI.

### Demo

`demo/index.html`: a page with an Ace editor (loaded from `ace-builds`),
a JavaScript sample with a function and a loop, the overlay attached with the
js-interpreter adapter, an output `<pre>` fed from `onOutput`, a theme toggle
(light/dark) to check the styles. This is also the Playwright target.

### Testing

- Vitest with a fake `editor`/`session` object implementing the handful of
  Ace methods the overlay uses, and a scripted fake adapter: state
  transitions, breakpoint shifting rules, 1-based/0-based conversion, read-only
  restore, destroy leaves nothing (markers removed, commands removed).
- js-interpreter adapter: run small programs headless (no DOM): stop on entry,
  step over a call vs. step into, step out, breakpoint hit, variables of
  nested objects, output events, pause of an infinite loop.
- dap adapter: fake WebSocket server in-process; request/response mapping and
  event translation.
- Playwright: open the demo, click the gutter at line 5, press Continue,
  expect the marker at line 5 and a variable value in the panel, Step over,
  expect the value changed and marked.

## Decisions made by the owner

- Approach 2 (DAP-shaped, reduced interface).
- A JavaScript adapter based on JS-Interpreter is shipped as the example.
- Deliverable is an npm package for Ace, not a LiaScript template.

## Calls made by the author of this document (overridable)

- Package name `ace-debugger` (free on npm; `ace-debug` and
  `ace-ext-debugger` are free too).
- Vite + Vitest + Playwright for build and tests.
- Also ship a DAP-over-WebSocket adapter, since "any language" was part of
  the request and it is the proof that the interface really is DAP-shaped.
- The editor is read-only during a session.
- Panel inside a wrapper around the editor container, right by default.
- 1-based lines in the adapter interface.
- English UI strings by default, all replaceable through `labels`.

## Left to the builder

- Exact look of icons (text or inline SVG), spacing, panel default width.
- How frames in other sources are rendered (greyed, with the source name).
- Whether `stopped` events during `starting` are tolerated or wait for `launch` to resolve.
- Vite config details, `exports` map, `sideEffects: false` except for style injection.
- Keeping the fake Ace small but faithful; which Ace APIs are stubbed.
