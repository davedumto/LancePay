# LancePay Architecture

High-level map of the codebase. Module-level implementation guides live in
[`docs/modules/`](modules/README.md); operational concerns in
[`docs/DEVOPS.md`](DEVOPS.md).

## Layout

- `app/` — Next.js App Router. `app/api/**` route handlers grouped by surface:
  - `app/api/*` — core product API (invoices, withdrawals, transactions, pay)
  - `app/api/routes-b/**`, `app/api/routes-d/**` — extended/admin API surfaces
  - `app/api/webhooks/**`, `app/api/cron/**` — inbound provider callbacks and scheduled jobs
- `lib/` — shared server code: `db.ts` (Prisma), `auth.ts`, `stellar.ts`,
  domain helpers (`withdrawal-ledger.ts`, `withdrawal-state-machine.ts`, …)
- `components/` — React UI; `app/pay/[invoiceId]` is the public payment page
- `contracts/` — Soroban (Rust) smart contracts, e.g. `crates/milestone-escrow`
  (upgrade & admin strategy in
  [`docs/MILESTONE_ESCROW_UPGRADE_STRATEGY.md`](MILESTONE_ESCROW_UPGRADE_STRATEGY.md))
- `prisma/schema.prisma` — database schema
- `docs/` — this documentation set

## Cross-cutting flows

- **Withdrawal lifecycle** — see
  [`docs/WITHDRAWAL_STATE_MACHINE.md`](WITHDRAWAL_STATE_MACHINE.md) for the
  `Transaction` / `WithdrawalTransaction` / `UserWithdrawalBalance` state
  machine driven by `POST /api/withdrawals` and the offramp webhook.
- **Fees** — provider vs platform fee constants and the P&L relationship are
  documented in [`docs/FEE_QUOTE_API.md`](FEE_QUOTE_API.md) and
  [`docs/FINANCE_PL_API.md`](FINANCE_PL_API.md).
- **Webhooks** — inbound provider integrations are catalogued in
  [`docs/WEBHOOKS_INBOUND.md`](WEBHOOKS_INBOUND.md).
- **Milestone escrow upgrades & admin control** — see
  [`docs/MILESTONE_ESCROW_UPGRADE_STRATEGY.md`](MILESTONE_ESCROW_UPGRADE_STRATEGY.md)
  for `MilestoneEscrow` immutability, governance boundaries, emergency pause
  posture, and deploy-new-and-drain migration steps.
