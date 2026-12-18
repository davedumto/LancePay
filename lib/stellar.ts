import { logger, logError } from "@/lib/logger";
import {
  Asset,
  Keypair,
  TransactionBuilder,
  Operation,
  StrKey,
  MuxedAccount,
  Transaction,
  Memo,
  AuthFlag as StellarAuthFlag,
} from "@stellar/stellar-sdk";
import { getDynamicFee } from "./fee-estimation";
import { getHorizonServer, withHorizonReadRetry } from "./horizon-client";
import { getServerEnv } from "./server-env";
import type { TransactionSigner } from "./signer";

/**
 * Stellar Network Configuration
 */
const stellarEnv = getServerEnv();

export const STELLAR_NETWORK: string = stellarEnv.networkPassphrase;

export const HORIZON_URL: string = stellarEnv.horizonUrl;

export const server = getHorizonServer(HORIZON_URL);

/**
 * USDC Asset
 * Fallback to testnet USDC issuer if not configured
 */
const USDC_ISSUER = stellarEnv.usdcIssuer;

/**
 * Type definition for account balances
 */
export interface AccountBalance {
  xlm: string; // Native XLM balance
  usdc: string; // USDC balance
}

/**
 * Typed Stellar errors
 */
export type StellarError =
  | { type: "invalid_address"; message: string }
  | { type: "network_error"; message: string }
  | { type: "payment_failed"; message: string }
  | { type: "insufficient_funds"; message: string }
  | { type: "no_destination"; message: string }
  | { type: "no_trustline"; message: string }
  | { type: "line_full"; message: string }
  | { type: "slippage_exceeded"; message: string };

/**
 * Horizon result codes carried alongside a Stellar error.
 */
export interface StellarResultCodes {
  transaction?: string;
  operations?: string[];
}

/**
 * Error thrown by Stellar operations. Extends Error so stack traces and
 * `instanceof Error` checks work, while keeping the `type` field that
 * existing callers inspect. Carries the Horizon transaction/operation
 * result codes, the HTTP status, and the original cause for debugging.
 */
export class StellarOperationError extends Error {
  readonly type: StellarError["type"];
  readonly resultCodes?: StellarResultCodes;
  readonly status?: number;

  constructor(
    type: StellarError["type"],
    message: string,
    options?: {
      cause?: unknown;
      resultCodes?: StellarResultCodes;
      status?: number;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "StellarOperationError";
    this.type = type;
    this.resultCodes = options?.resultCodes;
    this.status = options?.status;
  }
}

/**
 * Outcome of submitting a transaction to Horizon.
 *
 * `pending_confirmation` means the submission response was lost to a
 * Horizon 504 or network timeout and the transaction could not be confirmed
 * or ruled out within the reconciliation window — it may still land. Callers
 * must treat the returned hash as possibly in-flight and must NOT rebuild
 * and resubmit an equivalent transaction while it is unresolved.
 */
export type StellarSubmissionStatus = "confirmed" | "pending_confirmation";

export interface StellarPaymentResult {
  status: StellarSubmissionStatus;
  hash: string;
}

/**
 * Type definition for Stellar SDK error responses
 */
interface StellarErrorResponse {
  response?: {
    status?: number;
    data?: {
      extras?: {
        result_codes?: {
          transaction?: string;
          operations?: string[];
        };
      };
    };
  };
}

/**
 * USDC Asset
 */
export const USDC_ASSET = new Asset(
  stellarEnv.usdcCode,
  USDC_ISSUER,
);

async function transactionFee(
  feeOverride: string | undefined,
  operation: string,
): Promise<string> {
  const fee = feeOverride ?? (await getDynamicFee());
  logger.info({
    operation,
    fee,
    source: feeOverride === undefined ? 'dynamic' : 'caller_override',
  }, 'Stellar transaction fee selected');
  return fee;
}

export interface AssetBalance {
  asset_type:
  | "native"
  | "credit_alphanum4"
  | "credit_alphanum12"
  | "liquidity_pool_shares";
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
  limit?: string;
  buying_liabilities?: string;
  selling_liabilities?: string;
}

export interface AccountBalanceStatus {
  funded: boolean;
  balances: AssetBalance[];
}

function isHorizonNotFoundError(error: unknown): boolean {
  const err = error as { response?: { status?: number }; status?: number };
  return err?.response?.status === 404 || err?.status === 404;
}

/**
 * Get all balances and funding status for a Stellar account.
 * Returns `{ funded: false, balances: [] }` for Horizon 404 (unfunded account)
 * and throws `StellarOperationError('network_error', ...)` for real network failures.
 */
export async function getAccountBalanceStatus(
  publicKey: string,
): Promise<AccountBalanceStatus> {
  try {
    const account = await server.loadAccount(publicKey);

    const balances = account.balances.map((b: any) => ({
      asset_type: b.asset_type,
      asset_code:
        b.asset_code || (b.asset_type === "native" ? "XLM" : undefined),
      asset_issuer: b.asset_issuer,
      balance: b.balance,
      limit: b.limit,
      buying_liabilities: b.buying_liabilities,
      selling_liabilities: b.selling_liabilities,
    }));

    return { funded: true, balances };
  } catch (error: unknown) {
    if (isHorizonNotFoundError(error)) {
      return { funded: false, balances: [] };
    }
    console.error("Error fetching account balance:", error);
    throw toStellarError(
      "network_error",
      "Failed to fetch Stellar account balance.",
      error,
    );
  }
}

/**
 * Get all balances for a Stellar account.
 * Returns an empty array when Horizon responds 404 (unfunded account).
 * @param publicKey Stellar account public key
 * @returns Promise<AssetBalance[]>
 * @throws StellarError on non-404 network/Horizon failures
 */
export async function getAccountBalance(
  publicKey: string,
): Promise<AssetBalance[]> {
  const { balances } = await getAccountBalanceStatus(publicKey);
  return balances;
}

/**
 * Validate Stellar public key
 * @param address Stellar address (public key)
 * @returns boolean
 */
export function isValidStellarAddress(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address);
}

/**
 * Validate Stellar muxed account address (M...).
 */
export function isValidMuxedAddress(address: string): boolean {
  return StrKey.isValidMed25519PublicKey(address);
}

