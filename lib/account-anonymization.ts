import { createHash } from 'crypto'
import type { Prisma } from '@prisma/client'
import { generateSignature, verifySignature } from '@/lib/audit'

// Executes the retention policy in docs/account-anonymization-policy.md for one
// user. Rows needed for financial records and the audit trail are kept, with
// the user's personal data replaced; purely personal rows are deleted. The User
// row itself stays as a tombstone so every foreign key keeps resolving.
//
// Keep this file and the policy document in step: each model listed there must
// be handled here the way the document says.

export const DELETED_USER_NAME = 'Deleted user'
export const REDACTED = '[redacted]'
/** Wallet.address of an anonymized user; not a Stellar address. */
export const DELETED_WALLET_PREFIX = 'deleted:'

/** Anonymizing a large account can outlast Prisma's 5s interactive default. */
export const ANONYMIZE_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 120_000 }

const AUDIT_BATCH_SIZE = 500
// Request data about the person behind an event, not about the invoice.
const REQUEST_METADATA_KEYS = new Set(['ip', 'userAgent'])

export interface AnonymizationSummary {
  auditEventsRedacted: number
  /** Redacted rows whose signature was already invalid; they are not re-signed. */
  auditEventsUnverifiable: number
}

/** Unique per user, derived from the row id only, and never deliverable (RFC 2606). */
export function deletedUserEmail(userId: string): string {
  return `deleted-${userId}@deleted.invalid`
}

/** Placeholder for the unique VirtualAccount.accountNumber, a VarChar(20). */
function deletedAccountNumber(virtualAccountId: string): string {
  return `DEL${createHash('sha256').update(virtualAccountId).digest('hex').slice(0, 17)}`
}

interface PersonalIdentifiers {
  email: string
  emailAlias: string
  names: string[]
  /** Phone and bank account numbers. */
  numbers: string[]
}

type Replacement = [pattern: RegExp, replacement: string]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildReplacements({ email, emailAlias, numbers }: PersonalIdentifiers): Replacement[] {
  // The boundaries stop "ann@x.com" from matching inside "joann@x.com".
  const emailPattern = new RegExp(`(?<![\\w.+-])${escapeRegExp(email)}(?![\\w-]|\\.\\w)`, 'gi')
  return [
    [emailPattern, emailAlias],
    ...numbers.map((number): Replacement => [
      new RegExp(`(?<!\\w)${escapeRegExp(number)}(?!\\w)`, 'g'),
      REDACTED,
    ]),
  ]
}

function redactValue(
  value: unknown,
  key: string | null,
  identifiers: PersonalIdentifiers,
  replacements: Replacement[],
  redactRequestData: boolean,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, key, identifiers, replacements, redactRequestData))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, child]) => [
        childKey,
        redactValue(child, childKey, identifiers, replacements, redactRequestData),
      ]),
    )
  }
  if (typeof value !== 'string') return value
  if (redactRequestData && key && REQUEST_METADATA_KEYS.has(key)) return REDACTED
  // Names are only replaced in name fields: inside free text a short name could
  // match an unrelated word.
  if (key && /name$/i.test(key) && identifiers.names.includes(value.trim())) return DELETED_USER_NAME
  return replacements.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value)
}

/**
 * Redacts the user's personal data from AuditEvent metadata.
 *
 * The signature covers the metadata, so a redacted row is re-signed over its
 * new content, and the signature it replaces is kept in
 * `metadata.anonymization`. Only a row that verified beforehand is re-signed:
 * signing a row that did not would turn a tampered event into a valid one.
 * Rows without personal data are left exactly as they were.
 */
