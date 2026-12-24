import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { withInvoiceNumberRetry } from '@/lib/utils'
import { sendInvoiceToClient } from '@/lib/email'
import { createInvoiceSchema } from '@/lib/validations'
import { AppError, withApiErrors } from '@/lib/app-error'
import { dueDateForUser } from '@/lib/timezone'

export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    throw AppError.notFound('User not found')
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
})

export const POST = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    throw AppError.notFound('User not found')
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw AppError.badRequest('Invalid JSON body')
  }

  const parsed = createInvoiceSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request body',
      parsed.error.flatten().fieldErrors as Record<string, unknown>)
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
        // End of the due day in the owner's time zone, not server midnight.
        dueDate: dueDate ? dueDateForUser(dueDate, user) : null,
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
})
