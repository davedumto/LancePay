import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { isAdmin } from "@/lib/authorization";

/**
 * PUT /api/kyc-documents/[id]/legal-hold
 *
 * Admin-only. Sets or clears `legalHold` on a KYC document, which exempts
 * it from the retention-expiry purge cron
 * (app/api/cron/purge-expired-kyc-documents) regardless of age.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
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
      select: { id: true, role: true, email: true },
    });
    if (!actor)
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    if (!isAdmin(actor)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const legalHold =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).legalHold
        : undefined;
    if (typeof legalHold !== "boolean") {
      return NextResponse.json(
        { error: "legalHold must be a boolean" },
        { status: 400 },
      );
    }

    const document = await prisma.kycDocument.findUnique({ where: { id } });
    if (!document || document.deletedAt) {
      return NextResponse.json(
        { error: "KYC document not found" },
        { status: 404 },
      );
    }

    const updated = await prisma.kycDocument.update({
      where: { id },
      data: { legalHold },
      select: { id: true, legalHold: true, documentType: true, userId: true },
    });

    logger.info(
      {
        event: "kyc_document.legal_hold_set",
        documentId: id,
        legalHold,
        actorId: actor.id,
      },
      "KYC document legal hold updated",
    );

    return NextResponse.json({ document: updated });
  } catch (error) {
    logger.error(
      { err: error },
      "PUT /api/kyc-documents/[id]/legal-hold error",
    );
    return NextResponse.json(
      { error: "Failed to update legal hold" },
      { status: 500 },
    );
  }
}