export interface ValidatedDestination {
  address: string;
  baseAccount: string;
  muxedId?: string;
  isMuxed: boolean;
}

/**
 * Validate and decode a Stellar payment destination (G... or M...).
 * Rejects Soroban contract (C...) addresses for classic payments with a clear error.
 */
export function validateDestination(address: string): ValidatedDestination {
  const trimmed = typeof address === "string" ? address.trim() : "";

  if (StrKey.isValidContract(trimmed)) {
    throw new StellarOperationError(
      "invalid_address",
      "Contract (C...) addresses are not supported for classic Stellar payments.",
    );
  }

  if (StrKey.isValidEd25519PublicKey(trimmed)) {
    return { address: trimmed, baseAccount: trimmed, isMuxed: false };
  }

  if (StrKey.isValidMed25519PublicKey(trimmed)) {
    const muxed = MuxedAccount.fromAddress(trimmed, "0");
    return {
      address: trimmed,
      baseAccount: muxed.baseAccount().accountId(),
      muxedId: muxed.id(),
      isMuxed: true,
    };
  }

  throw new StellarOperationError("invalid_address", "Invalid destination Stellar address.");
}

function applyDestinationMemo(
  builder: TransactionBuilder,
  dest: ValidatedDestination,
  textMemo: string | null,
): void {
  if (textMemo) {
    builder.addMemo(Memo.text(textMemo));
  } else if (dest.isMuxed && dest.muxedId) {
    builder.addMemo(Memo.id(dest.muxedId));
  }
}

const STELLAR_TEXT_MEMO_MAX_BYTES = 28;

export interface SanitizedStellarMemo {
  /** Memo text safe to embed in a Stellar text memo, or null when empty. */
  text: string | null;
  /** True when the input exceeded 28 UTF-8 bytes and was truncated. */
  truncated: boolean;
}

/**
 * Sanitize a user-supplied memo for a Stellar `Memo.text`.
 *
 * Stellar text memos are limited to 28 UTF-8 bytes. Truncation walks the
 * input by Unicode code point (`Array.from`), so a multi-byte character —
 * including astral characters such as emoji that occupy a UTF-16 surrogate
 * pair — is either kept whole or dropped entirely; a surrogate pair is never
 * split into an invalid lone surrogate.
 */
export function sanitizeStellarTextMemo(memo?: string): SanitizedStellarMemo {
  const empty: SanitizedStellarMemo = { text: null, truncated: false };
  if (!memo) return empty;
  const trimmed = memo.trim();
  if (!trimmed) return empty;

  let text = "";
  let truncated = false;
  for (const codePoint of Array.from(trimmed)) {
    if (Buffer.byteLength(text + codePoint, "utf8") > STELLAR_TEXT_MEMO_MAX_BYTES) {
      truncated = true;
      break;
    }
    text += codePoint;
  }

  return text ? { text, truncated } : empty;
}

/**
 * HTTP statuses that mean Horizon accepted the request but the response was
 * lost — the transaction may still be processed and land on-chain.
 */
const SUBMISSION_TIMEOUT_HTTP_STATUSES = new Set([408, 504, 524]);

/**
 * How long to keep re-checking a transaction hash after a submission timeout
 * before reporting `pending_confirmation`.
 */
export const STELLAR_SUBMISSION_CONFIRM_TIMEOUT_MS = 30_000;
const STELLAR_SUBMISSION_POLL_INTERVAL_MS = 2_000;

/**
 * Whether a submission error is a timeout after which the transaction may
 * still have been accepted: a Horizon 408/504/524 gateway timeout or a
 * network-level failure (socket reset, DNS, fetch abort) with no HTTP status.
 */
function isSubmissionTimeoutError(err: unknown): boolean {
  const status = extractResultCodes(err).status;
  if (status !== undefined) {
    return SUBMISSION_TIMEOUT_HTTP_STATUSES.has(status);
  }
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string };
  return (
    e.name === "TimeoutError" ||
    e.name === "AbortError" ||
    e.name === "FetchError" ||
    e.code === "ECONNRESET" ||
    e.code === "ETIMEDOUT" ||
    e.code === "ECONNABORTED" ||
    e.code === "EAI_AGAIN"
  );
}

type SubmissionPollOutcome = "confirmed" | "failed" | "unknown";

/**
 * Poll Horizon for a transaction by hash until it is confirmed successful,
 * confirmed failed, or the confirmation window elapses. A 404 (transaction
 * not yet indexed) or a transient Horizon error keeps the poll going.
 */
async function pollTransactionOutcome(
  hash: string,
  timeoutMs: number = STELLAR_SUBMISSION_CONFIRM_TIMEOUT_MS,
): Promise<SubmissionPollOutcome> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const tx = await server.transactions().transaction(hash).call();
      if (tx.transaction_successful === true) return "confirmed";
      if (tx.transaction_successful === false) return "failed";
    } catch {
      // Not yet indexed or transient Horizon error — keep polling.
    }
    if (Date.now() >= deadline) return "unknown";
    await new Promise((resolve) =>
      setTimeout(resolve, STELLAR_SUBMISSION_POLL_INTERVAL_MS),
    );
  }
}

/**
 * Submit a signed transaction and reconcile ambiguous timeouts.
 *
 * On a Horizon 504 or network timeout the submission response may have been
 * lost even though the transaction landed, so the hash is re-checked against
 * Horizon for up to STELLAR_SUBMISSION_CONFIRM_TIMEOUT_MS. The caller always
 * receives the deterministic transaction hash and must never rebuild and
 * resubmit while the outcome is `pending_confirmation`.
 *
 * @throws the original submission error for non-timeout failures, or a
 *   StellarOperationError when the transaction is confirmed failed
 */
