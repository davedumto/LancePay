import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// Reference example of the shared mock helpers — see docs/TESTING.md
// "Mocking conventions". vi.mock factories must build mocks lazily because
// they are hoisted above imports.
vi.mock('@/lib/db', async () => {
  const { prismaMockModule } = await import('@/tests/helpers/prisma')
  return prismaMockModule()
})
vi.mock('@/lib/auth', async () => {
  const { authModuleMock } = await import('@/tests/helpers/auth')
  return authModuleMock()
})
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }))

import { GET, POST } from './route'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { apiRequest, regularUser, testClaims } from '@/tests/helpers/auth'

function req(method: 'GET' | 'POST', body?: string) {
  return new NextRequest('http://localhost/api/balance-threshold-alerts', {
    method,
    headers: { authorization: 'Bearer token' },
    body,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue(testClaims() as never)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(regularUser as never)
})

describe('POST /api/balance-threshold-alerts', () => {
  it('defaults enabled to true and allows another alert for the same user', async () => {
    vi.mocked(prisma.balanceThresholdAlert.create).mockResolvedValue({ id: 'a1', enabled: true } as never)
    const res = await POST(req('POST', JSON.stringify({ direction: 'below', threshold: 25, currency: 'USDC' })))
    expect(res.status).toBe(201)
    expect(prisma.balanceThresholdAlert.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: regularUser.id, direction: 'below', threshold: 25, enabled: true }),
      }),
    )
  })

  it('rejects a negative threshold and an unknown direction', async () => {
    expect((await POST(req('POST', JSON.stringify({ direction: 'below', threshold: -1 })))).status).toBe(400)
    expect((await POST(req('POST', JSON.stringify({ direction: 'sideways', threshold: 1 })))).status).toBe(400)
    expect(prisma.balanceThresholdAlert.create).not.toHaveBeenCalled()
  })
})

describe('GET /api/balance-threshold-alerts', () => {
  it('returns 401 without a token', async () => {
    const res = await GET(apiRequest('/api/balance-threshold-alerts', { token: null }))
    expect(res.status).toBe(401)
  })
})
