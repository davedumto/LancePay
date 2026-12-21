import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SANDBOX_SEED,
  SandboxProductionGuardError,
  assertSandboxSeedingAllowed,
  generateSandboxDataset,
} from './sandbox-seed'

describe('generateSandboxDataset', () => {
  it('produces the same dataset for the same session id and seed', () => {
    const a = generateSandboxDataset('session-1', 'fixed-seed')
    const b = generateSandboxDataset('session-1', 'fixed-seed')
    expect(a).toEqual(b)
  })

  it('reseeding with a different seed produces a different dataset', () => {
    const a = generateSandboxDataset('session-1', 'seed-a')
    const b = generateSandboxDataset('session-1', 'seed-b')
    expect(a).not.toEqual(b)
  })

  it('namespaces every generated id by the session id', () => {
    const data = generateSandboxDataset('abc-123', DEFAULT_SANDBOX_SEED)
    for (const user of data.users) expect(user.id).toContain('abc-123')
    for (const wallet of data.wallets) expect(wallet.id).toContain('abc-123')
    for (const invoice of data.invoices) expect(invoice.id).toContain('abc-123')
  })

  it('two different sessions never collide on an id', () => {
    const a = generateSandboxDataset('session-a', DEFAULT_SANDBOX_SEED)
    const b = generateSandboxDataset('session-b', DEFAULT_SANDBOX_SEED)
    const aIds = new Set(a.users.map((u) => u.id))
    for (const user of b.users) expect(aIds.has(user.id)).toBe(false)
  })

  it('wallet addresses are valid Stellar ed25519 public keys', () => {
    const data = generateSandboxDataset('session-1', DEFAULT_SANDBOX_SEED)
    for (const wallet of data.wallets) {
      expect(wallet.address).toMatch(/^G[A-Z0-9]{55}$/)
    }
  })
})

describe('assertSandboxSeedingAllowed', () => {
  afterEach(() => {
    delete process.env.SANDBOX_ALLOW_PRODUCTION_SEED
  })

  it('allows seeding outside production', () => {
    expect(() => assertSandboxSeedingAllowed({ NODE_ENV: 'test' } as NodeJS.ProcessEnv)).not.toThrow()
    expect(() => assertSandboxSeedingAllowed({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).not.toThrow()
  })

  it('refuses to seed when NODE_ENV is production', () => {
    expect(() => assertSandboxSeedingAllowed({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(
      SandboxProductionGuardError
    )
  })

  it('allows seeding in production only with the explicit override', () => {
    expect(() =>
      assertSandboxSeedingAllowed({
        NODE_ENV: 'production',
        SANDBOX_ALLOW_PRODUCTION_SEED: 'true',
      } as NodeJS.ProcessEnv)
    ).not.toThrow()
  })

  it('does not accept a truthy-looking but non-"true" override value', () => {
    expect(() =>
      assertSandboxSeedingAllowed({
        NODE_ENV: 'production',
        SANDBOX_ALLOW_PRODUCTION_SEED: '1',
      } as NodeJS.ProcessEnv)
    ).toThrow(SandboxProductionGuardError)
  })

  it('generateSandboxDataset itself refuses to run in production', () => {
    const original = process.env.NODE_ENV
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(process.env as any).NODE_ENV = 'production'
    try {
      expect(() => generateSandboxDataset('session-1')).toThrow(SandboxProductionGuardError)
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(process.env as any).NODE_ENV = original
    }
  })
})
