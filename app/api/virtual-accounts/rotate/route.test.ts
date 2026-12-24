import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    virtualAccount: { findUnique: vi.fn(), update: vi.fn() },
    retiredVirtualAccountNumber: { findUnique: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(async (ops: any[]) => Promise.all(ops)),
  },
}));
vi.mock("@/lib/auth", () => ({ verifyAuthToken: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

import { POST } from "./route";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";

const accountRow = {
  id: "va-1",
  userId: "user-1",
  accountNumber: "1111111111",
  status: "active",
};

const validBody = {
  bankName: "Wema Bank",
  accountNumber: "2222222222",
  accountName: "LancePay / Ada",
  provider: "paystack",
};

function request(body: unknown) {
  return new NextRequest("http://localhost/api/virtual-accounts/rotate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer token",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/virtual-accounts/rotate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (verifyAuthToken as any).mockResolvedValue({ userId: "privy-1" });
    (prisma.user.findUnique as any).mockResolvedValue({ id: "user-1" });
    (prisma.virtualAccount.findUnique as any).mockImplementation(
      async ({ where }: any) => {
        if (where.userId) return { ...accountRow };
        if (where.accountNumber === accountRow.accountNumber)
          return { id: "va-1" };
        return null;
      },
    );
    (prisma.retiredVirtualAccountNumber.findUnique as any).mockResolvedValue(
      null,
    );
    (prisma.virtualAccount.update as any).mockImplementation(
      async ({ data }: any) => ({
        ...accountRow,
        ...data,
      }),
    );
    (prisma.retiredVirtualAccountNumber.create as any).mockResolvedValue({});
  });

  it("404s when the caller has no virtual account", async () => {
    (prisma.virtualAccount.findUnique as any).mockResolvedValue(null);
    const res = await POST(request(validBody));
    expect(res.status).toBe(404);
  });

  it("400s when the new accountNumber equals the current one", async () => {
    const res = await POST(
      request({ ...validBody, accountNumber: accountRow.accountNumber }),
    );
    expect(res.status).toBe(400);
  });

  it("400s on an invalid accountNumber format", async () => {
    const res = await POST(request({ ...validBody, accountNumber: "!!bad!!" }));
    expect(res.status).toBe(400);
  });

  it("409s when the new accountNumber was previously retired", async () => {
    (prisma.retiredVirtualAccountNumber.findUnique as any).mockResolvedValue({
      id: "r-1",
    });
    const res = await POST(request(validBody));
    expect(res.status).toBe(409);
  });

  it("409s when the new accountNumber is already in use by another live account", async () => {
    (prisma.virtualAccount.findUnique as any).mockImplementation(
      async ({ where }: any) => {
        if (where.userId) return { ...accountRow };
        return { id: "other-account" };
      },
    );
    const res = await POST(request(validBody));
    expect(res.status).toBe(409);
  });

  it("rotates to a new account number and retires the old one", async () => {
    const res = await POST(request(validBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.virtualAccount.accountNumber).toBe("2222222222");
    expect(body.virtualAccount.status).toBe("active");
    expect(body.previousAccountNumber).toBe("1111111111");
    expect(prisma.retiredVirtualAccountNumber.create).toHaveBeenCalledWith({
      data: {
        accountNumber: "1111111111",
        userId: "user-1",
        reason: "rotated",
      },
    });
  });

  it("reactivates a previously closed account on rotation", async () => {
    (prisma.virtualAccount.findUnique as any).mockImplementation(
      async ({ where }: any) => {
        if (where.userId)
          return {
            ...accountRow,
            status: "closed",
            closedAt: new Date(),
            closureReason: "old",
          };
        return null;
      },
    );
    const res = await POST(request(validBody));
    expect(res.status).toBe(200);
    expect(prisma.virtualAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "active",
          closedAt: null,
          closureReason: null,
        }),
      }),
    );
  });

  it("returns 500 on an unexpected error", async () => {
    (prisma.virtualAccount.findUnique as any).mockRejectedValue(
      new Error("db down"),
    );
    const res = await POST(request(validBody));
    expect(res.status).toBe(500);
  });
});
