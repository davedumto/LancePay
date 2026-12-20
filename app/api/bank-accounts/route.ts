import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { verifyNigerianBankAccount } from '@/lib/bank-verification'
import { verifyTwoFactorForRequest } from '@/lib/two-factor'
import { addBankAccountSchema } from '@/lib/validations'
import { twoFactorLimiter, buildRateLimitResponse } from '@/lib/rate-limit'
import { AppError, withApiErrors } from '@/lib/app-error'

const BANKS: Record<string, string> = {
  '044': 'Access Bank',
  '063': 'Access Bank (Diamond)',
  '050': 'Ecobank Nigeria',
  '070': 'Fidelity Bank',
  '011': 'First Bank of Nigeria',
  '214': 'First City Monument Bank',
  '058': 'Guaranty Trust Bank',
  '030': 'Heritage Bank',
  '301': 'Jaiz Bank',
  '082': 'Keystone Bank',
  '526': 'Parallex Bank',
  '076': 'Polaris Bank',
  '101': 'Providus Bank',
  '221': 'Stanbic IBTC Bank',
  '068': 'Standard Chartered Bank',
  '232': 'Sterling Bank',
  '100': 'Suntrust Bank',
  '032': 'Union Bank of Nigeria',
  '033': 'United Bank For Africa',
  '215': 'Unity Bank',
  '035': 'Wema Bank',
  '057': 'Zenith Bank',
}

export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) throw AppError.unauthorized()

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) throw AppError.notFound('User not found')

  const bankAccounts = await prisma.bankAccount.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json({ bankAccounts, banks: BANKS })
})

export const POST = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) throw AppError.unauthorized()

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) throw AppError.notFound('User not found')

  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw AppError.badRequest('Invalid JSON body')
  }
  const rawCode = (body as { code?: unknown } | null)?.code
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : undefined

  // 2FA Check
  if (user.twoFactorEnabled) {
    const rateLimitResult = twoFactorLimiter.check(user.id)
    if (!rateLimitResult.allowed) {
      return buildRateLimitResponse(rateLimitResult)
    }
    if (!code) {
      throw AppError.unauthorized('2FA code required')
    }
    const twoFactor = verifyTwoFactorForRequest(user, code)
    if (!twoFactor.ok) {
      throw new AppError(twoFactor.status, 'TWO_FACTOR_FAILED', twoFactor.error)
    }
  }

  const parsed = addBankAccountSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request body',
      parsed.error.flatten().fieldErrors as Record<string, unknown>)
  }
  const { bankCode, accountNumber } = parsed.data

  const bankName = BANKS[bankCode]
  if (!bankName) {
    throw AppError.badRequest('Invalid bank code')
  }

  const verification = await verifyNigerianBankAccount(accountNumber, bankCode)

  if (!verification.valid) {
    throw new AppError(400, 'ACCOUNT_VERIFICATION_FAILED',
      verification.error || 'Account verification failed',
      { hint: 'Please verify your account number and bank are correct' })
  }

  // Check for existing account
  const existing = await prisma.bankAccount.findFirst({
    where: { userId: user.id, accountNumber },
  })

  if (existing) {
    throw AppError.conflict('This bank account is already linked to your profile')
  }

  const isFirst = (await prisma.bankAccount.count({ where: { userId: user.id } })) === 0

  const bankAccount = await prisma.bankAccount.create({
    data: {
      userId: user.id,
      bankCode,
      bankName,
      accountNumber: verification.accountNumber!,
      accountName: verification.accountName!, 
      isVerified: true,
      isDefault: isFirst,
    },
  })

  return NextResponse.json(bankAccount, { status: 201 })
})
