import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

const loadAccount = vi.fn()

vi.mock('@/lib/horizon-client', () => ({
  getHorizonServer: vi.fn(() => ({ loadAccount })),
}))

import {
  maskStellarAddress,
  fundingWalletPublicKey,
  getTreasuryWalletStatus,
  assertTreasuryWallet,
  TreasuryConfigError,
} from '@/lib/treasury'

const treasury = Keypair.random()
const funding = Keypair.random()

function stubTreasuryEnv(overrides: Record<string, string | undefined> = {}) {
  vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet')
  vi.stubEnv('STELLAR_FUNDING_WALLET_SECRET', funding.secret())
  vi.stubEnv('TREASURY_WALLET_ADDRESS', treasury.publicKey())
  vi.stubEnv('NEXT_PUBLIC_PRIVY_APP_ID', 'app')
  vi.stubEnv('PRIVY_APP_SECRET', 'secret')
  vi.stubEnv('OFFRAMP_API_KEY', 'k')
  vi.stubEnv('OFFRAMP_API_SECRET', 's')
  vi.stubEnv('OFFRAMP_API_URL', 'https://offramp.example.test')
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) vi.stubEnv(key, undefined as any)
    else vi.stubEnv(key, value)
  }
}

beforeEach(() => {
  loadAccount.mockReset()
  loadAccount.mockResolvedValue({ id: treasury.publicKey() })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('maskStellarAddress', () => {
  it('masks all but the first and last 4 characters', () => {
    const masked = maskStellarAddress(treasury.publicKey())
    expect(masked).toBe(`${treasury.publicKey().slice(0, 4)}…${treasury.publicKey().slice(-4)}`)
    expect(masked).not.toContain(treasury.publicKey().slice(4, -4))
  })

  it('returns null for missing or tiny input', () => {
    expect(maskStellarAddress(undefined)).toBeNull()
    expect(maskStellarAddress('GABC')).toBeNull()
  })
})

describe('fundingWalletPublicKey', () => {
  it('derives the public key from the funding secret', () => {
    expect(fundingWalletPublicKey({ STELLAR_FUNDING_WALLET_SECRET: funding.secret() })).toBe(
      funding.publicKey(),
    )
  })

  it('returns null when unset or invalid', () => {
    expect(fundingWalletPublicKey({})).toBeNull()
    expect(fundingWalletPublicKey({ STELLAR_FUNDING_WALLET_SECRET: 'bad' })).toBeNull()
  })
})

describe('getTreasuryWalletStatus', () => {
  it('reports a configured, existing treasury with masked address', async () => {
    stubTreasuryEnv()
    const status = await getTreasuryWalletStatus()

    expect(status.configured).toBe(true)
    expect(status.addressMasked).toBe(maskStellarAddress(treasury.publicKey()))
    expect(status.equalsFundingWallet).toBe(false)
    expect(status.accountExists).toBe(true)
    expect(status).not.toHaveProperty('address')
  })

  it('flags a treasury equal to the funding wallet', async () => {
    stubTreasuryEnv({ TREASURY_WALLET_ADDRESS: funding.publicKey() })
    const status = await getTreasuryWalletStatus()
    expect(status.equalsFundingWallet).toBe(true)
  })

  it('reports accountExists false on Horizon 404', async () => {
    stubTreasuryEnv()
    loadAccount.mockRejectedValue({ response: { status: 404 } })
    const status = await getTreasuryWalletStatus()
    expect(status.accountExists).toBe(false)
  })

  it('reports accountExists null when Horizon is unreachable', async () => {
    stubTreasuryEnv()
    loadAccount.mockRejectedValue(new Error('ECONNREFUSED'))
    const status = await getTreasuryWalletStatus()
    expect(status.accountExists).toBeNull()
    expect(status.horizonError).toBeDefined()
  })
})

describe('assertTreasuryWallet', () => {
  it('passes for a configured existing account', async () => {
    stubTreasuryEnv()
    await expect(assertTreasuryWallet()).resolves.toBeUndefined()
    expect(loadAccount).toHaveBeenCalledWith(treasury.publicKey())
  })

  it('throws a clear error when the address does not exist (404)', async () => {
    stubTreasuryEnv()
    loadAccount.mockRejectedValue({ response: { status: 404 } })
    await expect(assertTreasuryWallet()).rejects.toBeInstanceOf(TreasuryConfigError)
    await expect(assertTreasuryWallet()).rejects.toThrow('does not exist')
  })

  it('throws when treasury equals the funding wallet', async () => {
    stubTreasuryEnv({ TREASURY_WALLET_ADDRESS: funding.publicKey() })
    await expect(assertTreasuryWallet()).rejects.toThrow('funding wallet')
    expect(loadAccount).not.toHaveBeenCalled()
  })

  it('tolerates transient Horizon failures at startup', async () => {
    stubTreasuryEnv()
    loadAccount.mockRejectedValue(new Error('socket hangup'))
    await expect(assertTreasuryWallet()).resolves.toBeUndefined()
  })
})
