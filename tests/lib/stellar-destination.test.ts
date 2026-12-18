import { describe, it, expect } from 'vitest'
import { Account, Keypair, MuxedAccount, StrKey } from '@stellar/stellar-sdk'
import {
  isValidStellarAddress,
  isValidMuxedAddress,
  validateDestination,
  StellarOperationError,
} from '@/lib/stellar'

describe('Stellar destination validation (#2079)', () => {
  const baseKeypair = Keypair.random()
  const basePublicKey = baseKeypair.publicKey()
  const muxedAddress = new MuxedAccount(
    new Account(basePublicKey, '0'),
    '424242',
  ).accountId()
  const contractAddress = StrKey.encodeContract(Buffer.alloc(32, 7))

  it('validates G addresses with isValidStellarAddress and validateDestination', () => {
    expect(isValidStellarAddress(basePublicKey)).toBe(true)
    expect(isValidMuxedAddress(basePublicKey)).toBe(false)

    const result = validateDestination(basePublicKey)
    expect(result).toEqual({
      address: basePublicKey,
      baseAccount: basePublicKey,
      isMuxed: false,
    })
  })

  it('validates and decodes M muxed addresses to baseAccount and muxedId', () => {
    expect(isValidMuxedAddress(muxedAddress)).toBe(true)
    expect(isValidStellarAddress(muxedAddress)).toBe(false)

    const result = validateDestination(muxedAddress)
    expect(result).toEqual({
      address: muxedAddress,
      baseAccount: basePublicKey,
      muxedId: '424242',
      isMuxed: true,
    })
  })

  it('rejects invalid checksum addresses', () => {
    const corruptedG = `${basePublicKey.slice(0, -1)}${basePublicKey.endsWith('A') ? 'B' : 'A'}`
    const corruptedM = `${muxedAddress.slice(0, -1)}${muxedAddress.endsWith('A') ? 'B' : 'A'}`

    expect(isValidStellarAddress(corruptedG)).toBe(false)
    expect(isValidMuxedAddress(corruptedM)).toBe(false)

    expect(() => validateDestination(corruptedG)).toThrowError(
      StellarOperationError,
    )
    expect(() => validateDestination(corruptedM)).toThrowError(
      StellarOperationError,
    )
  })

  it('rejects Soroban contract C addresses with a clear error', () => {
    expect(isValidStellarAddress(contractAddress)).toBe(false)
    expect(isValidMuxedAddress(contractAddress)).toBe(false)

    expect(() => validateDestination(contractAddress)).toThrowError(
      /Contract \(C\.\.\.\) addresses are not supported/,
    )
  })
})
