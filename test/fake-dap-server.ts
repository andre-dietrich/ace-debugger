import { vi } from 'vitest'
import type { Transport } from '../src/adapters/dap-transport'

type Reply = (body?: object, success?: boolean, message?: string) => void
type Emit = (event: string, body?: object) => void
export type Handlers = Record<string, (args: any, reply: Reply, emit: Emit) => void>

/** Requests without a handler stay unanswered. */
export function createFakeDapServer(handlers: Handlers) {
  const messageListeners = new Set<(message: object) => void>()
  const closeListeners = new Set<(reason?: string) => void>()
  const requests: { command: string; arguments: any }[] = []
  const responses: any[] = []
  const deliver = (message: object) => {
    for (const listener of [...messageListeners]) listener(message)
  }
  const emit: Emit = (event, body) => deliver({ type: 'event', event, body })
  const transport = {
    send(message: any) {
      if (message.type === 'response') return void responses.push(message)
      const { seq, command, arguments: args } = message
      requests.push({ command, arguments: args })
      handlers[command]?.(
        args,
        (body, success = true, error) =>
          deliver({ type: 'response', request_seq: seq, command, success, body, message: error }),
        emit
      )
    },
    onMessage(listener: (message: object) => void) {
      messageListeners.add(listener)
      return () => void messageListeners.delete(listener)
    },
    onClose(listener: (reason?: string) => void) {
      closeListeners.add(listener)
      return () => void closeListeners.delete(listener)
    },
    close: vi.fn(),
  } satisfies Transport
  return {
    transport,
    requests,
    responses,
    emit,
    deliver,
    commands: () => requests.map(r => r.command),
    close(reason?: string) {
      for (const listener of [...closeListeners]) listener(reason)
    },
  }
}

export type FakeDapServer = ReturnType<typeof createFakeDapServer>