async function submitAndConfirm(
  transaction: Transaction,
): Promise<StellarPaymentResult> {
  try {
    const result = await server.submitTransaction(transaction);
    return { status: "confirmed", hash: result.hash };
  } catch (err: unknown) {
    if (!isSubmissionTimeoutError(err)) throw err;

    // Transaction.hash() returns the 32-byte hash; Horizon indexes it as hex.
    const hash = Buffer.from(transaction.hash()).toString("hex");
    const outcome = await pollTransactionOutcome(hash);
    if (outcome === "confirmed") {
      return { status: "confirmed", hash };
    }
    if (outcome === "failed") {
      throw new StellarOperationError(
        "payment_failed",
        "Transaction was rejected by the network after a submission timeout.",
        { cause: err },
      );
    }
    return { status: "pending_confirmation", hash };
  }
}

/**
 * Wrap an arbitrary failure in a StellarOperationError, preserving the
 * original error as `cause` and extracting Horizon result codes/status.
 */
function toStellarError(
  type: StellarError["type"],
  message: string,
  err?: unknown,
): StellarOperationError {
  let resultCodes: StellarResultCodes | undefined;
  let status: number | undefined;
  if (err !== undefined) {
    const codes = extractResultCodes(err);
    status = codes.status;
    if (codes.tx || codes.ops?.length) {
      resultCodes = { transaction: codes.tx, operations: codes.ops };
    }
  }
  return new StellarOperationError(type, message, {
    cause: err,
    resultCodes,
    status,
  });
}

/**
 * Horizon operation result codes with a dedicated StellarError type. Any code
 * not listed here is reported as `payment_failed`.
 */
const PAYMENT_OPERATION_ERRORS: Record<string, StellarError> = {
  op_underfunded: {
    type: "insufficient_funds",
    message: "The source account does not have enough funds to cover this payment.",
  },
  op_no_destination: {
    type: "no_destination",
    message: "The recipient Stellar account does not exist or has not been funded.",
  },
  op_no_trust: {
    type: "no_trustline",
    message: "The recipient does not have a trustline for this asset.",
  },
  op_line_full: {
    type: "line_full",
    message: "The payment would exceed the recipient's trustline limit for this asset.",
  },
  op_over_source_max: {
    type: "slippage_exceeded",
    message: "The path payment would cost more than the maximum send amount.",
  },
};

/**
 * Translate a failed payment submission into a typed StellarOperationError.
 * Shared by every payment builder so a given result code always surfaces as
 * the same error type. Errors that are already typed pass through unchanged.
 *
 * @param fallbackMessage Message used when the result code is not mapped; the
 *   raw code is appended when Horizon returned one.
 */
function translatePaymentError(
  err: unknown,
  fallbackMessage: string,
): StellarOperationError {
  if (err instanceof StellarOperationError) return err;

  // Operations before the failing one report op_success, so skip past them.
  const failedCode = extractResultCodes(err).ops?.find(
    (code) => code !== "op_success",
  );
  if (failedCode && Object.hasOwn(PAYMENT_OPERATION_ERRORS, failedCode)) {
    const { type, message } = PAYMENT_OPERATION_ERRORS[failedCode];
    return toStellarError(type, message, err);
  }

  return toStellarError(
    "payment_failed",
    failedCode ? `${fallbackMessage} Reason: ${failedCode}` : fallbackMessage,
    err,
  );
}

/**
 * Send USDC payment from one Stellar account to another
 * @param fromPublicKey Sender public key
 * @param fromSecretKey Sender secret key
 * @param toPublicKey Recipient public key
 * @param amount Amount of USDC to send (string)
 * @param memo Optional transaction memo. Stellar text memos are limited to
 *   28 UTF-8 bytes; longer memos are truncated on a code-point boundary (a
 *   multi-byte character or emoji is never split), and a warning is
 *   logged so the truncation is visible to operators.
 * @returns StellarPaymentResult — `confirmed` with the transaction hash, or
 *   `pending_confirmation` when a submission timeout left the outcome
 *   unresolved after the 30 second reconciliation window
 * @throws StellarOperationError
 */
export async function sendUSDCPayment(
  fromPublicKey: string,
  fromSecretKey: string,
  toPublicKey: string,
  amount: string,
  memo?: string,
  feeOverride?: string,
): Promise<StellarPaymentResult> {
  const dest = validateDestination(toPublicKey);

  try {
    const senderKeypair = Keypair.fromSecret(fromSecretKey);
    const account = await server.loadAccount(fromPublicKey);
    const fee = await transactionFee(feeOverride, 'usdc_payment');

    const builder = new TransactionBuilder(account, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.payment({
          destination: dest.baseAccount,
          asset: USDC_ASSET,
          amount,
        }),
      )
      .setTimeout(30);

    const sanitizedMemo = sanitizeStellarTextMemo(memo);
    if (sanitizedMemo.truncated) {
      logger.warn({ toPublicKey }, "Stellar memo truncated to 28 UTF-8 bytes");
    }
    applyDestinationMemo(builder, dest, sanitizedMemo.text);

    const transaction = builder.build();

    transaction.sign(senderKeypair);

    return await submitAndConfirm(transaction);
  } catch (err: unknown) {
    logError(err, { context: "Error sending USDC payment:" });
    throw translatePaymentError(err, "Failed to send USDC payment.");
  }
}

/**
 * Debit USDC from a user's self-custody wallet using the platform's
 * delegated signer, and forward it to the platform's treasury account.
 *
 * This is used for withdrawals: LancePay never holds the user's own secret
 * key, so the delegated signer must be registered as an additional signer
 * with sufficient weight on the user's Stellar account (set up during wallet
 * provisioning) in order to co-sign payments out of it. The transaction's
 * source account is the user's wallet, so Horizon enforces the real on-chain
 * balance when the transaction is submitted: an underfunded account fails
 * the submission outright (op_underfunded). That is what makes this debit
 * atomic with the balance check - two concurrent debits against the same
 * balance cannot both succeed, because Horizon only lets one of them post
 * before the account is underfunded for the other.
 *
 * @param delegateSecretKey Platform delegated signer's secret key
 * @param fromPublicKey User's wallet public key (transaction source)
 * @param toPublicKey Treasury/receiver public key
 * @param amount Amount of USDC to debit (string)
 * @param memo Optional transaction memo (truncated to 28 UTF-8 bytes on a
 *   code-point boundary; see sendUSDCPayment)
 * @returns StellarPaymentResult — `confirmed` or `pending_confirmation`
 * @throws StellarOperationError with type "insufficient_funds" on an
 *   underfunded account
 */
