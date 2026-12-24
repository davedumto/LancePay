import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { KYC_TIER_LIMITS, resolveKycTier } from "@/lib/kyc-config";

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  if (!authToken) return null;
  const claims = await verifyAuthToken(authToken);
  if (!claims) return null;
  return prisma.user.findUnique({
    where: { privyId: claims.userId },
    select: {
      id: true,
      kycApplication: { select: { status: true, level: true } },
    },
  });
}

/**
 * GET /api/kyc/tier-limits
 *
 * Returns the full KYC tier → withdrawal limit map (so the UI never
 * hardcodes its own copy that can drift from what the server actually
 * enforces), plus the caller's own resolved tier and limits for display.
 * Values are static per-process config, so clients can cache the response
 * (see `Cache-Control`) instead of refetching on every render.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const currentTier = resolveKycTier(user.kycApplication);

    return NextResponse.json(
      {
        tiers: KYC_TIER_LIMITS,
        currentTier,
        currentLimits: KYC_TIER_LIMITS[currentTier],
      },
      {
        status: 200,
        headers: {
          // Short client-side cache: limits change only via config/deploy,
          // not per-request, but we still want a fresh value within a
          // session if config is rotated.
          "Cache-Control": "private, max-age=300",
        },
      },
    );
  } catch (error) {
    logger.error({ err: error }, "GET /api/kyc/tier-limits error");
    return NextResponse.json(
      { error: "Failed to fetch tier limits" },
      { status: 500 },
    );
  }
}
