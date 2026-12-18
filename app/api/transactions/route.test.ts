import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    transaction: { findMany: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn() },
}))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { GET } from './route'
import { encodeCursor } from '@/lib/pagination'

const mockUser = { id: 'user-1', privyId: 'privy-1' }

function row(id: string, createdAt: string) {
  return {
    id,
    type: 'payment',
    status: 'completed',
    amount: 10,
    currency: 'USDC',
    createdAt: new Date(createdAt),
    invoice: null,
    bankAccount: null,
  }
}

function makeRequest(query = ''): NextRequest {
  return new NextRequest(`http://localhost/api/transactions${query}`, {
    headers: { authorization: 'Bearer token' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as any)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as any)
})

describe('GET /api/transactions pagination', () => {
  it('returns the first page with a nextCursor when more rows exist', async () => {
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([
      row('t3', '2026-01-03T00:00:00Z'),
      row('t2', '2026-01-02T00:00:00Z'),
      row('t1', '2026-01-01T00:00:00Z'), // extra row proving hasMore
    ] as any)

    const res = await GET(makeRequest('?limit=2'))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.transactions).toHaveLength(2)
    expect(json.transactions[0].id).toBe('t3')
    expect(json.nextCursor).toBeTruthy()

    const query = vi.mocked(prisma.transaction.findMany).mock.calls[0][0] as any
    expect(query.take).toBe(3) // limit + 1
    expect(query.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
    expect(query.where.OR).toBeUndefined()
  })

  it('returns the middle page using the cursor position filter', async () => {
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([
      row('t2', '2026-01-02T00:00:00Z'),
      row('t1', '2026-01-01T00:00:00Z'),
    ] as any)

    const cursor = encodeCursor(row('t3', '2026-01-03T00:00:00Z'))
    const res = await GET(makeRequest(`?limit=2&cursor=${encodeURIComponent(cursor)}`))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.transactions.map((t: any) => t.id)).toEqual(['t2', 't1'])
    expect(json.nextCursor).toBeNull() // last page

    const query = vi.mocked(prisma.transaction.findMany).mock.calls[0][0] as any
    expect(query.where.OR).toBeDefined()
    expect(query.where.OR[0].createdAt.lt).toEqual(new Date('2026-01-03T00:00:00Z'))
    expect(query.where.OR[1]).toEqual({
      createdAt: new Date('2026-01-03T00:00:00Z'),
      id: { lt: 't3' },
    })
  })

  it('returns an empty last page with null nextCursor', async () => {
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([] as any)
    const cursor = encodeCursor(row('t1', '2026-01-01T00:00:00Z'))
    const res = await GET(makeRequest(`?cursor=${encodeURIComponent(cursor)}`))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.transactions).toEqual([])
    expect(json.nextCursor).toBeNull()
  })

  it('rejects a tampered cursor with 400 INVALID_CURSOR', async () => {
    const res = await GET(makeRequest('?cursor=not-a-real-cursor'))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error.code).toBe('INVALID_CURSOR')
    expect(prisma.transaction.findMany).not.toHaveBeenCalled()
  })

  it('rejects an out-of-range limit with 400 INVALID_LIMIT', async () => {
    const res = await GET(makeRequest('?limit=500'))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error.code).toBe('INVALID_LIMIT')
  })
})
