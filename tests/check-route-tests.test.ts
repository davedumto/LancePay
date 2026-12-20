import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isRouteFile,
  checkAddedRoutes,
  hasExemption,
} from '../scripts/check-route-tests.mjs'

// Tests for scripts/check-route-tests.mjs using fixture directory trees that
// mimic added files from a PR diff.

let root: string

function writeFixture(path: string, content = '') {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content)
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'route-tests-'))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('isRouteFile', () => {
  it('matches app/api route files only', () => {
    expect(isRouteFile('app/api/invoices/route.ts')).toBe(true)
    expect(isRouteFile('app/api/invoices/[id]/messages/route.tsx')).toBe(true)
    expect(isRouteFile('app/api/invoices/route.test.ts')).toBe(false)
    expect(isRouteFile('app/page.tsx')).toBe(false)
    expect(isRouteFile('lib/routes.ts')).toBe(false)
  })
})

describe('checkAddedRoutes', () => {
  it('passes when a colocated test file exists', () => {
    writeFixture('app/api/widgets/route.ts', 'export async function GET() {}')
    writeFixture('app/api/widgets/route.test.ts', '// test')
    expect(checkAddedRoutes(['app/api/widgets/route.ts'], root)).toEqual([])
  })

  it('accepts any *.test.ts in the same directory', () => {
    writeFixture('app/api/gadgets/route.ts', 'export {}')
    writeFixture('app/api/gadgets/helpers.test.ts', '// test')
    expect(checkAddedRoutes(['app/api/gadgets/route.ts'], root)).toEqual([])
  })

  it('fails when the only test lives in a different directory', () => {
    writeFixture('app/api/sprockets/route.ts', 'export {}')
    writeFixture('app/api/other/sprockets.test.ts', '// test')
    expect(checkAddedRoutes(['app/api/sprockets/route.ts'], root)).toEqual([
      'app/api/sprockets/route.ts',
    ])
  })

  it('fails when no test exists at all', () => {
    writeFixture('app/api/bare/route.ts', 'export {}')
    expect(checkAddedRoutes(['app/api/bare/route.ts'], root)).toEqual([
      'app/api/bare/route.ts',
    ])
  })

  it('honours a route-test-exempt marker with a reason', () => {
    writeFixture(
      'app/api/exempted/route.ts',
      '// route-test-exempt: covered by integration suite in tests/e2e\nexport {}',
    )
    expect(checkAddedRoutes(['app/api/exempted/route.ts'], root)).toEqual([])
  })

  it('rejects an exemption marker without a reason', () => {
    writeFixture('app/api/bad-exempt/route.ts', '// route-test-exempt:\nexport {}')
    expect(hasExemption('app/api/bad-exempt/route.ts', root)).toBeNull()
    expect(checkAddedRoutes(['app/api/bad-exempt/route.ts'], root)).toEqual([
      'app/api/bad-exempt/route.ts',
    ])
  })

  it('ignores non-route files in the diff', () => {
    writeFixture('app/api/plain/route.ts', 'export {}')
    writeFixture('app/api/plain/route.test.ts', '// test')
    writeFixture('lib/util.ts', 'export {}')
    writeFixture('app/api/doc.md', 'docs')
    expect(
      checkAddedRoutes(
        ['lib/util.ts', 'app/api/doc.md', 'app/api/plain/route.ts'],
        root,
      ),
    ).toEqual([])
  })

  it('reports every uncovered route in a mixed diff', () => {
    writeFixture('app/api/mixed/ok/route.ts', 'export {}')
    writeFixture('app/api/mixed/ok/route.test.ts', '// test')
    writeFixture('app/api/mixed/bad/route.ts', 'export {}')
    const missing = checkAddedRoutes(
      ['app/api/mixed/ok/route.ts', 'app/api/mixed/bad/route.ts'],
      root,
    )
    expect(missing).toEqual(['app/api/mixed/bad/route.ts'])
  })
})
