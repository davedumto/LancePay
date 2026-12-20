// Canonical invoice status lifecycle.
//
// `Invoice.status` is a free-form String column; this module is the single
// source of truth for the values the codebase actually writes and which
// transitions are legal. See docs/INVOICE_LIFECYCLE.md for the route/job that
// performs each transition.
//
// Note: `overdue` is a *derived* status — several readers treat
// `pending` invoices past `dueDate` as overdue, but no writer currently sets
// it. It is included here so readers and future writers share one vocabulary.

export const INVOICE_STATUSES = [
  'pending',
  'partially_paid',
  'paid',
  'overdue',
  'cancelled',
  'voided',
  'bad_debt',
] as const

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number]

/** Statuses that accept new money (payments, credits, manual payments). */
export const OPEN_INVOICE_STATUSES = ['pending', 'overdue', 'partially_paid'] as const

/**
 * Allowed transitions. Terminal states have no outgoing transitions;
 * re-applying the same status is always allowed (idempotent no-op).
 */
export const INVOICE_STATUS_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  pending: ['partially_paid', 'paid', 'overdue', 'cancelled', 'voided', 'bad_debt'],
  overdue: ['partially_paid', 'paid', 'cancelled', 'voided', 'bad_debt'],
  partially_paid: ['paid', 'cancelled', 'voided', 'bad_debt'],
  paid: [],
  cancelled: [],
  voided: [],
  bad_debt: [],
}

export class InvoiceStatusTransitionError extends Error {
  readonly from: string
  readonly to: string
  readonly statusCode = 409

  constructor(from: string, to: string) {
    super(`Illegal invoice status transition: ${from} -> ${to}`)
    this.name = 'InvoiceStatusTransitionError'
    this.from = from
    this.to = to
  }
}

/** Normalizes legacy/alias spellings seen in older writers. */
export function normalizeInvoiceStatus(status: string): InvoiceStatus {
  const normalized = status.trim().toLowerCase()
  switch (normalized) {
    case 'paid':
      return 'paid'
    case 'partially_paid':
    case 'partial':
    case 'partially-paid':
      return 'partially_paid'
    case 'overdue':
      return 'overdue'
    case 'cancelled':
    case 'canceled':
      return 'cancelled'
    case 'void':
    case 'voided':
      return 'voided'
    case 'bad_debt':
    case 'written_off':
    case 'write_off':
      return 'bad_debt'
    default:
      return 'pending'
  }
}

export function canTransitionInvoice(from: string, to: InvoiceStatus): boolean {
  const source = normalizeInvoiceStatus(from)
  if (source === to) return true
  return INVOICE_STATUS_TRANSITIONS[source].includes(to)
}

/**
 * Asserts that moving an invoice from `from` to `to` is legal.
 * Throws InvoiceStatusTransitionError (statusCode 409) otherwise.
 * Pass `context` (e.g. the route path) to enrich the error message.
 */
export function assertInvoiceTransition(
  from: string,
  to: InvoiceStatus,
  context?: string,
): void {
  if (canTransitionInvoice(from, to)) return
  const err = new InvoiceStatusTransitionError(normalizeInvoiceStatus(from), to)
  if (context) err.message += ` (${context})`
  throw err
}
