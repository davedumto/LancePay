import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Type errors must fail `next build` (#2085). Do not re-add
  // `typescript.ignoreBuildErrors`: CI also runs `npm run typecheck`.
};

export default nextConfig;
