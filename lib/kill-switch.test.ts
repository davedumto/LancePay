import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  assertKillSwitchDisengaged,
  invalidateKillSwitchCache,
  isKillSwitchEngaged,
  killSwitchGuard,
  KillSwitchEngagedError,
  KILL_SWITCH_ENGAGED_CODE,
  KILL_SWITCH_RETRY_AFTER_SECONDS,
} from './kill-switch'
import { prisma } from './db'
import { sharedCache } from './shared-cache'

vi.mock('./db', () => ({
  prisma: {
    killSwitch: {
      findUnique: vi.fn(),
    },
  },
}))

const KEY = 'withdrawals'

function mockSwitchRow(status: string, incidentRef: string | null = null) {
  vi.mocked(prisma.killSwitch.findUnique).mockResolvedValue({
    status,
    incidentRef,
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  sharedCache.clear()
})

describe('assertKillSwitchDisengaged', () => {
  it('throws KillSwitchEngagedError when the switch is engaged', async () => {
    mockSwitchRow('engaged', 'INC-42')

    await expect(assertKillSwitchDisengaged(KEY)).rejects.toMatchObject({
      name: 'KillSwitchEngagedError',
      code: KILL_SWITCH_ENGAGED_CODE,
      key: KEY,
      incidentRef: 'INC-42',
      retryAfterSeconds: KILL_SWITCH_RETRY_AFTER_SECONDS,
    })
    await expect(assertKillSwitchDisengaged(KEY)).rejects.toBeInstanceOf(KillSwitchEngagedError)
  })

  it('resolves when the switch is disengaged', async () => {
    mockSwitchRow('disengaged')
    await expect(assertKillSwitchDisengaged(KEY)).resolves.toBeUndefined()
  })

  it('resolves when no switch row exists', async () => {
    vi.mocked(prisma.killSwitch.findUnique).mockResolvedValue(null)
    await expect(assertKillSwitchDisengaged(KEY)).resolves.toBeUndefined()
  })

  it('caches the disengaged state briefly instead of hitting the DB every call', async () => {
    mockSwitchRow('disengaged')
    await assertKillSwitchDisengaged(KEY)
    await assertKillSwitchDisengaged(KEY)
    await assertKillSwitchDisengaged(KEY)
    expect(prisma.killSwitch.findUnique).toHaveBeenCalledTimes(1)
  })

  it('picks up an engaged state after the cache is invalidated', async () => {
    mockSwitchRow('disengaged')
    await assertKillSwitchDisengaged(KEY)
    expect(prisma.killSwitch.findUnique).toHaveBeenCalledTimes(1)

    // Admin engages the switch out-of-band; stale cache still says disengaged.
    mockSwitchRow('engaged', 'INC-7')
    await expect(assertKillSwitchDisengaged(KEY)).resolves.toBeUndefined()

    invalidateKillSwitchCache(KEY)
    await expect(assertKillSwitchDisengaged(KEY)).rejects.toBeInstanceOf(KillSwitchEngagedError)
    expect(prisma.killSwitch.findUnique).toHaveBeenCalledTimes(2)
  })

  it('honours an engaged state primed into the cache by the admin engage route', async () => {
    // Mirrors app/api/admin/kill-switches/[key]/engage which writes
    // `killswitch:<key>` directly into sharedCache.
    sharedCache.set(`killswitch:${KEY}`, {
      status: 'engaged',
      incidentRef: 'INC-9',
      engagedAt: new Date().toISOString(),
      subsystem: KEY,
    })

    await expect(assertKillSwitchDisengaged(KEY)).rejects.toBeInstanceOf(KillSwitchEngagedError)
    expect(prisma.killSwitch.findUnique).not.toHaveBeenCalled()
  })
})

describe('isKillSwitchEngaged', () => {
  it('returns true only while engaged', async () => {
    mockSwitchRow('engaged')
    await expect(isKillSwitchEngaged(KEY)).resolves.toBe(true)

    sharedCache.clear()
    mockSwitchRow('disengaged')
    await expect(isKillSwitchEngaged(KEY)).resolves.toBe(false)
  })
})

describe('killSwitchGuard', () => {
  it('returns null while disengaged', async () => {
    mockSwitchRow('disengaged')
    await expect(killSwitchGuard(KEY)).resolves.toBeNull()
  })

  it('returns a 503 response with a stable code and Retry-After while engaged', async () => {
    mockSwitchRow('engaged', 'INC-42')
    const response = await killSwitchGuard(KEY)

    expect(response).not.toBeNull()
    expect(response!.status).toBe(503)
    expect(response!.headers.get('retry-after')).toBe(String(KILL_SWITCH_RETRY_AFTER_SECONDS))

    const body = await response!.json()
    expect(body.code).toBe(KILL_SWITCH_ENGAGED_CODE)
    expect(body.killSwitch).toBe(KEY)
    expect(body.incidentRef).toBe('INC-42')
  })

  it('rethrows non-kill-switch errors instead of failing open', async () => {
    vi.mocked(prisma.killSwitch.findUnique).mockRejectedValue(new Error('db down'))
    await expect(killSwitchGuard(KEY)).rejects.toThrow('db down')
  })
})
