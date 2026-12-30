// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DEFAULT_LABELS } from '../src/labels'
import { injectStyles, removeStyles } from '../src/style'
import { Toolbar } from '../src/toolbar'
import { DEFAULT_KEYS, type Capabilities, type KeyMap } from '../src/types'

const names = ['continue', 'next', 'stepIn', 'stepOut', 'pause', 'stop', 'start'] as const
const actions = Object.fromEntries(names.map(n => [n, vi.fn<() => void>()])) as Record<(typeof names)[number], ReturnType<typeof vi.fn<() => void>>>

function create({ overlay = true, keys = DEFAULT_KEYS as KeyMap | null, capabilities = { supportsPause: true } as Capabilities, simple = false } = {}) {
  document.body.innerHTML = ''
  return new Toolbar({ container: document.body, overlay, labels: DEFAULT_LABELS, keys, capabilities, simple, actions })
}
const root = () => document.querySelector<HTMLElement>('.acedbg-toolbar')!
const button = (name: string) => root().querySelector<HTMLButtonElement>(`[data-action=${name}]`)!
const enabled = () => names.filter(n => button(n).getAttribute('aria-disabled') === 'false')

beforeEach(() => names.forEach(n => actions[n].mockClear()))

describe('Toolbar', () => {
  it('is a named toolbar with a status', () => {
    create()
    expect(root().getAttribute('role')).toBe('toolbar')
    expect(root().getAttribute('aria-label')).toBe('Debugger')
    expect([...root().querySelectorAll('button')].map(b => b.dataset.action)).toEqual([...names])
    // the announcer speaks
    expect(root().querySelector('.acedbg-status')!.hasAttribute('aria-live')).toBe(false)
  })

  it('has the status before the buttons, which would move with its length otherwise', () => {
    create()
    expect(root().firstElementChild!.contains(root().querySelector('.acedbg-status'))).toBe(true)
    expect(root().querySelector('.acedbg-sep')!.nextElementSibling).toBe(button('stop'))
  })

  it('hides what the adapter cannot do', () => {
    create({ capabilities: { supportsStepOut: false } })
    expect(names.filter(n => button(n).hidden)).toEqual(['stepOut', 'pause'])
  })

  it('hides the steps into and out of functions for beginners', () => {
    create({ simple: true })
    expect(names.filter(n => button(n).hidden)).toEqual(['stepIn', 'stepOut'])
  })

  it('shows the changes below the status until the next one', () => {
    const toolbar = create({ overlay: false })
    toolbar.setStatus('Stopped at line 3')
    toolbar.setChanges('Changed: x 2 → 3')
    expect(root().querySelector('.acedbg-changes')!.textContent).toBe('Changed: x 2 → 3')
    toolbar.setStatus('Stopped at line 4')
    expect(root().querySelector('.acedbg-changes')!.textContent).toBe('')
  })

  it('enables the buttons that fit to the state', () => {
    const toolbar = create()
    const icon = button('start').innerHTML
    expect(enabled()).toEqual(['start'])
    toolbar.setState('starting')
    expect(enabled()).toEqual(['stop'])
    toolbar.setState('running')
    expect(enabled()).toEqual(['pause', 'stop'])
    toolbar.setState('stopped')
    expect(enabled()).toEqual(['continue', 'next', 'stepIn', 'stepOut', 'stop', 'start'])
    expect(button('start').getAttribute('aria-label')).toBe('Restart')
    expect(button('start').innerHTML).not.toBe(icon)
    toolbar.setState('terminated')
    expect(enabled()).toEqual(['start'])
    expect(button('start').getAttribute('aria-label')).toBe('Start')
    expect(button('start').innerHTML).toBe(icon)
  })

  it('runs actions of enabled buttons only', () => {
    const toolbar = create()
    button('next').click()
    expect(actions.next).not.toHaveBeenCalled()
    toolbar.setState('stopped')
    button('next').click()
    expect(actions.next).toHaveBeenCalledTimes(1)
  })

  it('shows the keys in the tooltips', () => {
    create()
    expect(button('continue').title).toBe('Continue (F5)')
    expect(button('start').title).toBe('Start')
    create({ keys: null })
    expect(button('continue').title).toBe('Continue')
  })

  it('floats over the editor only without a container of the host', () => {
    create()
    expect(root().classList.contains('acedbg-toolbar--overlay')).toBe(true)
    create({ overlay: false })
    expect(root().classList.contains('acedbg-toolbar--overlay')).toBe(false)
  })

  it('keeps clicks and keys away from the editor below', () => {
    create()
    const outside = vi.fn()
    for (const type of ['mousedown', 'keydown']) {
      document.body.addEventListener(type, outside)
      button('next').dispatchEvent(new Event(type, { bubbles: true }))
    }
    expect(outside).not.toHaveBeenCalled()
  })

  it('destroy removes it', () => {
    create().destroy()
    expect(root()).toBeNull()
  })
})

describe('injectStyles', () => {
  it('adds the style sheet once', () => {
    injectStyles()
    injectStyles()
    const styles = document.querySelectorAll('#acedbg-style')
    expect(styles).toHaveLength(1)
    expect(styles[0].textContent).toContain('.acedbg-current-line')
    removeStyles()
    expect(document.querySelector('#acedbg-style')).toBeNull()
  })
})
