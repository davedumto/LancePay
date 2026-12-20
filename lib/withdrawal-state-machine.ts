// Withdrawal state machine — single source of truth.
//
// A fiat off-ramp withdrawal spans three models:
//
//   Transaction (type = 'withdrawal')     — user-facing ledger record
//   WithdrawalTransaction                 — anchor (SEP-24) lifecycle record
//   UserWithdrawalBalance                 — available USDC ledger reserve
//
// docs/WITHDRAWAL_STATE_MACHINE.md documents the same states, triggers and
// side effects; tests/withdrawal-state-machine.test.ts asserts the doc and
// this constant stay in sync. Update both together.

/** Statuses WithdrawalTransaction.status can hold (see prisma schema comment). */
export const WITHDRAWAL_TX_STATUSES = [
  'pending',
  'interactive',
  'submitted',
  'completed',
  'failed',
  'reversed',
] as const

export type WithdrawalTxStatus = (typeof WITHDRAWAL_TX_STATUSES)[number]

/** Statuses that the offramp webhook will never transition out of. */
export const WITHDRAWAL_TERMINAL_STATUSES = ['completed', 'failed', 'reversed'] as const

/**
 * Allowed WithdrawalTransaction transitions. `from -> to[]`.
 *
 * - pending -> interactive|submitted|completed|failed|reversed
 *   (anchor may complete synchronously or fail before user interaction)
 * - interactive -> submitted|completed|failed|reversed
 *   (user finishes the interactive step, or anchor reports terminal state)
 * - submitted -> completed|failed|reversed
 *   (anchor payout settles or bounces)
 * - queued -> submitted (routes-d approve endpoint; not in the schema enum
 *   comment but used by app/api/routes-d/withdrawals/[id]/approve)
 * Terminal states have no outgoing transitions.
 */
export const WITHDRAWAL_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['interactive', 'submitted', 'completed', 'failed', 'reversed'],
  interactive: ['submitted', 'completed', 'failed', 'reversed'],
  submitted: ['completed', 'failed', 'reversed'],
  queued: ['submitted'],
  completed: [],
  failed: [],
  reversed: [],
}

/** Transaction.type value used for withdrawals. */
export const WITHDRAWAL_TRANSACTION_TYPE = 'withdrawal'

/**
 * Transaction.status values observed for withdrawals.
 * NOTE: nothing currently advances a withdrawal Transaction past 'pending' —
 * the offramp webhook only updates WithdrawalTransaction. This is a known gap
 * documented in docs/WITHDRAWAL_STATE_MACHINE.md.
 */
export const WITHDRAWAL_LEDGER_STATUSES = ['pending', 'completed', 'failed'] as const

/** Side effects applied when the offramp webhook reports a terminal failure. */
export const WITHDRAWAL_FAILURE_SIDE_EFFECTS = [
  'admin_alert_email',
  // GAP: no refund of UserWithdrawalBalance.availableUsdc and no
  // Transaction.status update — funds already moved to treasury on-chain.
  // Tracked as the missing refund path in docs/WITHDRAWAL_STATE_MACHINE.md.
] as const

export function canTransitionWithdrawal(from: string, to: string): boolean {
  const allowed = WITHDRAWAL_TRANSITIONS[from]
  return Array.isArray(allowed) && allowed.includes(to)
}

export function isTerminalWithdrawalStatus(status: string): boolean {
  return (WITHDRAWAL_TERMINAL_STATUSES as readonly string[]).includes(
    status.toLowerCase(),
  )
}
