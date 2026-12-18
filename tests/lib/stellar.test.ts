import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Account, Asset, Keypair, MuxedAccount, type Transaction } from '@stellar/stellar-sdk'

const {
  mockLoadAccount,
  mockFetchBaseFee,
  mockSubmitTransaction,
  mockTransactions,
  mockStrictReceivePaths,
} = vi.hoisted(() => ({
  mockLoadAccount: vi.fn(),
  mockFetchBaseFee: vi.fn(),
  mockSubmitTransaction: vi.fn(),
  mockTransactions: vi.fn(),
  mockStrictReceivePaths: vi.fn(),
}))

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  class MockServer {
    loadAccount = mockLoadAccount
    fetchBaseFee = mockFetchBaseFee
    submitTransaction = mockSubmitTransaction
    transactions = mockTransactions
    strictReceivePaths = mockStrictReceivePaths
  }
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: MockServer },
  }
})

import {
  sendUSDCPayment,
  debitDelegatedUSDC,
  submitMultisigPaymentWithRetry,
  sanitizeStellarTextMemo,
  calculateStrictReceivePath,
  issueSoulboundBadge,
  sendPathPayment,
  StellarOperationError,
  type PathPaymentQuote,
} from '@/lib/stellar'

const sender = Keypair.random()
const recipient = Keypair.random()

function horizonError(status: number, resultCodes?: { transaction?: string; operations?: string[] }) {
  return {
    response: {
      status,
      data: { extras: { result_codes: resultCodes } },
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockLoadAccount.mockResolvedValue(new Account(sender.publicKey(), '1'))
  mockFetchBaseFee.mockResolvedValue(100)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('sanitizeStellarTextMemo', () => {
  it('passes ASCII text through unchanged', () => {
    expect(sanitizeStellarTextMemo('invoice-123')).toEqual({
      text: 'invoice-123',
      truncated: false,
    })
  })

  it('returns null text for empty or whitespace input', () => {
    expect(sanitizeStellarTextMemo(undefined)).toEqual({ text: null, truncated: false })
    expect(sanitizeStellarTextMemo('   ')).toEqual({ text: null, truncated: false })
  })

  it('keeps multi-byte accented text within 28 UTF-8 bytes', () => {
    // 'é' is 2 UTF-8 bytes: 14 of them is exactly 28 bytes.
    const memo = 'é'.repeat(14)
    expect(sanitizeStellarTextMemo(memo)).toEqual({ text: memo, truncated: false })
  })

  it('truncates accented text on a code-point boundary', () => {
    const memo = 'é'.repeat(15) // 30 bytes
    const result = sanitizeStellarTextMemo(memo)
    expect(result.text).toBe('é'.repeat(14))
    expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.text!, 'utf8')).toBe(28)
  })

  it('never splits an emoji surrogate pair at the boundary', () => {
    // 24 ASCII bytes + emoji (4 UTF-8 bytes) = exactly 28 bytes.
    const fits = 'a'.repeat(24) + '😀'
    expect(sanitizeStellarTextMemo(fits)).toEqual({ text: fits, truncated: false })

    // 25 ASCII bytes + emoji would be 29 bytes: the emoji is dropped whole,
    // never leaving a lone surrogate.
    const overflow = 'a'.repeat(25) + '😀'
    const result = sanitizeStellarTextMemo(overflow)
    expect(result.text).toBe('a'.repeat(25))
    expect(result.truncated).toBe(true)
    expect(result.text).not.toMatch(/[\uD800-\uDFFF]/)
  })

  it('leaves a memo of exactly 28 UTF-8 bytes untouched', () => {
    const memo = 'x'.repeat(28)
    expect(sanitizeStellarTextMemo(memo)).toEqual({ text: memo, truncated: false })
  })
})

describe('StellarOperationError', () => {
  it('is an instanceof Error and preserves type, result codes, status and cause', async () => {
    const horizonErr = horizonError(400, {
      transaction: 'tx_bad_seq',
      operations: ['op_no_trust'],
    })
    mockSubmitTransaction.mockRejectedValue(horizonErr)

    const err = await sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      recipient.publicKey(),
      '10',
    ).catch((e) => e)

    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(StellarOperationError)
    expect(err.type).toBe('no_trustline')
    expect(err.resultCodes).toEqual({
      transaction: 'tx_bad_seq',
      operations: ['op_no_trust'],
    })
    expect(err.status).toBe(400)
    expect(err.cause).toBe(horizonErr)
    expect(typeof err.stack).toBe('string')
  })

  it('keeps the invalid_address type for validation failures', async () => {
    const err = await sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      'not-a-valid-address',
      '10',
    ).catch((e) => e)

    expect(err).toBeInstanceOf(StellarOperationError)
    expect(err.type).toBe('invalid_address')
  })
})

