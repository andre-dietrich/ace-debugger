#!/usr/bin/env node
// Makes a debug adapter that talks over stdin/stdout reachable by WebSocket:
//
//   node tools/dap-stdio-bridge.mjs --port 4711 [--verbose] -- gdb -i=dap
//
// Every connection starts a process of its own. The browser gets one JSON
// message per frame. For development only: it listens on localhost, and only
// pages from localhost may connect, since a debugger can run any command.
import { spawn } from 'node:child_process'
import { WebSocketServer } from 'ws'

const args = process.argv.slice(2)
const split = args.indexOf('--')
const options = split < 0 ? args : args.slice(0, split)
const [command, ...commandArgs] = split < 0 ? [] : args.slice(split + 1)
const port = Number(options[options.indexOf('--port') + 1]) || 4711
const log = options.includes('--verbose') ? (...text) => console.error(...text) : () => {}

if (!command) {
  console.error('usage: dap-stdio-bridge.mjs [--port 4711] [--verbose] -- <debug adapter> [arguments]')
  process.exit(2)
}

const isLocal = origin => !origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)

const server = new WebSocketServer({ host: '127.0.0.1', port, verifyClient: ({ origin }) => isLocal(origin) })
server.on('listening', () => console.error(`ws://localhost:${port} -> ${[command, ...commandArgs].join(' ')}`))

server.on('connection', socket => {
  const child = spawn(command, commandArgs, { stdio: ['pipe', 'pipe', 'inherit'] })
  let buffer = Buffer.alloc(0)

  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      const length = Number(/Content-Length: *(\d+)/i.exec(buffer.subarray(0, end).toString())?.[1] ?? 0)
      const stop = end + 4 + length
      if (buffer.length < stop) return
      const json = buffer.subarray(end + 4, stop).toString()
      buffer = buffer.subarray(stop)
      if (!length) continue
      log('<-', json)
      socket.send(json)
    }
  })
  child.stdin.on('error', () => {})
  child.on('error', error => socket.close(1011, error.message))
  child.on('exit', code => socket.close(1000, `debug adapter ended with ${code}`))

  socket.on('message', data => {
    log('->', String(data))
    child.stdin.write(`Content-Length: ${data.length}\r\n\r\n`)
    child.stdin.write(data)
  })
  socket.on('close', () => child.kill())
})
