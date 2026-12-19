import { NextResponse } from 'next/server'

// GET /api/health — liveness probe for uptime monitors and load balancers.
// Intentionally trivial and side-effect free: it reports that the process is
// up, not that dependencies are reachable (use /api/health/ready for that).

export const dynamic = 'force-dynamic'

export async function GET() {
  return NextResponse.json({ status: 'ok' })
}