describe('sendUSDCPayment submission reconciliation', () => {
  it('returns confirmed on a normal submission', async () => {
    mockSubmitTransaction.mockResolvedValue({ hash: 'confirmed-hash' })
    const result = await sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      recipient.publicKey(),
      '10',
    )
    expect(result).toEqual({ status: 'confirmed', hash: 'confirmed-hash' })
  })

  it('confirms via hash lookup after a Horizon 504', async () => {
    mockSubmitTransaction.mockRejectedValue(horizonError(504))
    const call = vi.fn().mockResolvedValue({ transaction_successful: true })
    mockTransactions.mockReturnValue({ transaction: () => ({ call }) })

    const result = await sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      recipient.publicKey(),
      '10',
    )

    expect(result.status).toBe('confirmed')
    expect(result.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(call).toHaveBeenCalled()
  })

  it('returns pending_confirmation when the hash stays unknown past the window', async () => {
    vi.useFakeTimers()
    mockSubmitTransaction.mockRejectedValue(horizonError(504))
    const call = vi.fn().mockRejectedValue(horizonError(404))
    mockTransactions.mockReturnValue({ transaction: () => ({ call }) })

    const promise = sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      recipient.publicKey(),
      '10',
    )
    const assertion = expect(promise).resolves.toMatchObject({
      status: 'pending_confirmation',
    })

    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(2_000)
    }
    await assertion
    vi.useRealTimers()
  })

  it('throws payment_failed on a hard submission failure', async () => {
    mockSubmitTransaction.mockRejectedValue(
      horizonError(400, { operations: ['op_malformed'] }),
    )
    const err = await sendUSDCPayment(
      sender.publicKey(),
      sender.secret(),
      recipient.publicKey(),
      '10',
    ).catch((e) => e)

    expect(err).toBeInstanceOf(StellarOperationError)
    expect(err.type).toBe('payment_failed')
  })
})

describe('debitDelegatedUSDC', () => {
  it('maps op_underfunded to insufficient_funds with preserved cause', async () => {
    const horizonErr = horizonError(400, { operations: ['op_underfunded'] })
    mockSubmitTransaction.mockRejectedValue(horizonErr)

    const err = await debitDelegatedUSDC(
      sender.secret(),
      sender.publicKey(),
      recipient.publicKey(),
      '10',
    ).catch((e) => e)

    expect(err).toBeInstanceOf(Error)
    expect(err.type).toBe('insufficient_funds')
    expect(err.cause).toBe(horizonErr)
    expect(err.resultCodes?.operations).toEqual(['op_underfunded'])
  })
})

