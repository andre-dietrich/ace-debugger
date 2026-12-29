// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Announcer } from '../src/announcer'

let announcer: Announcer
const region = () => document.querySelector('.acedbg-announcer')!

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  announcer = new Announcer(document.body)
})
afterEach(() => void vi.useRealTimers())

describe('Announcer', () => {
  it('is a polite live region that exists before the first message', () => {
    expect(region().getAttribute('aria-live')).toBe('polite')
    expect(region().getAttribute('aria-atomic')).toBe('true')
    expect(region().textContent).toBe('')
  })

  it('joins messages that come together', () => {
    announcer.say('one')
    announcer.say('two')
    vi.advanceTimersByTime(100)
    expect(region().textContent).toBe('one. two')
  })

  it('changes the text when the same message comes again', () => {
    announcer.say('one')
    vi.advanceTimersByTime(100)
    const before = region().textContent
    announcer.say('one')
    vi.advanceTimersByTime(100)
    expect(region().textContent).not.toBe(before)
    expect(region().textContent!.trim()).toBe('one')
  })

  it('drops a delayed message if another one comes first', () => {
    announcer.say('running', 500)
    vi.advanceTimersByTime(300)
    announcer.say('stopped')
    vi.advanceTimersByTime(1000)
    expect(region().textContent).toBe('stopped')
    announcer.say('running', 500)
    vi.advanceTimersByTime(500)
    expect(region().textContent).toBe('running')
  })

  it('destroy removes it and its timers', () => {
    announcer.say('one')
    announcer.destroy()
    expect(region()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})
