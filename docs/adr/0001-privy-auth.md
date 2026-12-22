# ADR 0001: Privy for authentication and embedded wallets

- **Status:** Accepted
- **Date:** 2025-01-15
- **Deciders:** Founding team

## Context

LancePay needs consumer-grade onboarding (social login, no password resets)
and self-custody Stellar wallets for users who should not have to manage seed
phrases. Building auth and key management in-house would mean owning KYC
adjacent identity flows, MFA, session handling, and wallet provisioning —
all security-critical and all slow to build correctly.

## Decision

Use [Privy](https://privy.io) for authentication (Google/social login,
embedded wallets, MFA/2FA flags) and as the source of user identity
(`privyId` on `User`). Routes verify Privy session tokens via
`verifyAuthToken` (`lib/auth.ts`) and resolve users by `privyId`. Privy
embedded wallets are the default self-custody wallet; withdrawals debit them
through the delegated signer (see ADR-0003 / `docs/DELEGATED_SIGNER.md`).

Rejected alternatives: rolling our own auth (too much security surface for a
small team), and fully custodial in-house wallets (conflicts with the
self-custody product positioning and adds key-management liability).

## Consequences

- Onboarding is fast and Privy absorbs identity/MFA complexity.
- We depend on Privy's availability and pricing; `lib/auth.ts` is the single
  verification point so a provider swap is contained.
- Privy webhook events must be signature-verified (`app/api/webhooks/privy`)
  and replay-safe.
- Users on non-embedded (external) wallets rely on the delegated-signer
  model; key rotation and compromise handling are documented in
  `docs/DELEGATED_SIGNER.md`.
