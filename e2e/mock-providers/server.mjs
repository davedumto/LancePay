// Mock provider server for Playwright e2e runs.
//
// Serves two stub APIs on one port:
//   /horizon/*  — Stellar Horizon endpoints used by lib/stellar.ts
//   /offramp/*  — the off-ramp payout provider used by lib/offramp.ts
//
// State (submitted transactions, withdrawals) is recorded in memory and can
// be inspected via GET /__state for assertions.

import { createServer } from 'node:http'

const PORT = Number(process.env.MOCK_PROVIDERS_PORT || 3999)
const USDC_ISSUER = process.env.E2E_USDC_ISSUER || 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'

const state = {
  horizonTransactions: [],
  offrampWithdrawals: [],
}

const FEE_STATS = {
  last_ledger_base_fee: '100',
  min_accepted_fee: '100',
  mode_accepted_fee: '100',
  p10_accepted_fee: '100',
  p50_accepted_fee: '100',
  p95_accepted_fee: '100',
}

function horizonAccount(accountId) {
  return {
    id: accountId,
    account_id: accountId,
    sequence: '1',
    balances: [
      { asset_type: 'native', balance: '100000', limit: null, buying_liabilities: '0', selling_liabilities: '0' },
      {
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
        asset_issuer: USDC_ISSUER,
        balance: process.env.E2E_HORIZON_USDC_BALANCE || '10000',
        limit: '10000',
        buying_liabilities: '0',
        selling_liabilities: '0',
      },
    ],
    signers: [
      { key: accountId, weight: 1, type: 'ed25519_public_key' },
      {
        key: process.env.E2E_DELEGATE_PUBKEY || accountId,
        weight: 1,
        type: 'ed25519_public_key',
      },
    ],
    thresholds: { low_threshold: 0, med_threshold: 1, high_threshold: 1 },
    flags: {},
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => resolve(data))
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const path = url.pathname

  if (path === '/__state') {
    return json(res, 200, state)
  }

  // ── Horizon stubs ──────────────────────────────────────────────
  if (path.startsWith('/horizon/')) {
    const p = path.slice('/horizon'.length)

    if (p === '/fee_stats' || p === '/fee_stats/') {
      return json(res, 200, FEE_STATS)
    }
    if (p === '/' || p === '') {
      return json(res, 200, {
        horizon: 'e2e-mock',
        core_supported_ledger: 1,
        core_status: { state: 'sync' },
      })
    }
    const accountMatch = p.match(/^\/accounts\/([A-Z0-9]+)/)
    if (accountMatch && req.method === 'GET') {
      return json(res, 200, horizonAccount(accountMatch[1]))
    }
    if (p === '/transactions' && req.method === 'POST') {
      await readBody(req)
      const hash = `e2e${Date.now().toString(16)}${state.horizonTransactions.length}`
      state.horizonTransactions.push({ hash, at: new Date().toISOString() })
      return json(res, 200, {
        hash,
        ledger: 1,
        successful: true,
        paging_token: hash,
        created_at: new Date().toISOString(),
        source_account: 'e2e',
      })
    }
    const txMatch = p.match(/^\/transactions\/([0-9a-f]+)/)
    if (txMatch && req.method === 'GET') {
      return json(res, 200, {
        hash: txMatch[1],
        ledger: 1,
        successful: true,
        memo: '',
        operation_count: 1,
        source_account: 'e2e',
      })
    }
    return json(res, 404, { status: 404, title: 'Not Found', detail: `no stub for ${p}` })
  }

  // ── Off-ramp stubs ─────────────────────────────────────────────
  if (path.startsWith('/offramp/')) {
    const p = path.slice('/offramp'.length)

    if (p === '/withdrawals' && req.method === 'POST') {
      const body = await readBody(req)
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { /* keep raw */ }
      const record = {
        id: `offramp-${state.offrampWithdrawals.length + 1}`,
        reference: req.headers['idempotency-key'] || parsed.reference,
        amount: parsed.amount,
        status: 'pending',
        receivedAt: new Date().toISOString(),
      }
      state.offrampWithdrawals.push(record)
      return json(res, 200, {
        transactionId: record.id,
        status: 'pending',
        reference: record.reference,
      })
    }
    const statusMatch = p.match(/^\/withdrawals\/(.+)$/)
    if (statusMatch && req.method === 'GET') {
      const found = state.offrampWithdrawals.find(
        (w) => w.reference === decodeURIComponent(statusMatch[1]) || w.id === decodeURIComponent(statusMatch[1]),
      )
      if (!found) return json(res, 404, { error: 'not found' })
      return json(res, 200, { transactionId: found.id, status: found.status })
    }
    return json(res, 404, { error: `no offramp stub for ${p}` })
  }

  return json(res, 404, { error: 'not found' })
})

server.listen(PORT, () => {
  console.log(`[mock-providers] listening on http://localhost:${PORT}`)
})
