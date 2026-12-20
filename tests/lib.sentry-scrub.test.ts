import { describe, it, expect } from 'vitest'
import { scrubSentryEvent, scrubValue, SENTRY_REDACTED } from '@/lib/sentry-scrub'

describe('scrubValue', () => {
  it('redacts sensitive keys case-insensitively', () => {
    const out = scrubValue({
      Authorization: 'Bearer secret',
      api_key: 'k',
      accountNumber: '0123456789',
      secretKey: 'S...',
      password: 'hunter2',
      nested: { client_secret: 'x', ok: 'fine' },
    }) as Record<string, unknown>
    expect(out.Authorization).toBe(SENTRY_REDACTED)
    expect(out.api_key).toBe(SENTRY_REDACTED)
    expect(out.accountNumber).toBe(SENTRY_REDACTED)
    expect(out.secretKey).toBe(SENTRY_REDACTED)
    expect(out.password).toBe(SENTRY_REDACTED)
    expect((out.nested as Record<string, unknown>).client_secret).toBe(SENTRY_REDACTED)
    expect((out.nested as Record<string, unknown>).ok).toBe('fine')
  })

  it('replaces email addresses inside strings', () => {
    expect(scrubValue('contact jane.doe+test@example.com now')).toBe(
      'contact [email] now',
    )
    expect(scrubValue(['a@b.co', 'plain'])).toEqual(['[email]', 'plain'])
  })

  it('leaves non-sensitive values untouched', () => {
    expect(scrubValue({ amount: 100, status: 'paid' })).toEqual({
      amount: 100,
      status: 'paid',
    })
    expect(scrubValue(null)).toBeNull()
    expect(scrubValue(42)).toBe(42)
  })
})

describe('scrubSentryEvent', () => {
  it('removes authorization and signature headers but keeps request id', () => {
    const event = scrubSentryEvent({
      request: {
        url: 'https://app.example.com/api/withdrawals?token=abc',
        headers: {
          authorization: 'Bearer tok',
          'x-yc-signature': 'sig',
          cookie: 'session=abc',
          'x-request-id': 'req_123',
          'user-agent': 'test',
        },
      },
    })
    const headers = event.request!.headers!
    expect(headers.authorization).toBe(SENTRY_REDACTED)
    expect(headers['x-yc-signature']).toBe(SENTRY_REDACTED)
    expect(headers.cookie).toBe(SENTRY_REDACTED)
    expect(headers['x-request-id']).toBe('req_123')
    expect(headers['user-agent']).toBe('test')
  })

  it('scrubs PII from the request body and extras', () => {
    const event = scrubSentryEvent({
      request: {
        url: 'https://app.example.com/api/bank-accounts',
        data: {
          accountNumber: '123456789',
          email: 'user@example.com',
          name: 'Jane',
        },
      },
      extra: { note: 'paid by payer@x.io', secret: 's3cr3t' },
      user: { id: 'u1', email: 'user@example.com' },
    })
    const data = event.request!.data as Record<string, unknown>
    expect(data.accountNumber).toBe(SENTRY_REDACTED)
    expect(data.email).toBe('[email]')
    expect(event.extra!.note).toBe('paid by [email]')
    expect(event.extra!.secret).toBe(SENTRY_REDACTED)
    expect(event.user!.email).toBe('[email]')
    expect(event.user!.id).toBe('u1')
  })

  it('tags events with request id and route', () => {
    const event = scrubSentryEvent({
      request: {
        url: 'https://app.example.com/api/webhooks/moonpay?x=1',
        headers: { 'x-request-id': 'req_abc' },
      },
    })
    expect(event.tags).toMatchObject({ requestId: 'req_abc' })
    expect(event.tags!.route).toBe('https://app.example.com/api/webhooks/moonpay')
  })

  it('uses transaction name as route when present', () => {
    const event = scrubSentryEvent({
      transaction: 'POST /api/withdrawals',
      tags: { existing: 'keep' },
    })
    expect(event.tags).toMatchObject({ route: 'POST /api/withdrawals', existing: 'keep' })
  })
})
