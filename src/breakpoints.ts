import type { AceEditorLike, AceSessionLike, Delta } from './ace-types'

const CLASS = 'acedbg-breakpoint'

const normalize = (rows: number[]) =>
  [...new Set(rows)].filter(row => Number.isInteger(row) && row >= 0).sort((a, b) => a - b)

/** Ace does not move breakpoints when lines are inserted or removed. */
export function shiftRows(rows: number[], { action, start, end }: Delta): number[] {
  const n = end.row - start.row
  if (n === 0) return rows
  // both at column 0: whole lines were inserted or removed
  const wholeLines = start.column === 0 && end.column === 0
  return normalize(
    rows.map(row => {
      if (row < start.row || (row === start.row && !wholeLines)) return row
      if (action === 'insert') return row + n
      if (row === start.row) return -1
      if (row === end.row) return start.row
      return row < end.row ? -1 : row - n
    })
  )
}

/** The breakpoints of the current EditSession, as sorted 0-based rows. */
export class BreakpointStore {
  rows: number[] = []
  /** only for changes by the user, not for those that follow an edit */
  onToggle: (row: number, isSet: boolean) => void = () => {}
  private unverified = new Set<number>()
  private drawn: number[] = []
  private session: AceSessionLike
  private isDestroyed = false
  private stored = new WeakMap<AceSessionLike, number[]>()

  constructor(
    private editor: AceEditorLike,
    public onChange: (rows: number[]) => void = () => {}
  ) {
    this.session = editor.session
    this.session.on('change', this.onEdit)
    editor.on('changeSession', this.onSession)
    editor.on('guttermousedown', this.onGutter)
  }

  set(rows: number[]): void {
    const next = normalize(rows)
    if (this.isDestroyed || next.join() === this.rows.join()) return
    this.rows = next
    this.draw()
    this.onChange([...next])
  }

  toggle(row: number): void {
    this.unverified.delete(row)
    const isSet = !this.rows.includes(row)
    this.set(isSet ? [...this.rows, row] : this.rows.filter(r => r !== row))
    this.onToggle(row, isSet)
  }

  /** Rows that are missing in the map count as verified. */
  setVerified(verified: Map<number, boolean>): void {
    this.unverified = new Set([...verified].filter(([, ok]) => !ok).map(([row]) => row))
    this.draw()
  }

  /** Moves breakpoints to the rows where the adapter has placed them. */
  applyAdjustment(reported: { requested: number; actual: number }[]): void {
    const moved = new Map(reported.map(({ requested, actual }) => [requested, actual]))
    this.set(this.rows.map(row => moved.get(row) ?? row))
  }

  destroy(): void {
    this.isDestroyed = true
    this.rows = []
    this.draw()
    this.session.off('change', this.onEdit)
    this.editor.off('changeSession', this.onSession)
    this.editor.off('guttermousedown', this.onGutter)
  }

  // only the own ones, the host may have set others
  private draw(): void {
    for (const row of this.drawn) this.session.clearBreakpoint(row)
    this.drawn = this.rows
    for (const row of this.rows)
      this.session.setBreakpoint(row, this.unverified.has(row) ? `${CLASS} ${CLASS}--unverified` : CLASS)
  }

  private onEdit = (delta: Delta) => this.set(shiftRows(this.rows, delta))

  private onSession = ({ session }: { session: AceSessionLike }) => {
    const { rows } = this
    this.stored.set(this.session, rows)
    this.session.off('change', this.onEdit)
    this.rows = []
    this.unverified.clear()
    this.draw()

    this.session = session
    session.on('change', this.onEdit)
    this.rows = this.stored.get(session) ?? []
    this.draw()
    if (rows.join() !== this.rows.join()) this.onChange([...this.rows])
  }

  private onGutter = (event: any) => {
    if (event.getButton() !== 0) return
    if (event.domEvent?.target?.classList?.contains('ace_fold-widget')) return
    this.toggle(event.getDocumentPosition().row)
    event.stop()
  }
}
