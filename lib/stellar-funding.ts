import { logger } from "@/lib/logger";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  FeeBumpTransaction,
  Transaction,
} from '@stellar/stellar-sdk'
import { getHorizonServer, withHorizonReadRetry } from './horizon-client'
import { getServerEnv } from './server-env'

/** Canonical and deprecated names for the funding wallet secret. */
export const FUNDING_SECRET_ENV = 'STELLAR_FUNDING_WALLET_SECRET'
export const DEPRECATED_FUNDING_SECRET_ENV = 'STELLAR_FUNDING_SECRET'

type WarnFn = (message: string) => void

let fundingSecretWarningEmitted = false

function warnFundingSecretOnce(message: string): void {
  if (fundingSecretWarningEmitted) return
  fundingSecretWarningEmitted = true
  logger.warn(message)
}

/**
 * Resolve the funding wallet secret from a single place.
 *
 * The canonical name wins when both are set. The legacy name is accepted as a
 * deprecated alias with one warning so existing deployments keep working while
 * operators migrate. The optional `warn` argument makes the warning observable
 * in tests without resetting module state.
 */
export function resolveFundingSecret(
  env: NodeJS.ProcessEnv = process.env,
  warn: WarnFn = warnFundingSecretOnce,
): string | undefined {
  const canonical = env[FUNDING_SECRET_ENV]?.trim()
  const deprecated = env[DEPRECATED_FUNDING_SECRET_ENV]?.trim()

  if (canonical) {
    if (deprecated) {
      warn(
        `${DEPRECATED_FUNDING_SECRET_ENV} is set alongside ${FUNDING_SECRET_ENV}; ` +
          `using ${FUNDING_SECRET_ENV} and ignoring the deprecated alias.`,
      )
    }
    return canonical
  }

  if (deprecated) {
    warn(
      `${DEPRECATED_FUNDING_SECRET_ENV} is deprecated; use ${FUNDING_SECRET_ENV} instead.`,
    )
    return deprecated
  }

  return undefined
}

/**
 * Runtime config for Stellar network operations.
 * Values are loaded lazily to avoid import-time failures in serverless environments.
 */
type StellarRuntimeConfig = {
  horizonUrl: string
  networkPassphrase: string
  fundingSecret: string
  startingBalanceXlm: string
  lowBalanceThresholdXlm: string
}

/**
 * Funding operation outcome.
 * - "funded": createAccount submitted successfully
 * - "skipped": destination already exists (or raced and already exists)
 * - "failed": definitive failure (non-retryable or retries exhausted)
 */
export type FundStatus = 'funded' | 'skipped' | 'failed'

export type FundResult = {
  status: FundStatus
  destination: string
  txHash?: string
  reason?: string
  lowBalance?: boolean
}

/**
 * Error with stable code for routing decisions (retry/skip/alert).
 */
class StellarFundingError extends Error {
  public readonly code: string
  public readonly destination?: string

  constructor(message: string, code: string, destination?: string) {
    super(message)
    this.name = 'StellarFundingError'
    this.code = code
    this.destination = destination
  }
}

type HorizonErrorLike = {
  response?: {
    status?: number
    headers?: Record<string, unknown>
    data?: {
      extras?: {
        result_codes?: {
          transaction?: string
          operations?: string[]
        }
      }
    }
  }
}

const RETRY_POLICY = {
  maxAttempts: 3,
  baseDelayMs: 750,
  maxDelayMs: 8000,
  /** Upper bound on one funding submission, including every retry and wait. */
  maxTotalMs: 30_000,
}

/**
 * Load config from env with strict validation.
 * Avoids non-null assertions and prevents import-time crashes.
 */
