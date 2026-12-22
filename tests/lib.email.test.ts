import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send }
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: mocks.loggerError,
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
  },
  logError: mocks.logError,
}))

import {
  sendAccountDeletionScheduledEmail,
  sendAdminAlertEmail,
  sendDisputeCreatedEmail,
  sendDisputeInitiatedEmail,
  sendDisputeMessageEmail,
  sendDisputeResolvedEmail,
  sendDisputeRespondedEmail,
  sendEmail,
  sendEscrowDisputedEmail,
  sendEscrowReleasedEmail,
  sendInvoiceCancelledEmail,
  sendInvoiceCreatedEmail,
  sendInvoiceMessageEmail,
  sendInvoiceToClient,
  sendManualPaymentNotification,
  sendManualPaymentVerifiedEmail,
  sendPaymentReceivedEmail,
  sendTransferReceivedEmail,
  sendWebhookDisabledEmail,
} from '@/lib/email'

const params = { to: 'user@example.com', subject: 'Test email', html: '<p>Hello</p>' }

describe('sendEmail configuration', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'production'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'LancePay <verified@example.com>'
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('sends through Resend when production credentials are configured', async () => {
    mocks.send.mockResolvedValue({ data: { id: 'email_1' }, error: null })

    await expect(sendEmail(params)).resolves.toEqual({ success: true, id: 'email_1' })
    expect(mocks.send).toHaveBeenCalledWith({
      from: 'LancePay <verified@example.com>',
      to: [params.to],
      subject: params.subject,
      html: params.html,
    })
  })

  it('fails fast and logs a clear error when production credentials are missing', async () => {
    delete process.env.RESEND_API_KEY
    delete process.env.RESEND_FROM

    await expect(sendEmail(params)).resolves.toEqual({ success: false, reason: 'not_configured' })
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { missing: ['RESEND_API_KEY', 'RESEND_FROM'] },
      'Resend is not configured; refusing to send email in production'
    )
  })

  it('logs the rendered email instead of calling Resend in development', async () => {
    process.env.NODE_ENV = 'development'
    delete process.env.RESEND_API_KEY

    await expect(sendEmail(params)).resolves.toEqual({ success: false, reason: 'development' })
    expect(mocks.loggerInfo).toHaveBeenCalledWith(params.html)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('returns a provider failure result when Resend rejects the send', async () => {
    const providerError = new Error('Resend unavailable')
    mocks.send.mockRejectedValue(providerError)

    await expect(sendEmail(params)).resolves.toEqual({
      success: false,
      reason: 'provider_error',
      error: providerError,
    })
    expect(mocks.loggerError).toHaveBeenCalled()
  })

  it('returns a provider failure result when Resend responds with an error', async () => {
    const providerError = { name: 'validation_error', message: 'Invalid recipient' }
    mocks.send.mockResolvedValue({ data: null, error: providerError })

    await expect(sendEmail(params)).resolves.toEqual({
      success: false,
      reason: 'provider_error',
      error: providerError,
    })
  })
})

