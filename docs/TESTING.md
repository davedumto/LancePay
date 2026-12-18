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
