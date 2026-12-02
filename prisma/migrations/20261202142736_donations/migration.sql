-- AlterEnum
ALTER TYPE "TicketType" ADD VALUE 'donation';

-- CreateTable
CREATE TABLE "Donation" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "whatsapp" TEXT,
    "donationType" TEXT NOT NULL,
    "directedTo" TEXT NOT NULL,
    "donorType" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Donation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Donation_ticketId_key" ON "Donation"("ticketId");

-- CreateIndex
CREATE INDEX "Donation_sourceCode_idx" ON "Donation"("sourceCode");

-- AddForeignKey
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
