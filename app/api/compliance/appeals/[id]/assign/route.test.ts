import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { sanctionsAppealFindUnique, sanctionsAppealUpdate, userFindUnique } =
  vi.hoisted(() => ({
    sanctionsAppealFindUnique: vi.fn(),
    sanctionsAppealUpdate: vi.fn(),
    userFindUnique: vi.fn(),
  }));

vi.mock("@/lib/db", () => ({
  prisma: {
    sanctionsAppeal: {
      findUnique: sanctionsAppealFindUnique,
      update: sanctionsAppealUpdate,
    },
    user: { findUnique: userFindUnique },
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
    "http://localhost/api/compliance/appeals/appeal-1/assign",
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

describe("POST /api/compliance/appeals/[id]/assign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      actor: { id: "compliance-1", role: "compliance", email: "c@x.com" },
    });
    sanctionsAppealFindUnique.mockResolvedValue({
      id: "appeal-1",
      status: "pending",
    });
    userFindUnique.mockResolvedValue({ id: "compliance-2" });
    sanctionsAppealUpdate.mockResolvedValue({
      id: "appeal-1",
      assigneeId: "compliance-2",
    });
  });

  it("rejects a non-compliance caller", async () => {
    (requireComplianceActor as ReturnType<typeof vi.fn>).mockResolvedValue({
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await call({ assigneeId: "compliance-2" });
    expect(res.status).toBe(403);
  });

  it("400s when assigneeId is not a string or null", async () => {
    const res = await call({ assigneeId: 42 });
    expect(res.status).toBe(400);
  });

  it("404s when the appeal does not exist", async () => {
    sanctionsAppealFindUnique.mockResolvedValue(null);
    const res = await call({ assigneeId: "compliance-2" });
    expect(res.status).toBe(404);
  });

  it("409s when the appeal is already decided", async () => {
    sanctionsAppealFindUnique.mockResolvedValue({
      id: "appeal-1",
      status: "approved",
    });
    const res = await call({ assigneeId: "compliance-2" });
    expect(res.status).toBe(409);
  });

  it("400s when assigneeId does not reference a real user", async () => {
    userFindUnique.mockResolvedValue(null);
    const res = await call({ assigneeId: "ghost" });
    expect(res.status).toBe(400);
  });

  it("assigns the appeal to a valid user", async () => {
    const res = await call({ assigneeId: "compliance-2" });
    expect(res.status).toBe(200);
    expect(sanctionsAppealUpdate).toHaveBeenCalledWith({
      where: { id: "appeal-1" },
      data: { assigneeId: "compliance-2" },
    });
  });

  it("unassigns with assigneeId: null without looking up a user", async () => {
    const res = await call({ assigneeId: null });
    expect(res.status).toBe(200);
    expect(userFindUnique).not.toHaveBeenCalled();
    expect(sanctionsAppealUpdate).toHaveBeenCalledWith({
      where: { id: "appeal-1" },
      data: { assigneeId: null },
    });
  });

  it("returns 500 on an unexpected error", async () => {
    sanctionsAppealFindUnique.mockRejectedValue(new Error("db down"));
    const res = await call({ assigneeId: "compliance-2" });
    expect(res.status).toBe(500);
  });
});
