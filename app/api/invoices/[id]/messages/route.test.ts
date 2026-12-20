import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prismaMock, verifyAuthTokenMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    invoice: { findUnique: vi.fn() },
    invoiceMessage: { findMany: vi.fn(), count: vi.fn(), create: vi.fn() },
  },
  verifyAuthTokenMock: vi.fn(),
}))

vi.mock('@/lib/db', () => ({ prisma: prismaMock }))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: verifyAuthTokenMock }))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { GET, POST } from './route'

const INVOICE_ID = 'inv-1'
const ownerUser = { id: 'user-owner', privyId: 'privy-owner', email: 'o@x.com', name: 'Owner', role: 'freelancer' }
const clientUser = { id: 'user-client', privyId: 'privy-client', email: 'c@x.com', name: 'Client', role: 'client' }
const strangerUser = { id: 'user-stranger', privyId: 'privy-stranger', email: 's@x.com', name: 'Stranger', role: 'freelancer' }

const invoice = { id: INVOICE_ID, userId: ownerUser.id, clientId: clientUser.id }

function params() {
  return { params: Promise.resolve({ id: INVOICE_ID }) }
}

function authedRequest(url: string, init?: RequestInit) {
  return new NextRequest(url, {
    ...init,
    headers: { authorization: 'Bearer token', 'content-type': 'application/json', ...init?.headers },
  })
}

function jsonRequest(body: unknown) {
  return { body: JSON.stringify(body) }
}

beforeEach(() => {
  vi.clearAllMocks()
  verifyAuthTokenMock.mockResolvedValue({ userId: 'privy-owner' })
  prismaMock.user.findUnique.mockResolvedValue(ownerUser)
  prismaMock.invoice.findUnique.mockResolvedValue(invoice)
  prismaMock.invoiceMessage.findMany.mockResolvedValue([])
  prismaMock.invoiceMessage.count.mockResolvedValue(0)
})

describe('GET /api/invoices/[id]/messages', () => {
  it('rejects unauthenticated requests', async () => {
    const res = await GET(
      new NextRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages`),
      params(),
    )
    expect(res.status).toBe(401)
  })

  it('returns messages for the invoice owner', async () => {
    prismaMock.invoiceMessage.findMany.mockResolvedValue([
      { id: 'm1', createdAt: new Date('2024-01-01') },
    ])
    prismaMock.invoiceMessage.count.mockResolvedValue(1)
    const res = await GET(
      authedRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages`),
      params(),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.messages).toHaveLength(1)
    expect(body.pagination.total).toBe(1)
    // Owner sees internal messages too.
    expect(prismaMock.invoiceMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { invoiceId: INVOICE_ID } }),
    )
  })

  it('hides internal messages from the client', async () => {
    verifyAuthTokenMock.mockResolvedValue({ userId: 'privy-client' })
    prismaMock.user.findUnique.mockResolvedValue(clientUser)
    await GET(
      authedRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages`),
      params(),
    )
    expect(prismaMock.invoiceMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { invoiceId: INVOICE_ID, isInternal: false },
      }),
    )
  })

  it('forbids unrelated users', async () => {
    verifyAuthTokenMock.mockResolvedValue({ userId: 'privy-stranger' })
    prismaMock.user.findUnique.mockResolvedValue(strangerUser)
    const res = await GET(
      authedRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages`),
      params(),
    )
    expect(res.status).toBe(403)
  })

  it('orders ascending by default and paginates', async () => {
    await GET(
      authedRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages?page=2&limit=10`),
      params(),
    )
    expect(prismaMock.invoiceMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { createdAt: 'asc' },
        skip: 10,
        take: 10,
      }),
    )
  })
})

describe('POST /api/invoices/[id]/messages', () => {
  const post = (body: unknown, user = ownerUser) => {
    prismaMock.user.findUnique.mockResolvedValue(user)
    return POST(
      authedRequest(`http://localhost/api/invoices/${INVOICE_ID}/messages`, jsonRequest(body)),
      params(),
    )
  }

  it('creates a message for the owner', async () => {
    prismaMock.invoiceMessage.create.mockResolvedValue({
      id: 'm1',
      createdAt: new Date('2024-01-01'),
    })
    const res = await post({ content: 'hello' })
    expect(res.status).toBe(201)
    expect(prismaMock.invoiceMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceId: INVOICE_ID,
          senderId: ownerUser.id,
          senderType: 'freelancer',
          isInternal: false,
        }),
      }),
    )
  })

  it('creates an internal message for the owner', async () => {
    prismaMock.invoiceMessage.create.mockResolvedValue({
      id: 'm2',
      createdAt: new Date('2024-01-01'),
    })
    const res = await post({ content: 'internal note', isInternal: true })
    expect(res.status).toBe(201)
    expect(prismaMock.invoiceMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isInternal: true }),
      }),
    )
  })

  it('rejects internal messages from the client', async () => {
    verifyAuthTokenMock.mockResolvedValue({ userId: 'privy-client' })
    const res = await post({ content: 'sneaky', isInternal: true }, clientUser)
    expect(res.status).toBe(403)
    expect(prismaMock.invoiceMessage.create).not.toHaveBeenCalled()
  })

  it('rejects invalid senderType', async () => {
    const res = await post({ content: 'hi', senderType: 'robot' })
    expect(res.status).toBe(400)
  })

  it('rejects a senderType that does not match the caller role', async () => {
    verifyAuthTokenMock.mockResolvedValue({ userId: 'privy-client' })
    const res = await post({ content: 'hi', senderType: 'freelancer' }, clientUser)
    expect(res.status).toBe(403)
  })

  it('rejects empty content', async () => {
    const res = await post({ content: '   ' })
    expect(res.status).toBe(400)
  })

  it('rejects content over the maximum length', async () => {
    const res = await post({ content: 'x'.repeat(5001) })
    expect(res.status).toBe(400)
  })
})
