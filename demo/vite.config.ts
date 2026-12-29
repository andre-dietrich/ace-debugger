import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const src = fileURLToPath(new URL('../src', import.meta.url))

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  resolve: {
    alias: [
      { find: /^ace-debugger$/, replacement: `${src}/index.ts` },
      { find: /^ace-debugger\/adapters\/(.*)$/, replacement: `${src}/adapters/$1.ts` },
    ],
  },
  build: { outDir: '../dist-demo', emptyOutDir: true },
  server: { port: 4173 },
})
