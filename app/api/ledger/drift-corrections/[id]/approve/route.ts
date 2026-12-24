import { NextRequest, NextResponse } from 'next/server'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/db'
import { logger } from '@/lib/logger'
import { authorizeReviewer, loadReviewableProposal } from '@/lib/drift-correction-review'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * POST /api/ledger/drift-corrections/[id]/approve
 *
 * Applies a pending drift correction: adjusts the affected user's
 * withdrawal ledger balance by the proposed amount, records the before/after
 * balances on the proposal, marks the proposal approved and the underlying
 * drift finding resolved — all inside one transaction so a correction is
 * never half-applied. Requires a second admin/finance reviewer distinct from
 * the proposer (enforced by loadReviewableProposal).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const auth = await authorizeReviewer(request)
    if (!auth.ok) return auth.response
    const { actor } = auth

    const { id: proposalId } = await context.params
    const loaded = await loadReviewableProposal(proposalId, actor.id)
    if (!loaded.ok) return loaded.response
    const { proposal } = loaded

    const result = await prisma.$transaction(async (tx) => {
      const balanceRow = await tx.userWithdrawalBalance.upsert({
        where: { userId: proposal.driftFinding.userId },
        create: { userId: proposal.driftFinding.userId, availableUsdc: new Decimal(0) },
        update: {},
      })

      const beforeBalance = new Decimal(balanceRow.availableUsdc.toString())
      const afterBalance = beforeBalance.plus(proposal.amount)

      if (afterBalance.isNegative()) {
        return { error: 'negative_balance' as const }
      }

      await tx.userWithdrawalBalance.update({
        where: { userId: proposal.driftFinding.userId },
        data: { availableUsdc: afterBalance },
      })

      await tx.ledgerDriftFinding.update({
        where: { id: proposal.driftFindingId },
        data: { status: 'resolved', resolvedAt: new Date() },
      })

      const updatedProposal = await tx.ledgerDriftCorrectionProposal.update({
        where: { id: proposal.id },
        data: {
          status: 'approved',
          reviewedById: actor.id,
          reviewedAt: new Date(),
          beforeBalance,
          afterBalance,
        },
        select: {
          id: true,
          status: true,
          amount: true,
          currency: true,
          beforeBalance: true,
          afterBalance: true,
          reviewedById: true,
          reviewedAt: true,
        },
      })

      return { proposal: updatedProposal }
    })

    if ('error' in result) {
      return NextResponse.json(
        { error: 'Applying this correction would make the withdrawal balance negative' },
        { status: 409 },
      )
    }

    return NextResponse.json({
      proposal: {
        ...result.proposal,
        amount: result.proposal.amount.toString(),
        beforeBalance: result.proposal.beforeBalance?.toString() ?? null,
        afterBalance: result.proposal.afterBalance?.toString() ?? null,
      },
    })
  } catch (error) {
    logger.error({ err: error }, 'POST /api/ledger/drift-corrections/[id]/approve error')
    return NextResponse.json({ error: 'Failed to approve drift correction' }, { status: 500 })
  }
}
