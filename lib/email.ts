import { Resend } from 'resend'
import { logger, logError } from '@/lib/logger'

type EmailResult =
  | { success: true; id?: string }
  | { success: false; reason: 'not_configured' | 'provider_error' | 'development'; error?: unknown }

let cachedResend: Resend | null = null

function getResend(apiKey: string): Resend {
  if (!cachedResend) cachedResend = new Resend(apiKey)
  return cachedResend
}

// Centralized sender identity (server-only).
// Must be a verified sender in Resend (domain or single sender).
function getResendFrom(): string {
  return process.env.RESEND_FROM || ''
}

interface PaymentEmailParams {
  to: string
  freelancerName: string
  clientName: string
  invoiceNumber: string
  amount: number
  currency: string
}

async function sendRawEmail(params: {
  to: string
  subject: string
  html: string
}): Promise<{ success: boolean }> {
  const apiKey = process.env.RESEND_API_KEY
  const from = getResendFrom()
  const isProduction = process.env.NODE_ENV === 'production'

  if (!apiKey || !from) {
    if (isProduction) {
      logger.error('Resend is not configured; refusing to send email in production')
      return { success: false }
    }
    logger.warn({ to: params.to, subject: params.subject }, 'Resend not configured; logging rendered email')
    logger.info(params.html)
    return { success: false }
  }

  try {
    const { error } = await getResend(apiKey).emails.send({
      from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    })
    if (error) logError(error, { context: 'Email error:' })
    return { success: !error }
  } catch (error) {
    logError(error, { context: 'Email send failed:' })
    return { success: false }
  }
}

export async function sendPaymentReceivedEmail(params: PaymentEmailParams) {
  const { to, freelancerName, clientName, invoiceNumber, amount, currency } = params

  return sendRawEmail({
    to,
    subject: `Payment Received - ${invoiceNumber}`,
    html: `
        <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
          <h2 style="color: #111;">Hey ${escapeHtml(freelancerName)}!</h2>
          <p>You received a payment for invoice <strong>${escapeHtml(invoiceNumber)}</strong>.</p>
          <div style="background:#ECFDF5;border:1px solid #A7F3D0;color:#065F46;padding:24px;border-radius:12px;text-align:center;margin:20px 0;">
            <div style="font-size: 32px; font-weight: bold;">$${amount.toFixed(2)}</div>
            <div>${escapeHtml(currency)}</div>
          </div>
          <p style="color: #666;">From: ${escapeHtml(clientName)}</p>
          <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
        </div>
      `,
  })
}

interface AdminAlertParams {
  subject: string
  message: string
  severity?: 'warning' | 'critical'
  context?: Record<string, unknown>
  actionRequired?: string
}

export async function sendAdminAlertEmail(params: AdminAlertParams) {
  const to = process.env.ADMIN_ALERT_EMAIL
  if (!to) {
    logger.warn({
      subject: params.subject,
    }, 'ADMIN_ALERT_EMAIL not configured; admin alert email skipped')
    return { success: false, skipped: true as const }
  }

  const severity = params.severity || 'warning'
  const severityLabel = severity === 'critical' ? 'CRITICAL' : 'WARNING'

  const severityBg = severity === 'critical' ? '#FEF2F2' : '#FFFBEB'
  const severityBorder = severity === 'critical' ? '#FCA5A5' : '#FCD34D'
  const severityText = severity === 'critical' ? '#991B1B' : '#92400E'

  try {
    const contextHtml = params.context
      ? `
        <div style="margin-top:16px;">
          <strong style="color:#111;">Context:</strong>
          <pre style="background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto;font-size:12px;">${escapeHtml(
        JSON.stringify(params.context, null, 2)
      )}</pre>
        </div>
      `
      : ''

    const actionHtml = params.actionRequired
      ? `
        <div style="background:${severityBg};border-left:4px solid ${severityBorder};padding:12px;margin:16px 0;border-radius:4px;">
          <strong style="color:${severityText};">Action Required:</strong>
          <p style="color:${severityText};margin:4px 0 0 0;">${escapeHtml(params.actionRequired)}</p>
        </div>
      `
      : ''

    return await sendRawEmail({
      to,
      subject: `[LancePay ${severityLabel}] ${params.subject}`,
      html: `
        <div style="font-family: system-ui, sans-serif; max-width: 680px; margin: 0 auto; padding: 24px;">
          <div style="margin-bottom:14px;">
            <span style="display:inline-block;background:${severityBg};border:1px solid ${severityBorder};color:${severityText};padding:6px 12px;border-radius:8px;font-size:12px;line-height:1;font-weight:700;letter-spacing:0.3px;">
              ${severityLabel}
            </span>
          </div>
          
          <h2 style="color:#111;margin:0 0 12px 0;">${escapeHtml(params.subject)}</h2>
          <p style="color:#333;line-height:1.5;">${escapeHtml(params.message)}</p>
          ${actionHtml}
          ${contextHtml}
          <p style="color:#666;font-size:12px;margin-top:24px;border-top:1px solid #e5e7eb;padding-top:12px;">
            Automated alert from LancePay operations
          </p>
        </div>
      `,
    })
  } catch (error) {
    logger.error({
      error: error instanceof Error ? error.message : 'Unknown error',
    }, 'Admin alert email threw')
    return { success: false }
  }
}

