import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  kycApplicationFindUnique,
  kycApplicationUpsert,
  kycApplicationVersionFindMany,
  kycApplicationVersionCount,
  kycApplicationVersionCreate,
} = vi.hoisted(() => ({
  kycApplicationFindUnique: vi.fn(),
  kycApplicationUpsert: vi.fn(),
  kycApplicationVersionFindMany: vi.fn(),
  kycApplicationVersionCount: vi.fn(),
  kycApplicationVersionCreate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ id: "user-1" })) },
    kycApplication: {
      findUnique: kycApplicationFindUnique,
      upsert: kycApplicationUpsert,
    },
    kycApplicationVersion: {
      findMany: kycApplicationVersionFindMany,
      count: kycApplicationVersionCount,
      create: kycApplicationVersionCreate,
    },
    $transaction: async (fn: any) =>
      fn({
        kycApplication: { upsert: kycApplicationUpsert },
        kycApplicationVersion: {
          count: kycApplicationVersionCount,
          create: kycApplicationVersionCreate,
        },
      }),
  },
}));
vi.mock("@/lib/auth", () => ({
  verifyAuthToken: vi.fn(async () => ({ userId: "privy-1" })),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

import { POST } from "./route";

const validBody = {
  fullName: "Ada Lovelace",
  dateOfBirth: "1990-01-01",
  countryCode: "NG",
  addressLine1: "1 Main St",
  city: "Lagos",
  postalCode: "100001",
};

function request(body: unknown) {
  return new NextRequest("http://localhost/api/kyc/submit", {
    method: "POST",
    headers: {
      authorization: "Bearer token",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/kyc/submit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    kycApplicationFindUnique.mockResolvedValue(null);
    kycApplicationVersionFindMany.mockResolvedValue([]);
    kycApplicationVersionCount.mockResolvedValue(0);
    kycApplicationVersionCreate.mockResolvedValue({});
    kycApplicationUpsert.mockImplementation(async ({ create }: any) => ({
      id: "app-1",
      ...create,
    }));
  });

  it("creates a fresh application and a version 1 snapshot", async () => {
    const res = await POST(request(validBody));
    expect(res.status).toBe(201);
    expect(kycApplicationVersionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNumber: 1,
          applicationId: "app-1",
        }),
      }),
    );
  });

  it("409s when the existing application is already approved", async () => {
    kycApplicationFindUnique.mockResolvedValue({
      id: "app-1",
      status: "approved",
    });
    const res = await POST(request(validBody));
    expect(res.status).toBe(409);
  });

  it("409s when the existing application is pending", async () => {
    kycApplicationFindUnique.mockResolvedValue({
      id: "app-1",
      status: "pending",
    });
    const res = await POST(request(validBody));
    expect(res.status).toBe(409);
  });

  it("allows a resubmission after rejection and increments the version number", async () => {
    kycApplicationFindUnique.mockResolvedValue({
      id: "app-1",
      status: "rejected",
      rejectionReason: "blurry id",
    });
    kycApplicationVersionFindMany.mockResolvedValue([
      { submittedAt: new Date(Date.now() - 86400000) },
    ]);
    kycApplicationVersionCount.mockResolvedValue(1);
    const res = await POST(request(validBody));
    expect(res.status).toBe(201);
    expect(kycApplicationVersionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ versionNumber: 2 }),
      }),
    );
  });

  it("429s once the resubmission cap is reached", async () => {
    kycApplicationFindUnique.mockResolvedValue({
      id: "app-1",
      status: "rejected",
    });
    const now = Date.now();
    kycApplicationVersionFindMany.mockResolvedValue([
      { submittedAt: new Date(now - 86400000) },
      { submittedAt: new Date(now - 2 * 86400000) },
      { submittedAt: new Date(now - 3 * 86400000) },
    ]);
    const res = await POST(request(validBody));
    expect(res.status).toBe(429);
    expect(kycApplicationUpsert).not.toHaveBeenCalled();
  });

  it("does not count resubmissions from outside the cap period", async () => {
    kycApplicationFindUnique.mockResolvedValue({
      id: "app-1",
      status: "rejected",
    });
    const now = Date.now();
    kycApplicationVersionFindMany.mockResolvedValue([
      { submittedAt: new Date(now - 40 * 86400000) },
      { submittedAt: new Date(now - 35 * 86400000) },
      { submittedAt: new Date(now - 31 * 86400000) },
    ]);
    const res = await POST(request(validBody));
    expect(res.status).toBe(201);
  });
});
