# ace-debugger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An npm package `ace-debugger` that attaches a language-independent debugger overlay (breakpoints, current-line marker, step controls, stack and variables panel) to any Ace editor, driven by a DAP-shaped adapter interface, with a JS-Interpreter adapter and a generic DAP adapter shipped.

**Architecture:** A controller runs the session state machine between an adapter and three editor-facing modules (breakpoint store, current-line marker, Ace commands) and a DOM panel. The adapter interface copies DAP's vocabulary as async methods and events, so browser interpreters implement it directly and `adapters/dap.ts` maps it 1:1 onto DAP over a pluggable transport. Nothing in the editor's DOM is reparented; the toolbar overlays the editor's corner and the panel lives in a host container or a sibling below.

**Tech Stack:** TypeScript (strict), Vite (library build + demo), esbuild (IIFE builds), Vitest (+ jsdom for DOM tests), Playwright (one smoke test), `ace-builds` as peer dependency, `js-interpreter` as optional peer dependency.

**Spec:** `docs/superpowers/specs/2026-12-29-ace-debugger-design.md`

## Global Constraints

- Package name `ace-debugger`, licence MIT, `"type": "module"`, Node >= 20.
- `ace-builds` is a peer dependency (`>=1.4.0`), never bundled; `js-interpreter` an optional peer dependency used only by `src/adapters/js-interpreter.ts`.
- The core (`dist/index.js`) must not import `ace-builds`, `js-interpreter` or anything from `src/adapters/`. It must stay under 30 kB minified (checked in Task 12).
- Adapter interface lines are 1-based (DAP), Ace rows 0-based; conversion only in `src/controller.ts` (`toRow`, `toLine`).
- Never reparent `editor.container`, never change the document text, never leave markers, decorations, commands, listeners, DOM nodes or timers behind after `destroy()`.
- All CSS classes start with `acedbg-`; all CSS custom properties with `--acedbg-`.
- Every visible string comes from `Labels` (default English), no literal UI text elsewhere.
- Every commit message ends with the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.
- Commands in Vitest run with `npx vitest run <file>`; type checks with `npx tsc --noEmit`.

## Review Focus

Failure modes the spec implies that a user will meet; each has a test in the owning task:

1. A right-click or a click on a fold widget in the gutter must not toggle a breakpoint (Task 2).
2. A breakpoint on a line that no longer exists when the session starts (code was shortened) must not be sent to the adapter (Task 4).
3. The adapter's `stackTrace()` rejects or returns no frames after `stopped`: the state must still become `stopped` with no marker and no exception reaching the host (Task 4).
4. Stop pressed while `launch()` is still pending must end in `idle` with `terminate()` called once, after launch settles (Task 4).
5. `while (true) {}` in the JS-Interpreter adapter: `continue` keeps the page responsive and `pause` stops it within one yield (Task 9).
6. Arrow keys inside the panel tree must not bubble to the page (LiaScript switches slides on them) (Task 6).

---

### Task 1: Project scaffold and the adapter types

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `.gitignore`, `LICENSE`
- Create: `src/types.ts`, `src/emitter.ts`, `src/labels.ts`
- Test: `test/emitter.test.ts`, `test/labels.test.ts`

**Interfaces:**
- Produces `src/types.ts` exactly as in the spec section "Adapter interface", plus:
  ```ts
  export type SessionState = 'idle' | 'starting' | 'running' | 'stopped' | 'terminated'
  export type OutputEvent = Extract<DebugEvent, { event: 'output' }>
  export type StoppedInfo = { reason: string; description?: string; frames: StackFrame[]; frameId: number | undefined; scopes: Scope[]; variables: (ref: number) => Promise<Variable[]> }
  export type KeyMap = { continue: string; next: string; stepIn: string; stepOut: string; stop: string; pause: string; toggleBreakpoint: string }
  export const DEFAULT_KEYS: KeyMap = { continue: 'F5', next: 'F10', stepIn: 'F11', stepOut: 'Shift-F11', stop: 'Shift-F5', pause: 'F6', toggleBreakpoint: 'F9' }
  ```
- Produces `src/emitter.ts`: `class Emitter<Events extends Record<string, unknown>> { on<K extends keyof Events>(name: K, fn: (payload: Events[K]) => void): () => void; emit<K>(name: K, payload: Events[K]): void; clear(): void }`
- Produces `src/labels.ts`: `export type Labels = Record<LabelKey, string>` and `export const DEFAULT_LABELS: Labels` with keys `start, restart, continue, next, stepIn, stepOut, pause, stop, toggleBreakpoint, toolbar, callStack, variables, watch, addWatch, watchPlaceholder, removeWatch, noVariables, idle, starting, running, stoppedAt, finished, changed, errorPrefix, otherSource`. `stoppedAt` is `"Stopped at line {line}{name}"`, where `{name}` is replaced by `" in <frame>"` or `""`. `export function format(label: string, values: Record<string, string | number>): string` replaces `{key}` placeholders.

- [ ] **Step 1: Initialise the project**

Run in the repository root:
```bash
npm init -y
npm pkg set name=ace-debugger version=0.1.0 type=module license=MIT description="Debugger overlay for the Ace editor: breakpoints, stepping, variables, driven by a DAP-shaped adapter" main=./dist/index.js module=./dist/index.js types=./dist/index.d.ts
npm pkg set engines.node=">=20"
npm pkg set 'exports[.].import=./dist/index.js' 'exports[.].types=./dist/index.d.ts' 'exports[./adapters/js-interpreter].import=./dist/adapters/js-interpreter.js' 'exports[./adapters/js-interpreter].types=./dist/adapters/js-interpreter.d.ts' 'exports[./adapters/dap].import=./dist/adapters/dap.js' 'exports[./adapters/dap].types=./dist/adapters/dap.d.ts' 'exports[./style.css]=./dist/style.css'
npm pkg set 'files[0]=dist' 'files[1]=README.md' 'files[2]=LICENSE'
npm pkg set 'peerDependencies.ace-builds=>=1.4.0' 'peerDependencies.js-interpreter=>=6.0.0' 'peerDependenciesMeta.js-interpreter.optional=true'
npm pkg set scripts.test="vitest run" scripts.typecheck="tsc --noEmit" scripts.build="vite build && node scripts/build-iife.mjs" scripts.dev="vite -c demo/vite.config.ts" scripts.build:demo="vite build -c demo/vite.config.ts" scripts.e2e="playwright test"
npm install -D typescript vite vitest jsdom vite-plugin-dts esbuild @playwright/test ace-builds js-interpreter
```
Write `.gitignore` with `node_modules`, `dist`, `dist-demo`, `test-results`, `playwright-report`. Write `LICENSE` (MIT, "2026 André Dietrich").

- [ ] **Step 2: Write `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`**

`tsconfig.json`: `strict: true`, `target: ES2020`, `module: ESNext`, `moduleResolution: Bundler`, `lib: ["ES2020", "DOM", "DOM.Iterable"]`, `declaration: true`, `noEmit: true`, `include: ["src", "test", "demo", "scripts"]`, `types: ["vitest/globals"]` not needed (import from vitest explicitly).

`vite.config.ts`: library mode, `build.lib.entry = { index: 'src/index.ts', 'adapters/js-interpreter': 'src/adapters/js-interpreter.ts', 'adapters/dap': 'src/adapters/dap.ts' }`, `formats: ['es']`, `rollupOptions.external: ['ace-builds', 'js-interpreter']`, `build.cssCodeSplit: false` so the single `dist/style.css` is emitted, `plugins: [dts({ include: ['src'] })]`, `build.minify: 'esbuild'`, `sourcemap: true`.