async function anonymizeAuditEvents(
  tx: Prisma.TransactionClient,
  userId: string,
  emails: string[],
  identifiers: PersonalIdentifiers,
  now: Date,
): Promise<AnonymizationSummary> {
  const replacements = buildReplacements(identifiers)
  const summary: AnonymizationSummary = { auditEventsRedacted: 0, auditEventsUnverifiable: 0 }
  let cursor: string | undefined

  for (;;) {
    const events = await tx.auditEvent.findMany({
      where: {
        OR: [
          { actorId: userId },
          { invoice: { OR: [{ userId }, { clientId: userId }, { clientEmail: { in: emails } }] } },
        ],
      },
      orderBy: { id: 'asc' },
      take: AUDIT_BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        invoiceId: true,
        eventType: true,
        actorId: true,
        metadata: true,
        signature: true,
        createdAt: true,
        invoice: { select: { clientId: true, clientEmail: true } },
      },
    })

    for (const event of events) {
      const { metadata } = event
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) continue

      // Payment page visits are logged without an actor; on an invoice billed
      // to this user they are the user's own requests.
      const isBilledToUser =
        event.invoice.clientId === userId || emails.includes(event.invoice.clientEmail)
      const isOwnRequest = event.actorId === userId || (event.actorId === null && isBilledToUser)

      const redacted = redactValue(metadata, null, identifiers, replacements, isOwnRequest) as Prisma.JsonObject
      if (JSON.stringify(redacted) === JSON.stringify(metadata)) continue

      const timestamp = event.createdAt.toISOString()
      const verified = verifySignature(event.invoiceId, event.eventType, timestamp, metadata, event.signature)
      const nextMetadata = {
        ...redacted,
        anonymization: {
          at: now.toISOString(),
          resigned: verified,
          ...(verified ? { previousSignature: event.signature } : {}),
        },
      }
      await tx.auditEvent.update({
        where: { id: event.id },
        data: {
          metadata: nextMetadata as Prisma.InputJsonObject,
          ...(verified
            ? { signature: generateSignature(event.invoiceId, event.eventType, timestamp, nextMetadata) }
            : {}),
        },
      })
      summary.auditEventsRedacted++
      if (!verified) summary.auditEventsUnverifiable++
    }

    if (events.length < AUDIT_BATCH_SIZE) return summary
    cursor = events[events.length - 1].id
  }
}

/**
 * Every spelling of the user's email stored on rows that reference people by
 * email. The database match is only a prefilter: a case-insensitive `equals`
 * runs as ILIKE, where "_" matches any character, so a_b@x.com would also
 * select axb@x.com, which belongs to someone else.
 */
async function findEmailSpellings(tx: Prisma.TransactionClient, email: string): Promise<string[]> {
  const match = { equals: email, mode: 'insensitive' } as const
  const rows: Record<string, string | null>[][] = await Promise.all([
    tx.invoice.findMany({ where: { clientEmail: match }, distinct: ['clientEmail'], select: { clientEmail: true } }),
    tx.quote.findMany({ where: { clientEmail: match }, distinct: ['clientEmail'], select: { clientEmail: true } }),
    tx.subscription.findMany({ where: { clientEmail: match }, distinct: ['clientEmail'], select: { clientEmail: true } }),
    tx.invoiceTemplate.findMany({ where: { clientEmail: match }, distinct: ['clientEmail'], select: { clientEmail: true } }),
    tx.dispute.findMany({ where: { initiatorEmail: match }, distinct: ['initiatorEmail'], select: { initiatorEmail: true } }),
    tx.disputeMessage.findMany({ where: { senderEmail: match }, distinct: ['senderEmail'], select: { senderEmail: true } }),
    tx.escrowEvent.findMany({ where: { actorEmail: match }, distinct: ['actorEmail'], select: { actorEmail: true } }),
    tx.payoutItem.findMany({ where: { recipientIdentifier: match }, distinct: ['recipientIdentifier'], select: { recipientIdentifier: true } }),
    tx.teamMember.findMany({ where: { email: match }, distinct: ['email'], select: { email: true } }),
    tx.clientReputation.findMany({ where: { clientEmail: match }, distinct: ['clientEmail'], select: { clientEmail: true } }),
  ])
  const found = rows
    .flat()
    .flatMap((row) => Object.values(row))
    .filter((value): value is string => value?.toLowerCase() === email.toLowerCase())
  return [...new Set([email, ...found])]
}

