import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ContentLengthParser, frameContentLength, webSocketTransport } from '../src/adapters/dap-transport'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('Content-Length framing', () => {
  let messages: object[]
  let parser: ContentLengthParser
  beforeEach(() => {
    messages = []
    parser = new ContentLengthParser(m => messages.push(m))
  })

  it('counts bytes, not characters', () => {
    expect(frameContentLength({ a: 'ä' })).toBe('Content-Length: 10\r\n\r\n{"a":"ä"}')
  })

  it('finds messages wherever the chunks are cut', () => {
    const all = bytes(frameContentLength({ a: 'ä€' }) + frameContentLength({ b: 2 }))
    for (let cut = 0; cut <= all.length; cut++) {
      messages.length = 0
      parser.push(all.slice(0, cut))
      parser.push(all.slice(cut))
      expect(messages).toEqual([{ a: 'ä€' }, { b: 2 }])
    }
  })

  it('takes strings, other headers and skips noise before the header', () => {
    parser.push('warning: x\nContent-Type: json\r\nContent-Length: 7\r\n\r\n{"a":1}')
    expect(messages).toEqual([{ a: 1 }])
  })

  it('goes on after a broken message', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    parser.push('Content-Length: 3\r\n\r\n{x}' + frameContentLength({ a: 1 }))
    expect(messages).toEqual([{ a: 1 }])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('webSocketTransport', () => {
  class FakeSocket extends EventTarget {
    static last: FakeSocket
    sent: string[] = []
    readyState = 0
    close = vi.fn()
    constructor(public url: string) {
      super()
      FakeSocket.last = this
    }
    send(data: string) {
      this.sent.push(data)
    }
    open() {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    }
    receive(data: unknown) {
      this.dispatchEvent(Object.assign(new Event('message'), { data }))
    }
  }
  const connect = (framing?: 'json' | 'content-length') =>
    webSocketTransport('ws://x', { framing, WebSocket: FakeSocket as any })

  it('keeps messages until the connection is open', () => {
    const transport = connect()
    transport.send({ a: 1 })
    expect(FakeSocket.last.sent).toEqual([])
    FakeSocket.last.open()
    transport.send({ a: 2 })
    expect(FakeSocket.last.sent).toEqual(['{"a":1}', '{"a":2}'])
  })

  it.each([
    ['json', '{"a":1}'],
    ['content-length', bytes(frameContentLength({ a: 1 })).buffer],
  ] as const)('receives %s until unsubscribed', (framing, data) => {
    const transport = connect(framing)
    const listener = vi.fn()
    const off = transport.onMessage(listener)
    FakeSocket.last.receive(data)
    off()
    FakeSocket.last.receive(data)
    expect(listener.mock.calls).toEqual([[{ a: 1 }]])
  })

  it('sends framed messages', () => {
    const transport = connect('content-length')
    FakeSocket.last.open()
    transport.send({ a: 1 })
    expect(FakeSocket.last.sent).toEqual(['Content-Length: 7\r\n\r\n{"a":1}'])
  })

  it('reports and requests the end', () => {
    const transport = connect()
    const closed = vi.fn()
    transport.onClose!(closed)
    FakeSocket.last.dispatchEvent(Object.assign(new Event('close'), { reason: 'gone' }))
    expect(closed).toHaveBeenCalledWith('gone')
    transport.close()
    expect(FakeSocket.last.close).toHaveBeenCalled()
  })
})
