import "server-only";
import { prisma } from "./prisma";
import { notify, teamMemberIds } from "./notify";
import { casesEnabled, pushCaseDecision } from "./cases";
import {
  MERSAL_DECISION_LABELS, SPONSOR_RATES, TEAM, mersalDecisionTarget, normalizeDigits, slaDeadlineAfterTransfer,
  type MersalDecision,
} from "./workflow";

// قرار قرارات مرسال (تكفل / استبعاد / غلق) — منطق واحد بيستخدمه زرار التذكرة والقرار اللي جاي من سيستم الحالات.
// الملف ده مش "use server" عن قصد: مايتناداش من المتصفح، بس من الأكشن (بعد الصلاحيات) أو من الـwebhook (بعد السر).

export type DecisionInput = {
  decision: MersalDecision; text: string; amount: string; rate: string; duration: string; committee: string;
  // تكفل بمشاركة / دون مشاركة (سيستم الحالات بيبعتها). فاضية = تكفل عادي (زرار التذكرة)
  share: "" | "with" | "without";
};

// «تكفل دون مشاركة»: نص القرار بس — مفيش قيمة ولا معدل ولا مدة
export const NO_SHARE_AMOUNT = "دون مشاركة";

export function decisionLabel(d: Pick<DecisionInput, "decision" | "share">): string {
  if (d.decision === "sponsor" && d.share === "without") return "تكفل دون مشاركة";
  if (d.decision === "sponsor" && d.share === "with") return "تكفل بمشاركة";
  return MERSAL_DECISION_LABELS[d.decision];
}

export function validateDecision(raw: {
  decision: string; text?: string; amount?: string; rate?: string; duration?: string; committee?: string; share?: string;
}): { ok: true; data: DecisionInput } | { ok: false; error: string } {
  const decision = raw.decision as MersalDecision;
  if (!(decision in MERSAL_DECISION_LABELS)) return { ok: false, error: "قرار غير صحيح" };
  const text = (raw.text ?? "").trim().slice(0, 4000);
  const sponsor = decision === "sponsor";
  const committee = (raw.committee ?? "").split(/[,،]/).map((s) => s.trim()).filter(Boolean).join("، ").slice(0, 1000);
  if (sponsor && raw.share === "without") {
    if (text.length < 3) return { ok: false, error: "اكتب نص القرار" };
    return { ok: true, data: { decision, text, amount: "", rate: "", duration: "", committee, share: "without" } };
  }
  const share: DecisionInput["share"] = sponsor && raw.share === "with" ? "with" : "";
  const amount = sponsor ? (raw.amount ?? "").trim().slice(0, 200) : "";
  const rate = sponsor ? (raw.rate ?? "").trim() : "";
  const duration = sponsor ? (raw.duration ?? "").trim().slice(0, 200) : "";
  if (!sponsor && text.length < 3) return { ok: false, error: "اكتب سبب القرار" };
  if (sponsor && !amount) return { ok: false, error: "اكتب قيمة المساهمة" };
  if (sponsor && !(SPONSOR_RATES as readonly string[]).includes(rate)) return { ok: false, error: "اختار معدل المساهمة: مرة واحدة أو متكرر (يوميًا / شهريًا)" };
  if (sponsor && !duration) return { ok: false, error: "اكتب مدة القرار" };
  return { ok: true, data: { decision, text, amount, rate, duration, committee, share } };
}

export function decisionText(d: DecisionInput): string {
  const label = decisionLabel(d);
  return [
    `قرار مرسال: ${label}`,
    d.amount && `قيمة المساهمة: ${d.amount}`,
    d.rate && `معدل المساهمة: ${d.rate}`,
    d.duration && `مدة القرار: ${d.duration}`,
    d.committee && `أعضاء اللجنة: ${d.committee}`,
    d.text,
  ].filter(Boolean).join("\n");
}

type TicketLite = { id: string; ticketNumber: string; type: string; caseCode: string | null };

