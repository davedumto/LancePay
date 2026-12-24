import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { sanctionsAppealFindMany } = vi.hoisted(() => ({
  sanctionsAppealFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { sanctionsAppeal: { findMany: sanctionsAppealFindMany } },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/app/api/_lib/compliance-auth", () => ({
  requireComplianceActor: vi.fn(async () => ({
    actor: { id: "compliance-1", role: "compliance", email: "c@x.com" },
  })),
}));

import { requireComplianceActor } from "@/app/api/_lib/compliance-auth";
import { GET } from "./route";

function makeRequest(query = "") {
  return new NextRequest(`http://localhost/api/compliance/appeals${query}`, {
    headers: { authorization: "Bearer token" },
  });
}

describe("GET /api/compliance/appeals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      actor: { id: "compliance-1", role: "compliance", email: "c@x.com" },
    });
    sanctionsAppealFindMany.mockResolvedValue([]);
  });

  it("rejects a non-compliance caller via requireComplianceActor", async () => {
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET(makeRequest());
    expect(res.status).toBe(403);
  });

  it("400s on an invalid status filter", async () => {
    const res = await GET(makeRequest("?status=bogus"));
    expect(res.status).toBe(400);
  });

  it("400s on a negative maxAgeDays", async () => {
    const res = await GET(makeRequest("?maxAgeDays=-1"));
    expect(res.status).toBe(400);
  });

  it("lists appeals with a computed ageDays field", async () => {
    sanctionsAppealFindMany.mockResolvedValue([
      {
        id: "appeal-1",
        status: "pending",
        createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
        screening: { id: "scr-1", status: "under_review", userId: "user-1" },
        assignee: null,
      },
    ]);
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.appeals[0].ageDays).toBe(5);
  });

  it("filters by status", async () => {
    await GET(makeRequest("?status=pending"));
    expect(sanctionsAppealFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "pending" }),
      }),
    );
  });

  it("filters unassigned appeals", async () => {
    await GET(makeRequest("?assigneeId=unassigned"));
    expect(sanctionsAppealFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assigneeId: null }),
      }),
    );
  });

  it("filters by a specific assigneeId", async () => {
    await GET(makeRequest("?assigneeId=compliance-2"));
    expect(sanctionsAppealFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assigneeId: "compliance-2" }),
      }),
    );
  });

  it("caps the limit to the max", async () => {
    await GET(makeRequest("?limit=9999"));
    expect(sanctionsAppealFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 100 }),
    );
  });

  it("returns 500 on an unexpected error", async () => {
    sanctionsAppealFindMany.mockRejectedValue(new Error("db down"));
    const res = await GET(makeRequest());
    expect(res.status).toBe(500);
  });
});
