import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  auditSource,
  auditRouteFile,
  auditRoutes,
  riskScore,
} from '../scripts/route-audit.mjs'

// Tests for scripts/route-audit.mjs using fixture route files.

let root: string

function writeRoute(path: string, source: string) {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, source)
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'route-audit-'))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('auditSource', () => {
  it('detects auth, rate limit and validation signals', () => {
    const s = auditSource(`
      import { verifyAuthToken } from '@/lib/auth'
      import { z } from 'zod'
      const schema = z.object({ a: z.string() })
      export async function POST(req) {
        const body = schema.parse(await req.json())
        return checkRateLimit(req)
      }
    `)
    expect(s.methods).toEqual(['POST'])
    expect(s.hasAuth).toBe(true)
    expect(s.hasRateLimit).toBe(true)
    expect(s.hasValidation).toBe(true)
  })

  it('detects cron secret and webhook signature as auth', () => {
    expect(auditSource(`if (h !== \`Bearer \${process.env.CRON_SECRET}\`)`).hasAuth).toBe(true)
    expect(auditSource(`verifyMoonPaySignatureV2(body, sig, secret)`).hasAuth).toBe(true)
  })

  it('does not treat JSON.parse as validation', () => {
    const s = auditSource(`export async function GET() { return JSON.parse('{}') }`)
    expect(s.hasValidation).toBe(false)
  })

  it('collects all exported methods', () => {
    const s = auditSource(`
      export async function GET() {}
      export async function POST() {}
      export async function DELETE() {}
    `)
    expect(s.methods).toEqual(['GET', 'POST', 'DELETE'])
  })
})

describe('riskScore', () => {
  it('ranks unauthenticated money write routes highest', () => {
    const high = riskScore(
      { methods: ['POST'], hasAuth: false, hasRateLimit: false, hasValidation: false },
      'app/api/withdrawals/route.ts',
    )
    const low = riskScore(
      { methods: ['GET'], hasAuth: true, hasRateLimit: true, hasValidation: true },
      'app/api/status/route.ts',
    )
    expect(high).toBeGreaterThan(low)
  })

  it('does not penalise GET-only routes for missing rate limit', () => {
    const get = riskScore(
      { methods: ['GET'], hasAuth: true, hasRateLimit: false, hasValidation: false },
      'app/api/x/route.ts',
    )
    expect(get).toBe(0)
  })
})

describe('auditRoutes', () => {
  it('sorts money-moving unauthenticated writes first and flags signals', () => {
    writeRoute(
      'app/api/withdrawals/route.ts',
      `export async function POST(req) { return new Response('{}') }`,
    )
    writeRoute(
      'app/api/health/route.ts',
      `import { verifyAuthToken } from '@/lib/auth'
       import { z } from 'zod'
       const s = z.object({})
       export async function GET() { return s.parse({}) }`,
    )
    writeRoute('app/api/other/route.ts', 'not a route')

    const rows = auditRoutes(root)
    const paths = rows.map((r) => r.path)
    expect(paths[0]).toBe('app/api/withdrawals/route.ts')

    const withdraw = rows.find((r) => r.path.includes('withdrawals'))
    expect(withdraw.moneyMoving).toBe(true)
    expect(withdraw.hasAuth).toBe(false)
    expect(withdraw.riskScore).toBeGreaterThan(0)

    const health = rows.find((r) => r.path.includes('health'))
    expect(health.hasAuth).toBe(true)
    expect(health.hasValidation).toBe(true)
    expect(health.riskScore).toBe(0)
  })

  it('returns an empty list when app/api is missing', () => {
    const empty = mkdtempSync(join(tmpdir(), 'route-audit-empty-'))
    expect(auditRoutes(empty)).toEqual([])
    rmSync(empty, { recursive: true, force: true })
  })
})
