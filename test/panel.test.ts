// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BreakpointStore } from '../src/breakpoints'
import { DebugController } from '../src/controller'
import { DEFAULT_LABELS } from '../src/labels'
import { CurrentLineMarker } from '../src/marker'
import { Panel } from '../src/panel'
import type { Capabilities } from '../src/types'
import { createFakeAdapter, settle, type FakeAdapter } from './fake-adapter'
import { createFakeEditor, FakeRange } from './fake-ace'

let adapter: FakeAdapter
let controller: DebugController
let panel: Panel
let host: HTMLElement

function setup(capabilities: Capabilities = {}) {
  document.body.innerHTML = '<div id="host"></div>'
  host = document.getElementById('host')!
  adapter = createFakeAdapter()
  adapter.capabilities = capabilities
  const editor = createFakeEditor()
  controller = new DebugController({
    editor,
    adapter,
    breakpoints: new BreakpointStore(editor),
    marker: new CurrentLineMarker(editor, FakeRange),
    labels: DEFAULT_LABELS,
  })
  panel = new Panel({ container: host, controller, labels: DEFAULT_LABELS, capabilities })
}

const stop = async () => {
  adapter.emit({ event: 'stopped', reason: 'step' })
  await settle()
}
const tree = () => host.querySelector<HTMLElement>('[role=tree]')!
const items = () => [...tree().querySelectorAll<HTMLElement>('[role=treeitem]')]
const item = (name: string) => items().find(i => i.querySelector('.acedbg-name')!.textContent === name)!
const value = (name: string) => item(name).querySelector('.acedbg-value')!.textContent
const expand = async (name: string) => {
  item(name).querySelector<HTMLElement>('.acedbg-row')!.click()
  await settle()
}
const frames = () => [...host.querySelectorAll<HTMLElement>('[role=option]')]
const press = (key: string) =>
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

beforeEach(async () => {
  setup()
  await controller.start()
  await stop()
})
afterEach(() => vi.restoreAllMocks())

