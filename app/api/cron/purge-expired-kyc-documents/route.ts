import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logger, logError } from "@/lib/logger";
import { isRetentionExpired } from "@/lib/kyc-config";

/**
 * GET /api/cron/purge-expired-kyc-documents
 *
 * Archives (soft-deletes) KYC documents past their retention window for
 * their document type (see lib/kyc-config.ts), skipping anything under an
 * active legal hold. "Delete" here clears the stored file reference
 * (`fileUrl`) and sets `deletedAt`/`deletionReason` rather than physically
 * removing the row, so the audit trail of what existed and when it expired
 * survives — mirrors the auto-cancel-overdue-invoices cron's pattern of a
 * reversible status change plus an audit entry instead of a hard delete.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Pull candidates by status/legalHold at the DB level; the exact
    // per-document-type expiry check still needs the full retention table,
    // so it's re-verified in JS via isRetentionExpired before acting.
    const candidates = await prisma.kycDocument.findMany({
      where: { deletedAt: null, legalHold: false },
      select: {
        id: true,
        documentType: true,
        createdAt: true,
        legalHold: true,
      },
    });

    const now = Date.now();
    const expired = candidates.filter((doc) => isRetentionExpired(doc, now));

    const purgedIds: string[] = [];
    for (const doc of expired) {
      try {
        await prisma.kycDocument.update({
          where: { id: doc.id },
          data: {
            deletedAt: new Date(),
            deletionReason: "retention_period_expired",
            fileUrl: "",
          },
        });
        purgedIds.push(doc.id);
      } catch (error) {
        logError(error, {
          context: `Failed to purge expired KYC document ${doc.id}:`,
        });
      }
    }

    logger.info(
      { event: "kyc_document.retention_purge", purgedCount: purgedIds.length },
      "Expired KYC documents purged",
    );

    return NextResponse.json({
      success: true,
      purgedCount: purgedIds.length,
      purgedIds,
    });
  } catch (error) {
    logError(error, {
      context: "Fatal error running KYC document retention purge cron:",
    });
    return NextResponse.json(
      { error: "Internal server error processing cron jobs" },
      { status: 500 },
    );
  }
}
