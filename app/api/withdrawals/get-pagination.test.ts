import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    transaction: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/auth", () => ({ verifyAuthToken: vi.fn() }));

import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { GET } from "./route";
import { encodeCursor } from "@/lib/pagination";

function row(id: string, createdAt: string) {
  return {
    id,
    type: "withdrawal",
    status: "pending",
    amount: 10,
    currency: "USDC",
    createdAt: new Date(createdAt),
    bankAccount: null,
  };
}

function makeRequest(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/withdrawals${query}`, {
    headers: { authorization: "Bearer token" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: "privy-1" } as any);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "user-1",
    privyId: "privy-1",
  } as any);
});

describe("GET /api/withdrawals pagination", () => {
  it("returns the first page with nextCursor when more rows exist", async () => {
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([
      row("w3", "2026-01-03T00:00:00Z"),
      row("w2", "2026-01-02T00:00:00Z"),
      row("w1", "2026-01-01T00:00:00Z"),
    ] as any);

    const res = await GET(makeRequest("?limit=2"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.withdrawals).toHaveLength(2);
    expect(json.nextCursor).toBeTruthy();

    const query = vi.mocked(prisma.transaction.findMany).mock.calls[0][0] as any;
    expect(query.take).toBe(3);
    expect(query.where.type).toBe("withdrawal");
    expect(query.where.OR).toBeUndefined();
  });

  it("returns the last page with null nextCursor", async () => {
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([
      row("w1", "2026-01-01T00:00:00Z"),
    ] as any);

    const cursor = encodeCursor(row("w2", "2026-01-02T00:00:00Z"));
    const res = await GET(
      makeRequest(`?cursor=${encodeURIComponent(cursor)}`),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.withdrawals).toHaveLength(1);
    expect(json.nextCursor).toBeNull();

    const query = vi.mocked(prisma.transaction.findMany).mock.calls[0][0] as any;
    expect(query.where.OR[1].id.lt).toBe("w2");
  });

  it("rejects a tampered cursor with 400 INVALID_CURSOR", async () => {
    const res = await GET(makeRequest("?cursor=garbage"));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("INVALID_CURSOR");
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });
});
