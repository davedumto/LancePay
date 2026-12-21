import { diceCoefficient } from "@/lib/text-similarity";

/** Minimal contact shape needed for duplicate detection by name similarity. */
export interface ContactLike {
  id: string;
  name: string;
  email: string;
}

export interface DuplicatePair {
  contactA: ContactLike;
  contactB: ContactLike;
  score: number;
}

/** Pairs scoring at or above this are reported as potential duplicates. */
export const DUPLICATE_NAME_THRESHOLD = 0.6;
/** Bound on how many contacts a single request will compare (O(n^2)). */
export const MAX_CONTACTS_FOR_DUPLICATE_SCAN = 500;

/**
 * Finds potential duplicate contacts by name similarity, highest-scoring
 * pair first. Deliberately O(n^2) — callers must cap the input size (see
 * `MAX_CONTACTS_FOR_DUPLICATE_SCAN`) since this runs per-request, not as a
 * background job.
 */
export function findDuplicateContactPairs(
  contacts: ContactLike[],
  threshold = DUPLICATE_NAME_THRESHOLD,
): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < contacts.length; i++) {
    for (let j = i + 1; j < contacts.length; j++) {
      const score = diceCoefficient(contacts[i].name, contacts[j].name);
      if (score >= threshold) {
        pairs.push({ contactA: contacts[i], contactB: contacts[j], score });
      }
    }
  }
  return pairs.sort((a, b) => b.score - a.score);
}

/**
 * Combines two contacts' free-text notes for a merge: keeps the winner's
 * notes, then appends the loser's only if it isn't already a substring
 * (case-insensitive) — a merge of two near-identical contacts shouldn't
 * just duplicate the same note text.
 */
export function mergeNotes(
  winnerNotes: string | null,
  loserNotes: string | null,
): string | null {
  const winner = winnerNotes?.trim() || "";
  const loser = loserNotes?.trim() || "";
  if (!loser) return winner || null;
  if (!winner) return loser;
  if (winner.toLowerCase().includes(loser.toLowerCase())) return winner;
  return `${winner}\n\n${loser}`;
}
