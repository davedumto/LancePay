# Architecture

LancePay is a Next.js fintech app: Privy-backed auth and embedded wallets,
USDC balances on Stellar, NGN payouts through an off-ramp provider, and
Postgres (Neon) for all application state.

## Major components

- **`app/`** — Next.js App Router. `app/api/` holds the REST surface plus the
  `routes-b`/`routes-d` compatibility namespaces (see `docs/MODULES.md`).
- **`lib/`** — domain logic: `stellar.ts` (chain ops), `auth.ts` (Privy token
  verification), `db.ts`/`db-url.ts` (Neon pooled connections),
  `withdrawal-ledger.ts`/`withdrawal-limits.ts`/`delegated-signer.ts`
  (money path), `idempotency.ts`, `invoice-status.ts`.
- **`prisma/`** — schema and migrations.
- **`contracts/`** — smart contracts (badge/escrow assets).
- **`docs/`** — operational and design documentation.

## Architecture Decision Records

Significant decisions — and the context behind them — are recorded in
[`docs/adr/`](adr/README.md):

- [ADR-0001](adr/0001-privy-auth.md) — Privy for auth and embedded wallets
- [ADR-0002](adr/0002-stellar-usdc-settlement.md) — USDC on Stellar settlement
- [ADR-0003](adr/0003-application-level-multisig.md) — app-level multisig for
  collective wallets
- [ADR-0004](adr/0004-neon-pooled-connections.md) — Neon pooled connections

## Related documents

- [MODULES.md](MODULES.md) — module map and API namespace policy
- [DEVOPS.md](DEVOPS.md) — environments, infra, deployment, DR overview
- [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) — restore and key-loss procedures
- [DELEGATED_SIGNER.md](DELEGATED_SIGNER.md) — withdrawal signer keys, limits,
  rotation
- [MULTISIG_COLLECTIVE_WALLETS.md](MULTISIG_COLLECTIVE_WALLETS.md) — collective
  wallet API and data model
