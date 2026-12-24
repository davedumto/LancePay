-- AlterTable
ALTER TABLE "VirtualAccount" ADD COLUMN "closedAt" TIMESTAMP(3);
ALTER TABLE "VirtualAccount" ADD COLUMN "closureReason" VARCHAR(100);

-- CreateTable
CREATE TABLE "RetiredVirtualAccountNumber" (
    "id" TEXT NOT NULL,
    "accountNumber" VARCHAR(20) NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" VARCHAR(100),
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetiredVirtualAccountNumber_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetiredVirtualAccountNumber_accountNumber_key" ON "RetiredVirtualAccountNumber"("accountNumber");
CREATE INDEX "RetiredVirtualAccountNumber_userId_idx" ON "RetiredVirtualAccountNumber"("userId");
