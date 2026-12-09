import "server-only";
import { prisma } from "./prisma";
import { caseDecisionSyncEnabled, pushCaseDecision } from "./cases";
import { normalizeDigits } from "./workflow";
import {
  SYNC_RETRY_DAYS, finalCaseText, isUnreachable, prelimCaseText, retryDelayMinutes, unsyncedDecisions,
} from "./case-sync-text";

// قرار / موافقة مبدئية اتاخدت هنا (زرار التذكرة) ← «قرار» في ملف الحالة في سيستم الحالات.
// بيتبعت على طول وقت القرار؛ ولو فشل (سيستم الحالات واقف / بيتعمله reload / الربط مش متظبط) بيتحط في طابور CaseDecisionSync
// ويتعاد لوحده من الـ tick (bootstrap.ts) لحد ما يتسجل. سيستم الحالات مابيكررش نفس النص لنفس الحالة.

type Kind = "decision" | "preliminary";
export type CaseSyncInput = {
  kind: Kind;
  ticketId: string; ticketNumber: string; caseCode: string | null;
  eventId: string | null;          // حدث القرار نفسه (mersal_decision / mersal_preliminary)
  text: string; committee?: string | null; by: string; actorId: string | null;
};

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "خطأ غير معروف")).slice(0, 1000);
// رفض نهائي من سيستم الحالات (400) — مابيدخلش الطابور ومابيتعادش
const isPermanent = (e: unknown) => (e as { permanent?: boolean } | null)?.permanent === true;

async function enqueue(d: {
  ticketId: string; eventId: string | null; ticketNumber: string; code: string; text: string;
  committee: string | null; by: string; attempts: number; lastError?: string | null; nextAt: Date;
}): Promise<boolean> {
  try {
    await prisma.caseDecisionSync.create({ data: d });
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false; // في الطابور أصلًا
    throw e;
  }
}

// بيسجّل القرار في ملف الحالة على طول — ولو فشل بيتحط في الطابور. بيرجّع تحذير للموظف لو ماتسجلش لسه
export async function syncCaseDecision(i: CaseSyncInput): Promise<{ warning?: string }> {
  if (!caseDecisionSyncEnabled()) return {};
  const prelim = i.kind === "preliminary";
  const done = prelim ? "الموافقة اتسجلت على التذكرة" : "القرار اتسجل على التذكرة";
  const code = normalizeDigits(i.caseCode ?? "").trim();
  if (!code) return { warning: `${done} بس — التذكرة مفيهاش كود حالة علشان ${prelim ? "تتسجل" : "يتسجل"} في سيستم الحالات` };
  try {
    const r = await pushCaseDecision(code, i.text, { ticketNumber: i.ticketNumber, by: i.by, committee: i.committee ?? "" });
    await prisma.ticketEvent.create({
      data: { ticketId: i.ticketId, actorId: i.actorId, action: "case_decision_synced", metadata: { code, ...(r.duplicate && { duplicate: true }) } },
    });
    return {};
  } catch (e) {
    const why = errText(e);
    let queued = false;
    if (!isPermanent(e)) {
      try {
        // false = في الطابور أصلًا — في الحالتين هيتعاد
        await enqueue({
          ticketId: i.ticketId, eventId: i.eventId, ticketNumber: i.ticketNumber, code, text: i.text, committee: i.committee || null,
          by: i.by, attempts: 1, lastError: why, nextAt: new Date(Date.now() + retryDelayMinutes(1) * 60_000),
        });
        queued = true;
      } catch (qe) {
        console.error("[mersal-tickets] case decision enqueue failed:", qe);
      }
    }
    await prisma.ticketEvent.create({
      data: { ticketId: i.ticketId, actorId: i.actorId, action: "case_decision_sync_failed", metadata: { code, error: why, ...(queued && { queued: true }) } },
    });
    return {
      warning: `${done}، لكن ${prelim ? "ماتسجلتش" : "ماتسجلش"} في سيستم الحالات لسه: ${why}` +
        (queued ? ` — هيتعاد لوحده لحد ما ${prelim ? "تتسجل" : "يتسجل"}` : ""),
    };
  }
}

