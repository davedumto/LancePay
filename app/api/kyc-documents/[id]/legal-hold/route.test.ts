import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();
const kycDocumentFindUnique = vi.fn();
const kycDocumentUpdate = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    kycDocument: {
      findUnique: kycDocumentFindUnique,
      update: kycDocumentUpdate,
    },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

function makeRequest(body?: unknown, token: string | null = "token") {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest(
    "http://localhost/api/kyc-documents/doc-1/legal-hold",
    {
      method: "PUT",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

describe("PUT /api/kyc-documents/[id]/legal-hold", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthToken.mockResolvedValue({ userId: "privy-admin" });
    userFindUnique.mockResolvedValue({
      id: "admin-1",
      role: "admin",
      email: "admin@lancepay.com",
    });
    kycDocumentFindUnique.mockResolvedValue({ id: "doc-1", deletedAt: null });
    kycDocumentUpdate.mockResolvedValue({
      id: "doc-1",
      legalHold: true,
      documentType: "passport",
      userId: "user-1",
    });
  });

  async function call(body?: unknown, token: string | null = "token") {
    const { PUT } = await import("./route");
    return PUT(makeRequest(body, token), {
      params: Promise.resolve({ id: "doc-1" }),
    });
  }

  it("rejects an unauthenticated request", async () => {
    const res = await call({ legalHold: true }, null);
    expect(res.status).toBe(401);
  });

  it("rejects a non-admin caller", async () => {
    userFindUnique.mockResolvedValue({
      id: "user-2",
      role: "freelancer",
      email: "user@example.com",
    });
    const res = await call({ legalHold: true });
    expect(res.status).toBe(403);
  });

  it("400s when legalHold is not a boolean", async () => {
    const res = await call({ legalHold: "yes" });
    expect(res.status).toBe(400);
  });

  it("404s when the document does not exist", async () => {
    kycDocumentFindUnique.mockResolvedValue(null);
    const res = await call({ legalHold: true });
    expect(res.status).toBe(404);
  });

  it("404s when the document was already purged", async () => {
    kycDocumentFindUnique.mockResolvedValue({
      id: "doc-1",
      deletedAt: new Date(),
    });
    const res = await call({ legalHold: true });
    expect(res.status).toBe(404);
  });

  it("sets legalHold to true", async () => {
    const res = await call({ legalHold: true });
    expect(res.status).toBe(200);
    expect(kycDocumentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1" },
        data: { legalHold: true },
      }),
    );
  });

  it("clears legalHold", async () => {
    const res = await call({ legalHold: false });
    expect(res.status).toBe(200);
    expect(kycDocumentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { legalHold: false } }),
    );
  });
});