function getConfig(): StellarRuntimeConfig {
  const env = getServerEnv()
  const fundingSecret = env.fundingSecret
  if (!fundingSecret) {
    throw new StellarFundingError(
      `Missing ${FUNDING_SECRET_ENV} environment variable (or its deprecated alias ${DEPRECATED_FUNDING_SECRET_ENV}).`,
      'ENV_MISSING_FUNDING_SECRET'
    )
  }

  if (!StrKey.isValidEd25519SecretSeed(fundingSecret)) {
    throw new StellarFundingError(
      `Invalid ${FUNDING_SECRET_ENV} format.`,
      'ENV_INVALID_FUNDING_SECRET'
    )
  }

  return {
    horizonUrl: env.horizonUrl,
    networkPassphrase: env.networkPassphrase,
    fundingSecret,
    startingBalanceXlm: '2.0',
    lowBalanceThresholdXlm: '100.0',
  }
}

function keypairFromSecret(fundingSecret: string): Keypair {
  return Keypair.fromSecret(fundingSecret)
}

/** The single accessor for the configured funding keypair. */
export function getFundingKeypair(): Keypair {
  return keypairFromSecret(getConfig().fundingSecret)
}

/**
 * Convert decimal XLM string to stroops (1 XLM = 10^7 stroops) using bigint.
 * This avoids floating point rounding errors.
 */
function xlmToStroops(xlm: string): bigint {
  const trimmed = xlm.trim()
  if (!trimmed) throw new StellarFundingError('Empty XLM amount.', 'AMOUNT_EMPTY')

  const negative = trimmed.startsWith('-')
  if (negative) throw new StellarFundingError('Negative XLM amount.', 'AMOUNT_NEGATIVE')

  const [wholePartRaw, fracPartRaw = ''] = trimmed.split('.')
  const wholePart = wholePartRaw.replace(/^0+(?=\d)/, '') || '0'
  const fracPart = (fracPartRaw + '0000000').slice(0, 7)

  if (!/^\d+$/.test(wholePart) || !/^\d+$/.test(fracPart)) {
    throw new StellarFundingError('Invalid XLM amount format.', 'AMOUNT_INVALID')
  }

  const stroopsStr = `${wholePart}${fracPart}`
  return BigInt(stroopsStr)
}

function isValidDestination(destination: string): boolean {
  return StrKey.isValidEd25519PublicKey(destination)
}

/**
 * Horizon loadAccount:
 * - returns account if exists
 * - throws error with status 404 if not found
 */
async function destinationExists(server: Horizon.Server, destination: string): Promise<boolean> {
  try {
    await server.loadAccount(destination)
    return true
  } catch (e) {
    const err = e as HorizonErrorLike
    const status = err?.response?.status
    if (status === 404) return false
    throw e
  }
}

function extractResultCodes(e: unknown): { tx?: string; ops?: string[]; status?: number } {
  const err = e as HorizonErrorLike
  return {
    status: err?.response?.status,
    tx: err?.response?.data?.extras?.result_codes?.transaction,
    ops: err?.response?.data?.extras?.result_codes?.operations,
  }
}

function isRetryableError(e: unknown): boolean {
  const { status, tx } = extractResultCodes(e)

  // Network / gateway timeouts
  if (status === 429 || status === 504 || status === 502 || status === 503) return true

  const code = (e as HorizonErrorLike & { code?: string })?.code
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return true

  // Common transient transaction codes. tx_too_late means the time bounds
  // expired before inclusion; the next attempt rebuilds with fresh ones.
  if (tx === 'tx_bad_seq' || tx === 'tx_too_late') return true

  return false
}

/**
 * Whether the error proves this transaction never landed, so there is no need
 * to look its hash up: a 429 is refused before reaching the network, and an
 * expired transaction can no longer be included.
 */
function isDefinitelyNotApplied(e: unknown): boolean {
  const { status, tx } = extractResultCodes(e)
  return status === 429 || tx === 'tx_too_late'
}

/**
 * Parse Retry-After from a 429, as either delta-seconds or an HTTP date.
 */
function getRetryAfterMs(e: unknown): number | undefined {
  const { response } = e as HorizonErrorLike
  if (response?.status !== 429) return undefined

  const raw = response.headers?.['retry-after']
  const value = raw === undefined || raw === null ? '' : String(raw).trim()
  if (!value) return undefined
  if (/^\d+$/.test(value)) return Number(value) * 1000

  const retryAt = Date.parse(value)
  return Number.isNaN(retryAt) ? undefined : Math.max(0, retryAt - Date.now())
}

