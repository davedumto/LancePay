import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    virtualAccount: { findUnique: vi.fn(), update: vi.fn() },
    retiredVirtualAccountNumber: { create: vi.fn() },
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
  accountNumber: "1234567890",
  status: "active",
};

function request(
  body?: unknown,
  headers: Record<string, string> = { authorization: "Bearer token" },
) {
  return new NextRequest("http://localhost/api/virtual-accounts/close", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("POST /api/virtual-accounts/close", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (verifyAuthToken as any).mockResolvedValue({ userId: "privy-1" });
    (prisma.user.findUnique as any).mockResolvedValue({ id: "user-1" });
    (prisma.virtualAccount.findUnique as any).mockResolvedValue({
      ...accountRow,
    });
    (prisma.virtualAccount.update as any).mockImplementation(
      async ({ data }: any) => ({
        ...accountRow,
        ...data,
      }),
    );
    (prisma.retiredVirtualAccountNumber.create as any).mockResolvedValue({});
  });

  it("returns 401 without a token", async () => {
    const res = await POST(request({}, {}));
    expect(res.status).toBe(401);
  });

  it("404s when the caller has no virtual account", async () => {
    (prisma.virtualAccount.findUnique as any).mockResolvedValue(null);
    const res = await POST(request({}));
    expect(res.status).toBe(404);
  });

  it("409s when the account is already closed", async () => {
    (prisma.virtualAccount.findUnique as any).mockResolvedValue({
      ...accountRow,
      status: "closed",
    });
    const res = await POST(request({}));
    expect(res.status).toBe(409);
  });

  it("400s when reason is not a string", async () => {
    const res = await POST(request({ reason: 42 }));
    expect(res.status).toBe(400);
  });

  it("400s when reason is too long", async () => {
    const res = await POST(request({ reason: "x".repeat(200) }));
    expect(res.status).toBe(400);
  });

  it("closes the account and retires its number", async () => {
    const res = await POST(request({ reason: "User requested closure" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.virtualAccount.status).toBe("closed");
    expect(prisma.retiredVirtualAccountNumber.create).toHaveBeenCalledWith({
      data: {
        accountNumber: "1234567890",
        userId: "user-1",
        reason: "User requested closure",
      },
    });
  });

  it("accepts an empty body (reason is optional)", async () => {
    const res = await POST(request(undefined));
    expect(res.status).toBe(200);
  });

  it("returns 500 on an unexpected error", async () => {
    (prisma.virtualAccount.findUnique as any).mockRejectedValue(
      new Error("db down"),
    );
    const res = await POST(request({}));
    expect(res.status).toBe(500);
  });
});
