-- موافقة مبدئية من قرارات مرسال (التذكرة بتكمل لطبيب المتابعة لحد القرار النهائي)
ALTER TABLE "Ticket" ADD COLUMN "mersalPrelimText" TEXT;
ALTER TABLE "Ticket" ADD COLUMN "mersalPrelimAt" TIMESTAMP(3);
ALTER TABLE "Ticket" ADD COLUMN "mersalPrelimBy" TEXT;
