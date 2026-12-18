# Account anonymization and retention policy

What happens to each model when an account deletion executes. It is implemented by `anonymizeUser` in `lib/account-anonymization.ts` and run by `GET /api/cron/execute-account-deletions` once the grace period has passed and no blockers remain (see [account-deletion-and-saved-filters.md](./account-deletion-and-saved-filters.md)).

> This is an engineering policy. The choice of what must be retained, and for how long, needs sign-off from whoever owns compliance. Nothing here enforces an end date for retained rows.

## Principles

1. **The `User` row is never deleted.** Most relations to it cascade, so deleting it would remove financial records, and the rest would fail on foreign keys. It stays as a tombstone with no personal data.
2. **Financial facts do not change.** Amounts, currencies, rates, dates, statuses, invoice numbers and transaction hashes are kept as they were.
3. **Counterparties keep their records.** An invoice stays readable by the other party through `userId`, `clientId` or their own email. Only the deleted user's side is replaced.
4. **All or nothing.** Everything runs in one transaction with the request's move to `completed`. On failure the request returns to `pending` and the next run retries it.

## Replacement values

| Data | Replaced with |
|---|---|
| Email | `deleted-<userId>@deleted.invalid`. Unique per user and undeliverable |
| Name | `Deleted user` |
| `User.privyId` | `deleted:<userId>`, so the old login cannot reach this row. Signing in again creates a new account |
| `Wallet.address` | `deleted:<userId>` |
| Bank account number | `[redacted]` |
| Virtual account number | `DEL` + 17 hex characters of SHA-256 of the row id (the column is unique and 20 characters long) |
| Request data and identifiers in audit metadata | `[redacted]` |

Placeholders are derived from row ids, never from the personal value. A hash of an email, phone or account number can be reversed by trying candidates.

## Anonymized models

"Client rows" are rows where the user is the billed party: `clientId` is the user, or the client email is theirs in any letter case.

| Model | Rows | Fields changed | Kept |
|---|---|---|---|
| `User` | The user | `email`, `name`, `privyId` replaced. `phone`, `recoveryPhone`, `avatarUrl`, `referralCode`, `timezone`, `twoFactorSecret`, `lastTotpStep` nulled. `backupCodes` emptied. `recoveryPhoneVerified`, `twoFactorEnabled`, `publicVisibility` set to false | `id`, `role`, referral links, settings |
| `Invoice` | Client rows | `clientEmail`, `clientName` | Everything else. Invoices the user issued are unchanged: their client fields belong to the counterparty |
| `Quote`, `Subscription` | Client rows | `clientEmail`, `clientName` | Everything else |
| `Subscription` | Owned | `status` set to `cancelled` | Everything else |
| `InvoiceTemplate` | Other users' templates for this client | `clientEmail`, `clientName` nulled | Everything else |
| `ManualPayment` | On client rows | `notes`, `receiptUrl` nulled | Amount, method, reconciliation |
| `AuditEvent` | By the user, or on their invoices | Personal data in `metadata`; see below | `eventType`, `actorId`, `createdAt` |
| `InvoiceMessage` | Sent by the user | `senderName` | `content` |
| `Dispute` | Opened by the user | `initiatorEmail` | Reason, resolution |
| `DisputeMessage` | Sent by the user | `senderEmail` | `message`, `attachments` |
| `EscrowEvent` | By the user | `actorEmail` | Event, notes |
| `PayoutItem` | Addressed to the user's email | `recipientIdentifier` | Amount, `txHash` |
| `BankAccount` | Owned | `accountNumber`, `accountName` replaced. `nickname` nulled. `isDefault`, `isVerified` set to false | `bankName`, `bankCode`, link to `Transaction` |
| `VirtualAccount` | Owned | `accountNumber`, `accountName` replaced. `providerRef` nulled. `status` set to `closed` | Bank, provider, link to `Transaction` |
| `BankStatementLine` | Owned | `description`, `reference` nulled | Date, amount, match |
| `WithdrawalTransaction` | Owned | `interactiveUrl` nulled | Amount, hashes, status |
| `Wallet` | Owned | `address` | Row, for `LedgerDriftFinding` |
| `Expense` | Owned | `notes`, `receiptUrl` nulled | Amount, category, description |
| `SavingsGoal` | Owned | `title` replaced, `isActive` set to false | Amounts |
| `ImpersonationSession` | Targeting the user | `revokedAt` set if still open | Record of the admin's access |
| `AccountDeletionRequest` | The user's | `reason` nulled | Dates, status |

## Retained unchanged

