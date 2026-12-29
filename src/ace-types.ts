// The part of Ace that the overlay uses. Structural types, so that every Ace
// build fits and the package needs no import of ace-builds.

export type Delta = {
  action: 'insert' | 'remove'
  start: { row: number; column: number }
  end: { row: number; column: number }
}

export type Range = object
export type RangeCtor = new (startRow: number, startColumn: number, endRow: number, endColumn: number) => Range

export interface AceSessionLike {
  getValue(): string
  getLength(): number
  setBreakpoint(row: number, className: string): void
  clearBreakpoint(row: number): void
  addMarker(range: any, className: string, type?: any, inFront?: boolean): number
  removeMarker(id: number): void
  addGutterDecoration(row: number, className: string): void
  removeGutterDecoration(row: number, className: string): void
  on(name: any, listener: (...args: any[]) => any): any
  off(name: any, listener: (...args: any[]) => any): any
}

export type AceCommand = {
  name: string
  bindKey: { win: string; mac: string }
  readOnly: boolean
  exec: () => void
}

export interface AceEditorLike {
  container: HTMLElement
  session: AceSessionLike
  on(name: any, listener: (...args: any[]) => any): any
  off(name: any, listener: (...args: any[]) => any): any
  getReadOnly(): boolean
  setReadOnly(readOnly: boolean): void
  getCursorPosition(): { row: number; column: number }
  commands: { addCommand(command: any): void; removeCommand(command: any): void }
  renderer: {
    scrollToLine(row: number, center: boolean, animate: boolean, callback?: any): void
    getFirstFullyVisibleRow(): number
    getLastFullyVisibleRow(): number
  }
}
