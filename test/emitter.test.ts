import { describe, it, expect, vi } from 'vitest'
import { Emitter } from '../src/emitter'

describe('Emitter', () => {
  it('calls listeners with the payload until they unsubscribe', () => {
    const e = new Emitter<{ a: number }>()
    const fn = vi.fn()
    const off = e.on('a', fn)
    e.emit('a', 1)
    off()
    e.emit('a', 2)
    expect(fn.mock.calls).toEqual([[1]])
  })

  it('reports a throwing listener and still calls the others', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const e = new Emitter<{ a: number }>()
    const fn = vi.fn()
    e.on('a', () => {
      throw new Error('x')
    })
    e.on('a', fn)
    e.emit('a', 1)
    expect(fn).toHaveBeenCalledWith(1)
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('clear removes every listener', () => {
    const e = new Emitter<{ a: number }>()
    const fn = vi.fn()
    e.on('a', fn)
    e.clear()
    e.emit('a', 1)
    expect(fn).not.toHaveBeenCalled()
  })
})