/** Rows that only serve the user and carry no record anyone else relies on. */
async function deletePersonalRows(tx: Prisma.TransactionClient, userId: string, emails: string[]) {
  const ownedByUser = { where: { userId } }

  // Credentials, sessions and devices
  await tx.apiKey.deleteMany(ownedByUser)
  await tx.anchorSession.deleteMany(ownedByUser)
  await tx.userSession.deleteMany(ownedByUser)
  await tx.pushSubscription.deleteMany(ownedByUser)
  await tx.recoveryPhoneVerification.deleteMany(ownedByUser)
  await tx.clientPortalSession.deleteMany({ where: { OR: [{ userId }, { clientId: userId }] } })
  await tx.userWebhook.deleteMany(ownedByUser)

  // Bank and wallet details with no transaction attached
  await tx.plaidAccount.deleteMany(ownedByUser)
  await tx.bankFeedSync.deleteMany(ownedByUser)
  await tx.autoSwapRule.deleteMany(ownedByUser)
  await tx.paymentMethod.deleteMany(ownedByUser)
  await tx.whitelistAddress.deleteMany(ownedByUser)
  await tx.trustlineBootstrap.deleteMany(ownedByUser)

  // Profile data, address book, preferences and saved content
  await tx.contact.deleteMany(ownedByUser)
  await tx.clientNote.deleteMany({ where: { OR: [{ userId }, { clientId: userId }] } })
  await tx.clientReputation.deleteMany({ where: { clientEmail: { in: emails } } })
  await tx.userTrustScore.deleteMany(ownedByUser)
  await tx.incomeVerification.deleteMany(ownedByUser)
  await tx.teamMember.deleteMany({
    where: { OR: [{ ownerId: userId }, { memberId: userId }, { email: { in: emails } }] },
  })
  await tx.brandingSettings.deleteMany(ownedByUser)
  await tx.libraryAttachment.deleteMany(ownedByUser)
  await tx.invoiceTemplate.deleteMany(ownedByUser)
  await tx.bulkInvoiceJob.deleteMany(ownedByUser)
  await tx.notification.deleteMany(ownedByUser)
  await tx.reminderSettings.deleteMany(ownedByUser)
  await tx.digestEmailSettings.deleteMany(ownedByUser)
  await tx.loginNotificationSettings.deleteMany(ownedByUser)
  await tx.balanceThresholdAlert.deleteMany(ownedByUser)
  await tx.automationRule.deleteMany(ownedByUser)
  await tx.automation.deleteMany(ownedByUser)
  await tx.savedFilter.deleteMany(ownedByUser)
  await tx.snippet.deleteMany(ownedByUser)
}

/**
 * Anonymizes one user. Must run inside a transaction (see
 * ANONYMIZE_TRANSACTION_OPTIONS) so a failure leaves the account untouched.
 * Amounts, currencies, dates, statuses and transaction hashes are never
 * changed. Running it again on an anonymized user changes nothing further.
 */
