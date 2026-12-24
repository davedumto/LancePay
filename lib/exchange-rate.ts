import { logError } from "@/lib/logger";

/**
 * USD to NGN exchange rate provider with in-process caching.
 *
 * Caching & Concurrency Architecture:
 * - Module-Level TTL Cache: successfully fetched rates are cached in memory
 *   for EXCHANGE_RATE_CACHE_TTL_MS. The same constant drives the Next.js
 *   fetch `revalidate` window (converted to seconds), so the two can never
 *   drift apart. Documented in docs/FEE_QUOTE_API.md.
 * - In-Flight Request Deduplication: when the cache is cold or expired under
 *   concurrent load, a single in-flight promise is shared among all
 *   simultaneous callers, to avoid a thundering-herd stampede on
 *   exchangerate-api.com and exceeding its rate limit/quota.
 * - Stale-While-Revalidate Resiliency: if the provider errors while
 *   refreshing an expired cache, the last known good rate is served as
 *   stale data (source: 'stale-cache') rather than immediately dropping to
 *   the hardcoded fallback.
 * - Fallback Default: returns FALLBACK_RATE only when no live or cached
 *   rate is available at all (no API key configured, or the provider fails
 *   on a cold cache).
 */

const API_KEY_ENV = "EXCHANGE_RATE_API_KEY";

export const FALLBACK_RATE = 1600;

/**
 * Single source of truth for how long an exchange rate is considered fresh.
 * Used both for the in-process cache check below and for the Next.js fetch
 * `revalidate` window (converted to seconds), so the two can never drift
 * apart. Documented in docs/FEE_QUOTE_API.md.
 */
export const EXCHANGE_RATE_CACHE_TTL_MS = 60 * 1000; // 60 seconds

const FETCH_REVALIDATE_SECONDS = Math.floor(EXCHANGE_RATE_CACHE_TTL_MS / 1000);

/** Where a returned rate came from, so callers/clients can judge trust and freshness. */
export type ExchangeRateSource = "live" | "cache" | "stale-cache" | "fallback";

export interface UsdToNgnRateResult {
  rate: number;
  lastUpdated: string;
  fromCache: boolean;
  fallback?: boolean;
  stale?: boolean;
  /** Where this quote's rate value came from. */
  source: ExchangeRateSource;
  /**
   * Age of the returned rate in milliseconds — how stale the quote is.
   * 0 for a freshly fetched rate; callers should surface this so clients
   * can see rate freshness.
   */
  cacheAgeMs: number;
}

let cachedRate: number | null = null;
let lastFetched: number | null = null;
let inFlightPromise: Promise<UsdToNgnRateResult> | null = null;

/**
 * Resets the in-memory cache and in-flight promise. Exported primarily for unit testing.
 */
export function resetExchangeRateCache(): void {
  cachedRate = null;
  lastFetched = null;
  inFlightPromise = null;
}

/**
 * Manually seeds the cache. Useful for test environments.
 */
export function setCachedExchangeRate(rate: number, timestamp: number): void {
  cachedRate = rate;
  lastFetched = timestamp;
}

function rateAgeMs(fetchedAt: number): number {
  return Math.max(0, Date.now() - fetchedAt);
}

async function fetchExchangeRateFromProvider(apiKey: string): Promise<number> {
  const res = await fetch(
    `https://v6.exchangerate-api.com/v6/${apiKey}/latest/USD`,
    { next: { revalidate: FETCH_REVALIDATE_SECONDS } },
  );

  if (!res.ok) {
    throw new Error(`Failed to fetch exchange rate: HTTP ${res.status}`);
  }

  const data = await res.json();
  const rate = data?.conversion_rates?.NGN;

  if (typeof rate !== "number" || Number.isNaN(rate) || rate <= 0) {
    throw new Error("Valid NGN conversion rate not found in response");
  }

  return rate;
}

export async function getUsdToNgnRate(): Promise<UsdToNgnRateResult> {
  const now = Date.now();

  // Return fresh cached rate if still within TTL.
  if (cachedRate !== null && lastFetched !== null && now - lastFetched < EXCHANGE_RATE_CACHE_TTL_MS) {
    return {
      rate: cachedRate,
      lastUpdated: new Date(lastFetched).toISOString(),
      fromCache: true,
      source: "cache",
      cacheAgeMs: rateAgeMs(lastFetched),
    };
  }

  // Deduplicate concurrent in-flight requests.
  if (inFlightPromise) {
    return inFlightPromise;
  }

  const apiKey = process.env[API_KEY_ENV];
  if (!apiKey) {
    if (cachedRate !== null && lastFetched !== null) {
      return {
        rate: cachedRate,
        lastUpdated: new Date(lastFetched).toISOString(),
        fromCache: true,
        stale: true,
        source: "stale-cache",
        cacheAgeMs: rateAgeMs(lastFetched),
      };
    }
    return {
      rate: FALLBACK_RATE,
      lastUpdated: new Date().toISOString(),
      fromCache: false,
      fallback: true,
      source: "fallback",
      cacheAgeMs: 0,
    };
  }

  inFlightPromise = (async () => {
    try {
      const rate = await fetchExchangeRateFromProvider(apiKey);
      const fetchTime = Date.now();

      cachedRate = rate;
      lastFetched = fetchTime;

      return {
        rate,
        lastUpdated: new Date(fetchTime).toISOString(),
        fromCache: false,
        source: "live" as const,
        cacheAgeMs: 0,
      };
    } catch (error) {
      logError(error, { context: "Exchange rate fetch failed:" });

      // Stale-while-revalidate: return the previous good rate if available.
      if (cachedRate !== null && lastFetched !== null) {
        return {
          rate: cachedRate,
          lastUpdated: new Date(lastFetched).toISOString(),
          fromCache: true,
          stale: true,
          source: "stale-cache" as const,
          cacheAgeMs: rateAgeMs(lastFetched),
        };
      }

      // Hard fallback if no previous rate exists.
      return {
        rate: FALLBACK_RATE,
        lastUpdated: new Date().toISOString(),
        fromCache: false,
        fallback: true,
        source: "fallback" as const,
        cacheAgeMs: 0,
      };
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}
