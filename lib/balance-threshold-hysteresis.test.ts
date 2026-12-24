import { describe, it, expect } from "vitest";
import {
  evaluateThresholdAlert,
  type ThresholdAlertState,
} from "./balance-threshold-hysteresis";

const HOUR = 60 * 60 * 1000;

function state(
  overrides: Partial<ThresholdAlertState> = {},
): ThresholdAlertState {
  return {
    direction: "below",
    threshold: 100,
    armed: true,
    lastTriggeredAt: null,
    ...overrides,
  };
}

describe("evaluateThresholdAlert", () => {
  it("fires once when the balance first crosses below the threshold", () => {
    const result = evaluateThresholdAlert(state(), 50, Date.now(), 0.05, HOUR);
    expect(result.kind).toBe("fire");
    if (result.kind === "fire") {
      expect(result.message).toContain("50");
      expect(result.message).toContain("100");
    }
  });

  it("does nothing when the balance has not crossed", () => {
    const result = evaluateThresholdAlert(state(), 150, Date.now(), 0.05, HOUR);
    expect(result.kind).toBe("none");
  });

  it("does not re-fire while still disarmed and not yet recovered past the margin", () => {
    const result = evaluateThresholdAlert(
      state({ armed: false }),
      99, // below threshold but not past the 5% recovery margin (105)
      Date.now(),
      0.05,
      HOUR,
    );
    expect(result.kind).toBe("none");
  });

  it("re-arms once the balance recovers past the hysteresis margin", () => {
    const result = evaluateThresholdAlert(
      state({ armed: false }),
      106, // past 100 + 5% = 105
      Date.now(),
      0.05,
      HOUR,
    );
    expect(result.kind).toBe("rearm");
  });

  it("does not re-arm at exactly the bare threshold, only past the margin", () => {
    const result = evaluateThresholdAlert(
      state({ armed: false }),
      101,
      Date.now(),
      0.05,
      HOUR,
    );
    expect(result.kind).toBe("none");
  });

  it("enforces a minimum interval between firings even if re-armed and crossed again", () => {
    const now = Date.now();
    const result = evaluateThresholdAlert(
      state({ lastTriggeredAt: new Date(now - 10 * 60 * 1000) }), // fired 10 min ago
      50,
      now,
      0.05,
      HOUR, // 1 hour cooldown
    );
    expect(result.kind).toBe("none");
  });

  it("fires again once the cooldown interval has elapsed", () => {
    const now = Date.now();
    const result = evaluateThresholdAlert(
      state({ lastTriggeredAt: new Date(now - 2 * HOUR) }),
      50,
      now,
      0.05,
      HOUR,
    );
    expect(result.kind).toBe("fire");
  });

  it('works symmetrically for the "above" direction', () => {
    const above = state({ direction: "above", threshold: 1000 });
    expect(
      evaluateThresholdAlert(above, 1200, Date.now(), 0.05, HOUR).kind,
    ).toBe("fire");
    expect(
      evaluateThresholdAlert(above, 800, Date.now(), 0.05, HOUR).kind,
    ).toBe("none");

    const disarmedAbove = state({
      direction: "above",
      threshold: 1000,
      armed: false,
    });
    expect(
      evaluateThresholdAlert(disarmedAbove, 1010, Date.now(), 0.05, HOUR).kind,
    ).toBe("none");
    expect(
      evaluateThresholdAlert(disarmedAbove, 940, Date.now(), 0.05, HOUR).kind,
    ).toBe("rearm");
  });

  it("oscillation around the bare threshold does not cause repeated fires", () => {
    // Simulates the exact scenario the issue describes: balance jitters
    // right at the threshold. After the first fire, it stays disarmed
    // until it clears the recovery margin, however many times it
    // oscillates across the bare threshold in between.
    let s = state();
    const now = Date.now();

    const first = evaluateThresholdAlert(s, 99, now, 0.05, HOUR);
    expect(first.kind).toBe("fire");
    s = { ...s, armed: false, lastTriggeredAt: new Date(now) };

    // Jitters back and forth across 100 — none of these should fire or re-arm.
    for (const balance of [101, 99, 102, 98, 103]) {
      const result = evaluateThresholdAlert(s, balance, now + 1000, 0.05, HOUR);
      expect(result.kind).not.toBe("fire");
    }
  });
});
