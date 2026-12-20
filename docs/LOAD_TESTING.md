# Load Testing

k6 scripts live in `scripts/load/`. They are designed to run against a
**preview/staging deployment** — never production — with provider calls
(off-ramp, Stellar/Horizon) pointed at mocks or sandbox credentials.

## Scripts

| Script | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| `scripts/load/pay.js` | `GET /api/pay/{invoiceId}` | none (public) | Public pay page traffic — invoice lookup + audit write per request |
| `scripts/load/withdrawals.js` | `POST /api/withdrawals` | Bearer session token | Money path — ledger reservation, delegated debit, off-ramp payout |

## Running

```bash
# Pay page (public)
k6 run -e BASE_URL=https://preview.example.com \
       -e INVOICE_ID=INV-2026-0001 \
       scripts/load/pay.js

# Withdrawals (needs a funded test user on the preview env)
k6 run -e BASE_URL=https://preview.example.com \
       -e WITHDRAWAL_TOKEN=<session-token> \
       -e BANK_ACCOUNT_ID=<bank-account-id> \
       -e WITHDRAWAL_AMOUNT=1 \
       scripts/load/withdrawals.js
```

Useful overrides: `-e VUS=50` (peak virtual users), `-e DURATION=2m` is not
wired — adjust `stages` in the script for longer runs. Install k6 from
<https://k6.io/docs/get-started/installation/>.

## Reading results

- `http_req_duration` thresholds: pay p95 < 800ms / p99 < 1.5s; withdrawals
  p95 < 2s / p99 < 5s (money path does a ledger transaction + two provider
  calls).
- `http_req_failed` must stay ~0. Withdrawals additionally assert no 5xx —
  a 5xx on the money path means funds may be in limbo (see the fault
  injection tests in `tests/withdrawals-fault-injection.test.ts`).
- `checks` rate must stay above the configured floor (0.99 pay, 0.95
  withdrawals — withdrawals legitimately return 4xx for edge cases).
- Watch `WithdrawalTransaction`/`Transaction` row growth and the
  `UserWithdrawalBalance` ledger for drift after a run; compare
  `availableUsdc` decrements against mocked provider payout counts.

## Rate-limit tuning

Middleware policies (`lib/rate-limit.ts`) are per-IP, in-process, 60s
windows. Current defaults and recommendations:

| Surface | Policy | Current | Recommended after baseline |
|---------|--------|---------|---------------------------|
| `GET /api/pay/*` | `api-pay` | 60/min per IP | Keep 60/min; raise to 120/min only if p95 stays <800ms at target VUs — pay is the most-abused public surface |
| `POST /api/auth/*` | `api-auth` | 30/min per IP | Keep 30/min — credential-stuffing surface |
| `POST /api/withdrawals` | none at middleware | — | Add a per-IP policy ~20/min **and** a per-user `RouteRateLimiter` inside the route (~10/min) — withdrawals are authenticated, so per-user is the correct key |
| `POST /api/webhooks/*` | none at middleware | — | Add ~240/min per IP — providers retry in bursts; signature verification already gates abuse |

The in-process store is per serverless instance, so treat limits as abuse
dampeners. If a single preview instance saturates before limits trip,
that is the signal to move the store to Redis (Upstash) rather than raise
the numbers.

## Baseline

Fill in after the first preview run (date, commit, VUs, provider mocks):

| Scenario | VUs | Duration | p50 | p95 | p99 | Error rate | Notes |
|----------|-----|----------|-----|-----|-----|------------|-------|
| pay.js   | 20  | 2m      | —   | —   | —   | —          |       |
| withdrawals.js | 5 | 2m  | —   | —   | —   | —          | requires funded test user + mocked offramp |
