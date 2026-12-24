import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './route'

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    invoice: { findUnique: vi.fn() },
    escrowEvent: { findMany: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'

function request(id = 'invoice-1') {
  return [
    new NextRequest(`http://localhost/api/invoices/${id}/escrow-timeline`, {
      headers: { authorization: 'Bearer token' },
    }),
    { params: Promise.resolve({ id }) },
  ] as const
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as any)
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'user-1' } as any)
  vi.mocked(prisma.escrowEvent.findMany).mockResolvedValue([])
})

describe('GET /api/invoices/[id]/escrow-timeline', () => {
  it('returns 401 when unauthenticated', async () => {
    const req = new NextRequest('http://localhost/api/invoices/invoice-1/escrow-timeline')
    const response = await GET(req, { params: Promise.resolve({ id: 'invoice-1' }) })
    expect(response.status).toBe(401)
  })

  it('returns 404 when the invoice does not exist', async () => {
    vi.mocked(prisma.invoice.findUnique).mockResolvedValue(null)
    const [req, ctx] = request()
    expect((await GET(req, ctx)).status).toBe(404)
  })

  it('returns 403 for a user who is neither the owner nor the client', async () => {
    vi.mocked(prisma.invoice.findUnique).mockResolvedValue({
      id: 'invoice-1',
      userId: 'someone-else',
      clientId: 'another-user',
    } as any)
    const [req, ctx] = request()
    expect((await GET(req, ctx)).status).toBe(403)
  })

  it('allows the invoice owner', async () => {
    vi.mocked(prisma.invoice.findUnique).mockResolvedValue({
      id: 'invoice-1',
      userId: 'user-1',
      clientId: 'another-user',
    } as any)
    const [req, ctx] = request()
    expect((await GET(req, ctx)).status).toBe(200)
  })

  it('allows the paying client', async () => {
    vi.mocked(prisma.invoice.findUnique).mockResolvedValue({
      id: 'invoice-1',
      userId: 'someone-else',
      clientId: 'user-1',
    } as any)
    const [req, ctx] = request()
    expect((await GET(req, ctx)).status).toBe(200)
  })

  it('returns the timeline with ISO-formatted timestamps', async () => {
    vi.mocked(prisma.invoice.findUnique).mockResolvedValue({
      id: 'invoice-1',
      userId: 'user-1',
      clientId: 'another-user',
    } as any)
    vi.mocked(prisma.escrowEvent.findMany).mockResolvedValue([
      { id: 'e1', invoiceId: 'invoice-1', eventType: 'funded', actorType: 'client', actorEmail: 'c@test.com', notes: null, metadata: null, createdAt: new Date('2026-01-01T00:00:00Z') },
    ] as any)
    const [req, ctx] = request()
    const body = await (await GET(req, ctx)).json()
    expect(body.timeline[0].createdAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('returns 500 on an unexpected database error', async () => {
    vi.mocked(prisma.invoice.findUnique).mockRejectedValue(new Error('db down'))
    const [req, ctx] = request()
    expect((await GET(req, ctx)).status).toBe(500)
  })
})
