import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { isAdmin } from "@/lib/authorization";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/kyc-applications/[id]/history
 *
 * Shows a reviewer every past (re)submission of an application — see
 * KycApplicationVersion, written by POST /api/kyc/submit. Admin/compliance
 * only, same gate as the review queue.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const authToken = request.headers
      .get("authorization")
      ?.replace("Bearer ", "");
    if (!authToken)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const claims = await verifyAuthToken(authToken);
    if (!claims)
      return NextResponse.json({ error: "Invalid token" }, { status: 401 });

    const actor = await prisma.user.findUnique({
      where: { privyId: claims.userId },
      select: { id: true, role: true },
    });
    if (!actor)
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    if (!isAdmin(actor) && actor.role !== "compliance") {
      return NextResponse.json(
        { error: "Forbidden: admin or compliance role required" },
        { status: 403 },
      );
    }

    const { id } = await context.params;
    const application = await prisma.kycApplication.findUnique({
      where: { id },
    });
    if (!application) {
      return NextResponse.json(
        { error: "KYC application not found" },
        { status: 404 },
      );
    }

    const versions = await prisma.kycApplicationVersion.findMany({
      where: { applicationId: id },
      orderBy: { versionNumber: "desc" },
    });

    return NextResponse.json({ applicationId: id, versions });
  } catch (error) {
    logger.error(
      { err: error },
      "GET /api/kyc-applications/[id]/history error",
    );
    return NextResponse.json(
      { error: "Failed to fetch KYC application history" },
      { status: 500 },
    );
  }
}
