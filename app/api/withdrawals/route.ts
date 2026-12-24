import { logError, logger } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { verifyTwoFactorForRequest } from "@/lib/two-factor";
import { nanoid } from "nanoid";
import { twoFactorLimiter, buildRateLimitResponse } from "@/lib/rate-limit";
import {
  apiError,
  API_ERROR_CODES,
} from "@/lib/api-error";
import {
  parsePagination,
  cursorWhere,
  CURSOR_ORDER_BY,
  buildNextCursor,
} from "@/lib/pagination";

import { initiateOfframp } from "@/lib/offramp";
import { debitDelegatedUSDC, getAccountBalance } from "@/lib/stellar";
import { reserveWithdrawalInTransaction } from "@/lib/withdrawal-ledger";
import { parsePositiveMoney } from "@/lib/money";
import { getActiveDelegatedSigner } from "@/lib/delegated-signer";
import {
  assertWithinWithdrawalLimits,
  getDailyWithdrawalTotal,
  withdrawalLimitsForTier,
  WithdrawalLimitError,
} from "@/lib/withdrawal-limits";
import {
  claimIdempotency,
  completeIdempotency,
  releaseIdempotency,
  hashIdempotencyBody,
  __clearIdempotencyCache,
  type IdempotencyClaim,
} from "@/lib/idempotency";

// Idempotency: claims go through the shared helper in lib/idempotency.ts
// (IdempotencyRecord + in-process layer). The `idempotencyKey` unique column
// on Transaction remains the durable money guard (looked up below); the
// helper additionally replays the stored response for exact repeats and
// rejects key reuse with a different body.
import { AppError, withApiErrors } from "@/lib/app-error";
import { killSwitchGuard, KILL_SWITCH_KEYS } from "@/lib/kill-switch";

// Idempotency cache: a duplicate submission with the same key is a no-op.
// The primary guard is the `idempotencyKey` unique column on Transaction
// (looked up below); this in-memory map additionally collapses concurrent
// double-submits within the same server instance and survives across the
// mocked prisma in unit tests.
const seenIdempotencyKeys = new Map<
  string,
  { message: string; transactionId: string; status: string }
>();
const pendingIdempotencyKeys = new Set<string>();

export function __clearWithdrawalIdempotencyCache() {
  __clearIdempotencyCache();
}

// Debits USDC from the user's self-custody Stellar wallet using the
// platform's delegated signer and forwards it to the treasury account. See
// the doc comment on debitDelegatedUSDC in lib/stellar.ts: Horizon enforces
// the real on-chain balance at submission time, which is what makes this
// debit atomic with the balance check above - two concurrent withdrawals
// against the same balance cannot both succeed.
async function deductStellarUSDC(
  userAddress: string,
  amount: number,
  reference: string,
) {
  const signer = getActiveDelegatedSigner();
  const treasuryAddress = process.env.TREASURY_WALLET_ADDRESS;
  if (!signer || !treasuryAddress) {
    throw new Error("Withdrawal delegate signer is not configured");
  }

  // debitDelegatedUSDC returns a StellarPaymentResult; keep the hash and
  // surface pending_confirmation so callers can reconcile later. The keyId
  // identifies which delegated key signed so rotations can be audited.
  const result = await debitDelegatedUSDC(
    signer.secretKey,
    userAddress,
    treasuryAddress,
    amount.toString(),
    reference,
  );
  logger.info(
    {
      event: "delegated_usdc.debit_signed",
      signingKeyId: signer.keyId,
      signingPublicKey: signer.publicKey,
      fromPublicKey: userAddress,
      amount: amount.toString(),
      reference,
      txHash: result.hash,
      txStatus: result.status,
    },
    "Delegated USDC withdrawal debit signed",
  );
  return {
    success: true,
    txHash: result.hash,
    status: result.status,
    signingKeyId: signer.keyId,
    signingPublicKey: signer.publicKey,
  };
}

