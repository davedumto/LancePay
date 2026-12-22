import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { AppError, withApiErrors } from '@/lib/app-error'

const SELECT_FIELDS = {
  id: true,
  userId: true,
  clientEmail: true,
  clientName: true,
  description: true,
  amount: true,
  currency: true,
  frequency: true,
  interval: true,
  status: true,
  nextGenerationDate: true,
  lastGeneratedAt: true,
  createdAt: true,
  updatedAt: true,
}

/**
 * POST /api/subscriptions/[id]/cancel
 * Cancel a recurring subscription. Supports canceling immediately or at the end of the current billing period.
 * Rejects cancelling a subscription that is already cancelled.
 */
export const POST = withApiErrors(async (
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) => {
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) throw AppError.unauthorized()

    const claims = await verifyAuthToken(authToken)
    if (!claims) throw AppError.unauthorized('Invalid token')

    const user = await prisma.user.findUnique({
      where: { privyId: claims.userId },
      select: { id: true },
    })
    if (!user) throw AppError.notFound('User not found')

    const { id } = await params
    if (!id || !id.trim()) {
      throw AppError.badRequest('Subscription ID is required')
    }

    const subscription = await prisma.subscription.findFirst({
      where: { id, userId: user.id },
      select: SELECT_FIELDS,
    })

    if (!subscription) {
      throw AppError.notFound('Subscription not found')
    }

    // Check if already cancelled
    if (subscription.status === 'cancelled') {
      throw new AppError(409, 'ALREADY_CANCELLED', 'Subscription is already cancelled', undefined, {
        subscription: {
          ...subscription,
          amount: Number(subscription.amount),
        },
      })
    }

    // Parse request body for cancellation option
    let body: any = {}
    try {
      body = await request.json()
    } catch {
      // No body provided, defaults to cancel immediately
    }

    const { cancelAtPeriodEnd = false } = body

    // Update subscription status
    const updatedSubscription = await prisma.subscription.update({
      where: { id },
      data: {
        status: 'cancelled',
        // If canceling at period end, keep nextGenerationDate as-is (last invoice will be generated)
        // If canceling immediately, set nextGenerationDate to past so no more invoices are generated
        ...(cancelAtPeriodEnd
          ? {}
          : { nextGenerationDate: new Date(0) }), // Epoch date ensures no future generation
      },
      select: SELECT_FIELDS,
    })

    logger.info(
      { userId: user.id, subscriptionId: id, cancelAtPeriodEnd },
      'Subscription cancelled',
    )

    return NextResponse.json({
      subscription: {
        ...updatedSubscription,
        amount: Number(updatedSubscription.amount),
      },
    })
})
