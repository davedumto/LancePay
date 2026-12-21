import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();
const contactFindFirst = vi.fn();
const contactUpdate = vi.fn();
const invoiceUpdateMany = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    contact: { findFirst: contactFindFirst, update: contactUpdate },
    $transaction: async (fn: any) =>
      fn({
        invoice: { updateMany: invoiceUpdateMany },
        contact: { update: contactUpdate },
      }),
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

function makeRequest(body?: unknown, token: string | null = "token") {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest("http://localhost/api/contacts/merge", {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("POST /api/contacts/merge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({ id: "user-1" });
    invoiceUpdateMany.mockResolvedValue({ count: 2 });
    contactUpdate.mockImplementation(({ data }: any) => ({
      id: "winner-1",
      ...data,
    }));
  });

  async function call(body?: unknown, token: string | null = "token") {
    const { POST } = await import("./route");
    return POST(makeRequest(body, token));
  }

  it("rejects an unauthenticated request", async () => {
    const res = await call({ winnerId: "a", loserId: "b" }, null);
    expect(res.status).toBe(401);
  });

  it("400s when winnerId or loserId is missing", async () => {
    const res = await call({ winnerId: "a" });
    expect(res.status).toBe(400);
  });

  it("400s when winnerId equals loserId", async () => {
    const res = await call({ winnerId: "a", loserId: "a" });
    expect(res.status).toBe(400);
  });

  it("404s when either contact does not belong to the caller", async () => {
    contactFindFirst
      .mockResolvedValueOnce({ id: "winner-1", email: "w@x.com", notes: null })
      .mockResolvedValueOnce(null);
    const res = await call({ winnerId: "winner-1", loserId: "loser-1" });
    expect(res.status).toBe(404);
  });

  it("merges notes, repoints invoices by clientEmail, and soft-deletes the loser", async () => {
    contactFindFirst
      .mockResolvedValueOnce({
        id: "winner-1",
        email: "winner@x.com",
        notes: "VIP",
      })
      .mockResolvedValueOnce({
        id: "loser-1",
        email: "loser@x.com",
        notes: "Prefers phone",
      });

    const res = await call({ winnerId: "winner-1", loserId: "loser-1" });
    expect(res.status).toBe(200);

    expect(invoiceUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientEmail: "loser@x.com" },
      data: { clientEmail: "winner@x.com" },
    });
    expect(contactUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "winner-1" },
        data: { notes: "VIP\n\nPrefers phone" },
      }),
    );
    expect(contactUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "loser-1" },
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    );

    const body = await res.json();
    expect(body.repointedInvoiceCount).toBe(2);
  });

  it("returns 500 and logs on an unexpected error", async () => {
    contactFindFirst.mockRejectedValue(new Error("db down"));
    const res = await call({ winnerId: "a", loserId: "b" });
    expect(res.status).toBe(500);
  });
});
