import { describe, it, expect } from "vitest";
import { diceCoefficient } from "./text-similarity";

describe("diceCoefficient", () => {
  it("returns 1 for identical strings", () => {
    expect(diceCoefficient("hello", "hello")).toBe(1);
  });

  it("is case- and whitespace-insensitive", () => {
    expect(diceCoefficient("  Hello  ", "hello")).toBe(1);
  });

  it("treats two blank strings as identical", () => {
    expect(diceCoefficient("", "  ")).toBe(1);
  });

  it("returns 0 when only one side is blank", () => {
    expect(diceCoefficient("hello", "")).toBe(0);
  });

  it("returns 0 for completely disjoint strings", () => {
    expect(diceCoefficient("abc", "xyz")).toBe(0);
  });

  it("scores a near-match higher than a non-match", () => {
    const near = diceCoefficient("John Smith", "Jon Smith");
    const far = diceCoefficient("John Smith", "Alice Jones");
    expect(near).toBeGreaterThan(far);
    expect(near).toBeGreaterThan(0.5);
  });

  it("is symmetric", () => {
    expect(diceCoefficient("abc", "abd")).toBe(diceCoefficient("abd", "abc"));
  });

  it("handles single-character strings without crashing", () => {
    expect(diceCoefficient("a", "a")).toBe(1);
    expect(diceCoefficient("a", "b")).toBe(0);
  });
});
