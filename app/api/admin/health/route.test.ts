import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: vi.fn() } },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/authorization', () => ({ isAdmin: vi.fn() }))
vi.mock('@/lib/server-env', () => ({ getServerEnv: vi.fn() }))
vi.mock('@/lib/treasury', () => ({ getTreasuryWalletStatus: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() }, logError: vi.fn() }))

import { GET } from './route'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { isAdmin } from '@/lib/authorization'
import { getServerEnv } from '@/lib/server-env'
import { getTreasuryWalletStatus } from '@/lib/treasury'

const ADMIN_USER = { id: 'admin-1', privyId: 'privy-admin', role: 'admin', email: 'admin@example.com' }

function makeRequest(token = 'admin-token') {
  return new NextRequest('http://localhost/api/admin/health', {
    headers: { authorization: `Bearer ${token}` },
  })
}

describe('GET /api/admin/health - database connection mode', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-admin' } as any)
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ADMIN_USER as any)
    vi.mocked(isAdmin).mockReturnValue(true)
    vi.mocked(getServerEnv).mockReturnValue({ stellarNetwork: 'testnet' } as any)
    vi.mocked(getTreasuryWalletStatus).mockResolvedValue({
      configured: true,
      addressMasked: 'G...XYZ',
      equalsFundingWallet: false,
      accountExists: true,
    } as any)
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('reports a pooled DATABASE_URL and a direct DIRECT_URL with no warning', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://u:p@ep-abc.neon.tech/db'

    const response = await GET(makeRequest())
    const body = await response.json()

    expect(body.database.mode).toBe('pooled')
    expect(body.database.host).toBe('ep-abc-pooler.neon.tech')
    expect(body.database.migrationsMode).toBe('direct')
    expect(body.database.migrationsThroughPooledUrl).toBe(false)
  })

  it('flags migrationsThroughPooledUrl when DIRECT_URL is itself a pooled host', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'

    const response = await GET(makeRequest())
    const body = await response.json()

    expect(body.database.migrationsMode).toBe('pooled')
    expect(body.database.migrationsThroughPooledUrl).toBe(true)
  })

  it('never includes credentials in the reported database host', async () => {
    process.env.DATABASE_URL = 'postgresql://user:supersecret@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://user:supersecret@ep-abc.neon.tech/db'

    const response = await GET(makeRequest())
    const body = await response.json()

    expect(JSON.stringify(body)).not.toContain('supersecret')
  })

  it('reports unknown migrationsMode when DIRECT_URL is unset', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    delete process.env.DIRECT_URL

    const response = await GET(makeRequest())
    const body = await response.json()

    expect(body.database.migrationsMode).toBe('unknown')
    expect(body.database.migrationsThroughPooledUrl).toBe(false)
  })
})
