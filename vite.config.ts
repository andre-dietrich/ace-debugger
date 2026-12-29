import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'

export default defineConfig({
  plugins: [dts({ include: ['src'], entryRoot: 'src' })],
  build: {
    target: 'es2020',
    sourcemap: true,
    minify: 'esbuild',
    lib: {
      entry: {
        index: 'src/index.ts',
        'adapters/js-interpreter': 'src/adapters/js-interpreter.ts',
        'adapters/dap': 'src/adapters/dap.ts',
      },
      formats: ['es'],
    },
    rollupOptions: { external: ['ace-builds', 'js-interpreter'] },
  },
})
