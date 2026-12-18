# ADR 0003: Application-level multisig for collective wallets

- **Status:** Accepted
- **Date:** 2025-02-01
- **Deciders:** Founding team

## Context

Agencies and partnerships need a shared wallet co-managed by several people
(an M-of-N approval policy). Stellar supports native multisig via signer
weights and thresholds, but native thresholds apply to the *account*, not to
individual operations with per-transaction context (destination, amount,
expiry, proposer identity). We also want an approval audit trail in the
product, not just on-chain.

## Decision

Implement **application-level multisig**: proposals, signatures and thresholds
are tracked in Postgres (`collective_wallets`, `wallet_signers`,
`multisig_proposals`, `proposal_signatures`) and a Stellar transaction is only
broadcast once approvals meet the wallet threshold. Execution is protected by
an atomic DB lock to prevent double-sends under concurrent approvals. The
collective wallet's secret key is stored encrypted (`ENCRYPTION_KEY`) and
never returned by the API. Full API surface: `docs/MULTISIG_COLLECTIVE_WALLETS.md`.

Rejected alternatives: native Stellar account multisig (coarse-grained —
cannot express per-operation approval context or expiry), and a pure
smart-contract/custodial approach (no Soroban contracts in scope, and would
move funds off the self-custody model).

## Consequences

- Rich approval UX: per-proposal context, expiry (48h), signer weights,
  revocation, and a complete DB audit trail.
- Correctness burden is ours: the atomic lock, threshold math and
  double-submit protection must be right — see the state machine docs and
  tests around `lib/` multisig helpers.
- The encrypted wallet secret is a high-value target; key loss or
  `ENCRYPTION_KEY` rotation is covered in `docs/DISASTER_RECOVERY.md`.
- If we later need trustless guarantees (e.g. unilaterally-custodial risk),
  native Stellar multisig remains an option — this ADR would be superseded.
