import { NextResponse } from 'next/server'
import { runReadinessChecks } from '@/lib/health'

// GET /api/health/ready — readiness probe: checks Postgres, Horizon and Resend
// configuration with short timeouts. Returns 503 with per-dependency status
// and latency when any dependency is unhealthy. Public but side-effect free.

export const dynamic = 'force-dynamic'

export async function GET() {
  const report = await runReadinessChecks()
  return NextResponse.json(report, { status: report.status === 'ready' ? 200 : 503 })
}
