import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  userFindUnique,
  kycApplicationFindUnique,
  kycApplicationVersionFindMany,
} = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  kycApplicationFindUnique: vi.fn(),
  kycApplicationVersionFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    kycApplication: { findUnique: kycApplicationFindUnique },
    kycApplicationVersion: { findMany: kycApplicationVersionFindMany },
  },
}));
vi.mock("@/lib/auth", () => ({
  verifyAuthToken: vi.fn(async () => ({ userId: "privy-1" })),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

import { GET } from "./route";

function call() {
  const req = new NextRequest(
    "http://localhost/api/kyc-applications/app-1/history",
    {
      headers: { authorization: "Bearer token" },
    },
  );
  return GET(req, { params: Promise.resolve({ id: "app-1" }) });
}

describe("GET /api/kyc-applications/[id]/history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userFindUnique.mockResolvedValue({ id: "admin-1", role: "admin" });
    kycApplicationFindUnique.mockResolvedValue({ id: "app-1" });
    kycApplicationVersionFindMany.mockResolvedValue([]);
  });

  it("rejects a non-admin/compliance caller", async () => {
    userFindUnique.mockResolvedValue({ id: "user-2", role: "freelancer" });
    const res = await call();
    expect(res.status).toBe(403);
  });

  it("allows a compliance-role caller", async () => {
    userFindUnique.mockResolvedValue({ id: "c-1", role: "compliance" });
    const res = await call();
    expect(res.status).toBe(200);
  });

  it("404s when the application does not exist", async () => {
    kycApplicationFindUnique.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(404);
  });

  it("returns versions newest first", async () => {
    kycApplicationVersionFindMany.mockResolvedValue([
      { versionNumber: 2, snapshot: {} },
      { versionNumber: 1, snapshot: {} },
    ]);
    const res = await call();
    const body = await res.json();
    expect(body.versions.map((v: any) => v.versionNumber)).toEqual([2, 1]);
    expect(kycApplicationVersionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { versionNumber: "desc" } }),
    );
  });

  it("returns 500 on an unexpected error", async () => {
    kycApplicationFindUnique.mockRejectedValue(new Error("db down"));
    const res = await call();
    expect(res.status).toBe(500);
  });
});
