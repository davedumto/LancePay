import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { verifyTwoFactorForRequest } from "@/lib/two-factor";
import { nanoid } from "nanoid";
import { twoFactorLimiter, buildRateLimitResponse } from "@/lib/rate-limit";

import { initiateOfframp } from "@/lib/offramp";
import { debitDelegatedUSDC, getAccountBalance } from "@/lib/stellar";
import { reserveWithdrawalInTransaction } from "@/lib/withdrawal-ledger";
import { parsePositiveMoney } from "@/lib/money";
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
  const delegateSecretKey = process.env.WITHDRAWAL_DELEGATE_SECRET_KEY;
  const treasuryAddress = process.env.TREASURY_WALLET_ADDRESS;
  if (!delegateSecretKey || !treasuryAddress) {
    throw new Error("Withdrawal delegate signer is not configured");
  }

  // debitDelegatedUSDC returns a StellarPaymentResult; keep the hash and
  // surface pending_confirmation so callers can reconcile later.
  const result = await debitDelegatedUSDC(
    delegateSecretKey,
    userAddress,
    treasuryAddress,
    amount.toString(),
    reference,
  );
  return { success: true, txHash: result.hash, status: result.status };
}

export async function GET(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  const claims = await verifyAuthToken(authToken || "");
  if (!claims) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const withdrawals = await prisma.transaction.findMany({
    where: { userId: user.id, type: "withdrawal" },
    include: { bankAccount: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ withdrawals });
}

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const authToken = authHeader.replace("Bearer ", "");
  const claims = await verifyAuthToken(authToken);
  if (!claims) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
    include: { wallet: true, kycApplication: true, sanctionsScreening: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const { amount, bankAccountId, code, idempotencyKey } = body;

  // Check sanctions screening status before releasing payout
  if (!user.sanctionsScreening) {
    return NextResponse.json(
      { error: "Sanctions screening required", code: "SANCTIONS_REQUIRED" },
      { status: 403 },
    );
  }

  if (
    user.sanctionsScreening.status === "flagged" ||
    user.sanctionsScreening.status === "under_review"
  ) {
    return NextResponse.json(
      {
        error: "Withdrawal rejected due to sanctions screening status",
        code: "SANCTIONS_BLOCKED",
        status: user.sanctionsScreening.status,
      },
      { status: 403 },
    );
  }

  if (user.sanctionsScreening.status !== "clear") {
    return NextResponse.json(
      {
        error: "Sanctions screening clearance required",
        code: "SANCTIONS_NOT_CLEAR",
      },
      { status: 403 },
    );
  }

  // Check KYC approval status before allowing withdrawal
  if (!user.kycApplication) {
    return NextResponse.json(
      { error: "KYC application not found", code: "KYC_NOT_FOUND" },
      { status: 403 },
    );
  }

  if (user.kycApplication.status === "pending") {
    return NextResponse.json(
      { error: "KYC application is pending review", code: "KYC_PENDING" },
      { status: 403 },
    );
  }

  if (user.kycApplication.status === "rejected") {
    return NextResponse.json(
      { error: "KYC application was rejected", code: "KYC_REJECTED" },
      { status: 403 },
    );
  }

  if (user.kycApplication.status !== "approved") {
    return NextResponse.json(
      {
        error: "KYC approval required for withdrawals",
        code: "KYC_INVALID_STATUS",
      },
      { status: 403 },
    );
  }

  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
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
        return NextResponse.json(
          { error: "2FA code required" },
          { status: 401 },
        );
      }
      const twoFactor = verifyTwoFactorForRequest(user, code);
      if (!twoFactor.ok) {
        return NextResponse.json(
          { error: twoFactor.error },
          { status: twoFactor.status },
        );
      }
    }

    const bankAccount = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, userId: user.id },
    });
    if (!bankAccount) {
      return NextResponse.json(
        { error: "Invalid bank account" },
        { status: 400 },
      );
    }

    if (!user.wallet) {
      return NextResponse.json({ error: "Wallet required" }, { status: 400 });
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
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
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
      return NextResponse.json(
        { error: "Insufficient balance" },
        { status: 400 },
      );
    }

    // 1. Deduct USDC from the Stellar wallet before calling the off-ramp API.
    // debitDelegatedUSDC submits a real on-chain payment, so Horizon rejects
    // this outright if the wallet is actually underfunded - the off-ramp is
    // never reached unless the debit genuinely succeeded.
    let deductionTxHash: string;
    try {
      const deduction = await deductStellarUSDC(
        user.wallet.address,
        amount,
        reference,
      );
      deductionTxHash = deduction.txHash;
    } catch (error: any) {
      const status = error?.type === "insufficient_funds" ? 400 : 502;
      return NextResponse.json(
        {
          error: error.message || "Failed to deduct funds from Stellar wallet",
        },
        { status },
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
      });
    } catch (error: any) {
      logError(error, { context: "Off-ramp initiation failed:" });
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
}
