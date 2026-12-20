# LancePay 💸

**Instant international payments for Nigerian freelancers — powered by Stellar and stablecoins.**

LancePay enables freelancers to receive payments from global clients in minutes, not days. End-to-end cost is dominated by payment-provider fees — roughly 3.5% + $0.50 on the card on-ramp and 1.5% + $0.25 on the bank off-ramp, plus a negligible Stellar network fee (see `docs/FEE_QUOTE_API.md` for a live quote and `docs/FEES.md` for the full breakdown). Blockchain complexity is completely abstracted — users see invoices, balances, and bank withdrawals, nothing else.

---

## 🎯 What We're Building

A fintech platform that solves the biggest pain point for Nigerian freelancers: **receiving international payments quickly and cheaply**.

### The Problem
- Traditional payment methods (PayPal, Wise) have high fees (5-10%) and slow settlement (3-7 days)
- Nigerian freelancers lose significant portions of their earnings to fees and exchange rate markups
- Crypto solutions are too complex for non-technical users

### Our Solution
- **Create invoice** → Get shareable payment link
- **Client pays** → Card payment converts to USDC on Stellar
- **Instant settlement** → Funds arrive in 3-5 seconds
- **Withdraw to bank** → Convert to NGN via Yellow Card, instant bank transfer
- **Transparent end-to-end pricing** → Provider fees quoted up front (~5% all-in for card-to-bank), no hidden spreads

**Zero crypto knowledge required** — users never see wallets, private keys, or blockchain jargon.

---

## 🛠️ Tech Stack

- **Frontend:** Next.js 16 (App Router), React 19, Tailwind CSS v4
- **Backend:** Next.js API routes, Prisma ORM, PostgreSQL (Neon)
- **Authentication:** Privy (OAuth + embedded Stellar wallets)
- **Blockchain:** Stellar Network (USDC stablecoin)
- **Payments:** MoonPay (on-ramp), Yellow Card (off-ramp to Nigerian banks)
- **Email:** Resend

---

## 🌟 Why Stellar?

- ✅ **3-5 second settlement** with fees <$0.01
- ✅ **Yellow Card integration** — Direct off-ramp to Nigerian banks in 20+ African countries
- ✅ **475,000+ on/off-ramp access points** worldwide
- ✅ **Battle-tested** — Used by MoneyGram, Onafriq, and major African payment providers
- ✅ **Lower costs** — ~$0.75 per wallet (XLM reserves) vs building custom infrastructure

## 📁 Project Structure

```
├── app/              # Next.js app router: pages, layouts, and all API routes
│   └── api/          # REST endpoints — canonical top-level routes plus the
│                     # legacy routes-b/ (billing features) and routes-d/
│                     # (ops/admin/security) namespaces; see docs/MODULES.md
├── components/       # Reusable React UI components
├── hooks/            # Custom React hooks
├── lib/              # Business logic, domain services, and integrations
├── prisma/           # Database schema, migrations, and seed data
├── contracts/        # Soroban/smart-contract workspace (Rust crates)
├── tests/            # Cross-cutting test suites; route tests are colocated
│                     # next to route.ts — see docs/TESTING.md
├── scripts/          # Repo maintenance and verification scripts
├── config/           # Static configuration data (e.g. audit allowlist)
├── docs/             # Technical documentation (start at docs/MODULES.md)
└── public/           # Static assets
```

