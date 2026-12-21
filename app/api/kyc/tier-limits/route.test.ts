import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: userFindUnique } },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

function makeRequest(token = "valid-token") {
  return new NextRequest("http://localhost/api/kyc/tier-limits", {
    headers: { authorization: token ? `Bearer ${token}` : "" },
  });
}

describe("GET /api/kyc/tier-limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest(""));
    expect(res.status).toBe(401);
  });

  it("returns 401 when the token does not resolve to a user", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue(null);
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it("resolves to the enhanced tier for an approved enhanced KYC application", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({
      id: "user-1",
      kycApplication: { status: "approved", level: "enhanced" },
    });
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.currentTier).toBe("enhanced");
    expect(body.currentLimits).toEqual(body.tiers.enhanced);
    expect(body.tiers.unverified.maxPerTransactionUsdc).toBe(0);
  });

  it("resolves to basic for an approved basic-level KYC application", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({
      id: "user-1",
      kycApplication: { status: "approved", level: "basic" },
    });
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.currentTier).toBe("basic");
  });

  it("resolves to unverified when there is no KYC application at all", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({ id: "user-1", kycApplication: null });
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.currentTier).toBe("unverified");
    expect(body.currentLimits.maxPerTransactionUsdc).toBe(0);
  });

  it("resolves to unverified when the KYC application is pending, not approved", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({
      id: "user-1",
      kycApplication: { status: "pending", level: "enhanced" },
    });
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.currentTier).toBe("unverified");
  });

  it("returns 500 and logs when the user lookup throws", async () => {
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockRejectedValue(new Error("db down"));
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(500);
  });
});
