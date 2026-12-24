import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Account, Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

const mocks = vi.hoisted(() => ({
  submitTransaction: vi.fn(),
}))

vi.mock('./horizon-client', () => ({
  getHorizonServer: () => ({ submitTransaction: mocks.submitTransaction }),
  withHorizonReadRetry: (read: () => Promise<unknown>) => read(),
}))

const fundingKeypair = Keypair.random()

vi.mock('./server-env', () => ({
  getServerEnv: () => ({
    horizonUrl: 'https://horizon-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
    fundingSecret: fundingKeypair.secret(),
  }),
}))

import { submitFeeBumpTransaction, submitFeeBumpTransactionWithRetry } from './stellar-funding'

function buildInnerTxXdr(): string {
  const source = Keypair.random()
  const account = new Account(source.publicKey(), '1')
  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: 'Test SDF Network ; September 2015',
  })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(30)
    .build()
  tx.sign(source)
  return tx.toXDR()
}

function insufficientFeeError() {
  return {
    response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_insufficient_fee' } } } },
  }
}

function badSeqError() {
  return {
    response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } },
  }
}

beforeEach(() => {
  mocks.submitTransaction.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('submitFeeBumpTransaction', () => {
  it('surfaces the Horizon result code on failure', async () => {
    mocks.submitTransaction.mockRejectedValue(insufficientFeeError())
    const result = await submitFeeBumpTransaction(buildInnerTxXdr())
    expect(result.status).toBe('failed')
    expect(result.resultCode).toBe('tx_insufficient_fee')
  })
})

describe('submitFeeBumpTransactionWithRetry', () => {
  it('succeeds on the first attempt without retrying', async () => {
    mocks.submitTransaction.mockResolvedValue({ hash: 'tx-hash-1' })

    const result = await submitFeeBumpTransactionWithRetry(buildInnerTxXdr())

    expect(result).toMatchObject({ status: 'success', txHash: 'tx-hash-1', attempts: 1 })
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1)
  })

  it('retries with a doubled fee after tx_insufficient_fee and succeeds', async () => {
    mocks.submitTransaction
      .mockRejectedValueOnce(insufficientFeeError())
      .mockResolvedValueOnce({ hash: 'tx-hash-2' })

    const result = await submitFeeBumpTransactionWithRetry(buildInnerTxXdr(), { baseFeePerOperation: '10000' })

    expect(result).toMatchObject({ status: 'success', txHash: 'tx-hash-2', attempts: 2, finalFeePerOperation: '20000' })
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2)
  })

  it('stops retrying once maxRetries is reached under sustained surge pricing', async () => {
    mocks.submitTransaction.mockRejectedValue(insufficientFeeError())

    const result = await submitFeeBumpTransactionWithRetry(buildInnerTxXdr(), {
      baseFeePerOperation: '1000',
      maxRetries: 3,
    })

    expect(result).toMatchObject({ status: 'failed', attempts: 3, finalFeePerOperation: '4000' })
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(3)
  })

  it('does not retry a non-fee failure (e.g. tx_bad_seq)', async () => {
    mocks.submitTransaction.mockRejectedValue(badSeqError())

    const result = await submitFeeBumpTransactionWithRetry(buildInnerTxXdr(), { maxRetries: 3 })

    expect(result.status).toBe('failed')
    expect(result.attempts).toBe(1)
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1)
  })

  it('honors a custom maxRetries of 1 (no retries at all)', async () => {
    mocks.submitTransaction.mockRejectedValue(insufficientFeeError())

    const result = await submitFeeBumpTransactionWithRetry(buildInnerTxXdr(), { maxRetries: 1 })

    expect(result.attempts).toBe(1)
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(1)
  })
})
