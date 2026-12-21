import { describe, it, expect } from "vitest";
import {
  scoreCandidate,
  rankMatchSuggestions,
} from "./reconciliation-match-suggestions";

function tx(overrides: Partial<Parameters<typeof scoreCandidate>[0]> = {}) {
  return {
    id: "tx-1",
    amount: 100,
    createdAt: new Date("2026-06-01T00:00:00Z"),
    externalId: "wd_abc123",
    txHash: null,
    invoiceId: null,
    ...overrides,
  };
}

function line(overrides: Partial<Parameters<typeof scoreCandidate>[1]> = {}) {
  return {
    id: "line-1",
    amount: 100,
    transactionDate: new Date("2026-06-01T00:00:00Z"),
    reference: null,
    description: null,
    ...overrides,
  };
}

describe("scoreCandidate", () => {
  it("gives a perfect score to an exact amount/date/reference match", () => {
    const result = scoreCandidate(tx(), line({ reference: "wd_abc123" }));
    expect(result.score).toBeCloseTo(1, 5);
    expect(result.amountDiff).toBe(0);
    expect(result.daysApart).toBe(0);
  });

  it("scores lower as the amount diverges", () => {
    const close = scoreCandidate(tx(), line({ amount: 101 }));
    const far = scoreCandidate(tx(), line({ amount: 500 }));
    expect(close.score).toBeGreaterThan(far.score);
    expect(far.amountScore).toBe(0);
  });

  it("scores lower as the date diverges", () => {
    const close = scoreCandidate(
      tx(),
      line({ transactionDate: new Date("2026-06-02T00:00:00Z") }),
    );
    const far = scoreCandidate(
      tx(),
      line({ transactionDate: new Date("2026-07-01T00:00:00Z") }),
    );
    expect(close.score).toBeGreaterThan(far.score);
    expect(far.dateScore).toBe(0);
  });

  it("gives zero reference score when neither side has any text to compare", () => {
    const result = scoreCandidate(tx({ externalId: null }), line());
    expect(result.referenceScore).toBe(0);
  });

  it("picks the best match among several reference fields", () => {
    const result = scoreCandidate(
      tx({ externalId: "wd_abc123", invoiceId: "inv-999" }),
      line({ description: "Transfer ref inv-999" }),
    );
    expect(result.referenceScore).toBeGreaterThan(0);
  });

  it("accepts Decimal-like objects with toNumber()", () => {
    const decimalLike = { toNumber: () => 100 };
    const result = scoreCandidate(
      tx({ amount: decimalLike as any }),
      line({ amount: 100 }),
    );
    expect(result.amountDiff).toBe(0);
  });
});

describe("rankMatchSuggestions", () => {
  it("sorts candidates highest score first", () => {
    const candidates = [
      line({ id: "bad", amount: 9999 }),
      line({ id: "good", amount: 100, reference: "wd_abc123" }),
      line({ id: "medium", amount: 105 }),
    ];
    const ranked = rankMatchSuggestions(tx(), candidates);
    expect(ranked[0].bankStatementLineId).toBe("good");
    expect(ranked.map((r) => r.score)).toEqual(
      [...ranked.map((r) => r.score)].sort((a, b) => b - a),
    );
  });

  it("caps results to topN", () => {
    const candidates = Array.from({ length: 10 }, (_, i) =>
      line({ id: `l${i}`, amount: 100 + i }),
    );
    const ranked = rankMatchSuggestions(tx(), candidates, 3);
    expect(ranked).toHaveLength(3);
  });

  it("breaks ties deterministically by amount diff then date gap", () => {
    const a = line({
      id: "a",
      amount: 100,
      transactionDate: new Date("2026-06-05T00:00:00Z"),
    });
    const b = line({
      id: "b",
      amount: 100,
      transactionDate: new Date("2026-06-01T00:00:00Z"),
    });
    const ranked = rankMatchSuggestions(tx(), [a, b]);
    expect(ranked[0].bankStatementLineId).toBe("b");
  });

  it("returns an empty list for no candidates", () => {
    expect(rankMatchSuggestions(tx(), [])).toEqual([]);
  });
});
