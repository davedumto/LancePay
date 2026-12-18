import { defineConfig } from '@playwright/test'
import { E2E_APP_PORT, E2E_BASE_URL, e2eServerEnv } from './e2e/stubs'

// Playwright e2e configuration. `webServer` starts two processes:
//   1. e2e/mock-providers/server.mjs — Horizon + off-ramp stubs (port 3999)
//   2. `npm run dev` — the Next.js app (port 3100) wired to the stubs and the
//      integration database via DATABASE_URL.
//
// Requires DATABASE_URL pointing at the integration database and
// `npx playwright install chromium` (or --with-deps) beforehand.

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts$/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ...(process.env.CI ? ([['github']] as const) : []),
  ],
  use: {
    baseURL: E2E_BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command: 'node e2e/mock-providers/server.mjs',
      url: `http://localhost:3999/__state`,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
    },
    {
      command: `npm run dev -- -p ${E2E_APP_PORT}`,
      url: `${E2E_BASE_URL}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: e2eServerEnv(process.env.DATABASE_URL),
    },
  ],
})
