import { NextRequest, NextResponse } from "next/server";
import { verifyAuthToken } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { rankMatchSuggestions } from "@/lib/reconciliation-match-suggestions";

const ALLOWED_ROLES = new Set(["admin", "finance"]);
/** How far around the transaction's own date to pull bank-line candidates from. */
const CANDIDATE_WINDOW_DAYS = 30;
const MS_PER_DAY = 86_400_000;
const DEFAULT_TOP_N = 5;
const MAX_TOP_N = 20;

/**
 * GET /api/reconciliation/unmatched-transactions/[id]/suggestions
 *
 * For a Transaction already flagged `reconciliationStatus: 'unmatched'`,
 * scores every one of that user's BankStatementLine rows within a window
 * around the transaction's date and returns the top-scoring candidates
 * (see lib/reconciliation-match-suggestions.ts) instead of requiring an
 * exact tolerance match.
 */
export async function GET(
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
    const transaction = await prisma.transaction.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        amount: true,
        createdAt: true,
        externalId: true,
        txHash: true,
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

    const { searchParams } = new URL(request.url);
    const topNParam = Number(searchParams.get("limit"));
    const topN =
      Number.isInteger(topNParam) && topNParam > 0
        ? Math.min(topNParam, MAX_TOP_N)
        : DEFAULT_TOP_N;

    const windowStart = new Date(
      transaction.createdAt.getTime() - CANDIDATE_WINDOW_DAYS * MS_PER_DAY,
    );
    const windowEnd = new Date(
      transaction.createdAt.getTime() + CANDIDATE_WINDOW_DAYS * MS_PER_DAY,
    );

    const candidates = await prisma.bankStatementLine.findMany({
      where: {
        userId: transaction.userId,
        transactionDate: { gte: windowStart, lte: windowEnd },
        // Only a bank line not already claimed by a ManualPayment or a
        // previously confirmed Transaction match can be suggested here.
        manualPayment: { is: null },
        matchedTransaction: { is: null },
      },
      select: {
        id: true,
        amount: true,
        transactionDate: true,
        reference: true,
        description: true,
      },
    });

    const suggestions = rankMatchSuggestions(transaction, candidates, topN);

    return NextResponse.json({ transactionId: transaction.id, suggestions });
  } catch (error) {
    logger.error(
      { err: error },
      "GET /api/reconciliation/unmatched-transactions/[id]/suggestions error",
    );
    return NextResponse.json(
      { error: "Failed to compute match suggestions" },
      { status: 500 },
    );
  }
}
