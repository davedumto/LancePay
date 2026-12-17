import path from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'app/**/__tests__/**/*.test.ts', 'app/**/tests/**/*.test.ts', 'app/**/*.test.ts', 'lib/**/*.test.ts'],
    globals: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: './coverage',
      include: [
        'lib/**/*.ts',
        'app/api/withdrawals/**/*.ts',
        'app/api/webhooks/**/*.ts',
        'app/api/invoices/**/*.ts',
      ],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/__tests__/**'],
      thresholds: {
        lines: 4,
        statements: 4,
        functions: 3,
        branches: 4,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
})
