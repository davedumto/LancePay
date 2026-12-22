-- CreateTable
CREATE TABLE "KycApplicationVersion" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KycApplicationVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KycApplicationVersion_applicationId_versionNumber_key" ON "KycApplicationVersion"("applicationId", "versionNumber");
CREATE INDEX "KycApplicationVersion_applicationId_idx" ON "KycApplicationVersion"("applicationId");
CREATE INDEX "KycApplicationVersion_userId_submittedAt_idx" ON "KycApplicationVersion"("userId", "submittedAt");

-- AddForeignKey
ALTER TABLE "KycApplicationVersion" ADD CONSTRAINT "KycApplicationVersion_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "KycApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