/**
 * Basic HTML entity escaping for dynamic fields rendered into the email template.
 * Prevents unintended HTML interpretation and reduces injection risk in operational emails.
 */
function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}


export async function sendEmail(params: { to: string; subject: string; template?: string; html?: string }): Promise<EmailResult> {
  const { to, subject, template, html } = params
  const htmlContent = html || template || ''

  const apiKey = process.env.RESEND_API_KEY
  const from = getResendFrom()
  const isProduction = process.env.NODE_ENV === 'production'

  if (!apiKey || !from) {
    if (isProduction) {
      const missing = [
        !apiKey && 'RESEND_API_KEY',
        !from && 'RESEND_FROM',
      ].filter(Boolean) as string[]
      logger.error({ missing }, 'Resend is not configured; refusing to send email in production')
      return { success: false, reason: 'not_configured' }
    }

    logger.warn({ to, subject }, 'Resend is not configured; logging rendered email instead of sending')
    logger.info(htmlContent)
    return { success: false, reason: 'development' }
  }

  try {
    const { data, error } = await getResend(apiKey).emails.send({
      from,
      to: [to],
      subject,
      html: htmlContent,
    })

    if (error) {
      logger.error({ err: error }, 'Email error')
      return { success: false, reason: 'provider_error', error }
    }
    return { success: true, id: data?.id }
  } catch (error) {
    logger.error({ err: error }, 'Email send failed')
    return { success: false, reason: 'provider_error', error }
  }
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function sendInvoiceToClient(params: {
  clientEmail: string
  clientName: string | null
  freelancerName: string
  invoiceNumber: string
  amount: number
  currency: string
  dueDate: string | null
  paymentLink: string
}) {
  if (!EMAIL_REGEX.test(params.clientEmail)) {
    logger.warn('sendInvoiceToClient: invalid clientEmail, skipping', params.clientEmail)
    return { success: false, skipped: true as const }
  }

  const { clientEmail, clientName, freelancerName, invoiceNumber, amount, currency, dueDate, paymentLink } = params
  const dueDateRow = dueDate
    ? `<p style="color:#555;margin:4px 0;"><strong>Due:</strong> ${escapeHtml(dueDate)}</p>`
    : ''

  return sendEmail({
    to: clientEmail,
    subject: `Invoice from ${freelancerName} — ${invoiceNumber}`,
    html: `
      <div style="font-family:system-ui,sans-serif;max-width:500px;margin:0 auto;padding:24px;">
        <h2 style="color:#111;">You have a new invoice</h2>
        <p style="color:#333;">Hi ${escapeHtml(clientName || 'there')},</p>
        <p style="color:#333;"><strong>${escapeHtml(freelancerName)}</strong> has sent you an invoice.</p>
        <div style="background:#F9FAFB;border:1px solid #E5E7EB;padding:20px;border-radius:12px;margin:20px 0;">
          <p style="color:#555;margin:4px 0;"><strong>Invoice:</strong> ${escapeHtml(invoiceNumber)}</p>
          <p style="color:#555;margin:4px 0;"><strong>Amount:</strong> ${escapeHtml(currency)} ${amount.toFixed(2)}</p>
          ${dueDateRow}
        </div>
        <a href="${escapeHtml(paymentLink)}" style="display:inline-block;background:#10b981;color:white;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">Pay Now</a>
        <p style="color:#999;font-size:12px;margin-top:24px;">LancePay — Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Invoice created email
export async function sendInvoiceCreatedEmail(params: {
  to: string
  clientName?: string
  freelancerName?: string
  invoiceNumber: string
  description?: string
  amount: number
  currency: string
  paymentLink: string
  dueDate?: Date | null
}) {
  const dueDateStr = params.dueDate ? new Date(params.dueDate).toLocaleDateString() : null
  return sendEmail({
    to: params.to,
    subject: `Invoice ${params.invoiceNumber} from LancePay`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Invoice ${escapeHtml(params.invoiceNumber)}</h2>
        <p>Hi ${escapeHtml(params.clientName || 'there')},</p>
        <p>You have received an invoice for <strong>$${params.amount.toFixed(2)} ${escapeHtml(params.currency)}</strong>.</p>
        ${params.description ? `<p><strong>Description:</strong> ${escapeHtml(params.description)}</p>` : ''}
        ${dueDateStr ? `<p><strong>Due Date:</strong> ${escapeHtml(dueDateStr)}</p>` : ''}
        <a href="${escapeHtml(params.paymentLink)}" style="display: inline-block; background: #10b981; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none;">Pay Now</a>
        <p style="color: #666; font-size: 12px; margin-top: 20px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}


// Escrow released email
export async function sendEscrowReleasedEmail(params: {
  to: string
  freelancerName?: string
  invoiceNumber: string
  amount?: number
  clientEmail?: string
  notes?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `✅ Escrow Released - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Escrow Released! 🎉</h2>
        <p>Hi ${escapeHtml(params.freelancerName || 'there')},</p>
        <p>The escrow for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong> has been released.</p>
        ${params.amount ? `
        <div style="background: #10b981; color: white; padding: 24px; border-radius: 12px; text-align: center; margin: 20px 0;">
          <div style="font-size: 32px; font-weight: bold;">$${params.amount.toFixed(2)}</div>
          <div>USDC</div>
        </div>` : ''}
        ${params.clientEmail ? `<p><strong>Released by:</strong> ${escapeHtml(params.clientEmail)}</p>` : ''}
        ${params.notes ? `<p><strong>Notes:</strong> ${escapeHtml(params.notes)}</p>` : ''}
        <p style="color: #666; font-size: 12px; margin-top: 20px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}


// Escrow disputed email
export async function sendEscrowDisputedEmail(params: {
  to: string
  name?: string
  invoiceNumber: string
  reason: string
  clientEmail?: string
  requestedAction?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `⚠️ Escrow Disputed - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Escrow Dispute Filed</h2>
        <p>Hi ${escapeHtml(params.name || 'there')},</p>
        <p>A dispute has been filed for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>
        ${params.clientEmail ? `<p><strong>Client:</strong> ${escapeHtml(params.clientEmail)}</p>` : ''}
        <p><strong>Reason:</strong> ${escapeHtml(params.reason)}</p>
        ${params.requestedAction ? `<p><strong>Requested action:</strong> ${escapeHtml(params.requestedAction)}</p>` : ''}
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Dispute created email
export async function sendDisputeCreatedEmail(params: {
  to: string
  name: string
  invoiceNumber: string
  reason: string
}) {
  return sendEscrowDisputedEmail(params)
}

export async function sendDisputeResolvedEmail(params: {
  to: string
  name?: string
  invoiceNumber: string
  resolution: string
  action?: string
  refundAmount?: number
  currency?: string
}) {
  const refundText = params.action === 'refund_partial' && params.refundAmount
    ? `<p><strong>Refund Amount:</strong> $${params.refundAmount.toFixed(2)} ${params.currency || 'USD'}</p>`
    : ''

  return sendEmail({
    to: params.to,
    subject: `✅ Dispute Resolved - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Dispute Resolved</h2>
        <p>Hi ${escapeHtml(params.name || 'there')},</p>
        <p>The dispute for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong> has been resolved.</p>
        <p><strong>Resolution:</strong> ${escapeHtml(params.resolution)}</p>
        ${params.action ? `<p><strong>Action:</strong> ${escapeHtml(params.action)}</p>` : ''}
        ${refundText}
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Dispute responded email
export async function sendDisputeRespondedEmail(params: {
  to: string
  name: string
  invoiceNumber: string
  response: string
}) {
  return sendEmail({
    to: params.to,
    subject: `💬 Dispute Response - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Dispute Response</h2>
        <p>Hi ${escapeHtml(params.name)},</p>
        <p>A response has been made to the dispute for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>
        <p><strong>Response:</strong> ${escapeHtml(params.response)}</p>
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Dispute initiated email
export async function sendDisputeInitiatedEmail(params: {
  to: string
  name?: string
  invoiceNumber: string
  reason: string
  initiatedBy?: string
  requestedAction?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `⚠️ Dispute Filed - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Dispute Filed</h2>
        <p>Hi ${escapeHtml(params.name || 'there')},</p>
        <p>A dispute has been filed for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>
        ${params.initiatedBy ? `<p><strong>Filed by:</strong> ${escapeHtml(params.initiatedBy)}</p>` : ''}
        <p><strong>Reason:</strong> ${escapeHtml(params.reason)}</p>
        ${params.requestedAction ? `<p><strong>Requested action:</strong> ${escapeHtml(params.requestedAction)}</p>` : ''}
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Dispute message email
export async function sendDisputeMessageEmail(params: {
  to: string
  name?: string
  invoiceNumber: string
  message: string
  senderType?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `💬 New Dispute Message - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>New Dispute Message</h2>
        <p>Hi ${escapeHtml(params.name || 'there')},</p>
        <p>A new message has been posted to the dispute for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>
        ${params.senderType ? `<p><strong>From:</strong> ${escapeHtml(params.senderType)}</p>` : ''}
        <div style="background: #f3f4f6; padding: 16px; border-radius: 8px; margin: 16px 0;">
          <p style="margin: 0;">${escapeHtml(params.message)}</p>
        </div>
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Invoice chat message email
export async function sendInvoiceMessageEmail(params: {
  to: string
  name?: string
  invoiceNumber: string
  message: string
  senderName: string
}) {
  return sendEmail({
    to: params.to,
    subject: `💬 New Message on Invoice ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>New Message</h2>
        <p>Hi ${escapeHtml(params.name || 'there')},</p>
        <p>You have a new message on invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>
        <p><strong>From:</strong> ${escapeHtml(params.senderName)}</p>
        <div style="background: #f3f4f6; padding: 16px; border-radius: 8px; margin: 16px 0;">
          <p style="margin: 0;">${escapeHtml(params.message)}</p>
        </div>
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Manual payment notification - freelancer receives when client submits receipt
export async function sendManualPaymentNotification(params: {
  to: string
  freelancerName: string
  invoiceNumber: string
  clientName: string
  amountPaid: number
  currency: string
  notes?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `🔔 Payment Proof Received - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2>Payment Proof Received</h2>
        <p>Hi ${escapeHtml(params.freelancerName)},</p>
        <p>A client has submitted proof of bank transfer payment for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong>.</p>

        <div style="background: #F3F4F6; padding: 20px; border-radius: 12px; margin: 20px 0;">
          <p style="margin: 5px 0;"><strong>Client:</strong> ${escapeHtml(params.clientName)}</p>
          <p style="margin: 5px 0;"><strong>Amount:</strong> ${escapeHtml(params.currency)} ${params.amountPaid.toLocaleString()}</p>
          ${params.notes ? `<p style="margin: 5px 0;"><strong>Notes:</strong> ${escapeHtml(params.notes)}</p>` : ''}
        </div>

        <p><strong>Action Required:</strong> Please review the payment receipt and confirm or reject it from your dashboard.</p>

        <p style="color: #666; font-size: 12px; margin-top: 20px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Manual payment verified - client receives confirmation
export async function sendManualPaymentVerifiedEmail(params: {
  to: string
  clientName: string
  invoiceNumber: string
  amountPaid: number
  currency: string
}) {
  return sendEmail({
    to: params.to,
    subject: `✅ Payment Confirmed - ${params.invoiceNumber}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #10B981;">Payment Confirmed! ✅</h2>
        <p>Hi ${escapeHtml(params.clientName)},</p>
        <p>Great news! Your bank transfer payment for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong> has been verified.</p>

        <div style="background: #ECFDF5; border: 1px solid #A7F3D0; padding: 20px; border-radius: 12px; margin: 20px 0;">
          <p style="margin: 5px 0; color: #065F46;"><strong>Amount Paid:</strong> ${escapeHtml(params.currency)} ${params.amountPaid.toLocaleString()}</p>
          <p style="margin: 5px 0; color: #065F46;"><strong>Status:</strong> Verified & Credited</p>
        </div>

        <p>The freelancer has received the payment in USDC on the Stellar network.</p>

        <p style="color: #666; font-size: 12px; margin-top: 20px;">Thank you for using LancePay!</p>
      </div>
    `,
  })
}

// Internal transfer received - recipient receives notification of USDC transfer
export async function sendTransferReceivedEmail(params: {
  to: string
  recipientName: string
  senderName: string
  amount: number
  currency: string
  memo?: string
}) {
  return sendEmail({
    to: params.to,
    subject: `💸 You received ${params.currency} ${params.amount.toFixed(2)} from ${params.senderName}`,
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #10B981;">Transfer Received! 💸</h2>
        <p>Hi ${escapeHtml(params.recipientName)},</p>
        <p>Great news! You've received a transfer from <strong>${escapeHtml(params.senderName)}</strong>.</p>

        <div style="background: #ECFDF5; border: 1px solid #A7F3D0; padding: 24px; border-radius: 12px; text-align: center; margin: 20px 0;">
          <div style="font-size: 32px; font-weight: bold; color: #065F46;">$${params.amount.toFixed(2)}</div>
          <div style="color: #065F46;">${escapeHtml(params.currency)}</div>
        </div>
        
        ${params.memo ? `<p><strong>Memo:</strong> ${escapeHtml(params.memo)}</p>` : ''}

        <p>The funds are now available in your LancePay wallet.</p>

        <p style="color: #666; font-size: 12px; margin-top: 20px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}

// Webhook disabled notification
export async function sendWebhookDisabledEmail(params: {
  to: string
  userName: string
  webhookUrl: string
  lastError: string
  autoDisabled?: boolean
}) {
  const autoDisabled = params.autoDisabled ?? true

  return sendEmail({
    to: params.to,
    subject: autoDisabled
      ? 'Webhook Disabled - Consecutive Delivery Failures'
      : 'Webhook Delivery Failed Permanently',
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #111;">Webhook Delivery Alert</h2>
        <p>Hi ${escapeHtml(params.userName)},</p>
        <p>
          ${autoDisabled
            ? 'Your webhook endpoint has been automatically disabled after 10 consecutive delivery failures.'
            : 'A webhook delivery has permanently failed after all retry attempts were exhausted.'}
        </p>

        <div style="background: #FEF2F2; border: 1px solid #FCA5A5; color: #991B1B; padding: 20px; border-radius: 12px; margin: 20px 0;">
          <p style="margin: 5px 0;"><strong>Endpoint:</strong> ${escapeHtml(params.webhookUrl)}</p>
          <p style="margin: 5px 0;"><strong>Last Error:</strong> ${escapeHtml(params.lastError)}</p>
        </div>

        <p><strong>What to do:</strong></p>
        <ul style="color: #333; line-height: 1.8;">
          <li>Verify your webhook endpoint is accessible and returning 2xx status codes</li>
          <li>Check your server logs for errors</li>
          <li>${autoDisabled ? 'Once fixed, re-enable the webhook from your LancePay dashboard' : 'You can manually retry from your LancePay webhook delivery logs'}</li>
        </ul>

        <p style="color: #666; font-size: 12px; margin-top: 20px;">
          LancePay - Get paid globally, withdraw locally
        </p>
      </div>
    `,
  })
}

// Invoice auto-cancelled email
export async function sendInvoiceCancelledEmail(params: {
  to: string
  freelancerName: string
  invoiceNumber: string
  amount: number
  dueDate: Date
  daysOverdue: number
  clientEmail: string
}) {
  const { to, freelancerName, invoiceNumber, amount, dueDate, daysOverdue, clientEmail } = params
  return sendEmail({
    to,
    subject: `Invoice Auto-Cancelled - ${invoiceNumber}`,
    html: `
        <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
          <h2 style="color: #111;">Hey ${escapeHtml(freelancerName)},</h2>
          <p>Your invoice <strong>${escapeHtml(invoiceNumber)}</strong> has been automatically cancelled because it has been overdue for <strong>${daysOverdue} days</strong>.</p>
          <div style="background:#FEF2F2;border:1px solid #FECACA;color:#991B1B;padding:24px;border-radius:12px;text-align:center;margin:20px 0;">
            <div style="font-size: 32px; font-weight: bold;">$${amount.toFixed(2)}</div>
            <div style="margin-top: 8px;">Due: ${dueDate.toLocaleDateString()}</div>
          </div>
          <p style="color: #666;">Client: ${escapeHtml(clientEmail)}</p>
          <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
        </div>
      `,
  })
}

export async function sendAccountDeletionScheduledEmail(params: {
  to: string
  name: string
  scheduledAt: Date
}) {
  return sendEmail({
    to: params.to,
    subject: 'Your LancePay account deletion is scheduled',
    html: `
      <div style="font-family: system-ui, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #111;">Hey ${escapeHtml(params.name)},</h2>
        <p>We received a request to delete your LancePay account. It will be deleted on <strong>${params.scheduledAt.toUTCString()}</strong>.</p>
        <p>Until then you can sign in to export your invoices, transactions and other records, or cancel the deletion if you change your mind.</p>
        <p style="color: #666; font-size: 12px;">LancePay - Get paid globally, withdraw locally</p>
      </div>
    `,
  })
}
