import "server-only";
import { prisma } from "./prisma";
import { caseDecisionSyncEnabled, pushCaseDecision } from "./cases";
import { normalizeDigits } from "./workflow";
import {
  medicalCaseText, PRELIM_HEAD, SYNC_RETRY_DAYS, finalCaseText, isUnreachable, retryDelayMinutes, unsyncedDecisions,
} from "./case-sync-text";

// قرار نهائي اتاخد هنا (زرار التذكرة) ← «قرار» في ملف الحالة في سيستم الحالات. الموافقة المبدئية مابتتسجلش هناك (بطلب المدير).
// بيتبعت على طول وقت القرار؛ ولو فشل (سيستم الحالات واقف / بيتعمله reload / الربط مش متظبط) بيتحط في طابور CaseDecisionSync
// ويتعاد لوحده من الـ tick (bootstrap.ts) لمدة 7 أيام. بيتبعت معاه وقت القرار الأصلي (decidedAt) — فاللي يوصل متأخر
// بيتسجل في مكانه الصح في ملف الحالة (مايبانش كأنه «آخر قرار»). سيستم الحالات مابيكررش نفس النص بنفس الوقت لنفس الحالة.
// لو بطّل يتعاد (7 أيام / رفض نهائي) بيتكتب في سجل التذكرة «ماتسجلش نهائيًا — سجّله يدوي».

type Kind = "decision" | "preliminary";
export type CaseSyncInput = {
  kind: Kind;
  ticketId: string; ticketNumber: string; caseCode: string | null;
  eventId: string | null;          // حدث القرار نفسه (mersal_decision / mersal_preliminary)
  decidedAt: Date | null;          // وقت القرار (createdAt بتاع الحدث)
  text: string; committee?: string | null; by: string; actorId: string | null;
};

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "خطأ غير معروف")).slice(0, 1000);
// رفض نهائي من سيستم الحالات (400) — مابيدخلش الطابور ومابيتعادش
const isPermanent = (e: unknown) => (e as { permanent?: boolean } | null)?.permanent === true;

