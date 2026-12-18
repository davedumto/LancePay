import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fees: [] as string[],
  getDynamicFee: vi.fn<() => Promise<string>>(),
  server: {
    loadAccount: vi.fn(),
    fetchBaseFee: vi.fn(async () => 100),
    submitTransaction: vi.fn(),
  },
}))

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  class CapturingTransactionBuilder {
    constructor(_account: unknown, options: { fee: string }) {
      mocks.fees.push(options.fee)
    }

    addOperation() { return this }
    addMemo() { return this }
    setTimeout() { return this }
    build() {
      return { sign: vi.fn(), toXDR: () => 'unsigned-xdr' }
    }
  }
  return { ...actual, TransactionBuilder: CapturingTransactionBuilder }
})

vi.mock('./fee-estimation', () => ({ getDynamicFee: mocks.getDynamicFee }))
vi.mock('./horizon-client', () => ({ getHorizonServer: () => mocks.server }))
vi.mock('./server-env', () => ({
  getServerEnv: () => ({
    stellarNetwork: 'testnet',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    usdcCode: 'USDC',
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  }),
}))

import { Asset, Keypair } from '@stellar/stellar-sdk'
import {
  addTrustline,
  configureBadgeIssuer,
  debitDelegatedUSDC,
  issueSoulboundBadge,
  prepareBadgeTrustlineXdr,
  removeTrustline,
  sendPathPayment,
  sendUSDCPayment,
  submitMultisigPaymentWithRetry,
} from './stellar'

beforeEach(() => {
  mocks.fees.length = 0
  mocks.getDynamicFee.mockReset().mockResolvedValue('777')
  mocks.server.loadAccount.mockReset().mockResolvedValue({})
  mocks.server.submitTransaction.mockReset().mockResolvedValue({ hash: 'tx-hash' })
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

async function buildEveryStellarTransaction(feeOverride?: string): Promise<void> {
  const source = Keypair.random()
  const recipient = Keypair.random()
  const issuer = Keypair.random()
  const sendAsset = new Asset('EURT', issuer.publicKey())
  const destinationAsset = new Asset('USDC', issuer.publicKey())

  await sendUSDCPayment(source.publicKey(), source.secret(), recipient.publicKey(), '1', undefined, feeOverride)
  await debitDelegatedUSDC(source.secret(), source.publicKey(), recipient.publicKey(), '1', undefined, feeOverride)
  await prepareBadgeTrustlineXdr(recipient.publicKey(), issuer.publicKey(), 'BADGE', undefined, feeOverride)
  await issueSoulboundBadge(issuer.secret(), recipient.publicKey(), 'BADGE', undefined, feeOverride)
  await configureBadgeIssuer(issuer.secret(), feeOverride)
  await addTrustline(source.secret(), 'USDC', issuer.publicKey(), feeOverride)
  await removeTrustline(source.secret(), 'USDC', issuer.publicKey(), feeOverride)
  await sendPathPayment(source.secret(), recipient.publicKey(), sendAsset, '2', destinationAsset, '1', undefined, feeOverride, {
    quote: { sourceAsset: sendAsset, sourceAmount: '2', destinationAsset, destinationAmount: '1', path: [] },
  })
  await submitMultisigPaymentWithRetry(source.secret(), recipient.publicKey(), '1', undefined, undefined, feeOverride)
}

describe('Stellar transaction fees', () => {
  it('uses the dynamic fee for all transaction builders', async () => {
    await buildEveryStellarTransaction()

    expect(mocks.fees).toHaveLength(10)
    expect(mocks.fees).toEqual(Array(10).fill('777'))
    expect(mocks.getDynamicFee).toHaveBeenCalledTimes(10)
  })

  it('uses the fee estimator fallback across all builders when Horizon is unavailable', async () => {
    mocks.getDynamicFee.mockResolvedValue('100')

    await buildEveryStellarTransaction()

    expect(mocks.fees).toHaveLength(10)
    expect(mocks.fees).toEqual(Array(10).fill('100'))
  })

  it('honors an explicit caller fee override', async () => {
    await buildEveryStellarTransaction('42')

    expect(mocks.fees).toEqual(Array(10).fill('42'))
    expect(mocks.getDynamicFee).not.toHaveBeenCalled()
  })
})