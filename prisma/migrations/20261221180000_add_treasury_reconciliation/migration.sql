-- Scheduled, aggregate reconciliation between the withdrawal ledger's total
-- expected liability and the treasury wallet's actual on-chain USDC balance.
CREATE TABLE "TreasuryReconciliation" (
    "id" TEXT NOT NULL,
    "expectedLiability" DECIMAL(18,7) NOT NULL,
    "onChainBalance" DECIMAL(18,7) NOT NULL,
    "driftAmount" DECIMAL(18,7) NOT NULL,
    "threshold" DECIMAL(18,7) NOT NULL,
    "alerted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TreasuryReconciliation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TreasuryReconciliation_createdAt_idx" ON "TreasuryReconciliation"("createdAt");
