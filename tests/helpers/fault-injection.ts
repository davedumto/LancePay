/**
 * Fault-injection helpers for provider boundaries (Horizon, off-ramp API).
 *
 * `createFaultyFetch` wraps `fetch` with a configurable failure mode so tests
 * can exercise timeout, gateway-error, truncated-body and lost-response paths
 * without a real provider. Every call is recorded so tests can assert whether
 * the provider actually received the request — critical for the
 * "succeeded but response lost" case, where the provider may have processed
 * the payout even though the client saw a failure.
 *
 * `createFaultyHorizonRead` applies the same modes to async Horizon-style
 * reads (e.g. `server.loadAccount`), producing axios-shaped errors
 * (`error.response.status`, `error.code`) that `withHorizonReadRetry`
 * classifies as retryable or not.
 */

export type FetchFaultMode =
  /** Rejects with a TimeoutError, like AbortSignal.timeout firing. */
  | 'timeout'
  /** Rejects with a TypeError, like a dropped connection. */
  | 'connection-reset'
  /** Returns an HTTP error status (default 504). */
  | 'http-error'
  /** Returns 200 with a body that is not valid JSON. */
  | 'truncated-json'
  /** Returns 200 with syntactically valid JSON missing expected fields. */
  | 'partial-fields'
  /**
   * The provider processed the request but the response never reached the
   * client: the call is recorded, then fetch rejects with a network error.
   * Models the dangerous "unknown outcome" case for money movement.
   */
  | 'lost-response'

export interface FaultyFetchOptions {
  mode: FetchFaultMode
  /** HTTP status for 'http-error' mode. Default 504. */
  status?: number
  /** Error body for 'http-error' mode. Default a gateway HTML page. */
  errorBody?: string
  /** JSON body for 'partial-fields' mode. Default '{}'. */
  partialBody?: unknown
  /** Milliseconds to wait before responding. Default 0. */
  delayMs?: number
}

export interface RecordedFetchCall {
  url: string
  method: string
  headers: Record<string, string>
  body: string | null
}

export interface FaultyFetch {
  fetch: typeof fetch
  calls: RecordedFetchCall[]
  restore: () => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function timeoutError(): Error {
  const error = new Error('The operation timed out')
  error.name = 'TimeoutError'
  return error
}

/**
 * Build a `fetch` replacement that always exhibits `options.mode`.
 * Install with `vi.stubGlobal('fetch', faulty.fetch)`; `restore()` returns
 * the previous global.
 */
export function createFaultyFetch(options: FaultyFetchOptions): FaultyFetch {
  const calls: RecordedFetchCall[] = []
  const previous = globalThis.fetch

  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers: Record<string, string> = {}
    const rawHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined)
    if (rawHeaders) {
      if (rawHeaders instanceof Headers) {
        rawHeaders.forEach((value, key) => {
          headers[key] = value
        })
      } else if (Array.isArray(rawHeaders)) {
        for (const [key, value] of rawHeaders) headers[key] = value
      } else {
        Object.assign(headers, rawHeaders)
      }
    }
    calls.push({
      url,
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      headers,
      body: typeof init?.body === 'string' ? init.body : null,
    })

    if (options.delayMs) await sleep(options.delayMs)

