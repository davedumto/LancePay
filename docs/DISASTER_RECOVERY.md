# Disaster Recovery

Recovery procedures for the failure modes that can lose money or state:
database loss, lost Stellar keys, and missed or replayed webhooks. Pair this
document with [DEVOPS.md](DEVOPS.md) §8 and the per-topic runbooks
([DELEGATED_SIGNER.md](DELEGATED_SIGNER.md) for signer rotation).

## 1. Neon database loss / point-in-time restore

Neon provides continuous WAL archiving with point-in-time recovery. The
achievable history window depends on your Neon plan (Launch ≈ 24h, Scale and
above up to 30 days — check **Console → Project → Settings → History
retention**). The **expected data-loss window is seconds to a few minutes**:
anything committed after the chosen restore timestamp is gone, and anything
that was only in-flight (uncommitted transactions, pending serverless writes)
is lost regardless.

### Restore procedure

1. **Identify the restore point.** In the Neon console open the affected
   branch and pick a timestamp *before* the corruption/loss event. When in
   doubt, restore to just before the first bad write — you can re-apply good
   writes afterwards more easily than you can undo bad ones.
2. **Create a branch at that timestamp** (Console → Branches → New branch →
   "From history" / point-in-time, or `neon branches create --parent <branch>
   --timestamp <RFC3339>`). Never restore in place on the production branch —
   the historical branch is your safety net if the restore point turns out to
   be wrong.
3. **Verify the data.** Point a preview/staging `DATABASE_URL` at the
   historical branch and check row counts, recent `Transaction`,
   `WithdrawalTransaction`, `Invoice`, and `AuditEvent` rows against what you
   expect. Check `prisma migrate status` — the branch carries the schema as of
   the restore point.
4. **Promote.** Either:
   - set the historical branch as the project's default/production branch and
     update `DATABASE_URL`/`DIRECT_URL` in Vercel to its pooled/direct
     endpoints, or
   - use Neon "Restore" to move the production branch itself (this replaces
     the branch head — keep the pre-restore branch around until verified).
5. **Apply pending migrations** (`prisma migrate deploy`) if schema changed
   since the restore point.
6. **Reconcile money state.** PITR restores the DB but *not* the chain.
   Compare restored `Transaction`/`WithdrawalTransaction` rows with Stellar
   Horizon (`txHash`, `stellarTxId`) and replay any webhooks that arrived
   after the restore point (see §3). Off-ramp settlement state lives with the
   provider — pull their transaction list for the gap window.
7. **Monitor.** Watch webhook retry queues and reconciliation jobs for 24–48h.

### If the loss window exceeds retention

If the needed point is older than the history window, PITR cannot help.
Options, in order: Neon snapshots/backups if enabled on your plan; restore
from a logical dump (`pg_dump`) if one exists; otherwise reconstruct state
from provider records (MoonPay/off-ramp transaction lists, Stellar Horizon
history, Privy user list) — escalate to engineering with the gap window.

## 2. Stellar key loss

LancePay holds several distinct Stellar secrets. Treat each differently.

### 2.1 Funding wallet — `STELLAR_FUNDING_WALLET_SECRET`

Hot operational wallet that funds user accounts (trustlines, minimum
balances). Its public key and `lowBalance`/`lowBalanceThresholdXlm` flag are
exposed via the balance endpoints.

- **Secret lost, address still known:** generate a new keypair, fund it, and
  update `STELLAR_FUNDING_WALLET_SECRET` in Vercel + redeploy. Any balance
  left on the old address is **unrecoverable** — cap exposure by keeping only
  operating float in it.
- **Both lost:** same as above; the old address's funds are gone. There is no
  recovery path — this is why the wallet must hold only float.
- After rotation, verify a test funding transaction and confirm the
  low-balance monitor reports the new address.

### 2.2 Delegated withdrawal signer — `WITHDRAWAL_DELEGATE_SECRET_KEY`

Signs delegated debits out of user wallets. Loss or leak → follow
[DELEGATED_SIGNER.md](DELEGATED_SIGNER.md): provision the replacement key on
user accounts first, rotate via the `primary`/`previous` overlap, and record
the rotation through `POST /api/admin/delegated-signer/rotation`. In-flight
`Transaction` rows carry `signingKeyId` so you can tell which key signed what.

### 2.3 Collective (multisig) wallet secrets — `CollectiveWallet.encryptedSecretKey`

Team wallets store the Stellar secret encrypted with `ENCRYPTION_KEY`.

- **`ENCRYPTION_KEY` lost or rotated incorrectly:** every encrypted wallet
  secret becomes undecryptable — affected collective wallets can no longer
  execute proposals. There is no key-escrow; recovery requires the
  `EmergencyRecovery`/`EmergencyRecoveryApproval` flow (or wallet members
  re-provisioning a new collective wallet and re-funding it). Treat
  `ENCRYPTION_KEY` as a crown jewel: it lives only in the secrets manager with
  documented custodians.
