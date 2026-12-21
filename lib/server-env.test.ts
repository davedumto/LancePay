import { Keypair, Networks } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'
import {
  DEPRECATED_STELLAR_NETWORK_ENV,
  PUBLIC_ENV_KEYS,
  SERVER_SECRET_ENV_KEYS,
  STELLAR_NETWORK_ENV,
  resolveStellarNetwork,
  validateServerEnv,
} from './server-env'

function validEnv(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_STELLAR_NETWORK: 'testnet',
    NEXT_PUBLIC_STELLAR_HORIZON_URL: 'https://horizon-testnet.stellar.org',
    STELLAR_FUNDING_WALLET_SECRET: Keypair.random().secret(),
    TREASURY_WALLET_ADDRESS: Keypair.random().publicKey(),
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

  it.each(['INVOICE_FX_LOCK_TTL_MINUTES', 'INVOICE_FX_LOCK_MAX_SNAPSHOT_AGE_MINUTES'])(
    'rejects a nonsense %s and warns about an out-of-bounds one',
    (name) => {
      for (const value of ['0', '-1', '1.5', '2h']) {
        expect(() => validateServerEnv({ ...validEnv(), [name]: value }, 'production')).toThrow(name)
      }

      const warn = vi.fn()
      validateServerEnv({ ...validEnv(), [name]: '99999999' }, 'production', warn)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(name))

      warn.mockClear()
      validateServerEnv({ ...validEnv(), [name]: '60' }, 'production', warn)
      validateServerEnv({ ...validEnv(), [name]: '' }, 'production', warn)
      expect(warn).not.toHaveBeenCalled()
    },
  )

  it('rejects invalid network values', () => {
    const invalid = validEnv()
    invalid.NEXT_PUBLIC_STELLAR_NETWORK = 'local'
    expect(() => validateServerEnv(invalid, 'production')).toThrow('NEXT_PUBLIC_STELLAR_NETWORK')
  })

  it('exposes the treasury wallet address on the resolved config', () => {
    const env = validEnv()
    const config = validateServerEnv(env, 'production')
    expect(config.treasuryWalletAddress).toBe(env.TREASURY_WALLET_ADDRESS)
  })

  it('fails production startup when TREASURY_WALLET_ADDRESS is missing', () => {
    const env = validEnv()
    delete env.TREASURY_WALLET_ADDRESS
    expect(() => validateServerEnv(env, 'production')).toThrow('TREASURY_WALLET_ADDRESS')
  })

  it('fails production startup when TREASURY_WALLET_ADDRESS is malformed', () => {
    const env = validEnv()
    env.TREASURY_WALLET_ADDRESS = 'GTREASURYADDRESS'
    expect(() => validateServerEnv(env, 'production')).toThrow('TREASURY_WALLET_ADDRESS')
  })

  it('warns when the treasury address equals the funding wallet', () => {
    const funding = Keypair.random()
    const env = validEnv()
    env.STELLAR_FUNDING_WALLET_SECRET = funding.secret()
    env.TREASURY_WALLET_ADDRESS = funding.publicKey()

    const warn = vi.fn()
    expect(() => validateServerEnv(env, 'production', warn)).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('equals the funding wallet'))
  })
})

describe('resolveStellarNetwork', () => {
  it('uses the canonical variable when only it is set', () => {
    const warn = vi.fn()
    expect(resolveStellarNetwork({ [STELLAR_NETWORK_ENV]: 'mainnet' }, warn)).toBe('mainnet')
    expect(warn).not.toHaveBeenCalled()
  })

  it('accepts the legacy alias when it is the only value, including "public"', () => {
    const warn = vi.fn()
    expect(resolveStellarNetwork({ [DEPRECATED_STELLAR_NETWORK_ENV]: 'public' }, warn)).toBe('mainnet')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain(DEPRECATED_STELLAR_NETWORK_ENV)
    expect(warn.mock.calls[0]![0]).toContain('deprecated')
  })

  it('does not warn when both variables agree', () => {
    const warn = vi.fn()
    expect(
      resolveStellarNetwork(
        { [STELLAR_NETWORK_ENV]: 'testnet', [DEPRECATED_STELLAR_NETWORK_ENV]: 'testnet' },
        warn,
      ),
    ).toBe('testnet')
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns and prefers the canonical variable when both are set and disagree', () => {
    const warn = vi.fn()
    expect(
      resolveStellarNetwork(
        { [STELLAR_NETWORK_ENV]: 'testnet', [DEPRECATED_STELLAR_NETWORK_ENV]: 'mainnet' },
        warn,
      ),
    ).toBe('testnet')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('different network')
    expect(warn.mock.calls[0]![0]).toContain(STELLAR_NETWORK_ENV)
  })

  it('returns undefined when neither variable is set', () => {
    const warn = vi.fn()
    expect(resolveStellarNetwork({}, warn)).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('resolved network config', () => {
  it('exposes a single passphrase and Horizon URL for both consumers', () => {
    const env = validEnv()
    env[STELLAR_NETWORK_ENV] = 'mainnet'
    env[DEPRECATED_STELLAR_NETWORK_ENV] = 'public'
    env.NEXT_PUBLIC_STELLAR_HORIZON_URL = 'https://horizon.stellar.org'
    env.NEXT_PUBLIC_USDC_ISSUER = Keypair.random().publicKey()

    const config = validateServerEnv(env, 'production', vi.fn())
    expect(config.networkPassphrase).toBe(Networks.PUBLIC)
    expect(config.horizonUrl).toBe('https://horizon.stellar.org')
  })

  it('resolves the passphrase from the legacy alias alone', () => {
    const env = validEnv()
    delete env[STELLAR_NETWORK_ENV]
    env[DEPRECATED_STELLAR_NETWORK_ENV] = 'testnet'

    const warn = vi.fn()
    const config = validateServerEnv(env, 'production', warn)
    expect(config.stellarNetwork).toBe('testnet')
    expect(config.networkPassphrase).toBe(Networks.TESTNET)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated'))
  })
})
describe('public/server schema sections (#2244)', () => {
  it('every public key starts with NEXT_PUBLIC_', () => {
    for (const key of PUBLIC_ENV_KEYS) {
      expect(key.startsWith('NEXT_PUBLIC_')).toBe(true)
    }
  })

  it('no server-secret key starts with NEXT_PUBLIC_', () => {
    for (const key of SERVER_SECRET_ENV_KEYS) {
      expect(key.startsWith('NEXT_PUBLIC_')).toBe(false)
    }
  })

  it('the two sections do not overlap', () => {
    const overlap = PUBLIC_ENV_KEYS.filter((key) => SERVER_SECRET_ENV_KEYS.includes(key))
    expect(overlap).toEqual([])
  })

  it('validation still treats missing required groups the same as before the split', () => {
    const env = validEnv()
    delete env.NEXT_PUBLIC_PRIVY_APP_ID
    delete env.PRIVY_APP_SECRET

    expect(() => validateServerEnv(env, 'production', vi.fn())).toThrow(/Privy/)
  })

  it('validation still accepts a fully-populated environment after the split', () => {
    expect(() => validateServerEnv(validEnv(), 'production', vi.fn())).not.toThrow()
  })
})
