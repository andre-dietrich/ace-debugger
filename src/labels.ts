export const DEFAULT_LABELS = {
  start: 'Start',
  restart: 'Restart',
  continue: 'Continue',
  next: 'Step over',
  stepIn: 'Step into',
  stepOut: 'Step out',
  pause: 'Pause',
  stop: 'Stop',
  toggleBreakpoint: 'Toggle breakpoint',
  toolbar: 'Debugger',
  callStack: 'Call stack',
  variables: 'Variables',
  watch: 'Watch',
  addWatch: 'Add an expression to watch',
  watchPlaceholder: 'Expression …',
  removeWatch: 'Remove {expression}',
  noVariables: 'No variables',
  idle: 'Ready',
  starting: 'Starting …',
  running: 'Running …',
  stopped: 'Stopped',
  stoppedAt: 'Stopped at line {line}{name}',
  inFunction: ' in {name}',
  finished: 'Program finished',
  changed: 'changed',
  /** the value before this stop, beside the new one */
  wasValue: 'was {value}',
  /** one change in the line below the status */
  changedValue: '{name} {before} → {value}',
  /** the following ones are for screen readers */
  announceLine: 'Line {line}{name}: {code}',
  announceChanged: 'Changed: {values}',
  breakpoint: 'Breakpoint',
  breakpointSet: 'Breakpoint set, line {line}',
  breakpointRemoved: 'Breakpoint removed, line {line}',
  breakpointMoved: 'Breakpoint moved from line {from} to line {to}',
  breakpointUnreachable: 'Breakpoint in line {line} cannot be reached',
  errorPrefix: 'Debugger: ',
  otherSource: '{name} ({source})',
}

export type LabelKey = keyof typeof DEFAULT_LABELS
export type Labels = Record<LabelKey, string>

/** Replaces `{key}` by the value of `key`, unknown placeholders stay. */
export function format(label: string, values: Record<string, string | number>): string {
  return label.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match))
}