- **A single collective wallet secret corrupted/lost but `ENCRYPTION_KEY`
  intact:** members can create a replacement `CollectiveWallet`, re-register
  signers and threshold, and migrate funds — proposals are DB-tracked so no
  on-chain state is stranded.
- **`ENCRYPTION_KEY` rotation:** follow the re-encryption procedure in
  `docs/DEVOPS.md` §4 before removing the old key.

### 2.4 User self-custody wallets

Non-custodial by design — a user's Privy embedded wallet secret is held by
Privy, not by us. If a user loses access, recovery is a Privy account-recovery
flow, not an ops procedure. Document this in support runbooks; we cannot and
should not recover user keys.

## 3. Webhook replay (MoonPay, off-ramp, Privy, outbound deliveries)

### Inbound webhooks missed during an outage

Inbound handlers are idempotent, so replay is safe **if** you replay the
*same* payload:

- **MoonPay** (`app/api/webhooks/moonpay`): dedupes on
  `Transaction.externalId` (unique) — a replayed `transaction.created`/`completed`
  event is skipped once the transaction exists. Amount/currency mismatches are
  flagged for admin review rather than auto-applied.
- **Off-ramp** (`app/api/webhooks/offramp`): looks up `WithdrawalTransaction`
  by `transactionId`/`reference` and refuses to regress terminal statuses
  (`completed`, `failed`, `reversed`), so out-of-order replays cannot corrupt
  state.
- **Privy** (`app/api/webhooks/privy`): signature-verified; replay to
  resynchronize user/KYC state.

Replay procedure:

1. Request the provider resend events for the outage window (MoonPay
   dashboard → webhooks → resend; Yellow Card equivalent; Privy event
   redelivery).
2. If the provider cannot resend, replay the stored/raw payloads through the
   same endpoint with valid signatures — for MoonPay the signature covers the
   body and `MOONPAY_WEBHOOK_TOLERANCE_SECONDS` (default 300s) bounds the
   timestamp window, so **old events may fail signature verification**; in
   that case apply the state change manually via the admin paths and record
   it.
3. Verify: `Transaction.externalId`, `WithdrawalTransaction.status`, and
   invoice `status` reflect the replayed events exactly once.

### Outbound webhook deliveries (`WebhookDelivery`)

Outbound customer webhooks retry automatically:

- `app/api/cron/process-webhook-retries` claims due `WebhookDelivery` rows
  with a conditional update (no double-delivery across overlapping runs) and
  applies exponential backoff via `lib/webhook-delivery`.
- Inspect queues: `GET /api/webhook-deliveries/stats`,
  `GET /api/webhook-deliveries/dead-letter`.
- Replay a single failed delivery:
  `POST /api/webhook-deliveries/[id]/replay` (admin). Only `pending`,
  `failed`, or `dead_lettered` deliveries can be replayed; succeeded ones are
  rejected — replays are therefore safe to repeat.
- If a customer endpoint is down for an extended period, deliveries age into
  dead-letter; fix the endpoint, then replay from the dead-letter list.

## 4. Quarterly disaster-recovery drill checklist

Run this drill every quarter (and after any DR-relevant change). Time each
step; the goal is muscle memory, not perfection.

- [ ] **Neon PITR:** create a historical branch 1 hour in the past in a
      non-production project (or a Neon branch of staging), verify row counts,
      then delete it. Record the actual achievable history window.
- [ ] **Secrets inventory:** confirm every secret in `.env.example` /
      `docs/DEVOPS.md` §2 has a current owner and a tested restore path.
- [ ] **Funding wallet:** verify the low-balance alert fires (lower
      `lowBalanceThresholdXlm` temporarily on staging) and that a rotation
      dry-run is documented.
- [ ] **Delegated signer:** walk the rotation overlap in
      `docs/DELEGATED_SIGNER.md` on staging — set `_PREVIOUS`, confirm both
      key ids appear in `resolveDelegatedSigners`, record a test rotation via
      `POST /api/admin/delegated-signer/rotation`.
- [ ] **Webhook replay:** pick a dead-lettered (or staged) delivery and replay
      it via `POST /api/webhook-deliveries/[id]/replay`; confirm the receiver
      gets exactly one effective delivery.
- [ ] **Idempotency spot-check:** resend a MoonPay test webhook event and an
      off-ramp status callback; confirm duplicates are skipped/ignored.
- [ ] **Encryption key:** verify `ENCRYPTION_KEY` escrow/custodian list is
      current and a decrypt smoke test passes on staging.
- [ ] **Runbook freshness:** review this document and linked runbooks for
      drift against the current routes/env vars; file updates for anything
      stale.
- [ ] **Debrief:** log drill date, participants, timings, and gaps found;
      open issues for gaps.
