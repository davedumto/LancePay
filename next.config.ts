import type { NextConfig } from "next";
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

export default withBundleAnalyzer(nextConfig);
