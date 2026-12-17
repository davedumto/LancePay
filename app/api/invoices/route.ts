import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { withInvoiceNumberRetry } from '@/lib/utils'
import { sendInvoiceToClient } from '@/lib/email'
import { createInvoiceSchema } from '@/lib/validations'

export async function GET(request: NextRequest) {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 })
  }

  const invoices = await prisma.invoice.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      invoiceNumber: true,
      clientEmail: true,
      clientName: true,
      description: true,
      amount: true,
      currency: true,
      status: true,
      paymentLink: true,
      dueDate: true,
      paidAt: true,
      createdAt: true,
    },
  })

  return NextResponse.json({
    invoices: invoices.map((inv: typeof invoices[number]) => ({
      ...inv,
      amount: Number(inv.amount),
    })),
  })
}

export async function POST(request: NextRequest) {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = createInvoiceSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    )
  }
  const { clientEmail, clientName, description, amount, currency, dueDate } = parsed.data

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || `https://${request.headers.get('host')}`

  // Auto-link client if they have a LancePay account
  const clientUser = await prisma.user.findUnique({
    where: { email: clientEmail.toLowerCase() },
    select: { id: true },
  })

  // paymentLink embeds the invoice number, so both are generated inside the
  // retry callback — a P2002 collision gets a fresh number and link.
  const invoice = await withInvoiceNumberRetry((invoiceNumber) =>
    prisma.invoice.create({
      data: {
        userId: user.id,
        invoiceNumber,
        clientEmail: clientEmail.toLowerCase(),
        clientName: clientName || null,
        description,
        amount,
        currency,
        paymentLink: `${baseUrl}/pay/${invoiceNumber}`,
        dueDate: dueDate ? new Date(dueDate) : null,
        clientId: clientUser?.id || null,
      },
    }),
  )

  // Fire-and-forget — email failure must not block the API response
  sendInvoiceToClient({
    clientEmail: invoice.clientEmail,
    clientName: invoice.clientName,
    freelancerName: user.name || user.email || 'Your freelancer',
    invoiceNumber: invoice.invoiceNumber,
    amount: Number(invoice.amount),
    currency: invoice.currency,
    dueDate: invoice.dueDate ? invoice.dueDate.toLocaleDateString() : null,
    paymentLink: invoice.paymentLink,
  }).catch((err) => logError(err, { context: 'sendInvoiceToClient failed' }))

  return NextResponse.json(
    {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      paymentLink: invoice.paymentLink,
      status: invoice.status,
      amount: Number(invoice.amount),
      currency: invoice.currency,
    },
    { status: 201 },
  )
}