describe('Panel', () => {
  it('shows the stack and the first scope', () => {
    expect(frames().map(f => f.textContent)).toEqual(['square 3', 'main 7'])
    expect(frames().map(f => f.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    expect(items().map(i => i.querySelector('.acedbg-name')!.textContent)).toEqual(['Local', 'x', 'result', 'Global'])
    expect(value('x')).toBe('3')
    expect(item('Local').getAttribute('aria-expanded')).toBe('true')
    expect(item('Global').getAttribute('aria-expanded')).toBe('false')
    expect(item('x').hasAttribute('aria-expanded')).toBe(false)
    expect(adapter.variables.mock.calls).toEqual([[10]])
  })

  it('loads children on demand and keeps them open over steps', async () => {
    await expand('Global')
    await expand('list')
    expect(value('0')).toBe('5')
    await stop()
    expect(value('0')).toBe('5')
    await expand('Global')
    expect(item('list')).toBeUndefined()
    await stop()
    expect(item('list')).toBeUndefined()
  })

  it('opens arguments and locals, if the adapter tells which these are', async () => {
    adapter.scopesByFrame[1] = [
      { name: 'Args', variablesReference: 10, presentationHint: 'arguments' },
      { name: 'Vars', variablesReference: 11, presentationHint: 'locals' },
      { name: 'Registers', variablesReference: 12, presentationHint: 'registers' },
    ]
    await stop()
    expect(['Args', 'Vars', 'Registers'].map(n => item(n).getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false'])
  })

  it('marks changed values, not only by color', async () => {
    adapter.variablesByRef[10] = [
      { name: 'x', value: '3', variablesReference: 0 },
      { name: 'result', value: '16', variablesReference: 0 },
    ]
    const previous = (name: string) => item(name).querySelector('.acedbg-previous')?.textContent
    await stop()
    expect(value('result')).toBe('16')
    expect(previous('result')).toBe('was 9')
    expect(item('result').classList.contains('acedbg-changed')).toBe(true)
    expect(previous('x')).toBeUndefined()
    await controller.selectFrame(2)
    await controller.selectFrame(1)
    await settle()
    expect(previous('result')).toBe('was 9')
    await stop()
    expect(previous('result')).toBeUndefined()
  })

  it('does not compare with the values of an earlier session', async () => {
    adapter.emit({ event: 'terminated' })
    adapter.variablesByRef[10][0].value = '99'
    await controller.start()
    await stop()
    expect(value('x')).toBe('99')
  })

  it('stays usable after a step that the adapter rejects', async () => {
    adapter.stepOut.mockRejectedValueOnce(new Error('outermost frame'))
    await controller.stepOut()
    await expand('Global')
    expect(value('list')).toBe('Array(1)')
  })

  it('switches the frame', async () => {
    frames()[1].click()
    await settle()
    expect(adapter.scopes).toHaveBeenLastCalledWith(2)
    expect(frames()[1].getAttribute('aria-selected')).toBe('true')
    expect(items()[0].querySelector('.acedbg-name')!.textContent).toBe('Global')
  })

  it('names the source of foreign frames', async () => {
    adapter.frames = [{ id: 1, name: 'printf', line: 3, source: 'libc.c' }]
    await stop()
    expect(frames()[0].textContent).toBe('printf (libc.c) 3')
  })

  it('shows an error instead of the children', async () => {
    adapter.variables.mockRejectedValueOnce(new Error('gone'))
    await expand('Global')
    expect(item('Global').textContent).toContain('gone')
  })

  it('is operated with the arrow keys, which do not reach the page', async () => {
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    const focused = () => document.activeElement!.querySelector('.acedbg-name')!.textContent
    item('Local').focus()
    press('ArrowDown')
    expect(focused()).toBe('x')
    press('ArrowUp')
    press('ArrowLeft')
    await settle()
    expect(focused()).toBe('Local')
    expect(item('Local').getAttribute('aria-expanded')).toBe('false')
    press('ArrowRight')
    await settle()
    expect(item('Local').getAttribute('aria-expanded')).toBe('true')
    expect(items().filter(i => i.tabIndex === 0)).toHaveLength(1)

    frames()[0].focus()
    press('ArrowDown')
    press('Enter')
    await settle()
    expect(controller.selectedFrameId).toBe(2)
    expect(outside).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outside)
  })

  it('keeps the last values after the end, but disabled', async () => {
    adapter.emit({ event: 'terminated' })
    expect(tree().getAttribute('aria-disabled')).toBe('true')
    adapter.variables.mockClear()
    await expand('Global')
    expect(adapter.variables).not.toHaveBeenCalled()
    await controller.start()
    await stop()
    expect(tree().hasAttribute('aria-disabled')).toBe(false)
  })

  it('has watches only if the adapter evaluates', () => {
    expect(host.querySelector('form')).toBeNull()
  })

  it('destroy empties the container', () => {
    panel.destroy()
    expect(host.childElementCount).toBe(0)
  })
})

describe('watches', () => {
  const watch = async (expression: string) => {
    const input = host.querySelector('input')!
    input.value = expression
    input.form!.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
  }
  const watched = () => [...host.querySelectorAll('.acedbg-watch')].map(w => w.querySelector('.acedbg-value')!.textContent)

  beforeEach(async () => {
    setup({ supportsEvaluate: true })
    await controller.start()
    await stop()
  })

  it('evaluates at once, on every stop and in every frame', async () => {
    await watch('x + 1')
    expect(adapter.evaluate.mock.calls).toEqual([['x + 1', 1]])
    expect(watched()).toEqual(['4'])
    adapter.evaluate.mockResolvedValue({ result: '5', variablesReference: 0 })
    await stop()
    expect(watched()).toEqual(['5'])
    adapter.evaluate.mockRejectedValue(new Error('no x here'))
    await controller.selectFrame(2)
    await settle()
    expect(watched()).toEqual(['no x here'])
  })

  it('can be removed, empty ones are ignored', async () => {
    await watch('  ')
    expect(watched()).toEqual([])
    await watch('x')
    const remove = host.querySelector<HTMLButtonElement>('.acedbg-watch button')!
    expect(remove.getAttribute('aria-label')).toBe('Remove x')
    remove.click()
    expect(watched()).toEqual([])
  })
})
