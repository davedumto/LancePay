-- Daily snapshot of a user's multi-currency trial balance, so a historical
-- date can be served without recomputing from JournalEntry rows every time.
CREATE TABLE "TrialBalanceSnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reportingCurrency" VARCHAR(8) NOT NULL,
    "asOfDate" DATE NOT NULL,
    "rateSource" JSONB,
    "lines" JSONB NOT NULL,
    "totalDebits" DECIMAL(18,6) NOT NULL,
    "totalCredits" DECIMAL(18,6) NOT NULL,
    "balanced" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrialBalanceSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrialBalanceSnapshot_userId_reportingCurrency_asOfDate_key" ON "TrialBalanceSnapshot"("userId", "reportingCurrency", "asOfDate");
CREATE INDEX "TrialBalanceSnapshot_asOfDate_idx" ON "TrialBalanceSnapshot"("asOfDate");

ALTER TABLE "TrialBalanceSnapshot" ADD CONSTRAINT "TrialBalanceSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
