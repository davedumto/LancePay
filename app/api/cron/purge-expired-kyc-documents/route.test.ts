import { beforeEach, describe, expect, it, vi } from "vitest";

const kycDocumentFindMany = vi.fn();
const kycDocumentUpdate = vi.fn();

vi.mock("@/lib/db", () => ({
  prisma: {
    kycDocument: { findMany: kycDocumentFindMany, update: kycDocumentUpdate },
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
  logError: vi.fn(),
}));

const CRON_SECRET = "test-secret";

function makeRequest(authorized = true) {
  return new Request("http://localhost/api/cron/purge-expired-kyc-documents", {
    headers: authorized ? { authorization: `Bearer ${CRON_SECRET}` } : {},
  });
}

describe("GET /api/cron/purge-expired-kyc-documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = CRON_SECRET;
    kycDocumentFindMany.mockResolvedValue([]);
    kycDocumentUpdate.mockResolvedValue({});
  });

  it("rejects a request without the correct CRON_SECRET", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest(false));
    expect(res.status).toBe(401);
  });

  it("purges a document past its retention period", async () => {
    kycDocumentFindMany.mockResolvedValue([
      {
        id: "doc-1",
        documentType: "selfie",
        createdAt: new Date("2000-01-01T00:00:00Z"),
        legalHold: false,
      },
    ]);
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.purgedCount).toBe(1);
    expect(body.purgedIds).toEqual(["doc-1"]);
    expect(kycDocumentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1" },
        data: expect.objectContaining({
          deletionReason: "retention_period_expired",
          fileUrl: "",
        }),
      }),
    );
  });

  it("does not purge a document still within its retention period", async () => {
    kycDocumentFindMany.mockResolvedValue([
      {
        id: "doc-1",
        documentType: "passport",
        createdAt: new Date(),
        legalHold: false,
      },
    ]);
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.purgedCount).toBe(0);
    expect(kycDocumentUpdate).not.toHaveBeenCalled();
  });

  it("only queries non-deleted, non-legal-hold documents", async () => {
    const { GET } = await import("./route");
    await GET(makeRequest());
    expect(kycDocumentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, legalHold: false } }),
    );
  });

  it("continues purging remaining documents when one update fails", async () => {
    kycDocumentFindMany.mockResolvedValue([
      {
        id: "doc-1",
        documentType: "selfie",
        createdAt: new Date("2000-01-01T00:00:00Z"),
        legalHold: false,
      },
      {
        id: "doc-2",
        documentType: "selfie",
        createdAt: new Date("2000-01-01T00:00:00Z"),
        legalHold: false,
      },
    ]);
    kycDocumentUpdate
      .mockRejectedValueOnce(new Error("db error"))
      .mockResolvedValueOnce({});
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.purgedCount).toBe(1);
    expect(body.purgedIds).toEqual(["doc-2"]);
  });
});
