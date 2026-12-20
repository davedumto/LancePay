import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { AppError, withApiErrors } from '@/lib/app-error'

export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (!authToken) throw AppError.unauthorized()

  const claims = await verifyAuthToken(authToken)
  if (!claims) throw AppError.unauthorized('Invalid token')

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) throw AppError.notFound('User not found')

  const transactions = await prisma.transaction.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
    include: {
      invoice: { select: { invoiceNumber: true, clientName: true, description: true } },
      bankAccount: { select: { bankName: true, accountNumber: true } }
    }
  })

  const formatted = transactions.map((tx: any) => ({
    id: tx.id,
    type: tx.type,
    status: tx.status,
    amount: Number(tx.amount),
    currency: tx.currency,
    createdAt: tx.createdAt,
    invoice: tx.invoice,
    bankAccount: tx.bankAccount,
  }))

  return NextResponse.json({ transactions: formatted })
})
import { logger } from '@/lib/logger'
import { apiError, API_ERROR_CODES } from '@/lib/api-error'
import {
  parsePagination,
  cursorWhere,
  CURSOR_ORDER_BY,
  buildNextCursor,
} from '@/lib/pagination'

export async function GET(request: NextRequest) {
  try {
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) {
      return apiError(401, API_ERROR_CODES.UNAUTHORIZED, 'Unauthorized')
    }

    const claims = await verifyAuthToken(authToken)
    if (!claims) {
      return apiError(401, API_ERROR_CODES.UNAUTHORIZED, 'Invalid token')
    }

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) {
      return apiError(404, API_ERROR_CODES.NOT_FOUND, 'User not found')
    }

    const pagination = parsePagination(request.nextUrl.searchParams)
    if (!pagination.ok) {
      return apiError(
        400,
        pagination.reason === 'invalid_cursor'
          ? API_ERROR_CODES.INVALID_CURSOR
          : API_ERROR_CODES.INVALID_LIMIT,
        pagination.reason === 'invalid_cursor' ? 'Invalid cursor' : 'Invalid limit',
      )
    }
    const { limit, cursor } = pagination.params

    const rows = await prisma.transaction.findMany({
      where: {
        userId: user.id,
        ...(cursor ? cursorWhere(cursor) : {}),
      },
      orderBy: [...CURSOR_ORDER_BY],
      take: limit + 1,
      include: {
        invoice: { select: { invoiceNumber: true, clientName: true, description: true } },
        bankAccount: { select: { bankName: true, accountNumber: true } }
      }
    })

    const hasMore = rows.length > limit
    const transactions = hasMore ? rows.slice(0, limit) : rows

    const formatted = transactions.map((tx: any) => ({
      id: tx.id,
      type: tx.type,
      status: tx.status,
      amount: Number(tx.amount),
      currency: tx.currency,
      createdAt: tx.createdAt,
      invoice: tx.invoice,
      bankAccount: tx.bankAccount,
    }))

    const last = transactions[transactions.length - 1]
    return NextResponse.json({
      transactions: formatted,
      nextCursor: buildNextCursor(last, hasMore),
    })
  } catch (error) {
    logger.error({ err: error }, 'Transactions GET error')
    return apiError(500, API_ERROR_CODES.INTERNAL_ERROR, 'Failed to get transactions')
  }
}
