-- المرفقات من غير حد للحجم (فيديوهات) — الحجم ممكن يعدّي 2 جيجا
ALTER TABLE "Attachment" ALTER COLUMN "size" SET DATA TYPE BIGINT;