export async function debitDelegatedUSDC(
  delegateSecretKey: string,
  fromPublicKey: string,
  toPublicKey: string,
  amount: string,
  memo?: string,
  feeOverride?: string,
): Promise<StellarPaymentResult> {
  if (!isValidStellarAddress(fromPublicKey)) {
    throw new StellarOperationError("invalid_address", "Invalid Stellar address.");
  }
  const dest = validateDestination(toPublicKey);

  try {
    const delegateKeypair = Keypair.fromSecret(delegateSecretKey);
    const account = await server.loadAccount(fromPublicKey);
    const fee = await transactionFee(feeOverride, 'delegated_usdc_debit');

    const builder = new TransactionBuilder(account, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.payment({
          destination: dest.baseAccount,
          asset: USDC_ASSET,
          amount,
        }),
      )
      .setTimeout(30);

    const sanitizedMemo = sanitizeStellarTextMemo(memo);
    if (sanitizedMemo.truncated) {
      logger.warn({ toPublicKey }, "Stellar memo truncated to 28 UTF-8 bytes");
    }
    applyDestinationMemo(builder, dest, sanitizedMemo.text);

    const transaction = builder.build();

    // Signed by the delegated signer, not the user - see doc comment above.
    transaction.sign(delegateKeypair);

    return await submitAndConfirm(transaction);
  } catch (err: unknown) {
    logError(err, { context: "Error debiting delegated USDC withdrawal:" });
    throw translatePaymentError(err, "Failed to debit withdrawal from Stellar wallet.");
  }
}

/**
 * Prepare an unsigned trustline transaction XDR for the recipient to sign.
 *
 * In the non-custodial badge issuance flow this is Step 1: the recipient must
 * create a trustline for the badge asset (limit = 1) by signing this transaction
 * client-side (e.g. via WalletConnect) and submitting it to Stellar themselves.
 * The server never touches the recipient's secret key.
 *
 * @param recipientPublicKey Recipient's public key
 * @param issuerPublicKey Badge issuer's public key
 * @param badgeAssetCode Asset code for the badge (max 12 chars)
 * @param memo Optional memo (truncated to 28 bytes)
 * @returns Unsigned transaction XDR string
 */
export async function prepareBadgeTrustlineXdr(
  recipientPublicKey: string,
  issuerPublicKey: string,
  badgeAssetCode: string,
  memo?: string,
  feeOverride?: string,
): Promise<string> {
  const badgeAsset = new Asset(badgeAssetCode, issuerPublicKey);
  const baseFee = (await server.fetchBaseFee()).toString();
  const sanitizedMemo = sanitizeStellarTextMemo(memo);
  if (sanitizedMemo.truncated) {
    logger.warn({ recipientPublicKey }, "Stellar memo truncated to 28 UTF-8 bytes");
  }
  const fee = await transactionFee(feeOverride, 'badge_trustline');
  const safeMemo = sanitizeStellarTextMemo(memo);

  const recipientAccount = await server.loadAccount(recipientPublicKey);
  const txBuilder = new TransactionBuilder(recipientAccount, {
    fee,
    networkPassphrase: STELLAR_NETWORK,
  })
    .addOperation(
      Operation.changeTrust({
        asset: badgeAsset,
        limit: "1",
      }),
    )
    .setTimeout(30);

  if (sanitizedMemo.text) {
    txBuilder.addMemo(Memo.text(sanitizedMemo.text));
  }

  return txBuilder.build().toXDR();
}

/**
 * Issue a soulbound token (non-transferable badge) to a recipient.
 *
 * Soulbound enforcement mechanism:
 * - The issuer account must have AUTH_REQUIRED, AUTH_REVOCABLE, and AUTH_CLAWBACK_ENABLED
 *   flags set (via configureBadgeIssuer) before calling this function.
 * - The recipient first creates a trustline for the badge asset (limit = 1).
 * - The issuer then calls setTrustLineFlags to AUTHORIZE the recipient's trustline —
 *   this is the gating step that enforces soulbound semantics: only the issuer can
 *   authorize new trustlines, so the badge cannot be transferred to a third party
 *   (any receiving account would need a new issuer-authorized trustline).
 * - Finally, the issuer sends 1 unit of the badge asset to the recipient.
 *
 * @param issuerSecretKey Badge issuer's secret key
 * @param recipientPublicKey Recipient's public key
 * @param badgeAssetCode Asset code for the badge (max 12 chars)
 * @param memo Optional memo for the transaction (truncated to 28 bytes)
 * @returns transaction hash of the payment (final) transaction
 * @throws StellarError
 */
