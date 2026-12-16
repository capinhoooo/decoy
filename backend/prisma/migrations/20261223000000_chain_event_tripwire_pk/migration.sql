-- DropIndex
DROP INDEX "ChainEvent_tripwire_id_idx";

-- AlterTable
ALTER TABLE "ChainEvent" DROP CONSTRAINT "ChainEvent_pkey",
ADD CONSTRAINT "ChainEvent_pkey" PRIMARY KEY ("tripwire", "id");
