# Architecture Decision Records

This directory records the significant architectural decisions behind LancePay:
the context that forced them, the decision taken, and its consequences. Read an
ADR before re-debating a settled choice — if conditions have changed, write a
new ADR that supersedes the old one rather than editing history.

## Index

| ADR | Title | Status |
| --- | ----- | ------ |
| [0001](0001-privy-auth.md) | Privy for authentication and embedded wallets | Accepted |
| [0002](0002-stellar-usdc-settlement.md) | USDC on Stellar for settlement | Accepted |
| [0003](0003-application-level-multisig.md) | Application-level multisig for collective wallets | Accepted |
| [0004](0004-neon-pooled-connections.md) | Neon pooled connections for serverless Postgres | Accepted |

## How to add an ADR

1. Copy `TEMPLATE.md` to `NNNN-short-title.md` (next sequential number).
2. Fill in status, context, decision and consequences. Keep it short — an ADR
   records a decision, not a design document.
3. Add a row to the index above.
4. Link the ADR from `docs/ARCHITECTURE.md` or the relevant module doc.
