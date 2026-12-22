import { logger, logError } from "@/lib/logger";
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { sendInvoiceCancelledEmail } from '@/lib/email'
import { logAuditEvent } from '@/lib/audit'
import { assertInvoiceTransition } from '@/lib/invoice-status'
import { daysOverdueInTimeZone, resolveUserTimeZone } from '@/lib/timezone'

export async function GET(request: Request) {
    // CRON_SECRET authorization check
    const authHeader = request.headers.get('authorization')
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    try {
        const now = new Date()
        // Coarse candidate cutoff only: the exact 90-day test below is per
        // owner, in calendar days in their time zone. A zone ahead of the
        // server can reach its 91st overdue day while the due instant is
        // still under 90 server days old, so fetch a little wider.
        const candidateCutoff = new Date(now.getTime() - 89 * 24 * 60 * 60 * 1000)

        // Fetch eligible invoices with exclusion logic in the where clause
        const eligibleInvoices = await prisma.invoice.findMany({
            where: {
                status: 'pending',
                dueDate: {
                    lt: candidateCutoff,
                },
                doNotAutoCancel: false,
                dispute: {
                    is: null,
                },
                escrowEnabled: false,
            },
            include: {
                user: true,
            },
        })

        const cancelledIds: string[] = []
        let cancelledCount = 0

        for (const invoice of eligibleInvoices) {
            // Overdue days are calendar days in the invoice owner's zone,
            // not 24-hour periods in server time.
            const ownerTimeZone = resolveUserTimeZone(invoice.user ?? {})
            const daysOverdue = invoice.dueDate
                ? daysOverdueInTimeZone(new Date(invoice.dueDate), now, ownerTimeZone)
                : 0
            if (daysOverdue <= 90) {
                continue
            }
            try {
                // Execute status update and audit log in a single atomic transaction
                await prisma.$transaction(async (tx) => {
                    assertInvoiceTransition(invoice.status, 'cancelled', 'GET /api/cron/cancel-overdue-invoices')
                    await tx.invoice.update({
                        where: { id: invoice.id },
                        data: {
                            status: 'cancelled',
                            cancelledAt: new Date(),
                            cancellationReason: 'Auto-cancelled: 90 days overdue',
                            lienActive: false,
                        },
                    })

                    // Log audit event passing the transaction client
                    await logAuditEvent(
                        invoice.id,
                        'invoice.auto_cancelled',
                        null, // system actor
                        { reason: 'Auto-cancelled: 90 days overdue' },
                        tx
                    )
                })

                // Fire-and-forget cancellation email after successful transaction commit
                try {

                    if (invoice.user?.name && invoice.user?.email) {
                        const emailSent = await sendInvoiceCancelledEmail({
                            to: invoice.user.email,
                            freelancerName: invoice.user.name,
                            invoiceNumber: invoice.invoiceNumber,
                            amount: Number(invoice.amount),
                            dueDate: invoice.dueDate!,
                            daysOverdue,
                            clientEmail: invoice.clientEmail,
                        })

                        if (!emailSent || !emailSent.success) {
                            logger.warn(`Failed to send cancellation email for invoice ${invoice.id}`)
                        }
                    }
                } catch (emailError) {
                    logger.error({ detail: emailError }, `Failed to send cancellation email for invoice ${invoice.id}:`)
                }

                cancelledIds.push(invoice.id)
                cancelledCount++
            } catch (error) {
                logError(error, { context: `Failed to automatically cancel invoice ${invoice.id}:` })
                // Transaction rollback ensures invoice remains in pending state without partial updates
            }
        }

        return NextResponse.json({
            success: true,
            cancelledCount,
            cancelledInvoiceIds: cancelledIds,
        })
    } catch (error) {
        logError(error, { context: 'Fatal error running auto-cancellation cron:' })
        return NextResponse.json(
            { error: 'Internal server error processing cron jobs' },
            { status: 500 }
        )
    }
}
