/** Carries single DAP messages, the framing is a matter of the transport. */
export interface Transport {
  send(message: object): void
  onMessage(listener: (message: object) => void): () => void
  onClose?(listener: (reason?: string) => void): () => void
  close(): void
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function frameContentLength(message: object): string {
  const json = JSON.stringify(message)
  return `Content-Length: ${encoder.encode(json).length}\r\n\r\n${json}`
}

/** Reads a stream of framed messages, like the stdout of a debug adapter. */
export class ContentLengthParser {
  private buffer = new Uint8Array()

  constructor(private onMessage: (message: object) => void) {}

  push(chunk: string | Uint8Array): void {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk
    const buffer = new Uint8Array(this.buffer.length + bytes.length)
    buffer.set(this.buffer)
    buffer.set(bytes, this.buffer.length)
    this.buffer = buffer

    for (;;) {
      const end = this.headerEnd()
      if (end < 0) return
      const length = /Content-Length: *(\d+)/i.exec(decoder.decode(this.buffer.subarray(0, end)))
      const stop = end + (length ? +length[1] : 0)
      if (this.buffer.length < stop) return
      const json = decoder.decode(this.buffer.subarray(end, stop))
      this.buffer = this.buffer.slice(stop)
      if (length) this.parse(json)
    }
  }

  private parse(json: string): void {
    let message
    try {
      message = JSON.parse(json)
    } catch (error) {
      return console.warn('ace-debugger: unreadable DAP message', json, error)
    }
    this.onMessage(message)
  }

  /** Index after the empty line, or -1. */
  private headerEnd(): number {
    const b = this.buffer
    for (let i = 3; i < b.length; i++)
      if (b[i] === 10 && b[i - 1] === 13 && b[i - 2] === 10 && b[i - 3] === 13) return i + 1
    return -1
  }
}

export type WebSocketTransportOptions = {
  /** `json`: one message per frame (default), `content-length`: the raw stream of a debug adapter */
  framing?: 'json' | 'content-length'
  protocols?: string | string[]
  /** another implementation, for Node.js or tests */
  WebSocket?: typeof WebSocket
}

export function webSocketTransport(url: string, options: WebSocketTransportOptions = {}): Transport {
  const { framing = 'json', protocols, WebSocket: Socket = globalThis.WebSocket } = options
  const socket = new Socket(url, protocols)
  socket.binaryType = 'arraybuffer'
  const messageListeners = new Set<(message: object) => void>()
  const closeListeners = new Set<(reason?: string) => void>()
  let waiting: string[] | null = []

  const receive = (message: object) => {
    for (const listener of [...messageListeners]) listener(message)
  }
  const parser = new ContentLengthParser(receive)

  socket.addEventListener('open', () => {
    for (const data of waiting ?? []) socket.send(data)
    waiting = null
  })
  socket.addEventListener('message', ({ data }) => {
    const chunk = typeof data === 'string' ? data : new Uint8Array(data)
    if (framing === 'content-length') parser.push(chunk)
    else receive(JSON.parse(typeof chunk === 'string' ? chunk : decoder.decode(chunk)))
  })
  socket.addEventListener('close', ({ reason }) => {
    for (const listener of [...closeListeners]) listener(reason)
  })

  return {
    send(message) {
      const data = framing === 'json' ? JSON.stringify(message) : frameContentLength(message)
      if (waiting) waiting.push(data)
      else socket.send(data)
    },
    onMessage(listener) {
      messageListeners.add(listener)
      return () => void messageListeners.delete(listener)
    },
    onClose(listener) {
      closeListeners.add(listener)
      return () => void closeListeners.delete(listener)
    },
    close: () => socket.close(),
  }
}
