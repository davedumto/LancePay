# Contributing to LancePay 💸

Thank you for your interest in contributing to LancePay! We welcome contributions from the community to help build a better payment platform for Nigerian freelancers.

---

## 🚀 How to Contribute

### 1. Fork the Repository

Click the "Fork" button at the top right of the repository page to create your own copy of the project.

### 2. Clone Your Fork

```bash
git clone https://github.com/YOUR_USERNAME/LancePay.git
cd LancePay
```

### 3. Create a New Branch

Create a descriptive branch name that reflects the feature or fix you're working on:

```bash
# For new features
git checkout -b feat-add-currency-converter

# For bug fixes
git checkout -b fix-invoice-validation-error

# For documentation
git checkout -b docs-update-stellar-guide

# For refactoring
git checkout -b refactor-payment-flow
```

**Branch Naming Convention:**

- `feat-` for new features
- `fix-` for bug fixes
- `docs-` for documentation changes
- `refactor-` for code refactoring
- `chore-` for maintenance tasks

### 4. Make Your Changes

- Write clean, readable code following our [Code Style Guide](./docs/CODE_STYLE.md)
- Keep components under 50 lines when possible
- Keep API routes under 40 lines when possible
- Avoid unnecessary abstractions — less code = less bugs
- Test your changes locally

### 5. Commit Your Changes

Write clear, descriptive commit messages:

```bash
git add .
git commit -m "feat: add NGN currency converter to dashboard"
```

**Commit Message Format:**

```
<type>: <description>

[optional body]
```

**Types:**

- `feat:` New feature
- `fix:` Bug fix
- `docs:` Documentation changes
- `refactor:` Code refactoring
- `chore:` Maintenance tasks
- `test:` Adding or updating tests

**Examples:**

```bash
git commit -m "feat: add Yellow Card withdrawal integration"
git commit -m "fix: resolve invoice PDF generation error"
git commit -m "docs: update README with Stellar migration info"
```

### 6. Push to Your Fork

```bash
git push origin YOUR_BRANCH_NAME
```

For example:

```bash
git push origin feat-add-currency-converter
```

### 7. Create a Pull Request

1. Go to the original LancePay repository
2. Click "Pull Requests" → "New Pull Request"
3. Click "compare across forks"
4. Select your fork and branch
5. Fill out the PR template (`.github/pull_request_template.md` — applied automatically) with:
   - **Title:** Clear, descriptive title (e.g., "Add Yellow Card withdrawal integration")
   - **Description:** What changes you made and why
   - **Related Issue:** Link to any related issues (e.g., "Closes #123")
   - **Testing:** How you tested your changes
   - **Money-Path Review Checklist:** If your change touches withdrawals, payout batches, collective wallets, webhooks/settlement, fees, auth, contracts, or `prisma/schema.prisma`, complete every item — tests, `Decimal` money handling, idempotency, authN/authZ, and audit logging — or explain why it does not apply
6. Request review from the [CODEOWNERS](./.github/CODEOWNERS) for the paths you touched; `main` requires code-owner approval before merge (see `docs/DEVOPS.md` → Branch protection & required reviews)
7. Click "Create Pull Request"

---

## 🧪 Test File Location Rules

Vitest is configured to run tests matching the following include patterns (`vitest.config.ts`):

- `tests/**/*.test.ts`: Integration, end-to-end, and cross-cutting test suites.
- `app/**/__tests__/**/*.test.ts` & `app/**/*.test.ts`: Next.js App Router route and component tests.
- `lib/**/*.test.ts`: Core utility and library unit tests.

All new and existing unit/integration tests must reside within one of these paths (`tests/`, `app/`, or `lib/`) using the `.test.ts` naming convention. Test files placed outside these configured globs are not executed by the CI test runner and will fail the repository test guard check.

## ♿ Accessibility Checklist

