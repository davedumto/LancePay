// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import axe from 'axe-core'
import { Skeleton, PageSkeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import InvoicesPage from '@/app/(dashboard)/dashboard/invoices/page'
import SettingsPage from '@/app/(dashboard)/dashboard/settings/page'
import WithdrawalsPage from '@/app/(dashboard)/dashboard/withdrawals/page'
import { __clearTierLimitsCache } from '@/lib/kyc-tier-limits-client'

const mockGetAccessToken = vi.fn().mockResolvedValue('test-access-token')

vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({
    getAccessToken: mockGetAccessToken,
    user: {
      email: { address: 'ada@lancepay.io' },
      wallet: { address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    },
  }),
}))

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container, { resultTypes: ['violations'] })
  const summary = results.violations
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`)
    .join('\n')
  expect(results.violations, summary).toEqual([])
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  vi.clearAllMocks()
  __clearTierLimitsCache()
  mockGetAccessToken.mockResolvedValue('test-access-token')
})

describe('Shared UI state primitives', () => {
  describe('Skeleton & PageSkeleton', () => {
    it('renders decorative pulse placeholder in Skeleton', () => {
      const { container } = render(<Skeleton className="h-6 w-24" />)
      const el = container.firstElementChild
      expect(el).toHaveAttribute('aria-hidden', 'true')
      expect(el).toHaveClass('animate-pulse', 'h-6', 'w-24')
    })

    it('renders accessible loading status region with stack and grid layouts', async () => {
      const { container, rerender } = render(
        <PageSkeleton count={2} label="Loading invoices" />,
      )

      const status = screen.getByRole('status', { name: 'Loading invoices' })
      expect(status).toHaveAttribute('aria-busy', 'true')
      expect(status).toHaveClass('space-y-4')
      await expectNoAxeViolations(container)

      rerender(<PageSkeleton count={4} layout="grid" label="Loading grid" />)
      const gridStatus = screen.getByRole('status', { name: 'Loading grid' })
      expect(gridStatus).toHaveClass('grid')
      await expectNoAxeViolations(container)
    })
  })

  describe('EmptyState', () => {
    it('renders title, description, decorative icon, and action slot', async () => {
      const { container } = render(
        <EmptyState
          title="No invoices yet"
          description="Create an invoice to start receiving payments."
          icon={<span data-testid="empty-icon">icon</span>}
          action={<button type="button">Create invoice</button>}
        />,
      )

      expect(screen.getByText('No invoices yet')).toBeInTheDocument()
      expect(
        screen.getByText('Create an invoice to start receiving payments.'),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create invoice' })).toBeInTheDocument()
      expect(screen.getByTestId('empty-icon').parentElement).toHaveAttribute(
        'aria-hidden',
        'true',
      )
      await expectNoAxeViolations(container)
    })

    it('omits optional slots when not provided', () => {
      render(<EmptyState title="Nothing here" />)
      expect(screen.getByText('Nothing here')).toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })
  })

  describe('ErrorState', () => {
    it('renders alert role with defaults and invokes onRetry when clicked', async () => {
      const onRetry = vi.fn()
      const { container } = render(<ErrorState onRetry={onRetry} />)

      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent('Something went wrong')
      expect(alert).toHaveTextContent("We couldn't load this data. Please try again.")

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(onRetry).toHaveBeenCalledTimes(1)
      await expectNoAxeViolations(container)
    })

    it('renders custom copy and omits retry button when onRetry is absent', () => {
      render(
        <ErrorState
          title="Load failed"
          message="Service temporarily unavailable."
        />,
      )

      expect(screen.getByRole('alert')).toHaveTextContent('Load failed')
      expect(screen.getByText('Service temporarily unavailable.')).toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })
  })
})

describe('Migrated dashboard pages', () => {
  describe('InvoicesPage', () => {
    it('shows PageSkeleton while loading, then renders EmptyState for zero invoices', async () => {
      let resolveFetch!: (value: unknown) => void
      vi.stubGlobal(
        'fetch',
        vi.fn().mockReturnValue(
          new Promise((resolve) => {
            resolveFetch = resolve
          }),
        ),
      )

      render(<InvoicesPage />)
      expect(screen.getByRole('status', { name: 'Loading invoices' })).toBeInTheDocument()

      resolveFetch({
        ok: true,
        json: async () => ({ invoices: [] }),
      })

      expect(await screen.findByText('No invoices yet')).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'Create your first invoice' }),
      ).toHaveAttribute('href', '/dashboard/invoices/new')
    })

    it('shows ErrorState on failure and recovers when retry is clicked', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          json: async () => ({ error: 'Database unavailable' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            invoices: [
              {
                id: 'inv_1',
                invoiceNumber: 'INV-2026-0001',
                clientEmail: 'client@acme.test',
                description: 'Milestone 1 design sprint',
                amount: 1200,
                status: 'pending',
                paymentLink: 'https://lancepay.com/pay/inv_1',
              },
            ],
          }),
        })
      vi.stubGlobal('fetch', fetchMock)

      render(<InvoicesPage />)

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Unable to load invoices')
      expect(alert).toHaveTextContent('Database unavailable')

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

      expect(await screen.findByText('INV-2026-0001')).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  describe('SettingsPage', () => {
    it('shows loading skeleton, then empty bank accounts state when loaded', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((url: string) => {
          if (url === '/api/user/profile') {
            return Promise.resolve({
              ok: true,
              json: async () => ({ name: 'Ada Lovelace', phone: '+2348012345678' }),
            })
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({ bankAccounts: [] }),
          })
        }),
      )

      render(<SettingsPage />)
      expect(screen.getByRole('status', { name: 'Loading settings' })).toBeInTheDocument()

      expect(await screen.findByText('No bank accounts yet')).toBeInTheDocument()
      expect(screen.getByDisplayValue('Ada Lovelace')).toBeInTheDocument()
    })

    it('shows ErrorState when settings endpoints fail and retries on click', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ name: 'Ada', phone: '' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            bankAccounts: [
              {
                id: 'bank_1',
                bankName: 'GTBank',
                accountName: 'Ada Lovelace',
                accountNumber: '0123456789',
                isDefault: true,
              },
            ],
          }),
        })
      vi.stubGlobal('fetch', fetchMock)

      render(<SettingsPage />)

      expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load settings')

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

      expect(await screen.findByText('GTBank')).toBeInTheDocument()
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4))
    })
  })

  describe('WithdrawalsPage', () => {
    it('shows PageSkeleton while loading and EmptyState when no banks or withdrawals exist', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((url: string) => {
          if (url === '/api/exchange-rate') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ rate: 1600 }),
            })
          }
          if (url === '/api/bank-accounts') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ bankAccounts: [], banks: {} }),
            })
          }
          if (url === '/api/withdrawals') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ withdrawals: [] }),
            })
          }
          if (url === '/api/user/balance') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ usdc: '250.00' }),
            })
          }
          return Promise.resolve({
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ error: 'Not found' }),
          })
        }),
      )

      render(<WithdrawalsPage />)
      expect(screen.getByRole('status', { name: 'Loading withdrawals' })).toBeInTheDocument()

      expect(await screen.findByText('No bank accounts linked')).toBeInTheDocument()
      expect(screen.getByText('No withdrawals yet')).toBeInTheDocument()
    })

    it('shows ErrorState when core withdrawal endpoints fail and retries cleanly', async () => {
      let attempt = 0
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((url: string) => {
          if (attempt === 0) {
            return Promise.resolve({
              ok: false,
              status: 500,
              text: async () => JSON.stringify({ error: 'Server error' }),
            })
          }
          if (url === '/api/bank-accounts') {
            return Promise.resolve({
              ok: true,
              text: async () =>
                JSON.stringify({
                  bankAccounts: [
                    {
                      id: 'bank_1',
                      bankName: 'Access Bank',
                      accountNumber: '0123456789',
                    },
                  ],
                  banks: {},
                }),
            })
          }
          if (url === '/api/withdrawals') {
            return Promise.resolve({
              ok: true,
              text: async () =>
                JSON.stringify({
                  withdrawals: [
                    {
                      id: 'wd_1',
                      amount: 100,
                      status: 'completed',
                      createdAt: '2026-12-01T00:00:00.000Z',
                      bankAccount: { bankName: 'Access Bank' },
                    },
                  ],
                }),
            })
          }
          if (url === '/api/exchange-rate') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ rate: 1600 }),
            })
          }
          if (url === '/api/user/balance') {
            return Promise.resolve({
              ok: true,
              text: async () => JSON.stringify({ usdc: '500.00' }),
            })
          }
          return Promise.resolve({
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ error: 'Not found' }),
          })
        }),
      )

      render(<WithdrawalsPage />)

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Unable to load withdrawals',
      )

      attempt = 1
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

      expect(await screen.findByText('$100.00')).toBeInTheDocument()
      expect(screen.getByText('Access Bank')).toBeInTheDocument()
    })
  })
})