async function enqueue(d: {
  kind?: string; ticketId: string; eventId: string | null; ticketNumber: string; code: string; text: string;
  committee: string | null; by: string; decidedAt: Date | null; attempts: number; lastError?: string | null; nextAt: Date;
  gaveUpAt?: Date;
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
  const ref = i.eventId ? { eventId: i.eventId } : {};
  try {
    const r = await pushCaseDecision(code, i.text, { ticketNumber: i.ticketNumber, by: i.by, committee: i.committee ?? "", at: i.decidedAt });
    await prisma.ticketEvent.create({
      data: { ticketId: i.ticketId, actorId: i.actorId, action: "case_decision_synced", metadata: { code, ...ref, ...(r.duplicate && { duplicate: true }), ...(r.skipped && { skipped: true }) } },
    });
    return {};
  } catch (e) {
    const why = errText(e);
    // رفض نهائي (400): بيتسجل في الطابور «بطّل» على طول (فالـbackfill مايرجّعوش)، والموظف يسجّله يدوي
    const permanent = isPermanent(e);
    let queued = false;
    try {
      // false = في الطابور أصلًا
      await enqueue({
        ticketId: i.ticketId, eventId: i.eventId, ticketNumber: i.ticketNumber, code, text: i.text, committee: i.committee || null,
        by: i.by, decidedAt: i.decidedAt, attempts: 1, lastError: why, nextAt: new Date(Date.now() + retryDelayMinutes(1) * 60_000),
        ...(permanent && { gaveUpAt: new Date() }),
      });
      queued = !permanent;
    } catch (qe) {
      console.error("[mersal-tickets] case decision enqueue failed:", qe);
    }
    await prisma.ticketEvent.create({
      data: {
        ticketId: i.ticketId, actorId: i.actorId, action: "case_decision_sync_failed",
        metadata: { code, error: why, ...ref, ...(queued && { queued: true }), ...(permanent && { final: true }) },
      },
    });
    return {
      warning: `${done}، لكن ${prelim ? "ماتسجلتش" : "ماتسجلش"} في سيستم الحالات${permanent ? "" : " لسه"}: ${why}` +
        (queued ? ` — هيتعاد لوحده كل شوية لمدة ${SYNC_RETRY_DAYS} أيام` : permanent ? ` — ${prelim ? "سجّلها" : "سجّله"} يدوي في ملف الحالة` : ""),
    };
  }
}

// بطّل يتعاد: سطر في سجل التذكرة (يبان للموظفين) + اللوج
async function giveUp(it: { id: string; ticketId: string; code: string; eventId: string | null; kind?: string }, why: string) {
  await prisma.caseDecisionSync.update({ where: { id: it.id }, data: { gaveUpAt: new Date(), lastError: why.slice(0, 1000) } });
  await prisma.ticketEvent.create({
    data: {
      ticketId: it.ticketId, actorId: null, action: it.kind === "medical" ? "case_medical_sync_failed" : "case_decision_sync_failed",
      metadata: { code: it.code, error: why, final: true, ...(it.eventId && { eventId: it.eventId }) },
    },
  });
  console.error(`[mersal-tickets] case decision sync gave up (${it.code}): ${why}`);
}

// إعادة اللي فشل — كل دقيقة من bootstrap. 20 في المرة، ولو سيستم الحالات مش بيرد خالص الدورة بتقف
let ticking = false;
export async function caseDecisionSyncTick(): Promise<void> {
  if (ticking || !caseDecisionSyncEnabled()) return;
  ticking = true;
  try {
    const now = new Date();
    const cutoff = new Date(now.getTime() - SYNC_RETRY_DAYS * 864e5);
    // عدّى عليه 7 أيام ولسه ماتسجلش → بطّل
    const expired = await prisma.caseDecisionSync.findMany({
      where: { doneAt: null, gaveUpAt: null, createdAt: { lt: cutoff } },
      select: { id: true, ticketId: true, code: true, eventId: true, lastError: true, kind: true },
      take: 20,
    });
    for (const it of expired) {
      await giveUp(it, `بعد ${SYNC_RETRY_DAYS} أيام من المحاولات${it.lastError ? ` — آخر سبب: ${it.lastError}` : ""}`);
    }
    // موافقات مبدئية كانت في الطابور قبل ما توقف (بطلب المدير) → بتتشال من غير ما تتبعت ومن غير سطر فشل
    await prisma.caseDecisionSync.updateMany({
      where: { doneAt: null, gaveUpAt: null, text: { startsWith: PRELIM_HEAD } },
      data: { gaveUpAt: now, lastError: "اتلغت — الموافقة المبدئية مابقتش بتتسجل في ملف الحالة" },
    });
    const due = await prisma.caseDecisionSync.findMany({
      where: { doneAt: null, gaveUpAt: null, nextAt: { lte: now }, createdAt: { gte: cutoff } },
      orderBy: { nextAt: "asc" },
      take: 20,
    });
    for (const it of due) {
      // حجز — لو فيه أكتر من عملية، واحدة بس اللي تبعت
      const claimed = await prisma.caseDecisionSync.updateMany({
        where: { id: it.id, doneAt: null, gaveUpAt: null, nextAt: it.nextAt },
        data: { nextAt: new Date(Date.now() + 10 * 60_000) },
      });
      if (!claimed.count) continue;
      const attempts = it.attempts + 1;
      try {
        const r = await pushCaseDecision(it.code, it.text, {
          ticketNumber: it.ticketNumber, by: it.by ?? "", committee: it.committee ?? "", at: it.decidedAt, kind: it.kind,
        });
        await prisma.caseDecisionSync.update({ where: { id: it.id }, data: { doneAt: new Date(), attempts, lastError: null } });
        await prisma.ticketEvent.create({
          data: {
            ticketId: it.ticketId, actorId: null, action: it.kind === "medical" ? "case_medical_synced" : "case_decision_synced",
            metadata: { code: it.code, retry: attempts, ...(it.eventId && { eventId: it.eventId }), ...(r.duplicate && { duplicate: true }), ...(r.skipped && { skipped: true }) },
          },
        });
      } catch (e) {
        const why = errText(e);
        if (isPermanent(e)) {
          await prisma.caseDecisionSync.update({ where: { id: it.id }, data: { attempts } });
          await giveUp(it, why);
          continue;
        }
        await prisma.caseDecisionSync.update({
          where: { id: it.id },
          data: { attempts, lastError: why, nextAt: new Date(Date.now() + retryDelayMinutes(attempts) * 60_000) },
        });
        if (isUnreachable(why)) break;
      }
    }
  } finally {
    ticking = false;
  }
}

// القرارات اللي اتاخدت من زرار التذكرة في آخر 30 يوم ومااتسجلتش في سيستم الحالات (فشلت، أو الربط ماكانش متظبط ساعتها،
// أو إرسالها اتقطع بإعادة تشغيل) بتتحط في الطابور بوقتها الأصلي — مرة مع كل تشغيل، ومن غير تكرار (eventId).
// before = لحظة تشغيل العملية دي: اللي قبلها مستحيل يكون إرساله لسه شغال (العملية القديمة وقفت). بيرجّع عدد اللي اتضاف
export async function backfillCaseDecisions(before?: Date, days = 30): Promise<number> {
  if (!caseDecisionSyncEnabled()) return 0;
  const now = Date.now();
  const limit = before ? before.getTime() : now - 10 * 60_000;
  const events = await prisma.ticketEvent.findMany({
    where: {
      createdAt: { gte: new Date(now - days * 864e5) },
      action: { in: ["mersal_preliminary", "mersal_decision", "case_decision_synced", "case_decision_sync_failed"] },
    },
    select: { id: true, ticketId: true, action: true, createdAt: true, metadata: true, actor: { select: { fullName: true } } },
    orderBy: { createdAt: "asc" },
    take: 20_000,
  });
  // القرارات النهائية بس — الموافقة المبدئية مابتتسجلش في ملف الحالة
  const missed = unsyncedDecisions(events).filter((e) => e.action === "mersal_decision" && e.createdAt.getTime() < limit);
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
    const text = finalCaseText({ label: s(m.label), amount: s(m.amount), rate: s(m.rate), duration: s(m.duration), committee: s(m.committee), text: s(m.comment) }, t.ticketNumber, by);
    if (await enqueue({
      ticketId: t.id, eventId: e.id, ticketNumber: t.ticketNumber, code, text, committee: s(m.committee) || null,
      by, decidedAt: e.createdAt, attempts: 0, nextAt: new Date(),
    })) added++;
  }
  return added;
}

