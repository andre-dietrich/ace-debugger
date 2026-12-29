import type { AceEditorLike, RangeCtor } from './ace-types'

/** Marks the line that runs next, or the line of a selected calling function. */
export class CurrentLineMarker {
  private remove: (() => void) | null = null

  constructor(
    private editor: AceEditorLike,
    private Range: RangeCtor
  ) {}

  show(row: number, kind: 'current' | 'frame'): void {
    this.clear()
    const { session, renderer } = this.editor
    const gutterClass = `acedbg-${kind}-gutter`
    const id = session.addMarker(new this.Range(row, 0, row, 1), `acedbg-${kind}-line`, 'fullLine')
    session.addGutterDecoration(row, gutterClass)
    this.remove = () => {
      session.removeMarker(id)
      session.removeGutterDecoration(row, gutterClass)
    }
    if (row < renderer.getFirstFullyVisibleRow() || row > renderer.getLastFullyVisibleRow())
      renderer.scrollToLine(row, true, true)
  }

  clear(): void {
    this.remove?.()
    this.remove = null
  }

  destroy(): void {
    this.clear()
  }
}
