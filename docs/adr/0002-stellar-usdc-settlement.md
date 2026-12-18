# ADR 0002: USDC on Stellar for settlement

- **Status:** Accepted
- **Date:** 2025-01-15
- **Deciders:** Founding team

## Context

The product pays freelancers and vendors across borders in local currency
(NGN payouts via the off-ramp) while keeping balances in a stablecoin.
Requirements: sub-cent fees, fast finality, path to non-custodial user
wallets, and reasonable integration effort.

## Decision

Settle in **USDC on Stellar**. User balances live in self-custody Stellar
accounts (`lib/stellar.ts`); withdrawals debit USDC on-chain and hand off to
the Yellowcard off-ramp for NGN bank payout. On-chain minting helpers exist
for badges/loyalty assets on the same network.

Rejected alternatives: Ethereum L1/L2 (higher fees, slower finality for
micro-payouts), Solana (viable but smaller fintech tooling ecosystem for our
use case), and fiat-only settlement (no programmability, slower cross-border
movement).

## Consequences

- Transaction fees are negligible and settlement is ~5s — critical for the
  payout UX.
- Horizon is the source of truth for balances; `lib/stellar.ts` centralizes
  server construction (`lib/horizon-client.ts`) and fee estimation.
- USDC issuer trust and Stellar network upgrades are external risks; the
  funding wallet (`STELLAR_FUNDING_WALLET_SECRET`) must be monitored — see
  the runbook/recovery docs.
- Memo and address-validation rules (including muxed accounts) are enforced
  in `lib/stellar.ts`; any new payment path must reuse them.
