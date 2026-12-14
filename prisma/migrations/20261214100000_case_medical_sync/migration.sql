-- تحديثات طبيب المتابعة بتتسجل في «طبي» ملف الحالة في سيستم الحالات — نفس طابور إعادة الإرسال بتاع القرارات
ALTER TABLE "CaseDecisionSync" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'decision';
