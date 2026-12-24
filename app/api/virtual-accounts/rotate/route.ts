import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import {
  MAX_BANK_NAME_LENGTH,
  MAX_ACCOUNT_NUMBER_LENGTH,
  MAX_ACCOUNT_NAME_LENGTH,
  MAX_PROVIDER_LENGTH,
  MAX_PROVIDER_REF_LENGTH,
  ACCOUNT_NUMBER_PATTERN,
  readRequiredText,
  uniqueConstraintTarget,
} from "@/app/api/virtual-accounts/route";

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
 * POST /api/virtual-accounts/rotate
 *
 * Replaces the caller's virtual account number with a new one (reusing the
 * same validation rules as account provisioning — see
 * app/api/virtual-accounts/route.ts). The old number is permanently
 * retired via `RetiredVirtualAccountNumber` so it can never be reassigned,
 * even to this same user. Works whether the account is currently active or
 * closed (rotating a closed account reactivates it under the new number).
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const account = await prisma.virtualAccount.findUnique({
      where: { userId: user.id },
    });
    if (!account) {
      return NextResponse.json(
        { error: "Virtual account not found" },
        { status: 404 },
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400 },
      );
    }
    const payload = body as Record<string, unknown>;

    const bankName = readRequiredText(
      payload,
      "bankName",
      MAX_BANK_NAME_LENGTH,
    );
    if ("error" in bankName)
      return NextResponse.json({ error: bankName.error }, { status: 400 });

    const accountNumber = readRequiredText(
      payload,
      "accountNumber",
      MAX_ACCOUNT_NUMBER_LENGTH,
    );
    if ("error" in accountNumber)
      return NextResponse.json({ error: accountNumber.error }, { status: 400 });
    if (!ACCOUNT_NUMBER_PATTERN.test(accountNumber.value)) {
      return NextResponse.json(
        { error: "accountNumber may only contain letters, digits and hyphens" },
        { status: 400 },
      );
    }
    if (accountNumber.value === account.accountNumber) {
      return NextResponse.json(
        { error: "New accountNumber must differ from the current one" },
        { status: 400 },
      );
    }

    const accountName = readRequiredText(
      payload,
      "accountName",
      MAX_ACCOUNT_NAME_LENGTH,
    );
    if ("error" in accountName)
      return NextResponse.json({ error: accountName.error }, { status: 400 });

    const provider = readRequiredText(payload, "provider", MAX_PROVIDER_LENGTH);
    if ("error" in provider)
      return NextResponse.json({ error: provider.error }, { status: 400 });

    let providerRef: string | null = null;
    if (payload.providerRef !== undefined && payload.providerRef !== null) {
      if (typeof payload.providerRef !== "string") {
        return NextResponse.json(
          { error: "providerRef must be a string" },
          { status: 400 },
        );
      }
      providerRef = payload.providerRef.trim() || null;
      if (providerRef && providerRef.length > MAX_PROVIDER_REF_LENGTH) {
        return NextResponse.json(
          {
            error: `providerRef must be at most ${MAX_PROVIDER_REF_LENGTH} characters`,
          },
          { status: 400 },
        );
      }
    }

    const retired = await prisma.retiredVirtualAccountNumber.findUnique({
      where: { accountNumber: accountNumber.value },
    });
    if (retired) {
      return NextResponse.json(
        { error: "This account number has been retired and cannot be reused" },
        { status: 409 },
      );
    }
    const taken = await prisma.virtualAccount.findUnique({
      where: { accountNumber: accountNumber.value },
      select: { id: true },
    });
    if (taken) {
      return NextResponse.json(
        { error: "This account number is already in use" },
        { status: 409 },
      );
    }

    const previousAccountNumber = account.accountNumber;

    try {
      const [updated] = await prisma.$transaction([
        prisma.virtualAccount.update({
          where: { id: account.id },
          data: {
            bankName: bankName.value,
            accountNumber: accountNumber.value,
            accountName: accountName.value,
            provider: provider.value,
            providerRef,
            status: "active",
            closedAt: null,
            closureReason: null,
          },
          select: virtualAccountSelect,
        }),
        prisma.retiredVirtualAccountNumber.create({
          data: {
            accountNumber: previousAccountNumber,
            userId: user.id,
            reason: "rotated",
          },
        }),
      ]);

      logger.info(
        {
          event: "virtual_account.rotated",
          userId: user.id,
          accountId: account.id,
          previousAccountNumber,
          newAccountNumber: accountNumber.value,
        },
        "Virtual account rotated",
      );

      return NextResponse.json({
        virtualAccount: updated,
        previousAccountNumber,
      });
    } catch (error) {
      const target = uniqueConstraintTarget(error);
      if (target !== null) {
        return NextResponse.json(
          { error: "This account number is already in use" },
          { status: 409 },
        );
      }
      throw error;
    }
  } catch (error) {
    logger.error({ err: error }, "POST /api/virtual-accounts/rotate error");
    return NextResponse.json(
      { error: "Failed to rotate virtual account" },
      { status: 500 },
    );
  }
}
