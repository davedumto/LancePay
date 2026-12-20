import { describe, it, expect } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { existsSync, readFileSync } from 'node:fs'
import rule, {
  MONEY_MOVING_MODELS,
  loadAllowlist,
} from '../eslint-rules/money-models-lib-only.mjs'

// Tests for the lancepay/money-models-lib-only ESLint rule: direct prisma
// access to money-moving models is forbidden in app/ code outside the
// allowlisted legacy violations.

const linter = new Linter()

function lint(code: string, filename: string) {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.{ts,tsx}'],
        plugins: { lancepay: { rules: { 'money-models-lib-only': rule } } },
        rules: { 'lancepay/money-models-lib-only': 'error' },
        languageOptions: { parser: tsParser },
      },
    ],
    filename,
  )
}

const VIOLATION = `
import { prisma } from '@/lib/db'
export async function POST() {
  await prisma.transaction.create({ data: {} })
}
`

describe('money-models-lib-only rule', () => {
  it('flags direct prisma access to money-moving models in routes', () => {
    const messages = lint(VIOLATION, 'app/api/invoices/route.ts')
    expect(messages).toHaveLength(1)
    expect(messages[0].ruleId).toBe('lancepay/money-models-lib-only')
    expect(messages[0].message).toContain('transaction')
  })

  it('flags tx.<model> access inside transaction callbacks', () => {
    const messages = lint(
      `export async function POST() {
        await prisma.$transaction(async (tx) => {
          await tx.userWithdrawalBalance.update({ where: { id: 'b' }, data: {} })
        })
      }`,
      'app/api/withdrawals/route.ts.new',
    )
    // 'withdrawals/route.ts.new' is not the allowlisted path
    expect(messages.some((m) => m.ruleId === 'lancepay/money-models-lib-only')).toBe(true)
  })

  it('covers every money-moving model', () => {
    for (const model of MONEY_MOVING_MODELS) {
      const messages = lint(
        `export async function GET() { return prisma.${model}.findMany() }`,
        'app/api/some-route/route.ts',
      )
      expect(messages.length, model).toBe(1)
    }
  })

  it('does not flag non-money models', () => {
    const messages = lint(
      `export async function GET() {
        await prisma.invoice.findMany()
        await prisma.user.findUnique({ where: { id: 'u' } })
        return prisma.apiKey.findMany()
      }`,
      'app/api/some-route/route.ts',
    )
    expect(messages).toEqual([])
  })

  it('does not flag unrelated receivers', () => {
    const messages = lint(
      `export async function GET() {
        await db.transaction.findMany()
        await client.withdrawalTransaction.findMany()
        return prisma.$transaction(async () => {})
      }`,
      'app/api/some-route/route.ts',
    )
    expect(messages).toEqual([])
  })

  it('does not flag lib service code', () => {
    const messages = lint(VIOLATION, 'lib/withdrawal-ledger.ts')
    expect(messages).toEqual([])
  })

  it('honours the allowlist for pre-existing violations', () => {
    const allowlist = loadAllowlist()
    const entry = allowlist.values().next().value
    expect(entry).toBeTruthy()
    const file = typeof entry === 'string' ? entry : entry.file
    const messages = lint(VIOLATION, file)
    expect(messages).toEqual([])
  })

  it('allowlist entries point at real files with reasons', () => {
    const entries = JSON.parse(
      readFileSync('eslint-rules/money-models-lib-only.allowlist.json', 'utf8'),
    )
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      expect(e.file).toMatch(/^app\//)
      expect(e.reason).toBeTruthy()
      expect(existsSync(e.file), e.file).toBe(true)
    }
  })
})
