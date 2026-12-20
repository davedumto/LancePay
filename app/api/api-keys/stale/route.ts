import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuthToken } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { isAdmin } from '@/lib/authorization'
import { AppError, withApiErrors } from '@/lib/app-error'

const DEFAULT_STALENESS_DAYS = 90

export const GET = withApiErrors(async (request: NextRequest) => {
    // 1. Authenticate
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) {
      throw AppError.unauthorized()
    }

    const claims = await verifyAuthToken(authToken)
    if (!claims) {
      throw AppError.unauthorized('Invalid token')
    }

    // 2. Get user by privy ID
    const user = await prisma.user.findUnique({
      where: { privyId: claims.userId },
      select: { id: true, role: true },
    })

    if (!user) {
      throw AppError.notFound('User not found')
    }

    // 3. Parse and validate query parameters
    const { searchParams } = new URL(request.url)
    const daysParam = searchParams.get('days')

    let staleDays = DEFAULT_STALENESS_DAYS

    if (daysParam !== null) {
      const parsed = Number(daysParam)

      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw AppError.badRequest('days parameter must be a positive integer')
      }

      staleDays = parsed
    }

    // 4. Calculate staleness threshold timestamp
    const now = new Date()
    const thresholdDate = new Date(now.getTime() - staleDays * 24 * 60 * 60 * 1000)

    // 5. Build the stale keys query
    // A key is stale if:
    // - lastUsedAt IS NULL (never used), OR
    // - lastUsedAt is older than the threshold
    const where = isAdmin(user)
      ? {
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: thresholdDate } }],
        }
      : {
          userId: user.id,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: thresholdDate } }],
        }

    const staleKeys = await prisma.apiKey.findMany({
      where,
      select: {
        id: true,
        userId: true,
        name: true,
        keyHint: true,
        isActive: true,
        lastUsedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json({ apiKeys: staleKeys })
})
