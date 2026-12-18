import { NextResponse } from 'next/server'

/**
 * Bounded request-body readers.
 *
 ** `request.json()` / `request.text()` buffer the entire payload before any
 * validation runs. On public and webhook endpoints an attacker can POST an
 * arbitrarily large body and force the function to allocate it in memory —
 * a memory and cost risk. These helpers bound the read two ways:
 *
 * 1. A `Content-Length` fast-path rejects oversized declared bodies before a
 *    single byte is read.
 * 2. A streaming counter aborts mid-read when the actual bytes exceed the
 *    limit — this also catches lies about `Content-Length` (missing, wrong,
 *    or chunked transfer encoding).
 *
 * Exceeding the limit throws {@link PayloadTooLargeError}; routes translate it
 * with {@link payloadTooLargeResponse} into a stable `413` +
 * `PAYLOAD_TOO_LARGE` code.
 */

export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024 // 1 MiB
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024 // 256 KiB — webhook payloads are small
export const PUBLIC_MAX_BODY_BYTES = 512 * 1024 // 512 KiB — public pay/onboarding posts

export const PAYLOAD_TOO_LARGE_CODE = 'PAYLOAD_TOO_LARGE'

export class PayloadTooLargeError extends Error {
  readonly maxBytes: number

  constructor(maxBytes: number) {
    super(`Request body exceeds the ${maxBytes} byte limit`)
    this.name = 'PayloadTooLargeError'
    this.maxBytes = maxBytes
  }
}

export function isPayloadTooLarge(error: unknown): error is PayloadTooLargeError {
  return error instanceof PayloadTooLargeError
}

export function payloadTooLargeResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'Request body too large',
      code: PAYLOAD_TOO_LARGE_CODE,
    },
    { status: 413 },
  )
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * Read the raw request body as text, enforcing `maxBytes`. Throws
 * {@link PayloadTooLargeError} when the declared or actual size exceeds it.
 */
export async function readTextBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<string> {
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null) {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError(maxBytes)
    }
  }

  const stream = request.body
  if (!stream) return ''

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new PayloadTooLargeError(maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return new TextDecoder().decode(concatChunks(chunks, total))
}

/**
 * Read and JSON-parse the request body under the same byte limit.
 * Throws {@link PayloadTooLargeError} over the limit and `SyntaxError` on
 * malformed JSON (same contract as `request.json()`).
 */
export async function readJsonBody<T = unknown>(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<T> {
  const text = await readTextBody(request, maxBytes)
  return JSON.parse(text) as T
}
