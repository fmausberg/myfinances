-- AlterEnum
ALTER TYPE "TransactionSource" ADD VALUE 'BALANCE_ADJUSTMENT';

-- CreateTable
CREATE TABLE "BalanceCheckpoint" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "bucketId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "balance" DECIMAL(19,2) NOT NULL,
    "note" TEXT,
    "adjustmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BalanceCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BalanceCheckpoint_number_key" ON "BalanceCheckpoint"("number");

-- CreateIndex
CREATE UNIQUE INDEX "BalanceCheckpoint_adjustmentId_key" ON "BalanceCheckpoint"("adjustmentId");

-- CreateIndex
CREATE UNIQUE INDEX "BalanceCheckpoint_bucketId_date_key" ON "BalanceCheckpoint"("bucketId", "date");

-- AddForeignKey
ALTER TABLE "BalanceCheckpoint" ADD CONSTRAINT "BalanceCheckpoint_bucketId_fkey" FOREIGN KEY ("bucketId") REFERENCES "Bucket"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceCheckpoint" ADD CONSTRAINT "BalanceCheckpoint_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
