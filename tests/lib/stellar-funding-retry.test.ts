import { Account, Keypair, type Transaction } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fundingSecret, server } = vi.hoisted(() => ({
  fundingSecret: { value: '' },
  server: {
    loadAccount: vi.fn(),
    submitTransaction: vi.fn(),
    transactions: vi.fn(),
  },
}))

vi.mock('@/lib/horizon-client', () => ({
  getHorizonServer: () => server,
  withHorizonReadRetry: (read: () => Promise<unknown>) => read(),
}))
vi.mock('@/lib/server-env', () => ({
  getServerEnv: () => ({
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    usdcCode: 'USDC',
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    fundingSecret: fundingSecret.value,
  }),
}))

import { fundNewWallet } from '@/lib/stellar-funding'

const funding = Keypair.random()
const destination = Keypair.random().publicKey()
fundingSecret.value = funding.secret()

const START = new Date('2026-01-01T00:00:00Z')

function horizonError(
  status: number,
  resultCodes?: { transaction?: string; operations?: string[] },
  headers?: Record<string, string>,
) {
  return Object.assign(new Error(`Horizon ${status}`), {
    response: { status, headers, data: { extras: { result_codes: resultCodes } } },
  })
}

/** Simulated time of each submission, relative to the start of the test. */
let submittedAt: number[]

function submitResults(...results: (Error | { hash: string })[]) {
  server.submitTransaction.mockImplementation(async () => {
    const result = results[Math.min(submittedAt.length, results.length - 1)]
    submittedAt.push(Date.now() - START.getTime())
    if (result instanceof Error) throw result
    return result
  })
}

async function fund() {
  const result = fundNewWallet(destination)
  await vi.runAllTimersAsync()
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: START })
  vi.spyOn(Math, 'random').mockReturnValue(0)
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {})
  }
  submittedAt = []
  server.loadAccount.mockImplementation(async (publicKey: string) => {
    if (publicKey === destination) throw horizonError(404)
    return Object.assign(new Account(publicKey, '1'), {
      balances: [{ asset_type: 'native', balance: '1000.0000000' }],
    })
  })
  server.transactions.mockReturnValue({
    transaction: () => ({ call: vi.fn().mockRejectedValue(horizonError(404)) }),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('fundNewWallet retries', () => {
  it('waits for Retry-After in seconds on a 429', async () => {
    submitResults(horizonError(429, undefined, { 'retry-after': '5' }), { hash: 'funded' })

    expect(await fund()).toMatchObject({ status: 'funded', txHash: 'funded' })
    expect(submittedAt).toEqual([0, 5_000])
    expect(server.transactions).not.toHaveBeenCalled()
  })

  it('waits for Retry-After given as an HTTP date', async () => {
    const retryAt = new Date(START.getTime() + 7_000).toUTCString()
    submitResults(horizonError(429, undefined, { 'retry-after': retryAt }), { hash: 'funded' })

    expect(await fund()).toMatchObject({ status: 'funded' })
    expect(submittedAt).toEqual([0, 7_000])
  })

  it('falls back to exponential backoff on a 429 without Retry-After', async () => {
    submitResults(horizonError(429), horizonError(429), { hash: 'funded' })

    expect(await fund()).toMatchObject({ status: 'funded' })
    expect(submittedAt).toEqual([0, 750, 2_250])
  })

  it('rebuilds with fresh time bounds after tx_too_late', async () => {
    // Time bounds have one-second resolution, so start late enough in a second
    // for the 750ms backoff to cross into the next one.
    vi.setSystemTime(START.getTime() + 500)
    submitResults(horizonError(400, { transaction: 'tx_too_late' }), { hash: 'funded' })

    expect(await fund()).toMatchObject({ status: 'funded' })

    const [first, second] = server.submitTransaction.mock.calls.map(([tx]) => tx as Transaction)
    expect(Number(second.timeBounds!.maxTime)).toBeGreaterThan(Number(first.timeBounds!.maxTime))
  })

  it('does not retry a terminal failure', async () => {
    submitResults(
      horizonError(400, { transaction: 'tx_failed', operations: ['op_underfunded'] }),
    )

    const result = await fund()

    expect(result.status).toBe('failed')
    expect(result.reason).toContain('op_underfunded')
    expect(submittedAt).toHaveLength(1)
  })

  it('gives up at once when Retry-After exceeds the time budget', async () => {
    submitResults(horizonError(429, undefined, { 'retry-after': '3600' }))

    expect(await fund()).toMatchObject({ status: 'failed' })
    expect(submittedAt).toHaveLength(1)
    expect(Date.now() - START.getTime()).toBe(0)
  })

  it('stops waiting on a hung submission when the budget runs out', async () => {
    server.submitTransaction.mockReturnValue(new Promise(() => {}))

    const result = await fund()

    expect(result.status).toBe('failed')
    expect(result.reason).toMatch(/[0-9a-f]{64}, which may still be applied/)
    expect(Date.now() - START.getTime()).toBe(30_000)
  })

  it('still funds when the existence check is rate limited', async () => {
    const loadAccount = server.loadAccount.getMockImplementation()!
    server.loadAccount.mockImplementation(async (publicKey: string) => {
      if (publicKey === destination) throw horizonError(429)
      return loadAccount(publicKey)
    })
    submitResults({ hash: 'funded' })

    expect(await fund()).toMatchObject({ status: 'funded' })
  })
})
