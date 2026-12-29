import type { AceEditorLike } from './ace-types'
import type { Announcer } from './announcer'
import { toLine, type DebugController } from './controller'
import { format, type Labels } from './labels'
import type { VariableRow } from './tree'
import type { StoppedInfo } from './types'

/** How long a stop is held back until the changed values are known. */
const VALUES_TIMEOUT = 250
/** Short programs are not announced as running. */
const RUNNING_DELAY = 700
const MAX_CHANGES = 5

/** Others, like an exception or a signal, are told to the user. */
const USUAL_REASONS = new Set(['entry', 'step', 'breakpoint', 'function breakpoint', 'pause', 'goto'])

export const unusualReason = ({ reason, description }: StoppedInfo) =>
  USUAL_REASONS.has(reason) ? '' : description || reason

/** With `code` for the line, if the frame belongs to the code in the editor. */
export function stoppedText({ frames: [frame] }: StoppedInfo, labels: Labels, codeOf?: (line: number) => string): string {
  if (!frame) return labels.stopped
  const { line, source } = frame
  const isOther = source !== undefined
  const name = codeOf && isOther ? format(labels.otherSource, { name: frame.name, source }) : frame.name
  const values = { line, name: name ? format(labels.inFunction, { name }) : '' }
  return codeOf && !isOther
    ? format(labels.announceLine, { ...values, code: codeOf(line) })
    : format(labels.stoppedAt, values)
}

type Options = {
  editor: AceEditorLike
  controller: DebugController
  announcer: Announcer
  labels: Labels
  /** the panel will report the changed values */
  hasValues: boolean
}

/** Puts into words what others see: position, code, changed values and breakpoints. */
export function announceSession({ editor, controller, announcer, labels, hasValues }: Options) {
  const { events } = controller
  let pending: { text: string; timer: ReturnType<typeof setTimeout> } | null = null

  const cancel = () => {
    if (pending) clearTimeout(pending.timer)
    pending = null
  }

  function sayPending(changes = ''): void {
    if (!pending) return
    announcer.say(pending.text + changes)
    cancel()
  }

  events.on('stopped', info => {
    cancel()
    const text = stoppedText(info, labels, line => editor.session.getLine(line - 1).trim())
    const reason = unusualReason(info)
    pending = { text: reason ? `${reason}. ${text}` : text, timer: setTimeout(sayPending, VALUES_TIMEOUT) }
    if (!hasValues) sayPending()
  })

  events.on('stateChange', state => {
    if (state !== 'stopped') cancel()
    if (state === 'running') announcer.say(labels.running, RUNNING_DELAY)
    if (state === 'terminated') announcer.say(labels.finished)
  })
  events.on('error', text => announcer.say(text))

  events.on('breakpointToggled', ({ line, isSet }) =>
    announcer.say(format(isSet ? labels.breakpointSet : labels.breakpointRemoved, { line }))
  )
  events.on('breakpointPlaced', ({ requested, line, verified }) =>
    announcer.say(
      verified
        ? format(labels.breakpointMoved, { from: requested, to: line })
        : format(labels.breakpointUnreachable, { line })
    )
  )

  // the dot in the gutter is not part of the text that is read
  let lastRow = editor.getCursorPosition().row
  const onCursor = () => {
    const { row } = editor.getCursorPosition()
    const hasMoved = row !== lastRow
    lastRow = row
    if (hasMoved && !controller.isMovingCursor && editor.isFocused() && controller.breakpoints.includes(toLine(row)))
      announcer.say(labels.breakpoint)
  }
  editor.on('changeSelection', onCursor)

  return {
    /** Has to be called once after every stop. */
    onValues(changed: VariableRow[]): void {
      if (!changed.length) return sayPending()
      const values = changed.slice(0, MAX_CHANGES).map(({ name, value }) => `${name} ${value}`)
      if (changed.length > MAX_CHANGES) values.push('…')
      const text = format(labels.announceChanged, { values: values.join(', ') })
      if (pending) sayPending(`. ${text}`)
      else announcer.say(text)
    },
    destroy(): void {
      cancel()
      editor.off('changeSelection', onCursor)
    },
  }
}