export async function issueSoulboundBadge(
  issuerSecretKey: string,
  recipientPublicKey: string,
  badgeAssetCode: string,
  memo?: string,
  feeOverride?: string,
): Promise<string> {
  if (!isValidStellarAddress(recipientPublicKey)) {
    throw new StellarOperationError("invalid_address", "Invalid recipient Stellar address.");
  }

  try {
    const issuerKeypair = Keypair.fromSecret(issuerSecretKey);
    const issuerPublicKey = issuerKeypair.publicKey();
    const badgeAsset = new Asset(badgeAssetCode, issuerPublicKey);
    const baseFee = (await server.fetchBaseFee()).toString();
    const sanitizedMemo = sanitizeStellarTextMemo(memo);
    if (sanitizedMemo.truncated) {
      logger.warn({ recipientPublicKey }, "Stellar memo truncated to 28 UTF-8 bytes");
    }
    const safeMemo = sanitizeStellarTextMemo(memo);

    // Step 1 (trustline creation) is performed client-side: the caller must use
    // prepareBadgeTrustlineXdr(), have the recipient sign the returned XDR via
    // WalletConnect, and submit it to Stellar before calling this function.

    // Step 2: Issuer authorizes the recipient's trustline using setTrustLineFlags.
    // AUTHORIZED_FLAG = 1  →  allows the trustline to hold the asset.
    // This is the soulbound gate: without issuer authorization no third party
    // can receive this asset, enforcing non-transferability at the protocol level.
    const issuerAccountForAuth = await server.loadAccount(issuerPublicKey);
    const authFee = await transactionFee(feeOverride, 'badge_authorization');
    const authTx = new TransactionBuilder(issuerAccountForAuth, {
      fee: authFee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.setTrustLineFlags({
          trustor: recipientPublicKey,
          asset: badgeAsset,
          flags: {
            authorized: true,
            authorizedToMaintainLiabilities: false,
          },
        }),
      )
      .setTimeout(30)
      .build();

    authTx.sign(issuerKeypair);
    await server.submitTransaction(authTx);

    // Step 3: Issuer sends 1 unit of the badge asset to the recipient.
    const issuerAccountForPayment = await server.loadAccount(issuerPublicKey);
    const paymentFee = await transactionFee(feeOverride, 'badge_payment');
    const paymentTxBuilder = new TransactionBuilder(issuerAccountForPayment, {
      fee: paymentFee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.payment({
          destination: recipientPublicKey,
          asset: badgeAsset,
          amount: "1",
        }),
      )
      .setTimeout(30);

    if (sanitizedMemo.text) {
      paymentTxBuilder.addMemo(Memo.text(sanitizedMemo.text));
    }

    const paymentTx = paymentTxBuilder.build();
    paymentTx.sign(issuerKeypair);
    const result = await server.submitTransaction(paymentTx);

    return result.hash;
  } catch (err: unknown) {
    logError(err, { context: "Error issuing soulbound badge:" });
    throw translatePaymentError(err, "Failed to issue soulbound badge.");
  }
}

/**
 * Query all soulbound badges held by a Stellar wallet address.
 * Returns badge assets in a format compatible with external Stellar wallets
 * (Lobstr, Solar, etc.) that display custom assets from the account's balances.
 *
 * @param walletAddress Stellar public key to query
 * @param issuerPublicKey Badge issuer public key (to filter only LancePay badges)
 * @returns Array of badge asset entries visible to external wallets
 */
export async function getWalletBadges(
  walletAddress: string,
  issuerPublicKey: string,
): Promise<
  {
    assetCode: string;
    issuer: string;
    balance: string;
    limit: string;
    authorized: boolean;
  }[]
> {
  if (!isValidStellarAddress(walletAddress)) {
    throw new StellarOperationError("invalid_address", "Invalid wallet Stellar address.");
  }

  try {
    const account = await server.loadAccount(walletAddress);

    return account.balances
      .filter(
        (b: any) =>
          b.asset_type !== "native" &&
          b.asset_issuer === issuerPublicKey &&
          parseFloat(b.balance) > 0,
      )
      .map((b: any) => ({
        assetCode: b.asset_code,
        issuer: b.asset_issuer,
        balance: b.balance,
        limit: b.limit,
        // is_authorized reflects whether the issuer has granted the trustline —
        // for soulbound badges this will always be true for legitimately issued badges.
        authorized: b.is_authorized === true,
      }));
  } catch (error) {
    logError(error, { context: "Error fetching wallet badges:" });
    throw toStellarError(
      "network_error",
      "Failed to fetch wallet badges.",
      error,
    );
  }
}

/**
 * Configure a Stellar account as a badge issuer with the flags required for soulbound tokens.
 *
 * Required flags (Stellar AuthFlag):
 *  - AUTH_REQUIRED      : Trustlines to this issuer start unauthorized; issuer must
 *                         explicitly call setTrustLineFlags to allow each recipient.
 *                         This is the key soulbound enforcement: a badge cannot be
 *                         transferred to a new wallet because any new trustline would
 *                         start unauthorized and the issuer would never approve it.
 *  - AUTH_REVOCABLE     : Issuer can deauthorize (revoke) a trustline at any time,
 *                         enabling badge revocation if needed (e.g., misconduct).
 *  - AUTH_CLAWBACK_ENABLED: Issuer can clawback the asset from any holder, providing
 *                         a last-resort recovery mechanism.
 *
 * This function must be called once when setting up the badge issuer account,
 * before any badges are issued.
 *
 * @param issuerSecretKey Issuer account secret key
 * @returns transaction hash
 * @throws StellarError
 */
export async function configureBadgeIssuer(
  issuerSecretKey: string,
  feeOverride?: string,
): Promise<string> {
  try {
    const issuerKeypair = Keypair.fromSecret(issuerSecretKey);
    const issuerAccount = await server.loadAccount(issuerKeypair.publicKey());
    const fee = await transactionFee(feeOverride, 'configure_badge_issuer');

    const transaction = new TransactionBuilder(issuerAccount, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.setOptions({
          setFlags: (1 | 2 | 8) as any,
        }),
      )
      .setTimeout(30)
      .build();

    transaction.sign(issuerKeypair);

    const result = await server.submitTransaction(transaction);
    return result.hash;
  } catch (err: unknown) {
    logError(err, { context: "Error configuring badge issuer:" });
    throw toStellarError(
      "payment_failed",
      "Failed to configure badge issuer account.",
      err,
    );
  }
}

/**
 * Check if a user has a specific badge in their wallet
 * @param publicKey User's Stellar public key
 * @param badgeAssetCode Badge asset code
 * @param issuerPublicKey Badge issuer's public key
 * @returns boolean indicating if the badge is in the wallet
 */
export async function hasBadge(
  publicKey: string,
  badgeAssetCode: string,
  issuerPublicKey: string,
): Promise<boolean> {
  try {
    const account = await server.loadAccount(publicKey);

    const badge = account.balances.find(
      (b: any) =>
        b.asset_type !== "native" &&
        b.asset_code === badgeAssetCode &&
        b.asset_issuer === issuerPublicKey &&
        parseFloat(b.balance) > 0,
    );

    return !!badge;
  } catch (error) {
    logError(error, { context: "Error checking badge ownership:" });
    return false;
  }
}

/**
 * Add a trustline for an asset
 * @param secretKey User's secret key
 * @param assetCode Asset code
 * @param assetIssuer Asset issuer
 * @returns transaction hash
 */
export async function addTrustline(
  secretKey: string,
  assetCode: string,
  assetIssuer: string,
  feeOverride?: string,
): Promise<string> {
  try {
    const keypair = Keypair.fromSecret(secretKey);
    const account = await server.loadAccount(keypair.publicKey());
    const asset = new Asset(assetCode, assetIssuer);
    const fee = await transactionFee(feeOverride, 'add_trustline');

    const transaction = new TransactionBuilder(account, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.changeTrust({
          asset,
          source: keypair.publicKey(),
        }),
      )
      .setTimeout(30)
      .build();

    transaction.sign(keypair);
    const result = await server.submitTransaction(transaction);
    return result.hash;
  } catch (error) {
    logError(error, { context: "Error adding trustline:" });
    throw toStellarError(
      "network_error", // Simplify error type for now
      "Failed to add trustline.",
      error,
    );
  }
}

/**
 * Remove a trustline for an asset
 * @param secretKey User's secret key
 * @param assetCode Asset code
 * @param assetIssuer Asset issuer
 * @returns transaction hash
 */
export async function removeTrustline(
  secretKey: string,
  assetCode: string,
  assetIssuer: string,
  feeOverride?: string,
): Promise<string> {
  try {
    const keypair = Keypair.fromSecret(secretKey);
    const account = await server.loadAccount(keypair.publicKey());
    const asset = new Asset(assetCode, assetIssuer);
    const fee = await transactionFee(feeOverride, 'remove_trustline');

    // To remove a trustline, you set the limit to 0
    const transaction = new TransactionBuilder(account, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.changeTrust({
          asset,
          limit: "0",
          source: keypair.publicKey(),
        }),
      )
      .setTimeout(30)
      .build();

    transaction.sign(keypair);
    const result = await server.submitTransaction(transaction);
    return result.hash;
  } catch (error) {
    logError(error, { context: "Error removing trustline:" });
    throw toStellarError(
      "network_error",
      "Failed to remove trustline.",
      error,
    );
  }
}

export interface StellarTransaction {
  transaction_hash: string;
  type: string;
  created_at: string;
  transaction_successful: boolean;
  from: string;
  to: string;
  amount?: string;
  asset_code?: string;
  asset_type?: string;
  memo?: string;
}

/**
 * Maximum number of records fetchFullTransactionHistory will collect. Acts as
 * a guard so very large accounts cannot exhaust memory in the array variant;
 * the streaming variant is unaffected.
 */
export const MAX_TRANSACTION_HISTORY_RECORDS =
  Number.parseInt(process.env.STELLAR_MAX_TRANSACTION_HISTORY_RECORDS ?? '', 10) ||
  10_000;

/**
 * Fetch full transaction history for a potentially large account using cursor-based pagination.
 * Implemented on top of streamFullTransactionHistory so a single pagination
 * loop exists. Date filtering is inclusive on both bounds: records with
 * created_at >= startDate and <= endDate are returned.
 * @param publicKey Stellar account public key
 * @param startDate Optional inclusive start date filter
 * @param endDate Optional inclusive end date filter
 * @returns List of formatted transactions, capped at MAX_TRANSACTION_HISTORY_RECORDS
 */
export async function fetchFullTransactionHistory(
  publicKey: string,
  startDate?: Date,
  endDate?: Date,
): Promise<StellarTransaction[]> {
  const records: StellarTransaction[] = [];
  try {
    for await (const record of streamFullTransactionHistory(
      publicKey,
      startDate,
      endDate,
    )) {
      if (records.length >= MAX_TRANSACTION_HISTORY_RECORDS) {
        logger.warn(`Transaction history for ${publicKey} exceeded ${MAX_TRANSACTION_HISTORY_RECORDS} records; truncating.`,);
        break;
      }
      records.push(record);
    }
  } catch (error) {
    logError(error, { context: "Error fetching Stellar transaction history:" });
    return [];
  }
  return records;
}

/**
 * Async generator to stream transaction history for memory-efficient processing.
 * @param publicKey Stellar account public key
 * @param startDate Optional start date filter
 * @param endDate Optional end date filter
 */
export async function* streamFullTransactionHistory(
  publicKey: string,
  startDate?: Date,
  endDate?: Date,
): AsyncGenerator<StellarTransaction> {
  try {
    let response = await withHorizonReadRetry(() =>
      server
        .payments()
        .forAccount(publicKey)
        .order("desc")
        .limit(100)
        .call(),
    );

    while (response.records.length > 0) {
      for (const r of response.records as any[]) {
        const date = new Date(r.created_at);

        // If we've passed the end date, skip (since we are desc, they will be later)
        if (endDate && date > endDate) continue;

        // If we've reached before start date, we are done
        if (startDate && date < startDate) return;

        yield {
          transaction_hash: r.transaction_hash,
          type: r.type,
          created_at: r.created_at,
          transaction_successful: r.transaction_successful,
          from: r.from,
          to: r.to,
          amount: r.amount,
          asset_code: r.asset_code,
          asset_type: r.asset_type,
        } as StellarTransaction;
      }

      response = await withHorizonReadRetry(() => response.next());
    }
  } catch (error) {
    logError(error, { context: "Error streaming Stellar transaction history:" });
  }
}

/**
 * Interface for path payment quote
 */
export interface PathPaymentQuote {
  sourceAsset: Asset;
  sourceAmount: string;
  destinationAsset: Asset;
  destinationAmount: string;
  path: Asset[];
}

/** Default tolerance for `sendMax` above the quoted source amount (1%). */
export const DEFAULT_PATH_PAYMENT_SLIPPAGE_BPS = 100;

/** Path records requested per quote (Horizon's maximum page size). */
const STRICT_RECEIVE_PATH_LIMIT = 200;

const BPS_DENOMINATOR = BigInt(10_000);

/**
 * Convert a Stellar decimal amount to stroops so amounts are compared exactly.
 */
function amountToStroops(amount: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!match) {
    throw new StellarOperationError("payment_failed", `Invalid Stellar amount: ${amount}`);
  }
  return BigInt(match[1] + (match[2] ?? "").padEnd(7, "0"));
}

/**
 * Reject a `sendMax` that cannot satisfy the quote, or that leaves more room
 * above it than the slippage tolerance allows.
 */
function assertSendMaxWithinSlippage(
  sendMax: string,
  quotedSourceAmount: string,
  slippageBps: number,
): void {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new StellarOperationError(
      "payment_failed",
      "Slippage tolerance must be a whole number of basis points between 0 and 10000.",
    );
  }

  const max = amountToStroops(sendMax);
  const quoted = amountToStroops(quotedSourceAmount);

  if (max < quoted) {
    throw new StellarOperationError(
      "slippage_exceeded",
      `Maximum send amount ${sendMax} is below the quoted source amount ${quotedSourceAmount}.`,
    );
  }
  if (max * BPS_DENOMINATOR > quoted * (BPS_DENOMINATOR + BigInt(slippageBps))) {
    throw new StellarOperationError(
      "slippage_exceeded",
      `Maximum send amount ${sendMax} exceeds the quoted source amount ${quotedSourceAmount} by more than ${slippageBps} basis points.`,
    );
  }
}

