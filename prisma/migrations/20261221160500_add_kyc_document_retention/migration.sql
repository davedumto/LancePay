-- AlterTable
ALTER TABLE "KycDocument" ADD COLUMN "legalHold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "KycDocument" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "KycDocument" ADD COLUMN "deletionReason" VARCHAR(100);

-- CreateIndex
CREATE INDEX "KycDocument_deletedAt_idx" ON "KycDocument"("deletedAt");
CREATE INDEX "KycDocument_legalHold_idx" ON "KycDocument"("legalHold");