function isAlreadyExistsError(e: unknown): boolean {
  const { tx, ops } = extractResultCodes(e)

  // Depending on Horizon/SDK versions, "already exists" might appear as operation-level codes.
  // We treat any op_already_exists as idempotent success.
  if (ops && ops.some((c) => c === 'op_already_exists')) return true

  // Some environments may classify destination existence as a tx failure.
  // We keep this conservative; most commonly it's operation-level.
  if (tx === 'tx_failed' && ops && ops.includes('op_already_exists')) return true

  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function computeBackoffMs(attempt: number): number {
  const exp = Math.min(
    RETRY_POLICY.baseDelayMs * 2 ** (attempt - 1),
    RETRY_POLICY.maxDelayMs
  )
  const jitter = Math.floor(Math.random() * 250)
  return exp + jitter
}

/**
 * Reject once `deadline` passes so a hung request cannot outlive the budget.
 * The underlying request is not cancelled; `context` identifies it.
 */
async function withinDeadline<T>(
  work: Promise<T>,
  deadline: number,
  destination: string,
  context: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new StellarFundingError(
            `Funding time budget exceeded while ${context}.`,
            'RETRY_BUDGET_EXCEEDED',
            destination
          )
        ),
      Math.max(0, deadline - Date.now())
    )
  })

  try {
    return await Promise.race([work, expiry])
  } finally {
    clearTimeout(timer)
  }
}

async function getNativeBalanceStroops(server: Horizon.Server, publicKey: string): Promise<bigint> {
  const account = await server.loadAccount(publicKey)
  const native = account.balances.find((b) => b.asset_type === 'native')
  if (!native || !('balance' in native)) {
    throw new StellarFundingError(
      'Native XLM balance not found.',
      'BALANCE_NATIVE_NOT_FOUND',
      publicKey
    )
  }
  return xlmToStroops(native.balance)
}

/**
 * Submit createAccount with bounded retries for transient errors.
 * Attempts, waits and lookups share one RETRY_POLICY.maxTotalMs budget.
 * Handles "already exists" as a skip (idempotent success).
 */
