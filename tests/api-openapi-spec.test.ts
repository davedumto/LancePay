import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildOpenApiSpec, PUBLIC_API_ROUTES } from '@/lib/openapi'

const ROOT = path.resolve(__dirname, '..')

function routeFileFor(apiPath: string): string {
  // '/api/invoices' -> app/api/invoices/route.ts
  return path.join(ROOT, 'app', apiPath, 'route.ts')
}

function exportedMethods(routeFile: string): string[] {
  const src = fs.readFileSync(routeFile, 'utf8')
  return [...src.matchAll(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)]
    .map((m) => m[1].toLowerCase())
}

const spec = buildOpenApiSpec('latest') as any
const specPaths = spec.paths as Record<string, Record<string, unknown>>

describe('OpenAPI spec <-> route handlers', () => {
  it('every documented path and method has a route handler exporting it', () => {
    const missing: string[] = []
    for (const [apiPath, ops] of Object.entries(specPaths)) {
      const file = routeFileFor(apiPath)
      if (!fs.existsSync(file)) {
        missing.push(`${apiPath}: no route.ts`)
        continue
      }
      const methods = exportedMethods(file)
      for (const method of Object.keys(ops)) {
        if (!methods.includes(method)) {
          missing.push(`${method.toUpperCase()} ${apiPath}: handler does not export it`)
        }
      }
    }
    expect(missing).toEqual([])
  })

  it('every public route handler method is documented (reverse direction)', () => {
    const undocumented: string[] = []
    for (const route of PUBLIC_API_ROUTES) {
      const file = routeFileFor(route.path)
      expect(fs.existsSync(file), `${route.path} route.ts missing`).toBe(true)
      const documented = new Set(
        route.operations.map((op) => op.method),
      )
      for (const method of exportedMethods(file)) {
        if (!documented.has(method as any)) {
          undocumented.push(`${method.toUpperCase()} ${route.path}`)
        }
      }
    }
    expect(undocumented).toEqual([])
  })

  it('generates request bodies from the zod schemas in lib/validations.ts', () => {
    const schemas = spec.components.schemas as Record<string, any>
    for (const name of [
      'CreateInvoiceRequest',
      'AddBankAccountRequest',
      'CreateApiKeyRequest',
      'CreateSubscriptionRequest',
      'CreateTaxRateRequest',
      'ConvertTimeEntriesRequest',
      'CreateWhitelistAddressRequest',
    ]) {
      expect(schemas[name], `missing component schema ${name}`).toBeDefined()
      expect(schemas[name].type).toBe('object')
    }

    // Spot-check generated constraints match the zod definitions.
    expect(schemas.CreateInvoiceRequest.properties.clientEmail.format).toBe('email')
    expect(schemas.AddBankAccountRequest.properties.bankCode.pattern).toBe('^\\d{3}$')
    expect(schemas.CreateApiKeyRequest.properties.name.maxLength).toBe(100)

    // The documented POST /api/invoices body references the generated schema.
    const postBody = (specPaths['/api/invoices'].post as any).requestBody
    expect(JSON.stringify(postBody)).toContain('#/components/schemas/CreateInvoiceRequest')
  })

  it('includes auth schemes and the error envelope', () => {
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe('bearer')
    expect(spec.components.securitySchemes.apiKeyAuth.name).toBe('x-api-key')
    expect(spec.components.schemas.ErrorEnvelope).toBeDefined()

    // Error responses use the envelope shape.
    const unauthorized = (specPaths['/api/invoices'].get as any).responses['401']
    const schema = unauthorized.content['application/json'].schema
    expect(schema.properties.error.properties.code).toBeDefined()
    expect(schema.properties.error.properties.message).toBeDefined()
  })

  it('keeps version filtering for prior stable specs', () => {
    const oldSpec = buildOpenApiSpec('2026-10-01') as any
    expect(oldSpec.paths['/api/invoices']).toBeDefined()
    expect(oldSpec.paths['/api/stellar/trustlines/usdc/bootstrap']).toBeUndefined()
    expect(oldSpec.paths['/api/transactions']).toBeUndefined()
  })
})