- **Financial records:** `Transaction`, `JournalEntry`, `InvoiceLineItem`, `InvoiceTaxLine`, `InvoiceAttachment`, `InvoicePublicLink`, `InvoiceFxLock`, `InvoiceCollaborator`, `InvoiceTag`, `Tag`, `CreditNote`, `CreditNoteApplication`, `Refund`, `RefundOverride`, `PaymentPlan`, `PaymentPlanInstallment`, `PaymentAdvance`, `PaymentReminder`, `PayoutBatch`, `ReferralEarning`, `Discount`, `DiscountRedemption`, `TaxRate`, `Product`, `Project`, `TimeEntry`, `ExpenseReimbursementMatch`, `QuoteLineItem`, `UserWithdrawalBalance`, `WithdrawalLedgerAudit`, `LedgerDriftFinding`, `LedgerDriftCorrectionProposal`.
- **Compliance records:** `KycApplication`, `KycDocument`, `SourceOfFundsDeclaration`, `SanctionsScreening`, `SanctionsAppeal`, `StructuringFlag`, `SecurityWatchlistRemovalAudit`. These still identify the person. They are kept because anti-money-laundering rules generally require identity records to outlive the account, so access to them must stay restricted.
- **Shared wallets:** `WalletSigner`, `MultisigProposal`, `ProposalSignature`, `EmergencyRecovery`, `EmergencyRecoveryApproval`, `EmergencyRecoveryRequest`, `EmergencyRecoveryRequestApproval`. Removing a signer could lock the other signers out.
- **Badges:** `UserBadge`, `UserBadgeRevocation`.
- **Administrative history:** `FeatureFlag`, `FeatureFlagChange`, `KillSwitch`, `Incident`.

## Deleted models

- **Credentials and devices:** `ApiKey` (with its `SandboxSession` and `PersistedQuery` rows), `AnchorSession`, `UserSession`, `PushSubscription`, `RecoveryPhoneVerification`, `ClientPortalSession`, `UserWebhook` (with its `WebhookDelivery` rows).
- **Bank and wallet details with no transaction attached:** `PlaidAccount`, `BankFeedSync`, `AutoSwapRule`, `PaymentMethod`, `WhitelistAddress`, `TrustlineBootstrap`.
- **Profile and saved content:** `Contact`, `ClientNote` (by or about the user), `ClientReputation`, `UserTrustScore`, `IncomeVerification`, `TeamMember`, `BrandingSettings`, `LibraryAttachment`, the user's own `InvoiceTemplate` rows, `BulkInvoiceJob`, `SavedFilter`, `Snippet`.
- **Preferences and alerts:** `Notification`, `ReminderSettings`, `DigestEmailSettings`, `LoginNotificationSettings`, `BalanceThresholdAlert`, `AutomationRule`, `Automation`.

## Audit events and signatures

An `AuditEvent` signature covers the invoice id, event type, timestamp and metadata. It does not cover `actorId`, which keeps pointing at the tombstone.

Most events hold no personal data once the `User` row is anonymized. Those rows are not touched and their original signatures still verify.

Some metadata does hold personal data, so it is redacted:

- `ip` and `userAgent`, when the request was the user's own. That means they are the actor, or the event has no actor and the invoice is billed to them, as with payment page visits.
- The user's email, phone numbers and bank account numbers, wherever they appear in a value.
- The user's name, in fields whose key ends in `name`.

Redacting changes the signed content, so the original signature can no longer verify. These rows are **re-signed** with `AUDIT_SECRET` over the redacted metadata, because the alternative is either keeping the personal data or leaving legitimate events looking tampered with. Each one records what happened:

```json
"anonymization": { "at": "<ISO time>", "resigned": true, "previousSignature": "<original HMAC>" }
```

`previousSignature` lets an auditor holding a backup confirm the redacted row descends from the original.

A row is re-signed only if it verified before the change. One that did not (altered, written without a valid signature, or signed with an earlier `AUDIT_SECRET`) is still redacted, but keeps its old signature, is marked `"resigned": false`, and continues to fail verification. The executor logs how many there were as `auditEventsUnverifiable`.

## Known limits

- **Free text** is not searched outside audit metadata. Invoice descriptions, messages, dispute text and encrypted invoice payloads are kept as written.
- **JSON job results** (`PayoutBatch.results`, other users' `BulkInvoiceJob.results`) are not rewritten.
- **Other users' `Contact` rows** for this person are kept: they are that user's address book.
- **Uploaded files** are not removed from blob storage, only their URLs where listed above.
- **External providers** (Privy, Plaid, Circle, the off-ramp) are not called.
- Requests completed before this policy existed are not revisited.
