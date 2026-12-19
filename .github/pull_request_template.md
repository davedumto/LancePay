## Description

<!-- What does this PR do and why? Link related issues below. -->

## Type of Change

- [ ] New feature
- [ ] Bug fix
- [ ] Documentation update
- [ ] Code refactoring
- [ ] Other (please describe)

## Related Issue

<!-- e.g. Closes #123 — list every issue this PR resolves -->

## How Has This Been Tested?

<!-- Commands run, manual steps, screenshots for UI changes. -->

## Money-Path Review Checklist

<!-- Required when touching withdrawals, payouts, collective wallets,
     webhooks/settlement, fees, or the Prisma schema. Check each item or
     explain why it does not apply. -->

- [ ] **Tests** — new/changed behavior is covered by tests (see `docs/TESTING.md`)
- [ ] **Decimal money handling** — no `parseFloat`/`Number` on money values; `Decimal`/`lib/money.ts` helpers used end-to-end
- [ ] **Idempotency** — retried requests/webhooks cannot double-execute (idempotency keys, unique constraints, or atomic claims)
- [ ] **AuthN/AuthZ** — route verifies the caller and enforces ownership/role before any state change
- [ ] **Audit logging** — money movement and admin actions emit structured logs/audit records
- [ ] **Kill switch / feature flag** — new money paths are guarded by `lib/kill-switch.ts` where appropriate; rollout-gated behavior uses `lib/feature-flags.ts`

## Checklist

- [ ] Code follows the [Code Style Guide](../docs/CODE_STYLE.md)
- [ ] `npm run lint` and `npx tsc --noEmit` pass locally
- [ ] No secrets committed (gitleaks must pass — see `docs/SECRET_SCANNING.md`)
- [ ] Documentation updated if behavior or setup changed
- [ ] CODEOWNERS paths reviewed — money paths, auth, contracts, and `prisma/schema.prisma` require owner sign-off
