import { describe, it, expect } from "vitest";
import {
  getKycSlaDeadline,
  getTimeRemainingMs,
  getRetentionPeriodMs,
  getRetentionExpiry,
  isRetentionExpired,
  resolveKycTier,
  getKycTierLimits,
  KYC_TIER_LIMITS,
  KYC_RETENTION_PERIODS_MS,
} from "./kyc-config";

describe("getKycSlaDeadline / getTimeRemainingMs", () => {
  it("computes a deadline relative to submission time", () => {
    const submittedAt = new Date("2026-01-01T00:00:00Z");
    expect(getKycSlaDeadline(submittedAt)).toBeGreaterThan(
      submittedAt.getTime(),
    );
  });

  it("returns a negative remaining time once past the SLA window", () => {
    const submittedAt = new Date("2000-01-01T00:00:00Z");
    expect(getTimeRemainingMs(submittedAt)).toBeLessThan(0);
  });
});

describe("KYC document retention", () => {
  it("gives government ID document types the longest retention", () => {
    expect(getRetentionPeriodMs("passport")).toBeGreaterThan(
      getRetentionPeriodMs("selfie"),
    );
    expect(getRetentionPeriodMs("national_id")).toBe(
      KYC_RETENTION_PERIODS_MS.national_id,
    );
  });

  it("falls back to the default period for an unrecognized document type", () => {
    expect(getRetentionPeriodMs("some_unknown_type")).toBe(
      KYC_RETENTION_PERIODS_MS.default,
    );
  });

  it("computes expiry as createdAt + the retention period", () => {
    const createdAt = new Date("2020-01-01T00:00:00Z");
    expect(getRetentionExpiry(createdAt, "selfie")).toBe(
      createdAt.getTime() + getRetentionPeriodMs("selfie"),
    );
  });

  it("treats a document past its retention period as expired", () => {
    const longExpired = new Date("2000-01-01T00:00:00Z");
    expect(
      isRetentionExpired({ createdAt: longExpired, documentType: "selfie" }),
    ).toBe(true);
  });

  it("treats a freshly uploaded document as not expired", () => {
    expect(
      isRetentionExpired({ createdAt: new Date(), documentType: "passport" }),
    ).toBe(false);
  });

  it("never expires a document under an active legal hold, regardless of age", () => {
    const longExpired = new Date("2000-01-01T00:00:00Z");
    expect(
      isRetentionExpired({
        createdAt: longExpired,
        documentType: "selfie",
        legalHold: true,
      }),
    ).toBe(false);
  });
});

describe("KYC tier limits", () => {
  it("gives unverified users zero withdrawal headroom", () => {
    expect(getKycTierLimits("unverified")).toEqual(KYC_TIER_LIMITS.unverified);
    expect(getKycTierLimits("unverified").maxPerTransactionUsdc).toBe(0);
    expect(getKycTierLimits("unverified").maxPerDayUsdc).toBe(0);
  });

  it("gives the enhanced tier strictly higher limits than basic", () => {
    expect(getKycTierLimits("enhanced").maxPerTransactionUsdc).toBeGreaterThan(
      getKycTierLimits("basic").maxPerTransactionUsdc,
    );
    expect(getKycTierLimits("enhanced").maxPerDayUsdc).toBeGreaterThan(
      getKycTierLimits("basic").maxPerDayUsdc,
    );
  });

  it("resolves an approved application by its level", () => {
    expect(resolveKycTier({ status: "approved", level: "enhanced" })).toBe(
      "enhanced",
    );
    expect(resolveKycTier({ status: "approved", level: "basic" })).toBe(
      "basic",
    );
  });

  it("resolves a missing, pending or rejected application to unverified", () => {
    expect(resolveKycTier(null)).toBe("unverified");
    expect(resolveKycTier(undefined)).toBe("unverified");
    expect(resolveKycTier({ status: "pending", level: "enhanced" })).toBe(
      "unverified",
    );
    expect(resolveKycTier({ status: "rejected", level: "basic" })).toBe(
      "unverified",
    );
  });

  it("treats an unrecognized approved level as basic, not a crash", () => {
    expect(
      resolveKycTier({ status: "approved", level: "something-else" }),
    ).toBe("basic");
  });
});
