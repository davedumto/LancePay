# Bundle Size Budget

CI fails the build when any route's **First Load JS** exceeds the budget in
[`bundle-budget.json`](../bundle-budget.json). The check parses the route
table printed by `next build` — no extra tooling required at build time.

## How it works

1. The `build` job runs `npm run build` and tees the output to
   `.next-build.log`.
2. `node scripts/check-bundle-budget.mjs .next-build.log` extracts the
   First Load JS column per route and compares it to
   `bundle-budget.json` (`defaultBudgetKb` applies to unlisted routes).
3. On failure the job lists every offending route; on PRs a markdown
   summary of all routes is posted as a PR comment.

## Bundle analyzer

The [Next.js bundle analyzer](https://nextjs.org/docs/app/guides/package-bundling)
is available behind an environment flag:

```bash
npm run analyze        # ANALYZE=true next build -> opens .next/analyze treemap
```

Use it to find which dependency (e.g. `swagger-ui-react`, `gsap`,
`framer-motion`, Privy SDK) is inflating a route before raising a budget.

## Raising a budget

Budgets exist to make bundle growth a deliberate decision. To raise one:

1. Run `npm run analyze` and identify the dependency(ies) responsible.
2. Prefer fixing the cause: `next/dynamic` the heavy component, move it
   behind a route boundary, or replace the dependency.
3. If the size is justified (e.g. `/api-docs` legitimately ships
   `swagger-ui-react`), update `bundle-budget.json` **in the same PR** and
   state the justification in the PR description. `--update-baseline`
   regenerates route budgets from measured output but must not be used to
   paper over unexplained growth:

   ```bash
   node scripts/check-bundle-budget.mjs .next-build.log --update-baseline
   ```

A budget bump without justification will be requested back in review.
