import type { Prisma } from '@prisma/client'

/**
 * Days between a deletion request and the moment it becomes eligible for
 * processing. The request can be cancelled at any point inside this window.
 */
export const ACCOUNT_DELETION_GRACE_DAYS = 30
export const ACCOUNT_DELETION_GRACE_MS = ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000

/**
 * AccountDeletionRequest.status lifecycle: pending → cancelled | completed.
 * Only a pending request whose scheduledAt is still in the future can be
 * cancelled; anything else means processing may already have started.
 */
export const DELETION_STATUS = {
  PENDING: 'pending',
  CANCELLED: 'cancelled',
  COMPLETED: 'completed',
} as const

export const DATA_EXPORT_NOTIFICATION_TYPE = 'account_deletion_data_export'

// Invoice statuses that still expect money to move.
const UNPAID_INVOICE_STATUSES = ['pending', 'overdue']
// Dispute statuses that end a dispute (see dispute resolution flow).
const CLOSED_DISPUTE_STATUSES = ['resolved', 'closed']
// PayoutBatch is created as "processing" and ends as "completed" | "partial_failure".
const PENDING_PAYOUT_BATCH_STATUSES = ['pending', 'processing']
// WithdrawalTransaction terminal states are "completed" | "failed" | "reversed".
const PENDING_WITHDRAWAL_STATUSES = ['pending', 'interactive', 'submitted']
// Escrow is considered active until funds are released or refunded.
const INACTIVE_ESCROW_STATUSES = ['none', 'released', 'refunded']
// Multisig proposals that still require action.
const OPEN_MULTISIG_PROPOSAL_STATUSES = ['pending']

export type DeletionBlockerType =
  | 'unpaid_invoices'
  | 'active_disputes'
  | 'pending_payouts'
  | 'nonzero_usdc_balance'
  | 'active_escrow'
  | 'pending_collective_proposals'

export type DeletionBlocker = {
  type: DeletionBlockerType
  count: number
  amountUsdc?: string
}

export type DeletionBlockerGuidance = {
  type: DeletionBlockerType
  message: string
}

type BlockerClient = Pick<
  Prisma.TransactionClient,
  | 'invoice'
  | 'dispute'
  | 'payoutBatch'
  | 'withdrawalTransaction'
  | 'userWithdrawalBalance'
  | 'walletSigner'
  | 'multisigProposal'
>

function decimalToString(value: unknown): string {
  if (value === null || value === undefined) return '0'
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'object' && value !== null && 'toString' in value) {
    return (value as { toString: () => string }).toString()
  }
  return String(value)
}

function isPositiveDecimalString(value: string): boolean {
  const n = Number(value)
  return Number.isFinite(n) && n > 0
}

export function buildDeletionBlockerGuidance(blockers: DeletionBlocker[]): DeletionBlockerGuidance[] {
  return blockers.map((blocker) => {
    switch (blocker.type) {
      case 'unpaid_invoices':
        return {
          type: blocker.type,
          message: 'Resolve or cancel unpaid invoices before requesting account deletion.',
        }
      case 'active_disputes':
        return {
          type: blocker.type,
          message: 'Wait for active disputes to be resolved before requesting account deletion.',
        }
      case 'pending_payouts':
        return {
          type: blocker.type,
          message: 'Wait for pending payouts or withdrawals to finish before requesting account deletion.',
        }
      case 'nonzero_usdc_balance':
        return {
          type: blocker.type,
          message: 'Withdraw your remaining USDC balance to an external wallet or bank account before requesting account deletion.',
        }
      case 'active_escrow':
        return {
          type: blocker.type,
          message: 'Release or refund funds held in active escrow before requesting account deletion.',
        }
      case 'pending_collective_proposals':
        return {
          type: blocker.type,
          message: 'Resolve or remove yourself from collective wallets with open proposals, and transfer any shared funds, before requesting account deletion.',
        }
    }
  })
}

