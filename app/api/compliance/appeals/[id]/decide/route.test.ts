import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  sanctionsAppealFindUnique,
  sanctionsAppealUpdate,
  sanctionsScreeningUpdate,
} = vi.hoisted(() => ({
  sanctionsAppealFindUnique: vi.fn(),
  sanctionsAppealUpdate: vi.fn(),
  sanctionsScreeningUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    sanctionsAppeal: {
      findUnique: sanctionsAppealFindUnique,
      update: sanctionsAppealUpdate,
    },
    sanctionsScreening: { update: sanctionsScreeningUpdate },
    $transaction: async (fn: any) =>
      fn({
        sanctionsAppeal: { update: sanctionsAppealUpdate },
        sanctionsScreening: { update: sanctionsScreeningUpdate },
      }),
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/api/_lib/compliance-auth", () => ({
  requireComplianceActor: vi.fn(async () => ({
    actor: { id: "compliance-1", role: "compliance", email: "c@x.com" },
  })),
}));

import { requireComplianceActor } from "@/app/api/_lib/compliance-auth";
import { POST } from "./route";

function makeRequest(body?: unknown) {
  return new NextRequest(
    "http://localhost/api/compliance/appeals/appeal-1/decide",
    {
      method: "POST",
      headers: {
        authorization: "Bearer token",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

function call(body?: unknown) {
  return POST(makeRequest(body), {
    params: Promise.resolve({ id: "appeal-1" }),
  });
}

describe("POST /api/compliance/appeals/[id]/decide", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      actor: { id: "compliance-1", role: "compliance", email: "c@x.com" },
    });
    sanctionsAppealFindUnique.mockResolvedValue({
      id: "appeal-1",
      status: "pending",
      screeningId: "scr-1",
    });
    sanctionsAppealUpdate.mockImplementation(({ data }: any) => ({
      id: "appeal-1",
      ...data,
    }));
    sanctionsScreeningUpdate.mockImplementation(({ data }: any) => ({
      id: "scr-1",
      ...data,
    }));
  });

  it("rejects a non-compliance caller", async () => {
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await call({
      decision: "approved",
      reason: "Documentation confirms no match",
    });
    expect(res.status).toBe(403);
  });

  it("400s on an invalid decision value", async () => {
    const res = await call({
      decision: "maybe",
      reason: "Documentation confirms no match",
    });
    expect(res.status).toBe(400);
  });

  it("400s when the reason is too short", async () => {
    const res = await call({ decision: "approved", reason: "ok" });
    expect(res.status).toBe(400);
  });

  it("404s when the appeal does not exist", async () => {
    sanctionsAppealFindUnique.mockResolvedValue(null);
    const res = await call({
      decision: "approved",
      reason: "Documentation confirms no match",
    });
    expect(res.status).toBe(404);
  });

  it("409s when the appeal was already decided", async () => {
    sanctionsAppealFindUnique.mockResolvedValue({
      id: "appeal-1",
      status: "approved",
      screeningId: "scr-1",
    });
    const res = await call({
      decision: "rejected",
      reason: "Documentation confirms no match",
    });
    expect(res.status).toBe(409);
  });

  it("approving clears the underlying screening", async () => {
    const res = await call({
      decision: "approved",
      reason: "Documentation confirms no sanctions match",
    });
    expect(res.status).toBe(200);
    expect(sanctionsScreeningUpdate).toHaveBeenCalledWith({
      where: { id: "scr-1" },
      data: { status: "clear" },
    });
    expect(sanctionsAppealUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "appeal-1" },
        data: expect.objectContaining({
          status: "approved",
          decidedById: "compliance-1",
        }),
      }),
    );
  });

  it("rejecting restores the screening to flagged", async () => {
    const res = await call({
      decision: "rejected",
      reason: "Match confirmed on manual review",
    });
    expect(res.status).toBe(200);
    expect(sanctionsScreeningUpdate).toHaveBeenCalledWith({
      where: { id: "scr-1" },
      data: { status: "flagged" },
    });
  });

  it("returns 500 on an unexpected error", async () => {
    sanctionsAppealFindUnique.mockRejectedValue(new Error("db down"));
    const res = await call({
      decision: "approved",
      reason: "Documentation confirms no sanctions match",
    });
    expect(res.status).toBe(500);
  });
});
