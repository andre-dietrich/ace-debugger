import { element } from './dom'
import type { Labels } from './labels'
import type { Capabilities, KeyMap, SessionState } from './types'

type Action = 'start' | 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop'
export type ToolbarActions = Record<Action, () => void>

// SVG paths, 16 x 16
const ICONS: Record<Action, string> = {
  start: 'M3 1.5v13L14 8z',
  continue: 'M2 2h2.2v12H2zM6 2v12l8.5-6z',
  next: 'M8 10.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM2 8.5a6 6 0 0 1 10.6-3.7V2h1.8v6H8.6V6.2h2.8A4.2 4.2 0 0 0 3.8 8.5z',
  stepIn: 'M8 10.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7.1 1h1.8v4.7l2-2 1.3 1.3L8 9.2 3.8 5l1.3-1.3 2 2z',
  stepOut: 'M8 10.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7.1 9.2h1.8V4.5l2 2 1.3-1.3L8 1 3.8 5.2l1.3 1.3 2-2z',
  pause: 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z',
  stop: 'M2.5 2.5h11v11h-11z',
}

const RESTART = 'M8 2.2V0l4 3.2-4 3.2V4.2A4.4 4.4 0 1 0 12.4 8.6h2A6.4 6.4 0 1 1 8 2.2z'

const icon = (path: string) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`

// Start is last: a second click on it must not hit the button that appears there
const ORDER: Action[] = ['continue', 'next', 'stepIn', 'stepOut', 'pause', 'stop', 'start']

const ENABLED: Record<SessionState, Action[]> = {
  idle: ['start'],
  starting: ['stop'],
  running: ['pause', 'stop'],
  stopped: ['start', 'continue', 'next', 'stepIn', 'stepOut', 'stop'],
  terminated: ['start'],
}

type Options = {
  container: HTMLElement
  overlay: boolean
  labels: Labels
  keys: KeyMap | null
  capabilities: Capabilities | undefined
  /** without the steps into and out of functions */
  simple?: boolean
  actions: ToolbarActions
}

/** What a button looks like, besides its icon. */
const STYLE: Partial<Record<Action, string>> = { next: 'acedbg-btn--primary', stop: 'acedbg-btn--stop' }

export class Toolbar {
  readonly element: HTMLElement
  private buttons = {} as Record<Action, HTMLButtonElement>
  private status = element('span', { class: 'acedbg-status' })
  private changes = element('span', { class: 'acedbg-changes' })

  constructor(private options: Options) {
    const { container, overlay, labels, capabilities = {}, simple, actions } = options
    this.element = element('div', {
      class: 'acedbg-toolbar' + (overlay ? ' acedbg-toolbar--overlay' : ''),
      role: 'toolbar',
      'aria-label': labels.toolbar,
    })
    // before the buttons, which would move with the length of the text otherwise
    this.element.append(element('div', { class: 'acedbg-text' }, this.status, this.changes))

    for (const action of ORDER) {
      if (action === 'stop') this.element.append(element('span', { class: 'acedbg-sep', 'aria-hidden': 'true' }))
      const button = element('button', { type: 'button', class: ['acedbg-btn', STYLE[action]].join(' ').trim(), 'data-action': action })
      button.innerHTML = icon(ICONS[action])
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') === 'false') actions[action]()
      })
      this.buttons[action] = button
      this.element.append(button)
    }
    this.buttons.stepIn.hidden = capabilities.supportsStepIn === false || !!simple
    this.buttons.stepOut.hidden = capabilities.supportsStepOut === false || !!simple
    this.buttons.pause.hidden = !capabilities.supportsPause

    // The focus stays in the editor, where the keys work, and the editor does
    // not take a click on the overlay for one on the code.
    this.element.addEventListener('mousedown', event => {
      event.preventDefault()
      event.stopPropagation()
    })
    this.element.addEventListener('keydown', event => event.stopPropagation())

    this.setState('idle')
    container.append(this.element)
  }

  setState(state: SessionState): void {
    const { labels, keys } = this.options
    this.element.dataset.state = state
    this.buttons.start.innerHTML = icon(state === 'stopped' ? RESTART : ICONS.start)
    for (const action of ORDER) {
      const button = this.buttons[action]
      const label = action === 'start' && state === 'stopped' ? labels.restart : labels[action]
      const key = keys && action !== 'start' ? keys[action] : ''
      button.setAttribute('aria-label', label)
      button.title = key ? `${label} (${key})` : label
      // `disabled` would take the keyboard focus away on every step
      button.setAttribute('aria-disabled', String(!ENABLED[state].includes(action)))
    }
  }

  /** A new status is a new position, the changes of the last one are gone. */
  setStatus(text: string): void {
    if (this.status.textContent !== text) this.status.textContent = text
    this.status.title = text
    this.setChanges('')
  }

  /** The line below the status, what has changed since the last stop. */
  setChanges(text: string): void {
    this.changes.textContent = text
    this.changes.title = text
  }

  destroy(): void {
    this.element.remove()
  }
}