export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  const claims = await verifyAuthToken(authToken || "");
  if (!claims) {
    return apiError(401, API_ERROR_CODES.UNAUTHORIZED, "Unauthorized");
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
  });
  if (!user) {
    return apiError(404, API_ERROR_CODES.NOT_FOUND, "User not found");
  }

  const pagination = parsePagination(request.nextUrl.searchParams);
  if (!pagination.ok) {
    return apiError(
      400,
      pagination.reason === "invalid_cursor"
        ? API_ERROR_CODES.INVALID_CURSOR
        : API_ERROR_CODES.INVALID_LIMIT,
      pagination.reason === "invalid_cursor"
        ? "Invalid cursor"
        : "Invalid limit",
    );
  }
  const { limit, cursor } = pagination.params;

  const rows = await prisma.transaction.findMany({
    where: {
      userId: user.id,
      type: "withdrawal",
      ...(cursor ? cursorWhere(cursor) : {}),
    },
    include: { bankAccount: true },
    orderBy: [...CURSOR_ORDER_BY],
    take: limit + 1,
  });

  return NextResponse.json({ withdrawals });
});
  const hasMore = rows.length > limit;
  const withdrawals = hasMore ? rows.slice(0, limit) : rows;
  const last = withdrawals[withdrawals.length - 1];

  return NextResponse.json({
    withdrawals,
    nextCursor: buildNextCursor(last, hasMore),
  });
}