async function submitCreateAccountWithRetry(params: {
  server: Horizon.Server
  networkPassphrase: string
  fundingKeypair: Keypair
  destination: string
  startingBalanceXlm: string
}): Promise<{ status: 'funded' | 'skipped'; txHash?: string; reason?: string }> {
  const { server, networkPassphrase, fundingKeypair, destination, startingBalanceXlm } = params

  const deadline = Date.now() + RETRY_POLICY.maxTotalMs

  for (let attempt = 1; attempt <= RETRY_POLICY.maxAttempts; attempt++) {
    let transactionHash: string | undefined
    try {
      const sourceAccount = await withinDeadline(
        server.loadAccount(fundingKeypair.publicKey()),
        deadline,
        destination,
        'loading the funding account'
      )

      const tx = new TransactionBuilder(sourceAccount, {
        fee: String(BASE_FEE),
        networkPassphrase,
      })
        .addOperation(
          Operation.createAccount({
            destination,
            startingBalance: startingBalanceXlm,
          })
        )
        .setTimeout(180)
        .build()

      tx.sign(fundingKeypair)

      transactionHash = tx.hash().toString('hex')

      const result = await withinDeadline(
        server.submitTransaction(tx),
        deadline,
        destination,
        `submitting transaction ${transactionHash}, which may still be applied`
      )

      logger.info({
        destination,
        txHash: result.hash,
        startingBalance: startingBalanceXlm,
        attempt,
      }, 'Account funded successfully')

      return { status: 'funded', txHash: result.hash }
    } catch (e) {
      if (e instanceof StellarFundingError) throw e

      if (isAlreadyExistsError(e)) {
        return { status: 'skipped', reason: 'destination_already_exists' }
      }

      if (isRetryableError(e)) {
        if (transactionHash && !isDefinitelyNotApplied(e)) {
          try {
            const submitted = await withinDeadline(
              withHorizonReadRetry(() =>
                server.transactions().transaction(transactionHash!).call()
              ),
              deadline,
              destination,
              `confirming transaction ${transactionHash}, which may still be applied`
            )
            return {
              status: 'funded',
              txHash: (submitted as { hash?: string }).hash || transactionHash,
            }
          } catch (lookupError) {
            // createAccount is idempotent (op_already_exists), so resubmitting
            // is safe even when a busy Horizon cannot confirm the outcome.
            const notFound = extractResultCodes(lookupError).status === 404
            if (!notFound && !isRetryableError(lookupError)) throw lookupError
          }
        }

        if (attempt >= RETRY_POLICY.maxAttempts) throw e

        // Never retry sooner than Retry-After asks; jitter keeps concurrent
        // signups from retrying in lockstep.
        const retryAfterMs = getRetryAfterMs(e)
        const delay =
          retryAfterMs === undefined
            ? computeBackoffMs(attempt)
            : retryAfterMs + Math.floor(Math.random() * 250)

        // Waiting past the budget would only hang the caller.
        if (Date.now() + delay >= deadline) throw e

        logger.warn({
          destination,
          attempt,
          nextAttempt: attempt + 1,
          maxAttempts: RETRY_POLICY.maxAttempts,
          delayMs: delay,
          error: extractResultCodes(e),
        }, 'Stellar funding retry scheduled')
        await sleep(delay)
        continue
      }

      const { status, tx, ops } = extractResultCodes(e)
      throw new StellarFundingError(
        `CreateAccount transaction failed (status=${status ?? 'n/a'}, tx=${tx ?? 'n/a'}, ops=${ops?.join(',') ?? 'n/a'
        }).`,
        'TX_SUBMIT_FAILED',
        destination
      )
    }
  }

  throw new StellarFundingError('Retries exhausted.', 'RETRIES_EXHAUSTED', params.destination)
}

/**
 * Get the USDC asset from environment variables.
 */
function getUsdcAsset(): Asset {
  const env = getServerEnv()
  return new Asset(env.usdcCode, env.usdcIssuer)
}

/**
 * Establish a USDC trustline for a newly created account.
 *
 * On Stellar, accounts must explicitly opt-in to hold non-native assets.
 * Without this trustline, any USDC payment to the wallet will fail with
 * `op_no_trust`.
 *
 * The funding wallet signs the changeTrust transaction on behalf of the
 * destination account (since we control the keypair during wallet creation).
 */
async function establishUsdcTrustline(params: {
  server: Horizon.Server
  networkPassphrase: string
  fundingKeypair: Keypair
  destination: string
}): Promise<void> {
  const { server, networkPassphrase, fundingKeypair, destination } = params
  const usdcAsset = getUsdcAsset()

  const account = await server.loadAccount(destination)

  // Check if trustline already exists
  const hasTrustline = account.balances.some(
    (b) =>
      'asset_code' in b &&
      'asset_issuer' in b &&
      b.asset_code === usdcAsset.getCode() &&
      b.asset_issuer === usdcAsset.getIssuer()
  )

  if (hasTrustline) {
    logger.info({ destination }, 'USDC trustline already exists')
    return
  }

  const tx = new TransactionBuilder(account, {
    fee: String(BASE_FEE),
    networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: usdcAsset }))
    .setTimeout(30)
    .build()

  // The funding wallet signs on behalf of the destination during setup.
  // In production, the destination keypair is available at creation time.
  tx.sign(fundingKeypair)

  await server.submitTransaction(tx)

  logger.info({ destination }, 'USDC trustline established')
}

/**
 * fundNewWallet
 *
 * Idempotent behavior:
 * - If destination already exists: returns { status: "skipped" }
 * - If createAccount races and destination gets created concurrently: returns { status: "skipped" }
 * - Otherwise: creates the account with configured starting balance
 *
 * Operational behavior:
 * - After funding attempt (funded/skipped), checks funding wallet balance and flags lowBalance if below threshold.
 * - Does NOT send alerts directly in this step; returns lowBalance flag for the caller to alert.
 */