`vitest.config.ts`: `test.environment: 'node'`, `test.include: ['test/**/*.test.ts']` (DOM tests opt in with `// @vitest-environment jsdom` on their first line).

- [ ] **Step 3: Write the failing tests for the emitter and the labels**

`test/emitter.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest'
import { Emitter } from '../src/emitter'
describe('Emitter', () => {
  it('calls listeners with the payload and unsubscribes', () => {
    const e = new Emitter<{ a: number }>(); const fn = vi.fn()
    const off = e.on('a', fn); e.emit('a', 1); off(); e.emit('a', 2)
    expect(fn).toHaveBeenCalledTimes(1); expect(fn).toHaveBeenCalledWith(1)
  })
  it('a throwing listener does not stop the others', () => {
    const e = new Emitter<{ a: number }>(); const fn = vi.fn()
    e.on('a', () => { throw new Error('x') }); e.on('a', fn); e.emit('a', 1)
    expect(fn).toHaveBeenCalledWith(1)
  })
  it('clear removes every listener', () => { /* on, clear, emit, expect not called */ })
})
```
`test/labels.test.ts`: `format('Stopped at line {line}{name}', { line: 7, name: ' in main' })` equals `'Stopped at line 7 in main'`; `format` leaves an unknown placeholder untouched; `DEFAULT_LABELS` has every key of the list above (`Object.keys(DEFAULT_LABELS).sort()` equals the sorted list).

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npx vitest run test/emitter.test.ts test/labels.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 5: Write `src/types.ts`, `src/emitter.ts`, `src/labels.ts`**

Types verbatim from the spec plus the additions in Interfaces above. The emitter wraps each listener call in try/catch and reports a throw with `console.error`.

- [ ] **Step 6: Run the tests and the type check**

Run: `npx vitest run test/emitter.test.ts test/labels.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: scaffold ace-debugger with adapter types, emitter and labels"
```

---

### Task 2: Breakpoint store

**Files:**
- Create: `src/breakpoints.ts`
- Create: `test/fake-ace.ts` (shared by Tasks 2, 3, 4, 7, 8)
- Test: `test/breakpoints.test.ts`

**Interfaces:**
- Produces `test/fake-ace.ts`: `export function createFakeEditor(options?: { lines?: string[]; readOnly?: boolean; container?: HTMLElement | object }): FakeEditor`. The fake implements, with vitest-spy-able methods, exactly what the overlay uses: `editor.container`, `editor.session` and `getSession()`, `editor.on(name, fn)` / `editor.off(name, fn)` / `editor._emit(name, payload)` (names used: `guttermousedown`, `changeSession`), `editor.setReadOnly(b)` / `getReadOnly()`, `editor.getCursorPosition()` (`{ row: 0, column: 0 }` unless set), `editor.commands.addCommand(cmd)` / `removeCommand(cmd)` / `commands.commands` (record by name), `editor.renderer.scrollToLine(row, center, animate)` (spy), `renderer.getFirstFullyVisibleRow()` / `getLastFullyVisibleRow()` (configurable, default 0 and 20), `editor.resize()`. The session: `getValue()`, `getLength()`, `getLine(row)`, `setBreakpoint(row, cls)`, `clearBreakpoint(row)`, `setBreakpoints(rows)`, `getBreakpoints()` (array indexed by row with class strings), `addMarker(range, cls, type)` returning an id, `removeMarker(id)`, `getMarkers()` (record id → `{ range, clazz, type }`), `addGutterDecoration(row, cls)`, `removeGutterDecoration(row, cls)`, `gutterDecorations` (record row → string[]), `on('change', fn)` / `off` / `_emit('change', delta)`, `doc.getLength()`. `_emit('change', delta)` also applies the delta to the fake's `lines` so `getLength()` stays right. Also `export function gutterClick(row: number, extra?: { button?: number; target?: { classList: string[] } }): FakeGutterEvent` producing `{ getDocumentPosition: () => ({ row, column: 0 }), getButton: () => button, stop: vi.fn(), domEvent: { target: { classList: { contains: (c) => ... } } } }`.
- Produces `src/breakpoints.ts`:
  ```ts
  export type Delta = { action: 'insert' | 'remove'; start: { row: number; column: number }; end: { row: number; column: number } }
  export function shiftRows(rows: number[], delta: Delta): number[]           // pure, the lia-editor rules
  export class BreakpointStore {
    constructor(editor: AceEditorLike, onChange: (rows: number[]) => void)
    rows: number[]                                   // sorted, 0-based, verified or not
    set(rows: number[]): void                        // replaces, redraws, calls onChange if changed
    toggle(row: number): void
    setVerified(verified: Map<number, boolean>): void // rows missing from the map count as verified
    applyAdjustment(reported: { requested: number; actual: number }[]): void // move to adapter lines, collapse duplicates
    destroy(): void                                  // clears drawn breakpoints, removes listeners
  }
  ```
  `AceEditorLike` is a structural type declared in `src/ace-types.ts` (created here) covering the methods listed for the fake above; every module uses it instead of Ace's own types.

- [ ] **Step 1: Write `test/fake-ace.ts`** as specified in Interfaces.

- [ ] **Step 2: Write the failing tests `test/breakpoints.test.ts`**

