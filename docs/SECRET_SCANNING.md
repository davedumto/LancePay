# Secret scanning (gitleaks)

CI runs [gitleaks](https://github.com/gitleaks/gitleaks) on every push and pull
request via the `secret-scan` job in `.github/workflows/ci.yml`, using
`.gitleaks.toml` at the repo root. The scan covers full history
(`fetch-depth: 0`) and **fails the check on any finding**.

## Rules

- All default gitleaks rules are enabled (`[extend] useDefault = true`).
- A custom `stellar-secret-key` rule matches Stellar secret keys:
  `S` followed by 55 base32 characters. This matters because the repo handles
  keys that move real funds — `STELLAR_FUNDING_WALLET_SECRET`,
  `WITHDRAWAL_DELEGATE_SECRET_KEY`, and collective-wallet secrets stored via
  `encryptedSecretKey` — and generic scanners do not know the format.
- Stellar **public** keys (`G…`) are not secrets and are not flagged.

## Allowlist

Only documented fixtures are allowlisted, by path:

- `.env*.example` / `.env.test` templates
- `tests/fixtures/**` and `fixtures/**`

If you need to commit a fixture that looks like a real secret, prefer a
clearly fake value (e.g. `S` + repeated `X`) under `tests/fixtures/` — do not
widen the allowlist for convenience. Never commit a value that has ever been
a real credential, even a "testnet" one: testnet keys still control testnet
funds and train bad habits.

## If a secret slips through

1. **Rotate first, clean second.** A committed secret is compromised the
   moment it lands — assume it has been scraped. Rotate/revoke it before
   rewriting history.
   - Stellar secret keys: generate a new keypair and follow the relevant
     procedure — funding wallet and env secrets per `docs/DEVOPS.md`, the
     delegated withdrawal signer per the key-rotation docs, collective wallet
     secrets via wallet re-provisioning.
   - API keys/tokens (Privy, MoonPay, off-ramp, Resend, etc.): revoke in the
     provider dashboard and issue a new one.
2. **Remove it from the tree** and add the file/pattern to `.gitleaks.toml`
   only if it is a documented fixture.
3. **Rewrite history if the secret is still reachable** (`git filter-repo` /
   BFG), then force-push with coordination — history rewrites break open
   branches and clones.
4. **Audit usage.** Check provider dashboards and `AuditEvent`/transaction
   logs for activity while the secret was exposed.

## Verifying the custom rule

`tests/gitleaks-config.test.ts` extracts the `stellar-secret-key` regex from
`.gitleaks.toml` and asserts it detects a sample key and rejects non-keys, so
the CI rule cannot silently drift from the repo's key format.
