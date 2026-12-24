import { describe, it, expect } from "vitest";
import {
  findDuplicateContactPairs,
  mergeNotes,
  DUPLICATE_NAME_THRESHOLD,
} from "./contact-merge";

function c(id: string, name: string, email = `${id}@example.com`) {
  return { id, name, email };
}

describe("findDuplicateContactPairs", () => {
  it("flags two near-identical names as a duplicate pair", () => {
    const pairs = findDuplicateContactPairs([
      c("a", "Jon Smith"),
      c("b", "John Smith"),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].score).toBeGreaterThanOrEqual(DUPLICATE_NAME_THRESHOLD);
  });

  it("does not flag clearly different names", () => {
    const pairs = findDuplicateContactPairs([
      c("a", "Alice Jones"),
      c("b", "Bob Zane"),
    ]);
    expect(pairs).toHaveLength(0);
  });

  it("sorts multiple pairs by score descending", () => {
    const pairs = findDuplicateContactPairs([
      c("a", "Jonathan Doe"),
      c("b", "Jonathan Dove"),
      c("c", "Jon Doe"),
    ]);
    for (let i = 1; i < pairs.length; i++) {
      expect(pairs[i - 1].score).toBeGreaterThanOrEqual(pairs[i].score);
    }
  });

  it("returns no pairs for fewer than two contacts", () => {
    expect(findDuplicateContactPairs([])).toEqual([]);
    expect(findDuplicateContactPairs([c("a", "Solo")])).toEqual([]);
  });

  it("respects a custom threshold", () => {
    const loose = findDuplicateContactPairs(
      [c("a", "Mike"), c("b", "Mikey")],
      0.3,
    );
    const strict = findDuplicateContactPairs(
      [c("a", "Mike"), c("b", "Mikey")],
      0.95,
    );
    expect(loose.length).toBeGreaterThanOrEqual(strict.length);
  });
});

describe("mergeNotes", () => {
  it("keeps only the winner notes when the loser has none", () => {
    expect(mergeNotes("Prefers email", null)).toBe("Prefers email");
  });

  it("uses the loser notes when the winner has none", () => {
    expect(mergeNotes(null, "Prefers phone")).toBe("Prefers phone");
  });

  it("concatenates distinct notes from both", () => {
    expect(mergeNotes("Prefers email", "VIP client")).toBe(
      "Prefers email\n\nVIP client",
    );
  });

  it("does not duplicate the loser note if already contained in the winner", () => {
    expect(mergeNotes("VIP client, prefers email", "VIP client")).toBe(
      "VIP client, prefers email",
    );
  });

  it("returns null when both are empty", () => {
    expect(mergeNotes(null, null)).toBeNull();
    expect(mergeNotes("  ", "")).toBeNull();
  });
});
