import { test, expect, request as pwRequest } from '@playwright/test'
import crypto from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { cleanupUser, disconnect, prisma, seedUser, type SeededUser } from './fixtures'
import { E2E_BASE_URL, E2E_MOCK_URL } from './stubs'

// End-to-end coverage of the core money flows against the real app:
//   1. create invoice → client pays (MoonPay webhook) → invoice marked paid
//   2. withdraw → delegated USDC debit (mock Horizon) → off-ramp payout (mock)
//
// Providers are stubbed by e2e/mock-providers/server.mjs; auth uses the
// E2E_TEST_MODE token bypass (lib/e2e-auth.ts). Requires DATABASE_URL.

const MOONPAY_SECRET = 'e2e-moonpay-secret'

function moonPaySignature(rawBody: string): string {
  const t = Math.floor(Date.now() / 1000)
  const s = crypto.createHmac('sha256', MOONPAY_SECRET).update(`${t}.${rawBody}`).digest('hex')
  return `t=${t},s=${s}`
}

async function api(token?: string) {
  return pwRequest.newContext({
    baseURL: E2E_BASE_URL,
    extraHTTPHeaders: token ? { authorization: `Bearer ${token}` } : {},
  })
}

let user: SeededUser | undefined

test.afterAll(async () => {
  if (user) await cleanupUser(user.userId)
  await disconnect()
})

test('create invoice, pay via MoonPay webhook, withdraw to bank', async ({ page }) => {
  test.setTimeout(120_000)
  user = await seedUser({ withBankAccount: true })
  const client = await api(user.token)

  // ── 1. Create invoice ──────────────────────────────────────────
  const createRes = await client.post('/api/invoices', {
    data: {
      clientEmail: 'client@example.com',
      clientName: 'E2E Client',
      description: 'E2E invoice',
      amount: 50,
      currency: 'USD',
    },
  })
  expect(createRes.ok(), await createRes.text()).toBeTruthy()
  const invoice = await createRes.json()
  const invoiceNumber = invoice.invoiceNumber ?? invoice.invoice?.invoiceNumber
  expect(invoiceNumber).toBeTruthy()

  // ── 2. Public pay page renders the invoice ─────────────────────
  const payRes = await client.get(`/api/pay/${invoiceNumber}`)
  expect(payRes.ok()).toBeTruthy()

  await page.goto(`/pay/${invoiceNumber}`)
  await expect(page.getByText(/50/).first()).toBeVisible()

  // ── 3. MoonPay webhook marks the invoice paid ──────────────────
  const moonPayTxnId = `mp_e2e_${randomUUID().slice(0, 8)}`
  const webhookBody = JSON.stringify({
    type: 'transaction_completed',
    data: {
      id: moonPayTxnId,
      externalTransactionId: invoiceNumber,
      quoteCurrencyAmount: '50',
      quoteCurrency: 'USD',
      status: 'completed',
    },
  })
  const webhookRes = await client.post('/api/webhooks/moonpay', {
    data: webhookBody,
    headers: {
      'content-type': 'application/json',
      'moonpay-signature-v2': moonPaySignature(webhookBody),
    },
  })
  expect(webhookRes.ok(), await webhookRes.text()).toBeTruthy()

  await expect
    .poll(async () => {
      const inv = await prisma.invoice.findUnique({ where: { invoiceNumber } })
      return inv?.status
    })
    .toBe('paid')

  // ── 4. Withdrawal: delegated debit → off-ramp payout ────────────
  const withdrawRes = await client.post('/api/withdrawals', {
    data: {
      amount: 10,
      bankAccountId: user!.bankAccountId,
      idempotencyKey: `e2e-${randomUUID().slice(0, 8)}`,
    },
  })
  const withdrawBody = await withdrawRes.json()
  expect(
    withdrawRes.ok(),
    `withdrawal failed: ${withdrawRes.status()} ${JSON.stringify(withdrawBody)}`,
  ).toBeTruthy()

  // The off-ramp stub must have received the payout request.
  const mockState = await (await fetch(`${E2E_MOCK_URL}/__state`)).json()
  expect(mockState.offrampWithdrawals.length).toBeGreaterThan(0)
  expect(mockState.horizonTransactions.length).toBeGreaterThan(0)

  await client.dispose()
})
