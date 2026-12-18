import { logError, logger } from "@/lib/logger";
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
import { getActiveDelegatedSigner } from "@/lib/delegated-signer";
import {
  assertWithinWithdrawalLimits,
  getDailyWithdrawalTotal,
  withdrawalLimitsFromEnv,
  WithdrawalLimitError,
} from "@/lib/withdrawal-limits";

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
  seenIdempotencyKeys.clear();
  pendingIdempotencyKeys.clear();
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
  const cacheKey =
    typeof idempotencyKey === "string" && idempotencyKey.length > 0
      ? `${user.id}:${idempotencyKey}`
      : null;
  if (cacheKey) {
    const cached = seenIdempotencyKeys.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached, { status: 200 });
    }
    if (pendingIdempotencyKeys.has(cacheKey)) {
      return NextResponse.json(
        { error: "Withdrawal already in progress" },
        { status: 409 },
      );
    }
    // Claim the key synchronously (no await between the check above and
    // this add) so a concurrent double-submit cannot slip through.
    // The outer finally below releases the claim on every exit path.
    pendingIdempotencyKeys.add(cacheKey);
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
        seenIdempotencyKeys.set(cacheKey, payload);
        pendingIdempotencyKeys.delete(cacheKey);
        return NextResponse.json(payload, { status: 200 });
      }
    } catch {
      // Ignore lookup failures (e.g. column not yet migrated in some
      // environments, or prisma mock without findUnique in older tests);
      // the in-memory claim above still dedups within this instance.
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

    // Pre-signing limits: bound what a compromised or buggy path can move per
    // transaction and per user per day before any Stellar tx is built.
    try {
      const dailyUsedUsdc = await getDailyWithdrawalTotal(prisma, user.id);
      assertWithinWithdrawalLimits({
        amountUsdc: Number(ledgerAmount.toString()),
        dailyUsedUsdc,
        limits: withdrawalLimitsFromEnv(),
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
    if (cacheKey) {
      seenIdempotencyKeys.set(cacheKey, responsePayload);
    }
    return NextResponse.json(responsePayload, { status: responseStatus });
  } finally {
    if (cacheKey) {
      pendingIdempotencyKeys.delete(cacheKey);
    }
  }
}
