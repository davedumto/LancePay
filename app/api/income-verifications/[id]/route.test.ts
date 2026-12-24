import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { DELETE } from './route'

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    incomeVerification: { findUnique: vi.fn(), delete: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'

function request(id = 'verification-1') {
  return [
    new NextRequest(`http://localhost/api/income-verifications/${id}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token' },
    }),
    { params: Promise.resolve({ id }) },
  ] as const
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as any)
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'user-1' } as any)
})

describe('DELETE /api/income-verifications/[id]', () => {
  it('returns 401 when unauthenticated', async () => {
    const req = new NextRequest('http://localhost/api/income-verifications/v1', { method: 'DELETE' })
    const response = await DELETE(req, { params: Promise.resolve({ id: 'v1' }) })
    expect(response.status).toBe(401)
  })

  it('returns 404 when the verification does not exist', async () => {
    vi.mocked(prisma.incomeVerification.findUnique).mockResolvedValue(null)
    const [req, ctx] = request()
    expect((await DELETE(req, ctx)).status).toBe(404)
  })

  it('returns 404 when the verification has already expired', async () => {
    vi.mocked(prisma.incomeVerification.findUnique).mockResolvedValue({
      id: 'verification-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() - 1000),
    } as any)
    const [req, ctx] = request()
    expect((await DELETE(req, ctx)).status).toBe(404)
    expect(prisma.incomeVerification.delete).not.toHaveBeenCalled()
  })

  it('returns 403 when the verification belongs to a different user', async () => {
    vi.mocked(prisma.incomeVerification.findUnique).mockResolvedValue({
      id: 'verification-1',
      userId: 'someone-else',
      expiresAt: new Date(Date.now() + 100_000),
    } as any)
    const [req, ctx] = request()
    expect((await DELETE(req, ctx)).status).toBe(403)
    expect(prisma.incomeVerification.delete).not.toHaveBeenCalled()
  })

  it('deletes the verification when owned and not expired', async () => {
    vi.mocked(prisma.incomeVerification.findUnique).mockResolvedValue({
      id: 'verification-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 100_000),
    } as any)
    const [req, ctx] = request()
    const response = await DELETE(req, ctx)
    expect(response.status).toBe(200)
    expect(prisma.incomeVerification.delete).toHaveBeenCalledWith({ where: { id: 'verification-1' } })
  })

  it('returns 500 on an unexpected database error', async () => {
    vi.mocked(prisma.incomeVerification.findUnique).mockRejectedValue(new Error('db down'))
    const [req, ctx] = request()
    expect((await DELETE(req, ctx)).status).toBe(500)
  })
})
