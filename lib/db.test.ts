import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn().mockImplementation(() => ({})),
}))

const loggerInfo = vi.fn()
const loggerWarn = vi.fn()
vi.mock('./logger', () => ({ logger: { info: loggerInfo, warn: loggerWarn } }))

const originalEnv = { ...process.env }

describe('db.ts connection-mode logging', () => {
  beforeEach(() => {
    vi.resetModules()
    loggerInfo.mockReset()
    loggerWarn.mockReset()
    // @ts-expect-error -- resetting the cross-module-reload singleton guard
    delete (global as any).loggedDbConnectionMode
    // @ts-expect-error
    delete (global as any).prisma
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('logs the resolved connection mode and masked host at module load', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    delete process.env.DIRECT_URL

    await import('./db')

    expect(loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'pooled', host: 'ep-abc-pooler.neon.tech' }),
      'Database connection mode'
    )
    expect(loggerWarn).not.toHaveBeenCalled()
  })

  it('warns when DIRECT_URL itself points at a pooled host', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'

    await import('./db')

    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'ep-abc-pooler.neon.tech' }),
      expect.stringContaining('DIRECT_URL')
    )
  })

  it('does not warn when DIRECT_URL points at a direct host', async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://u:p@ep-abc.neon.tech/db'

    await import('./db')

    expect(loggerWarn).not.toHaveBeenCalled()
  })

  it('never logs credentials', async () => {
    process.env.DATABASE_URL = 'postgresql://user:supersecret@ep-abc-pooler.neon.tech/db'
    process.env.DIRECT_URL = 'postgresql://user:supersecret@ep-abc-pooler.neon.tech/db'

    await import('./db')

    const allCalls = [...loggerInfo.mock.calls, ...loggerWarn.mock.calls]
    expect(JSON.stringify(allCalls)).not.toContain('supersecret')
  })
})
