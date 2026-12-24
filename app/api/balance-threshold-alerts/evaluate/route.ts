import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import {
  evaluateThresholdAlert,
  type ThresholdDirection,
} from "@/lib/balance-threshold-hysteresis";

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  if (!authToken) return null;
  const claims = await verifyAuthToken(authToken);
  if (!claims) return null;
  return prisma.user.findUnique({
    where: { privyId: claims.userId },
    select: { id: true },
  });
}

/**
 * POST /api/balance-threshold-alerts/evaluate
 *
 * For each enabled alert: fires once per crossing (with hysteresis — see
 * lib/balance-threshold-hysteresis.ts — so a balance jittering around the
 * bare threshold doesn't re-fire), subject to a minimum interval between
 * firings, and re-arms only once the balance recovers past the margin.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const [alerts, balanceRow] = await Promise.all([
      prisma.balanceThresholdAlert.findMany({
        where: { userId: user.id, enabled: true },
        select: {
          id: true,
          currency: true,
          direction: true,
          threshold: true,
          armed: true,
          lastTriggeredAt: true,
        },
      }),
      prisma.userWithdrawalBalance.findUnique({
        where: { userId: user.id },
        select: { availableUsdc: true },
      }),
    ]);

    const usdc = balanceRow ? Number(balanceRow.availableUsdc) : 0;
    const fired: {
      id: string;
      message: string;
      balance: number;
      threshold: number;
    }[] = [];
    const now = Date.now();

    for (const alert of alerts) {
      const balance =
        alert.currency === "USDC" || alert.currency === "USD" ? usdc : 0;
      const threshold = Number(alert.threshold);
      const action = evaluateThresholdAlert(
        {
          direction: alert.direction as ThresholdDirection,
          threshold,
          armed: alert.armed,
          lastTriggeredAt: alert.lastTriggeredAt,
        },
        balance,
        now,
      );

      if (action.kind === "fire") {
        await prisma.balanceThresholdAlert.update({
          where: { id: alert.id },
          data: { armed: false, lastTriggeredAt: new Date(now) },
        });
        fired.push({
          id: alert.id,
          message: action.message,
          balance,
          threshold,
        });
      } else if (action.kind === "rearm") {
        await prisma.balanceThresholdAlert.update({
          where: { id: alert.id },
          data: { armed: true },
        });
      }
    }

    return NextResponse.json({ fired });
  } catch (error) {
    logger.error(
      { err: error },
      "POST /api/balance-threshold-alerts/evaluate error",
    );
    return NextResponse.json(
      { error: "Failed to evaluate alerts" },
      { status: 500 },
    );
  }
}
