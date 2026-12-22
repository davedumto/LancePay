import { describe, it, expect, vi, afterEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError, parseApiErrorBody } from "./api-fetch";

afterEach(() => vi.unstubAllGlobals());

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

describe("parseApiErrorBody", () => {
  it("parses the canonical envelope", () => {
    expect(
      parseApiErrorBody({
        error: { code: "INVALID_CURSOR", message: "Invalid cursor" },
      }),
    ).toEqual({
      code: "INVALID_CURSOR",
      message: "Invalid cursor",
      details: undefined,
    });
  });

  it("parses the legacy string error shape", () => {
    expect(parseApiErrorBody({ error: "Unauthorized" })).toEqual({
      code: "UNKNOWN",
      message: "Unauthorized",
    });
  });

  it("parses the GraphQL errors shape including extensions.code", () => {
    expect(
      parseApiErrorBody({
        errors: [{ message: "Forbidden", extensions: { code: "FORBIDDEN" } }],
      }),
    ).toEqual({ code: "FORBIDDEN", message: "Forbidden" });
  });

  it("returns an empty body for unrecognized payloads", () => {
    expect(parseApiErrorBody(null)).toEqual({});
    expect(parseApiErrorBody("nope")).toEqual({});
  });
});

describe("apiFetch", () => {
  it("returns decoded JSON on success", async () => {
    mockFetch(200, { ok: true });
    await expect(apiFetch("/api/transactions")).resolves.toEqual({ ok: true });
  });

  it("throws ApiError with code and status on the envelope", async () => {
    mockFetch(400, {
      error: { code: "INVALID_CURSOR", message: "Invalid cursor" },
    });
    const err = await apiFetch("/api/transactions").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("INVALID_CURSOR");
    expect(err.message).toBe("Invalid cursor");
  });

  it("still surfaces legacy string errors", async () => {
    mockFetch(401, { error: "Unauthorized" });
    const err = await apiFetch("/api/transactions").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Unauthorized");
  });
});

describe("React Query cache behavior", () => {
  function createQueryClient() {
    return new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
      },
    });
  }

  it("serves fresh cached data without a duplicate fetch", async () => {
    mockFetch(200, { invoices: [{ id: "inv-1", status: "pending" }] });
    const fetchSpy = vi.mocked(fetch);
    const queryClient = createQueryClient();
    const options = {
      queryKey: ["dashboard", "invoices"],
      queryFn: () => apiFetch<{ invoices: unknown[] }>("/api/invoices"),
      staleTime: 30_000,
    };

    const first = await queryClient.fetchQuery(options);
    const second = await queryClient.fetchQuery(options);

    expect(first).toEqual(second);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("refetches data when explicitly invalidated", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ withdrawals: [{ id: "w-1", amount: 10 }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ withdrawals: [{ id: "w-1", amount: 25 }] }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = createQueryClient();
    const options = {
      queryKey: ["dashboard", "withdrawals"],
      queryFn: () =>
        apiFetch<{ withdrawals: Array<{ id: string; amount: number }> }>(
          "/api/withdrawals",
        ),
    };

    await queryClient.fetchQuery(options);
    await queryClient.invalidateQueries({
      queryKey: ["dashboard", "withdrawals"],
    });
    await queryClient.refetchQueries({
      queryKey: ["dashboard", "withdrawals"],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryData<{
        withdrawals: Array<{ id: string; amount: number }>;
      }>(["dashboard", "withdrawals"])?.withdrawals[0].amount,
    ).toBe(25);
  });

  it("preserves ApiError on query failure", async () => {
    mockFetch(403, { error: { code: "FORBIDDEN", message: "Access denied" } });
    const queryClient = createQueryClient();

    await expect(
      queryClient.fetchQuery({
        queryKey: ["dashboard", "invoices"],
        queryFn: () => apiFetch("/api/invoices"),
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "Access denied",
    });
  });
});
