# Withdrawal State Machine

How a fiat off-ramp withdrawal moves through LancePay's three ledger models.
The allowed states and transitions are defined in code by
[`lib/withdrawal-state-machine.ts`](../lib/withdrawal-state-machine.ts);
`tests/withdrawal-state-machine.test.ts` asserts this document and that
constant stay in sync — update both together.

## Models involved

| Model | Role | Key fields |
| ----- | ---- | ---------- |
| `Transaction` (`type = 'withdrawal'`) | User-facing ledger record created by `POST /api/withdrawals` | `status` (`pending` …), `amount`, `bankAccountId`, `txHash`, `externalId`, `idempotencyKey` |
| `WithdrawalTransaction` | Anchor (SEP-24) lifecycle record tracked by the offramp webhook | `status` (`pending`/`interactive`/`submitted`/`completed`/`failed`/`reversed`/`queued`), `stellarTxId`, `anchorId`, `error` |
| `UserWithdrawalBalance` | Available-USDC ledger reserve, decremented at reservation time | `availableUsdc` |
| `WithdrawalLedgerAudit` | Drift audit rows written when the ledger is reconciled to the on-chain balance | `ledgerAvailable`, `onChainUsdc`, `drift` |

## Happy path

```
POST /api/withdrawals
  │ auth + KYC approved + sanctions clear + 2FA (when enabled)
  │ idempotency-key dedupe (in-memory + Transaction.idempotencyKey unique)
  ▼
reserveWithdrawalInTransaction (prisma.$transaction)
  │ upsert UserWithdrawalBalance, reconcile ledger→chain drift if needed
  │ (audit row + admin email when drift > WITHDRAWAL_LEDGER_DRIFT_ALERT_THRESHOLD)
  │ conditional decrement: availableUsdc >= amount else 'insufficient_funds'
  ▼
Transaction created            status = pending      (reservation record)
debitDelegatedUSDC             USDC user wallet → treasury (real Stellar payment)
initiateOfframp (Yellow Card)  externalId = anchor transaction id
duplicate "pending" Transaction updated with txHash/externalId
WithdrawalTransaction created  status = pending      anchorId = 'yellowcard'
  ▼
Offramp webhook POST /api/webhooks/offramp (HMAC-SHA256 verified)
  │ matches WithdrawalTransaction by stellarTxId or id
  │ ignores updates when current status is terminal
  ▼
WithdrawalTransaction.status = completed | failed | reversed | <provider status>
  │ completed → payout settled (no further side effects today)
  │ failed/reversed → admin alert email via Resend
  ▼
(GAP — see below)
```

## State diagram — `WithdrawalTransaction.status`

```
                 ┌────────────┐
   create ──────►│   pending  │
                 └─────┬──────┘
                       │ anchor requests user interaction
                       ▼
                 ┌─────────────┐
                 │ interactive │
                 └──────┬──────┘
                       │ user completes / anchor submits payout
                       ▼
                 ┌────────────┐
            ┌───►│  submitted │◄─── routes-d approve (pending|queued → submitted)
            │    └─────┬──────┘
            │          │ anchor settlement
            │    ┌─────┴───────────┐
            │    ▼                 ▼
            │ ┌───────────┐   ┌──────────┐
            └─┤ completed │   │  failed  │──► admin alert email
              └───────────┘   └────┬─────┘
                                  │ provider reverses
                                  ▼
                              ┌──────────┐
                              │ reversed │──► admin alert email
                              └──────────┘
   pending/interactive/submitted can also go directly to
   completed | failed | reversed when the anchor reports a
   terminal state without intermediate steps.
```

Terminal states (`completed`, `failed`, `reversed`) have **no outgoing
transitions** — the webhook logs and ignores any further update for them.

## `Transaction.status` (withdrawal ledger record)

| Status | Meaning |
| ------ | ------- |
| `pending` | Reservation + Stellar debit + offramp initiation succeeded; awaiting anchor outcome |
| `completed` | Reserved for a future settlement write-back — **not currently written** |
| `failed` | Reserved — **not currently written** |

## Failure transitions and side effects

| Trigger | `WithdrawalTransaction` | `UserWithdrawalBalance` | `Transaction` | Side effects |
| ------- | ---------------------- | ----------------------- | ------------- | ------------ |
| Insufficient ledger/on-chain balance at reservation | — (not created) | unchanged (`insufficient_funds`) | — | 400 response |
| Ledger > chain drift detected | — | reconciled down to chain balance | — | `WithdrawalLedgerAudit` row; admin email when drift > threshold (default 100 USDC) |
| Stellar debit fails (`insufficient_funds`) | — | **already decremented — see gap** | `pending` row exists | 400/502 response |
| Offramp initiation throws | — | **already decremented — see gap** | `pending` row exists | 500 response, error logged |
| Webhook `completed` | → `completed` | unchanged | unchanged (**gap**) | — |
| Webhook `failed` / `reversed` | → `failed`/`reversed`, `error` = reason | unchanged (**gap: no refund**) | unchanged (**gap**) | admin alert email (Resend) |
| Webhook duplicate/late update on terminal status | ignored (`received: true, ignored: true`) | — | — | warn log |
| Unknown `transactionId`/`reference` | — | — | — | 200 ACK, warn log (never leak record existence) |
| Bad/missing signature, bad JSON, missing params | — | — | — | 401/400; processing errors → 500 |

## Known gaps

1. **Missing refund path (marked gap).** When the offramp reports
   `failed`/`reversed`, the webhook sends an admin email but does **not**:
   - credit `UserWithdrawalBalance.availableUsdc` back, or
   - mark the `Transaction` row `failed`, or
   - claw back the USDC already sent to the treasury wallet.
   Recovery is manual via the admin dashboard. This is the largest
   correctness gap in the flow.
2. **`Transaction.status` never advances.** Withdrawal `Transaction` rows
   stay `pending` forever; only `WithdrawalTransaction` tracks the anchor
   outcome.
3. **Webhook accepts arbitrary provider statuses.** Any non-terminal
   `payloadStatus` is written verbatim (e.g. `processing`), so statuses
   outside `WITHDRAWAL_TRANSITIONS` can appear. `canTransitionWithdrawal()`
   exists to enforce the documented machine but is not yet wired into the
   webhook.
4. **In-memory idempotency cache** is per-instance; the durable guard is
   the `Transaction.idempotencyKey` unique column.
