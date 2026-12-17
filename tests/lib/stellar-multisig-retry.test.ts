import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import {
  submitMultisigPaymentWithRetry,
  computeBackoffWithFullJitterMs,
  server,
} from '@/lib/stellar'

vi.mock('@/lib/fee-estimation', () => ({
  getDynamicFee: vi.fn().mockResolvedValue('1000'),
}))

function badSeqError() {
  return {
    response: {
      status: 400,
      data: {
        extras: {
          result_codes: {
            transaction: 'tx_bad_seq',
          },
        },
      },
    },
  }
}

describe('submitMultisigPaymentWithRetry backoff, jitter, and serialization (#2080)', () => {
  const source = Keypair.random()
  const destination = Keypair.random().publicKey()

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('computes increasing upper bounds with full jitter', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999)

    const d1 = computeBackoffWithFullJitterMs(1, 100)
    const d2 = computeBackoffWithFullJitterMs(2, 100)
    const d3 = computeBackoffWithFullJitterMs(3, 100)

    expect(d1).toBe(100)
    expect(d2).toBe(200)
    expect(d3).toBe(400)
  })

  it('waits with exponential backoff between tx_bad_seq retries and succeeds', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999)
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

    vi.spyOn(server, 'loadAccount').mockImplementation(async (pubKey) => ({
      accountId: () => pubKey,
      sequenceNumber: () => '100',
      incrementSequenceNumber: () => undefined,
    }) as never)

    const submitMock = vi
      .spyOn(server, 'submitTransaction')
      .mockRejectedValueOnce(badSeqError())
      .mockRejectedValueOnce(badSeqError())
      .mockResolvedValueOnce({ hash: 'confirmed-hash-3' } as never)

    const promise = submitMultisigPaymentWithRetry(
      source.secret(),
      destination,
      '10.00',
      'invoice-1',
      3,
      undefined,
      { baseDelayMs: 100 },
    )

    await vi.runAllTimersAsync()
    const hash = await promise

    expect(hash).toEqual({ status: 'confirmed', hash: 'confirmed-hash-3' })
    expect(submitMock).toHaveBeenCalledTimes(3)

    const retryDelays = setTimeoutSpy.mock.calls
      .map((call) => call[1])
      .filter((ms): ms is number => typeof ms === 'number' && ms >= 100)
    expect(retryDelays).toEqual([100, 200])
  })

  it('preserves final error message when retries are exhausted', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    vi.spyOn(server, 'loadAccount').mockImplementation(async (pubKey) => ({
      accountId: () => pubKey,
      sequenceNumber: () => '100',
      incrementSequenceNumber: () => undefined,
    }) as never)

    vi.spyOn(server, 'submitTransaction').mockRejectedValue(badSeqError())

    const promise = submitMultisigPaymentWithRetry(
      source.secret(),
      destination,
      '10.00',
      undefined,
      3,
      undefined,
      { baseDelayMs: 50 },
    )
    const expectation = expect(promise).rejects.toThrow(
      'Sequence-number collision persisted after retrying; try broadcasting again.',
    )

    await vi.runAllTimersAsync()
    await expectation
  })

  it('serializes concurrent submissions for the same source account', async () => {
    const events: string[] = []
    vi.spyOn(server, 'loadAccount').mockImplementation(async (pubKey) => ({
      accountId: () => pubKey,
      sequenceNumber: () => '100',
      incrementSequenceNumber: () => undefined,
    }) as never)

    vi.spyOn(server, 'submitTransaction').mockImplementation(async () => {
      events.push('start')
      await new Promise((r) => setTimeout(r, 20))
      events.push('end')
      return { hash: `hash-${events.length}` } as never
    })

    const p1 = submitMultisigPaymentWithRetry(source.secret(), destination, '5.00')
    const p2 = submitMultisigPaymentWithRetry(source.secret(), destination, '6.00')

    await vi.runAllTimersAsync()
    await Promise.all([p1, p2])

    expect(events).toEqual(['start', 'end', 'start', 'end'])
  })
})
