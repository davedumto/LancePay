import { describe, it, expect } from "vitest";
import { isResubmissionCapExceeded } from "./kyc-resubmission";

describe("isResubmissionCapExceeded", () => {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  it("is not exceeded with no prior submissions", () => {
    expect(isResubmissionCapExceeded([], now, 3, 30 * day)).toBe(false);
  });

  it("is not exceeded when under the max within the period", () => {
    const timestamps = [new Date(now - day), new Date(now - 2 * day)];
    expect(isResubmissionCapExceeded(timestamps, now, 3, 30 * day)).toBe(false);
  });

  it("is exceeded once the count within the period reaches max", () => {
    const timestamps = [
      new Date(now - day),
      new Date(now - 2 * day),
      new Date(now - 3 * day),
    ];
    expect(isResubmissionCapExceeded(timestamps, now, 3, 30 * day)).toBe(true);
  });

  it("ignores submissions outside the trailing period", () => {
    const timestamps = [
      new Date(now - 40 * day),
      new Date(now - 35 * day),
      new Date(now - 31 * day),
    ];
    expect(isResubmissionCapExceeded(timestamps, now, 3, 30 * day)).toBe(false);
  });

  it("counts only the in-window subset when mixed with out-of-window ones", () => {
    const timestamps = [
      new Date(now - 40 * day),
      new Date(now - day),
      new Date(now - 2 * day),
    ];
    expect(isResubmissionCapExceeded(timestamps, now, 2, 30 * day)).toBe(true);
  });
});
