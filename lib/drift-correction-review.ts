import { NextResponse } from 'next/server'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'

export const DRIFT_CORRECTION_ALLOWED_ROLES = new Set(['admin', 'finance'])

export type ReviewAuthResult =
  | { ok: true; actor: { id: string; role: string } }
  | { ok: false; response: NextResponse }

/** Shared auth + role check for the approve/reject review routes. */
export async function authorizeReviewer(request: Request): Promise<ReviewAuthResult> {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (!authToken) return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }

  const claims = await verifyAuthToken(authToken)
  if (!claims) return { ok: false, response: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }

  const actor = await prisma.user.findUnique({
    where: { privyId: claims.userId },
    select: { id: true, role: true },
  })
  if (!actor) return { ok: false, response: NextResponse.json({ error: 'User not found' }, { status: 404 }) }
  if (!DRIFT_CORRECTION_ALLOWED_ROLES.has(actor.role)) {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  return { ok: true, actor }
}

export type LoadPendingProposalResult =
  | {
      ok: true
      proposal: {
        id: string
        driftFindingId: string
        proposedById: string
        amount: Decimal
        currency: string
        status: string
        driftFinding: { userId: string; status: string }
      }
    }
  | { ok: false; response: NextResponse }

/**
 * Loads a proposal and checks the two preconditions every review action
 * (approve or reject) shares: it must still be pending, and the reviewer
 * must not be the same person who proposed it.
 */
export async function loadReviewableProposal(
  proposalId: string,
  reviewerId: string,
): Promise<LoadPendingProposalResult> {
  const proposal = await prisma.ledgerDriftCorrectionProposal.findUnique({
    where: { id: proposalId },
    select: {
      id: true,
      driftFindingId: true,
      proposedById: true,
      amount: true,
      currency: true,
      status: true,
      driftFinding: { select: { userId: true, status: true } },
    },
  })

  if (!proposal) {
    return { ok: false, response: NextResponse.json({ error: 'Correction proposal not found' }, { status: 404 }) }
  }
  if (proposal.status !== 'pending') {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Correction proposal is no longer pending' }, { status: 409 }),
    }
  }
  if (proposal.proposedById === reviewerId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'The proposer of a correction cannot approve or reject it themselves' },
        { status: 403 },
      ),
    }
  }

  return { ok: true, proposal }
}
