import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js'],
    coverage: {
      include: ['src/**/*.js'],
      reporter: ['text'],
      thresholds: {
        autoUpdate: (/** @type {number} */ value) => Math.floor(value),
        lines: 88,
        branches: 88,
        functions: 91,
        statements: 89,
      },
    },
  },
})
