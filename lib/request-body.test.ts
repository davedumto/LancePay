import { describe, it, expect } from 'vitest'
import {
  PayloadTooLargeError,
  isPayloadTooLarge,
  payloadTooLargeResponse,
  readJsonBody,
  readTextBody,
} from '@/lib/request-body'

const LIMIT = 1024

function requestWithBody(body: string, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/api/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
}

function streamedRequest(chunks: string[], headers: Record<string, string> = {}): Request {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Request('http://localhost/api/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: stream,
    // @ts-expect-error Node/undici requires duplex for stream bodies
    duplex: 'half',
  })
}

describe('readTextBody', () => {
  it('reads a body under the limit', async () => {
    const text = await readTextBody(requestWithBody('{"a":1}'), LIMIT)
    expect(text).toBe('{"a":1}')
  })

  it('accepts a body exactly at the limit', async () => {
    const body = 'x'.repeat(LIMIT)
    await expect(readTextBody(requestWithBody(body), LIMIT)).resolves.toHaveLength(LIMIT)
  })

  it('rejects when content-length declares more than the limit', async () => {
    // Fast-path check: the declared length alone is enough to reject before
    // any bytes are read, so a stub request is sufficient here.
    const req = {
      headers: new Headers({ 'content-length': String(LIMIT * 10) }),
      body: null,
    } as unknown as Request
    await expect(readTextBody(req, LIMIT)).rejects.toBeInstanceOf(PayloadTooLargeError)
  })

  it('rejects a streamed body over the limit with no content-length', async () => {
    const req = streamedRequest(['a'.repeat(600), 'b'.repeat(600)])
    await expect(readTextBody(req, LIMIT)).rejects.toBeInstanceOf(PayloadTooLargeError)
  })

  it('rejects when content-length lies low but the stream is large', async () => {
    const req = streamedRequest(['z'.repeat(LIMIT + 1)], { 'content-length': '10' })
    await expect(readTextBody(req, LIMIT)).rejects.toBeInstanceOf(PayloadTooLargeError)
  })

  it('returns empty string when there is no body', async () => {
    const req = new Request('http://localhost/api/test', { method: 'POST' })
    await expect(readTextBody(req, LIMIT)).resolves.toBe('')
  })
})

describe('readJsonBody', () => {
  it('parses JSON under the limit', async () => {
    const data = await readJsonBody<{ a: number }>(requestWithBody('{"a":42}'), LIMIT)
    expect(data).toEqual({ a: 42 })
  })

  it('throws PayloadTooLargeError over the limit', async () => {
    const req = requestWithBody(JSON.stringify({ blob: 'x'.repeat(LIMIT) }), {
      'content-length': String(LIMIT * 2),
    })
    await expect(readJsonBody(req, LIMIT)).rejects.toBeInstanceOf(PayloadTooLargeError)
  })

  it('throws SyntaxError on malformed JSON under the limit', async () => {
    await expect(readJsonBody(requestWithBody('{nope'), LIMIT)).rejects.toBeInstanceOf(SyntaxError)
  })
})

describe('payloadTooLargeResponse', () => {
  it('returns a stable 413 with PAYLOAD_TOO_LARGE code', async () => {
    const res = payloadTooLargeResponse()
    expect(res.status).toBe(413)
    const body = await res.json()
    expect(body.code).toBe('PAYLOAD_TOO_LARGE')
  })

  it('isPayloadTooLarge narrows the error type', () => {
    expect(isPayloadTooLarge(new PayloadTooLargeError(10))).toBe(true)
    expect(isPayloadTooLarge(new Error('x'))).toBe(false)
  })
})