`eslint-plugin-jsx-a11y` recommended rules run at **error** level on all files
under `app/` and `components/` (see `eslint.config.mjs`). The public pay page
(`app/pay/[invoiceId]`) additionally has axe-core coverage in
`page.a11y.test.tsx` for the loading, ready, error, and success states.

When touching UI code, verify:

- [ ] Interactive elements are real `<button>`/`<a>` (or have correct roles) and are keyboard reachable
- [ ] Icon-only controls have an accessible name (`aria-label` or visible text); decorative icons are `aria-hidden="true"`
- [ ] Status changes move focus to the new state (see `stateHeadingRef` pattern in the pay page) or use `aria-live` regions
- [ ] Color is never the only signal for errors/success — pair with text or icons
- [ ] Form inputs have associated `<label>`s or `aria-label`s
- [ ] New public-facing states get an axe check in the relevant `*.a11y.test.tsx`

## 🔍 Pull Request Guidelines

### Before Submitting

- [ ] Code follows the [Code Style Guide](./docs/CODE_STYLE.md)
- [ ] Changes have been tested locally
- [ ] No console errors or warnings
- [ ] No secrets committed — gitleaks (incl. the Stellar key rule) must pass; see [docs/SECRET_SCANNING.md](./docs/SECRET_SCANNING.md)
- [ ] Documentation updated if needed
- [ ] Commit messages are clear and descriptive

### PR Description Template

```markdown
## Description

Brief description of what this PR does

## Type of Change

- [ ] New feature
- [ ] Bug fix
- [ ] Documentation update
- [ ] Code refactoring
- [ ] Other (please describe)

## Related Issue

Closes #(issue number)

## How Has This Been Tested?

Describe how you tested your changes

## Screenshots (if applicable)

Add screenshots for UI changes
```

---

## 🛠️ Development Setup

### Prerequisites

- Node.js 22 (see `.nvmrc` — run `nvm use`; `engines` in package.json enforces `>=22 <23` via `engine-strict`)
- npm 10+ — this repo is **npm-only**: `packageManager` is pinned and CI
  installs with `npm ci`. Do not commit `pnpm-lock.yaml`, `yarn.lock` or
  `bun.lock*`; a CI check rejects them. If you use corepack,
  `corepack enable` will pick up the pinned npm automatically.
- PostgreSQL (or Neon account)
- Git

### Installation

