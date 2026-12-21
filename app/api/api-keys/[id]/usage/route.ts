import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { AppError, withApiErrors } from '@/lib/app-error'
import { getApiKeyUsage } from '@/lib/api-key-usage'

type RouteContext = { params: Promise<{ id: string }> }

const MAX_RANGE_DAYS = 90
const DEFAULT_RANGE_DAYS = 30

function parseDateParam(value: string | null, label: string): Date | null {
  if (!value) return null
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.badRequest(`${label} must be a valid ISO date`)
  }
  return parsed
}

/**
 * GET /api/api-keys/[id]/usage?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Returns per-day request/error counts for one API key (#2236), for the
 * developer-portal usage dashboard. Only the key's owner may read it.
 * Defaults to the last 30 days; the range is capped at 90 days to match
 * the retention window (lib/api-key-usage.ts) - older data has already
 * been pruned.
 */
export const GET = withApiErrors(async (
  request: NextRequest,
  { params }: RouteContext,
) => {
  const { id: keyId } = await params
  if (!keyId || !keyId.trim()) {
    throw AppError.badRequest('API key ID is required')
  }

  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
    select: { id: true },
  })
  if (!user) {
    throw AppError.notFound('User not found')
  }

  const apiKey = await prisma.apiKey.findUnique({
    where: { id: keyId },
    select: { id: true, userId: true },
  })
  if (!apiKey) {
    throw AppError.notFound('API key not found')
  }
  if (apiKey.userId !== user.id) {
    throw AppError.forbidden('You do not own this API key')
  }

  const { searchParams } = new URL(request.url)
  const now = new Date()
  const to = parseDateParam(searchParams.get('to'), 'to') ?? now
  const from =
    parseDateParam(searchParams.get('from'), 'from') ??
    new Date(to.getTime() - (DEFAULT_RANGE_DAYS - 1) * 24 * 60 * 60 * 1000)

  if (from.getTime() > to.getTime()) {
    throw AppError.badRequest('from must be before or equal to to')
  }

  const rangeDays = Math.ceil((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000)) + 1
  if (rangeDays > MAX_RANGE_DAYS) {
    throw AppError.badRequest(`Date range cannot exceed ${MAX_RANGE_DAYS} days`)
  }

  const days = await getApiKeyUsage(keyId, from, to)

  const totals = days.reduce(
    (acc, day) => ({
      requestCount: acc.requestCount + day.requestCount,
      errorCount: acc.errorCount + day.errorCount,
    }),
    { requestCount: 0, errorCount: 0 },
  )

  return NextResponse.json({
    apiKeyId: keyId,
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
    days,
    totals,
  })
})
