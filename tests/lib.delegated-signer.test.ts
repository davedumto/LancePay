import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

const store = new Map<string, { value: string; updatedBy: string | null }>()

vi.mock('@/lib/db', () => ({
  prisma: {
    systemConfig: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
        const row = store.get(where.key)
        return row ? { key: where.key, ...row } : null
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const existing = store.get(where.key)
        const row = existing
          ? { ...existing, ...update }
          : { value: create.value, updatedBy: create.updatedBy ?? null }
        store.set(where.key, row)
        return { key: where.key, ...row }
      }),
    },
  },
}))

import {
  resolveDelegatedSigners,
  getActiveDelegatedSigner,
  getDelegatedSignerPublicKeys,
  recordDelegatedSignerRotation,
} from '@/lib/delegated-signer'

const primary = Keypair.random()
const previous = Keypair.random()
const unrelated = Keypair.random()

const envWith = (overrides: Record<string, string | undefined> = {}) =>
  ({
    WITHDRAWAL_DELEGATE_SECRET_KEY: primary.secret(),
    TREASURY_WALLET_ADDRESS: unrelated.publicKey(),
    ...overrides,
  }) as NodeJS.ProcessEnv

beforeEach(() => {
  store.clear()
  vi.unstubAllEnvs()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolveDelegatedSigners', () => {
  it('returns the primary signer with its public key', () => {
    const signers = resolveDelegatedSigners(envWith())
    expect(signers).toHaveLength(1)
    expect(signers[0].keyId).toBe('primary')
    expect(signers[0].publicKey).toBe(primary.publicKey())
  })

  it('supports rotation overlap: primary and previous are both returned, primary first', () => {
    const signers = resolveDelegatedSigners(
      envWith({ WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS: previous.secret() }),
    )
    expect(signers.map((s) => s.keyId)).toEqual(['primary', 'previous'])
    expect(signers[1].publicKey).toBe(previous.publicKey())
  })

  it('falls back to the previous key when only it is configured', () => {
    const signers = resolveDelegatedSigners(
      envWith({
        WITHDRAWAL_DELEGATE_SECRET_KEY: undefined,
        WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS: previous.secret(),
      }),
    )
    expect(signers).toHaveLength(1)
    expect(signers[0].keyId).toBe('previous')
  })

  it('dedupes when both env vars hold the same secret', () => {
    const signers = resolveDelegatedSigners(
      envWith({ WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS: primary.secret() }),
    )
    expect(signers).toHaveLength(1)
  })

  it('skips an invalid secret with a warning instead of throwing', () => {
    const signers = resolveDelegatedSigners(
      envWith({ WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS: 'not-a-secret' }),
    )
    expect(signers.map((s) => s.keyId)).toEqual(['primary'])
  })
})

describe('getActiveDelegatedSigner / getDelegatedSignerPublicKeys', () => {
  it('prefers the primary key during overlap', () => {
    const env = envWith({ WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS: previous.secret() })
    expect(getActiveDelegatedSigner(env)?.keyId).toBe('primary')
    expect(getDelegatedSignerPublicKeys(env)).toEqual([
      primary.publicKey(),
      previous.publicKey(),
    ])
  })
})

describe('recordDelegatedSignerRotation', () => {
  it('appends a durable audit entry with actor, key id and active signer set', async () => {
    vi.stubEnv('WITHDRAWAL_DELEGATE_SECRET_KEY', primary.secret())
    vi.stubEnv('WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS', previous.secret())

    const record = await recordDelegatedSignerRotation({
      keyId: 'primary',
      actor: 'ops@example.com',
      note: 'Q1 rotation',
    })

    expect(record.keyId).toBe('primary')
    expect(record.publicKey).toBe(primary.publicKey())
    expect(record.actor).toBe('ops@example.com')
    expect(record.signers).toHaveLength(2)

    const stored = JSON.parse(store.get('audit.delegatedSignerRotations')!.value)
    expect(stored).toHaveLength(1)
    expect(stored[0].actor).toBe('ops@example.com')
  })

  it('accumulates multiple rotation events', async () => {
    vi.stubEnv('WITHDRAWAL_DELEGATE_SECRET_KEY', primary.secret())
    await recordDelegatedSignerRotation({ keyId: 'primary', actor: 'a@x.com' })
    await recordDelegatedSignerRotation({ keyId: 'primary', actor: 'b@x.com' })

    const stored = JSON.parse(store.get('audit.delegatedSignerRotations')!.value)
    expect(stored).toHaveLength(2)
    expect(stored[1].actor).toBe('b@x.com')
  })

  it('rejects an unknown keyId', async () => {
    vi.stubEnv('WITHDRAWAL_DELEGATE_SECRET_KEY', primary.secret())
    await expect(
      recordDelegatedSignerRotation({ keyId: 'previous', actor: 'a@x.com' }),
    ).rejects.toThrow('No delegated signer configured')
  })
})
