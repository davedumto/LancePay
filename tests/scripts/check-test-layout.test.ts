import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..', '..')

function runScript(args: string[] = []): { code: number; out: string } {
  try {
    const out = execSync(`node scripts/check-test-layout.mjs ${args.join(' ')}`, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, out }
  } catch (e: any) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('check-test-layout script', () => {
  it('produces a JSON report with routes, uncovered routes, and flat route tests', () => {
    const { code, out } = runScript(['--json'])
    expect(code).toBe(0)
    const report = JSON.parse(out)
    expect(report.routes.length).toBeGreaterThan(400)
    expect(Array.isArray(report.routesWithoutTests)).toBe(true)
    expect(Array.isArray(report.flatRouteTests)).toBe(true)
    expect(Array.isArray(report.orphanTests)).toBe(true)
    // money-moving routes migrated in this change now have colocated tests
    const covered = report.routes.length - report.routesWithoutTests.length
    expect(covered).toBeGreaterThan(300)
  })

  it('human report lists counts', () => {
    const { code, out } = runScript()
    expect(code).toBe(0)
    expect(out).toMatch(/Routes scanned:/)
    expect(out).toMatch(/Routes without a colocated test:/)
  })

  it('--check-new passes when the diff adds no flat route tests', () => {
    // Against the merge-base of this branch there are moved (renamed) tests
    // only under app/, so the gate must pass.
    const { code, out } = runScript(['--check-new', 'main'])
    expect(code).toBe(0)
    expect(out).toMatch(/Test layout check passed/)
  })
})
