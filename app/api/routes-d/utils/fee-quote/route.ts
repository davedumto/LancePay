import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthToken } from '@/lib/auth'
import { getUsdToNgnRate } from '@/lib/exchange-rate'
import { quoteFees } from '@/lib/fees'
import { logger } from '@/lib/logger'

/**
 * GET /api/routes-d/utils/fee-quote?amount={usd_amount}
 *
 * End-to-end provider fee quote: USD card payment -> USDC -> NGN bank
 * deposit. All fee constants come from lib/fees.config.json via
 * quoteFees() in lib/fees.ts — see docs/FEE_QUOTE_API.md and docs/FEES.md.
 */
export async function GET(request: NextRequest) {
  try {
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const claims = await verifyAuthToken(authToken)
    if (!claims) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const { searchParams } = new URL(request.url)
    const amountParam = searchParams.get('amount')

    if (!amountParam) {
      return NextResponse.json(
        { error: 'Missing required parameter: amount' },
        { status: 400 },
      )
    }

    const usdAmount = Number(amountParam)
    if (!Number.isFinite(usdAmount) || usdAmount <= 0) {
      return NextResponse.json(
        { error: 'Amount must be a positive number' },
        { status: 400 },
      )
    }

    const { rate: exchangeRateNgnPerUsd, cacheAgeMs } = (await getUsdToNgnRate()) as {
      rate: number
      cacheAgeMs?: number
    }
    const quote = quoteFees({ usdAmount, exchangeRateNgnPerUsd })

    return NextResponse.json({
      ...quote,
      timestamp: new Date().toISOString(),
      rateAgeSeconds: Math.floor((cacheAgeMs ?? 0) / 1000),
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/routes-d/utils/fee-quote error')
    return NextResponse.json(
      { error: 'Failed to calculate fee quote. Please try again later.' },
      { status: 500 },
    )
  }
}