describe('submitMultisigPaymentWithRetry', () => {
  it('returns pending_confirmation without rebuilding while the hash is unresolved', async () => {
    vi.useFakeTimers()
    mockSubmitTransaction.mockRejectedValue(horizonError(504))
    const call = vi.fn().mockRejectedValue(horizonError(404))
    mockTransactions.mockReturnValue({ transaction: () => ({ call }) })

    const promise = submitMultisigPaymentWithRetry(
      sender.secret(),
      recipient.publicKey(),
      '10',
    )
    const assertion = expect(promise).resolves.toMatchObject({
      status: 'pending_confirmation',
    })

    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(2_000)
    }
    await assertion

    // The in-flight transaction was never rebuilt or resubmitted.
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(1)
    expect(mockLoadAccount).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('still retries sequence collisions against a fresh account', async () => {
    mockSubmitTransaction
      .mockRejectedValueOnce(horizonError(400, { transaction: 'tx_bad_seq' }))
      .mockResolvedValueOnce({ hash: 'retry-hash' })

    const result = await submitMultisigPaymentWithRetry(
      sender.secret(),
      recipient.publicKey(),
      '10',
    )

    expect(result).toEqual({ status: 'confirmed', hash: 'retry-hash' })
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(2)
    expect(mockLoadAccount).toHaveBeenCalledTimes(2)
  })
})

const issuer = Keypair.random().publicKey()
const EURT = new Asset('EURT', issuer)
const USDC = new Asset('USDC', issuer)

function quoteFor(sourceAmount: string, path: Asset[] = []): PathPaymentQuote {
  return {
    sourceAsset: EURT,
    sourceAmount,
    destinationAsset: USDC,
    destinationAmount: '10',
    path,
  }
}

describe('payment result code translation', () => {
  const builders: [string, () => Promise<unknown>][] = [
    [
      'sendUSDCPayment',
      () => sendUSDCPayment(sender.publicKey(), sender.secret(), recipient.publicKey(), '10'),
    ],
    [
      'debitDelegatedUSDC',
      () => debitDelegatedUSDC(sender.secret(), sender.publicKey(), recipient.publicKey(), '10'),
    ],
    [
      'sendPathPayment',
      () =>
        sendPathPayment(
          sender.secret(), recipient.publicKey(), EURT, '20', USDC, '10', undefined, undefined,
          { quote: quoteFor('20') },
        ),
    ],
    [
      'issueSoulboundBadge',
      () => issueSoulboundBadge(sender.secret(), recipient.publicKey(), 'BADGE'),
    ],
    [
      'submitMultisigPaymentWithRetry',
      () => submitMultisigPaymentWithRetry(sender.secret(), recipient.publicKey(), '10'),
    ],
  ]

  const codes = [
    ['op_underfunded', 'insufficient_funds'],
    ['op_no_destination', 'no_destination'],
    ['op_no_trust', 'no_trustline'],
    ['op_line_full', 'line_full'],
    ['op_over_source_max', 'slippage_exceeded'],
    ['op_something_new', 'payment_failed'],
  ]

  describe.each(builders)('%s', (_name, pay) => {
    it.each(codes)('maps %s to %s', async (code, type) => {
      const cause = horizonError(400, { transaction: 'tx_failed', operations: [code] })
      mockSubmitTransaction.mockRejectedValue(cause)

      const err = (await pay().catch((e) => e)) as StellarOperationError

      expect(err).toBeInstanceOf(StellarOperationError)
      expect(err.type).toBe(type)
      expect(err.cause).toBe(cause)
      expect(err.resultCodes?.operations).toEqual([code])
    })
  })

  it('keeps an unknown code in the message', async () => {
    mockSubmitTransaction.mockRejectedValue(
      horizonError(400, { operations: ['op_something_new'] }),
    )
    await expect(builders[0][1]()).rejects.toThrow('op_something_new')
  })

  it('reads the failing operation past preceding successes', async () => {
    mockSubmitTransaction.mockRejectedValue(
      horizonError(400, { operations: ['op_success', 'op_no_trust'] }),
    )
    await expect(builders[0][1]()).rejects.toMatchObject({ type: 'no_trustline' })
  })
})

function pathRecord(sourceAmount: string, hops: string[] = [], source: Asset = EURT) {
  return {
    source_asset_type: source.getAssetType(),
    source_asset_code: source.isNative() ? undefined : source.getCode(),
    source_asset_issuer: source.isNative() ? undefined : source.getIssuer(),
    source_amount: sourceAmount,
    path: hops.map((code) =>
      code === 'XLM'
        ? { asset_type: 'native' }
        : { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer },
    ),
  }
}

function mockPaths(records: ReturnType<typeof pathRecord>[]) {
  const limit = vi.fn(() => ({ call: async () => ({ records }) }))
  mockStrictReceivePaths.mockReturnValue({ limit })
  return limit
}

describe('calculateStrictReceivePath', () => {
  const quote = () => calculateStrictReceivePath(EURT, USDC, '10', sender.publicKey())

  it('requests several paths and picks the lowest source amount', async () => {
    const limit = mockPaths([
      pathRecord('11.0000000'),
      pathRecord('9.9999999', ['XLM']),
      pathRecord('10.0000000', ['BTC']),
    ])

    const result = await quote()

    expect(limit.mock.calls[0]).not.toEqual([1])
    expect(result.sourceAmount).toBe('9.9999999')
    expect(result.path).toEqual([Asset.native()])
  })

  it('ignores cheaper paths that start from another asset', async () => {
    mockPaths([pathRecord('0.0001000', [], Asset.native()), pathRecord('11.0000000')])
    expect((await quote()).sourceAmount).toBe('11.0000000')
  })

  it('prefers fewer hops when the amounts tie', async () => {
    mockPaths([pathRecord('10.0000000', ['XLM', 'BTC']), pathRecord('10', ['BTC'])])
    expect((await quote()).path).toHaveLength(1)
  })

  it('fails when no path starts from the requested asset', async () => {
    mockPaths([pathRecord('1', [], Asset.native())])
    await expect(quote()).rejects.toMatchObject({ type: 'payment_failed' })
  })
})

describe('sendPathPayment', () => {
  const pay = (sendMax: string, options?: Parameters<typeof sendPathPayment>[8]) =>
    sendPathPayment(
      sender.secret(), recipient.publicKey(), EURT, sendMax, USDC, '10', undefined, undefined,
      options,
    )
  const submitted = () => mockSubmitTransaction.mock.calls[0][0] as Transaction

  beforeEach(() => {
    mockSubmitTransaction.mockResolvedValue({ hash: 'path-hash' })
  })

  it.each(['100', '100.5', '101'])('accepts sendMax %s for a quote of 100', async (sendMax) => {
    await expect(pay(sendMax, { quote: quoteFor('100') })).resolves.toBe('path-hash')
  })

  it.each([
    ['below the quote', '99.9999999'],
    ['above the tolerance', '101.0000001'],
  ])('rejects sendMax %s', async (_label, sendMax) => {
    await expect(pay(sendMax, { quote: quoteFor('100') })).rejects.toMatchObject({
      type: 'slippage_exceeded',
    })
    expect(mockSubmitTransaction).not.toHaveBeenCalled()
  })

  it('honors a custom slippage tolerance', async () => {
    const quote = quoteFor('100')
    await expect(pay('105', { quote, slippageBps: 500 })).resolves.toBe('path-hash')
    await expect(pay('100.1', { quote, slippageBps: 0 })).rejects.toMatchObject({
      type: 'slippage_exceeded',
    })
    await expect(pay('100', { quote, slippageBps: -1 })).rejects.toThrow('Slippage tolerance')
  })

  it('checks a fresh quote and uses its path when none is supplied', async () => {
    mockPaths([pathRecord('120'), pathRecord('100', ['XLM'])])

    await expect(pay('120')).rejects.toMatchObject({ type: 'slippage_exceeded' })
    await expect(pay('100')).resolves.toBe('path-hash')
    expect(submitted().operations[0]).toMatchObject({ path: [Asset.native()] })
  })

  it('rejects a quote for a different payment', async () => {
    const quote = { ...quoteFor('100'), destinationAmount: '11' }
    await expect(pay('100', { quote })).rejects.toThrow('does not match')
  })

  it('attaches a sanitized memo', async () => {
    await pay('100', { quote: quoteFor('100'), memo: `  ${'a'.repeat(25)}😀` })

    expect(submitted().memo.type).toBe('text')
    expect(String(submitted().memo.value)).toBe('a'.repeat(25))
  })

  it('omits the memo when none is given', async () => {
    await pay('100', { quote: quoteFor('100') })
    expect(submitted().memo.type).toBe('none')
  })

  it('pays a muxed destination and still enforces slippage', async () => {
    const muxed = new MuxedAccount(new Account(recipient.publicKey(), '0'), '424242').accountId()
    const payMuxed = (sendMax: string) =>
      sendPathPayment(
        sender.secret(), muxed, EURT, sendMax, USDC, '10', undefined, undefined,
        { quote: quoteFor('100') },
      )

    await expect(payMuxed('102')).rejects.toMatchObject({ type: 'slippage_exceeded' })
    await expect(payMuxed('100')).resolves.toBe('path-hash')
    expect(submitted().operations[0]).toMatchObject({ destination: recipient.publicKey() })
    expect(submitted().memo.type).toBe('id')
    expect(String(submitted().memo.value)).toBe('424242')
  })
})
