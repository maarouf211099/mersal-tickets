import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decisionBody, finalCaseText, prelimCaseText, retryDelayMinutes, isUnreachable, unsyncedDecisions, SYNC_RETRY_DAYS,
  type EventLite,
} from "./case-sync-text.ts";

test("decision body matches the ticket comment format", () => {
  assert.equal(
    decisionBody({ label: "تكفل بمشاركة", amount: "1500", rate: "مرة واحدة", duration: "شهر", committee: "أحمد، منى", text: "تفاصيل" }),
    "قرار مرسال: تكفل بمشاركة\nقيمة المساهمة: 1500\nمعدل المساهمة: مرة واحدة\nمدة القرار: شهر\nأعضاء اللجنة: أحمد، منى\nتفاصيل",
  );
  // الخانات الفاضية مابتظهرش
  assert.equal(decisionBody({ label: "استبعاد", amount: "", rate: null, text: "السبب" }), "قرار مرسال: استبعاد\nالسبب");
});

test("case-file texts carry the ticket number and who decided", () => {
  assert.equal(
    finalCaseText({ label: "غلق", text: "الحالة اتوفت" }, "EM-2026-0007", "سارة"),
    "قرار مرسال: غلق\nالحالة اتوفت\n— من نظام التذاكر (EM-2026-0007) بواسطة سارة",
  );
  assert.equal(
    prelimCaseText("موافقة على الأشعة", "EM-2026-0007", "سارة"),
    "قرار مرسال: موافقة مبدئية\nموافقة على الأشعة\n(القرار النهائي لسه — التذكرة كملت لطبيب المتابعة)\n— من نظام التذاكر (EM-2026-0007) بواسطة سارة",
  );
});

test("retry schedule: 2, 5, 15, 30 minutes then hourly, for 7 days", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9, 100].map(retryDelayMinutes), [1, 2, 5, 15, 30, 60, 60, 60]);
  assert.equal(SYNC_RETRY_DAYS, 7);
});

test("unreachable errors stop the retry round", () => {
  assert.equal(isUnreachable("مش قادر يوصل لسيستم الحالات — مفيش حاجة شغالة على http://127.0.0.1:4000 (ECONNREFUSED)"), true);
  assert.equal(isUnreachable("سيستم الحالات اتأخر أكتر من 45 ثانية (http://127.0.0.1:4000)"), true);
  assert.equal(isUnreachable("السر المشترك غلط أو مش متظبط هنا (TICKETS_WEBHOOK_SECRET)"), false);
  assert.equal(isUnreachable("كود الحالة غير صالح"), false);
});

const T = (min: number) => new Date(Date.UTC(2026, 11, 8, 10, min));
const ev = (id: string, ticketId: string, action: string, min: number, metadata: Record<string, unknown> = {}): EventLite =>
  ({ id, ticketId, action, createdAt: T(min), metadata });

test("finds ticket-button decisions that never reached the case system", () => {
  const events = [
    // تذكرة 1: موافقة مبدئية فشلت، وبعدين قرار نهائي اتسجل
    ev("p1", "t1", "mersal_preliminary", 0, { source: "tickets" }),
    ev("f1", "t1", "case_decision_sync_failed", 0, { error: "403" }),
    ev("d1", "t1", "mersal_decision", 30, { source: "tickets" }),
    ev("s1", "t1", "case_decision_synced", 30),
    // تذكرة 2: موافقة مفيش بعدها أي محاولة إرسال (الربط ماكانش متظبط)
    ev("p2", "t2", "mersal_preliminary", 5, { source: "tickets" }),
    // تذكرة 3: قرار جاي من سيستم الحالات — مابيترجعش هناك أصلًا
    ev("d3", "t3", "mersal_decision", 6, { source: "cases" }),
    // تذكرة 4: موافقة اتسجلت
    ev("p4", "t4", "mersal_preliminary", 7, { source: "tickets" }),
    ev("s4", "t4", "case_decision_synced", 7),
  ];
  assert.deepEqual(unsyncedDecisions(events).map((e) => e.id), ["p1", "p2"]);
});

test("a later decision or a late sync event doesn't count for an earlier decision", () => {
  const events = [
    // الموافقة من غير محاولة، وبعدها بدقيقة قرار نهائي اتسجل — «اتسجل» ده بتاع القرار النهائي مش الموافقة
    ev("p1", "t1", "mersal_preliminary", 0, { source: "tickets" }),
    ev("d1", "t1", "mersal_decision", 1, { source: "tickets" }),
    ev("s1", "t1", "case_decision_synced", 1),
    // «اتسجل» بعد 20 دقيقة (من إعادة المحاولة) مش جوه الشباك
    ev("p2", "t2", "mersal_preliminary", 0, { source: "tickets" }),
    ev("s2", "t2", "case_decision_synced", 20, { retry: 2 }),
  ];
  assert.deepEqual(unsyncedDecisions(events).map((e) => e.id), ["p1", "p2"]);
  // ترتيب الأحداث في الدخل مايفرقش
  assert.deepEqual(unsyncedDecisions([...events].reverse()).map((e) => e.id).sort(), ["p1", "p2"]);
});

test("sync events that carry the decision's eventId are matched by id, not by time", () => {
  const events = [
    // P1 فشلت واتعادت؛ D2 اتقطع إرساله (مفيش حدث بتاعه) — و«اتسجل» بتاع P1 وقع بعد D2 بثواني
    ev("p1", "t1", "mersal_preliminary", 0, { source: "tickets" }),
    ev("f1", "t1", "case_decision_sync_failed", 0, { eventId: "p1", queued: true }),
    ev("d2", "t1", "mersal_decision", 2, { source: "tickets" }),
    ev("s1", "t1", "case_decision_synced", 2, { eventId: "p1", retry: 2 }),
    // P3 اتسجلت بعد إعادة بعد ساعة (بره الشباك) — بالـ eventId تتحسب اتسجلت
    ev("p3", "t3", "mersal_preliminary", 0, { source: "tickets" }),
    ev("f3", "t3", "case_decision_sync_failed", 0, { eventId: "p3" }),
    ev("s3", "t3", "case_decision_synced", 60, { eventId: "p3", retry: 4 }),
  ];
  assert.deepEqual(unsyncedDecisions(events).map((e) => e.id), ["d2"]);
});
