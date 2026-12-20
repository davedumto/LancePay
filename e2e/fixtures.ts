import { PrismaClient } from '@prisma/client'
import { Keypair } from '@stellar/stellar-sdk'
import { randomUUID } from 'node:crypto'
import { mintE2ETestToken } from '../lib/e2e-auth'

// Seed helpers for e2e specs. Uses a direct PrismaClient against
// DATABASE_URL (the same integration DB the dev server uses).

export const prisma = new PrismaClient()

export interface SeededUser {
  userId: string
  privyId: string
  email: string
  token: string
  walletAddress: string
  bankAccountId?: string
}

/**
 * Creates a fully provisioned e2e user: user row, Stellar wallet address,
 * approved KYC, cleared sanctions screening and (optionally) a bank account.
 */
export async function seedUser(options: { withBankAccount?: boolean } = {}): Promise<SeededUser> {
  const suffix = randomUUID().slice(0, 8)
  const privyId = `e2e-privy-${suffix}`
  const email = `e2e-${suffix}@example.com`
  const wallet = Keypair.random()

  const user = await prisma.user.create({
    data: {
      privyId,
      email,
      name: `E2E User ${suffix}`,
      role: 'freelancer',
    },
  })

  await prisma.wallet.create({
    data: { userId: user.id, address: wallet.publicKey() },
  })

  await prisma.kycApplication.create({
    data: { userId: user.id, status: 'approved', level: 'full', reviewedAt: new Date() },
  })

  await prisma.sanctionsScreening.create({
    data: { userId: user.id, status: 'clear', provider: 'e2e' },
  })

  let bankAccountId: string | undefined
  if (options.withBankAccount) {
    const bank = await prisma.bankAccount.create({
      data: {
        userId: user.id,
        bankName: 'E2E Bank',
        bankCode: '044',
        accountNumber: '1234567890',
        accountName: 'E2E User',
        isVerified: true,
        isDefault: true,
      },
    })
    bankAccountId = bank.id
  }

  return {
    userId: user.id,
    privyId,
    email,
    token: mintE2ETestToken(privyId),
    walletAddress: wallet.publicKey(),
    bankAccountId,
  }
}

export async function cleanupUser(userId: string) {
  await prisma.user.delete({ where: { id: userId } }).catch(() => {})
}

export async function disconnect() {
  await prisma.$disconnect()
}
