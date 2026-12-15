-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "ChainEvent" (
    "id" TEXT NOT NULL,
    "tripwire" TEXT NOT NULL,
    "contract" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "ledger" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChainEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Cursor" (
    "id" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cursor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChainEvent_kind_ledger_idx" ON "ChainEvent"("kind", "ledger");

-- CreateIndex
CREATE INDEX "ChainEvent_tripwire_id_idx" ON "ChainEvent"("tripwire", "id");

-- CreateIndex
CREATE INDEX "ChainEvent_tripwire_kind_id_idx" ON "ChainEvent"("tripwire", "kind", "id");