// بينفّذ القرار على تذكرة عند قرارات مرسال: بيشيلها من القرارات ويحوّلها، ويسجّل القرار والتعليق والإشعار
export async function applyMersalDecision(
  ticket: TicketLite, d: DecisionInput,
  actor: { userId: string | null; name: string },
  opts: { source: "tickets" | "cases" },
): Promise<{ warning?: string }> {
  const target = await prisma.team.findUnique({ where: { code: mersalDecisionTarget(d.decision) } });
  const decisions = await prisma.team.findUnique({ where: { code: TEAM.MERSAL_DECISIONS } });
  if (!target || !decisions) throw new Error("فرق قرارات مرسال / طبيب المتابعة / Admin الطوارئ غير معرَّفة — راجع صفحة الفرق");

  // التعليق لازم يبقى له صاحب: صاحب القرار لو ليه حساب هنا، وإلا أول مدير
  const authorId = actor.userId
    ?? (await prisma.user.findFirst({ where: { role: "manager", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!authorId) throw new Error("مفيش مدير في نظام التذاكر يتسجل باسمه القرار");

  const label = decisionLabel(d);
  const body = decisionText(d) + (opts.source === "cases" ? `\n— من سيستم الحالات بواسطة ${actor.name}` : "");
  const now = new Date();
  const newDeadline = slaDeadlineAfterTransfer(ticket.type as never, target.code, now);

  await prisma.$transaction(async (tx) => {
    await tx.ticketTeam.deleteMany({ where: { ticketId: ticket.id, teamId: decisions.id } });
    await tx.ticketTeam.upsert({
      where: { ticketId_teamId: { ticketId: ticket.id, teamId: target.id } },
      update: { access: "holder" }, create: { ticketId: ticket.id, teamId: target.id, access: "holder" },
    });
    await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        mersalDecision: d.decision, mersalDecidedAt: now, mersalDecidedById: actor.userId,
        sponsorAmount: d.share === "without" ? NO_SHARE_AMOUNT : (d.amount || null), sponsorRate: d.rate || null, decisionDuration: d.duration || null,
        decisionCommittee: d.committee || null, decisionSource: opts.source,
        receivedAt: null, receivedById: null, assignedToId: null,
        ...(newDeadline && { slaDeadline: newDeadline, slaBreachNotifiedAt: null }),
      },
    });
    await tx.ticketComment.create({ data: { ticketId: ticket.id, authorId, kind: "note", body } });
    await tx.ticketEvent.create({
      data: {
        ticketId: ticket.id, actorId: actor.userId, action: "mersal_decision",
        metadata: {
          decision: d.decision, label, to: target.name, comment: d.text || null, source: opts.source,
          ...(opts.source === "cases" && { by: actor.name }),
          ...(d.amount && { amount: d.amount, rate: d.rate, duration: d.duration }),
          ...(d.share && { share: d.share }),
          ...(d.committee && { committee: d.committee }),
        },
      },
    });
  });

  // قرار اتاخد هنا → بيتسجل في قرارات الحالة في سيستم الحالات. قرار جاي من هناك ما بيترجعش (علشان ما يتكررش)
  let warning: string | undefined;
  if (opts.source === "tickets") {
    const caseCode = normalizeDigits(ticket.caseCode ?? "").trim();
    if (caseCode && casesEnabled()) {
      try {
        await pushCaseDecision(caseCode, `${decisionText(d)}\n— من نظام التذاكر (${ticket.ticketNumber}) بواسطة ${actor.name}`);
        await prisma.ticketEvent.create({ data: { ticketId: ticket.id, actorId: actor.userId, action: "case_decision_synced", metadata: { code: caseCode } } });
      } catch (e) {
        const why = e instanceof Error ? e.message : "خطأ غير معروف";
        warning = `القرار اتسجل على التذكرة، لكن ماتسجلش في سيستم الحالات: ${why}`;
        await prisma.ticketEvent.create({ data: { ticketId: ticket.id, actorId: actor.userId, action: "case_decision_sync_failed", metadata: { code: caseCode, error: why } } });
      }
    } else if (!caseCode && casesEnabled()) {
      warning = "القرار اتسجل على التذكرة بس — التذكرة مفيهاش كود حالة علشان يتسجل في سيستم الحالات";
    }
  }

  await notify({
    userIds: await teamMemberIds([target.id], actor.userId ?? undefined),
    ticketId: ticket.id, type: "transfer",
    title: d.decision === "sponsor" && d.share === "without"
      ? `✅ قرار مرسال: تكفل دون مشاركة — ${ticket.ticketNumber} عند طبيب المتابعة`
      : d.decision === "sponsor"
      ? `✅ قرار مرسال: تكفل (${d.amount} — ${d.rate}) — ${ticket.ticketNumber} عند طبيب المتابعة`
      : `📞 قرار مرسال: ${label} — بلّغ الحالة (${ticket.ticketNumber})`,
    body: d.text || undefined,
  });
  return { warning };
}
