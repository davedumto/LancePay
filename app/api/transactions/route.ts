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
