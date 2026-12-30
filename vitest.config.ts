import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // The server stack has its own Node test runner (npm test in server-stack/server).
    exclude: ['**/node_modules/**', '**/dist/**', '**/out/**', 'server-stack/**']
  }
})
