# Invoice Status Lifecycle

`Invoice.status` (`prisma/schema.prisma`, `model Invoice`) is a free-form
string. The canonical vocabulary and the legal transitions live in
`lib/invoice-status.ts` (`INVOICE_STATUSES`, `INVOICE_STATUS_TRANSITIONS`,
`assertInvoiceTransition`). This document is the human-readable contract;
the test `lib/invoice-status.test.ts` keeps the two in sync.

## States

| Status           | Meaning                                                        |
| ---------------- | -------------------------------------------------------------- |
| `pending`        | Issued, awaiting payment (default)                             |
| `partially_paid` | Some money recorded, balance remains                           |
| `paid`           | Fully settled (`paidAt` set)                                   |
| `overdue`        | **Derived/read status** — see gap note below                   |
| `cancelled`      | Voided by owner or auto-cancelled by cron                      |
| `voided`         | Voided via `POST /api/routes-b/invoices/[id]/void`             |
| `bad_debt`       | Written off via `.../write-off`                                |

Terminal states (`paid`, `cancelled`, `voided`, `bad_debt`) have no outgoing
transitions. Re-writing the same status is always a legal no-op.

## Transition table

| From            | To               | Allowed by (route / job)                                   |
| --------------- | ---------------- | ---------------------------------------------------------- |
| `pending`       | `partially_paid` | `POST /api/routes-b/invoices/[id]/partial-payment`         |
| `pending`       | `paid`           | `POST /api/webhooks/moonpay` (payment confirmed)           |
| `pending`       | `paid`           | `POST /api/routes-b/invoices/[id]/mark-paid` (manual mark) |
| `pending`       | `paid`           | `POST /api/credit-notes/[id]/apply` / `.../applications` (full coverage) |
| `pending`       | `cancelled`      | `DELETE /api/invoices/[id]` (owner cancel)                 |
| `pending`       | `cancelled`      | `GET /api/cron/cancel-overdue-invoices` (90d past due)     |
| `pending`       | `voided`         | `POST /api/routes-b/invoices/[id]/void`                    |
| `pending`       | `bad_debt`       | `POST /api/routes-b/invoices/[id]/write-off`               |
| `overdue`       | `partially_paid` | `.../partial-payment` (when a reader supplies `overdue`)   |
| `overdue`       | `paid`           | same paid writers as `pending`                             |
| `overdue`       | `cancelled`      | same cancel writers as `pending`                           |
| `overdue`       | `voided`         | `.../void`                                                 |
| `overdue`       | `bad_debt`       | `.../write-off`                                            |
| `partially_paid`| `paid`           | `.../partial-payment` (balance reaches zero), `.../mark-paid`, credit-note apply |
| `partially_paid`| `cancelled`      | `DELETE /api/invoices/[id]`                                |
| `partially_paid`| `voided`         | `.../void`                                                 |
| `partially_paid`| `bad_debt`       | `.../write-off`                                            |

## Known gaps

- **`overdue` is never written.** Readers (`lock-fx-rate`, credit-note apply,
  account deletion, sandbox seed) filter on `status: 'overdue'`, but no cron
  or route sets it — overdue invoices remain `pending` until the 90-day
  auto-cancel. The transition map accepts `overdue` as a source so a future
  writer can adopt it without a migration.
- **Case drift (fixed):** `partial-payment` previously wrote `"PAID"` /
  `"PARTIALLY_PAID"` (uppercase), which no lowercase reader matched. Writers
  now go through `assertInvoiceTransition` and store canonical lowercase
  values via `normalizeInvoiceStatus`.
- **Manual payments do not transition invoices.** `POST /api/manual-payments`
  records a `ManualPayment` row; `.../[id]/reconcile` only marks the payment
  `reconciled`. Nothing currently flips the invoice to `paid` on manual
  settlement — flagged as a gap, not enforced here.
- **`account-anonymization`** bulk-cancels all non-`cancelled` invoices during
  account deletion; it bypasses `assertInvoiceTransition` intentionally
  (system actor, GDPR erasure path).
