import { prisma } from '@/lib/db'

// Readiness checks for uptime monitors. Each dependency is probed with a
// short timeout; results expose status and latency only — never connection
// strings, hostnames or credentials.

export type DependencyStatus = 'ok' | 'error' | 'unconfigured'

export interface DependencyCheck {
  status: DependencyStatus
  latencyMs: number
}

export interface ReadinessReport {
  status: 'ready' | 'degraded'
  checks: {
    postgres: DependencyCheck
    horizon: DependencyCheck
    resend: DependencyCheck
  }
  timestamp: string
}

const CHECK_TIMEOUT_MS = 2_500
const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org'

function horizonUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL || DEFAULT_HORIZON_URL
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('check timed out')), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function timed(check: () => Promise<unknown>): Promise<DependencyCheck> {
  const start = Date.now()
  try {
    await withTimeout(check(), CHECK_TIMEOUT_MS)
    return { status: 'ok', latencyMs: Date.now() - start }
  } catch {
    return { status: 'error', latencyMs: Date.now() - start }
  }
}

async function checkPostgres(): Promise<DependencyCheck> {
  return timed(() => prisma.$queryRaw`SELECT 1`)
}

async function checkHorizon(): Promise<DependencyCheck> {
  const url = horizonUrl()
  return timed(async () => {
    const res = await fetch(`${url}/`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`horizon returned ${res.status}`)
  })
}

function checkResend(): DependencyCheck {
  // Configuration probe only — no network call. Email sending is verified by
  // the resend integration tests; readiness only needs the env contract.
  const start = Date.now()
  const configured = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM)
  return {
    status: configured ? 'ok' : 'unconfigured',
    latencyMs: Date.now() - start,
  }
}

export async function runReadinessChecks(): Promise<ReadinessReport> {
  const [postgres, horizon] = await Promise.all([checkPostgres(), checkHorizon()])
  const resend = checkResend()
  const checks = { postgres, horizon, resend }
  const degraded = Object.values(checks).some((c) => c.status !== 'ok')
  return {
    status: degraded ? 'degraded' : 'ready',
    checks,
    timestamp: new Date().toISOString(),
  }
}