/**
 * Calculate the required send amount for a strict-receive path payment
 * Queries Horizon's strict_receive_paths endpoint and picks the path with the
 * lowest source amount. The network fee is charged per operation, not per hop,
 * so it is the same for every candidate and does not affect the choice; equal
 * amounts are settled in favour of the path with fewer hops.
 * @param sourceAsset The asset to send (e.g., XLM, EURT)
 * @param destinationAsset The asset to receive (e.g., USDC)
 * @param destinationAmount The exact amount to receive
 * @param sourcePublicKey Source account public key
 * @returns Promise<PathPaymentQuote> Quote with required send amount and path
 * @throws StellarError
 */
export async function calculateStrictReceivePath(
  sourceAsset: Asset,
  destinationAsset: Asset,
  destinationAmount: string,
  sourcePublicKey: string,
): Promise<PathPaymentQuote> {
  try {
    // Query Horizon for strict receive paths using source account
    const pathsCallBuilder = server
      .strictReceivePaths(sourcePublicKey, destinationAsset, destinationAmount)
      .limit(STRICT_RECEIVE_PATH_LIMIT);

    const pathsResponse = await withHorizonReadRetry(() => pathsCallBuilder.call());

    // Horizon returns paths from every asset the source account holds, and
    // amounts are only comparable within the asset being sent.
    const candidates = pathsResponse.records.filter((record) =>
      record.source_asset_type === "native"
        ? sourceAsset.isNative()
        : !sourceAsset.isNative() &&
          record.source_asset_code === sourceAsset.getCode() &&
          record.source_asset_issuer === sourceAsset.getIssuer(),
    );

    if (candidates.length === 0) {
      throw new StellarOperationError(
        "payment_failed",
        "No path found for this asset pair. The destination asset may not have sufficient liquidity on the DEX.",
      );
    }

    const bestPath = candidates.reduce((best, candidate) => {
      const bestAmount = amountToStroops(best.source_amount);
      const candidateAmount = amountToStroops(candidate.source_amount);
      if (candidateAmount !== bestAmount) {
        return candidateAmount < bestAmount ? candidate : best;
      }
      return candidate.path.length < best.path.length ? candidate : best;
    });

    return {
      sourceAsset,
      sourceAmount: bestPath.source_amount,
      destinationAsset,
      destinationAmount,
      path: bestPath.path.map((p: any) =>
        p.asset_type === "native"
          ? Asset.native()
          : new Asset(p.asset_code, p.asset_issuer),
      ),
    };
  } catch (error: unknown) {
    logError(error, { context: "Error calculating strict receive path:" });

    if (error instanceof StellarOperationError) {
      throw error;
    }

    throw toStellarError(
      "network_error",
      "Failed to calculate path payment route.",
      error,
    );
  }
}