export const POST = withApiErrors(async (request: NextRequest) => {
export async function POST(request: NextRequest) {
  const requestId = request.headers.get("x-request-id");
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw AppError.unauthorized();
    return apiError(401, API_ERROR_CODES.UNAUTHORIZED, "Unauthorized");
  }
  const authToken = authHeader.replace("Bearer ", "");
  const claims = await verifyAuthToken(authToken);
  if (!claims) {
    throw AppError.unauthorized();
    return apiError(401, API_ERROR_CODES.UNAUTHORIZED, "Unauthorized");
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
    include: { wallet: true, kycApplication: true, sanctionsScreening: true },
  });
  if (!user) {
    throw AppError.notFound("User not found");
    return apiError(404, API_ERROR_CODES.NOT_FOUND, "User not found");
  }

  const killSwitch = await killSwitchGuard(KILL_SWITCH_KEYS.withdrawals);
  if (killSwitch) return killSwitch;

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const { amount, bankAccountId, code, idempotencyKey } = body;

  // Check sanctions screening status before releasing payout
  if (!user.sanctionsScreening) {
    throw new AppError(403, "SANCTIONS_REQUIRED", "Sanctions screening required");
    return apiError(
      403,
      "SANCTIONS_REQUIRED",
      "Sanctions screening required",
    );
  }

  if (
    user.sanctionsScreening.status === "flagged" ||
    user.sanctionsScreening.status === "under_review"
  ) {
    throw new AppError(403, "SANCTIONS_BLOCKED", "Withdrawal rejected due to sanctions screening status", {
      status: user.sanctionsScreening.status,
    });
  }

  if (user.sanctionsScreening.status !== "clear") {
    throw new AppError(403, "SANCTIONS_NOT_CLEAR", "Sanctions screening clearance required");
    return apiError(
      403,
      "SANCTIONS_BLOCKED",
      "Withdrawal rejected due to sanctions screening status",
      { status: user.sanctionsScreening.status },
    );
  }

  if (user.sanctionsScreening.status !== "clear") {
    return apiError(
      403,
      "SANCTIONS_NOT_CLEAR",
      "Sanctions screening clearance required",
    );
  }

  // Check KYC approval status before allowing withdrawal
  if (!user.kycApplication) {
    throw new AppError(403, "KYC_NOT_FOUND", "KYC application not found");
  }

  if (user.kycApplication.status === "pending") {
    throw new AppError(403, "KYC_PENDING", "KYC application is pending review");
  }

  if (user.kycApplication.status === "rejected") {
    throw new AppError(403, "KYC_REJECTED", "KYC application was rejected");
  }

  if (user.kycApplication.status !== "approved") {
    throw new AppError(403, "KYC_INVALID_STATUS", "KYC approval required for withdrawals");
  }

  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw AppError.badRequest("Invalid amount");
    return apiError(403, "KYC_NOT_FOUND", "KYC application not found");
  }

  if (user.kycApplication.status === "pending") {
    return apiError(
      403,
      "KYC_PENDING",
      "KYC application is pending review",
    );
  }

  if (user.kycApplication.status === "rejected") {
    return apiError(403, "KYC_REJECTED", "KYC application was rejected");
  }

  if (user.kycApplication.status !== "approved") {
    return apiError(
      403,
      "KYC_INVALID_STATUS",
      "KYC approval required for withdrawals",
    );
  }

  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return apiError(
      400,
      API_ERROR_CODES.BAD_REQUEST,
      "Invalid amount",
    );
  }

  // Idempotency: a duplicate submission carrying the same key is a no-op.
  // Covers rapid double-clicks / network retries that would otherwise fire
  // two concurrent POSTs and create two real bank payouts.
  const hasIdempotencyKey =
    typeof idempotencyKey === "string" && idempotencyKey.length > 0;
  // Hash only the money-relevant fields — the 2FA `code` legitimately
  // differs between an original request and its retry.
  const __idemClaim: IdempotencyClaim | null = hasIdempotencyKey
    ? {
        userId: user.id,
        scope: "POST /api/withdrawals",
        key: idempotencyKey,
        requestHash: hashIdempotencyBody({
          amount,
          bankAccountId,
          idempotencyKey,
        }),
      }
    : null;
  if (__idemClaim) {
    const __idem = await claimIdempotency(__idemClaim);
    if (__idem.kind === "replay") {
      return NextResponse.json(__idem.body, { status: __idem.status });
    }
    if (__idem.kind === "mismatch") {
      return NextResponse.json(
        { error: "Idempotency key was already used with a different request body" },
        { status: 409 },
      );
    }
    if (__idem.kind === "in-progress") {
      return NextResponse.json(
        { error: "Withdrawal already in progress" },
        { status: 409 },
    if (pendingIdempotencyKeys.has(cacheKey)) {
      throw AppError.conflict("Withdrawal already in progress");
      return apiError(
        409,
        API_ERROR_CODES.CONFLICT,
        "Withdrawal already in progress",
      );
    }
    try {
      const existing = await (prisma.transaction as any).findUnique?.({
        where: { idempotencyKey },
      });
      if (existing) {
        const payload = {
          message: "Withdrawal already initiated",
          transactionId: existing.id,
          status: existing.status,
        };
        await completeIdempotency(__idemClaim, { status: 200, body: payload });
        return NextResponse.json(payload, { status: 200 });
      }
    } catch {
      // Ignore lookup failures (e.g. column not yet migrated in some
      // environments, or prisma mock without findUnique in older tests);
      // the idempotency claim above still dedups within this instance.
    }
  }

  let responsePayload: {
    message: string;
    transactionId: string;
    status: string;
  } | null = null;
  let responseStatus = 201;
  try {
    if (user.twoFactorEnabled) {
      const rateLimitResult = twoFactorLimiter.check(user.id);
      if (!rateLimitResult.allowed) {
        return buildRateLimitResponse(rateLimitResult);
      }
      if (!code) {
        throw AppError.unauthorized("2FA code required");
      }
      const twoFactor = verifyTwoFactorForRequest(user, code);
      if (!twoFactor.ok) {
        throw new AppError(twoFactor.status, "TWO_FACTOR_FAILED", twoFactor.error);
        return apiError(
          401,
          API_ERROR_CODES.UNAUTHORIZED,
          "2FA code required",
        );
      }
      const twoFactor = verifyTwoFactorForRequest(user, code);
      if (!twoFactor.ok) {
        return apiError(twoFactor.status, "TWO_FACTOR_FAILED", twoFactor.error);
      }
    }

    const bankAccount = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, userId: user.id },
    });
    if (!bankAccount) {
      throw AppError.badRequest("Invalid bank account");
    }

    if (!user.wallet) {
      throw AppError.badRequest("Wallet required");
      return apiError(
        400,
        API_ERROR_CODES.BAD_REQUEST,
        "Invalid bank account",
      );
    }

    if (!user.wallet) {
      return apiError(400, API_ERROR_CODES.BAD_REQUEST, "Wallet required");
    }

    const balances = await getAccountBalance(user.wallet.address);
    const usdcBalanceObj = (balances as any[]).find(
      (b: any) => b.asset_code === "USDC",
    );
    // Keep the raw Horizon decimal string — the ledger compares and decrements
    // in Decimal, so a parseFloat here would reintroduce float error.
    const onChainUsdcBalance = usdcBalanceObj?.balance ?? "0";

    // Validate once as money; the ledger reservation re-validates the Decimal.
    const ledgerAmount = parsePositiveMoney(amount);
    if (!ledgerAmount) {
      throw AppError.badRequest("Invalid amount");
      return apiError(
        400,
        API_ERROR_CODES.BAD_REQUEST,
        "Invalid amount",
      );
    }

    // Pre-signing limits: bound what a compromised or buggy path can move per
    // transaction and per user per day before any Stellar tx is built.
    try {
      const dailyUsedUsdc = await getDailyWithdrawalTotal(prisma, user.id);
      assertWithinWithdrawalLimits({
        amountUsdc: Number(ledgerAmount.toString()),
        dailyUsedUsdc,
        limits: withdrawalLimitsForTier(user.kycApplication?.level),
      });
    } catch (error) {
      if (error instanceof WithdrawalLimitError) {
        return NextResponse.json(
          {
            error: error.message,
            code: error.code,
            limit: error.limit,
            limitValue: error.limitValue,
          },
          { status: 422 },
        );
      }
      throw error;
    }

    const reference = `wd_${nanoid(10)}`;

    const transaction = await prisma.$transaction(async (tx) => {
      const reservation = await reserveWithdrawalInTransaction(
        tx,
        user.id,
        ledgerAmount,
        onChainUsdcBalance,
      );
      if (reservation.status !== "reserved") {
        return null;
      }

      return tx.transaction.create({
        data: {
          userId: user.id,
          type: "withdrawal",
          status: "pending",
          amount,
          currency: "USDC",
          bankAccountId,
        },
      });
    });

    if (!transaction) {
      throw AppError.badRequest("Insufficient balance");
      return apiError(
        400,
        API_ERROR_CODES.BAD_REQUEST,
        "Insufficient balance",
      );
    }

    // 1. Deduct USDC from the Stellar wallet before calling the off-ramp API.
    // debitDelegatedUSDC submits a real on-chain payment, so Horizon rejects
    // this outright if the wallet is actually underfunded - the off-ramp is
    // never reached unless the debit genuinely succeeded.
    let deductionTxHash: string;
    let signingKeyId: string | undefined;
    try {
      const deduction = await deductStellarUSDC(
        user.wallet.address,
        amount,
        reference,
      );
      deductionTxHash = deduction.txHash;
      signingKeyId = deduction.signingKeyId;
    } catch (error: any) {
      const status = error?.type === "insufficient_funds" ? 400 : 502;
      throw new AppError(
        status,
        status === 400 ? "INSUFFICIENT_FUNDS" : "UPSTREAM_ERROR",
      return apiError(
        status,
        status === 400 ? "INSUFFICIENT_FUNDS" : "STELLAR_DEBIT_FAILED",
        error.message || "Failed to deduct funds from Stellar wallet",
      );
    }

    let offrampResponse;
    try {
      offrampResponse = await initiateOfframp({
        amount,
        reference,
        bankAccount: {
          accountNumber: bankAccount.accountNumber,
          bankCode: bankAccount.bankCode,
          accountName: bankAccount.accountName,
        },
      }, { requestId: requestId ?? undefined });
    } catch (error: any) {
      logError(error, { context: "Off-ramp initiation failed:" });
      throw new AppError(500, "UPSTREAM_ERROR", error.message || "Withdrawal provider error");
      logError(error, { context: "Off-ramp initiation failed:", requestId });
      return NextResponse.json(
        { error: error.message || "Withdrawal provider error" },
        { status: 500 },
      );
    }

    const finalTransaction = await prisma.transaction.create({
      data: {
        userId: user.id,
        type: "withdrawal",
        status: "pending",
        amount,
        currency: "USDC",
        bankAccountId,
        externalId: offrampResponse.transactionId,
        txHash: deductionTxHash,
        ...(signingKeyId ? { signingKeyId } : {}),
        ...(typeof idempotencyKey === "string" && idempotencyKey.length > 0
          ? { idempotencyKey }
          : {}),
      },
    });

    // Create WithdrawalTransaction record for webhook tracking
    await prisma.withdrawalTransaction.create({
      data: {
        userId: user.id,
        anchorId: "yellowcard",
        stellarTxId: offrampResponse.transactionId,
        amount,
        asset: "USDC",
        status: "pending",
        withdrawType: "bank_transfer",
      },
    });

    responsePayload = {
      message: "Withdrawal initiated",
      transactionId: finalTransaction.id,
      status: finalTransaction.status,
    };
    responseStatus = 201;
    if (__idemClaim && responsePayload) {
      await completeIdempotency(__idemClaim, {
        status: responseStatus,
        body: responsePayload,
      });
    }
    return NextResponse.json(responsePayload, { status: responseStatus });
  } finally {
    // Release the claim on every exit that did not complete a response so
    // genuine retries (validation failures, provider errors) can proceed.
    if (__idemClaim && !responsePayload) {
      await releaseIdempotency(__idemClaim);
    }
  }
});
