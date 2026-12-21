import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { requireComplianceActor } from "@/app/api/_lib/compliance-auth";

const VALID_STATUSES = new Set(["pending", "approved", "rejected"]);
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 25;

/**
 * GET /api/compliance/appeals
 *
 * Admin/compliance queue over `SanctionsAppeal`, filterable by `status`,
 * `assigneeId` ("unassigned" for `null`), and `maxAgeDays` (only appeals
 * created at least that many days ago — surfaces the ones going stale).
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await requireComplianceActor(request);
    if ("response" in authResult) return authResult.response;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");
    if (status && !VALID_STATUSES.has(status)) {
      return NextResponse.json(
        { error: `status must be one of: ${[...VALID_STATUSES].join(", ")}` },
        { status: 400 },
      );
    }

    const assigneeId = searchParams.get("assigneeId");
    const maxAgeDaysParam = searchParams.get("maxAgeDays");
    const maxAgeDays =
      maxAgeDaysParam === null ? null : Number(maxAgeDaysParam);
    if (
      maxAgeDaysParam !== null &&
      (!Number.isFinite(maxAgeDays) || maxAgeDays! < 0)
    ) {
      return NextResponse.json(
        { error: "maxAgeDays must be a non-negative number" },
        { status: 400 },
      );
    }

    const limitParam = Number(searchParams.get("limit"));
    const limit =
      Number.isInteger(limitParam) && limitParam > 0
        ? Math.min(limitParam, MAX_LIMIT)
        : DEFAULT_LIMIT;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (assigneeId === "unassigned") where.assigneeId = null;
    else if (assigneeId) where.assigneeId = assigneeId;
    if (maxAgeDays !== null) {
      where.createdAt = {
        lte: new Date(Date.now() - maxAgeDays! * 24 * 60 * 60 * 1000),
      };
    }

    const appeals = await prisma.sanctionsAppeal.findMany({
      where,
      orderBy: { createdAt: "asc" },
      take: limit,
      include: {
        screening: { select: { id: true, status: true, userId: true } },
        assignee: { select: { id: true, name: true, email: true } },
      },
    });

    return NextResponse.json({
      appeals: appeals.map((appeal) => ({
        ...appeal,
        ageDays: Math.floor(
          (Date.now() - appeal.createdAt.getTime()) / (24 * 60 * 60 * 1000),
        ),
      })),
    });
  } catch (error) {
    logger.error({ err: error }, "GET /api/compliance/appeals error");
    return NextResponse.json(
      { error: "Failed to list compliance appeals" },
      { status: 500 },
    );
  }
}
