import { vi } from 'vitest'

/**
 * Shared Horizon (stellar-sdk) mock factories.
 *
 * Horizon is always mocked in unit tests — never hit the real network.
 *
 * ```ts
 * vi.mock('@/lib/horizon-client', async () => {
 *   const { horizonClientModuleMock } = await import('@/tests/helpers/horizon')
 *   return horizonClientModuleMock()
 * })
 * ```
 *
 * The returned module's `getHorizonServer()` yields an object whose
 * `loadAccount`/`fetchBaseFee` are `vi.fn()`s you can program per test.
 */

export interface HorizonBalanceFixture {
  asset_type: 'native' | 'credit_alphanumeric'
  asset_code?: string
  asset_issuer?: string
  balance: string
}

/** Minimal Horizon AccountResponse-shaped fixture. */
export function horizonAccountFixture(params: {
  address?: string
  balances?: HorizonBalanceFixture[]
}): Record<string, unknown> {
  return {
    id: params.address ?? 'GATESTACCOUNT',
    account_id: params.address ?? 'GATESTACCOUNT',
    sequence: '1',
    balances: params.balances ?? [],
  }
}

export function usdcBalance(balance: string, issuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5') {
  return {
    asset_type: 'credit_alphanumeric' as const,
    asset_code: 'USDC',
    asset_issuer: issuer,
    balance,
  }
}

export function xlmBalance(balance: string) {
  return { asset_type: 'native' as const, balance }
}

/** Module shape for `vi.mock('@/lib/horizon-client', ...)`. */
export function horizonClientModuleMock() {
  const loadAccount = vi.fn()
  const fetchBaseFee = vi.fn(async () => '100')

  return {
    __horizonMocks: { loadAccount, fetchBaseFee },
    getHorizonServer: vi.fn(() => ({ loadAccount, fetchBaseFee })),
    withHorizonReadRetry: vi.fn(async (read: () => Promise<unknown>) => read()),
  }
}
