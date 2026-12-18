import { NextRequest, NextResponse } from 'next/server'
import { logger } from '@/lib/logger'
import {
  buildOpenApiSpec,
  computeSpecHash,
  PUBLIC_API_ROUTES,
} from '@/lib/openapi'

// Backwards-compatible alias: the public route table is now declared as
// PublicRoute[] (path -> operations[]) in lib/openapi.ts.
export const CANONICAL_PUBLIC_ROUTES = PUBLIC_API_ROUTES.flatMap((route) =>
  route.operations.map((op) => ({ path: route.path, ...op })),
)

export { buildOpenApiSpec, computeSpecHash }

/**
 * GET /api/openapi.json
 *
 * Serves the canonical OpenAPI 3.1 specification. Request bodies are
 * generated from the zod schemas in lib/validations.ts via
 * @asteasolutions/zod-to-openapi; error responses use the canonical
 * { error: { code, message, details? } } envelope.
 * - Supports ?version= query parameter to request prior API specs.
 * - Sets cache headers and ETag tied to build-time spec hash.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const versionParam = searchParams.get('version')?.trim() || '2026-10-18'

    const spec = buildOpenApiSpec(versionParam)
    const specHash = computeSpecHash(spec)
    const etag = `"${specHash}"`

    // Conditional check for 304 Not Modified
    const clientEtag = request.headers.get('if-none-match')?.trim()
    if (clientEtag && (clientEtag === etag || clientEtag === specHash)) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=3600',
        },
      })
    }

    return NextResponse.json(spec, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ETag: etag,
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=3600',
      },
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/openapi.json error')
    return NextResponse.json({ error: 'Failed to generate OpenAPI specification' }, { status: 500 })
  }
}
