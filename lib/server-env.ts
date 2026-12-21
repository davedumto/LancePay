import { Keypair, Networks } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { logger } from './logger'
import { FX_LOCK_SETTINGS, resolveFxLockMinutes } from './fx-lock-bounds'

/** Canonical Stellar network variable. */
export const STELLAR_NETWORK_ENV = 'NEXT_PUBLIC_STELLAR_NETWORK'
/** Deprecated alias for STELLAR_NETWORK_ENV, still accepted for compatibility. */
export const DEPRECATED_STELLAR_NETWORK_ENV = 'STELLAR_NETWORK'

/**
 * Variables safe to expose to the browser (Next.js inlines any
 * `NEXT_PUBLIC_*` name into the client bundle at build time — this section
 * exists so that is visible from the schema itself, not just the naming
 * convention).
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_STELLAR_NETWORK: z.enum(['testnet', 'mainnet']).optional(),
  NEXT_PUBLIC_STELLAR_HORIZON_URL: z.string().url().optional(),
  NEXT_PUBLIC_USDC_CODE: z.string().min(1).optional(),
  NEXT_PUBLIC_USDC_ISSUER: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
  NEXT_PUBLIC_PRIVY_APP_ID: z.string().min(1).optional(),
})

/** Server-only variables — secrets and server-side config, never bundled to the client. */
const serverSecretsEnvSchema = z.object({
  STELLAR_NETWORK: z.enum(['testnet', 'mainnet', 'public']).optional(),
  STELLAR_FUNDING_WALLET_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  STELLAR_FUNDING_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  TREASURY_WALLET_ADDRESS: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
  STELLAR_MAX_FEE: z.coerce.number().int().positive().optional(),
  PRIVY_APP_SECRET: z.string().min(1).optional(),
  OFFRAMP_API_KEY: z.string().min(1).optional(),
  OFFRAMP_API_SECRET: z.string().min(1).optional(),
  OFFRAMP_API_URL: z.string().url().optional(),
})

/**
 * One schema, split into a `public` and a `server` section merged together —
 * `validateServerEnv` below still validates all of it at once (identical
 * behavior to before this split; it's a documentation/structure change, not
 * a validation change). See `scripts/generate-env-example.mjs`, which
 * introspects this same schema to keep `.env.example` from drifting.
 */
const serverEnvSchema = publicEnvSchema.merge(serverSecretsEnvSchema)

/** Keys that belong in the public section — used by the `.env.example` generator and tests. */
export const PUBLIC_ENV_KEYS = Object.keys(publicEnvSchema.shape)
/** Keys that belong in the server-only section. */
export const SERVER_SECRET_ENV_KEYS = Object.keys(serverSecretsEnvSchema.shape)

export type ServerEnv = {
  stellarNetwork: 'testnet' | 'mainnet'
  networkPassphrase: string
  horizonUrl: string
  fundingSecret?: string
  treasuryWalletAddress?: string
  usdcCode: string
  usdcIssuer: string
  maxFee: number
  privyAppId?: string
  privyAppSecret?: string
  offrampApiKey?: string
  offrampApiSecret?: string
  offrampApiUrl?: string
}

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org'
const DEFAULT_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'

function normalizeStellarNetwork(
  value: string | undefined,
): 'testnet' | 'mainnet' | undefined {
  if (value === 'mainnet' || value === 'public') return 'mainnet'
  if (value === 'testnet') return 'testnet'
  return undefined
}

/**
 * Resolve the Stellar network from a single place.
 *
 * NEXT_PUBLIC_STELLAR_NETWORK is canonical; STELLAR_NETWORK is a deprecated
 * alias kept for existing deployments ('public' is accepted as mainnet).
 * The canonical value wins when both are set; a disagreement is surfaced via
 * `warn` so a split-network deploy cannot silently sign on one network while
 * funding on another.
 */
export function resolveStellarNetwork(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = (message) => logger.warn(message),
): 'testnet' | 'mainnet' | undefined {
  const canonicalRaw = env[STELLAR_NETWORK_ENV]?.trim()
  const aliasRaw = env[DEPRECATED_STELLAR_NETWORK_ENV]?.trim()
  const canonical = normalizeStellarNetwork(canonicalRaw)
  const alias = normalizeStellarNetwork(aliasRaw)

  if (aliasRaw && !canonicalRaw) {
    warn(
      `${DEPRECATED_STELLAR_NETWORK_ENV} is deprecated; use ${STELLAR_NETWORK_ENV} instead.`,
    )
  }
  if (canonical && alias && canonical !== alias) {
    warn(
      `${DEPRECATED_STELLAR_NETWORK_ENV}="${aliasRaw}" selects a different network ` +
        `than ${STELLAR_NETWORK_ENV}="${canonicalRaw}"; using ${STELLAR_NETWORK_ENV}.`,
    )
  }

  return canonical ?? alias
}

