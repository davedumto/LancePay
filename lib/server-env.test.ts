import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'
import { validateServerEnv } from './server-env'

function validEnv(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_STELLAR_NETWORK: 'testnet',
    NEXT_PUBLIC_STELLAR_HORIZON_URL: 'https://horizon-testnet.stellar.org',
    STELLAR_FUNDING_WALLET_SECRET: Keypair.random().secret(),
    NEXT_PUBLIC_PRIVY_APP_ID: 'privy-app-id',
    PRIVY_APP_SECRET: 'privy-app-secret',
    OFFRAMP_API_KEY: 'offramp-key',
    OFFRAMP_API_SECRET: 'offramp-secret',
    OFFRAMP_API_URL: 'https://offramp.example.test',
  }
}

describe('server environment validation', () => {
  it('accepts complete subsystem configuration', () => {
    expect(validateServerEnv(validEnv(), 'production').stellarNetwork).toBe('testnet')
  })

  it('uses the configured fee cap and mainnet Horizon default', () => {
    const env = validEnv()
    delete env.NEXT_PUBLIC_STELLAR_HORIZON_URL
    env.NEXT_PUBLIC_STELLAR_NETWORK = 'mainnet'
    env.STELLAR_FUNDING_WALLET_SECRET = Keypair.random().secret()
    env.NEXT_PUBLIC_USDC_ISSUER = Keypair.random().publicKey()
    env.STELLAR_MAX_FEE = '25000'

    const config = validateServerEnv(env, 'production')
    expect(config.maxFee).toBe(25_000)
    expect(config.horizonUrl).toBe('https://horizon.stellar.org')
  })

  it.each([
    ['Stellar', (env: Record<string, string | undefined>) => delete env.STELLAR_FUNDING_WALLET_SECRET],
    ['Privy', (env: Record<string, string | undefined>) => delete env.PRIVY_APP_SECRET],
    ['off-ramp', (env: Record<string, string | undefined>) => delete env.OFFRAMP_API_URL],
  ])('fails production startup for a missing %s group', (group, removeValue) => {
    const env = validEnv()
    removeValue(env)
    expect(() => validateServerEnv(env, 'production')).toThrow(group)
  })

  it('warns without throwing for incomplete development configuration', () => {
    const warn = vi.fn()
    expect(() => validateServerEnv({}, 'development', warn)).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('rejects invalid and inconsistent network values', () => {
    const invalid = validEnv()
    invalid.NEXT_PUBLIC_STELLAR_NETWORK = 'local'
    expect(() => validateServerEnv(invalid, 'production')).toThrow('NEXT_PUBLIC_STELLAR_NETWORK')

    const inconsistent = validEnv()
    inconsistent.STELLAR_NETWORK = 'mainnet'
    expect(() => validateServerEnv(inconsistent, 'production')).toThrow('different networks')
  })
})