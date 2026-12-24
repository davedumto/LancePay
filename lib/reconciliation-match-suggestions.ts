import { Decimal } from "@prisma/client/runtime/library";
import { diceCoefficient } from "@/lib/text-similarity";

/** Minimal shape of an unmatched Transaction needed to score candidates against it. */
export interface UnmatchedTransactionLike {
  id: string;
  amount: Decimal | number | string;
  createdAt: Date;
  externalId?: string | null;
  txHash?: string | null;
  invoiceId?: string | null;
}

/** Minimal shape of a BankStatementLine candidate. */
export interface BankStatementLineCandidate {
  id: string;
  amount: Decimal | number | string;
  transactionDate: Date;
  reference?: string | null;
  description?: string | null;
}

export interface MatchSuggestion {
  bankStatementLineId: string;
  score: number;
  amountScore: number;
  dateScore: number;
  referenceScore: number;
  amountDiff: number;
  daysApart: number;
}

/** Beyond this, amount closeness contributes nothing. */
const AMOUNT_SCORE_WINDOW = 50;
/** Beyond this many days apart, date closeness contributes nothing. */
const DATE_SCORE_WINDOW_DAYS = 14;
const MS_PER_DAY = 86_400_000;

/** Weights applied to each component before summing into the overall score. */
const WEIGHTS = { amount: 0.5, date: 0.25, reference: 0.25 };

function toNumber(value: Decimal | number | string): number {
  return typeof value === "object" && value !== null && "toNumber" in value
    ? (value as Decimal).toNumber()
    : Number(value);
}

/** Linear falloff from 1 (no difference) to 0 (>= window away). */
function closeness(diff: number, window: number): number {
  if (window <= 0) return diff === 0 ? 1 : 0;
  return Math.max(0, 1 - diff / window);
}

/**
 * Reference-text similarity between the transaction's own identifiers
 * (external payment reference, on-chain tx hash, invoice id) and the bank
 * line's free-text reference/description — whichever pairing scores
 * highest, since a bank line may echo any one of them.
 */
function referenceScore(
  transaction: UnmatchedTransactionLike,
  line: BankStatementLineCandidate,
): number {
  const transactionTexts = [
    transaction.externalId,
    transaction.txHash,
    transaction.invoiceId,
  ].filter((v): v is string => Boolean(v && v.trim()));
  const lineTexts = [line.reference, line.description].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
  if (transactionTexts.length === 0 || lineTexts.length === 0) return 0;

  let best = 0;
  for (const t of transactionTexts) {
    for (const l of lineTexts) {
      best = Math.max(best, diceCoefficient(t, l));
    }
  }
  return best;
}

/** Scores one candidate bank statement line against an unmatched transaction. */
export function scoreCandidate(
  transaction: UnmatchedTransactionLike,
  line: BankStatementLineCandidate,
): MatchSuggestion {
  const amountDiff = Math.abs(
    toNumber(transaction.amount) - toNumber(line.amount),
  );
  const daysApart =
    Math.abs(transaction.createdAt.getTime() - line.transactionDate.getTime()) /
    MS_PER_DAY;

  const amountScore = closeness(amountDiff, AMOUNT_SCORE_WINDOW);
  const dateScore = closeness(daysApart, DATE_SCORE_WINDOW_DAYS);
  const refScore = referenceScore(transaction, line);

  const score =
    amountScore * WEIGHTS.amount +
    dateScore * WEIGHTS.date +
    refScore * WEIGHTS.reference;

  return {
    bankStatementLineId: line.id,
    score,
    amountScore,
    dateScore,
    referenceScore: refScore,
    amountDiff,
    daysApart,
  };
}

/**
 * Ranks every candidate against the transaction, highest score first. Ties
 * on score break on the smaller amount difference, then the smaller date
 * gap, for a deterministic order.
 */
export function rankMatchSuggestions(
  transaction: UnmatchedTransactionLike,
  candidates: BankStatementLineCandidate[],
  topN = 5,
): MatchSuggestion[] {
  return candidates
    .map((line) => scoreCandidate(transaction, line))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.amountDiff !== b.amountDiff) return a.amountDiff - b.amountDiff;
      return a.daysApart - b.daysApart;
    })
    .slice(0, topN);
}