export async function fundNewWallet(destination: string): Promise<FundResult> {
  if (!isValidDestination(destination)) {
    return {
      status: 'failed',
      destination,
      reason: 'invalid_destination_public_key',
    }
  }

  const cfg = getConfig()
  const server = getHorizonServer(cfg.horizonUrl)
  const fundingKeypair = keypairFromSecret(cfg.fundingSecret)

  try {
    // A rate-limited or unavailable Horizon must not end funding here: the
    // submission retries on its own and reports an existing account as skipped.
    const exists = await destinationExists(server, destination).catch((e: unknown) => {
      if (isRetryableError(e)) return false
      throw e
    })
    if (exists) {
      const lowBalance = await isFundingWalletLowBalance({
        server,
        fundingPublicKey: fundingKeypair.publicKey(),
        thresholdXlm: cfg.lowBalanceThresholdXlm,
      })

      return {
        status: 'skipped',
        destination,
        reason: 'destination_already_exists',
        lowBalance,
      }
    }

    const submit = await submitCreateAccountWithRetry({
      server,
      networkPassphrase: cfg.networkPassphrase,
      fundingKeypair,
      destination,
      startingBalanceXlm: cfg.startingBalanceXlm,
    })

    // Establish USDC trustline so the wallet can receive USDC payments (#279)
    if (submit.status === 'funded') {
      try {
        await establishUsdcTrustline({
          server,
          networkPassphrase: cfg.networkPassphrase,
          fundingKeypair,
          destination,
        })
      } catch (e) {
        logger.error({
          destination,
          error: (e as Error)?.message,
        }, 'Failed to establish USDC trustline')
        // Don't fail the entire funding — the trustline can be retried later
      }
    }

    const lowBalance = await isFundingWalletLowBalance({
      server,
      fundingPublicKey: fundingKeypair.publicKey(),
      thresholdXlm: cfg.lowBalanceThresholdXlm,
    })

    return {
      status: submit.status,
      destination,
      txHash: submit.txHash,
      reason: submit.reason,
      lowBalance,
    }
  } catch (e) {
    const err = e as Error
    logger.error({
      destination,
      errorCode: e instanceof StellarFundingError ? e.code : 'UNKNOWN',
      errorMessage: err?.message ?? 'Unknown error',
      horizonDetails: extractResultCodes(e),
    }, 'Stellar funding failed')

    return {
      status: 'failed',
      destination,
      reason: err?.message ?? 'unknown_error',
    }
  }
}

/**
 * Return funding wallet public key derived from configured secret.
 * Useful for operational monitoring or debugging (never exposes the secret).
 */
export function getFundingWalletPublicKey(): string {
  return getFundingKeypair().publicKey()
}

async function isFundingWalletLowBalance(params: {
  server: Horizon.Server
  fundingPublicKey: string
  thresholdXlm: string
}): Promise<boolean> {
  const { server, fundingPublicKey, thresholdXlm } = params

  try {
    const balance = await getNativeBalanceStroops(server, fundingPublicKey)
    const threshold = xlmToStroops(thresholdXlm)
    return balance < threshold
  } catch (e) {
    logger.warn({
      fundingPublicKey,
      horizonError: extractResultCodes(e),
      impact: 'lowBalance flag will be false',
    }, 'Funding wallet balance check failed')
    return false
  }
}

/**
 * fundNewWalletWithSponsoredReserves
 *
 * Creates a new account using Stellar's sponsored reserves feature (CAP-0033).
 * The sponsor account pays for the base reserve, so the new account doesn't need any XLM.
 * This allows users to interact exclusively with USDC without needing XLM for their wallet.
 *
 * How it works:
 * 1. Sponsor begins sponsoring future reserves
 * 2. Creates the account with 0 XLM starting balance
 * 3. Sponsor ends sponsoring future reserves
 *
 * Both the sponsor and the new account must sign this transaction.
 *
 * @param destination New account's public key
 * @returns FundResult with transaction hash and status
 */
