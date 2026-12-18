import { Horizon } from '@stellar/stellar-sdk'

const REQUEST_TIMEOUT_MS = 30_000
const MAX_READ_ATTEMPTS = 3
const BASE_RETRY_DELAY_MS = 250
const MAX_RETRY_DELAY_MS = 2_000

const serverByUrl = new Map<string, Horizon.Server>()

type HorizonError = {
  code?: string
  response?: { status?: number }
}

function isRetryableReadError(error: unknown): boolean {
  const horizonError = error as HorizonError
  const status = horizonError?.response?.status
  return (
    status === 429 ||
    (status !== undefined && status >= 500) ||
    horizonError?.code === 'ECONNABORTED' ||
    horizonError?.code === 'ETIMEDOUT'
  )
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

/** Return the shared Horizon client for a URL and apply the SDK request timeout. */
export function getHorizonServer(url: string): Horizon.Server {
  const existing = serverByUrl.get(url)
  if (existing) return existing

  Horizon.AxiosClient.defaults.timeout = REQUEST_TIMEOUT_MS
  const server = new Horizon.Server(url)
  const loadAccount = server.loadAccount.bind(server)
  const fetchBaseFee = server.fetchBaseFee.bind(server)
  server.loadAccount = ((publicKey: string) =>
    withHorizonReadRetry(() => loadAccount(publicKey))) as Horizon.Server['loadAccount']
  server.fetchBaseFee = (() =>
    withHorizonReadRetry(() => fetchBaseFee())) as Horizon.Server['fetchBaseFee']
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