`shiftRows` (rows are 0-based):
```ts
it('whole-line insert above shifts down', () => expect(shiftRows([3, 5], { action: 'insert', start: { row: 1, column: 0 }, end: { row: 3, column: 0 } })).toEqual([5, 7]))
it('insert within the breakpoint line keeps it', () => expect(shiftRows([3], { action: 'insert', start: { row: 3, column: 2 }, end: { row: 4, column: 0 } })).toEqual([3]))
it('whole-line insert at the breakpoint line pushes it down', () => expect(shiftRows([3], { action: 'insert', start: { row: 3, column: 0 }, end: { row: 4, column: 0 } })).toEqual([4]))
it('removing the breakpoint line drops it', () => expect(shiftRows([3, 6], { action: 'remove', start: { row: 3, column: 0 }, end: { row: 4, column: 0 } })).toEqual([5]))
it('removing lines above shifts up', () => expect(shiftRows([6], { action: 'remove', start: { row: 1, column: 0 }, end: { row: 3, column: 0 } })).toEqual([4]))
it('a remove that ends on a breakpoint line keeps it at the start row', () => expect(shiftRows([4], { action: 'remove', start: { row: 2, column: 0 }, end: { row: 4, column: 0 } })).toEqual([2]))
it('collapses duplicates', () => expect(shiftRows([2, 4], { action: 'remove', start: { row: 2, column: 0 }, end: { row: 4, column: 0 } })).toEqual([2]))
it('single-line edits change nothing', () => expect(shiftRows([2], { action: 'insert', start: { row: 1, column: 3 }, end: { row: 1, column: 5 } })).toEqual([2]))
```
`BreakpointStore` with `createFakeEditor({ lines: 10 lines })`:
- `toggle(2)` draws `session.getBreakpoints()[2] === 'acedbg-breakpoint'` and calls `onChange([2])`; `toggle(2)` again clears it and calls `onChange([])`.
- left gutter click (`editor._emit('guttermousedown', gutterClick(4))`) toggles row 4 and calls `event.stop()`; `gutterClick(4, { button: 2 })` does nothing; a click whose `domEvent.target.classList` contains `ace_fold-widget` does nothing (Review Focus 1).
- a `change` emitted on the session shifts rows per `shiftRows` and calls `onChange` only when rows changed.
- `setVerified(new Map([[2, false]]))` draws `'acedbg-breakpoint acedbg-breakpoint--unverified'` on row 2 and plain on others.
- `applyAdjustment([{ requested: 2, actual: 3 }, { requested: 3, actual: 3 }])` with rows `[2, 3]` yields rows `[3]` and `onChange([3])`.
- `editor._emit('changeSession', { session: newSession, oldSession })` re-binds: toggling afterwards draws on `newSession`, and a change on the old session is ignored.
- `destroy()` clears all drawn breakpoints and a later gutter click does nothing.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run test/breakpoints.test.ts` — Expected: FAIL, module not found.

- [ ] **Step 4: Implement `src/ace-types.ts` and `src/breakpoints.ts`**

Fold widgets are detected with `event.domEvent?.target?.classList?.contains('ace_fold-widget')`; only `getButton() === 0` toggles. Drawing uses `session.setBreakpoint(row, cls)` per row after `session.setBreakpoints([])`.

- [ ] **Step 5: Run the tests and the type check** — `npx vitest run test/breakpoints.test.ts && npx tsc --noEmit` — Expected: PASS.

- [ ] **Step 6: Commit** — `git commit -m "feat: breakpoint store that follows edits and gutter clicks"`

---

### Task 3: Current-line marker

**Files:**
- Create: `src/marker.ts`, `src/ace.ts`
- Test: `test/marker.test.ts`

**Interfaces:**
- Produces `src/ace.ts`: `export function resolveAce(explicit?: unknown): AceModule` returns `explicit` if given, else `globalThis.ace`, else throws `Error('ace-debugger: pass the ace module in options.ace or load ace-builds before attaching')`. `AceModule = { require(name: string): any }`; `export function getRange(ace: AceModule): RangeCtor` returns `ace.require('ace/range').Range`.
- Produces `src/marker.ts`:
  ```ts
  export class CurrentLineMarker {
    constructor(editor: AceEditorLike, Range: RangeCtor)
    show(row: number, kind: 'current' | 'frame'): void   // replaces any previous marker; scrolls when the row is outside the fully visible rows
    clear(): void
    destroy(): void
  }
  ```
  Classes: marker `acedbg-current-line` / `acedbg-frame-line` with type `fullLine`; gutter decoration `acedbg-current-gutter` / `acedbg-frame-gutter`.

- [ ] **Step 1: Write the failing tests `test/marker.test.ts`**

With `createFakeEditor` and a fake `Range` class recording `(startRow, startCol, endRow, endCol)`:
- `show(4, 'current')` adds one marker with `clazz 'acedbg-current-line'`, `type 'fullLine'`, range rows 4..4, and gutter decoration `acedbg-current-gutter` on row 4.
- `show(6, 'frame')` afterwards leaves exactly one marker (`acedbg-frame-line`) and one decoration; row 4 has none.
- `show(30, 'current')` with visible rows 0..20 calls `renderer.scrollToLine(30, true, true)`; `show(5, 'current')` does not scroll.
- `clear()` removes marker and decoration; `destroy()` after `show` leaves `getMarkers()` empty and `gutterDecorations` without `acedbg-` classes.
- `resolveAce` tests: returns explicit, falls back to `globalThis.ace`, throws with the message above when neither exists.

- [ ] **Step 2: Run to verify failure** — `npx vitest run test/marker.test.ts`

- [ ] **Step 3: Implement `src/ace.ts` and `src/marker.ts`**

- [ ] **Step 4: Run tests and type check** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: current-line marker with gutter arrow and scroll into view"`

---

### Task 4: Session controller

**Files:**
- Create: `src/controller.ts`
- Create: `test/fake-adapter.ts` (shared by Tasks 4, 6, 8)
- Test: `test/controller.test.ts`

