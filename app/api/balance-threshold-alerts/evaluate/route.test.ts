import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    balanceThresholdAlert: { findMany: vi.fn(), update: vi.fn() },
    userWithdrawalBalance: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/auth", () => ({ verifyAuthToken: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

import { POST } from "./route";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";

function call() {
  return POST(
    new NextRequest("http://localhost/api/balance-threshold-alerts/evaluate", {
      method: "POST",
      headers: { authorization: "Bearer token" },
    }),
  );
}

function alert(overrides: Record<string, unknown>) {
  return {
    id: "a1",
    currency: "USDC",
    direction: "below",
    threshold: 20,
    armed: true,
    lastTriggeredAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: "privy-1" } as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "user-1",
  } as never);
  vi.mocked(prisma.balanceThresholdAlert.update).mockResolvedValue({} as never);
  vi.mocked(prisma.userWithdrawalBalance.findUnique).mockResolvedValue({
    availableUsdc: 10,
  } as never);
});

describe("POST /api/balance-threshold-alerts/evaluate", () => {
  it("fires a below alert once when armed and crossed, then disarms it", async () => {
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({}),
    ] as never);
    const res = await call();
    const body = await res.json();
    expect(body.fired).toHaveLength(1);
    expect(body.fired[0]).toMatchObject({
      id: "a1",
      balance: 10,
      threshold: 20,
    });
    expect(prisma.balanceThresholdAlert.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { armed: false, lastTriggeredAt: expect.any(Date) },
    });
  });

  it("does not refire while disarmed and still crossed", async () => {
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({ armed: false, lastTriggeredAt: new Date() }),
    ] as never);
    const res = await call();
    expect((await res.json()).fired).toEqual([]);
    expect(prisma.balanceThresholdAlert.update).not.toHaveBeenCalled();
  });

  it("does not rearm on a bare recovery past the threshold, only past the hysteresis margin", async () => {
    vi.mocked(prisma.userWithdrawalBalance.findUnique).mockResolvedValue({
      availableUsdc: 20.5,
    } as never);
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({ armed: false, lastTriggeredAt: new Date() }),
    ] as never);
    const res = await call();
    expect((await res.json()).fired).toEqual([]);
    expect(prisma.balanceThresholdAlert.update).not.toHaveBeenCalled();
  });

  it("rearms once the balance clears the margin, without refiring yet", async () => {
    vi.mocked(prisma.userWithdrawalBalance.findUnique).mockResolvedValue({
      availableUsdc: 30,
    } as never);
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({ armed: false, lastTriggeredAt: new Date() }),
    ] as never);
    const res = await call();
    expect((await res.json()).fired).toEqual([]);
    expect(prisma.balanceThresholdAlert.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { armed: true },
    });
  });

  it("blocks refiring within the cooldown window even if rearmed and crossed again", async () => {
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({ armed: true, lastTriggeredAt: new Date() }),
    ] as never);
    const res = await call();
    expect((await res.json()).fired).toEqual([]);
    expect(prisma.balanceThresholdAlert.update).not.toHaveBeenCalled();
  });

  it("fires again once armed, crossed, and the cooldown has elapsed", async () => {
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValueOnce([
      alert({
        armed: true,
        lastTriggeredAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      }),
    ] as never);
    const res = await call();
    const body = await res.json();
    expect(body.fired).toHaveLength(1);
    expect(prisma.balanceThresholdAlert.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { armed: false, lastTriggeredAt: expect.any(Date) },
    });
  });

  it("does not evaluate a disabled alert", async () => {
    vi.mocked(prisma.balanceThresholdAlert.findMany).mockResolvedValue([]);
    await call();
    expect(prisma.balanceThresholdAlert.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", enabled: true } }),
    );
    expect(prisma.balanceThresholdAlert.update).not.toHaveBeenCalled();
  });
});
