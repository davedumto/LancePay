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

## Test File Layout (colocated convention)

Route handler tests are **colocated** with the code they exercise:

```
app/api/withdrawals/route.ts
app/api/withdrawals/route.test.ts          # primary suite
app/api/withdrawals/get-pagination.test.ts # additional focused suites
app/api/withdrawals/withdrawals.test.ts    # migrated legacy suite
```

Rules:

- Every `app/api/**/route.ts` should have at least one `*.test.ts` file in
  the same directory. Name the primary suite `route.test.ts`; additional
  focused suites use descriptive names (`<topic>.test.ts`).
- Do **not** add new route tests to the flat `tests/` directory. The legacy
  `tests/api.*.test.ts` / `tests/api.routes-*.test.ts` dotted names are being
  migrated; new tests must follow the colocated convention.
- Tests that do not exercise a route handler (lib units, component source
  guards, cross-cutting `*.contract.test.ts` suites) may live in `tests/`,
  `lib/`, or next to the component they cover.
- Dynamic segments are literal directories: `app/api/invoices/[id]/route.ts`.

### Layout checker

`scripts/check-test-layout.mjs` reports routes without a colocated test,
flat `tests/` files that import a route handler, and tests referencing
routes that no longer exist:

```bash
node scripts/check-test-layout.mjs          # human-readable report
node scripts/check-test-layout.mjs --json   # machine-readable report
```

CI runs `node scripts/check-test-layout.mjs --check-new` on every PR, which
fails if the diff adds a flat `tests/` file that imports an `app/api` route
handler — i.e. it enforces the convention for **new** tests while the legacy
flat suites are migrated incrementally (money-moving routes first).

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
## Snapshot tests

`tests/lib.email.test.ts` snapshots the rendered HTML of every template in `lib/email.ts` (one `toMatchSnapshot()` per exported template). Snapshots live in `tests/__snapshots__/lib.email.test.ts.snap`.

To update snapshots intentionally after a deliberate template change:

```bash
npx vitest run tests/lib.email.test.ts -u
```

Review the `.snap` diff before committing — a snapshot change is a rendered-email change and must be approved like any user-facing copy change. Do not update snapshots to silence a failure caused by an unintended regression (for example, missing escaping or a broken link).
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
## Mocking conventions

Unit tests mock at the **module boundary**, never inside the code under test.
`vi.mock()` calls are hoisted above imports, so mock factories cannot close
over test variables — build mocks lazily inside the factory with `await
import(...)`. The shared factories in `tests/helpers/` exist so every test
mocks Prisma, Privy auth and Horizon the same way; prefer them over
hand-rolled `vi.fn()` objects.

### Shared helpers (`tests/helpers/`)

| Helper | Use for |
| ------ | ------- |
| `tests/helpers/prisma.ts` — `prismaMockModule()`, `createPrismaMock()` | `vi.mock('@/lib/db', ...)`. Deep proxy: every `prisma.<model>.<method>` is a stable `vi.fn()`; `prisma.$transaction`, `$queryRaw`, etc. are plain `vi.fn()`s. |
| `tests/helpers/auth.ts` — `authModuleMock()`, `apiRequest()`, `testClaims()`, `adminUser`, `regularUser`, `stubAuthenticatedUser()` | `vi.mock('@/lib/auth', ...)`, building `NextRequest`s, and wiring the standard authenticated-user happy path. |
| `tests/helpers/horizon.ts` — `horizonClientModuleMock()`, `horizonAccountFixture()`, `usdcBalance()`, `xlmBalance()` | `vi.mock('@/lib/horizon-client', ...)` and Horizon `AccountResponse`-shaped fixtures. |

Canonical pattern for a route test:

```ts
vi.mock('@/lib/db', async () => {
  const { prismaMockModule } = await import('@/tests/helpers/prisma')
  return prismaMockModule()
})
vi.mock('@/lib/auth', async () => {
  const { authModuleMock } = await import('@/tests/helpers/auth')
  return authModuleMock()
})
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue(testClaims() as never)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(regularUser as never)
})
```

Reference examples: `app/api/balance-threshold-alerts/route.test.ts` and
`app/api/routes-d/system/log-level/route.test.ts`.

### What to mock

- **Prisma** — always via `prismaMockModule()`; assert calls with
  `expect(prisma.<model>.<method>).toHaveBeenCalledWith(...)`.
- **Privy auth** — `verifyAuthToken` resolves `testClaims()`; `null` for the
  401 path. Never call Privy.
- **Horizon / Stellar network** — `horizonClientModuleMock()`; program
  `loadAccount`/`fetchBaseFee` per test. `@stellar/stellar-sdk` itself
  (`Keypair`, `TransactionBuilder`, memo/asset helpers) is pure and should
  **not** be mocked — use `Keypair.random()` for real keys in fixtures.
- **Outbound providers** (off-ramp, MoonPay, Resend) — mock the `lib/` client
  module (`@/lib/offramp`, etc.), not `fetch`.
- **`lib/logger`** — replace with `{ logger: { info, warn, error: vi.fn() },
  logError: vi.fn() }` when a module under test logs.

### What must never be mocked

- **Money math** — `lib/money.ts`, `lib/fee-rates.ts`, `lib/fees.ts`,
  `lib/pricing.ts`, `lib/invoice-status.ts` transition rules. These are pure;
  test them directly. A mocked money calculation can hide rounding and
  Decimal-vs-float bugs that lose funds.
- **Signature verification** — when testing webhook handlers, feed real
  signed payloads through the actual verifier (or the provider's documented
  test vectors); do not stub `verify*` to always return true.
- **Idempotency/ledger primitives** in integration-tier tests — the Postgres
  suite exists precisely to prove `Transaction.idempotencyKey` uniqueness and
  ledger reservation atomicity; mocking them away defeats the purpose.

### env vars in tests

Use `vi.stubEnv('NAME', 'value')` and `vi.unstubAllEnvs()` in `afterEach`.
Modules that cache env (`lib/server-env.ts`) key their cache on the known
`SERVER_ENV_KEYS`, so stubbing busts the cache automatically.
