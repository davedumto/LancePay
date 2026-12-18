# Testing Guide

LancePay uses Vitest with separate environments so server/API tests stay fast in `node` while React hooks and components can be rendered in `jsdom`, plus a Postgres-backed integration test tier for money-moving paths.

## Unit & Component Test Environments (`vitest.config.ts`)

`npm test` runs two Vitest projects defined in `vitest.config.ts`:

| Project | Environment | Included files                                                                                                     | Setup                                                     |
| ------- | ----------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `node`  | `node`      | `tests/**/*.test.ts` (excluding `tests/integration/**`), `app/**/*.test.ts`, `lib/**/*.test.ts`                    | None                                                      |
| `jsdom` | `jsdom`     | `tests/**/*.test.tsx`, `app/**/*.test.tsx`, `components/**/*.test.tsx`, `hooks/**/*.test.tsx`, `lib/**/*.test.tsx` | `tests/setup.dom.ts` (`@testing-library/jest-dom/vitest`) |

### Running unit & component tests

```bash
# Run both node and jsdom projects
npm test

# Run only server/node tests
npx vitest run --project node

# Run only DOM hook/component tests
npx vitest run --project jsdom
```

## Postgres Integration Tests (`vitest.integration.config.ts`)

Tests under `tests/integration/**/*.test.ts` exercise real Prisma queries, unique constraints, and transactions (such as withdrawal ledger reservation, `idempotencyKey` enforcement, and MoonPay conditional invoice settlement) against a real PostgreSQL instance.

### Running locally with Docker

```bash
# 1. Start a disposable Postgres container
docker run --rm -d \
  --name lancepay-pg-test \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=lancepay_test \
  -p 5432:5432 \
  postgres:16

# 2. Apply Prisma migrations and run the integration suite
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/lancepay_test"
npx prisma migrate deploy
npm run test:integration

# 3. Stop the container when done
docker stop lancepay-pg-test
```

When `DATABASE_URL` is not set, `tests/integration/withdrawals-and-moonpay.test.ts` skips its database cases so unit runs do not fail without Postgres.

## End-to-End Tests (Playwright)

`e2e/` contains Playwright specs that drive the real Next.js app against the
integration database with stubbed external providers.

### Architecture

- `playwright.config.ts` starts two `webServer` processes:
  - `e2e/mock-providers/server.mjs` — stubs Stellar Horizon (`/horizon/*`:
    accounts, fee_stats, transaction submission) and the off-ramp provider
    (`/offramp/*`: withdrawal create + status). State is inspectable at
    `GET /__state`.
  - `npm run dev -p 3100` — the app wired to the stubs via env vars
    (`NEXT_PUBLIC_STELLAR_HORIZON_URL`, `OFFRAMP_API_URL`, …) generated in
    `e2e/stubs.ts`.
- **Test auth**: `E2E_TEST_MODE=1` enables `lib/e2e-auth.ts`, which accepts
  bearer tokens of the form `e2e-test-<privyId>` as verified claims. It is
  inert unless the env var is set **and** `NODE_ENV !== 'production'`.
- `e2e/fixtures.ts` seeds users (user + wallet + approved KYC + cleared
  sanctions + optional bank account) directly through Prisma.

### Running locally

```bash
# 1. Integration database (see Postgres Integration Tests above)
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/lancepay_test"
npx prisma migrate deploy

# 2. Browsers (once)
npx playwright install --with-deps chromium

# 3. Suite
npm run test:e2e
```

Reports land in `playwright-report/` and `test-results/` (traces are captured
on first retry; screenshots on failure).

### Covered flows

`e2e/main-flow.spec.ts` scripts create invoice → public pay page → signed
MoonPay webhook (`transaction_completed`) → invoice `paid` → withdrawal →
mock Horizon debit + mock off-ramp payout, asserting provider state via
`/__state`.

### CI

`.github/workflows/e2e.yml` runs the suite on pull requests that touch
`app/`, `lib/`, `e2e/`, `prisma/`, `playwright.config.ts` or dependency
files, using a Postgres service container and `prisma migrate deploy`.
Artifacts (report + traces) upload on failure.

### Adding flows

- Seed data with `seedUser()` / `cleanupUser()` from `e2e/fixtures.ts`.
- Authenticate API calls with `Authorization: Bearer ${user.token}`.
- Sign MoonPay webhooks with `MOONPAY_WEBHOOK_KEY` (`t=<ts>,s=<hmac>` over
  `<ts>.<body>`) — see `moonPaySignature()` in the spec.
- Extend `e2e/mock-providers/server.mjs` for new provider endpoints; keep
  stubs side-effect-free and record state under `/__state`.
