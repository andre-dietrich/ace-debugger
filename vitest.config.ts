import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node', // DOM tests opt in with `// @vitest-environment jsdom`
    include: ['test/**/*.test.ts'],
    css: true,
  },
})
