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

## Fault injection (`tests/helpers/fault-injection.ts`)

Provider-boundary tests use the shared fault harness instead of mocking
only happy paths. Two helpers are provided:

- `createFaultyFetch({ mode })` — a `fetch` replacement covering
  `timeout`, `connection-reset`, `http-error` (default 504),
  `truncated-json`, `partial-fields` and `lost-response`. Install with
  `vi.stubGlobal('fetch', faulty.fetch)`; every call is recorded in
  `faulty.calls` so tests can assert whether the provider actually received
  the request. `lost-response` is the dangerous case: the provider
  processed the payout but the client saw a network failure.
- `createFaultyHorizonRead(read, plan)` — wraps an async Horizon-style read
  (e.g. `server.loadAccount`) with axios-shaped errors
  (`error.response.status`, `error.code`) that `withHorizonReadRetry`
  classifies. Supports a `sequence` of faults for retry tests.

Reference tests: `tests/withdrawals-fault-injection.test.ts` (off-ramp
faults against the real `lib/offramp` code, asserting Transaction and
ledger state for each mode) and `tests/lib.horizon-faults.test.ts`
(Horizon retry behaviour).

## Property-based tests

`tests/lib.money-properties.test.ts` uses fast-check (fixed seed `0x5eed`,
~200 runs per property) to cover `lib/money.ts`, `lib/proration.ts`,
`lib/tax-rates.ts` and `lib/fx-rates.ts`: rounding bounds, proration
reconciliation and direction, tax-rate compounding/monotonicity/cycles, and
FX conversion round-trips. Keep `numRuns` bounded so the suite stays in the
low seconds.

## Load tests

k6 scripts for `/api/pay` and `/api/withdrawals` live in `scripts/load/`;
see `docs/LOAD_TESTING.md` for how to run them against a preview
environment and how to tune rate limits from the results.