```bash
# Install dependencies (use npm ci for a CI-identical install)
npm ci

# Set up environment variables
cp .env.example .env.local
# Edit .env.local with your credentials

# Run database migrations
npx prisma migrate dev

# Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to view the app.

### Useful Commands

```bash
npm run dev          # Start development server
npm run build        # Build for production
npm run lint         # Run ESLint
npx prisma studio    # Open database UI
npx prisma migrate dev    # Create new migration
```

---

## 📝 Code Style Guidelines

We follow a **"less code = less bugs"** philosophy. Key principles:

1. **Minimize Abstractions**
   - Don't create utilities for one-time operations
   - Three similar lines > premature abstraction
   - Only abstract when you have 3+ repeated uses

2. **Keep Files Small**
   - Components: Max 50 lines
   - API routes: Max 40 lines
   - If longer, consider splitting

3. **No Over-Engineering**
   - Don't add features beyond what's requested
   - Don't add error handling for scenarios that can't happen
   - Trust internal code and framework guarantees

4. **Clear Naming**
   - Use descriptive variable/function names
   - Avoid abbreviations unless obvious
   - Components should be PascalCase
   - Functions/variables should be camelCase

See [CODE_STYLE.md](./docs/CODE_STYLE.md) for full guidelines.

---

## 🛠️ Verification & Helper Scripts (`scripts/`)

Standalone test, verification, and simulation scripts are located in the `scripts/` directory (excluded from Next.js type check and ESLint). Never place ad-hoc test scripts or scratch files in the repository root.

Available scripts:

- **`scripts/test-fee-quote.js`**: Simulates fee quotes, breakdown calculations (on-ramp, network, off-ramp), and effective NGN exchange rate math across tiers.
  ```bash
  node scripts/test-fee-quote.js
  ```
- **`scripts/test-p-and-l.js`**: Simulates profit-and-loss calculations, platform fees (0.5%), withdrawal fees (0.5%), and net earnings across typical and edge-case monthly volumes.
  ```bash
  node scripts/test-p-and-l.js
  ```
- **`scripts/test-path-payments.ts`**: Validates Stellar path payment strict-receive quotes and function signatures for multi-asset conversions.
  ```bash
  npx tsx scripts/test-path-payments.ts
  ```
- **`scripts/test-sponsored-reserves.ts`**: Validates Stellar sponsored reserves and fee-bump transaction structures for gasless onboarding.
  ```bash
  npx tsx scripts/test-sponsored-reserves.ts
  ```
- **`scripts/verify-moonpay-webhook.ts`**: Validates MoonPay HMAC signature verification and timestamp tamper resistance.
  ```bash
  npx tsx scripts/verify-moonpay-webhook.ts
  ```
- **`scripts/route-audit.mjs`**: Inventories every `app/api/**/route.ts` for auth helpers, rate limiting and input validation, sorted by risk (money-moving write routes first). Use it to prioritize hardening work.
  ```bash
  npm run audit:routes          # table
  node scripts/route-audit.mjs --json   # machine-readable for trend tracking
  ```
- **`scripts/check-route-tests.mjs`**: Fails when a PR adds a route handler without a colocated `*.test.ts(x)`; `// route-test-exempt: <reason>` opts out. Runs automatically in CI.
- **`scripts/check-licenses.mjs`** / **`scripts/check-unused-deps.mjs`**: Dependency review checks (see below).
- **`scripts/check-user-scoped-queries.mjs`**: Static analysis that fails when a route handler reads or writes a user-scoped model (`Invoice`, `BankAccount`, `Transaction`, withdrawals, API keys, webhooks, …) without a `userId`/ownership filter. Findings must be fixed or explicitly allowlisted.
  ```bash
  node scripts/check-user-scoped-queries.mjs          # report findings
  node scripts/check-user-scoped-queries.mjs --emit-allowlist   # regenerate allowlist
  ```

---

## 🛡️ Data-Access Guardrails

Two automated checks protect the data layer. Both run in CI via the test suite and must pass before merge.

### Money-moving models are lib-only (`lancepay/money-models-lib-only`)

Direct `prisma` access to money-moving models — `Transaction`, `WithdrawalTransaction`, `UserWithdrawalBalance`, `WithdrawalLedgerAudit` — is **forbidden in `app/` code** (route handlers, components). All reads and writes must go through service functions in `lib/` (e.g. `lib/withdrawal-ledger.ts`) so balance invariants, idempotency, and audit logging stay in one place.

- The ESLint rule `lancepay/money-models-lib-only` (see `eslint-rules/money-models-lib-only.mjs`) reports violations as errors.
- Existing violations are grandfathered in `eslint-rules/money-models-lib-only.allowlist.json`. **This list is a shrinking target**: remove entries as routes are migrated to lib services. Never add new entries — new money-moving logic belongs in `lib/` from the start.
- Route handlers should only parse, authorize, and delegate to lib services.

### User-scoped queries must filter by ownership

Every prisma read/write on a user-scoped model inside `app/api/**/route.ts` must include a `userId`/ownership filter in its arguments, or carry an explicit exemption:

- an inline `// user-scope-allow: <reason>` comment in the file, or
- an entry in `tests/fixtures/user-scope-allowlist.json` (file + line + reason) for cases where ownership is enforced earlier in the handler (e.g. an initial scoped fetch, admin routes, webhook ingress authenticated by provider signature).

The check is implemented by `scripts/check-user-scoped-queries.mjs` (TypeScript AST) and enforced by `tests/user-scoped-queries.test.ts`. It reports offending `file:line` pairs and fails on stale allowlist entries so the list cannot silently rot. When you fix a finding, delete its allowlist entry; when you add a genuinely unscoped query, add an allowlist entry **with a reviewed reason** — do not silence it.