**API namespaces.** `app/api` has three route trees: canonical top-level
routes (`/api/<resource>`), plus legacy `routes-b/` and `routes-d/`
namespaces. Where they overlap, the namespace files are thin aliases of the
canonical handlers — the canonical path is authoritative. Full inventory and
policy: [`docs/MODULES.md`](./docs/MODULES.md#api-namespaces).

**Test locations.** Unit tests live next to the code they cover
(`*.test.ts(x)` beside `route.ts`, in `lib/`, `components/`, `app/`), or in
`tests/` for cross-cutting suites. `docs/TESTING.md` documents the
convention.

---

## 📖 Documentation

For contributors and developers:

- **[CONTRIBUTING.md](./CONTRIBUTING.md)** — How to contribute to this project
- **[Code Style Guide](./docs/CODE_STYLE.md)** — Code standards and best practices
- **[Module Architecture](./docs/MODULES.md)** — Architecture guide covering app routes, components, hooks, and lib domain services
- **[Architecture](./docs/ARCHITECTURE.md)** — Codebase map and cross-cutting flows
- **[what-I-am-building.md](./what-I-am-building.md)** — ⚠️ Original product *vision* doc (FreelancerPay402/x402). **Not implemented as written** — see the implementation-status table at the top of the file before relying on it.

---

## 🔄 How It Works

### Payment Flow

```
1. Freelancer creates invoice → Unique payment link generated
2. Client opens link → No account needed
3. Client pays via card → MoonPay converts to USDC on Stellar
4. Payment arrives → Freelancer's embedded wallet (3-5 seconds)
5. Email notification → Freelancer sees balance update
6. Freelancer withdraws → Yellow Card converts USDC → NGN
7. Funds arrive → Nigerian bank account (instant)
```

### Technical Flow

```
Client Card Payment
    ↓
MoonPay (Fiat → USDC on Stellar)
    ↓
Freelancer's Stellar Wallet (Privy embedded)
    ↓
Yellow Card API (USDC → NGN)
    ↓
Nigerian Bank Account
```

**Key Benefits:**
- Freelancers see the **full fee breakdown before sending** — on-ramp, network, and off-ramp fees are itemized in every quote (provider fees, not a platform markup)
- Payments arrive in **minutes, not days**
- No crypto knowledge required — just invoices and bank transfers

## 📄 License

This project is proprietary. All rights reserved.

---

Built with ❤️ for Nigerian freelancers.

---

## 🕰️ Cron Jobs

This project uses Vercel Cron Jobs to automate maintenance tasks.

**Auto-Cancellation of Overdue Invoices:**
Runs daily at 2:00 AM UTC (`0 2 * * *`). It automatically cancels unpaid invoices that meet the following criteria:
- **Status:** Pending
- **Due Date:** More than 90 days ago
- **Exclusions:** Invoices with active escrow, active disputes, or `doNotAutoCancel: true` are never auto-cancelled.
- **Transactional Guarantee:** Status updates (`cancelled`), lien releases, and audit log generation (`invoice.auto_cancelled`) are wrapped in an atomic database transaction (`prisma.$transaction`). If audit trail creation fails, the transaction rolls back so that the invoice remains `pending` without partial state corruption. Email notifications are dispatched fire-and-forget after commit.

Invoices are processed in keyset-paginated batches (`CANCEL_CRON_BATCH_SIZE`,
default 200) under a time budget (`CANCEL_CRON_TIME_BUDGET_MS`, default 50s,
`CANCEL_CRON_MAX_PAGES`, default 50); the response reports `processed`,
`remaining` and `outOfBudget` so the next run resumes the backlog.

**Race guard:** each invoice is cancelled with a conditional `updateMany`
that re-checks `status: 'pending'` plus all eligibility predicates. If a
MoonPay webhook (or any other writer) settles or changes the invoice
between the read and the write, the update affects zero rows and no
cancellation email or audit event is emitted for it.

**Webhook Delivery Retries:**
Runs every 5 minutes (`*/5 * * * *`). It picks up due `WebhookDelivery`
rows, claims each with a conditional update, redelivers, applies
exponential backoff (`lib/webhook-delivery.ts`), dead-letters after
`maxAttempts` (15), and auto-disables webhooks that hit 10 consecutive
failures (emailing the owner via `sendWebhookDisabledEmail`). Tune with
`WEBHOOK_RETRY_CRON_BATCH_SIZE` / `WEBHOOK_RETRY_CRON_MAX_BATCHES`.

To manually test the crons locally, run:
```bash
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/cron/cancel-overdue-invoices
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/cron/process-webhook-retries
```
