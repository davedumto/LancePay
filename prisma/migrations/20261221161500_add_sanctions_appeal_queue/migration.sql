-- AlterTable
ALTER TABLE "SanctionsAppeal" ADD COLUMN "assigneeId" TEXT;
ALTER TABLE "SanctionsAppeal" ADD COLUMN "decisionReason" TEXT;
ALTER TABLE "SanctionsAppeal" ADD COLUMN "decidedById" TEXT;
ALTER TABLE "SanctionsAppeal" ADD COLUMN "decidedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "SanctionsAppeal_assigneeId_idx" ON "SanctionsAppeal"("assigneeId");
CREATE INDEX "SanctionsAppeal_createdAt_idx" ON "SanctionsAppeal"("createdAt");

-- AddForeignKey
ALTER TABLE "SanctionsAppeal" ADD CONSTRAINT "SanctionsAppeal_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SanctionsAppeal" ADD CONSTRAINT "SanctionsAppeal_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
