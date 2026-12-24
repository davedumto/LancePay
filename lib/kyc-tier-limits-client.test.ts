import { describe, it, expect, vi, beforeEach } from "vitest";

const apiFetch = vi.fn();
vi.mock("@/lib/api-fetch", () => ({ apiFetch }));

describe("getKycTierLimits client cache", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import("./kyc-tier-limits-client");
    mod.__clearTierLimitsCache();
  });

  it("fetches from the API on first call", async () => {
    apiFetch.mockResolvedValue({ currentTier: "basic" });
    const { getKycTierLimits } = await import("./kyc-tier-limits-client");
    const result = await getKycTierLimits("token-1");
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(result.currentTier).toBe("basic");
  });

  it("serves a cached response on a second call within the TTL", async () => {
    apiFetch.mockResolvedValue({ currentTier: "basic" });
    const { getKycTierLimits } = await import("./kyc-tier-limits-client");
    await getKycTierLimits("token-1");
    await getKycTierLimits("token-1");
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it("bypasses the cache when force is set", async () => {
    apiFetch.mockResolvedValue({ currentTier: "basic" });
    const { getKycTierLimits } = await import("./kyc-tier-limits-client");
    await getKycTierLimits("token-1");
    await getKycTierLimits("token-1", { force: true });
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });
});
