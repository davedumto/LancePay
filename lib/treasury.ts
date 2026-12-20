import { Keypair } from '@stellar/stellar-sdk'
import { getServerEnv } from './server-env'
import { getHorizonServer } from './horizon-client'
import { logger } from './logger'

/**
 * Treasury wallet validation.
 *
 * `TREASURY_WALLET_ADDRESS` receives every delegated withdrawal debit. A typo
 * or a copy-paste of the funding wallet address would route user funds to the
 * wrong account, so the address is validated three ways:
 *
 * 1. Format — `lib/server-env.ts` rejects anything that is not a Stellar
 *    public key (`G` + 55 base32 chars) at startup.
 * 2. Distinctness — startup warns when the treasury equals the funding
 *    wallet's public key (derived from `STELLAR_FUNDING_WALLET_SECRET`).
 * 3. Existence — `assertTreasuryWallet()` loads the account on Horizon so a
 *    well-formed but nonexistent address fails fast instead of at the first
 *    withdrawal. Called from `instrumentation.ts` at server boot and surfaced
 *    (masked) by the admin health route.
 */

export class TreasuryConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TreasuryConfigError'
  }
}

/** `GABC…WXYZ` — safe to expose in admin UIs and logs. */
export function maskStellarAddress(address: string | undefined | null): string | null {
  if (!address || address.length < 10) return null
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

/** Public key of the funding wallet, derived from its secret. Null when unset/invalid. */
export function fundingWalletPublicKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const secret = env.STELLAR_FUNDING_WALLET_SECRET || env.STELLAR_FUNDING_SECRET
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret).publicKey()
  } catch {
    return null
  }
}

export interface TreasuryWalletStatus {
  configured: boolean
  addressMasked: string | null
  equalsFundingWallet: boolean
  /** null when Horizon could not be reached; true/false from loadAccount. */
  accountExists: boolean | null
  horizonError?: string
}

/**
 * Snapshot of treasury configuration for the admin health check. Never
 * includes the full address — only `addressMasked`.
 */
export async function getTreasuryWalletStatus(): Promise<TreasuryWalletStatus> {
  // Read the raw env var rather than getServerEnv(): when configuration is
  // invalid getServerEnv() throws in production, and the health check must
  // still be able to report the treasury as unconfigured/degraded.
  const address = process.env.TREASURY_WALLET_ADDRESS?.trim() || undefined
  const fundingPublicKey = fundingWalletPublicKey()

  const status: TreasuryWalletStatus = {
    configured: Boolean(address),
    addressMasked: maskStellarAddress(address),
    equalsFundingWallet: Boolean(address && fundingPublicKey && address === fundingPublicKey),
    accountExists: null,
  }
  if (!address) return status

  let horizonUrl: string
  try {
    horizonUrl = getServerEnv().horizonUrl
  } catch {
    horizonUrl =
      process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL ||
      (process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet' ||
      process.env.STELLAR_NETWORK === 'mainnet' ||
      process.env.STELLAR_NETWORK === 'public'
        ? 'https://horizon.stellar.org'
        : 'https://horizon-testnet.stellar.org')
  }

  try {
    await getHorizonServer(horizonUrl).loadAccount(address)
    status.accountExists = true
  } catch (error: any) {
    const statusCode = error?.response?.status
    if (statusCode === 404) {
      status.accountExists = false
    } else {
      status.horizonError = error?.message ?? 'Horizon unreachable'
    }
  }
  return status
}

/**
 * Startup assertion: throws {@link TreasuryConfigError} with a clear message
 * when the treasury is missing, equals the funding wallet, or does not exist
 * on Horizon. Transient Horizon failures are logged but do not block boot —
 * a network blip must not take down deploys; the admin health check keeps
 * reporting `accountExists: null` until Horizon answers.
 */
export async function assertTreasuryWallet(): Promise<void> {
  const env = getServerEnv()
  const address = env.treasuryWalletAddress

  if (!address) {
    throw new TreasuryConfigError(
      'TREASURY_WALLET_ADDRESS is not configured; withdrawals cannot route funds.',
    )
  }

  const fundingPublicKey = fundingWalletPublicKey()
  if (fundingPublicKey && address === fundingPublicKey) {
    throw new TreasuryConfigError(
      'TREASURY_WALLET_ADDRESS equals the funding wallet address; ' +
        'configure a dedicated treasury account.',
    )
  }

  try {
    await getHorizonServer(env.horizonUrl).loadAccount(address)
  } catch (error: any) {
    if (error?.response?.status === 404) {
      throw new TreasuryConfigError(
        `TREASURY_WALLET_ADDRESS ${maskStellarAddress(address)} does not exist on ${env.horizonUrl} ` +
          '(Horizon returned 404); check for a typo.',
      )
    }
    logger.warn(
      { err: error, treasury: maskStellarAddress(address) },
      'Treasury wallet existence check skipped: Horizon unreachable at startup',
    )
  }
}
