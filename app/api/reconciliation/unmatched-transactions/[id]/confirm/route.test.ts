import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();
const transactionFindUnique = vi.fn();
const bankStatementLineFindUnique = vi.fn();
const transactionUpdate = vi.fn();
const logAuditEvent = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/audit", () => ({ logAuditEvent }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    transaction: {
      findUnique: transactionFindUnique,
      update: transactionUpdate,
    },
    bankStatementLine: { findUnique: bankStatementLineFindUnique },
    $transaction: async (fn: any) =>
      fn({ transaction: { update: transactionUpdate } }),
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

function makeRequest(body?: unknown, token: string | null = "token") {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest(
    "http://localhost/api/reconciliation/unmatched-transactions/tx-1/confirm",
    {
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

describe("POST /api/reconciliation/unmatched-transactions/[id]/confirm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthToken.mockResolvedValue({ userId: "privy-admin" });
    userFindUnique.mockResolvedValue({ id: "admin-1", role: "admin" });
    transactionFindUnique.mockResolvedValue({
      id: "tx-1",
      userId: "user-1",
      invoiceId: null,
      reconciliationStatus: "unmatched",
    });
    bankStatementLineFindUnique.mockResolvedValue({
      id: "line-1",
      userId: "user-1",
      manualPayment: null,
      matchedTransaction: null,
    });
  });

  async function call(body?: unknown, token: string | null = "token") {
    const { POST } = await import("./route");
    return POST(makeRequest(body, token), {
      params: Promise.resolve({ id: "tx-1" }),
    });
  }

  it("rejects an unauthenticated request", async () => {
    const res = await call({ bankStatementLineId: "line-1" }, null);
    expect(res.status).toBe(401);
  });

  it("rejects a non-admin/finance caller", async () => {
    userFindUnique.mockResolvedValue({ id: "user-2", role: "freelancer" });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(403);
  });

  it("400s when bankStatementLineId is missing", async () => {
    const res = await call({});
    expect(res.status).toBe(400);
  });

  it("404s when the transaction does not exist", async () => {
    transactionFindUnique.mockResolvedValue(null);
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(404);
  });

  it("409s when the transaction is not unmatched", async () => {
    transactionFindUnique.mockResolvedValue({
      id: "tx-1",
      userId: "user-1",
      invoiceId: null,
      reconciliationStatus: "matched",
    });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(409);
  });

  it("400s when the bank line belongs to a different user", async () => {
    bankStatementLineFindUnique.mockResolvedValue({
      id: "line-1",
      userId: "other-user",
      manualPayment: null,
      matchedTransaction: null,
    });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(400);
  });

  it("409s when the bank line is already claimed by a manual payment", async () => {
    bankStatementLineFindUnique.mockResolvedValue({
      id: "line-1",
      userId: "user-1",
      manualPayment: { id: "mp-1" },
      matchedTransaction: null,
    });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(409);
  });

  it("409s when the bank line is already claimed by another transaction match", async () => {
    bankStatementLineFindUnique.mockResolvedValue({
      id: "line-1",
      userId: "user-1",
      manualPayment: null,
      matchedTransaction: { id: "tx-other" },
    });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(409);
  });

  it("confirms the match and writes an audit event when the transaction has an invoice", async () => {
    transactionFindUnique.mockResolvedValue({
      id: "tx-1",
      userId: "user-1",
      invoiceId: "inv-1",
      reconciliationStatus: "unmatched",
    });
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(200);
    expect(transactionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tx-1" },
        data: expect.objectContaining({
          reconciliationStatus: "matched",
          matchedBankStatementLineId: "line-1",
        }),
      }),
    );
    expect(logAuditEvent).toHaveBeenCalledWith(
      "inv-1",
      "transaction.reconciliation_confirmed",
      "admin-1",
      expect.objectContaining({
        transactionId: "tx-1",
        bankStatementLineId: "line-1",
      }),
      expect.anything(),
    );
  });

  it("confirms the match without an audit event when the transaction has no invoice", async () => {
    const res = await call({ bankStatementLineId: "line-1" });
    expect(res.status).toBe(200);
    expect(logAuditEvent).not.toHaveBeenCalled();
  });
});
