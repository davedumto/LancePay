import { describe, it, expect } from "vitest";
import { shouldRouteDepositToReview } from "./virtual-account-lifecycle";

describe("shouldRouteDepositToReview", () => {
  it("does not flag a deposit on an active account", () => {
    expect(shouldRouteDepositToReview("active")).toBe(false);
  });

  it("flags a deposit on a closed account", () => {
    expect(shouldRouteDepositToReview("closed")).toBe(true);
  });

  it("flags a deposit on any other non-active status", () => {
    expect(shouldRouteDepositToReview("suspended")).toBe(true);
  });
});
