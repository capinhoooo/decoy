-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "tripwire" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "eventId" TEXT,
    "ledger" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Alert_tripwire_ledger_id_idx" ON "Alert"("tripwire", "ledger", "id");
