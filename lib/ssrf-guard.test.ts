import { describe, it, expect, vi, beforeEach } from 'vitest'
import dns from 'dns/promises'
import { assertPublicUrl, fetchPublicUrl, SsrfBlockedError } from './ssrf-guard'

vi.mock('dns/promises', () => ({
  default: { lookup: vi.fn() },
}))

const mockLookup = dns.lookup as unknown as ReturnType<typeof vi.fn>

describe('assertPublicUrl', () => {
  beforeEach(() => {
    mockLookup.mockReset()
  })

  it('allows a URL resolving to a public address', async () => {
    mockLookup.mockResolvedValue([{ address: '93.184.216.34' }])
    await expect(assertPublicUrl('https://example.com/webhook')).resolves.toBeUndefined()
  })

  it.each([
    ['10.0.0.5', 'RFC1918 10.0.0.0/8'],
    ['172.16.0.1', 'RFC1918 172.16.0.0/12'],
    ['192.168.1.1', 'RFC1918 192.168.0.0/16'],
    ['127.0.0.1', 'loopback'],
    ['169.254.169.254', 'link-local / cloud metadata'],
    ['100.64.0.1', 'CGNAT'],
    ['0.0.0.0', '"this network"'],
    ['224.0.0.1', 'multicast'],
  ])('blocks a hostname resolving to %s (%s)', async (address) => {
    mockLookup.mockResolvedValue([{ address }])
    await expect(assertPublicUrl('https://evil.example.com/hook')).rejects.toThrow(
      SsrfBlockedError,
    )
  })

  it('blocks IPv6 loopback and link-local addresses', async () => {
    mockLookup.mockResolvedValue([{ address: '::1' }])
    await expect(assertPublicUrl('https://evil.example.com')).rejects.toThrow(SsrfBlockedError)

    mockLookup.mockResolvedValue([{ address: 'fe80::1' }])
    await expect(assertPublicUrl('https://evil.example.com')).rejects.toThrow(SsrfBlockedError)

    mockLookup.mockResolvedValue([{ address: 'fd00::1' }])
    await expect(assertPublicUrl('https://evil.example.com')).rejects.toThrow(SsrfBlockedError)
  })

  it('blocks an IPv4-mapped IPv6 address pointing at a private range', async () => {
    mockLookup.mockResolvedValue([{ address: '::ffff:127.0.0.1' }])
    await expect(assertPublicUrl('https://evil.example.com')).rejects.toThrow(SsrfBlockedError)
  })

  it('blocks when a hostname resolves to multiple addresses and ANY of them is private', async () => {
    mockLookup.mockResolvedValue([{ address: '93.184.216.34' }, { address: '127.0.0.1' }])
    await expect(assertPublicUrl('https://multi.example.com')).rejects.toThrow(SsrfBlockedError)
  })

  it('blocks a literal private IP address with no DNS lookup needed', async () => {
    await expect(assertPublicUrl('http://10.0.0.1/hook')).rejects.toThrow(SsrfBlockedError)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('allows a literal public IP address with no DNS lookup needed', async () => {
    await expect(assertPublicUrl('http://93.184.216.34/hook')).resolves.toBeUndefined()
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('rejects non-http(s) schemes', async () => {
    await expect(assertPublicUrl('ftp://example.com/hook')).rejects.toThrow(SsrfBlockedError)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('rejects an invalid URL', async () => {
    await expect(assertPublicUrl('not a url')).rejects.toThrow(SsrfBlockedError)
  })

  it('rejects a hostname that fails to resolve', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'))
    await expect(assertPublicUrl('https://does-not-resolve.example')).rejects.toThrow(
      SsrfBlockedError,
    )
  })
})

describe('fetchPublicUrl', () => {
  beforeEach(() => {
    mockLookup.mockReset()
    vi.restoreAllMocks()
  })

  it('performs the request when the destination resolves publicly', async () => {
    mockLookup.mockResolvedValue([{ address: '93.184.216.34' }])
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', { status: 200 }),
    )

    const res = await fetchPublicUrl('https://example.com/hook', { method: 'POST' })

    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/hook',
      expect.objectContaining({ redirect: 'manual' }),
    )
  })

  it('refuses to make the request at all when the destination is private, even before any redirect', async () => {
    mockLookup.mockResolvedValue([{ address: '127.0.0.1' }])
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    await expect(fetchPublicUrl('https://evil.example.com/hook', {})).rejects.toThrow(
      SsrfBlockedError,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('follows a redirect to a public address after re-validating it', async () => {
    mockLookup.mockImplementation(async (hostname: string) => {
      if (hostname === 'a.example.com') return [{ address: '93.184.216.34' }]
      if (hostname === 'b.example.com') return [{ address: '93.184.216.35' }]
      throw new Error('unexpected hostname')
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://b.example.com/final' },
        }),
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))

    const res = await fetchPublicUrl('https://a.example.com/start', {})

    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      'https://b.example.com/final',
      expect.objectContaining({ redirect: 'manual' }),
    )
  })

  it('blocks a redirect to a private address instead of following it', async () => {
    mockLookup.mockImplementation(async (hostname: string) => {
      if (hostname === 'a.example.com') return [{ address: '93.184.216.34' }]
      if (hostname === 'internal.example.com') return [{ address: '10.0.0.5' }]
      throw new Error('unexpected hostname')
    })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'https://internal.example.com/metadata' },
      }),
    )

    await expect(fetchPublicUrl('https://a.example.com/start', {})).rejects.toThrow(
      SsrfBlockedError,
    )
  })

  it('bails out after too many redirects', async () => {
    mockLookup.mockResolvedValue([{ address: '93.184.216.34' }])
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(null, { status: 302, headers: { location: 'https://a.example.com/next' } }),
    )

    await expect(fetchPublicUrl('https://a.example.com/start', {})).rejects.toThrow(
      /too many redirects/i,
    )
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1)
  })
})