// إعادة اللي فشل — كل دقيقة من bootstrap. 20 في المرة، ولو سيستم الحالات مش بيرد خالص الدورة بتقف
let ticking = false;
export async function caseDecisionSyncTick(): Promise<void> {
  if (ticking || !caseDecisionSyncEnabled()) return;
  ticking = true;
  try {
    const now = new Date();
    const due = await prisma.caseDecisionSync.findMany({
      where: { doneAt: null, nextAt: { lte: now }, createdAt: { gte: new Date(now.getTime() - SYNC_RETRY_DAYS * 864e5) } },
      orderBy: { nextAt: "asc" },
      take: 20,
    });
    for (const it of due) {
      // حجز — لو فيه أكتر من عملية، واحدة بس اللي تبعت
      const claimed = await prisma.caseDecisionSync.updateMany({
        where: { id: it.id, doneAt: null, nextAt: it.nextAt },
        data: { nextAt: new Date(Date.now() + 10 * 60_000) },
      });
      if (!claimed.count) continue;
      const attempts = it.attempts + 1;
      try {
        const r = await pushCaseDecision(it.code, it.text, { ticketNumber: it.ticketNumber, by: it.by ?? "", committee: it.committee ?? "" });
        await prisma.caseDecisionSync.update({ where: { id: it.id }, data: { doneAt: new Date(), attempts, lastError: null } });
        await prisma.ticketEvent.create({
          data: { ticketId: it.ticketId, actorId: null, action: "case_decision_synced", metadata: { code: it.code, retry: attempts, ...(r.duplicate && { duplicate: true }) } },
        });
      } catch (e) {
        const why = errText(e);
        // رفض نهائي: ميعاده بيتحط بعد آخر الـ7 أيام فمابيتعادش تاني (والسبب في lastError)
        const nextAt = isPermanent(e)
          ? new Date(it.createdAt.getTime() + (SYNC_RETRY_DAYS + 1) * 864e5)
          : new Date(Date.now() + retryDelayMinutes(attempts) * 60_000);
        await prisma.caseDecisionSync.update({ where: { id: it.id }, data: { attempts, lastError: why, nextAt } });
        if (isUnreachable(why)) break;
      }
    }
  } finally {
    ticking = false;
  }
}

// القرارات اللي اتاخدت من زرار التذكرة في آخر 30 يوم ومااتسجلتش في سيستم الحالات (فشلت، أو الربط ماكانش متظبط ساعتها)
// بتتحط في الطابور — مرة مع كل تشغيل، ومن غير تكرار (eventId). بيرجّع عدد اللي اتضاف
export async function backfillCaseDecisions(days = 30): Promise<number> {
  if (!caseDecisionSyncEnabled()) return 0;
  const now = Date.now();
  const events = await prisma.ticketEvent.findMany({
    where: {
      createdAt: { gte: new Date(now - days * 864e5) },
      action: { in: ["mersal_preliminary", "mersal_decision", "case_decision_synced", "case_decision_sync_failed"] },
    },
    select: { id: true, ticketId: true, action: true, createdAt: true, metadata: true, actor: { select: { fullName: true } } },
    orderBy: { createdAt: "asc" },
    take: 20_000,
  });
  // اللي لسه متاخد حالًا ممكن إرساله يكون لسه شغال — نسيبه
  const missed = unsyncedDecisions(events).filter((e) => now - e.createdAt.getTime() > 10 * 60_000);
  if (!missed.length) return 0;
  const queued = new Set((await prisma.caseDecisionSync.findMany({
    where: { eventId: { in: missed.map((e) => e.id) } }, select: { eventId: true },
  })).map((x) => x.eventId));
  const todo = missed.filter((e) => !queued.has(e.id));
  if (!todo.length) return 0;
  const tickets = new Map((await prisma.ticket.findMany({
    where: { id: { in: [...new Set(todo.map((e) => e.ticketId))] } }, select: { id: true, ticketNumber: true, caseCode: true },
  })).map((t) => [t.id, t]));
  const s = (v: unknown) => (v == null ? "" : String(v));
  let added = 0;
  for (const e of todo) {
    const t = tickets.get(e.ticketId);
    const code = normalizeDigits(t?.caseCode ?? "").trim();
    if (!t || !code) continue;
    const m = (e.metadata ?? {}) as Record<string, unknown>;
    const by = e.actor?.fullName || s(m.by) || "—";
    const text = e.action === "mersal_preliminary"
      ? prelimCaseText(s(m.comment), t.ticketNumber, by)
      : finalCaseText({ label: s(m.label), amount: s(m.amount), rate: s(m.rate), duration: s(m.duration), committee: s(m.committee), text: s(m.comment) }, t.ticketNumber, by);
    if (await enqueue({
      ticketId: t.id, eventId: e.id, ticketNumber: t.ticketNumber, code, text, committee: s(m.committee) || null,
      by, attempts: 0, nextAt: new Date(),
    })) added++;
  }
  return added;
}
