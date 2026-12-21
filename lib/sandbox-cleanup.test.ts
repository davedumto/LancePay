import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SANDBOX_CLEANUP_GRACE_MS, cleanupExpiredSandboxSessions } from './sandbox-cleanup'

describe('cleanupExpiredSandboxSessions', () => {
  const deleteMany = vi.fn()
  const prisma = { sandboxSession: { deleteMany } } as any

  beforeEach(() => {
    deleteMany.mockReset()
    deleteMany.mockResolvedValue({ count: 0 })
    vi.useRealTimers()
  })

  it('deletes sessions whose expiresAt is older than the grace period', async () => {
    deleteMany.mockResolvedValue({ count: 3 })
    const result = await cleanupExpiredSandboxSessions(prisma)

    expect(result).toEqual({ deletedCount: 3 })
    const where = deleteMany.mock.calls[0][0].where
    expect(where.expiresAt.lte).toBeInstanceOf(Date)
    expect(where.expiresAt.lte.getTime()).toBeLessThanOrEqual(Date.now() - SANDBOX_CLEANUP_GRACE_MS + 1000)
  })

  it('uses a custom grace period when provided', async () => {
    const customGraceMs = 60 * 60 * 1000
    await cleanupExpiredSandboxSessions(prisma, customGraceMs)

    const where = deleteMany.mock.calls[0][0].where
    const expectedThreshold = Date.now() - customGraceMs
    expect(Math.abs(where.expiresAt.lte.getTime() - expectedThreshold)).toBeLessThan(1000)
  })

  it('returns a deletedCount of 0 when nothing qualifies', async () => {
    deleteMany.mockResolvedValue({ count: 0 })
    const result = await cleanupExpiredSandboxSessions(prisma)
    expect(result).toEqual({ deletedCount: 0 })
  })
})
