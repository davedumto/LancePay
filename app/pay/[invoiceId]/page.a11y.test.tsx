// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import axe from 'axe-core'
import PaymentPage from '@/app/pay/[invoiceId]/page'

vi.mock('@/components/payments/MoonPayWidget', () => ({
  useMoonPayWidget: () => ({ openWidget: vi.fn().mockResolvedValue(undefined) }),
}))

const INVOICE = {
  invoiceNumber: 'INV-1001',
  freelancerName: 'Ada Freelancer',
  description: 'Website redesign',
  amount: 250,
  status: 'pending',
  dueDate: '2026-01-01T00:00:00.000Z',
  walletAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
}

function mockFetchOnce(response: { ok: boolean; status?: number; body?: unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: response.ok,
      status: response.status ?? (response.ok ? 200 : 404),
      json: async () => response.body ?? {},
    }),
  )
}

function params(invoiceId = 'inv_123') {
  return { params: Promise.resolve({ invoiceId }) }
}

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    resultTypes: ['violations'],
  })
  // axe-core violation nodes are attached to the DOM; format for readable failures.
  const summary = results.violations
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`)
    .join('\n')
  expect(results.violations, summary).toEqual([])
}

describe('Pay page accessibility (axe)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('loading state has no violations and exposes a status region', async () => {
    // Never-resolving fetch keeps the page in the loading state.
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    const { container } = render(<PaymentPage {...params()} />)

    const status = screen.getByRole('status', { name: /loading payment details/i })
    expect(status).toBeInTheDocument()
    await expectNoAxeViolations(container)
  })

  it('ready state has no violations and renders the pay action', async () => {
    mockFetchOnce({ ok: true, body: INVOICE })
    const { container } = render(<PaymentPage {...params()} />)

    expect(await screen.findByRole('heading', { name: /payment request/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /pay \$250\.00/i })).toBeInTheDocument()
    await waitFor(async () => expectNoAxeViolations(container))
  })

  it('error state has no violations and announces the failure', async () => {
    mockFetchOnce({ ok: false, status: 404 })
    const { container } = render(<PaymentPage {...params()} />)

    expect(await screen.findByRole('heading', { name: /payment error/i })).toBeInTheDocument()
    expect(screen.getByText(/invoice not found or expired/i)).toBeInTheDocument()
    await waitFor(async () => expectNoAxeViolations(container))
  })

  it('success state has no violations for an already-paid invoice', async () => {
    mockFetchOnce({ ok: true, body: { ...INVOICE, status: 'paid' } })
    const { container } = render(<PaymentPage {...params()} />)

    expect(await screen.findByRole('heading', { name: /payment successful/i })).toBeInTheDocument()
    await waitFor(async () => expectNoAxeViolations(container))
  })

  it('moves focus to the state heading after loading resolves', async () => {
    mockFetchOnce({ ok: true, body: INVOICE })
    render(<PaymentPage {...params()} />)

    const heading = await screen.findByRole('heading', { name: /payment request/i })
    await waitFor(() => expect(heading).toHaveFocus())
  })
})