export async function findDeletionBlockers(db: BlockerClient, userId: string): Promise<DeletionBlocker[]> {
  const partyToInvoice: Prisma.InvoiceWhereInput = { OR: [{ userId }, { clientId: userId }] }
  const activeEscrowWhere: Prisma.InvoiceWhereInput = {
    ...partyToInvoice,
    escrowEnabled: true,
    NOT: { escrowStatus: { in: INACTIVE_ESCROW_STATUSES } },
  }

  const [
    unpaidInvoices,
    activeDisputes,
    pendingBatches,
    pendingWithdrawals,
    withdrawalBalance,
    activeEscrowInvoices,
    activeEscrowAggregate,
    signerMemberships,
  ] = await Promise.all([
    db.invoice.count({
      where: { ...partyToInvoice, status: { in: UNPAID_INVOICE_STATUSES } },
    }),
    db.dispute.count({
      where: {
        invoice: partyToInvoice,
        status: { notIn: CLOSED_DISPUTE_STATUSES },
        resolvedAt: null,
      },
    }),
    db.payoutBatch.count({
      where: { userId, status: { in: PENDING_PAYOUT_BATCH_STATUSES } },
    }),
    db.withdrawalTransaction.count({
      where: { userId, status: { in: PENDING_WITHDRAWAL_STATUSES } },
    }),
    db.userWithdrawalBalance.findUnique({
      where: { userId },
      select: { availableUsdc: true },
    }),
    db.invoice.count({
      where: activeEscrowWhere,
    }),
    db.invoice.aggregate({
      where: activeEscrowWhere,
      _sum: { amount: true },
    }),
    db.walletSigner.findMany({
      where: { userId },
      select: { walletId: true },
    }),
  ])

  const walletIds = [...new Set(signerMemberships.map((m) => m.walletId))]
  const [pendingCollectiveProposals, pendingCollectiveProposalAggregate] = walletIds.length > 0
    ? await Promise.all([
        db.multisigProposal.count({
          where: { walletId: { in: walletIds }, status: { in: OPEN_MULTISIG_PROPOSAL_STATUSES } },
        }),
        db.multisigProposal.aggregate({
          where: { walletId: { in: walletIds }, status: { in: OPEN_MULTISIG_PROPOSAL_STATUSES } },
          _sum: { amountUsdc: true },
        }),
      ])
    : [0, { _sum: { amountUsdc: null } } as { _sum: { amountUsdc: null } }]

  const blockers: DeletionBlocker[] = []
  if (unpaidInvoices > 0) blockers.push({ type: 'unpaid_invoices', count: unpaidInvoices })
  if (activeDisputes > 0) blockers.push({ type: 'active_disputes', count: activeDisputes })
  const pendingPayouts = pendingBatches + pendingWithdrawals
  if (pendingPayouts > 0) blockers.push({ type: 'pending_payouts', count: pendingPayouts })

  const availableUsdc = decimalToString(withdrawalBalance?.availableUsdc ?? '0')
  if (isPositiveDecimalString(availableUsdc)) {
    blockers.push({ type: 'nonzero_usdc_balance', count: 1, amountUsdc: availableUsdc })
  }

  if (activeEscrowInvoices > 0) {
    blockers.push({
      type: 'active_escrow',
      count: activeEscrowInvoices,
      amountUsdc: decimalToString(activeEscrowAggregate._sum.amount ?? '0'),
    })
  }

  if (pendingCollectiveProposals > 0) {
    blockers.push({
      type: 'pending_collective_proposals',
      count: pendingCollectiveProposals,
      amountUsdc: decimalToString(pendingCollectiveProposalAggregate._sum.amountUsdc ?? '0'),
    })
  }

  return blockers
}

export function remainingGraceSeconds(scheduledAt: Date, now: Date): number {
  return Math.max(0, Math.floor((scheduledAt.getTime() - now.getTime()) / 1000))
}

export function isCancellable(request: { status: string; scheduledAt: Date }, now: Date): boolean {
  return request.status === DELETION_STATUS.PENDING && request.scheduledAt.getTime() > now.getTime()
}

type DeletionRequestRow = {
  id: string
  status: string
  reason: string | null
  scheduledAt: Date
  cancelledAt: Date | null
  completedAt: Date | null
  createdAt: Date
}

export const deletionRequestSelect = {
  id: true,
  status: true,
  reason: true,
  scheduledAt: true,
  cancelledAt: true,
  completedAt: true,
  createdAt: true,
} satisfies Prisma.AccountDeletionRequestSelect

export function serializeDeletionRequest(request: DeletionRequestRow, now: Date) {
  const cancellable = isCancellable(request, now)
  return {
    ...request,
    cancellable,
    remainingGraceSeconds: request.status === DELETION_STATUS.PENDING
      ? remainingGraceSeconds(request.scheduledAt, now)
      : 0,
  }
}
