-- CreateEnum
CREATE TYPE "SplitMode" AS ENUM ('EQUAL', 'AMOUNT', 'SHARES', 'PERCENT');

-- AlterTable
ALTER TABLE "JournalLine" ADD COLUMN     "purposeAccountId" TEXT,
ADD COLUMN     "splitId" TEXT;

-- CreateTable
CREATE TABLE "JournalSplit" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "journalId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "bookingAccountId" TEXT NOT NULL,
    "shareAccountId" TEXT NOT NULL,
    "amount" DECIMAL(19,2) NOT NULL,
    "mode" "SplitMode" NOT NULL,
    "seed" INTEGER NOT NULL,
    "serviceDate" TIMESTAMP(3),
    "spreadFrom" TIMESTAMP(3),
    "spreadTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalSplitShare" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "splitId" TEXT NOT NULL,
    "partnerId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "value" DECIMAL(19,4),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalSplitShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectParticipant" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "projectId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JournalSplit_number_key" ON "JournalSplit"("number");

-- CreateIndex
CREATE INDEX "JournalSplit_journalId_idx" ON "JournalSplit"("journalId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalSplitShare_number_key" ON "JournalSplitShare"("number");

-- CreateIndex
CREATE INDEX "JournalSplitShare_splitId_idx" ON "JournalSplitShare"("splitId");

-- CreateIndex
CREATE INDEX "JournalSplitShare_partnerId_idx" ON "JournalSplitShare"("partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectParticipant_number_key" ON "ProjectParticipant"("number");

-- CreateIndex
CREATE INDEX "ProjectParticipant_partnerId_idx" ON "ProjectParticipant"("partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectParticipant_projectId_partnerId_key" ON "ProjectParticipant"("projectId", "partnerId");

-- CreateIndex
CREATE INDEX "JournalLine_purposeAccountId_idx" ON "JournalLine"("purposeAccountId");

-- CreateIndex
CREATE INDEX "JournalLine_splitId_idx" ON "JournalLine"("splitId");

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_purposeAccountId_fkey" FOREIGN KEY ("purposeAccountId") REFERENCES "BookingAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "JournalSplit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalSplit" ADD CONSTRAINT "JournalSplit_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "Journal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalSplit" ADD CONSTRAINT "JournalSplit_bookingAccountId_fkey" FOREIGN KEY ("bookingAccountId") REFERENCES "BookingAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalSplit" ADD CONSTRAINT "JournalSplit_shareAccountId_fkey" FOREIGN KEY ("shareAccountId") REFERENCES "BookingAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalSplitShare" ADD CONSTRAINT "JournalSplitShare_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "JournalSplit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalSplitShare" ADD CONSTRAINT "JournalSplitShare_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectParticipant" ADD CONSTRAINT "ProjectParticipant_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectParticipant" ADD CONSTRAINT "ProjectParticipant_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;
