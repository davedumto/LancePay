import { logger, logError } from "@/lib/logger";
import { getHorizonServer, withHorizonReadRetry } from "./horizon-client";
import { getServerEnv } from "./server-env";

/**
 * Stellar fee strategy: use Horizon's accepted-fee mode with a 1.5x safety
 * margin, cache it briefly, and fall back to 100 stroops if Horizon is down.
 * STELLAR_MAX_FEE sets the maximum, which is reported when it clamps a surge fee.
 *
 * This module (getDynamicFee / getFeeStats) is the single source of truth for
 * Stellar network base-fee decisions. lib/stellar.ts's internal
 * transactionFee() helper calls getDynamicFee() exclusively — every
 * transaction builder in lib/stellar.ts goes through it, never re-deriving a
 * fee itself (see lib/stellar-fees.test.ts, which pins this for every
 * builder). The unrelated lib/fees.ts module covers a different concern
 * entirely: PROVIDER fees (MoonPay/Transak/Yellow Card on/off-ramp
 * percentages), not the Stellar network transaction fee — do not conflate
 * the two.
 */
const server = getHorizonServer(getServerEnv().horizonUrl);

/**
 * Fee estimation configuration
 */
const FEE_CONFIG = {
  DEFAULT_FEE: "100", // stroops - fallback fee
  MULTIPLIER: 1.5, // Safety multiplier for mode fee
  CACHE_TTL: 30000, // 30 seconds in milliseconds
};

/**
 * Cached fee stats
 */
let cachedFeeStats: {
  fee: string;
  capActive: boolean;
  timestamp: number;
} | null = null;

/**
 * Fee stats from Horizon
 */
interface FeeStats {
  last_ledger_base_fee: string;
  min_accepted_fee: string;
  mode_accepted_fee: string;
  p10_accepted_fee: string;
  p50_accepted_fee: string;
  p95_accepted_fee: string;
}

/**
 * Fetch current fee stats from Horizon
 */
async function fetchFeeStats(): Promise<FeeStats> {
  const response = await withHorizonReadRetry(() => server.feeStats());
  return response as unknown as FeeStats;
}

/**
 * Calculate recommended fee with safety multiplier and configurable cap.
 */
function calculateFee(stats: FeeStats): { fee: string; capActive: boolean } {
  const modeFee = parseInt(stats.mode_accepted_fee, 10);
  const minFee = parseInt(stats.min_accepted_fee, 10);

  // Apply multiplier for safety
  const calculatedFee = Math.max(
    Math.ceil(modeFee * FEE_CONFIG.MULTIPLIER),
    minFee
  );

  const maxFee = getServerEnv().maxFee;
  const capActive = calculatedFee > maxFee;
  if (capActive) {
    logger.warn({
      calculatedFee,
      maxFee,
    }, "Dynamic Stellar fee clamped to configured maximum");
  }

  return { fee: Math.min(calculatedFee, maxFee).toString(), capActive };
}

function cacheFeeResult(
  result: { fee: string; capActive: boolean },
  timestamp: number,
): void {
  cachedFeeStats = { ...result, timestamp };
}

/**
 * Get dynamic fee with caching
 */
export async function getDynamicFee(): Promise<string> {
  const now = Date.now();

  // Return cached fee if still valid
  if (
    cachedFeeStats &&
    now - cachedFeeStats.timestamp < FEE_CONFIG.CACHE_TTL
  ) {
    return cachedFeeStats.fee;
  }

  try {
    // Fetch fresh fee stats
    const stats = await fetchFeeStats();
    const result = calculateFee(stats);

    cacheFeeResult(result, now);

    return result.fee;
  } catch (error) {
    logError(error, { context: "Error fetching fee stats, using default:" });
    // Fallback to default fee on error
    return FEE_CONFIG.DEFAULT_FEE;
  }
}

/**
 * Get fee stats for monitoring/analytics
 */
export async function getFeeStats(): Promise<{
  current_fee: string;
  stats: FeeStats | null;
  cached: boolean;
  cap_active: boolean;
}> {
  const now = Date.now();
  const cached =
    cachedFeeStats !== null &&
    now - cachedFeeStats.timestamp < FEE_CONFIG.CACHE_TTL;

  if (cached && cachedFeeStats) {
    return {
      current_fee: cachedFeeStats.fee,
      stats: null,
      cached: true,
      cap_active: cachedFeeStats.capActive,
    };
  }

  try {
    const stats = await fetchFeeStats();
    const result = calculateFee(stats);
    cacheFeeResult(result, now);

    return {
      current_fee: result.fee,
      stats,
      cached: false,
      cap_active: result.capActive,
    };
  } catch (error) {
    return {
      current_fee: FEE_CONFIG.DEFAULT_FEE,
      stats: null,
      cached: false,
      cap_active: false,
    };
  }
}

/**
 * Clear fee cache (useful for testing)
 */
export function clearFeeCache(): void {
  cachedFeeStats = null;
}
