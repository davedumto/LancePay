import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import {
  getAccountBalance,
  getAccountBalanceStatus,
  server,
  StellarOperationError,
} from '@/lib/stellar'

describe('getAccountBalance & getAccountBalanceStatus (#2081)', () => {
  const pubKey = Keypair.random().publicKey()

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('returns empty balances and funded=false on Horizon 404 without throwing', async () => {
    vi.spyOn(server, 'loadAccount').mockRejectedValue({
      response: { status: 404 },
    })

    const balances = await getAccountBalance(pubKey)
    expect(balances).toEqual([])

    const status = await getAccountBalanceStatus(pubKey)
    expect(status).toEqual({ funded: false, balances: [] })
  })

  it('throws network_error on Horizon 500 or real network failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(server, 'loadAccount').mockRejectedValue({
      response: { status: 500 },
    })

    await expect(getAccountBalance(pubKey)).rejects.toThrowError(
      StellarOperationError,
    )
    await expect(getAccountBalance(pubKey)).rejects.toMatchObject({
      type: 'network_error',
    })
  })

  it('distinguishes funded account with zero balance from unfunded 404', async () => {
    vi.spyOn(server, 'loadAccount').mockResolvedValue({
      balances: [
        {
          asset_type: 'native',
          balance: '0.0000000',
        },
      ],
    } as never)

    const status = await getAccountBalanceStatus(pubKey)
    expect(status.funded).toBe(true)
    expect(status.balances).toEqual([
      expect.objectContaining({
        asset_type: 'native',
        asset_code: 'XLM',
        balance: '0.0000000',
      }),
    ])
  })
})
