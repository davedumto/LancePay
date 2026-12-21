import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/db', () => ({
  prisma: {
    apiKeyUsageDaily: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '@/lib/db'
import { recordApiKeyUsage, getApiKeyUsage, pruneOldApiKeyUsage, USAGE_RETENTION_DAYS } from './api-key-usage'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('recordApiKeyUsage', () => {
  it('upserts today (UTC) with requestCount incremented and errorCount untouched on success', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.upsert).mockResolvedValue({} as any)

    await recordApiKeyUsage('key-1', false)

    expect(prisma.apiKeyUsageDaily.upsert).toHaveBeenCalledTimes(1)
    const call = vi.mocked(prisma.apiKeyUsageDaily.upsert).mock.calls[0][0] as any
    expect(call.where.apiKeyId_date.apiKeyId).toBe('key-1')
    expect(call.create.requestCount).toBe(1)
    expect(call.create.errorCount).toBe(0)
    expect(call.update.requestCount).toEqual({ increment: 1 })
    expect(call.update.errorCount).toBeUndefined()
  })

  it('increments errorCount as well when isError is true', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.upsert).mockResolvedValue({} as any)

    await recordApiKeyUsage('key-1', true)

    const call = vi.mocked(prisma.apiKeyUsageDaily.upsert).mock.calls[0][0] as any
    expect(call.create.errorCount).toBe(1)
    expect(call.update.errorCount).toEqual({ increment: 1 })
  })

  it('buckets the date to the start of the UTC day', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.upsert).mockResolvedValue({} as any)

    await recordApiKeyUsage('key-1', false)

    const call = vi.mocked(prisma.apiKeyUsageDaily.upsert).mock.calls[0][0] as any
    const date: Date = call.where.apiKeyId_date.date
    expect(date.getUTCHours()).toBe(0)
    expect(date.getUTCMinutes()).toBe(0)
    expect(date.getUTCSeconds()).toBe(0)
  })
})

describe('getApiKeyUsage', () => {
  it('maps rows to date-string stats within the given range', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.findMany).mockResolvedValue([
      { date: new Date('2026-01-01T00:00:00Z'), requestCount: 5, errorCount: 1 },
      { date: new Date('2026-01-02T00:00:00Z'), requestCount: 3, errorCount: 0 },
    ] as any)

    const result = await getApiKeyUsage(
      'key-1',
      new Date('2026-01-01T12:00:00Z'),
      new Date('2026-01-02T12:00:00Z'),
    )

    expect(result).toEqual([
      { date: '2026-01-01', requestCount: 5, errorCount: 1 },
      { date: '2026-01-02', requestCount: 3, errorCount: 0 },
    ])
  })

  it('scopes the query to the given apiKeyId and inclusive date bounds', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.findMany).mockResolvedValue([])

    await getApiKeyUsage('key-1', new Date('2026-01-01T00:00:00Z'), new Date('2026-01-05T00:00:00Z'))

    const call = vi.mocked(prisma.apiKeyUsageDaily.findMany).mock.calls[0][0] as any
    expect(call.where.apiKeyId).toBe('key-1')
    expect(call.where.date.gte).toBeInstanceOf(Date)
    expect(call.where.date.lte).toBeInstanceOf(Date)
  })

  it('returns an empty array when there is no usage in range', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.findMany).mockResolvedValue([])
    const result = await getApiKeyUsage('key-1', new Date('2026-01-01'), new Date('2026-01-02'))
    expect(result).toEqual([])
  })
})

describe('pruneOldApiKeyUsage', () => {
  it('deletes rows older than the retention window and returns the count', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.deleteMany).mockResolvedValue({ count: 7 } as any)

    const deleted = await pruneOldApiKeyUsage(USAGE_RETENTION_DAYS)

    expect(deleted).toBe(7)
    const call = vi.mocked(prisma.apiKeyUsageDaily.deleteMany).mock.calls[0][0] as any
    expect(call.where.date.lt).toBeInstanceOf(Date)
  })

  it('uses a custom retention window when provided', async () => {
    vi.mocked(prisma.apiKeyUsageDaily.deleteMany).mockResolvedValue({ count: 0 } as any)

    await pruneOldApiKeyUsage(7)

    const call = vi.mocked(prisma.apiKeyUsageDaily.deleteMany).mock.calls[0][0] as any
    const thresholdMs = (call.where.date.lt as Date).getTime()
    const expectedMs = Date.now() - 7 * 24 * 60 * 60 * 1000
    // Allow a small tolerance for test execution time.
    expect(Math.abs(thresholdMs - expectedMs)).toBeLessThan(24 * 60 * 60 * 1000)
  })
})
