import { describe, it, expect } from "vitest";
import { evaluateAuditReport } from "../../scripts/check-npm-audit.mjs";

describe("evaluateAuditReport", () => {
  const sampleReport = {
    vulnerabilities: {
      "some-high-pkg": {
        severity: "high",
        via: [
          {
            source: 1099999,
            name: "some-high-pkg",
            severity: "high",
            title: "Prototype pollution",
            url: "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz",
          },
        ],
      },
      "some-moderate-pkg": {
        severity: "moderate",
        via: [
          {
            source: 1088888,
            name: "some-moderate-pkg",
            severity: "moderate",
            title: "Moderate issue",
            url: "https://github.com/advisories/GHSA-1111-2222-3333",
          },
        ],
      },
    },
  };

  it("passes when only moderate/low advisories exist", () => {
    const res = evaluateAuditReport({
      vulnerabilities: {
        "some-moderate-pkg": sampleReport.vulnerabilities["some-moderate-pkg"],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.unallowlisted).toHaveLength(0);
  });

  it("fails on unallowlisted high/critical advisories", () => {
    const res = evaluateAuditReport(sampleReport, []);

    expect(res.ok).toBe(false);
    expect(res.unallowlisted).toHaveLength(1);
    expect(res.unallowlisted[0].id).toBe("1099999");
  });

  it("passes when a high advisory is allowlisted with a future expiry", () => {
    const res = evaluateAuditReport(
      sampleReport,
      [
        {
          id: "1099999",
          package: "some-high-pkg",
          severity: "high",
          expiresAt: "2099-01-01",
          reason: "Transitive dependency awaiting upstream release",
        },
      ],
      new Date("2026-01-01"),
    );

    expect(res.ok).toBe(true);
    expect(res.allowed).toHaveLength(1);
  });

  it("fails when an allowlist entry has expired", () => {
    const res = evaluateAuditReport(
      sampleReport,
      [
        {
          id: "1099999",
          package: "some-high-pkg",
          severity: "high",
          expiresAt: "2025-01-01",
          reason: "Expired waiver",
        },
      ],
      new Date("2026-01-01"),
    );

    expect(res.ok).toBe(false);
    expect(res.expired).toHaveLength(1);
  });
});
