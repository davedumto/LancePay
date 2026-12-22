import { envNumber } from "./env";

/**
 * How far past the threshold (as a fraction of the threshold's magnitude)
 * the balance must recover before an alert re-arms. Without this, a
 * balance sitting right at the threshold would fire on every evaluation
 * tick as it jitters a cent either side of the line.
 */
export const HYSTERESIS_MARGIN_RATIO = envNumber(
  "BALANCE_ALERT_HYSTERESIS_MARGIN_RATIO",
  0.05,
  {
    allowZero: true,
  },
);

/** Minimum time between two firings of the same alert, regardless of re-crossings. */
export const MIN_ALERT_INTERVAL_MS = envNumber(
  "BALANCE_ALERT_MIN_INTERVAL_MS",
  60 * 60 * 1000,
  { integer: true },
);

export type ThresholdDirection = "below" | "above";

export interface ThresholdAlertState {
  direction: ThresholdDirection;
  threshold: number;
  /** True when the alert is ready to fire on the next crossing. */
  armed: boolean;
  lastTriggeredAt: Date | null;
}

export type ThresholdAlertAction =
  { kind: "none" } | { kind: "rearm" } | { kind: "fire"; message: string };

function isCrossed(
  direction: ThresholdDirection,
  balance: number,
  threshold: number,
): boolean {
  return direction === "below" ? balance < threshold : balance > threshold;
}

function hasRecovered(
  direction: ThresholdDirection,
  balance: number,
  threshold: number,
  marginRatio: number,
): boolean {
  const margin = Math.abs(threshold) * marginRatio;
  return direction === "below"
    ? balance >= threshold + margin
    : balance <= threshold - margin;
}

/**
 * Decides what should happen to one alert given the current balance: fire
 * (with a human-readable message carrying the balance and threshold),
 * re-arm after recovering past the hysteresis margin, or do nothing.
 *
 * - Fires only when armed, the threshold is currently crossed, and at
 *   least `minIntervalMs` has passed since it last fired (the cooldown).
 * - Re-arms only once the balance has recovered past the margin — not the
 *   instant it's back on the safe side of the bare threshold.
 */
export function evaluateThresholdAlert(
  state: ThresholdAlertState,
  balance: number,
  now: number = Date.now(),
  marginRatio: number = HYSTERESIS_MARGIN_RATIO,
  minIntervalMs: number = MIN_ALERT_INTERVAL_MS,
): ThresholdAlertAction {
  const { direction, threshold, armed, lastTriggeredAt } = state;
  const crossed = isCrossed(direction, balance, threshold);

  if (!armed) {
    if (hasRecovered(direction, balance, threshold, marginRatio)) {
      return { kind: "rearm" };
    }
    return { kind: "none" };
  }

  if (!crossed) return { kind: "none" };

  const cooledDown =
    !lastTriggeredAt || now - lastTriggeredAt.getTime() >= minIntervalMs;
  if (!cooledDown) return { kind: "none" };

  const comparator = direction === "below" ? "fell below" : "rose above";
  return {
    kind: "fire",
    message: `Balance ${balance} ${comparator} the ${direction} threshold of ${threshold}`,
  };
}
