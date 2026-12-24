-- Two-step approval for ledger drift corrections: a second admin must
-- review and approve/reject a proposal before it's applied. All columns are
-- nullable because they are only populated once a review actually happens,
-- never at proposal-creation time.
ALTER TABLE "LedgerDriftCorrectionProposal" ADD COLUMN "reviewedById" TEXT;
ALTER TABLE "LedgerDriftCorrectionProposal" ADD COLUMN "beforeBalance" DECIMAL(18,7);
ALTER TABLE "LedgerDriftCorrectionProposal" ADD COLUMN "afterBalance" DECIMAL(18,7);

CREATE INDEX "LedgerDriftCorrectionProposal_reviewedById_idx" ON "LedgerDriftCorrectionProposal"("reviewedById");

ALTER TABLE "LedgerDriftCorrectionProposal" ADD CONSTRAINT "LedgerDriftCorrectionProposal_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