export interface PathPaymentOptions {
  /** Text memo, e.g. the invoice reference (see sanitizeStellarTextMemo). */
  memo?: string;
  /**
   * Quote to check `sendMax` against. A fresh one is requested from Horizon
   * when omitted.
   */
  quote?: PathPaymentQuote;
  /**
   * How far `sendMax` may exceed the quoted source amount, in basis points.
   * Defaults to DEFAULT_PATH_PAYMENT_SLIPPAGE_BPS.
   */
  slippageBps?: number;
}

/**
 * Send a path payment with strict receive
 * Allows paying with one asset (e.g., XLM, EURT) while recipient receives exact amount in another asset (e.g., USDC)
 * @param fromSecretKey Sender's secret key
 * @param toPublicKey Recipient's public key
 * @param sendAsset Asset to send
 * @param sendMax Maximum amount willing to send
 * @param destAsset Asset recipient will receive
 * @param destAmount Exact amount recipient will receive
 * @param path Optional array of assets to use as conversion path; defaults to
 *   the quoted path
 * @param options Optional memo, quote and slippage tolerance
 * @returns transaction hash
 * @throws StellarOperationError with type "slippage_exceeded" when sendMax is
 *   below the quoted source amount or above it by more than the tolerance
 */
export async function sendPathPayment(
  fromSecretKey: string,
  toPublicKey: string,
  sendAsset: Asset,
  sendMax: string,
  destAsset: Asset,
  destAmount: string,
  path?: Asset[],
  feeOverride?: string,
  options: PathPaymentOptions = {},
): Promise<string> {
  const dest = validateDestination(toPublicKey);

  try {
    const senderKeypair = Keypair.fromSecret(fromSecretKey);

    const quote =
      options.quote ??
      (await calculateStrictReceivePath(
        sendAsset,
        destAsset,
        destAmount,
        senderKeypair.publicKey(),
      ));
    if (
      !quote.sourceAsset.equals(sendAsset) ||
      !quote.destinationAsset.equals(destAsset) ||
      amountToStroops(quote.destinationAmount) !== amountToStroops(destAmount)
    ) {
      throw new StellarOperationError(
        "payment_failed",
        "The supplied quote does not match this path payment.",
      );
    }
    assertSendMaxWithinSlippage(
      sendMax,
      quote.sourceAmount,
      options.slippageBps ?? DEFAULT_PATH_PAYMENT_SLIPPAGE_BPS,
    );

    const account = await server.loadAccount(senderKeypair.publicKey());
    const fee = await transactionFee(feeOverride, 'path_payment');

    const builder = new TransactionBuilder(account, {
      fee,
      networkPassphrase: STELLAR_NETWORK,
    })
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset,
          sendMax,
          destination: dest.baseAccount,
          destAsset,
          destAmount,
          path: path ?? quote.path,
        }),
      )
      .setTimeout(30);

    const sanitizedMemo = sanitizeStellarTextMemo(options.memo);
    if (sanitizedMemo.truncated) {
      logger.warn({ toPublicKey }, "Stellar memo truncated to 28 UTF-8 bytes");
    }
    applyDestinationMemo(builder, dest, sanitizedMemo.text);

    const transaction = builder.build();

    transaction.sign(senderKeypair);

    const txResult = await server.submitTransaction(transaction);

    return txResult.hash;
  } catch (err: unknown) {
    logError(err, { context: "Error sending path payment:" });
    throw translatePaymentError(err, "Failed to send path payment.");
  }
}

