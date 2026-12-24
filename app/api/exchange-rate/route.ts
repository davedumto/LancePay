import { NextResponse } from "next/server";
import { getUsdToNgnRate } from "@/lib/exchange-rate";

export async function GET() {
  const { rate, lastUpdated, cacheAgeMs, source } = await getUsdToNgnRate();

  return NextResponse.json({
    rate,
    currency: "NGN",
    lastUpdated,
    // Where this rate value came from: live, cache, stale-cache or fallback.
    source,
    // Age of the rate in milliseconds — lets clients judge freshness.
    cacheAgeMs,
    cacheAgeSeconds: Math.floor(cacheAgeMs / 1000),
  });
}
