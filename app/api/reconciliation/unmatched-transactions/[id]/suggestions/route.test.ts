import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();
const transactionFindUnique = vi.fn();
const bankStatementLineFindMany = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    transaction: { findUnique: transactionFindUnique },
    bankStatementLine: { findMany: bankStatementLineFindMany },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

function makeRequest(query = "", token: string | null = "token") {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest(
    `http://localhost/api/reconciliation/unmatched-transactions/tx-1/suggestions${query}`,
    { headers },
  );
}

describe("GET /api/reconciliation/unmatched-transactions/[id]/suggestions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthToken.mockResolvedValue({ userId: "privy-admin" });
    userFindUnique.mockResolvedValue({ id: "admin-1", role: "admin" });
    transactionFindUnique.mockResolvedValue({
      id: "tx-1",
      userId: "user-1",
      amount: 100,
      createdAt: new Date("2026-06-01T00:00:00Z"),
      externalId: "wd_abc",
      txHash: null,
      invoiceId: null,
      reconciliationStatus: "unmatched",
    });
    bankStatementLineFindMany.mockResolvedValue([]);
  });

  async function call(query = "") {
    const { GET } = await import("./route");
    return GET(makeRequest(query), { params: Promise.resolve({ id: "tx-1" }) });
  }

  it("rejects an unauthenticated request", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest("", null), {
      params: Promise.resolve({ id: "tx-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects a caller without admin/finance role", async () => {
    userFindUnique.mockResolvedValue({ id: "user-2", role: "freelancer" });
    const res = await call();
    expect(res.status).toBe(403);
  });

  it("404s when the transaction does not exist", async () => {
    transactionFindUnique.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(404);
  });

  it("409s when the transaction is not in an unmatched state", async () => {
    transactionFindUnique.mockResolvedValue({
      id: "tx-1",
      userId: "user-1",
      amount: 100,
      createdAt: new Date(),
      reconciliationStatus: "matched",
    });
    const res = await call();
    expect(res.status).toBe(409);
  });

  it("ranks candidate bank lines and returns the top matches", async () => {
    bankStatementLineFindMany.mockResolvedValue([
      {
        id: "good",
        amount: 100,
        transactionDate: new Date("2026-06-01T00:00:00Z"),
        reference: "wd_abc",
        description: null,
      },
      {
        id: "bad",
        amount: 9999,
        transactionDate: new Date("2026-06-01T00:00:00Z"),
        reference: null,
        description: null,
      },
    ]);
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.suggestions[0].bankStatementLineId).toBe("good");
    expect(body.suggestions).toHaveLength(2);
  });

  it("caps the limit query param to the max", async () => {
    bankStatementLineFindMany.mockResolvedValue(
      Array.from({ length: 30 }, (_, i) => ({
        id: `l${i}`,
        amount: 100 + i,
        transactionDate: new Date("2026-06-01T00:00:00Z"),
        reference: null,
        description: null,
      })),
    );
    const res = await call("?limit=1000");
    const body = await res.json();
    expect(body.suggestions.length).toBeLessThanOrEqual(20);
  });

  it("excludes bank lines already claimed by a manual payment or another transaction match (via the where clause)", async () => {
    await call();
    expect(bankStatementLineFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          manualPayment: { is: null },
          matchedTransaction: { is: null },
        }),
      }),
    );
  });
});
