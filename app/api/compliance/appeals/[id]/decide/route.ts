import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { requireComplianceActor } from "@/app/api/_lib/compliance-auth";

const MIN_REASON_LENGTH = 10;
const DECISIONS = new Set(["approved", "rejected"]);

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/compliance/appeals/[id]/decide
 *
 * Records a decision on a pending appeal with a reason. Approving clears
 * the underlying `SanctionsScreening` back to "clear"; rejecting restores
 * it to "flagged" (it was moved to "under_review" when the appeal was
 * filed — see POST /api/sanctions-screenings/[id]/appeal).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireComplianceActor(request);
    if ("response" in authResult) return authResult.response;

    const { id } = await context.params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const { decision, reason } = (body ?? {}) as Record<string, unknown>;

    if (typeof decision !== "string" || !DECISIONS.has(decision)) {
      return NextResponse.json(
        { error: `decision must be one of: ${[...DECISIONS].join(", ")}` },
        { status: 400 },
      );
    }
    if (
      typeof reason !== "string" ||
      reason.trim().length < MIN_REASON_LENGTH
    ) {
      return NextResponse.json(
        {
          error: `reason is required and must be at least ${MIN_REASON_LENGTH} characters`,
        },
        { status: 400 },
      );
    }

    const appeal = await prisma.sanctionsAppeal.findUnique({ where: { id } });
    if (!appeal)
      return NextResponse.json({ error: "Appeal not found" }, { status: 404 });
    if (appeal.status !== "pending") {
      return NextResponse.json(
        {
          error: "Appeal has already been decided",
          currentStatus: appeal.status,
        },
        { status: 409 },
      );
    }

    const now = new Date();
    const result = await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const updatedAppeal = await tx.sanctionsAppeal.update({
          where: { id },
          data: {
            status: decision,
            decisionReason: reason.trim(),
            decidedById: authResult.actor.id,
            decidedAt: now,
            resolvedAt: now,
          },
        });
        const updatedScreening = await tx.sanctionsScreening.update({
          where: { id: appeal.screeningId },
          data: { status: decision === "approved" ? "clear" : "flagged" },
        });
        return { appeal: updatedAppeal, screening: updatedScreening };
      },
    );

    logger.info(
      {
        event: "compliance_appeal.decided",
        appealId: id,
        decision,
        decidedById: authResult.actor.id,
      },
      "Compliance appeal decided",
    );

    return NextResponse.json(result);
  } catch (error) {
    logger.error(
      { err: error },
      "POST /api/compliance/appeals/[id]/decide error",
    );
    return NextResponse.json(
      { error: "Failed to decide appeal" },
      { status: 500 },
    );
  }
}
