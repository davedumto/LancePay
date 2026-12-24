import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const fxFindMany = vi.fn()
const fxCreate = vi.fn()
const fxDeleteMany = vi.fn()
const lockFindMany = vi.fn()
const transaction = vi.fn()

vi.mock('@/lib/db', () => ({
  prisma: {
    fxRateSnapshot: {
      findMany: fxFindMany,
      create: fxCreate,
      deleteMany: fxDeleteMany,
    },
    invoiceFxLock: {
      findMany: lockFindMany,
    },
    $transaction: transaction,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn() },
  logError: vi.fn(),
}))

const CRON_SECRET = 'test-cron-secret'

function makeRequest(authorized = true) {
  return new Request('http://localhost/api/cron/compact-fx-rate-snapshots', {
    headers: authorized ? { authorization: `Bearer ${CRON_SECRET}` } : {},
  })
}

describe('GET /api/cron/compact-fx-rate-snapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = CRON_SECRET
    fxFindMany.mockResolvedValue([])
    lockFindMany.mockResolvedValue([])
    fxCreate.mockResolvedValue({ id: 'compacted-1' })
    fxDeleteMany.mockResolvedValue({ count: 0 })
    transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        fxRateSnapshot: { create: fxCreate, deleteMany: fxDeleteMany },
      }),
    )
  })

  it('rejects requests without the CRON_SECRET bearer token', async () => {
    const { GET } = await import('./route')
    const res = await GET(makeRequest(false))
    expect(res.status).toBe(401)
    expect(fxFindMany).not.toHaveBeenCalled()
  })

  it('rejects requests when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    const { GET } = await import('./route')
    const res = await GET(makeRequest(true))
    expect(res.status).toBe(401)
  })

  it('returns zero counts when no snapshots are past the fine-grained retention window', async () => {
    const { GET } = await import('./route')
    const res = await GET(makeRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      success: true,
      compactedBuckets: 0,
      createdCount: 0,
      deletedCount: 0,
      protectedCount: 0,
      failedBuckets: 0,
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('returns 500 when querying snapshots fails fatally', async () => {
    fxFindMany.mockRejectedValue(new Error('DB connection lost'))
    const { GET } = await import('./route')
    const res = await GET(makeRequest())
    expect(res.status).toBe(500)
  })
})

describe('compactFxRateSnapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fxFindMany.mockResolvedValue([])
    lockFindMany.mockResolvedValue([])
    fxCreate.mockResolvedValue({ id: 'compacted-1' })
    fxDeleteMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => ({
      count: where.id.in.length,
    }))
    transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        fxRateSnapshot: {
          create: fxCreate,
          deleteMany: fxDeleteMany,
        },
      }),
    )
  })

  it('queries only snapshots older than the fine-grained retention window', async () => {
    const { compactFxRateSnapshots, FINE_GRAINED_RETENTION_DAYS } = await import(
      '@/lib/fx-snapshot-retention'
    )
    const now = new Date('2026-06-15T12:00:00.000Z')
    await compactFxRateSnapshots({ now })

    const expectedCutoff = new Date(
      now.getTime() - FINE_GRAINED_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    )
    expect(fxFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { capturedAt: { lt: expectedCutoff } },
      }),
    )
  })

  it('aggregates older unprotected snapshots into a daily average and deletes originals', async () => {
    const { compactFxRateSnapshots, COMPACTED_SNAPSHOT_SOURCE } = await import(
      '@/lib/fx-snapshot-retention'
    )
    fxFindMany.mockResolvedValue([
      {
        id: 'snap-1',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1600.00000000'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T08:00:00.000Z'),
      },
      {
        id: 'snap-2',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1620.00000000'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T16:00:00.000Z'),
      },
    ])

    const result = await compactFxRateSnapshots({
      now: new Date('2026-06-15T00:00:00.000Z'),
    })

    expect(result).toMatchObject({
      compactedBuckets: 1,
      createdCount: 1,
      deletedCount: 2,
      protectedCount: 0,
      failedBuckets: 0,
    })
    expect(fxCreate).toHaveBeenCalledWith({
      data: {
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1610'),
        source: COMPACTED_SNAPSHOT_SOURCE,
        capturedAt: new Date('2026-06-01T16:00:00.000Z'),
      },
    })
    expect(fxDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['snap-1', 'snap-2'] } },
    })
  })

  it('protects snapshots referenced by InvoiceFxLock from deletion', async () => {
    const { compactFxRateSnapshots } = await import('@/lib/fx-snapshot-retention')
    fxFindMany.mockResolvedValue([
      {
        id: 'snap-locked',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1600.00000000'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T08:00:00.000Z'),
      },
      {
        id: 'snap-free',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1620.00000000'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T16:00:00.000Z'),
      },
    ])
    lockFindMany.mockResolvedValue([{ fxRateSnapshotId: 'snap-locked' }])

    const result = await compactFxRateSnapshots({
      now: new Date('2026-06-15T00:00:00.000Z'),
    })

    expect(result).toMatchObject({
      compactedBuckets: 1,
      createdCount: 1,
      deletedCount: 1,
      protectedCount: 1,
      failedBuckets: 0,
    })
    // Only the unprotected snapshot is deleted; snap-locked is preserved.
    expect(fxDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['snap-free'] } },
    })
  })

  it('skips buckets where every snapshot is protected by locked invoices', async () => {
    const { compactFxRateSnapshots } = await import('@/lib/fx-snapshot-retention')
    fxFindMany.mockResolvedValue([
      {
        id: 'snap-locked',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1600.00000000'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T08:00:00.000Z'),
      },
    ])
    lockFindMany.mockResolvedValue([{ fxRateSnapshotId: 'snap-locked' }])

    const result = await compactFxRateSnapshots({
      now: new Date('2026-06-15T00:00:00.000Z'),
    })

    expect(result).toMatchObject({
      compactedBuckets: 0,
      createdCount: 0,
      deletedCount: 0,
      protectedCount: 1,
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('is idempotent when a bucket already contains only a compacted daily snapshot', async () => {
    const { compactFxRateSnapshots, COMPACTED_SNAPSHOT_SOURCE } = await import(
      '@/lib/fx-snapshot-retention'
    )
    fxFindMany.mockResolvedValue([
      {
        id: 'snap-compacted',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1610.00000000'),
        source: COMPACTED_SNAPSHOT_SOURCE,
        capturedAt: new Date('2026-06-01T16:00:00.000Z'),
      },
    ])

    const result = await compactFxRateSnapshots({
      now: new Date('2026-06-15T00:00:00.000Z'),
    })

    expect(result.compactedBuckets).toBe(0)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('continues compacting remaining buckets when one bucket transaction fails', async () => {
    const { compactFxRateSnapshots } = await import('@/lib/fx-snapshot-retention')
    fxFindMany.mockResolvedValue([
      {
        id: 'snap-1',
        fromCurrency: 'USD',
        toCurrency: 'NGN',
        rate: new Decimal('1600'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T08:00:00.000Z'),
      },
      {
        id: 'snap-2',
        fromCurrency: 'USD',
        toCurrency: 'EUR',
        rate: new Decimal('0.92'),
        source: 'exchangerate-api',
        capturedAt: new Date('2026-06-01T08:00:00.000Z'),
      },
    ])
    transaction
      .mockRejectedValueOnce(new Error('Deadlock'))
      .mockImplementationOnce(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          fxRateSnapshot: {
            create: fxCreate,
            deleteMany: fxDeleteMany,
          },
        }),
      )

    const result = await compactFxRateSnapshots({
      now: new Date('2026-06-15T00:00:00.000Z'),
    })

    expect(result).toMatchObject({
      compactedBuckets: 1,
      createdCount: 1,
      deletedCount: 1,
      failedBuckets: 1,
    })
  })
})
