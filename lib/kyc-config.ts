/**
 * KYC Review SLA Configuration
 *
 * Defines SLA windows and constants for KYC application reviews.
 * These values determine how urgent a pending KYC application is
 * based on time elapsed since submission.
 */

import { envNumber } from "./env";

/**
 * SLA window for KYC application review (in milliseconds).
 * Applications are considered urgent based on proximity to this deadline.
 * Default: 5 days (5 * 24 * 60 * 60 * 1000 = 432,000,000 ms)
 *
 * Can be overridden via KYC_REVIEW_SLA_WINDOW_MS environment variable —
 * must be a positive integer count of milliseconds (e.g. "432000000").
 * Invalid values fall back to the default with a logged warning.
 */
export const KYC_REVIEW_SLA_WINDOW_MS = envNumber(
  "KYC_REVIEW_SLA_WINDOW_MS",
  5 * 24 * 60 * 60 * 1000,
  { integer: true },
);

/**
 * Pending status value for KYC applications.
 * Matches the Prisma schema default.
 */
export const KYC_STATUS_PENDING = "pending";

/**
 * Calculates the SLA deadline (in milliseconds) for a given submission timestamp.
 * @param submittedAt - The submission timestamp
 * @returns The absolute deadline timestamp in milliseconds
 */
export function getKycSlaDeadline(submittedAt: Date): number {
  return submittedAt.getTime() + KYC_REVIEW_SLA_WINDOW_MS;
}

/**
 * Calculates time remaining until SLA breach for a given submission timestamp.
 * Negative values indicate the application has already breached the SLA.
 *
 * @param submittedAt - The submission timestamp
 * @param now - Current timestamp (defaults to Date.now())
 * @returns Time remaining in milliseconds (can be negative)
 */
export function getTimeRemainingMs(
  submittedAt: Date,
  now: number = Date.now(),
): number {
  const deadline = getKycSlaDeadline(submittedAt);
  return deadline - now;
}

/**
 * KYC document retention
 *
 * Retention periods for uploaded `KycDocument` rows, in milliseconds, keyed
 * by `documentType`. Government-issued ID and proof-of-address documents are
 * kept the longest to satisfy typical AML/KYC recordkeeping expectations;
 * anything else (e.g. a liveness selfie) falls back to `default`.
 *
 * Each can be overridden via `KYC_RETENTION_<TYPE>_DAYS` (uppercased,
 * non-alphanumeric runs replaced with `_`), and the fallback via
 * `KYC_RETENTION_DEFAULT_DAYS`. Invalid overrides fall back to the default
 * with a logged warning (via `envNumber`).
 */
const DAY_MS = 24 * 60 * 60 * 1000;

const BASE_RETENTION_DAYS: Record<string, number> = {
  passport: 365 * 7,
  national_id: 365 * 7,
  drivers_license: 365 * 7,
  proof_of_address: 365 * 5,
  bank_statement: 365 * 5,
  selfie: 365 * 2,
  default: 365 * 5,
};

function retentionEnvKey(documentType: string): string {
  return `KYC_RETENTION_${documentType.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_DAYS`;
}

export const KYC_RETENTION_PERIODS_MS: Record<string, number> =
  Object.fromEntries(
    Object.entries(BASE_RETENTION_DAYS).map(([documentType, defaultDays]) => [
      documentType,
      envNumber(retentionEnvKey(documentType), defaultDays, { integer: true }) *
        DAY_MS,
    ]),
  );

/** Retention period for a document type, falling back to `default` when unrecognized. */
export function getRetentionPeriodMs(documentType: string): number {
  return (
    KYC_RETENTION_PERIODS_MS[documentType] ?? KYC_RETENTION_PERIODS_MS.default
  );
}

/** Absolute retention expiry (ms epoch) for a document uploaded at `createdAt`. */
export function getRetentionExpiry(
  createdAt: Date,
  documentType: string,
): number {
  return createdAt.getTime() + getRetentionPeriodMs(documentType);
}

/**
 * Whether a document is past its retention expiry and eligible for
 * deletion/archival. A document under an active legal hold is never
 * eligible, regardless of age.
 */
export function isRetentionExpired(
  document: { createdAt: Date; documentType: string; legalHold?: boolean },
  now: number = Date.now(),
): boolean {
  if (document.legalHold) return false;
  return getRetentionExpiry(document.createdAt, document.documentType) <= now;
}

/**
 * KYC tier limits
 *
 * Withdrawal limits that scale with KYC verification level, kept here (the
 * single source of truth for KYC-derived config) so the frontend and backend
 * can read the exact same values instead of the UI hardcoding its own copy
 * that can drift from server-enforced limits. `unverified` applies to users
 * with no approved `KycApplication` at all.
 *
 * Overridable per level via `KYC_TIER_LIMIT_<LEVEL>_PER_TX_USDC` /
 * `KYC_TIER_LIMIT_<LEVEL>_PER_DAY_USDC`.
 */
export type KycTierLevel = "unverified" | "basic" | "enhanced";

export interface KycTierLimits {
  maxPerTransactionUsdc: number;
  maxPerDayUsdc: number;
}

const BASE_TIER_LIMITS: Record<KycTierLevel, KycTierLimits> = {
  unverified: { maxPerTransactionUsdc: 0, maxPerDayUsdc: 0 },
  basic: { maxPerTransactionUsdc: 1_000, maxPerDayUsdc: 2_000 },
  enhanced: { maxPerTransactionUsdc: 10_000, maxPerDayUsdc: 50_000 },
};

function tierLimitEnvKey(
  level: KycTierLevel,
  kind: "PER_TX" | "PER_DAY",
): string {
  return `KYC_TIER_LIMIT_${level.toUpperCase()}_${kind}_USDC`;
}

export const KYC_TIER_LIMITS: Record<KycTierLevel, KycTierLimits> =
  Object.fromEntries(
    (Object.keys(BASE_TIER_LIMITS) as KycTierLevel[]).map((level) => [
      level,
      {
        maxPerTransactionUsdc: envNumber(
          tierLimitEnvKey(level, "PER_TX"),
          BASE_TIER_LIMITS[level].maxPerTransactionUsdc,
          { integer: false, allowZero: true },
        ),
        maxPerDayUsdc: envNumber(
          tierLimitEnvKey(level, "PER_DAY"),
          BASE_TIER_LIMITS[level].maxPerDayUsdc,
          { integer: false, allowZero: true },
        ),
      },
    ]),
  ) as Record<KycTierLevel, KycTierLimits>;

/** Resolves a KYC application's level/status to the tier used for limits. */
export function resolveKycTier(
  kycApplication: { status: string; level: string } | null | undefined,
): KycTierLevel {
  if (!kycApplication || kycApplication.status !== "approved")
    return "unverified";
  return kycApplication.level === "enhanced" ? "enhanced" : "basic";
}

/** Limits for a resolved tier level. */
export function getKycTierLimits(tier: KycTierLevel): KycTierLimits {
  return KYC_TIER_LIMITS[tier];
}
