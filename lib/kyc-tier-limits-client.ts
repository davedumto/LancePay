// Client-side accessor for GET /api/kyc/tier-limits, with an in-memory
// per-session cache so a page that renders the withdraw form repeatedly
// (or re-mounts) doesn't refetch static tier-limit config on every render.
import { apiFetch } from "@/lib/api-fetch";
import type { KycTierLevel, KycTierLimits } from "@/lib/kyc-config";

export interface TierLimitsResponse {
  tiers: Record<KycTierLevel, KycTierLimits>;
  currentTier: KycTierLevel;
  currentLimits: KycTierLimits;
}

let cached: { value: TierLimitsResponse; fetchedAt: number } | null = null;
const CLIENT_CACHE_TTL_MS = 5 * 60 * 1000;

/** Clears the in-memory cache; only used by tests. */
export function __clearTierLimitsCache() {
  cached = null;
}

/**
 * Fetches the caller's KYC tier limits, serving a cached copy when one was
 * fetched within `CLIENT_CACHE_TTL_MS`. Pass `force: true` to bypass it
 * (e.g. right after a KYC level change).
 */
export async function getKycTierLimits(
  authToken: string,
  options: { force?: boolean } = {},
): Promise<TierLimitsResponse> {
  if (
    !options.force &&
    cached &&
    Date.now() - cached.fetchedAt < CLIENT_CACHE_TTL_MS
  ) {
    return cached.value;
  }

  const value = await apiFetch<TierLimitsResponse>("/api/kyc/tier-limits", {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  cached = { value, fetchedAt: Date.now() };
  return value;
}
