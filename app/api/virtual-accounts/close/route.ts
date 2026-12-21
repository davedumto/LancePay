import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import {
  CLOSED_VIRTUAL_ACCOUNT_STATUS,
  VIRTUAL_ACCOUNT_CLOSURE_REASON_MAX_LENGTH,
} from "@/lib/virtual-account-lifecycle";

const virtualAccountSelect = {
  id: true,
  bankName: true,
  accountNumber: true,
  accountName: true,
  provider: true,
  status: true,
  closedAt: true,
  closureReason: true,
  createdAt: true,
} as const;

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  if (!authToken) return null;
  const claims = await verifyAuthToken(authToken);
  if (!claims) return null;
  return prisma.user.findUnique({ where: { privyId: claims.userId } });
}

/**
 * POST /api/virtual-accounts/close
 *
 * Deactivates the caller's virtual account. The account number is
 * permanently retired (see RetiredVirtualAccountNumber) so it can never be
 * reassigned, and the VirtualAccount row itself is kept (not deleted) so
 * history and any late deposit against it can still be looked up.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    let body: unknown = {};
    const text = await request.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON body" },
          { status: 400 },
        );
      }
    }
    const rawReason =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).reason
        : undefined;
    if (rawReason !== undefined && typeof rawReason !== "string") {
      return NextResponse.json(
        { error: "reason must be a string" },
        { status: 400 },
      );
    }
    const reason =
      typeof rawReason === "string" ? rawReason.trim() || null : null;
    if (reason && reason.length > VIRTUAL_ACCOUNT_CLOSURE_REASON_MAX_LENGTH) {
      return NextResponse.json(
        {
          error: `reason must be at most ${VIRTUAL_ACCOUNT_CLOSURE_REASON_MAX_LENGTH} characters`,
        },
        { status: 400 },
      );
    }

    const account = await prisma.virtualAccount.findUnique({
      where: { userId: user.id },
    });
    if (!account) {
      return NextResponse.json(
        { error: "Virtual account not found" },
        { status: 404 },
      );
    }
    if (account.status === CLOSED_VIRTUAL_ACCOUNT_STATUS) {
      return NextResponse.json(
        { error: "Virtual account is already closed" },
        { status: 409 },
      );
    }

    const now = new Date();
    const [updated] = await prisma.$transaction([
      prisma.virtualAccount.update({
        where: { id: account.id },
        data: {
          status: CLOSED_VIRTUAL_ACCOUNT_STATUS,
          closedAt: now,
          closureReason: reason,
        },
        select: virtualAccountSelect,
      }),
      prisma.retiredVirtualAccountNumber.create({
        data: { accountNumber: account.accountNumber, userId: user.id, reason },
      }),
    ]);

    logger.info(
      {
        event: "virtual_account.closed",
        userId: user.id,
        accountId: account.id,
        reason,
      },
      "Virtual account closed",
    );

    return NextResponse.json({ virtualAccount: updated });
  } catch (error) {
    logger.error({ err: error }, "POST /api/virtual-accounts/close error");
    return NextResponse.json(
      { error: "Failed to close virtual account" },
      { status: 500 },
    );
  }
}
