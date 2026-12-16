// تسجيل قرارات مرسال اللي بتتاخد هنا «قرار» في ملف الحالة في سيستم الحالات — الجزء اللي من غير قاعدة بيانات:
// نص القرار اللي بيتبعت، وجدول إعادة المحاولة، والقرارات اللي فاتت من غير ما تتسجل.
// الملف ده من غير imports خالص علشان يتختبر بـ node --test (case-sync-text.test.ts). التنفيذ نفسه في case-sync.ts

export type DecisionParts = {
  label: string;
  amount?: string | null;
  rate?: string | null;
  duration?: string | null;
  committee?: string | null;
  text?: string | null;
};

// جسم القرار — نفس اللي بيتكتب في تعليق التذكرة
export function decisionBody(p: DecisionParts): string {
  return [
    `قرار مرسال: ${p.label}`,
    p.amount && `قيمة المساهمة: ${p.amount}`,
    p.rate && `معدل المساهمة: ${p.rate}`,
    p.duration && `مدة القرار: ${p.duration}`,
    p.committee && `أعضاء اللجنة: ${p.committee}`,
    p.text,
  ].filter(Boolean).join("\n");
}

const signature = (ticketNumber: string, by: string) => `— من نظام التذاكر (${ticketNumber}) بواسطة ${by}`;

// «قرار» في ملف الحالة: القرار النهائي (تكفل / استبعاد / غلق)
export function finalCaseText(p: DecisionParts, ticketNumber: string, by: string): string {
  return `${decisionBody(p)}\n${signature(ticketNumber, by)}`;
}

// أول سطر في نص الموافقة المبدئية اللي كان بيتبعت لملف الحالة — الموافقة المبدئية مابقتش بتتسجل هناك (بطلب المدير)،
// والطابور بيشيل أي واحدة كانت لسه مستنية
export const PRELIM_HEAD = "قرار مرسال: موافقة مبدئية";
export function prelimCaseText(text: string, ticketNumber: string, by: string): string {
  return `${PRELIM_HEAD}\n${text}\n(القرار النهائي لسه — التذكرة كملت لطبيب المتابعة)\n${signature(ticketNumber, by)}`;
}

// اللي فشل إرساله بيتعاد بعد 2 / 5 / 15 / 30 دقيقة وبعدين كل ساعة — لحد 7 أيام من أول ما اتحط في الطابور
export const SYNC_RETRY_DAYS = 7;
const RETRY_STEPS = [2, 5, 15, 30];
export function retryDelayMinutes(attempts: number): number {
  if (attempts < 1) return 1;
  return attempts <= RETRY_STEPS.length ? RETRY_STEPS[attempts - 1] : 60;
}

// رسالة الخطأ معناها إن سيستم الحالات مش بيرد خالص؟ (ساعتها الدورة بتقف ومابتجرّبش الباقي)
export function isUnreachable(error: string): boolean {
  return /مش قادر يوصل|اتأخر أكتر من|مش بيرد|ECONNREFUSED|ECONNRESET|UND_ERR_SOCKET|ENOTFOUND|EAI_AGAIN/.test(error);
}

export type EventLite = { id: string; ticketId: string; action: string; createdAt: Date | string; metadata: unknown };
const DECISION_ACTIONS = new Set(["mersal_preliminary", "mersal_decision"]);
const SYNC_ACTIONS = new Set(["case_decision_synced", "case_decision_sync_failed"]);
const time = (d: Date | string) => new Date(d).getTime();

// القرارات والموافقات اللي اتاخدت من زرار التذكرة (source = tickets) ومااتسجلتش في سيستم الحالات.
// أحداث الإرسال الجديدة فيها eventId القرار: «اتسجل» بنفس الـ eventId (حتى لو بعد إعادة) = اتسجل.
// القديمة (من غير eventId): كل قرار بيتبعه حدث إرسال في نفس الطلب — لو أول حدث إرسال بعده (قبل أي قرار تاني على نفس التذكرة
// وفي خلال windowMs، ومش بتاع قرار تاني) مش «اتسجل» (فشل، أو مفيش محاولة خالص) يبقى القرار ده فات.
const evId = (e: EventLite) => {
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  return typeof m.eventId === "string" ? m.eventId : null;
};
export function unsyncedDecisions<T extends EventLite>(events: T[], windowMs = 5 * 60_000): T[] {
  const byTicket = new Map<string, T[]>();
  const syncedIds = new Set<string>();
  for (const e of events) {
    const list = byTicket.get(e.ticketId);
    if (list) list.push(e);
    else byTicket.set(e.ticketId, [e]);
    const id = e.action === "case_decision_synced" ? evId(e) : null;
    if (id) syncedIds.add(id);
  }
  const out: T[] = [];
  // نفس اللحظة بالظبط: القرار قبل حدث الإرسال بتاعه
  const rank = (a: EventLite) => (DECISION_ACTIONS.has(a.action) ? 0 : 1);
  for (const list of byTicket.values()) {
    list.sort((a, b) => time(a.createdAt) - time(b.createdAt) || rank(a) - rank(b));
    list.forEach((e, i) => {
      if (!DECISION_ACTIONS.has(e.action)) return;
      const m = (e.metadata ?? {}) as Record<string, unknown>;
      if (m.source !== "tickets") return;
      if (syncedIds.has(e.id)) return;
      const t0 = time(e.createdAt);
      let synced = false;
      for (let j = i + 1; j < list.length; j++) {
        const x = list[j];
        if (time(x.createdAt) - t0 > windowMs || DECISION_ACTIONS.has(x.action)) break;
        if (!SYNC_ACTIONS.has(x.action)) continue;
        const xid = evId(x);
        if (xid && xid !== e.id) continue;   // حدث إرسال بتاع قرار تاني (مثلًا إعادة اتسجلت في نفس الوقت)
        synced = x.action === "case_decision_synced";
        break;
      }
      if (!synced) out.push(e);
    });
  }
  return out.sort((a, b) => time(a.createdAt) - time(b.createdAt));
}

// نص تحديث طبيب المتابعة في «طبي» ملف الحالة
export function medicalCaseText(body: string, ticketNumber: string, by: string, doctor = "طبيب المتابعة"): string {
  return `🩺 تحديث ${doctor} — من نظام التذاكر (${ticketNumber})${by ? ` — ${by}` : ""}\n${body.trim()}`.slice(0, 7900);
}
