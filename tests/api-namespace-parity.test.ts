import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'

// Parity guard for the routes-b / routes-d namespace consolidation
// (issue #2112). Every overlapping namespace route must be a thin alias of
// the canonical top-level handler so both paths return identical bodies.
// See docs/MODULES.md#api-namespaces.

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

function routeFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name === 'route.ts') out.push(p)
    }
  }
  walk(resolve(__dirname, '../app/api'))
  return out
}

const files = routeFiles()

function exportedMethods(source: string): string[] {
  return METHODS.filter((m) =>
    new RegExp(`export\\s+(async\\s+function|const|function)\\s+${m}\\b`).test(source),
  )
}

describe('API namespace aliases', () => {
  it('every overlapping routes-b/routes-d route only re-exports canonical handlers', () => {
    const aliases = files.filter((f) => /app\/api\/routes-[bd]\//.test(f))
    const overlaps: string[] = []

    for (const aliasFile of aliases) {
      const source = readFileSync(aliasFile, 'utf8')
      // Canonical path: strip the routes-b/routes-d segment.
      const canonicalFile = aliasFile.replace(/routes-[bd]\//, '')
      if (!existsSync(canonicalFile)) continue // namespace-only route
      overlaps.push(aliasFile)

      const canonicalSource = readFileSync(canonicalFile, 'utf8')
      const canonicalMethods = exportedMethods(canonicalSource)

      // Every re-export in the alias must point at the canonical module and
      // name a method the canonical route actually exports.
      const reExports = [...source.matchAll(/export\s*\{\s*(\w+)\s*\}\s*from\s*'([^']+)'/g)]
      for (const [, method, spec] of reExports) {
        const resolved = resolve(dirname(aliasFile), spec)
        expect(existsSync(`${resolved}.ts`) || existsSync(resolved), `${aliasFile} -> ${spec}`).toBe(true)
        expect(canonicalMethods, `${aliasFile} re-exports ${method}`).toContain(method)
      }

      // The alias must not contain its own handler implementations for
      // shared methods (only re-exports and thin delegations).
      const localImpls = exportedMethods(source).filter(
        (m) => !reExports.some(([, method]) => method === m),
      )
      // Local implementations are allowed only for methods the canonical
      // route does not export (documented verb aliases).
      for (const m of localImpls) {
        expect(
          canonicalMethods,
          `${aliasFile} implements ${m} locally but canonical also exports it`,
        ).not.toContain(m)
      }
    }

    expect(overlaps.length).toBeGreaterThanOrEqual(28)
  })

  it('canonical overlapping endpoints exist for every documented alias', () => {
    const spec = readFileSync(resolve(__dirname, '../app/api/openapi.json/route.ts'), 'utf8')
    const aliases = [...spec.matchAll(/alias: '([^']+)', canonical: '([^']+)'/g)]
    expect(aliases.length).toBeGreaterThanOrEqual(28)
    for (const [, alias, canonical] of aliases) {
      const canonicalPath = canonical.replace(/^\/api/, '').replace(/\[([^\]]+)\]/g, '[$1]')
      const file = resolve(__dirname, `../app/api${canonicalPath}/route.ts`)
      expect(existsSync(file), `canonical route missing for ${alias}`).toBe(true)
    }
  })
})
