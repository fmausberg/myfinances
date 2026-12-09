-- AlterTable
ALTER TABLE "Journal" ADD COLUMN     "accrualOfId" TEXT;

-- AlterTable
ALTER TABLE "JournalLine" ADD COLUMN     "isClearingLine" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Journal_accrualOfId_idx" ON "Journal"("accrualOfId");

-- AddForeignKey
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_accrualOfId_fkey" FOREIGN KEY ("accrualOfId") REFERENCES "Journal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