export async function fundNewWalletWithSponsoredReserves(
  destination: string
): Promise<FundResult> {
  if (!isValidDestination(destination)) {
    return {
      status: 'failed',
      destination,
      reason: 'invalid_destination_public_key',
    }
  }

  const cfg = getConfig()
  const server = getHorizonServer(cfg.horizonUrl)
  const fundingKeypair = keypairFromSecret(cfg.fundingSecret)

  try {
    // Check if destination already exists
    const exists = await destinationExists(server, destination)
    if (exists) {
      return {
        status: 'skipped',
        destination,
        reason: 'destination_already_exists',
      }
    }

    // Load sponsor account
    const sponsorAccount = await server.loadAccount(fundingKeypair.publicKey())

    // Build transaction with sponsored reserve sandwich
    const tx = new TransactionBuilder(sponsorAccount, {
      fee: String(BASE_FEE),
      networkPassphrase: cfg.networkPassphrase,
    })
      // 1. Begin sponsoring
      .addOperation(
        Operation.beginSponsoringFutureReserves({
          sponsoredId: destination,
          source: fundingKeypair.publicKey(),
        })
      )
      // 2. Create account with 0 starting balance
      .addOperation(
        Operation.createAccount({
          destination,
          startingBalance: '0', // No XLM required!
          source: fundingKeypair.publicKey(),
        })
      )
      // 3. End sponsoring (must be signed by sponsored account)
      .addOperation(
        Operation.endSponsoringFutureReserves({
          source: destination,
        })
      )
      .setTimeout(180)
      .build()

    // Sign with sponsor
    tx.sign(fundingKeypair)

    // Note: In a real implementation, the new account owner would also sign
    // For this funding service, we assume we control the destination keypair during setup
    // In production, you'd need to coordinate signatures or use a different flow

    const result = await server.submitTransaction(tx)

    logger.info({
      destination,
      txHash: result.hash,
      sponsor: fundingKeypair.publicKey(),
    }, 'Account funded with sponsored reserves')

    const lowBalance = await isFundingWalletLowBalance({
      server,
      fundingPublicKey: fundingKeypair.publicKey(),
      thresholdXlm: cfg.lowBalanceThresholdXlm,
    })

    return {
      status: 'funded',
      destination,
      txHash: result.hash,
      lowBalance,
    }
  } catch (e) {
    const err = e as Error
    logger.error({
      destination,
      errorCode: e instanceof StellarFundingError ? e.code : 'UNKNOWN',
      errorMessage: err?.message ?? 'Unknown error',
      horizonDetails: extractResultCodes(e),
    }, 'Sponsored reserve funding failed')

    return {
      status: 'failed',
      destination,
      reason: err?.message ?? 'unknown_error',
    }
  }
}

/**
 * submitFeeBumpTransaction
 *
 * Submits a fee-bump transaction to accelerate or rescue a stuck transaction.
 * The fee account pays a higher fee to get the transaction processed faster.
 *
 * Fee-bump transactions are useful when:
 * - Original transaction is stuck due to low fees
 * - Network congestion requires higher fees
 * - Need to ensure transaction confirmation
 *
 * @param innerTxXdr XDR string of the original transaction to bump
 * @param maxFeePerOperation Maximum fee willing to pay per operation (in stroops)
 * @returns transaction hash of the fee-bump transaction
 */
