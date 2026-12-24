import { NextRequest, NextResponse } from "next/server";
import { verifyAuthToken } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { logAuditEvent } from "@/lib/audit";

const ALLOWED_ROLES = new Set(["admin", "finance"]);

/**
 * POST /api/reconciliation/unmatched-transactions/[id]/confirm
 *
 * Confirms a suggested BankStatementLine as the match for an unmatched
 * Transaction: marks the transaction reconciled and claims the bank line
 * (via ManualPayment, the existing claim mechanism — see
 * BankStatementLine.manualPayment in prisma/schema.prisma) so it can't be
 * confirmed against a second transaction. Records an audit entry when the
 * transaction has an invoiceId (the only entity `AuditEvent` currently
 * supports); otherwise the confirmation is still logged structurally via
 * `logger.info` — see this PR's Caveats for why there is no generic,
 * non-invoice-scoped audit table yet.
 */
export async function POST(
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
      select: { id: true, role: true },
    });
    if (!actor)
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    if (!ALLOWED_ROLES.has(actor.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const bankStatementLineId =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).bankStatementLineId
        : undefined;
    if (typeof bankStatementLineId !== "string" || !bankStatementLineId) {
      return NextResponse.json(
        { error: "bankStatementLineId is required" },
        { status: 400 },
      );
    }

    const transaction = await prisma.transaction.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        invoiceId: true,
        reconciliationStatus: true,
      },
    });
    if (!transaction) {
      return NextResponse.json(
        { error: "Transaction not found" },
        { status: 404 },
      );
    }
    if (transaction.reconciliationStatus !== "unmatched") {
      return NextResponse.json(
        { error: "Transaction is not in an unmatched state" },
        { status: 409 },
      );
    }

    const bankLine = await prisma.bankStatementLine.findUnique({
      where: { id: bankStatementLineId },
      select: {
        id: true,
        userId: true,
        manualPayment: { select: { id: true } },
        matchedTransaction: { select: { id: true } },
      },
    });
    if (!bankLine || bankLine.userId !== transaction.userId) {
      return NextResponse.json(
        {
          error:
            "Bank statement line does not belong to this transaction's user",
        },
        { status: 400 },
      );
    }
    if (bankLine.manualPayment || bankLine.matchedTransaction) {
      return NextResponse.json(
        {
          error: "This bank statement line is already claimed by another match",
        },
        { status: 409 },
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.transaction.update({
        where: { id: transaction.id },
        data: {
          reconciliationStatus: "matched",
          reconciliationReason: null,
          reconciliationAttemptedAt: new Date(),
          matchedBankStatementLineId: bankStatementLineId,
        },
      });

      if (transaction.invoiceId) {
        await logAuditEvent(
          transaction.invoiceId,
          "transaction.reconciliation_confirmed",
          actor.id,
          { transactionId: transaction.id, bankStatementLineId },
          tx,
        );
      }
    });

    logger.info(
      {
        event: "reconciliation.suggested_match_confirmed",
        transactionId: transaction.id,
        bankStatementLineId,
        confirmedBy: actor.id,
      },
      "Unmatched transaction reconciled via suggested match",
    );

    return NextResponse.json({
      transactionId: transaction.id,
      bankStatementLineId,
      status: "matched",
    });
  } catch (error) {
    logger.error(
      { err: error },
      "POST /api/reconciliation/unmatched-transactions/[id]/confirm error",
    );
    return NextResponse.json(
      { error: "Failed to confirm match" },
      { status: 500 },
    );
  }
}