---

## 🐛 Reporting Bugs

Found a bug? Please create an issue with:

1. **Clear title** describing the bug
2. **Steps to reproduce** the issue
3. **Expected behavior** vs actual behavior
4. **Screenshots** if applicable
5. **Environment details** (browser, OS, etc.)

---

## 💡 Suggesting Features

Have an idea? Create an issue with:

1. **Clear title** describing the feature
2. **Problem statement** — What problem does this solve?
3. **Proposed solution** — How would it work?
4. **Alternatives considered** — Other approaches you thought about
5. **Additional context** — Screenshots, mockups, examples

---

## ❓ Questions?

- Check existing [Issues](https://github.com/davedumto/LancePay/issues)
- Check the [Documentation](./docs/)
- Create a new issue with the "question" label

---

## 🎯 Good First Issues

Looking for where to start? Check out issues labeled:

- `good first issue` — Perfect for newcomers
- `help wanted` — We need community help
- `documentation` — Improve our docs

---

## 📜 Code of Conduct

- Be respectful and inclusive
- Focus on constructive feedback
- Help others learn and grow
- Keep discussions professional

---

## 🏷️ Issue Templates & Labels

Issues use structured forms under `.github/ISSUE_TEMPLATE/` (blank issues are disabled; security reports go through [SECURITY.md](./SECURITY.md) / GitHub Security Advisories):

- `bug` + `triage`: Bug reports (`bug_report.yml`)
- `enhancement` + `triage`: Feature requests (`feature_request.yml`)
- `engineering` + `triage`: Infrastructure, testing, and maintenance tasks (`engineering_task.yml`)

---

## 🔄 Dependency Update Policy (Dependabot)

`.github/dependabot.yml` checks `npm` and `github-actions` on a **weekly** schedule (capped at 5 open PRs per ecosystem):
- `next` (`next`, `eslint-config-next`) and `prisma` (`prisma`, `@prisma/*`) updates are grouped together.
- Major version bumps for `react` and `react-dom` are ignored so breaking framework migrations are handled manually.
- All Dependabot PRs must pass CI before merging.

### Dependency review policy

Every PR is checked by the `dependency-review` CI job:

- **Lockfile integrity** — `npm ci` fails when `package.json` and `package-lock.json` disagree; always commit the updated lockfile (`npm install` / `npm uninstall`), never hand-edit either file.
- **License policy** — `scripts/check-licenses.mjs` fails on copyleft/restricted SPDX licenses (GPL/AGPL/LGPL/SSPL/CC-BY-NC/UNLICENSED families). Legitimate exceptions (e.g. dynamically-linked `sharp` libvips binaries, transitive `rpc-websockets`) live in `scripts/license-allowlist.json` with a written reason and wildcard support (`name-*`).
- **Unused dependencies** — `scripts/check-unused-deps.mjs` reports declared packages never imported (npm-script binaries and root config plugins count as used). It is report-only in CI; before adding a dependency, verify it is actually imported, and remove packages that are not — unused deps are supply-chain surface.
- **Vulnerability audit** — `npm audit --audit-level=high` runs informationally in CI; `npm run audit` (moderate) is the manual gate. Do not add new high-severity advisories without a documented mitigation.
- Prefer versions published at least 7 days ago; avoid floating ranges (`latest`, `*`).

---

## 📊 Test Coverage

Run Vitest with the `v8` coverage provider locally:

```bash
npm run test:coverage
```

Coverage includes `lib/**/*.ts` and the money-moving API routes (`app/api/withdrawals/**`, `app/api/webhooks/**`, `app/api/invoices/**`) and enforces minimum thresholds configured in `vitest.config.ts`. CI uploads the `coverage/` report as a workflow artifact.

---

## 🙏 Thank You!

Every contribution, no matter how small, helps make LancePay better for Nigerian freelancers. We appreciate your time and effort!

Built with ❤️ for Nigerian freelancers.