export async function submitFeeBumpTransaction(
  innerTxXdr: string,
  maxFeePerOperation: string = '10000' // 0.001 XLM per operation
): Promise<{ status: 'success' | 'failed'; txHash?: string; reason?: string; resultCode?: string }> {
  const cfg = getConfig()
  const server = getHorizonServer(cfg.horizonUrl)
  const fundingKeypair = keypairFromSecret(cfg.fundingSecret)

  try {
    // Decode inner transaction
    const innerTx = TransactionBuilder.fromXDR(
      innerTxXdr,
      cfg.networkPassphrase
    ) as Transaction

    // Build fee-bump transaction
    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      fundingKeypair, // Fee source account
      maxFeePerOperation,
      innerTx,
      cfg.networkPassphrase
    )

    // Sign with fee account
    feeBumpTx.sign(fundingKeypair)

    // Submit to network
    const result = await server.submitTransaction(feeBumpTx)

    logger.info({
      innerTxHash: innerTx.hash().toString('hex'),
      feeBumpTxHash: result.hash,
      feeCharged: (result as any).fee_charged,
    }, 'Fee-bump transaction submitted')

    return {
      status: 'success',
      txHash: result.hash,
    }
  } catch (e) {
    const err = e as Error
    logger.error({
      errorCode: e instanceof StellarFundingError ? e.code : 'UNKNOWN',
      errorMessage: err?.message ?? 'Unknown error',
      horizonDetails: extractResultCodes(e),
    }, 'Fee-bump transaction failed')

    return {
      status: 'failed',
      reason: err?.message ?? 'unknown_error',
      resultCode: extractResultCodes(e).tx,
    }
  }
}

const FEE_BUMP_MAX_RETRIES = 3
const FEE_BUMP_RETRY_MULTIPLIER = 2

export interface FeeBumpRetryOptions {
  /** Maximum number of submission attempts (default 3). */
  maxRetries?: number
  /** Starting maxFeePerOperation in stroops (default '10000'); doubled on each insufficient-fee retry. */
  baseFeePerOperation?: string
}

export interface FeeBumpRetryResult {
  status: 'success' | 'failed'
  txHash?: string
  reason?: string
  /** Submission attempts actually made, so callers/logs can see how much surge pricing cost. */
  attempts: number
  /** The maxFeePerOperation actually used on the attempt that succeeded or exhausted retries. */
  finalFeePerOperation: string
}

/**
 * Submits a fee-bump transaction, retrying with a doubled maxFeePerOperation
 * each time Horizon rejects it as tx_insufficient_fee (the inner/outer fee no
 * longer clears the current surge price). Any other failure — a bad
 * signature, an already-applied inner transaction, a network error — is not
 * retried, since resubmitting would not change the outcome. Capped at
 * maxRetries (default 3) so sustained surge pricing fails loudly instead of
 * escalating the fee indefinitely.
 */
export async function submitFeeBumpTransactionWithRetry(
  innerTxXdr: string,
  options: FeeBumpRetryOptions = {},
): Promise<FeeBumpRetryResult> {
  const maxRetries = options.maxRetries ?? FEE_BUMP_MAX_RETRIES
  let feePerOperation = BigInt(options.baseFeePerOperation ?? '10000')
  let lastReason: string | undefined

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const result = await submitFeeBumpTransaction(innerTxXdr, feePerOperation.toString())

    if (result.status === 'success') {
      return { ...result, attempts: attempt, finalFeePerOperation: feePerOperation.toString() }
    }

    lastReason = result.reason
    const retryable = result.resultCode === 'tx_insufficient_fee'

    if (attempt === maxRetries || !retryable) {
      logger.warn({
        attempts: attempt,
        reason: lastReason,
        finalFeePerOperation: feePerOperation.toString(),
      }, 'Fee-bump transaction retries exhausted or failure not retryable')
      return {
        status: 'failed',
        reason: lastReason,
        attempts: attempt,
        finalFeePerOperation: feePerOperation.toString(),
      }
    }

    logger.warn({
      attempt,
      maxRetries,
      previousFeePerOperation: feePerOperation.toString(),
    }, 'Fee-bump transaction underpriced, retrying with a higher fee')
    feePerOperation *= BigInt(FEE_BUMP_RETRY_MULTIPLIER)
  }

  // Unreachable: the loop above always returns by its last iteration.
  return { status: 'failed', reason: lastReason, attempts: maxRetries, finalFeePerOperation: feePerOperation.toString() }
}
