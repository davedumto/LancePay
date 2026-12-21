-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "matchedBankStatementLineId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_matchedBankStatementLineId_key" ON "Transaction"("matchedBankStatementLineId");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_matchedBankStatementLineId_fkey" FOREIGN KEY ("matchedBankStatementLineId") REFERENCES "BankStatementLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
