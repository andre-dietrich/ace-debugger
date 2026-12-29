import { element } from './dom'

/** Messages that come within this time are read as one. */
const JOIN_TIME = 80

/** Tells screen readers what happens, independent of the visible parts. */
export class Announcer {
  private region = element('div', { class: 'acedbg-announcer', 'aria-live': 'polite', 'aria-atomic': 'true' })
  private messages: string[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private delayed: ReturnType<typeof setTimeout> | undefined

  constructor(container: HTMLElement) {
    container.append(this.region)
  }

  /** A message with a delay is dropped if another one comes before. */
  say(text: string, delay = 0): void {
    clearTimeout(this.delayed)
    if (delay) {
      this.delayed = setTimeout(() => this.write(text), delay)
      return
    }
    this.messages.push(text)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      this.write(this.messages.splice(0).join('. '))
    }, JOIN_TIME)
  }

  destroy(): void {
    clearTimeout(this.timer)
    clearTimeout(this.delayed)
    this.region.remove()
  }

  private write(text: string): void {
    // only a changed text is read, so a repeated one gets an invisible space
    this.region.textContent = this.region.textContent === text ? text + '\u00a0' : text
  }
}
