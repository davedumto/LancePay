import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { logger } from '@/lib/logger'
import { authorizeReviewer, loadReviewableProposal } from '@/lib/drift-correction-review'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * POST /api/ledger/drift-corrections/[id]/reject
 *
 * Rejects a pending drift correction without touching any balance. The
 * underlying drift finding stays open so a new proposal can be made.
 * Requires a second admin/finance reviewer distinct from the proposer.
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

    const updatedProposal = await prisma.ledgerDriftCorrectionProposal.update({
      where: { id: proposal.id },
      data: {
        status: 'rejected',
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
      select: {
        id: true,
        status: true,
        amount: true,
        currency: true,
        reviewedById: true,
        reviewedAt: true,
      },
    })

    return NextResponse.json({
      proposal: { ...updatedProposal, amount: updatedProposal.amount.toString() },
    })
  } catch (error) {
    logger.error({ err: error }, 'POST /api/ledger/drift-corrections/[id]/reject error')
    return NextResponse.json({ error: 'Failed to reject drift correction' }, { status: 500 })
  }
}