export const sendStellarPayment = sendUSDCPayment;

/**
 * Result codes extracted from a Horizon submission error, following the same
 * shape used in lib/stellar-funding.ts.
 */
function extractResultCodes(e: unknown): {
  tx?: string;
  ops?: string[];
  status?: number;
} {
  const err = e as StellarErrorResponse & {
    response?: { status?: number };
  };
  return {
    status: err?.response?.status,
    tx: err?.response?.data?.extras?.result_codes?.transaction,
    ops: err?.response?.data?.extras?.result_codes?.operations,
  };
}

/**
 * Whether a Horizon submission error is a sequence-number collision that is
 * safe to retry against a freshly loaded account sequence.
 */
function isSequenceCollisionError(e: unknown): boolean {
  return extractResultCodes(e).tx === "tx_bad_seq";
}

export const MULTISIG_BROADCAST_MAX_SEQUENCE_RETRIES = 3;
export const MULTISIG_RETRY_BASE_DELAY_MS = 250;

export interface MultisigRetryOptions {
  baseDelayMs?: number;
}

function resolveMultisigBaseDelayMs(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const envRaw = process.env.STELLAR_MULTISIG_RETRY_BASE_DELAY_MS;
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return MULTISIG_RETRY_BASE_DELAY_MS;
}

/**
 * Exponential backoff with full jitter: random integer in [0, baseDelayMs * 2^(attempt - 1)].
 */
export function computeBackoffWithFullJitterMs(attempt: number, baseDelayMs: number): number {
  const cap = baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.floor(Math.random() * (cap + 1));
}

const multisigSourceQueues = new Map<string, Promise<unknown>>();

function serializeForSourceAccount<T>(sourcePublicKey: string, fn: () => Promise<T>): Promise<T> {
  const previous = multisigSourceQueues.get(sourcePublicKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  const tail = next.catch(() => undefined).finally(() => {
    if (multisigSourceQueues.get(sourcePublicKey) === tail) {
      multisigSourceQueues.delete(sourcePublicKey);
    }
  });
  multisigSourceQueues.set(sourcePublicKey, tail);
  return next;
}

/**
 * Submit an already-approved multisig USDC payment, retrying with a freshly
 * loaded account sequence when Horizon reports a sequence-number collision
 * (tx_bad_seq) - e.g. another transaction from the same source account
 * landed between building and submitting this one.
 *
 * Retries are capped at MULTISIG_BROADCAST_MAX_SEQUENCE_RETRIES so sustained
 * contention fails loudly instead of looping forever. A submission timeout
 * never triggers a rebuild-and-resubmit: the in-flight hash is reconciled
 * against Horizon and reported as `pending_confirmation` when unresolved.
 *
 * @returns StellarPaymentResult — `confirmed` or `pending_confirmation`
 * @throws StellarOperationError on invalid destination or after retries are exhausted
 */
export async function submitMultisigPaymentWithRetry(
  source: string | TransactionSigner,
  destinationAddress: string,
  amount: string,
  memo?: string,
  maxRetries: number = MULTISIG_BROADCAST_MAX_SEQUENCE_RETRIES,
  feeOverride?: string,
  retryOptions?: MultisigRetryOptions,
): Promise<StellarPaymentResult> {
  const dest = validateDestination(destinationAddress);

  // Accepts either a raw secret key (legacy callers) or a TransactionSigner
  // (e.g. a KMS-backed signer for collective wallets) so key material does
  // not have to enter the process for every proposal execution.
  const sourceKeypair = typeof source === 'string' ? Keypair.fromSecret(source) : source;
  const sanitizedMemo = sanitizeStellarTextMemo(memo);
  if (sanitizedMemo.truncated) {
    logger.warn({ destinationAddress }, "Stellar memo truncated to 28 UTF-8 bytes");
  }

  const baseDelayMs = resolveMultisigBaseDelayMs(retryOptions?.baseDelayMs);

  return serializeForSourceAccount(sourceKeypair.publicKey(), async () => {
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        // Reload the account on every attempt so a retry always builds against
        // the current on-chain sequence number rather than a stale one.
        const account = await server.loadAccount(sourceKeypair.publicKey());
        const fee = await transactionFee(feeOverride, 'multisig_payment');

        const builder = new TransactionBuilder(account, {
          fee,
          networkPassphrase: STELLAR_NETWORK,
        })
          .addOperation(
            Operation.payment({
              destination: dest.baseAccount,
              asset: USDC_ASSET,
              amount,
            }),
          )
          .setTimeout(30);

        applyDestinationMemo(builder, dest, sanitizedMemo.text);

        const transaction = builder.build();
        transaction.sign(sourceKeypair as Keypair);

        return await submitAndConfirm(transaction);
      } catch (err: unknown) {
        lastError = err;

        if (attempt < maxRetries && isSequenceCollisionError(err)) {
          const delayMs = computeBackoffWithFullJitterMs(attempt, baseDelayMs);
          logger.warn({
            attempt,
            maxRetries,
            delayMs,
          }, "Multisig broadcast sequence collision, retrying");
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        break;
      }
    }

    logger.error({ detail: lastError }, "Error broadcasting multisig payment:");

    throw translatePaymentError(
      lastError,
      isSequenceCollisionError(lastError)
        ? "Sequence-number collision persisted after retrying; try broadcasting again."
        : "Failed to broadcast multisig payment.",
    );
  });
}