export async function anonymizeUser(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date = new Date(),
): Promise<AnonymizationSummary> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      name: true,
      phone: true,
      recoveryPhone: true,
      bankAccounts: { select: { accountNumber: true, accountName: true } },
      virtualAccount: { select: { id: true, accountNumber: true, accountName: true } },
    },
  })
  if (!user) throw new Error(`Cannot anonymize user ${userId}: not found`)

  const emailAlias = deletedUserEmail(userId)
  const bankRows = [...user.bankAccounts, ...(user.virtualAccount ? [user.virtualAccount] : [])]
  const present = (values: (string | null)[]) =>
    [...new Set(values.map((value) => value?.trim()))].filter(
      (value): value is string => Boolean(value) && value !== REDACTED,
    )
  const identifiers: PersonalIdentifiers = {
    email: user.email,
    emailAlias,
    names: present([user.name, ...bankRows.map((row) => row.accountName)]),
    numbers: present([user.phone, user.recoveryPhone, ...bankRows.map((row) => row.accountNumber)]),
  }
  const emails = await findEmailSpellings(tx, user.email)
  const hasEmail = { in: emails }

  // First, because it finds the user's client invoices by their original email.
  const summary = await anonymizeAuditEvents(tx, userId, emails, identifiers, now)

  // Records where the user is the client. The issuer's side stays as it is.
  const billedToUser = { OR: [{ clientId: userId }, { clientEmail: hasEmail }] }
  const clientAlias = { clientEmail: emailAlias, clientName: DELETED_USER_NAME }
  await tx.manualPayment.updateMany({
    where: { invoice: billedToUser },
    data: { notes: null, receiptUrl: null },
  })
  await tx.invoice.updateMany({ where: billedToUser, data: clientAlias })
  await tx.quote.updateMany({ where: { clientEmail: hasEmail }, data: clientAlias })
  await tx.subscription.updateMany({ where: { clientEmail: hasEmail }, data: clientAlias })
  await tx.invoiceTemplate.updateMany({
    where: { clientEmail: hasEmail },
    data: { clientEmail: null, clientName: null },
  })

  // Authorship on shared records
  await tx.invoiceMessage.updateMany({ where: { senderId: userId }, data: { senderName: DELETED_USER_NAME } })
  await tx.dispute.updateMany({ where: { initiatorEmail: hasEmail }, data: { initiatorEmail: emailAlias } })
  await tx.disputeMessage.updateMany({ where: { senderEmail: hasEmail }, data: { senderEmail: emailAlias } })
  await tx.escrowEvent.updateMany({ where: { actorEmail: hasEmail }, data: { actorEmail: emailAlias } })
  await tx.payoutItem.updateMany({
    where: { recipientIdentifier: hasEmail },
    data: { recipientIdentifier: emailAlias },
  })

  // Bank details on rows that transactions still reference
  await tx.bankAccount.updateMany({
    where: { userId },
    data: {
      accountNumber: REDACTED,
      accountName: DELETED_USER_NAME,
      nickname: null,
      isDefault: false,
      isVerified: false,
    },
  })
  if (user.virtualAccount) {
    await tx.virtualAccount.update({
      where: { id: user.virtualAccount.id },
      data: {
        accountNumber: deletedAccountNumber(user.virtualAccount.id),
        accountName: DELETED_USER_NAME,
        providerRef: null,
        status: 'closed',
      },
    })
  }
  await tx.bankStatementLine.updateMany({ where: { userId }, data: { description: null, reference: null } })
  await tx.withdrawalTransaction.updateMany({ where: { userId }, data: { interactiveUrl: null } })
  // Wallet.address is unique, so releasing it also lets the person sign up again.
  await tx.wallet.updateMany({ where: { userId }, data: { address: `${DELETED_WALLET_PREFIX}${userId}` } })

  // The user's own bookkeeping
  await tx.expense.updateMany({ where: { userId }, data: { notes: null, receiptUrl: null } })
  await tx.savingsGoal.updateMany({ where: { userId }, data: { title: REDACTED, isActive: false } })
  await tx.subscription.updateMany({
    where: { userId, status: { not: 'cancelled' } },
    data: { status: 'cancelled' },
  })
  await tx.impersonationSession.updateMany({
    where: { targetUserId: userId, revokedAt: null },
    data: { revokedAt: now },
  })
  await tx.accountDeletionRequest.updateMany({ where: { userId }, data: { reason: null } })

  await deletePersonalRows(tx, userId, emails)

  await tx.user.update({
    where: { id: userId },
    data: {
      // The old identity must not sign in to this row again.
      privyId: `deleted:${userId}`,
      email: emailAlias,
      name: DELETED_USER_NAME,
      phone: null,
      recoveryPhone: null,
      recoveryPhoneVerified: false,
      avatarUrl: null,
      referralCode: null,
      timezone: null,
      backupCodes: [],
      twoFactorEnabled: false,
      twoFactorSecret: null,
      lastTotpStep: null,
      publicVisibility: false,
    },
  })

  return summary
}
