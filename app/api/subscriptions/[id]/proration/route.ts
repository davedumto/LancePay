import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { parsePositiveMoney } from '@/lib/money'
import {
  PRORATION_SIGN_CONVENTION,
  billingPeriodStart,
  calculateProration,
  isBillingFrequency,
} from '@/lib/proration'

// POST /api/subscriptions/[id]/proration — preview the prorated credit/charge
// for moving a subscription to a new per-period price mid-cycle. This is a
// quote only: the subscription is not modified.
//
// Body:
//   newAmount   — required, new price per billing period (same frequency/interval)
//   effectiveAt — optional ISO timestamp of the change (default: now)
//   currency    — optional; when given it must match the subscription currency
//
// The current billing period is the one ending at nextGenerationDate. See
// lib/proration.ts for the time basis, rounding and sign convention.

function unprocessable(code: string, error: string): AppError {
  return new AppError(422, code, error)
}

export const POST = withApiErrors(async (
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) => {
    const { id } = await params
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) throw AppError.unauthorized()

    const claims = await verifyAuthToken(authToken)
    if (!claims) throw AppError.unauthorized('Invalid token')

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) throw AppError.notFound('User not found')

    let body: unknown
    try {
      body = await request.json()
    } catch {
      throw AppError.badRequest('Invalid JSON body')
    }

    const payload = (body ?? {}) as Record<string, unknown>

    const newAmount = parsePositiveMoney(payload.newAmount)
    if (!newAmount) {
      throw AppError.badRequest('newAmount must be a positive amount with at most 2 decimal places')
    }

    let changeAt = new Date()
    if (payload.effectiveAt !== undefined) {
      if (typeof payload.effectiveAt !== 'string') {
        throw AppError.badRequest('effectiveAt must be an ISO date string')
      }
      changeAt = new Date(payload.effectiveAt)
      if (Number.isNaN(changeAt.getTime())) {
        throw AppError.badRequest('effectiveAt must be a valid ISO date string')
      }
    }

    if (payload.currency !== undefined && typeof payload.currency !== 'string') {
      throw AppError.badRequest('currency must be a string')
    }

    const subscription = await prisma.subscription.findFirst({
      where: { id, userId: user.id },
      select: {
        id: true,
        amount: true,
        currency: true,
        frequency: true,
        interval: true,
        status: true,
        nextGenerationDate: true,
      },
    })

    if (!subscription) {
      throw AppError.notFound('Subscription not found')
    }

    if (subscription.status !== 'active') {
      throw unprocessable(
        'SUBSCRIPTION_NOT_ACTIVE',
        `Cannot prorate a ${subscription.status} subscription`,
      )
    }

    if (
      typeof payload.currency === 'string' &&
      payload.currency.trim().toUpperCase() !== subscription.currency.toUpperCase()
    ) {
      throw unprocessable(
        'CURRENCY_MISMATCH',
        `currency must match the subscription currency (${subscription.currency})`,
      )
    }

    if (!isBillingFrequency(subscription.frequency) || !Number.isInteger(subscription.interval) || subscription.interval < 1) {
      throw unprocessable(
        'UNSUPPORTED_BILLING_PERIOD',
        'Subscription billing frequency or interval is not supported for proration',
      )
    }

    const periodEnd = subscription.nextGenerationDate
    const periodStart = billingPeriodStart(periodEnd, subscription.frequency, subscription.interval)

    if (changeAt < periodStart || changeAt > periodEnd) {
      throw unprocessable(
        'EFFECTIVE_DATE_OUTSIDE_BILLING_PERIOD',
        'effectiveAt must fall within the current billing period',
      )
    }

    const result = calculateProration({
      currentAmount: subscription.amount,
      newAmount,
      periodStart,
      periodEnd,
      changeAt,
    })

    return NextResponse.json({
      subscriptionId: subscription.id,
      currency: subscription.currency,
      direction: result.direction,
      currentAmount: subscription.amount.toNumber(),
      newAmount: newAmount.toNumber(),
      billingPeriod: {
        start: periodStart.toISOString(),
        end: periodEnd.toISOString(),
      },
      effectiveAt: changeAt.toISOString(),
      remainingMs: result.remainingMs,
      periodMs: result.periodMs,
      credit: result.credit.toNumber(),
      charge: result.charge.toNumber(),
      netAmount: result.netAmount.toNumber(),
      signConvention: PRORATION_SIGN_CONVENTION,
    })
})
