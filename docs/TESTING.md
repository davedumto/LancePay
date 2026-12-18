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
