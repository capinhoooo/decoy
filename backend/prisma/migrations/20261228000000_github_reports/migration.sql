
-- CreateTable
CREATE TABLE "GithubReport" (
    "claimTx" TEXT NOT NULL,
    "tripwire" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ghsaId" TEXT,
    "htmlUrl" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GithubReport_pkey" PRIMARY KEY ("claimTx")
);

-- CreateIndex
CREATE UNIQUE INDEX "GithubReport_ghsaId_key" ON "GithubReport"("ghsaId");

-- CreateIndex
CREATE INDEX "GithubReport_status_nextAttemptAt_idx" ON "GithubReport"("status", "nextAttemptAt");

