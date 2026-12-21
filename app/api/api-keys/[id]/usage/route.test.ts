import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GET } from './route'
import { NextRequest } from 'next/server'

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    apiKey: { findUnique: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/api-key-usage', () => ({
  getApiKeyUsage: vi.fn(),
}))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { getApiKeyUsage } from '@/lib/api-key-usage'

const mockUser = { id: 'user-1' }
const mockClaims = { userId: 'privy-1' }
const mockApiKey = { id: 'key-1', userId: 'user-1' }

function makeRequest(query = ''): NextRequest {
  return new NextRequest(`http://localhost/api/api-keys/key-1/usage${query}`, {
    headers: { authorization: 'Bearer valid-token' },
  })
}

function makeContext(id = 'key-1') {
  return { params: Promise.resolve({ id }) }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue(mockClaims as any)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as any)
  vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(mockApiKey as any)
  vi.mocked(getApiKeyUsage).mockResolvedValue([
    { date: '2026-01-01', requestCount: 10, errorCount: 2 },
    { date: '2026-01-02', requestCount: 5, errorCount: 0 },
  ])
})

describe('GET /api/api-keys/[id]/usage', () => {
  it('returns per-day stats and totals for the owner', async () => {
    const res = await GET(makeRequest('?from=2026-01-01&to=2026-01-02'), makeContext())
    expect(res.status).toBe(200)

    const json = await res.json()
    expect(json.days).toHaveLength(2)
    expect(json.totals).toEqual({ requestCount: 15, errorCount: 2 })
  })

  it('defaults to the last 30 days when no range is given', async () => {
    const res = await GET(makeRequest(), makeContext())
    expect(res.status).toBe(200)
    expect(getApiKeyUsage).toHaveBeenCalledTimes(1)
  })

  it('rejects an inverted date range', async () => {
    const res = await GET(makeRequest('?from=2026-02-01&to=2026-01-01'), makeContext())
    expect(res.status).toBe(400)
  })

  it('rejects a range wider than the retention window', async () => {
    const res = await GET(makeRequest('?from=2026-01-01&to=2026-06-01'), makeContext())
    expect(res.status).toBe(400)
  })

  it('returns 403 when the caller does not own the key', async () => {
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue({ id: 'key-1', userId: 'someone-else' } as any)
    const res = await GET(makeRequest(), makeContext())
    expect(res.status).toBe(403)
  })

  it('returns 404 when the key does not exist', async () => {
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(null)
    const res = await GET(makeRequest(), makeContext())
    expect(res.status).toBe(404)
  })

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(verifyAuthToken).mockResolvedValue(null as any)
    const res = await GET(makeRequest(), makeContext())
    expect(res.status).toBe(401)
  })
})
