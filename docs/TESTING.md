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

## Snapshot tests

`tests/lib.email.test.ts` snapshots the rendered HTML of every template in `lib/email.ts` (one `toMatchSnapshot()` per exported template). Snapshots live in `tests/__snapshots__/lib.email.test.ts.snap`.

To update snapshots intentionally after a deliberate template change:

```bash
npx vitest run tests/lib.email.test.ts -u
```

Review the `.snap` diff before committing — a snapshot change is a rendered-email change and must be approved like any user-facing copy change. Do not update snapshots to silence a failure caused by an unintended regression (for example, missing escaping or a broken link).
