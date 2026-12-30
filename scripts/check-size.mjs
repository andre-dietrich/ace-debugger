// The core has to stay small and must not pull in Ace or an adapter
import { readFileSync } from 'node:fs'

const LIMIT = 32000

// the build may split shared code into chunks
const seen = new Map()
function read(file) {
  if (seen.has(file.href)) return
  const code = readFileSync(file, 'utf8')
  seen.set(file.href, code)
  for (const [, path] of code.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) read(new URL(path, file))
}
read(new URL('../dist/index.js', import.meta.url))

const code = [...seen.values()].join('\n')
const size = readFileSync(new URL('../dist/index.iife.js', import.meta.url)).length // minified
console.log(`core: ${size} bytes (limit ${LIMIT})`)

const leaks = ['js-interpreter', 'ace-builds'].filter(name => new RegExp(`(from|import)\\s*["']${name}`).test(code))
if (leaks.length) console.error(`the core imports ${leaks.join(', ')}`)
if (size > LIMIT || leaks.length) process.exit(1)
