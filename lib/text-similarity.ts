// Shared string-similarity helper used by reconciliation match suggestions
// and duplicate-contact detection. Sørensen–Dice coefficient over character
// bigrams: cheap, dependency-free, and tolerant of minor
// spelling/punctuation differences without needing a real NLP library.

function bigrams(value: string): string[] {
  const normalized = value.toLowerCase().trim();
  if (normalized.length < 2) return normalized ? [normalized] : [];
  const grams: string[] = [];
  for (let i = 0; i < normalized.length - 1; i++) {
    grams.push(normalized.slice(i, i + 2));
  }
  return grams;
}

/**
 * Sørensen–Dice similarity in [0, 1]. 1 means identical (after
 * lowercasing/trimming), 0 means no shared bigrams. Two empty/blank
 * strings are treated as identical; one empty and one non-empty are 0.
 */
export function diceCoefficient(a: string, b: string): number {
  const normA = a.toLowerCase().trim();
  const normB = b.toLowerCase().trim();
  if (normA === normB) return 1;
  if (!normA || !normB) return 0;

  const gramsA = bigrams(normA);
  const gramsB = bigrams(normB);
  if (gramsA.length === 0 || gramsB.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const g of gramsA) counts.set(g, (counts.get(g) ?? 0) + 1);

  let intersection = 0;
  for (const g of gramsB) {
    const remaining = counts.get(g) ?? 0;
    if (remaining > 0) {
      intersection++;
      counts.set(g, remaining - 1);
    }
  }

  return (2 * intersection) / (gramsA.length + gramsB.length);
}
