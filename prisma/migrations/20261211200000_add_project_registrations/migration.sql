-- AlterTable
ALTER TABLE "ProjectParticipant" ADD COLUMN     "deposit" DECIMAL(19,2),
ADD COLUMN     "journalId" TEXT,
ADD COLUMN     "registeredAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectParticipant_journalId_key" ON "ProjectParticipant"("journalId");

-- AddForeignKey
ALTER TABLE "ProjectParticipant" ADD CONSTRAINT "ProjectParticipant_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "Journal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

