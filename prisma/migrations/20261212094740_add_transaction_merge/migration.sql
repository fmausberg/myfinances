-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "manualData" JSONB,
ADD COLUMN     "mergedAt" TIMESTAMP(3);
