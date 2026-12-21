import { Horizon } from '@stellar/stellar-sdk'

// Reads (loadAccount, fetchBaseFee, call-builder pages) are idempotent and
// cheap to retry, so they get a short timeout and automatic retries.
// Submission is not idempotent — a timed-out submit may have actually been
// applied — so it gets a longer timeout (Horizon's own close time can be a
// few seconds under load) and is never auto-retried here; callers reconcile
// an ambiguous outcome by polling the transaction hash (see
// lib/stellar.ts's submitAndConfirm/pollTransactionOutcome).
export const READ_TIMEOUT_MS = 10_000
export const SUBMIT_TIMEOUT_MS = 30_000

const MAX_READ_ATTEMPTS = 3
const BASE_RETRY_DELAY_MS = 250
const MAX_RETRY_DELAY_MS = 2_000

const serverByUrl = new Map<string, Horizon.Server>()

type HorizonError = {
  code?: string
  response?: {
    status?: number
    data?: { extras?: { result_codes?: { transaction?: string } } }
  }
}

export type HorizonErrorCategory =
  | 'timeout'
  | 'rate_limited'
  | 'server_error'
  | 'bad_sequence'
  | 'not_found'
  | 'client_error'
  | 'network_error'
  | 'unknown'

/**
 * Classifies a Horizon/axios error into a stable category so callers branch
 * on one shared taxonomy instead of re-deriving status/code checks ad hoc at
 * every call site.
 *
 * - `bad_sequence` — the source account's sequence number moved before this
 *   transaction was submitted (tx_bad_seq). Not retryable as-is: the caller
 *   must reload the account and rebuild the transaction with the current
 *   sequence before resubmitting.
 * - `timeout` / `rate_limited` / `server_error` — transient; safe to retry
 *   for reads, but for a submit the outcome is ambiguous (see SUBMIT_TIMEOUT_MS
 *   note above) and must be reconciled by hash, not blindly resubmitted.
 * - `not_found` — Horizon 404 (e.g. an unfunded account).
 * - `client_error` — any other 4xx (bad request, malformed transaction, ...).
 * - `network_error` — the request never reached Horizon at all.
 * - `unknown` — anything that doesn't match a recognized shape.
 */
export function categorizeHorizonError(error: unknown): HorizonErrorCategory {
  const horizonError = error as HorizonError
  const status = horizonError?.response?.status
  const txResultCode = horizonError?.response?.data?.extras?.result_codes?.transaction

  if (txResultCode === 'tx_bad_seq') return 'bad_sequence'
  if (horizonError?.code === 'ECONNABORTED' || horizonError?.code === 'ETIMEDOUT') return 'timeout'
  if (status === 429) return 'rate_limited'
  if (status === 404) return 'not_found'
  if (status !== undefined && status >= 500) return 'server_error'
  if (status !== undefined && status >= 400) return 'client_error'
  if (horizonError?.code === 'ECONNRESET' || horizonError?.code === 'ENOTFOUND') return 'network_error'
  return 'unknown'
}

/** Only timeouts, rate limiting and 5xx are safe to retry for idempotent reads. */
function isRetryableReadError(error: unknown): boolean {
  const category = categorizeHorizonError(error)
  return category === 'timeout' || category === 'rate_limited' || category === 'server_error'
}

function retryDelayMs(attempt: number): number {
  const exponentialDelay = Math.min(
    BASE_RETRY_DELAY_MS * 2 ** (attempt - 1),
    MAX_RETRY_DELAY_MS,
  )
  return exponentialDelay + Math.floor(Math.random() * 250)
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/** Rejects with a `timeout`-categorized error if `promise` doesn't settle within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`Horizon request timed out after ${ms}ms`), { code: 'ETIMEDOUT' }))
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/** Return the shared Horizon client for a URL and apply the SDK request timeout. */
export function getHorizonServer(url: string): Horizon.Server {
  const existing = serverByUrl.get(url)
  if (existing) return existing

  // Baseline axios timeout for any call not explicitly wrapped below;
  // read/submit wrappers apply their own, more specific timeout on top.
  Horizon.AxiosClient.defaults.timeout = READ_TIMEOUT_MS
  const server = new Horizon.Server(url)
  const loadAccount = server.loadAccount.bind(server)
  const fetchBaseFee = server.fetchBaseFee.bind(server)
  const submitTransaction = server.submitTransaction.bind(server)
  server.loadAccount = ((publicKey: string) =>
    withHorizonReadRetry(() => withTimeout(loadAccount(publicKey), READ_TIMEOUT_MS))) as Horizon.Server['loadAccount']
  server.fetchBaseFee = (() =>
    withHorizonReadRetry(() => withTimeout(fetchBaseFee(), READ_TIMEOUT_MS))) as Horizon.Server['fetchBaseFee']
  // Never retried here: a submit timeout does not mean the transaction was
  // rejected, so blindly resubmitting could double-apply it. Callers
  // reconcile an ambiguous outcome by polling the transaction hash.
  server.submitTransaction = ((transaction: Parameters<typeof submitTransaction>[0]) =>
    withTimeout(
      submitTransaction(transaction),
      SUBMIT_TIMEOUT_MS,
    )) as Horizon.Server['submitTransaction']
  serverByUrl.set(url, server)
  return server
}

/** Retry idempotent Horizon reads; transaction submissions must not use this wrapper. */
export async function withHorizonReadRetry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= MAX_READ_ATTEMPTS; attempt += 1) {
    try {
      return await read()
    } catch (error) {
      if (attempt === MAX_READ_ATTEMPTS || !isRetryableReadError(error)) {
        throw error
      }
      await delay(retryDelayMs(attempt))
    }
  }

  throw new Error('Horizon read retries exhausted')
}
