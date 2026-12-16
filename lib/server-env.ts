import { z } from 'zod'

const serverEnvSchema = z.object({
  NEXT_PUBLIC_STELLAR_NETWORK: z.enum(['testnet', 'mainnet']).optional(),
  NEXT_PUBLIC_STELLAR_HORIZON_URL: z.string().url().optional(),
  STELLAR_NETWORK: z.enum(['testnet', 'mainnet', 'public']).optional(),
  STELLAR_FUNDING_WALLET_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  STELLAR_FUNDING_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  NEXT_PUBLIC_USDC_CODE: z.string().min(1).optional(),
  NEXT_PUBLIC_USDC_ISSUER: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
  STELLAR_MAX_FEE: z.coerce.number().int().positive().optional(),
  NEXT_PUBLIC_PRIVY_APP_ID: z.string().min(1).optional(),
  PRIVY_APP_SECRET: z.string().min(1).optional(),
  OFFRAMP_API_KEY: z.string().min(1).optional(),
  OFFRAMP_API_SECRET: z.string().min(1).optional(),
  OFFRAMP_API_URL: z.string().url().optional(),
})

export type ServerEnv = {
  stellarNetwork: 'testnet' | 'mainnet'
  horizonUrl: string
  fundingSecret?: string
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

export function validateServerEnv(
  env: Record<string, string | undefined>,
  mode: string,
  warn: (message: string) => void = console.warn,
): ServerEnv {
  const parsed = serverEnvSchema.safeParse(env)
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)

  const rawNetwork = env.NEXT_PUBLIC_STELLAR_NETWORK ?? env.STELLAR_NETWORK
  const network = rawNetwork === 'mainnet' || rawNetwork === 'public' ? 'mainnet' : 'testnet'
  const fundingSecret = env.STELLAR_FUNDING_WALLET_SECRET || env.STELLAR_FUNDING_SECRET
  const missingGroups: string[] = []

  if (!rawNetwork || !fundingSecret) missingGroups.push('Stellar')
  if (!env.NEXT_PUBLIC_PRIVY_APP_ID || !env.PRIVY_APP_SECRET) missingGroups.push('Privy')
  if (!env.OFFRAMP_API_KEY || !env.OFFRAMP_API_SECRET || !env.OFFRAMP_API_URL) {
    missingGroups.push('off-ramp')
  }

  const publicNetwork = env.NEXT_PUBLIC_STELLAR_NETWORK
  const serverNetwork = env.STELLAR_NETWORK
  if (
    publicNetwork &&
    serverNetwork &&
    (publicNetwork === 'mainnet') !== (serverNetwork === 'mainnet' || serverNetwork === 'public')
  ) {
    issues.push('NEXT_PUBLIC_STELLAR_NETWORK and STELLAR_NETWORK select different networks')
  }
  if (network === 'mainnet' && !env.NEXT_PUBLIC_USDC_ISSUER) {
    issues.push('NEXT_PUBLIC_USDC_ISSUER must be configured for mainnet')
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
    horizonUrl:
      horizonUrl ||
      (network === 'mainnet' ? 'https://horizon.stellar.org' : DEFAULT_HORIZON_URL),
    fundingSecret,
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
  'NEXT_PUBLIC_USDC_CODE',
  'NEXT_PUBLIC_USDC_ISSUER',
  'STELLAR_MAX_FEE',
  'NEXT_PUBLIC_PRIVY_APP_ID',
  'PRIVY_APP_SECRET',
  'OFFRAMP_API_KEY',
  'OFFRAMP_API_SECRET',
  'OFFRAMP_API_URL',
] as const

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