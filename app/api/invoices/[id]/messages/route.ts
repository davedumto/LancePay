import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { isAdmin } from '@/lib/authorization'
import { logger } from '@/lib/logger'

// GET  /api/invoices/[id]/messages — threaded messages on an invoice.
// POST /api/invoices/[id]/messages — post a message.
//
// Visible to the invoice owner (freelancer) and the paying client
// (invoice.clientId). Messages flagged isInternal are only returned to the
// owner/admin and can only be created by them.
//
// GET query params (all optional):
//   page  — 1-based page number (default: 1)
//   limit — page size 1–100 (default: 25)
//   order — 'asc' (default, chronological) or 'desc'

const DEFAULT_LIMIT = 25
const MAX_LIMIT = 100
const MAX_CONTENT_LENGTH = 5000
const ALLOWED_SENDER_TYPES = new Set(['freelancer', 'client', 'admin'])
const SENDER_TYPE_FOR_ROLE: Record<string, string> = {
  owner: 'freelancer',
  client: 'client',
  admin: 'admin',
}

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (!authToken) return null
  const claims = await verifyAuthToken(authToken)
  if (!claims) return null
  return prisma.user.findUnique({ where: { privyId: claims.userId } })
}

function parsePage(raw: string | null): number {
  if (!raw) return 1
  const n = parseInt(raw, 10)
  return Number.isFinite(n) && n >= 1 ? n : 1
}

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_LIMIT
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT
  return Math.min(n, MAX_LIMIT)
}

function parseOrder(raw: string | null): 'asc' | 'desc' {
  return raw === 'desc' ? 'desc' : 'asc'
}

const MESSAGE_SELECT = {
  id: true,
  invoiceId: true,
  senderId: true,
  senderType: true,
  senderName: true,
  content: true,
  attachmentUrl: true,
  isInternal: true,
  createdAt: true,
} as const

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: invoiceId } = await params
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!invoiceId || !invoiceId.trim()) {
      return NextResponse.json({ error: 'Invoice ID is required' }, { status: 400 })
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, userId: true, clientId: true },
    })
    if (!invoice) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    const isOwner = invoice.userId === user.id
    const isClient = invoice.clientId === user.id
    const isInvoiceAdmin = isAdmin(user)

    if (!isOwner && !isClient && !isInvoiceAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const page = parsePage(searchParams.get('page'))
    const limit = parseLimit(searchParams.get('limit'))
    const order = parseOrder(searchParams.get('order'))

    // Internal notes are excluded from the client-facing view of the thread.
    const where = {
      invoiceId,
      ...(isOwner || isInvoiceAdmin ? {} : { isInternal: false }),
    }

    const [messages, total] = await Promise.all([
      prisma.invoiceMessage.findMany({
        where,
        orderBy: { createdAt: order },
        skip: (page - 1) * limit,
        take: limit,
        select: MESSAGE_SELECT,
      }),
      prisma.invoiceMessage.count({ where }),
    ])

    return NextResponse.json({
      messages: messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/invoices/[id]/messages error')
    return NextResponse.json({ error: 'Failed to fetch invoice messages' }, { status: 500 })
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: invoiceId } = await params
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!invoiceId || !invoiceId.trim()) {
      return NextResponse.json({ error: 'Invoice ID is required' }, { status: 400 })
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, userId: true, clientId: true },
    })
    if (!invoice) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    const isOwner = invoice.userId === user.id
    const isClient = invoice.clientId === user.id
    const isInvoiceAdmin = isAdmin(user)

    if (!isOwner && !isClient && !isInvoiceAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const payload = (body ?? {}) as Record<string, unknown>
    const { content, senderType: rawSenderType, senderName, isInternal, attachmentUrl } =
      payload

    if (typeof content !== 'string' || content.trim().length === 0) {
      return NextResponse.json(
        { error: 'Content is required and must be a non-empty string' },
        { status: 400 },
      )
    }

    if (content.length > MAX_CONTENT_LENGTH) {
      return NextResponse.json(
        { error: `Content exceeds maximum length of ${MAX_CONTENT_LENGTH} characters` },
        { status: 400 },
      )
    }

    // Resolve senderType: an explicit value must be in the allowed set;
    // otherwise derive it from the caller's relationship to the invoice.
    let senderType: string
    if (rawSenderType !== undefined && rawSenderType !== null) {
      if (typeof rawSenderType !== 'string' || !ALLOWED_SENDER_TYPES.has(rawSenderType)) {
        return NextResponse.json(
          {
            error: `senderType must be one of: ${Array.from(ALLOWED_SENDER_TYPES).join(', ')}`,
          },
          { status: 400 },
        )
      }
      senderType = rawSenderType
    } else if (isInvoiceAdmin && !isOwner && !isClient) {
      senderType = SENDER_TYPE_FOR_ROLE.admin
    } else if (isOwner && !isClient) {
      senderType = SENDER_TYPE_FOR_ROLE.owner
    } else if (isClient && !isOwner) {
      senderType = SENDER_TYPE_FOR_ROLE.client
    } else {
      // Both owner and client: default to the owner's side.
      senderType = SENDER_TYPE_FOR_ROLE.owner
    }

    // Role consistency: a non-admin caller can only speak as their own side.
    if (!isInvoiceAdmin) {
      const allowedForCaller = new Set<string>()
      if (isOwner) allowedForCaller.add(SENDER_TYPE_FOR_ROLE.owner)
      if (isClient) allowedForCaller.add(SENDER_TYPE_FOR_ROLE.client)
      if (!allowedForCaller.has(senderType)) {
        return NextResponse.json(
          { error: `senderType '${senderType}' does not match your role on this invoice` },
          { status: 403 },
        )
      }
    }

    // The sender is always the authenticated user; senderId is therefore
    // always populated for account-backed sender types. A 'client' sender may
    // represent an external payer without an account, in which case the
    // display name carries the identity instead.
    const resolvedSenderId = user.id
    const resolvedSenderName =
      typeof senderName === 'string' && senderName.trim()
        ? senderName.trim()
        : user.name || user.email || 'Unknown'

    const wantsInternal = isInternal === true
    if (wantsInternal && !isOwner && !isInvoiceAdmin) {
      return NextResponse.json(
        { error: 'Only the invoice owner can post internal messages' },
        { status: 403 },
      )
    }

    if (attachmentUrl !== undefined && attachmentUrl !== null && typeof attachmentUrl !== 'string') {
      return NextResponse.json({ error: 'attachmentUrl must be a string' }, { status: 400 })
    }

    const message = await prisma.invoiceMessage.create({
      data: {
        invoiceId,
        senderId: resolvedSenderId,
        senderType,
        senderName: resolvedSenderName,
        content: content.trim(),
        attachmentUrl: (attachmentUrl as string | undefined) || null,
        isInternal: wantsInternal,
      },
      select: MESSAGE_SELECT,
    })

    return NextResponse.json(
      { message: { ...message, createdAt: message.createdAt.toISOString() } },
      { status: 201 },
    )
  } catch (error) {
    logger.error({ err: error }, 'POST /api/invoices/[id]/messages error')
    return NextResponse.json({ error: 'Failed to post invoice message' }, { status: 500 })
  }
}