export function validateServerEnv(
  env: Record<string, string | undefined>,
  mode: string,
  warn: (message: string) => void = (message) => logger.warn(message),
): ServerEnv {
  const parsed = serverEnvSchema.safeParse(env)
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)

  const resolvedNetwork = resolveStellarNetwork(env, warn)
  const network = resolvedNetwork ?? 'testnet'
  const fundingSecret = env.STELLAR_FUNDING_WALLET_SECRET || env.STELLAR_FUNDING_SECRET
  const treasuryWalletAddress = env.TREASURY_WALLET_ADDRESS?.trim() || undefined
  const missingGroups: string[] = []

  if (!resolvedNetwork || !fundingSecret) missingGroups.push('Stellar')
  if (!treasuryWalletAddress) {
    issues.push('TREASURY_WALLET_ADDRESS must be configured for withdrawals')
  } else if (fundingSecret) {
    // A treasury that is the funding wallet itself would sweep every
    // withdrawal back into the hot wallet - almost always a copy-paste error.
    try {
      const fundingPublicKey = Keypair.fromSecret(fundingSecret).publicKey()
      if (fundingPublicKey === treasuryWalletAddress) {
        warn(
          'TREASURY_WALLET_ADDRESS equals the funding wallet address; ' +
            'withdrawals would pay the funding wallet itself. Use a dedicated treasury account.',
        )
      }
    } catch {
      // An invalid funding secret is already reported by the schema above.
    }
  }
  if (!env.NEXT_PUBLIC_PRIVY_APP_ID || !env.PRIVY_APP_SECRET) missingGroups.push('Privy')
  if (!env.OFFRAMP_API_KEY || !env.OFFRAMP_API_SECRET || !env.OFFRAMP_API_URL) {
    missingGroups.push('off-ramp')
  }

  if (network === 'mainnet' && !env.NEXT_PUBLIC_USDC_ISSUER) {
    issues.push('NEXT_PUBLIC_USDC_ISSUER must be configured for mainnet')
  }

  // A value that is not a duration at all is rejected. One outside the bounds
  // is usable after clamping, so it only warns.
  for (const setting of FX_LOCK_SETTINGS) {
    const { name, minMinutes, maxMinutes } = setting
    const { status, minutes } = resolveFxLockMinutes(setting, env)
    if (status === 'invalid') {
      issues.push(`${name} must be a whole number of minutes from ${minMinutes} to ${maxMinutes}`)
    } else if (status === 'clamped') {
      warn(
        `${name}="${env[name]}" is outside ${minMinutes}-${maxMinutes} minutes; using ${minutes}.`,
      )
    }
  }

  const horizonUrl = env.NEXT_PUBLIC_STELLAR_HORIZON_URL
  if (horizonUrl) {
    try {
      const host = new URL(horizonUrl).hostname
      if (host === 'horizon-testnet.stellar.org' && network === 'mainnet') {
        issues.push('NEXT_PUBLIC_STELLAR_HORIZON_URL is testnet but Stellar network is mainnet')
      }
      if (host === 'horizon.stellar.org' && network === 'testnet') {
        issues.push('NEXT_PUBLIC_STELLAR_HORIZON_URL is mainnet but Stellar network is testnet')
      }
    } catch {
      // The Zod issue below reports malformed URLs without crashing development startup.
    }
  }

  if (mode === 'production' && (issues.length > 0 || missingGroups.length > 0)) {
    const details = [...issues, ...missingGroups.map((group) => `missing required ${group} configuration`)]
    throw new Error(`Invalid server environment configuration: ${details.join('; ')}`)
  }

  if (mode === 'development' && (issues.length > 0 || missingGroups.length > 0)) {
    warn(`Server environment configuration warning: ${[...issues, ...missingGroups.map((group) => `incomplete ${group} configuration`)].join('; ')}`)
  }

  return {
    stellarNetwork: network,
    networkPassphrase:
      network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET,
    horizonUrl:
      horizonUrl ||
      (network === 'mainnet' ? 'https://horizon.stellar.org' : DEFAULT_HORIZON_URL),
    fundingSecret,
    treasuryWalletAddress,
    usdcCode: env.NEXT_PUBLIC_USDC_CODE || 'USDC',
    usdcIssuer: env.NEXT_PUBLIC_USDC_ISSUER || DEFAULT_USDC_ISSUER,
    maxFee: parsed.success ? parsed.data.STELLAR_MAX_FEE ?? 10_000 : 10_000,
    privyAppId: env.NEXT_PUBLIC_PRIVY_APP_ID,
    privyAppSecret: env.PRIVY_APP_SECRET,
    offrampApiKey: env.OFFRAMP_API_KEY,
    offrampApiSecret: env.OFFRAMP_API_SECRET,
    offrampApiUrl: env.OFFRAMP_API_URL,
  }
}

const SERVER_ENV_KEYS = [
  'NEXT_PUBLIC_STELLAR_NETWORK',
  'NEXT_PUBLIC_STELLAR_HORIZON_URL',
  'STELLAR_NETWORK',
  'STELLAR_FUNDING_WALLET_SECRET',
  'STELLAR_FUNDING_SECRET',
  'TREASURY_WALLET_ADDRESS',
  'NEXT_PUBLIC_USDC_CODE',
  'NEXT_PUBLIC_USDC_ISSUER',
  'STELLAR_MAX_FEE',
  'NEXT_PUBLIC_PRIVY_APP_ID',
  'PRIVY_APP_SECRET',
  'OFFRAMP_API_KEY',
  'OFFRAMP_API_SECRET',
  'OFFRAMP_API_URL',
  ...FX_LOCK_SETTINGS.map((setting) => setting.name),
]

let cachedServerEnv: ServerEnv | undefined
let cachedServerEnvKey: string | undefined

export function getServerEnv(): ServerEnv {
  const currentKey = JSON.stringify(SERVER_ENV_KEYS.map((key) => process.env[key]))
  if (!cachedServerEnv || cachedServerEnvKey !== currentKey) {
    cachedServerEnv = validateServerEnv(process.env, process.env.NODE_ENV ?? 'development')
    cachedServerEnvKey = currentKey
  }
  return cachedServerEnv
}