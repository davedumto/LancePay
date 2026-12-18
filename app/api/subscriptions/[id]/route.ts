import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { billingPeriodStart } from '@/lib/proration'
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
 * GET /api/subscriptions/[id]
 * Fetch a single subscription by ID, restricted to the authenticated owner.
 * Includes current billing period information.
 */
export const GET = withApiErrors(async (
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
      // Return 404 for non-existent or non-owned subscriptions (not 403) to avoid leaking existence
      throw AppError.notFound('Subscription not found')
    }

    // Calculate current billing period
    let billingPeriod = null
    if (subscription.status === 'active' && subscription.nextGenerationDate) {
      try {
        const periodEnd = subscription.nextGenerationDate
        const periodStart = billingPeriodStart(
          periodEnd,
          subscription.frequency,
          subscription.interval,
        )
        billingPeriod = {
          start: periodStart.toISOString(),
          end: periodEnd.toISOString(),
        }
      } catch {
        // If billing period calculation fails, still return the subscription
        // but without the billing period
        billingPeriod = null
      }
    }

    return NextResponse.json({
      subscription: {
        id: subscription.id,
        clientEmail: subscription.clientEmail,
        clientName: subscription.clientName,
        description: subscription.description,
        amount: Number(subscription.amount),
        currency: subscription.currency,
        frequency: subscription.frequency,
        interval: subscription.interval,
        status: subscription.status,
        billingPeriod,
        nextGenerationDate: subscription.nextGenerationDate?.toISOString() || null,
        lastGeneratedAt: subscription.lastGeneratedAt?.toISOString() || null,
        createdAt: subscription.createdAt.toISOString(),
        updatedAt: subscription.updatedAt.toISOString(),
      },
    })
})