// 🩺 تحديث طبيب المتابعة / طبيب الخط الساخن على التذكرة ← تعليق في «طبي» ملف الحالة في سيستم الحالات (بطلب المدير).
// نفس الطابور (kind=medical) — اللي يفشل بيتعاد لوحده. eventId = رقم التعليق (مايتبعتش مرتين)
export async function syncCaseMedical(i: {
  ticketId: string; ticketNumber: string; caseCode: string | null; commentId: string; at: Date; body: string; by: string; actorId: string; doctor?: string;
}): Promise<{ warning?: string }> {
  if (!caseDecisionSyncEnabled()) return {};
  const code = normalizeDigits(i.caseCode ?? "").trim();
  if (!code) return {};
  const text = medicalCaseText(i.body, i.ticketNumber, i.by, i.doctor);
  try {
    const r = await pushCaseDecision(code, text, { ticketNumber: i.ticketNumber, by: i.by, at: i.at, kind: "medical" });
    await prisma.ticketEvent.create({
      data: { ticketId: i.ticketId, actorId: i.actorId, action: "case_medical_synced", metadata: { code, commentId: i.commentId, ...(r.duplicate && { duplicate: true }), ...(r.skipped && { skipped: true }) } },
    });
    return {};
  } catch (e) {
    const why = errText(e);
    const permanent = isPermanent(e);
    let queued = false;
    try {
      await enqueue({
        kind: "medical", ticketId: i.ticketId, eventId: `cm:${i.commentId}`, ticketNumber: i.ticketNumber, code, text, committee: null,
        by: i.by, decidedAt: i.at, attempts: 1, lastError: why, nextAt: new Date(Date.now() + retryDelayMinutes(1) * 60_000),
        ...(permanent && { gaveUpAt: new Date() }),
      });
      queued = !permanent;
    } catch (qe) {
      console.error("[mersal-tickets] case medical enqueue failed:", qe);
    }
    await prisma.ticketEvent.create({
      data: {
        ticketId: i.ticketId, actorId: i.actorId, action: "case_medical_sync_failed",
        metadata: { code, error: why, commentId: i.commentId, ...(queued && { queued: true }), ...(permanent && { final: true }) },
      },
    });
    return { warning: `التحديث اتسجل على التذكرة، لكن ماتسجلش في الجزء الطبي في سيستم الحالات${permanent ? "" : " لسه"}: ${why}${queued ? " — هيتعاد لوحده" : ""}` };
  }
}
