-- SLA الطوارئ بالتصنيف A/B/C ومهلة كل مرحلة (الأبحاث / القرارات / طبيب المتابعة)
ALTER TABLE "Ticket" ADD COLUMN "slaClass" TEXT;

CREATE TABLE "TicketStage" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "slaClass" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),

    CONSTRAINT "TicketStage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TicketStage_ticketId_stage_startedAt_key" ON "TicketStage"("ticketId", "stage", "startedAt");
CREATE INDEX "TicketStage_endedAt_dueAt_idx" ON "TicketStage"("endedAt", "dueAt");
ALTER TABLE "TicketStage" ADD CONSTRAINT "TicketStage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