    switch (options.mode) {
      case 'timeout':
        throw timeoutError()
      case 'connection-reset':
      case 'lost-response':
        // lost-response is recorded above: the provider "saw" the request.
        throw new TypeError('fetch failed: socket hang up')
      case 'http-error': {
        const status = options.status ?? 504
        return new Response(options.errorBody ?? '<html>502 Bad Gateway</html>', {
          status,
          headers: { 'content-type': 'text/html' },
        })
      }
      case 'truncated-json':
        return new Response('{"transactionId": "abc", "sta', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      case 'partial-fields':
        return new Response(JSON.stringify(options.partialBody ?? {}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    }
  }) as typeof fetch

  return {
    fetch: fetchImpl,
    calls,
    restore: () => {
      globalThis.fetch = previous
    },
  }
}

// ── Horizon-style reads ─────────────────────────────────────────────────────

export type HorizonFaultMode =
  /** Rejects with an axios-shaped timeout error (code ETIMEDOUT). */
  | 'timeout'
  /** Rejects with an axios-shaped 5xx error (response.status). */
  | 'http-error'
  /** Rejects with an axios-shaped rate-limit error (response.status 429). */
  | 'rate-limited'
  /** Rejects with a non-retryable 4xx error. */
  | 'client-error'
  /** Rejects with a network error (code ECONNRESET). */
  | 'connection-reset'
  /** Resolves with a truncated/partial payload instead of the full record. */
  | 'partial-payload'

export interface HorizonFaultPlan {
  /** Fault to apply. Omit for a healthy read. */
  mode?: HorizonFaultMode
  /** HTTP status for 'http-error' mode. Default 504. */
  status?: number
  /** Partial payload returned for 'partial-payload' mode. */
  partialPayload?: unknown
  /**
   * Ordered list of faults applied to successive calls; once exhausted the
   * wrapped read runs normally. Useful for retry tests (e.g. 504 then OK).
   */
  sequence?: Array<HorizonFaultMode | HorizonFaultPlan>
}

function horizonAxiosError(kind: 'timeout' | 'status' | 'network', status?: number): Error {
  const error = new Error(
    kind === 'timeout'
      ? 'timeout of 30000ms exceeded'
      : kind === 'network'
        ? 'socket hang up'
        : `Request failed with status code ${status}`,
  ) as Error & { code?: string; response?: { status: number } }
  if (kind === 'timeout') error.code = 'ETIMEDOUT'
  if (kind === 'network') error.code = 'ECONNRESET'
  if (kind === 'status') error.response = { status: status ?? 500 }
  return error
}

function applyHorizonFault(
  plan: HorizonFaultMode | HorizonFaultPlan | undefined,
  fallback: () => Promise<unknown>,
): Promise<unknown> {
  const mode = typeof plan === 'string' ? plan : plan?.mode
  const status = typeof plan === 'object' ? plan?.status : undefined
  const partial = typeof plan === 'object' ? plan?.partialPayload : undefined

  switch (mode) {
    case 'timeout':
      return Promise.reject(horizonAxiosError('timeout'))
    case 'rate-limited':
      return Promise.reject(horizonAxiosError('status', 429))
    case 'http-error':
      return Promise.reject(horizonAxiosError('status', status ?? 504))
    case 'client-error':
      return Promise.reject(horizonAxiosError('status', status ?? 400))
    case 'connection-reset':
      return Promise.reject(horizonAxiosError('network'))
    case 'partial-payload':
      return Promise.resolve(partial ?? null)
    default:
      return fallback()
  }
}

/**
 * Wrap an async Horizon-style read (e.g. `(pk) => server.loadAccount(pk)`)
 * with fault injection. Without a plan the read passes through unchanged.
 * With `sequence`, each call consumes the next fault; afterwards calls are
 * healthy. `calls` records how many times the underlying read ran.
 */
export function createFaultyHorizonRead<TArgs extends unknown[], TResult>(
  read: (...args: TArgs) => Promise<TResult>,
  plan?: HorizonFaultPlan,
): { read: (...args: TArgs) => Promise<TResult>; calls: number } {
  const state = { calls: 0, sequenceIndex: 0 }

  const wrapped = (async (...args: TArgs): Promise<TResult> => {
    let step: HorizonFaultMode | HorizonFaultPlan | undefined
    if (plan?.sequence) {
      step = plan.sequence[state.sequenceIndex]
      state.sequenceIndex += 1
    } else {
      step = plan
    }
    const hasFault = typeof step === 'string' ? true : Boolean(step?.mode)
    if (hasFault) {
      return (await applyHorizonFault(step, () =>
        Promise.resolve().then(() => read(...args)),
      )) as TResult
    }
    state.calls += 1
    return read(...args)
  }) as (...args: TArgs) => Promise<TResult>

  return {
    get read() {
      return wrapped
    },
    get calls() {
      return state.calls
    },
  }
}