describe('email template snapshots', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'production'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'LancePay <verified@example.com>'
    process.env.ADMIN_ALERT_EMAIL = 'ops@example.com'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.lancepay.example'
    mocks.send.mockResolvedValue({ data: { id: 'email_1' }, error: null })
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  async function lastSentHtml(): Promise<string> {
    expect(mocks.send).toHaveBeenCalled()
    const call = mocks.send.mock.calls.at(-1)![0] as { html: string }
    return call.html
  }

  const invoiceNumber = 'INV-2026-0042'

  it('sendPaymentReceivedEmail', async () => {
    await sendPaymentReceivedEmail({
      to: 'freelancer@example.com',
      freelancerName: 'Ada Lovelace',
      clientName: 'Grace Hopper',
      invoiceNumber,
      amount: 1250.5,
      currency: 'USDC',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendAdminAlertEmail', async () => {
    await sendAdminAlertEmail({
      subject: 'Webhook failures',
      message: 'MoonPay webhook failing',
      severity: 'critical',
      context: { endpoint: '/api/webhooks/moonpay', failures: 10 },
      actionRequired: 'Check provider dashboard',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendInvoiceToClient', async () => {
    await sendInvoiceToClient({
      clientEmail: 'client@example.com',
      clientName: 'Grace Hopper',
      freelancerName: 'Ada Lovelace',
      invoiceNumber,
      amount: 1250.5,
      currency: 'USDC',
      dueDate: '2026-12-01',
      paymentLink: 'https://app.lancepay.example/pay/inv_123',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendInvoiceCreatedEmail', async () => {
    await sendInvoiceCreatedEmail({
      to: 'client@example.com',
      clientName: 'Grace Hopper',
      freelancerName: 'Ada Lovelace',
      invoiceNumber,
      description: 'Website redesign',
      amount: 1250.5,
      currency: 'USDC',
      paymentLink: 'https://app.lancepay.example/pay/inv_123',
      dueDate: new Date('2026-12-01T00:00:00Z'),
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendEscrowReleasedEmail', async () => {
    await sendEscrowReleasedEmail({
      to: 'freelancer@example.com',
      freelancerName: 'Ada Lovelace',
      invoiceNumber,
      amount: 1250.5,
      clientEmail: 'client@example.com',
      notes: 'Milestone approved',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendEscrowDisputedEmail', async () => {
    await sendEscrowDisputedEmail({
      to: 'freelancer@example.com',
      name: 'Ada Lovelace',
      invoiceNumber,
      clientEmail: 'client@example.com',
      reason: 'Scope disagreement',
      requestedAction: 'Partial refund',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendDisputeCreatedEmail delegates to escrow disputed', async () => {
    await sendDisputeCreatedEmail({
      to: 'freelancer@example.com',
      name: 'Ada Lovelace',
      invoiceNumber,
      reason: 'Scope disagreement',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendDisputeResolvedEmail', async () => {
    await sendDisputeResolvedEmail({
      to: 'freelancer@example.com',
      name: 'Ada Lovelace',
      invoiceNumber,
      resolution: 'Released to freelancer',
      action: 'release',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendDisputeRespondedEmail', async () => {
    await sendDisputeRespondedEmail({
      to: 'client@example.com',
      name: 'Grace Hopper',
      invoiceNumber,
      response: 'I disagree with the finding',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendDisputeInitiatedEmail', async () => {
    await sendDisputeInitiatedEmail({
      to: 'freelancer@example.com',
      name: 'Ada Lovelace',
      invoiceNumber,
      initiatedBy: 'client@example.com',
      reason: 'Missing deliverable',
      requestedAction: 'Full refund',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendDisputeMessageEmail', async () => {
    await sendDisputeMessageEmail({
      to: 'client@example.com',
      name: 'Grace Hopper',
      invoiceNumber,
      senderType: 'freelancer',
      message: 'Here is the updated mockup',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendInvoiceMessageEmail', async () => {
    await sendInvoiceMessageEmail({
      to: 'client@example.com',
      name: 'Grace Hopper',
      invoiceNumber,
      senderName: 'Ada Lovelace',
      message: 'Invoice attached for review',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendManualPaymentNotification', async () => {
    await sendManualPaymentNotification({
      to: 'freelancer@example.com',
      freelancerName: 'Ada Lovelace',
      clientName: 'Grace Hopper',
      invoiceNumber,
      currency: 'USD',
      amountPaid: 1250,
      notes: 'Bank ref 12345',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendManualPaymentVerifiedEmail', async () => {
    await sendManualPaymentVerifiedEmail({
      to: 'client@example.com',
      clientName: 'Grace Hopper',
      invoiceNumber,
      currency: 'USD',
      amountPaid: 1250,
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendTransferReceivedEmail', async () => {
    await sendTransferReceivedEmail({
      to: 'freelancer@example.com',
      recipientName: 'Ada Lovelace',
      senderName: 'Grace Hopper',
      amount: 250,
      currency: 'USDC',
      memo: 'Thanks for the help',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendWebhookDisabledEmail', async () => {
    await sendWebhookDisabledEmail({
      to: 'user@example.com',
      userName: 'Ada Lovelace',
      webhookUrl: 'https://example.com/hooks/lancepay',
      lastError: 'HTTP 500',
      autoDisabled: true,
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendInvoiceCancelledEmail', async () => {
    await sendInvoiceCancelledEmail({
      to: 'freelancer@example.com',
      freelancerName: 'Ada Lovelace',
      invoiceNumber,
      amount: 1250.5,
      dueDate: new Date('2026-11-01T00:00:00Z'),
      daysOverdue: 30,
      clientEmail: 'client@example.com',
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })

  it('sendAccountDeletionScheduledEmail', async () => {
    await sendAccountDeletionScheduledEmail({
      to: 'user@example.com',
      name: 'Ada Lovelace',
      scheduledAt: new Date('2026-12-15T00:00:00Z'),
    })
    expect(await lastSentHtml()).toMatchSnapshot()
  })
})

describe('email template escaping and links', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'production'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'LancePay <verified@example.com>'
    process.env.ADMIN_ALERT_EMAIL = 'ops@example.com'
    mocks.send.mockResolvedValue({ data: { id: 'email_1' }, error: null })
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  async function lastSentHtml(): Promise<string> {
    const call = mocks.send.mock.calls.at(-1)![0] as { html: string }
    return call.html
  }

  const payload = '<script>alert("xss")</script>'

  it('escapes HTML in user supplied names and notes', async () => {
    await sendPaymentReceivedEmail({
      to: 'freelancer@example.com',
      freelancerName: payload,
      clientName: payload,
      invoiceNumber: payload,
      amount: 10,
      currency: payload,
    })
    const html = await lastSentHtml()
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('escapes HTML in dispute messages and reasons', async () => {
    await sendDisputeMessageEmail({
      to: 'client@example.com',
      name: payload,
      invoiceNumber: 'INV-1',
      senderType: 'client',
      message: payload,
    })
    const html = await lastSentHtml()
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('escapes HTML in invoice descriptions and links', async () => {
    await sendInvoiceCreatedEmail({
      to: 'client@example.com',
      clientName: payload,
      invoiceNumber: 'INV-1',
      description: payload,
      amount: 10,
      currency: 'USDC',
      paymentLink: 'https://app.lancepay.example/pay/" onclick="alert(1)',
    })
    const html = await lastSentHtml()
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('onclick="alert(1)"')
    expect(html).toContain('&quot;')
  })

  it('uses the configured app url for payment links', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://pay.example.com'
    const paymentLink = `${process.env.NEXT_PUBLIC_APP_URL}/pay/inv_abc`

    await sendInvoiceToClient({
      clientEmail: 'client@example.com',
      clientName: 'Grace Hopper',
      freelancerName: 'Ada Lovelace',
      invoiceNumber: 'INV-1',
      amount: 10,
      currency: 'USDC',
      dueDate: null,
      paymentLink,
    })
    const html = await lastSentHtml()
    expect(html).toContain(`href="${paymentLink}"`)
  })
})