**Interfaces:**
- Produces `test/fake-adapter.ts`: `export function createFakeAdapter(script?: Partial<FakeScript>): FakeAdapter` implementing `DebugAdapter` with every method a `vi.fn()` resolving by default, plus `adapter.emit(event: DebugEvent)` to fire events, `adapter.frames: StackFrame[]`, `adapter.scopesByFrame: Record<number, Scope[]>`, `adapter.variablesByRef: Record<number, Variable[]>` that `stackTrace/scopes/variables` return, and `adapter.capabilities` settable. Default data: frames `[{ id: 1, name: 'square', line: 3 }, { id: 2, name: 'main', line: 7 }]`, scopes for frame 1 `[{ name: 'Local', variablesReference: 10 }, { name: 'Global', variablesReference: 11 }]`, variables 10 `[{ name: 'x', value: '3', type: 'number', variablesReference: 0 }, { name: 'result', value: '9', variablesReference: 0 }]`.
- Produces `src/controller.ts`:
  ```ts
  export const toRow = (line: number) => line - 1
  export const toLine = (row: number) => row + 1
  export type ControllerEvents = {
    stateChange: SessionState; stopped: StoppedInfo; continued: void; terminated: void
    frameSelected: { frameId: number; scopes: Scope[] }; output: OutputEvent; breakpointsChange: number[]  // 1-based
  }
  export class DebugController {
    constructor(deps: { editor: AceEditorLike; adapter: DebugAdapter; breakpoints: BreakpointStore; marker: CurrentLineMarker; labels: Labels })
    readonly state: SessionState
    readonly frames: StackFrame[]; readonly selectedFrameId: number | undefined
    readonly events: Emitter<ControllerEvents>
    start(): Promise<void>; stop(): Promise<void>
    continue(): Promise<void>; next(): Promise<void>; stepIn(): Promise<void>; stepOut(): Promise<void>; pause(): Promise<void>
    selectFrame(frameId: number): Promise<void>
    evaluate(expression: string): Promise<{ result: string; type?: string; variablesReference: number }>  // throws if unsupported
    get breakpoints(): number[]; set breakpoints(lines: number[])   // 1-based
    toggleBreakpoint(line?: number): void                            // default: cursor row
    destroy(): void
  }
  ```
  Behaviour (from the spec's Controller section): `start()` → state `starting`, remembers `editor.getReadOnly()`, sets read-only, filters breakpoints to rows `< session.getLength()`, calls `adapter.launch({ code: session.getValue(), breakpoints })`, then `setBreakpoints` results via `breakpoints.applyAdjustment` + `setVerified`. On `stopped`: state `stopped`, `stackTrace()`, select the top frame (`scopes()`), `marker.show(toRow(frame.line), 'current')` only if `frame.source` is undefined, emit `stopped`. On `continued`: state `running`, `marker.clear()`. On `terminated`: state `terminated`, marker cleared, read-only restored, then state `idle` is *not* entered automatically; `start()` from `terminated` works like from `idle`. `stop()` calls `terminate()` (after a pending `launch` settles) and then forces `terminated` if the adapter sends no event within 1000 ms. `start()` while a session exists is `stop()` awaited to `terminated`, then a fresh start. A `breakpoint` event from the adapter updates the verified state of that line through `breakpoints.setVerified`. Breakpoint changes while a session runs call `adapter.setBreakpoints`. Adapter rejections are emitted as `output` with `category: 'stderr'` and text `labels.errorPrefix + message`.

- [ ] **Step 1: Write `test/fake-adapter.ts`**

- [ ] **Step 2: Write the failing tests `test/controller.test.ts`**

Each test builds `createFakeEditor({ lines: 10 lines })`, `createFakeAdapter()`, a real `BreakpointStore` and `CurrentLineMarker` (fake Range), and the controller. Cases:
- `start()` sets state `starting`, `editor.setReadOnly(true)`, calls `launch` with `code === session.getValue()` and the 1-based breakpoints; after `adapter.emit({ event: 'stopped', reason: 'entry' })` the state is `stopped`, `stackTrace` and `scopes(1)` were called, a `stopped` event carries `frames`, `frameId 1`, `scopes`, and the marker sits on row 2 (`toRow(3)`).
- `next()` calls `adapter.next()`; `emit({ event: 'continued' })` → state `running`, marker cleared; another `stopped` with reason `step` → marker shown again.
- `emit({ event: 'terminated' })` → state `terminated`, marker cleared, `setReadOnly(false)` restored to the initial value (also test initial `readOnly: true` stays true).
- `stop()` while `stopped`: `terminate` called; with no event from the adapter, state becomes `terminated` after `vi.advanceTimersByTime(1000)`.
- Review Focus 2: breakpoints `[2, 40]` (1-based) with a 10-line document → `launch` receives `breakpoints: [{ line: 2 }]` and `breakpoints` getter returns `[2]`.
- Review Focus 3: `adapter.stackTrace` rejects with `Error('boom')` → after `stopped`, state is `stopped`, no marker, an `output` event with `category 'stderr'` containing `'boom'`, and the `stopped` event has `frames: []`.
- Review Focus 4: `launch` returns a pending promise; `stop()` before it resolves; `terminate` not called yet; resolve launch → `terminate` called exactly once; emit `terminated` → state `terminated`.
- `selectFrame(2)` calls `scopes(2)`, emits `frameSelected`, and the marker shows row 6 with kind `frame`; `selectFrame(1)` shows `current` again.
- A frame with `source: 'lib.c'` on top: no marker shown, state still `stopped`.
- `setBreakpoints` returning `[{ line: 3, verified: true }]` for a request of line 2 moves the gutter breakpoint to row 2 (line 3) and `breakpointsChange` emits `[3]`.
- `toggleBreakpoint()` without an argument toggles the cursor row; with a running session, `adapter.setBreakpoints` is called with the new list.
- `evaluate('x')` with `capabilities.supportsEvaluate` false rejects; with true, passes `frameId` of the selected frame.
- `destroy()` during a session calls `terminate`, clears the marker, restores read-only.
- `start()` while `stopped` (Restart): `terminate` is called, and `launch` is called again only after the adapter emitted `terminated`; `onStateChange` sequence is `terminated, starting`.
- `adapter.emit({ event: 'breakpoint', breakpoint: { line: 2, verified: false } })` → the gutter class of row 1 contains `acedbg-breakpoint--unverified`.

- [ ] **Step 3: Run to verify failure** — `npx vitest run test/controller.test.ts`

- [ ] **Step 4: Implement `src/controller.ts`**

Events of the adapter arriving while `starting` are handled like in `stopped`/`running` (the spec leaves this open; handle them, do not wait for `launch` to resolve). Use `vi.useFakeTimers()`-compatible `setTimeout` for the 1000 ms stop fallback and clear it in `destroy()`.

- [ ] **Step 5: Run tests and type check** — Expected: PASS.

- [ ] **Step 6: Commit** — `git commit -m "feat: session controller between adapter, editor and panel"`

---

### Task 5: Styles and toolbar

**Files:**
- Create: `src/style.css`, `src/style.ts`, `src/toolbar.ts`
- Test: `test/toolbar.test.ts` (jsdom)

**Interfaces:**
- Produces `src/style.ts`: `export function injectStyles(doc: Document = document): void` inserts `<style id="acedbg-style">` once with the content of `style.css` (imported as `?inline`); `export function removeStyles(doc)` for tests.
- Produces `src/style.css`: classes `acedbg-toolbar`, `acedbg-toolbar--overlay` (absolute, top 4px, right 4px, `opacity: .75`, 1 on hover/focus-within, z-index 10), `acedbg-btn`, `acedbg-status`, `acedbg-panel`, `acedbg-section`, `acedbg-tree`, `acedbg-treeitem`, `acedbg-treeitem--expanded`, `acedbg-value`, `acedbg-changed`, `acedbg-watch`, `acedbg-watch-input`, `acedbg-current-line`, `acedbg-frame-line`, `acedbg-current-gutter`, `acedbg-frame-gutter` (arrow via `::before` content `▶`), `acedbg-breakpoint` (dot via radial-gradient on `.ace_gutter-cell.acedbg-breakpoint`), `acedbg-breakpoint--unverified` (hollow: `border` ring via a second gradient). Custom properties with defaults on `.acedbg-panel, .acedbg-toolbar, .ace_editor`: `--acedbg-accent: #0b63ce`, `--acedbg-bp: #d1322b`, `--acedbg-current-bg: rgba(255, 213, 0, .35)`, `--acedbg-frame-bg: rgba(255, 213, 0, .15)`, `--acedbg-panel-bg: #fafafa`, `--acedbg-panel-fg: #222`, `--acedbg-border: #ccc`; under `.ace_dark` the panel/background variables switch to `#1e1e1e`, `#ddd`, `#444`, and current-line alpha `.25`.
- Produces `src/toolbar.ts`:
  ```ts
  export type ToolbarActions = Record<'start' | 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop', () => void>
  export class Toolbar {
    constructor(opts: { container: HTMLElement; overlay: boolean; labels: Labels; keys: KeyMap | null; capabilities: DebugAdapter['capabilities']; actions: ToolbarActions })
    setState(state: SessionState): void          // enables/disables buttons; start shows labels.start in idle/terminated, labels.restart while a session exists
    setStatus(text: string): void                // aria-live region
    destroy(): void
  }
  ```
  Button order: start, continue, next, stepIn, stepOut, pause, stop. Each button has `type="button"`, `aria-label` = label, `title` = label plus ` (key)` when keys are given, `data-action`. Buttons hidden (`hidden` attribute) when the capability is false: stepIn (`supportsStepIn === false`), stepOut, pause (`supportsPause !== true`). Enabled per state: idle/terminated → start only; starting → stop; running → pause, stop; stopped → everything but pause (start reads "Restart"). The toolbar root has `role="toolbar"` and `aria-label = labels.toolbar`.

- [ ] **Step 1: Write the failing tests `test/toolbar.test.ts`** (first line `// @vitest-environment jsdom`)

- renders 7 buttons in order with `data-action` values, `role="toolbar"`, and the status element with `aria-live="polite"`.
- with `capabilities: { supportsPause: true, supportsStepOut: false }`: pause visible, stepOut hidden.
- `setState('idle')` → only `start` enabled; `setState('stopped')` → start text is `labels.restart`, pause disabled, others enabled; `setState('running')` → pause and stop enabled only.
- clicking `next` calls `actions.next`; a disabled button's click does not.
- `overlay: true` adds `acedbg-toolbar--overlay`; `false` does not.
- `title` of continue is `'Continue (F5)'` with `DEFAULT_KEYS`, `'Continue'` with `keys: null`.
- `injectStyles()` twice leaves one `#acedbg-style`; `destroy()` removes the toolbar element.

- [ ] **Step 2: Run to verify failure**

- [ ] **Step 3: Write `src/style.css`, `src/style.ts`, `src/toolbar.ts`**

Vite's `?inline` import needs a declaration: add `src/vite-env.d.ts` with `/// <reference types="vite/client" />`.

- [ ] **Step 4: Run tests and type check** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: toolbar with state-dependent buttons and injected styles"`

---

### Task 6: Panel with call stack, variables tree and watches

**Files:**
- Create: `src/tree.ts` (pure view model), `src/panel.ts` (DOM)
- Test: `test/tree.test.ts`, `test/panel.test.ts` (jsdom)

**Interfaces:**
- Produces `src/tree.ts`:
  ```ts
  export type VariableRow = Variable & { key: string; changed: boolean }
  export function keyOf(prefix: string, name: string): string                  // `${prefix}/${name}`
  export function markChanged(previous: Map<string, string>, prefix: string, variables: Variable[]): { rows: VariableRow[]; next: Map<string, string> }
  // next = previous merged with the current values (values of callers stay, so a return shows what changed)
  ```
- Produces `src/panel.ts`:
  ```ts
  export class Panel {
    constructor(opts: { container: HTMLElement; controller: DebugController; labels: Labels; capabilities: DebugAdapter['capabilities'] })
    destroy(): void
  }
  ```
  Subscribes to the controller events. Renders three sections, each a `<section>` with an `<h3>`: call stack (`labels.callStack`), variables (`labels.variables`), watch (`labels.watch`, only when `opts.capabilities?.supportsEvaluate`). The stack is a `<ul role="listbox">` of `<li role="option">` buttons, `aria-selected` on the selected frame, text `name` + `line`; a frame with `source` shows `labels.otherSource` formatted with `{source}` and is greyed. Variables are one `<ul role="tree">`: each scope a `treeitem` with `aria-expanded`, children fetched lazily through `stoppedInfo.variables(ref)` when expanded, each variable a `treeitem` (expandable if `variablesReference > 0`) with `name`, `type` and `value` spans; the first scope is expanded on every stop. Changed rows get class `acedbg-changed`, a trailing ` *` in the value span and `aria-description = labels.changed`. Keyboard inside the tree: ArrowDown/ArrowUp move focus between visible items, ArrowRight expands, ArrowLeft collapses, and all four call `event.stopPropagation()` and `preventDefault()`. Watches: a form with an `<input>` (`placeholder = labels.watchPlaceholder`, `aria-label = labels.addWatch`) and a list of `expression = result` rows each with a remove button (`aria-label = labels.removeWatch`); all watches re-evaluate on every `stopped` and `frameSelected` via `controller.evaluate`, an error shows the message in the value span. On `terminated` the tree is kept but gets `aria-disabled="true"` and class `acedbg-panel--stale`; on the next `stopped` it is live again.

- [ ] **Step 1: Write the failing tests `test/tree.test.ts`**

- `markChanged(new Map(), 'square/Local', [x=3, result=9])` → both `changed: false`, `next` has `'square/Local/x' → '3'`.
- with previous `result → '0'` → `result.changed === true`, `x.changed === false`.
- `next` keeps keys of the previous map that are not in `variables`.

- [ ] **Step 2: Write the failing tests `test/panel.test.ts`** (jsdom)

Use a real `DebugController` with fake editor/adapter (Task 4 fakes). Drive it via `adapter.emit`.
- after `stopped`: stack shows `square 3` and `main 7`, first option `aria-selected="true"`; tree has `Local` expanded with rows `x` and `result`, and `Global` collapsed; `adapter.variables` was called with 10 only.
- clicking the `Global` treeitem calls `variables(11)` and sets `aria-expanded="true"`.
- a second `stopped` where variables 10 now returns `result = '16'` → the `result` row has class `acedbg-changed` and its value text ends with ` *`; `x` does not.
- clicking the `main` option calls `adapter.scopes(2)`.
- Review Focus 6: a `keydown` ArrowDown on a treeitem moves focus to the next item and the event does not reach a listener on `document` (register a spy on `document` and expect not called).
- with `supportsEvaluate: true`, typing `x + 1` and submitting the watch form calls `adapter.evaluate('x + 1', 1)` and renders the result `'4'`; the remove button deletes the row; with `supportsEvaluate` undefined the watch section is absent.
- after `terminated`, the tree root has `aria-disabled="true"`; after another `stopped` it does not.
- `destroy()` empties the container.

- [ ] **Step 3: Run to verify failure**

- [ ] **Step 4: Implement `src/tree.ts` and `src/panel.ts`**

- [ ] **Step 5: Run tests and type check** — Expected: PASS.

- [ ] **Step 6: Commit** — `git commit -m "feat: panel with call stack, lazy variables tree and watches"`

---

### Task 7: Ace commands and key map

**Files:**
- Create: `src/commands.ts`
- Test: `test/commands.test.ts`

**Interfaces:**
- Produces `src/commands.ts`:
  ```ts
  export function resolveKeys(option: boolean | Partial<KeyMap> | undefined): KeyMap | null  // true/undefined → DEFAULT_KEYS, false → null, partial → merged
  export function registerCommands(editor: AceEditorLike, keys: KeyMap, actions: Record<keyof KeyMap, () => void>): () => void  // returns remover
  ```
  Command names `acedbg-<action>`, `bindKey: { win: key, mac: key.replace('Ctrl', 'Command') }`, `readOnly: true`, `exec: actions[action]`.

- [ ] **Step 1: Write the failing tests `test/commands.test.ts`**

- `resolveKeys(undefined)` equals `DEFAULT_KEYS`; `resolveKeys(false)` is null; `resolveKeys({ stepIn: 'Alt-I' })` has `stepIn 'Alt-I'` and `next 'F10'`.
- `registerCommands` adds 7 commands to `editor.commands.commands` with `readOnly: true` and the bindKeys; calling `commands['acedbg-next'].exec()` calls `actions.next`; the remover removes all 7.

- [ ] **Step 2: Run to verify failure** — [ ] **Step 3: Implement** — [ ] **Step 4: Run tests and type check**

- [ ] **Step 5: Commit** — `git commit -m "feat: ace commands for stepping with a replaceable key map"`

---

### Task 8: `attachDebugger` entry point

**Files:**
- Create: `src/index.ts`
- Test: `test/index.test.ts` (jsdom)

**Interfaces:**
- Produces `src/index.ts`:
  ```ts
  export type AttachOptions = {
    adapter: DebugAdapter; ace?: unknown
    panelContainer?: HTMLElement; toolbarContainer?: HTMLElement
    panel?: boolean; toolbar?: boolean; keyboard?: boolean | Partial<KeyMap>
    labels?: Partial<Labels>
    onOutput?: (e: OutputEvent) => void; onStateChange?: (s: SessionState) => void
  }
  export type DebuggerHandle = {
    start(): Promise<void>; stop(): Promise<void>; continue(): Promise<void>; next(): Promise<void>; stepIn(): Promise<void>; stepOut(): Promise<void>; pause(): Promise<void>
    readonly state: SessionState; breakpoints: number[]; toggleBreakpoint(line?: number): void; selectFrame(frameId: number): Promise<void>
    on<K extends keyof HandleEvents>(event: K, listener: (payload: HandleEvents[K]) => void): () => void
    destroy(): void
  }
  export type HandleEvents = { stateChange: SessionState; breakpointsChange: number[]; stopped: StoppedInfo; output: OutputEvent }
  export function attachDebugger(editor: AceEditorLike, options: AttachOptions): DebuggerHandle
  export * from './types'; export type { Labels } from './labels'; export { DEFAULT_LABELS } from './labels'; export { DEFAULT_KEYS } from './types'
  ```
  Wiring: `injectStyles()`; `resolveAce(options.ace)`; store, marker, controller; toolbar into `toolbarContainer` (overlay false) or a new `div.acedbg-toolbar-host` appended to `editor.container` (overlay true); panel into `panelContainer` or a `div.acedbg-panel-host` inserted with `editor.container.insertAdjacentElement('afterend', …)`; commands with `resolveKeys(options.keyboard)`; `onOutput`/`onStateChange` subscribed; status text from state and `stopped` (`labels.stoppedAt` formatted). `destroy()` tears down in reverse order and removes the created host elements, but never a host-supplied container's own node (it empties it).

- [ ] **Step 1: Write the failing tests `test/index.test.ts`** (jsdom; `globalThis.ace = { require: () => ({ Range: FakeRange }) }` in `beforeEach`)

- attaching with a fake editor whose `container` is a real `div` in `document.body`: the container gets a child `.acedbg-toolbar--overlay`, and the next sibling of the container is `.acedbg-panel-host` containing `.acedbg-panel`.
- with `panelContainer` and `toolbarContainer` given: no host elements are created, the toolbar lacks the overlay class, the panel renders into the given element.
- `panel: false` creates no panel; `toolbar: false` no toolbar; `keyboard: false` adds no commands.
- `handle.breakpoints = [2, 5]` draws rows 1 and 4; `handle.on('breakpointsChange', fn)` fires with `[2, 5, 7]` after `toggleBreakpoint(7)`.
- `start()` + `adapter.emit(stopped)` → `onStateChange` saw `'starting'` then `'stopped'`, status text equals `'Stopped at line 3 in square'`.
- `destroy()` during a session: `terminate` called, `document.querySelectorAll('[class*=acedbg-]')` is empty (host containers excepted), `editor.commands.commands` has no `acedbg-` entries, `getMarkers()` empty, `getBreakpoints()` has no classes, `editor.getReadOnly()` restored, and emitting another adapter event afterwards changes nothing.
- missing `ace` (no global, no option) throws the `resolveAce` message before anything is created.

- [ ] **Step 2: Run to verify failure** — [ ] **Step 3: Implement `src/index.ts`** — [ ] **Step 4: Run all tests and type check**

Run: `npx vitest run && npx tsc --noEmit` — Expected: all PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: attachDebugger wires store, marker, controller, toolbar, panel and commands"`

---

### Task 9: JS-Interpreter adapter

**Files:**
- Create: `src/adapters/js-interpreter.ts`, `src/types/js-interpreter.d.ts` (`declare module 'js-interpreter'` with minimal typings for the default export: `Interpreter` class with `step(): boolean`, `getStateStack(): State[]`, `getGlobalScope(): Scope`, `createNativeFunction`, `setProperty`, `getProperty`, `pseudoToNative`, `value`, and the shapes `State { node: Node; scope: Scope }`, `Scope { object: InterpreterObject; parentScope: Scope | null }`, `InterpreterObject { properties: Record<string, unknown>; class: string; proto: InterpreterObject | null }`)
- Test: `test/js-interpreter.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type JsInterpreterOptions = { stepsPerYield?: number /* 2000 */; maxChildren?: number /* 100 */; globals?: (interpreter: Interpreter, global: InterpreterObject) => void }
  export function createJsInterpreterAdapter(options?: JsInterpreterOptions): DebugAdapter
  ```
  Capabilities `{ supportsStepIn: true, supportsStepOut: true, supportsPause: true, supportsEvaluate: false }`. Internals, as decided in the spec plus:
  - *current location*: topmost state whose `node.loc` exists and whose `node.type` matches `/Statement$|Declaration$/`; its `loc.start.line`. Polyfill nodes have no `loc`.
  - *depth*: number of distinct `state.scope` objects on the stack.
  - *frames*: walk the stack from the top; a new frame starts where `state.scope` changes. Frame name: the `callee` of the nearest `CallExpression` state below the boundary (`callee.name`, or `callee.property.name`, else `'anonymous'`); the bottom frame is `'(program)'`. Frame line: for the top frame the current line; for others, `loc.start.line` of that `CallExpression`. Frame ids `1..n` top first, reassigned at every stop.
  - *scopes*: `Local` for frames above the bottom (the frame's `scope.object`), `Global` for every frame (`getGlobalScope().object` minus the property names recorded right after construction). `variablesReference` ids come from a `Map<number, InterpreterObject | unknown[]>` reset on every stop.
  - *values*: primitives via `JSON.stringify` for strings, `String()` otherwise; `undefined`/`null` literal; functions `ƒ name()`; arrays `Array(n)`; other objects `obj.class` (`Object` shows `{…}`); children: own property names of `properties` (arrays: indices then `length`), capped at `maxChildren` with a last row `…`.
  - *stepping loop*: `run(shouldStop: () => boolean)` steps until `shouldStop()` at a statement boundary (current location changed since the start, or depth changed), the program ends, or `pauseRequested`; yields with `await new Promise(r => setTimeout(r))` every `stepsPerYield` steps. `next`: stop when line changed and depth <= startDepth, or a breakpoint line is hit at any depth. `stepIn`: line changed or depth > startDepth. `stepOut`: depth < startDepth then first statement. `continue`: breakpoint hit (line in the set, and location differs from where we started).
  - *launch*: `new Interpreter(code, init)` where `init` adds `console.log`/`console.error`/`alert` natives emitting `output` (`stdout`/`stderr`/`stdout`, joined with spaces, newline appended) and calls `options.globals`; then steps to the first user statement and emits `stopped: 'entry'`. A parse error rejects `launch` with the SyntaxError and emits `output stderr`.
  - *errors*: `step()` throwing emits `output stderr` `String(e)` and `stopped` with reason `exception`, `description: String(e)`; any later step/continue emits `terminated`.
  - *end*: `step()` returning false emits `terminated`.

- [ ] **Step 1: Write the failing tests `test/js-interpreter.test.ts`**

Helper `collect(adapter)` records events; `untilEvent(adapter, 'stopped')` resolves on the next matching event. Program A:
```js
function square(x) {
  var result = x * x;
  return result;
}
var sum = 0;
for (var i = 1; i <= 3; i++) {
  sum = sum + square(i);
}
console.log('sum', sum);
```
- `launch` → `stopped` reason `entry`; `stackTrace()` is `[{ id: 1, name: '(program)', line: 5 }]` (line of `var sum = 0;`; function declarations are hoisted and not executed).
- `next()` twice → line 6 then line 7; `scopes(1)` is `[Global]` and `variables(Global)` contains `sum = '0'` and `i = '1'`, and no `console`, `Math` or other built-in.
- at line 7, `stepIn()` → stopped at line 2 with frames `[{ name: 'square', line: 2 }, { name: '(program)', line: 7 }]`; `scopes(1)` yields `Local` and `Global`; `variables(Local)` has `x = '1'`.
- `stepOut()` → back at line 7 or 8 in `(program)` with one frame.
- `setBreakpoints([{ line: 3 }])` returns `[{ line: 3, verified: true }]`; `continue()` → `stopped` reason `breakpoint` at line 3, `Local.result = '1'`; `continue()` again stops at line 3 with `result = '4'`.
- `continue()` with no breakpoints → `output` `{ category: 'stdout', output: 'sum 14\n' }` then `terminated`.
- Program B `var a = [1, 2, 3]; var o = { n: 1, s: 'x' }; var f = function named() {}; var u;` stepped to its end-1: variables show `a = 'Array(3)'` with `variablesReference > 0` whose children are `0,1,2,length`; `o = '{…}'` with children `n = '1'`, `s = '"x"'`; `f` starts with `ƒ`; `u = 'undefined'`.
- Review Focus 5: `while (true) {}` → `continue()`; after `await new Promise(r => setTimeout(r, 20))` call `pause()` → `stopped` reason `pause` arrives; `terminate()` → `terminated`.
- `throw new Error('bad')` → `output stderr` containing `'bad'` and `stopped` reason `exception`; `continue()` → `terminated`.
- `var x = ;` → `launch` rejects and an `output stderr` with `SyntaxError`.

- [ ] **Step 2: Run to verify failure** — `npx vitest run test/js-interpreter.test.ts`

- [ ] **Step 3: Implement `src/adapters/js-interpreter.ts` and `src/types/js-interpreter.d.ts`**

Import with `import Interpreter from 'js-interpreter'` (the package's `module` field is the webpack UMD build with a default export). The `(program)` frame's stop-on-entry skips `FunctionDeclaration` nodes.

- [ ] **Step 4: Run tests and type check** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: JavaScript adapter on JS-Interpreter with frames, scopes and breakpoints"`

---

### Task 10: DAP framing and WebSocket transport

**Files:**
- Create: `src/adapters/dap-transport.ts`
- Test: `test/dap-transport.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Transport { send(message: object): void; onMessage(l: (m: object) => void): () => void; onClose?(l: (reason?: string) => void): () => void; close(): void }
  export function frameContentLength(message: object): string                 // `Content-Length: N\r\n\r\n` + JSON, N = UTF-8 byte length
  export class ContentLengthParser { constructor(onMessage: (m: object) => void); push(chunk: string): void }  // handles split and merged frames
  export function webSocketTransport(url: string, options?: { framing?: 'json' | 'content-length'; WebSocket?: typeof WebSocket; protocols?: string | string[] }): Transport
  ```
  `webSocketTransport` buffers `send` until `open`; `json` framing: one `JSON.parse` per message; `content-length`: pushes `event.data` into a parser. `close` on the socket fires `onClose` listeners with `event.reason`.

- [ ] **Step 1: Write the failing tests**

- `frameContentLength({ a: 'ä' })` starts with `Content-Length: 9\r\n\r\n` (`{"a":"ä"}` is 9 bytes).
- parser: pushing one frame yields one message; pushing a frame in two halves yields it once; pushing two frames in one chunk yields two; a header split across chunks works.
- transport with a fake `WebSocket` class (records `send`, has `readyState`, emits `open`/`message`/`close`): `send` before open is queued and flushed on open; `json` framing parses messages; `content-length` framing parses concatenated frames; `close` event calls `onClose` with the reason; `close()` calls the socket's `close`.

- [ ] **Step 2: Run to verify failure** — [ ] **Step 3: Implement** — [ ] **Step 4: Run tests and type check**

- [ ] **Step 5: Commit** — `git commit -m "feat: DAP framing parser and WebSocket transport"`

---

### Task 11: Generic DAP adapter

**Files:**
- Create: `src/adapters/dap.ts`
- Create: `test/fake-dap-server.ts`
- Test: `test/dap.test.ts`

**Interfaces:**
- Produces `test/fake-dap-server.ts`: `export function createFakeDapServer(handlers: Record<string, (args: any, reply: (body?: object, success?: boolean, message?: string) => void, emit: (event: string, body?: object) => void) => void>): { transport: Transport; requests: { command: string; arguments: any }[]; emit(event: string, body?: object): void; close(reason?: string): void }`. The transport answers each request by calling the handler for `command`; responses carry `type: 'response'`, `request_seq`, `success`, `command`, `body`.
- Produces `src/adapters/dap.ts`:
  ```ts
  export type DapSource = { name?: string; path?: string; sourceReference?: number }
  export type DapAdapterOptions = {
    transport: Transport
    launch?: (code: string) => object; attach?: (code: string) => object   // exactly one
    source: { path: string } | { sourceReference: number } | ((source: DapSource) => boolean)
    prepare?: (code: string) => Promise<void>
    threadId?: number
    clientID?: string   // default 'ace-debugger'
  }
  export function createDapAdapter(options: DapAdapterOptions): DebugAdapter
  ```
  Capabilities are filled from the `initialize` response: `supportsStepOut: true` always, `supportsStepIn: true`, `supportsPause: true`, `supportsEvaluate: body.supportsEvaluateForHovers ?? true`, `supportsConditionalBreakpoints: body.supportsConditionalBreakpoints`. Flow and mapping as the spec's `adapters/dap.ts` section: `prepare` → `initialize { clientID, adapterID: 'ace-debugger', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' }` → `launch`/`attach` → on `initialized` event: `setBreakpoints { source, breakpoints }` → `configurationDone` → `threads` to pick `threadId` (first) unless configured; if no `stopped` arrives within 500 ms of `configurationDone` and the launch args do not contain `stopOnEntry: false`, send `pause`. `stackTrace { threadId, startFrame: 0, levels: 50 }` → frames mapped with `source: isEditorSource(frame.source) ? undefined : (frame.source?.name ?? frame.source?.path ?? 'unknown')`. `source` option `{ path }` matches a frame source whose `path === path`, or whose basename equals `path` when `path` has no `/`. Events: `stopped` (`reason` passed through, `description`, `line` left undefined), `continued`, `terminated`/`exited` → `terminated` once, `output` (category `stdout`/`stderr` kept, others → `console`), `breakpoint` (changed → `{ event: 'breakpoint', breakpoint }`). Transport close during a session → `terminated` and an `output stderr` with the reason. Requests time out after 10 s with a rejection. `terminate()` sends `terminate` if `supportsTerminateRequest` else `disconnect`, then closes the transport after the response or 1000 ms.

- [ ] **Step 1: Write `test/fake-dap-server.ts`**

- [ ] **Step 2: Write the failing tests `test/dap.test.ts`**

A standard handler set `gdbLike` answering `initialize` with `{ supportsConfigurationDoneRequest: true, supportsTerminateRequest: true }` and emitting `initialized` after `launch`, `setBreakpoints` echoing verified at the same lines, `configurationDone`, `threads` with `[{ id: 7, name: 'main' }]` then emitting `stopped { reason: 'entry', threadId: 7 }`, `stackTrace` with two frames (`main.c` and `/usr/lib/libc.so`), `scopes`, `variables`, `next`/`stepIn`/`stepOut`/`continue`/`pause` replying and emitting `continued` then `stopped { reason: 'step' }`.
- `launch({ code, breakpoints: [{ line: 3 }] })` sends requests in the order `initialize, launch, setBreakpoints, configurationDone, threads` with `launch.arguments` equal to `options.launch(code)` and `setBreakpoints.arguments.source.path === 'main.c'`; `prepare` was awaited before `initialize`.
- the `stopped` event reaches the adapter's listener with reason `entry`; `stackTrace()` returns the `main.c` frame with `source: undefined` and the libc frame with `source: '/usr/lib/libc.so'` (matching by basename because the configured path has no directory).
- `next()` sends `next { threadId: 7 }`; same for `stepIn`, `stepOut`, `continue`, `pause`.
- `variables(5)` sends `variables { variablesReference: 5 }` and returns the body's `variables`.
- `evaluate('x', 1)` sends `evaluate { expression: 'x', frameId: 1, context: 'watch' }`.
- a `stopped` that never arrives: with fake timers, after 500 ms a `pause` request is sent; with `launch: () => ({ stopOnEntry: false })` it is not.
- a server `output` event with category `console` is passed through; `telemetry` becomes `console`.
- `terminate()` sends `terminate`, and `exited` + `terminated` from the server produce exactly one `terminated` event.
- `server.close('gone')` during a session → `terminated` plus `output stderr` containing `'gone'`.
- an unknown command rejected by the server (`success: false, message: 'nope'`) makes `next()` reject with `'nope'`.
- `source: { sourceReference: 3 }` matches frames whose `source.sourceReference === 3`; a function matcher is called with the frame's source.

- [ ] **Step 3: Run to verify failure** — [ ] **Step 4: Implement `src/adapters/dap.ts`** — [ ] **Step 5: Run tests and type check**

- [ ] **Step 6: Commit** — `git commit -m "feat: generic DAP adapter over a pluggable transport"`

---

### Task 12: Builds, demo page and size check

**Files:**
- Create: `scripts/build-iife.mjs`, `demo/index.html`, `demo/main.ts`, `demo/vite.config.ts`, `scripts/check-size.mjs`
- Modify: `package.json` (scripts `build` already set; add `"size": "node scripts/check-size.mjs"`, `"check": "npm run typecheck && npm test && npm run build && npm run size"`)

**Interfaces:**
- `scripts/build-iife.mjs`: esbuild bundles `src/index.ts` → `dist/index.iife.js` (`format: 'iife'`, `globalName: 'AceDebugger'`, `minify: true`, external none; `src/style.css?inline` resolved with an esbuild `loader: { '.css': 'text' }` plus a tiny plugin that strips the `?inline` suffix), `src/adapters/js-interpreter.ts` → `dist/adapters/js-interpreter.iife.js` (`globalName: 'AceDebuggerJsInterpreter'`; esbuild `alias: { 'js-interpreter': './scripts/shims/js-interpreter-global.ts' }`, a one-line module `export default (globalThis as any).Interpreter`, so the script-tag build uses the JS-Interpreter the page loaded), and `src/adapters/dap.ts` → `dist/adapters/dap.iife.js` (`globalName: 'AceDebuggerDap'`).
- `scripts/check-size.mjs`: fails when `dist/index.js` exceeds 30 000 bytes or when it contains the strings `'js-interpreter'` or `'ace-builds'` (import leak).
- `demo/vite.config.ts`: `root: 'demo'`, `resolve.alias: { 'ace-debugger': '/../src' }` (use `fileURLToPath` for the absolute path), `build.outDir: '../dist-demo'`, `server.port: 4173`.
- `demo/index.html`: a heading, the editor `<div id="editor">` (height 320px), `<div id="panel">` beside it in a CSS grid (so the demo shows the "panel beside the code" layout a host can build), a `<pre id="output">`, a `<select id="theme">` with `textmate` and `monokai`, and `<script type="module" src="./main.ts">`.
- `demo/main.ts`: imports `ace-builds/src-noconflict/ace`, `mode-javascript`, `theme-textmate`, `theme-monokai`, `ace-debugger` and `ace-debugger/adapters/js-interpreter`; sets Program A from Task 9 as the value; `attachDebugger(editor, { adapter: createJsInterpreterAdapter(), ace, panelContainer: document.getElementById('panel')!, onOutput: e => output.textContent += e.output })`; theme select switches `editor.setTheme`.

- [ ] **Step 1: Write the scripts, the demo and the config**

- [ ] **Step 2: Build and check**

Run: `npm run build && npm run size && ls dist dist/adapters`
Expected: `dist/index.js`, `dist/index.d.ts`, `dist/index.iife.js`, `dist/style.css`, `dist/adapters/js-interpreter.js`, `dist/adapters/js-interpreter.iife.js`, `dist/adapters/dap.js`, `dist/adapters/dap.iife.js`, `.d.ts` for the adapters; size check prints the byte count and passes.

- [ ] **Step 3: Check the package contents**

Run: `npm pack --dry-run 2>&1 | grep -E 'dist/|README|LICENSE'` — Expected: only `dist/**`, `README.md`, `LICENSE` (README is written in Task 14; its absence here is a warning only).

- [ ] **Step 4: Smoke the demo by hand**

Run: `npm run dev -- --host 127.0.0.1` and open the URL, or let a browser tool do it: set a breakpoint on line 3 by clicking the gutter, press Start, Continue, see the marker on line 3 and `result` in the panel. Fix what is visibly wrong (layout, colours) before committing.

- [ ] **Step 5: Commit** — `git commit -m "build: library, IIFE and demo builds with a size check"`

---

### Task 13: Playwright smoke test

**Files:**
- Create: `playwright.config.ts`, `test/e2e/debugger.spec.ts`
- Modify: `vitest.config.ts` (`test.exclude: ['test/e2e/**']` so Vitest ignores the Playwright spec)

- [ ] **Step 1: Install a browser** — `npx playwright install chromium`

- [ ] **Step 2: Write `playwright.config.ts`**: `testDir: 'test/e2e'`, `webServer: { command: 'npm run dev -- --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: true }`, `use: { baseURL: 'http://localhost:4173' }`, project chromium.

- [ ] **Step 3: Write the failing test `test/e2e/debugger.spec.ts`**

```ts
test('breakpoint, run, step, variable changes', async ({ page }) => {
  await page.goto('/')
  await page.locator('.ace_gutter-cell', { hasText: /^3$/ }).click()
  await expect(page.locator('.ace_gutter-cell.acedbg-breakpoint')).toHaveCount(1)
  await page.getByRole('button', { name: 'Start' }).click()
  await expect(page.locator('.acedbg-status')).toHaveText(/Stopped at line 5/)
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(page.locator('.acedbg-status')).toHaveText(/Stopped at line 3 in square/)
  await expect(page.locator('.ace_gutter-cell.acedbg-current-gutter')).toHaveText(/3/)
  const result = page.getByRole('treeitem', { name: /^result/ })
  await expect(result).toContainText('1')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(result).toContainText('4 *')
  await expect(result).toHaveClass(/acedbg-changed/)
})
```

- [ ] **Step 4: Run** — `npm run e2e` — Expected: 1 passed. Fix selectors or the panel's accessible names (treeitem name must start with the variable name) until it passes.

- [ ] **Step 5: Commit** — `git commit -m "test: Playwright smoke test against the demo"`

---

### Task 14: README and the manual gdb bridge

**Files:**
- Create: `README.md`, `tools/dap-stdio-bridge.mjs`, `docs/adapters.md`

- [ ] **Step 1: Write `tools/dap-stdio-bridge.mjs`**

A Node script (`node tools/dap-stdio-bridge.mjs --port 4711 -- gdb -i=dap`) that starts the command after `--`, listens with the `ws` package (`npm i -D ws`) on the port, forwards each WebSocket text frame to the child's stdin with Content-Length framing, and parses the child's stdout with the same framing into one frame per message (`json` framing on the WebSocket side). Logs messages to stderr with `--verbose`.

- [ ] **Step 2: Prove the DAP adapter once by hand against gdb**

Compile `demo/c/hello.c` (a 10-line program with a loop, `gcc -g -O0 -o /tmp/hello demo/c/hello.c`), run the bridge, and in a scratch HTML page attach with `createDapAdapter({ transport: webSocketTransport('ws://localhost:4711'), launch: () => ({ program: '/tmp/hello', stopAtBeginningOfMainSubprogram: true }), source: { path: 'hello.c' } })`. Expected: stopped at `main`, stepping works, `Local` shows the loop variable. Record the exact launch arguments that worked in `docs/adapters.md`. If gdb is not installed, record that the step was skipped.

- [ ] **Step 3: Write `README.md`**

Sections: what it is (two sentences and the ASCII sketch from the spec), install (`npm i ace-debugger`), quick start (the demo's `attachDebugger` call), options table (`AttachOptions`), handle API, the adapter interface with the type block from the spec and a paragraph on writing one (1-based lines, `stopped` without `line` is fine, lazy variables), shipped adapters (js-interpreter: options; dap: options, transports, framing, the bridge script, the gdb launch arguments from Step 2), styling (custom properties list, `.ace_dark`), keyboard (default keys and the F11/F10/F6 caveats, how to pass a key map), accessibility notes, hosts with framework-managed DOM must pass `panelContainer`, development (`npm run check`, `npm run dev`, `npm run e2e`), licence.

- [ ] **Step 4: Write `docs/adapters.md`**: a guide for the three planned adapters, one section each: JSCPP (`JSCPP.run(code, null, { debug: true })` yields a stepping object; map `nextNode().sLine` to `stopped`, `rt.scope` to scopes), Skulpt (`Sk.configure` with a `debugger` / suspension handler; `Sk.misceval` suspensions give the line), gdb via CodeRunner (tunnel `gdb -i=dap` through `exec`/`stdin`/`stdout`, Content-Length framing, source path is the file name sent in `data`). Each with the fields of `DebugAdapter` they fill and what they can skip.

- [ ] **Step 5: Run the full check** — `npm run check && npm run e2e` — Expected: all green.

- [ ] **Step 6: Commit** — `git commit -m "docs: README, adapter guide and a stdio-to-WebSocket DAP bridge"`
