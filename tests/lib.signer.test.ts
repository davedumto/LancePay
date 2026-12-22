import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

const mocks = vi.hoisted(() => ({
  decrypt: vi.fn(),
}))

vi.mock('@/lib/crypto', () => ({
  decrypt: mocks.decrypt,
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}))

import {
  collectiveWalletSigner,
  KmsBackedSigner,
  KmsSignerNotConfiguredError,
  LocalDecryptingSigner,
} from '@/lib/signer'
import { executeApprovedMultisigPayment } from '@/lib/collective-execution'

const originalEnv = { ...process.env }

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.COLLECTIVE_WALLET_SIGNER_BACKEND
  delete process.env.COLLECTIVE_WALLET_KMS_KEY_ID
  delete process.env.COLLECTIVE_WALLET_KMS_PUBLIC_KEY
})

afterEach(() => {
  process.env = { ...originalEnv }
})

describe('collectiveWalletSigner', () => {
  it('defaults to the local decrypting backend', () => {
    const keypair = Keypair.random()
    mocks.decrypt.mockReturnValue(keypair.secret())

    const signer = collectiveWalletSigner({ encryptedSecretKey: 'iv:ciphertext' })

    expect(signer).toBeInstanceOf(LocalDecryptingSigner)
    // Decryption is deferred until the signer is actually used.
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(signer.publicKey()).toBe(keypair.publicKey())
    expect(mocks.decrypt).toHaveBeenCalledTimes(1)
    // Cached: a second operation does not decrypt again.
    expect(signer.publicKey()).toBe(keypair.publicKey())
    expect(mocks.decrypt).toHaveBeenCalledTimes(1)
  })

  it('throws when the wallet has no encrypted secret key in local mode', () => {
    expect(() => collectiveWalletSigner({ encryptedSecretKey: null })).toThrow(
      'no signing key configured'
    )
    expect(mocks.decrypt).not.toHaveBeenCalled()
  })

  it('returns a KMS-backed signer without reading the encrypted secret', () => {
    process.env.COLLECTIVE_WALLET_SIGNER_BACKEND = 'kms'
    process.env.COLLECTIVE_WALLET_KMS_KEY_ID = 'kms-key-1'
    process.env.COLLECTIVE_WALLET_KMS_PUBLIC_KEY = 'GABC123'
    mocks.decrypt.mockImplementation(() => {
      throw new Error('decrypt must not be called in kms mode')
    })

    const signer = collectiveWalletSigner({ encryptedSecretKey: 'iv:ciphertext' })

    expect(signer).toBeInstanceOf(KmsBackedSigner)
    expect(signer.publicKey()).toBe('GABC123')
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(() => signer.signDecorated(Buffer.alloc(4))).toThrow(KmsSignerNotConfiguredError)
  })

  it('requires COLLECTIVE_WALLET_KMS_KEY_ID in kms mode', () => {
    process.env.COLLECTIVE_WALLET_SIGNER_BACKEND = 'kms'
    expect(() => collectiveWalletSigner({ encryptedSecretKey: 'iv:x' })).toThrow(
      'COLLECTIVE_WALLET_KMS_KEY_ID'
    )
  })
})

describe('executeApprovedMultisigPayment', () => {
  const payment = {
    destinationAddress: 'GDESTINATION',
    amountUsdc: '100.00',
    memo: 'invoice-1',
  }

  it('passes a signer (not a secret) to the submit function', async () => {
    process.env.COLLECTIVE_WALLET_SIGNER_BACKEND = 'kms'
    process.env.COLLECTIVE_WALLET_KMS_KEY_ID = 'kms-key-1'
    process.env.COLLECTIVE_WALLET_KMS_PUBLIC_KEY = 'GABC123'
    mocks.decrypt.mockImplementation(() => {
      throw new Error('decrypt must not be called in kms mode')
    })

    const submit = vi.fn().mockResolvedValue({ hash: 'tx-hash', status: 'confirmed' })

    const result = await executeApprovedMultisigPayment(
      { encryptedSecretKey: 'iv:ciphertext' },
      payment,
      { submit }
    )

    expect(result.hash).toBe('tx-hash')
    expect(submit).toHaveBeenCalledTimes(1)
    const [signer, destination, amount, memo] = submit.mock.calls[0]
    expect(signer).toBeInstanceOf(KmsBackedSigner)
    expect(typeof signer.publicKey).toBe('function')
    expect(typeof signer.signDecorated).toBe('function')
    expect(destination).toBe(payment.destinationAddress)
    expect(amount).toBe(payment.amountUsdc)
    expect(memo).toBe(payment.memo)
    // The execution code never read the stored secret.
    expect(mocks.decrypt).not.toHaveBeenCalled()
  })

  it('local backend resolves a decrypting signer lazily inside the signer', async () => {
    const keypair = Keypair.random()
    mocks.decrypt.mockReturnValue(keypair.secret())

    const submit = vi.fn().mockResolvedValue({ hash: 'tx-hash', status: 'confirmed' })

    await executeApprovedMultisigPayment(
      { encryptedSecretKey: 'iv:ciphertext' },
      payment,
      { submit }
    )

    const [signer] = submit.mock.calls[0]
    expect(signer).toBeInstanceOf(LocalDecryptingSigner)
    // The submit function received a signer object, not the raw secret.
    expect(signer).not.toBe(keypair.secret())
    expect(typeof signer).not.toBe('string')
    // Secret materializes only when the signer is used for a signature.
    expect(signer.publicKey()).toBe(keypair.publicKey())
    expect(mocks.decrypt).toHaveBeenCalledTimes(1)
  })
})
