import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { requireComplianceActor } from "@/app/api/_lib/compliance-auth";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/compliance/appeals/[id]/assign
 *
 * Assigns (or unassigns, with `assigneeId: null`) a pending appeal to a
 * compliance/admin user. Only pending appeals can be reassigned — a
 * decided appeal's assignee is part of its historical record.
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
    const assigneeId =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).assigneeId
        : undefined;
    if (assigneeId !== null && typeof assigneeId !== "string") {
      return NextResponse.json(
        { error: "assigneeId must be a string or null" },
        { status: 400 },
      );
    }

    const appeal = await prisma.sanctionsAppeal.findUnique({ where: { id } });
    if (!appeal)
      return NextResponse.json({ error: "Appeal not found" }, { status: 404 });
    if (appeal.status !== "pending") {
      return NextResponse.json(
        {
          error: "Only pending appeals can be (re)assigned",
          currentStatus: appeal.status,
        },
        { status: 409 },
      );
    }

    if (assigneeId !== null) {
      const assignee = await prisma.user.findUnique({
        where: { id: assigneeId },
        select: { id: true },
      });
      if (!assignee)
        return NextResponse.json(
          { error: "assigneeId does not exist" },
          { status: 400 },
        );
    }

    const updated = await prisma.sanctionsAppeal.update({
      where: { id },
      data: { assigneeId },
    });

    logger.info(
      {
        event: "compliance_appeal.assigned",
        appealId: id,
        assigneeId,
        actorId: authResult.actor.id,
      },
      "Compliance appeal assignment updated",
    );

    return NextResponse.json({ appeal: updated });
  } catch (error) {
    logger.error(
      { err: error },
      "POST /api/compliance/appeals/[id]/assign error",
    );
    return NextResponse.json(
      { error: "Failed to assign appeal" },
      { status: 500 },
    );
  }
}
