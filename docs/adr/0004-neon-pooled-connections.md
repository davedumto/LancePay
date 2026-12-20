# ADR 0004: Neon pooled connections for serverless Postgres

- **Status:** Accepted
- **Date:** 2025-01-20
- **Deciders:** Founding team

## Context

The app runs on Vercel serverless: every function instance can hold its own
connection pool. Prisma's default pool (`num_cpus * 2 + 1` per instance)
exhausts Neon's direct connection limit under modest concurrency. We also
need PITR backups and branch-based previews for staging.

## Decision

Use **Neon** as the Postgres provider and route runtime queries through the
**pooled endpoint** (PgBouncer, `-pooler` host) with a deliberately tiny
per-instance pool — `connection_limit=1`, short pool/connect timeouts —
applied in `lib/db-url.ts`/`lib/db.ts`. Migrations use the **direct** URL via
`DIRECT_URL` so DDL never goes through the pooler. Parameters already present
in `DATABASE_URL` always win, so operators can override without code changes.

Rejected alternatives: Supabase (weaker serverless connection story for our
stack), Prisma's Neon driver adapter (evaluated; kept as a documented
fallback in `docs/DEVOPS.md` §3 — the plain `DATABASE_URL` approach was
simpler and sufficient), and per-request clients (too slow, leaks
connections).

## Consequences

- Serverless bursts cannot exhaust Neon's connection limit; cold starts are
  bounded by `connect_timeout`.
- PgBouncer multiplexing means per-connection state (e.g. `SET` session vars,
  prepared-statement edge cases) must not be relied on — keep queries
  stateless.
- `DATABASE_URL` (runtime, pooled) and `DIRECT_URL` (migrations) must both be
  set correctly per environment; `docs/DEVOPS.md` documents the split.
- PITR window and branch restore procedures live in
  `docs/DISASTER_RECOVERY.md`.
