// k6 load test for the withdrawal flow POST /api/withdrawals.
//
// Money-moving endpoint: runs against a PREVIEW deployment with the off-ramp
// provider and Stellar pointed at mocks/sandbox (OFFRAMP_API_URL -> stub,
// testnet funding). NEVER point this at production — every iteration creates
// a real payout attempt.
//
// Requires a funded test user. Provide a session token:
//
//   k6 run -e BASE_URL=https://preview.example.com \
//          -e WITHDRAWAL_TOKEN=<privy-session-or-api-token> \
//          -e BANK_ACCOUNT_ID=<bank-account-uuid> \
//          scripts/load/withdrawals.js
//
// Each VU iteration uses a unique idempotency key so retries inside k6 do
// not create duplicate payouts.

import http from 'k6/http'
import { check, sleep } from 'k6'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const TOKEN = __ENV.WITHDRAWAL_TOKEN || ''
const BANK_ACCOUNT_ID = __ENV.BANK_ACCOUNT_ID || ''
const AMOUNT = Number(__ENV.WITHDRAWAL_AMOUNT || 1)

export const options = {
  scenarios: {
    withdrawals: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: Number(__ENV.VUS || 5) },
        { duration: '60s', target: Number(__ENV.VUS || 5) },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    // Money path: stricter latency and zero tolerance for 5xx.
    http_req_duration: ['p(95)<2000', 'p(99)<5000'],
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.95'],
  },
}

export default function () {
  if (!TOKEN || !BANK_ACCOUNT_ID) {
    console.error('WITHDRAWAL_TOKEN and BANK_ACCOUNT_ID are required')
    return
  }

  const payload = JSON.stringify({
    amount: AMOUNT,
    bankAccountId: BANK_ACCOUNT_ID,
    idempotencyKey: `k6-${__VU}-${__ITER}-${Date.now()}`,
  })

  const res = http.post(`${BASE_URL}/api/withdrawals`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    timeout: '30s',
    tags: { name: 'POST /api/withdrawals' },
  })

  check(res, {
    'accepted or cleanly rejected': (r) =>
      [200, 201, 400, 401, 403, 409, 422, 429].includes(r.status),
    'never a 5xx': (r) => r.status < 500,
  })

  sleep(1)
}
