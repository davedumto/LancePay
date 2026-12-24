import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { SUPPORTED_TRIAL_BALANCE_CURRENCIES, type TrialBalanceCurrency } from '@/lib/trial-balance'
import { getTrialBalance } from '@/lib/trial-balance-snapshot'

export async function GET(request: NextRequest) {
  try {
    const token = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const claims = await verifyAuthToken(token)
    if (!claims) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const params = new URL(request.url).searchParams
    const reportingCurrency = (params.get('reportingCurrency') || 'USDC').toUpperCase()
    if (!SUPPORTED_TRIAL_BALANCE_CURRENCIES.includes(reportingCurrency as TrialBalanceCurrency)) {
      return NextResponse.json({ error: 'reportingCurrency must be USDC or NGN' }, { status: 400 })
    }

    const asOf = params.get('asOf') ? new Date(params.get('asOf')!) : new Date()
    if (Number.isNaN(asOf.getTime())) {
      return NextResponse.json({ error: 'asOf must be a valid date' }, { status: 400 })
    }

    const forceRecompute = params.get('recompute') === 'true'

    const computed = await getTrialBalance(user.id, reportingCurrency as TrialBalanceCurrency, asOf, {
      forceRecompute,
    })
    if (!computed.ok) {
      return NextResponse.json({ error: computed.error }, { status: 422 })
    }

    const { result } = computed
    return NextResponse.json({
      asOf: result.asOf.toISOString(),
      reportingCurrency: result.reportingCurrency,
      rateSource: result.rateSource,
      lines: result.lines,
      discrepancies: result.discrepancies,
      totalDebits: result.totalDebits,
      totalCredits: result.totalCredits,
      balanced: result.balanced,
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/ledger/multi-currency-trial-balance error')
    return NextResponse.json({ error: 'Failed to generate multi-currency trial balance' }, { status: 500 })
  }
}
