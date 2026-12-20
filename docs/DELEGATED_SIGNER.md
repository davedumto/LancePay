# Delegated Withdrawal Signer

How the platform signs delegated USDC debits out of user self-custody Stellar
wallets, how the signing keys are identified, and how to rotate them safely.

## Background

LancePay never holds user secret keys. During wallet provisioning the platform's
delegated signer is registered as an **additional signer** on each user account
with enough weight to authorize payments. `debitDelegatedUSDC`
(`lib/stellar.ts`) builds a payment whose source account is the user's wallet
and signs it with the delegate key; Horizon enforces the real on-chain balance
at submission, which is what makes the debit atomic with the balance check.

Because one env var (`WITHDRAWAL_DELEGATE_SECRET_KEY`) used to sign *every*
debit, a leak of that key would allow arbitrary debits across all users, and
rotation required a flag day. This document describes the key-id and rotation
overlap that replaced that model.

## Key ids

`lib/delegated-signer.ts` resolves the configured signers:

| keyId      | Env var                                   | Role                                   |
| ---------- | ----------------------------------------- | -------------------------------------- |
| `primary`  | `WITHDRAWAL_DELEGATE_SECRET_KEY`          | Signs all new delegated debits         |
| `previous` | `WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS` | Rotation overlap — kept valid on-chain |

- `resolveDelegatedSigners()` returns every configured signer, primary first.
  Invalid secrets are skipped with a warning rather than crashing the route.
- `getActiveDelegatedSigner()` returns the primary, falling back to `previous`
  when only the overlap key is set.
- The `keyId` of the signer that produced each debit is recorded on the
  `Transaction.signingKeyId` column and emitted in the structured audit log
  (`delegated_usdc.debit_signed`).

## Pre-signing limits

Before any Stellar transaction is built, the withdrawals route enforces caps
from `lib/withdrawal-limits.ts`:

| Env var                              | Default | Meaning                                  |
| ------------------------------------ | ------- | ---------------------------------------- |
| `WITHDRAWAL_MAX_PER_TRANSACTION_USDC`| 10,000  | Max USDC per single withdrawal           |
| `WITHDRAWAL_MAX_PER_DAY_USDC`        | 50,000  | Max cumulative USDC per user per UTC day |

Violations return `422` with `code: "WITHDRAWAL_LIMIT_EXCEEDED"`, a `limit`
field (`per_transaction` or `per_day`) and the configured `limitValue`. The
daily total sums `Transaction` rows of `type: "withdrawal"` in counted
statuses (`pending`, `processing`, `submitted`, `completed`) created since
UTC midnight. Tune the env vars to your risk appetite; the defaults are
deliberately conservative.

## Rotation procedure

Rotation is a two-phase overlap so no user account is ever left without a
valid delegate signer.

### Phase 1 — provision the new key (no downtime)

1. Generate the new Stellar keypair offline. Store the secret in your secrets
   manager — it will become `WITHDRAWAL_DELEGATE_SECRET_KEY`.
2. Set `WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS` to the **current** primary
   secret, and `WITHDRAWAL_DELEGATE_SECRET_KEY` to the **new** secret. Deploy.
   - `resolveDelegatedSigners()` now returns both; new debits are signed by
     `primary` (the new key) and tagged `signingKeyId: "primary"`.
   - `GET /api/admin/delegated-signer/rotation`-style inspection is available
     via `resolveDelegatedSigners()`; both public keys are the set that must
     remain authorized on user accounts during the overlap.
3. Re-sign / update every user account so **both** delegate public keys are
   registered as signers with sufficient weight. Accounts that only trust the
   old key keep working because `previous` is still a configured signer; new
   debits signed by `primary` require the new key to already be authorized —
   so complete step 3 for an account *before* it submits a new withdrawal, or
   batch-update signer sets ahead of the env swap instead (see note below).

   > Safer ordering: provision the new delegate pubkey on all user accounts
   > **first** (while the old env is still primary), then swap the env vars.
   > During the gap, debits are signed by the old key, which every account
   > already trusts; after the swap, new debits are signed by the new key,
   > which every account now also trusts.

### Phase 2 — retire the old key

1. Confirm all user accounts authorize the new delegate pubkey
   (`getDelegatedSignerPublicKeys()` lists the active set).
2. Remove `WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS` from the environment and
   redeploy. `primary` is now the only signer.
3. Record the rotation for audit (see below) and verify:
   - `Transaction.signingKeyId` shows `primary` on new withdrawals.
   - `delegated_usdc.debit_signed` log events carry the expected `keyId`.

### Audit entry on each rotation

Every rotation must be recorded via:

```
POST /api/admin/delegated-signer/rotation
{ "keyId": "primary", "note": "Q1 2026 rotation — old key retired" }
```

(admin auth required). The endpoint validates that the named `keyId` is
actually configured, appends a durable entry — timestamp, actor, key id,
public key, and the full active signer set — to the shared `SystemConfig`
audit store (`audit.delegatedSignerRotations`, capped at the last 100 events),
and emits a structured `logger.info` audit line. `recordDelegatedSignerRotation`
in `lib/delegated-signer.ts` is the underlying implementation.

## Compromise procedure

If a delegate secret leaks:

1. Immediately set `WITHDRAWAL_MAX_PER_TRANSACTION_USDC` and
   `WITHDRAWAL_MAX_PER_DAY_USDC` low (or disable withdrawals via the admin
   kill-switch if one covers this path).
2. Generate a new keypair and follow Phase 1 above — the leaked key moves to
   `WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS` only if it must remain valid for
   in-flight transactions; otherwise remove it entirely once pending debits
   settle.
3. Review `delegated_usdc.debit_signed` log events and `Transaction` rows with
   the leaked `signingKeyId`/`publicKey` for unauthorized debits.
4. Record the emergency rotation via the audit endpoint with a `note`
   describing the incident.
