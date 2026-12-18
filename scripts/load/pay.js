// k6 load test for the public pay page data endpoint GET /api/pay/{invoiceId}.
//
// This is the most visited endpoint — it is unauthenticated and hits the
// invoice lookup + audit write on every call, so it is the first place a
// traffic spike shows up.
//
// Run against a PREVIEW deployment (never production — this generates real
// load and audit rows):
//
//   k6 run -e BASE_URL=https://preview.example.com \
//          -e INVOICE_ID=INV-2026-0001 \
//          scripts/load/pay.js
//
// Optional: -e VUS=50 -e DURATION=2m to override the default ramp.

import http from 'k6/http'
import { check, sleep } from 'k6'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const INVOICE_ID = __ENV.INVOICE_ID || 'INV-2026-0001'

export const options = {
  scenarios: {
    pay_page_traffic: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: Number(__ENV.VUS || 20) },
        { duration: '60s', target: Number(__ENV.VUS || 20) },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    // Public page must stay fast: p95 under 800ms, almost no errors.
    http_req_duration: ['p(95)<800', 'p(99)<1500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
}

export default function () {
  const res = http.get(`${BASE_URL}/api/pay/${encodeURIComponent(INVOICE_ID)}`, {
    tags: { name: 'GET /api/pay/:invoiceId' },
    timeout: '10s',
  })

  check(res, {
    'status is 200': (r) => r.status === 200,
    'returns invoice payload': (r) => {
      try {
        const body = r.json()
        return body && typeof body.invoiceNumber === 'string' && typeof body.amount === 'number'
      } catch {
        return false
      }
    },
  })

  sleep(0.2)
}
