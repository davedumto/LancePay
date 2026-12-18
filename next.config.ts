import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";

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
