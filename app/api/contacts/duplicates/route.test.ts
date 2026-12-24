import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyAuthToken = vi.fn();
const userFindUnique = vi.fn();
const contactFindMany = vi.fn();

vi.mock("@/lib/auth", () => ({ verifyAuthToken }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    contact: { findMany: contactFindMany },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

function makeRequest(token: string | null = "token") {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest("http://localhost/api/contacts/duplicates", {
    headers,
  });
}

describe("GET /api/contacts/duplicates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthToken.mockResolvedValue({ userId: "privy-1" });
    userFindUnique.mockResolvedValue({ id: "user-1" });
  });

  it("returns 401 when unauthenticated", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest(null));
    expect(res.status).toBe(401);
  });

  it("reports potential duplicates among the scanned contacts", async () => {
    contactFindMany.mockResolvedValue([
      { id: "a", name: "Jon Smith", email: "a@x.com" },
      { id: "b", name: "John Smith", email: "b@x.com" },
      { id: "c", name: "Totally Different", email: "c@x.com" },
    ]);
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scanned).toBe(3);
    expect(body.duplicates).toHaveLength(1);
    expect(
      [body.duplicates[0].contactA.id, body.duplicates[0].contactB.id].sort(),
    ).toEqual(["a", "b"]);
  });

  it("returns an empty list when there are no duplicates", async () => {
    contactFindMany.mockResolvedValue([
      { id: "a", name: "Alice", email: "a@x.com" },
      { id: "b", name: "Bob", email: "b@x.com" },
    ]);
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(body.duplicates).toEqual([]);
  });

  it("returns 500 and logs on an unexpected error", async () => {
    contactFindMany.mockRejectedValue(new Error("db down"));
    const { GET } = await import("./route");
    const res = await GET(makeRequest());
    expect(res.status).toBe(500);
  });
});
