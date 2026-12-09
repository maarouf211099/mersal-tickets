-- طابور تسجيل قرارات مرسال (المتاخدة في التذاكر) «قرار» في ملف الحالة في سيستم الحالات — اللي فشل بيتعاد لوحده
-- CreateTable
CREATE TABLE "CaseDecisionSync" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "eventId" TEXT,
    "ticketNumber" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "committee" TEXT,
    "by" TEXT,
    "decidedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "gaveUpAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaseDecisionSync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CaseDecisionSync_eventId_key" ON "CaseDecisionSync"("eventId");

-- CreateIndex
CREATE INDEX "CaseDecisionSync_doneAt_nextAt_idx" ON "CaseDecisionSync"("doneAt", "nextAt");

-- CreateIndex
CREATE INDEX "CaseDecisionSync_ticketId_idx" ON "CaseDecisionSync"("ticketId");

-- AddForeignKey
ALTER TABLE "CaseDecisionSync" ADD CONSTRAINT "CaseDecisionSync_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
