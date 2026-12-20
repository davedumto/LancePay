import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    // e2e/*.spec.ts files are Playwright tests, not Vitest.
    exclude: ['**/node_modules/**', '**/e2e/**'],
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
      "@": path.resolve(__dirname, "."),
    },
  },
});
