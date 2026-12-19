import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import bundleAnalyzer from "@next/bundle-analyzer";

// Bundle analyzer is opt-in: `ANALYZE=true npm run analyze` (or
// `npm run analyze`) opens the interactive treemap report. Regular
// `next build` is unaffected. See docs/BUNDLE_BUDGET.md.
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Type errors must fail `next build` (#2085). Do not re-add
  // `typescript.ignoreBuildErrors`: CI also runs `npm run typecheck`.
};

// Source-map upload only runs when SENTRY_AUTH_TOKEN is set; org/project are
// read from env so no project identifiers live in the repo.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
});
export default withBundleAnalyzer(nextConfig);
