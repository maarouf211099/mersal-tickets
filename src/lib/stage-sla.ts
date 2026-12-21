import "server-only";
import { prisma } from "./prisma";
import { getSettings } from "./settings";
import { notify, teamMemberIds } from "./notify";
import {
  STAGE_LABELS, STAGE_SLA_MINUTES, STAGE_TEAM, isSlaClass, planStages, stageMinutes,
  type SlaClass, type StageKey, type StageSla,
} from "./workflow";

// مهلة المراحل لتذاكر الطوارئ اللي ليها تصنيف A/B/C: بنقرا حالة التذكرة ونظبط صفوف TicketStage عليها.
// بتتنادى بعد أي حركة على التذكرة، ومن الـtick كل دقيقة كشبكة أمان، وقبل عرض صفحة التذكرة.
export async function syncStageSla(ticketId: string, sla?: StageSla, now: Date = new Date()): Promise<void> {
  const t = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true, status: true, closedAt: true, slaClass: true, mersalDecision: true, mersalDecidedAt: true, mersalPrelimAt: true, researchDecision: true,
      teams: { where: { access: "holder" }, select: { team: { select: { code: true } } } },
      teamVisits: { select: { lastAt: true, team: { select: { code: true } } } },
      stages: { select: { id: true, stage: true, startedAt: true, endedAt: true } },
    },
  });
  if (!t || !isSlaClass(t.slaClass)) return;
  const cls: SlaClass = t.slaClass;
  const visitAt: Partial<Record<string, Date>> = {};
  for (const v of t.teamVisits) if (v.team.code) visitAt[v.team.code] = v.lastAt;
  const finalDecisionAt = t.mersalDecision && t.mersalDecidedAt ? t.mersalDecidedAt : null;
  const plan = planStages({
    closed: t.status === "closed", closedAt: t.closedAt, holderCodes: t.teams.map((x) => x.team.code), visitAt,
    // prelimPending = فيه موافقة مبدئية ولسه القرار النهائي بتاعها ماتسجلش (قرار نهائي أقدم منها مايتحسبش)
    finalDecisionAt, prelimAt: t.mersalPrelimAt,
    prelimPending: !!t.mersalPrelimAt && (!finalDecisionAt || finalDecisionAt.getTime() < t.mersalPrelimAt.getTime()),
    stages: t.stages, researchDecision: t.researchDecision,
  }, now);
  if (!plan.end.length && !plan.start.length) return;
  const minutes = sla ?? (await getSettings()).stageSla;
  await prisma.$transaction([
    ...plan.end.map((e) => prisma.ticketStage.updateMany({ where: { ticketId, stage: e.stage, endedAt: null }, data: { endedAt: e.at } })),
    // skipDuplicates: لو نداء تاني سبق وسجّل نفس المرحلة في نفس اللحظة، ما تتكررش
    prisma.ticketStage.createMany({
      skipDuplicates: true,
      data: plan.start.map((s) => ({ ticketId, stage: s.stage, slaClass: cls, startedAt: s.at, dueAt: new Date(s.at.getTime() + stageMinutes(cls, s.stage, minutes) * 60_000) })),
    }),
  ]);
}

// من غير await: للأكشنز اللي مش عايزين نأخّر ردّها — الـtick بيلحق أي حاجة تفوت
export function syncStageSlaSoon(ticketId: string) {
  void syncStageSla(ticketId).catch((e) => console.error("[mersal-tickets] stage SLA sync failed:", e));
}

// تغيير التصنيف: المراحل المفتوحة تتحسب مهلتها بالتصنيف الجديد من نفس وقت البداية
export async function applySlaClass(ticketId: string, cls: SlaClass): Promise<void> {
  const sla = (await getSettings()).stageSla;
  const open = await prisma.ticketStage.findMany({ where: { ticketId, endedAt: null } });
  await prisma.$transaction([
    prisma.ticket.update({ where: { id: ticketId }, data: { slaClass: cls } }),
    ...open.map((s) => prisma.ticketStage.update({
      where: { id: s.id },
      data: { slaClass: cls, dueAt: new Date(s.startedAt.getTime() + stageMinutes(cls, s.stage as StageKey, sla) * 60_000), notifiedAt: null },
    })),
  ]);
  await syncStageSla(ticketId, sla);
}

// مهلة القرارات بقت بتتقفل عند الموافقة المبدئية (بطلب المدير): المراحل اللي اتقفلت قبل التحديث عند القرار النهائي
// وكان فيها موافقة مبدئية قبله ← نهايتها ترجع لوقت الموافقة المبدئية (عشان التقارير). مرة لكل تشغيل، وتكرارها مابيغيّرش حاجة.
let prelimEndFixed = false;
async function fixDecisionsEndAtPrelim(): Promise<void> {
  if (prelimEndFixed) return;
  prelimEndFixed = true;
  try {
    const n = await prisma.$executeRaw`
      UPDATE "TicketStage" s SET "endedAt" = t."mersalPrelimAt"
      FROM "Ticket" t
      WHERE s."ticketId" = t."id" AND s."stage" = 'decisions' AND t."mersalPrelimAt" IS NOT NULL
        AND t."mersalPrelimAt" >= s."startedAt" AND s."endedAt" > t."mersalPrelimAt"`;
    if (n) console.log(`[mersal-tickets] decisions SLA: ${n} stage(s) now end at the preliminary approval`);
  } catch (e) {
    prelimEndFixed = false;
    console.error("[mersal-tickets] decisions SLA prelim fix failed:", e);
  }
}

// كل دقيقة: نظبط المراحل لكل التذاكر اللي ليها تصنيف، ونبعت إشعار مرة واحدة لكل مرحلة عدّت مهلتها
export async function stageSlaTick(): Promise<void> {
  const now = new Date();
  await fixDecisionsEndAtPrelim();
  const sla = (await getSettings()).stageSla ?? STAGE_SLA_MINUTES;
  const active = await prisma.ticket.findMany({
    where: { slaClass: { not: null }, OR: [{ status: "pending" }, { stages: { some: { endedAt: null } } }] },
    select: { id: true }, take: 1000,
  });
  for (const t of active) await syncStageSla(t.id, sla, now);

  const late = await prisma.ticketStage.findMany({
    where: { endedAt: null, notifiedAt: null, dueAt: { lt: now } },
    select: { id: true, stage: true, slaClass: true, ticket: { select: { id: true, ticketNumber: true, beneficiaryName: true, caseCode: true, assignedToId: true } } },
    take: 200,
  });
  for (const s of late) {
    const claimed = await prisma.ticketStage.updateMany({ where: { id: s.id, notifiedAt: null }, data: { notifiedAt: now } });
    if (claimed.count === 0) continue;
    const stage = s.stage as StageKey;
    const team = await prisma.team.findUnique({ where: { code: STAGE_TEAM[stage] }, select: { id: true } });
    await prisma.ticketEvent.create({ data: { ticketId: s.ticket.id, action: "stage_sla_breached", metadata: { stage, label: STAGE_LABELS[stage], slaClass: s.slaClass } } });
    await notify({
      userIds: [...(team ? await teamMemberIds([team.id]) : []), ...(s.ticket.assignedToId ? [s.ticket.assignedToId] : [])],
      ticketId: s.ticket.id, type: "sla_breached",
      title: `⏰ مهلة ${STAGE_LABELS[stage]} (تصنيف ${s.slaClass}) عدّت: ${s.ticket.ticketNumber}`,
      body: `${s.ticket.beneficiaryName}${s.ticket.caseCode?.trim() ? ` — كود ${s.ticket.caseCode.trim()}` : ""}`,
    });
  }
}
