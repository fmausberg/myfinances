-- AlterTable
ALTER TABLE "JournalLine" ADD COLUMN     "partnerId" TEXT;

-- CreateIndex
CREATE INDEX "JournalLine_partnerId_idx" ON "JournalLine"("partnerId");

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
