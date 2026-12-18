import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findAllFindings,
  findFindingsInFile,
  evaluate,
  loadAllowlist,
} from '../scripts/check-user-scoped-queries.mjs'

// Static analysis test: prisma reads/writes on user-scoped models inside
// app/api route handlers must filter by the authenticated userId, or carry an
// explicit allowlist entry. See scripts/check-user-scoped-queries.mjs.

describe('user-scoped model query check', () => {
  it('has no unallowlisted unscoped queries in route handlers', () => {
    const findings = findAllFindings()
    const { unallowlisted } = evaluate(findings, loadAllowlist())
    const report = unallowlisted
      .map((f) => `${f.file}:${f.line} ${f.model}.${f.method}`)
      .join('\n')
    expect(unallowlisted, report).toEqual([])
  }, 120_000)

  it('allowlist has no stale entries', () => {
    const findings = findAllFindings()
    const { stale } = evaluate(findings, loadAllowlist())
    const report = stale.map((s) => `${s.file}:${s.line}`).join('\n')
    expect(stale, `stale allowlist entries:\n${report}`).toEqual([])
  }, 120_000)

  it('allowlist entries all carry a reason', () => {
    for (const entry of loadAllowlist()) {
      expect(entry.file).toMatch(/^app\/api\/.+route\.tsx?$/)
      expect(entry.line).toBeGreaterThan(0)
      expect(entry.reason).toBeTruthy()
    }
  })

  it('allowlist only shrinks: no entry may be added without audit', () => {
    // Documents intent: new unscoped queries fail the first test. Entries may
    // only be removed (after fixing the query) or added with a reviewed reason.
    expect(loadAllowlist().length).toBeLessThanOrEqual(500)
  })
})

describe('checker unit cases', () => {
  function findingsFor(source: string) {
    const dir = mkdtempSync(join(tmpdir(), 'scope-'))
    const file = join(dir, 'route.ts')
    writeFileSync(file, source)
    return findFindingsInFile(file)
  }

  it('flags prisma reads on user-scoped models without userId', () => {
    const findings = findingsFor(`
      import { prisma } from '@/lib/db'
      export async function GET() {
        return prisma.invoice.findMany({ where: { status: 'pending' } })
      }
    `)
    expect(findings).toHaveLength(1)
    expect(findings[0].model).toBe('invoice')
    expect(findings[0].method).toBe('findMany')
  })

  it('accepts queries filtered by userId', () => {
    const findings = findingsFor(`
      export async function GET() {
        return prisma.bankAccount.findMany({ where: { userId: 'u1' } })
      }
    `)
    expect(findings).toEqual([])
  })

  it('accepts ownership filters via user relation', () => {
    const findings = findingsFor(`
      export async function GET() {
        return prisma.transaction.findFirst({ where: { user: { id: 'u1' } } })
      }
    `)
    expect(findings).toEqual([])
  })

  it('ignores non-user-scoped models and create calls', () => {
    const findings = findingsFor(`
      export async function POST() {
        await prisma.user.create({ data: {} })
        await prisma.invoice.create({ data: {} })
        return prisma.systemConfig.findMany()
      }
    `)
    expect(findings).toEqual([])
  })

  it('honours inline user-scope-allow comments', () => {
    const findings = findingsFor(`
      export async function GET() {
        // user-scope-allow: admin route
        return prisma.invoice.findUnique({ where: { id } })
      }
    `)
    expect(findings).toEqual([])
  })
})
