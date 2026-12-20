import { NextRequest, NextResponse } from 'next/server'
import { verifyNigerianBankAccount } from '@/lib/bank-verification'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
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

export const POST = withApiErrors(async (request: NextRequest) => {
    // Authenticate user
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    const claims = await verifyAuthToken(authToken || '')
    if (!claims) {
      throw AppError.unauthorized()
    }

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) {
      throw AppError.notFound('User not found')
    }

    // Parse request body
    const { accountNumber, bankCode } = await request.json()

    // Validate required fields
    if (!accountNumber || !bankCode) {
      throw AppError.badRequest('Account number and bank code are required')
    }

    // Validate account number format
    if (accountNumber.length !== 10 || !/^\d{10}$/.test(accountNumber)) {
      throw AppError.badRequest('Invalid account number - must be 10 digits')
    }
    const bankName = BANKS[bankCode]
    if (!bankName) {
      throw AppError.badRequest('Invalid bank code')
    }
    const verification = await verifyNigerianBankAccount(accountNumber, bankCode)

    if (!verification.valid) {
      throw new AppError(400, 'VERIFICATION_FAILED', verification.error || 'Account verification failed', undefined, {
        details: 'Please check your account number and bank code',
      })
    }
    const existingAccount = await prisma.bankAccount.findFirst({
      where: {
        userId: user.id,
        accountNumber: accountNumber,
      },
    })

    if (existingAccount) {
      throw AppError.conflict('This bank account is already added to your profile')
    }

    // Determine if this is the first account (set as default)
    const isFirst = (await prisma.bankAccount.count({ where: { userId: user.id } })) === 0
    const bankAccount = await prisma.bankAccount.create({
      data: {
        userId: user.id,
        accountNumber: verification.accountNumber!,
        accountName: verification.accountName!, 
        bankName: bankName,
        bankCode: bankCode,
        isVerified: true,
        isDefault: isFirst,
      },
    })

    return NextResponse.json(
      {
        success: true,
        message: 'Bank account verified and added successfully',
        bankAccount: {
          id: bankAccount.id,
          accountNumber: bankAccount.accountNumber,
          accountName: bankAccount.accountName,
          bankName: bankAccount.bankName,
          bankCode: bankAccount.bankCode,
          isVerified: bankAccount.isVerified,
          isDefault: bankAccount.isDefault,
        },
      },
      { status: 201 }
    )
  })