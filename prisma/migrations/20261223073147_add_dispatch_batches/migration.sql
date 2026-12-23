-- AlterTable
ALTER TABLE "Offer" ADD COLUMN     "dispatchBatchId" TEXT;

-- CreateTable
CREATE TABLE "DispatchBatch" (
    "id" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DispatchBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DispatchBatch_riderId_expiresAt_idx" ON "DispatchBatch"("riderId", "expiresAt");

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_dispatchBatchId_fkey" FOREIGN KEY ("dispatchBatchId") REFERENCES "DispatchBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DispatchBatch" ADD CONSTRAINT "DispatchBatch_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
