import { prisma } from "@/lib/prisma";
import { TEAM, TYPE_LABELS, normalizeDigits } from "@/lib/workflow";
import { integrationAuthorized, integrationEnabled } from "@/lib/integration-auth";

export const dynamic = "force-dynamic";

// سيستم الحالات بيسأل هنا: إيه الحالات اللي عند الأبحاث دلوقتي (بحث / إعادة مناقشة / استبيان)،
// ومين أعضاء فريق الأبحاث (علشان القايمة تظهر لهم بس). نفس السر المشترك بتاع القرارات.
export async function GET(req: Request) {
  if (!integrationEnabled()) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر" }, { status: 503 });
  if (!integrationAuthorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });

  const team = await prisma.team.findUnique({ where: { code: TEAM.RESEARCH }, select: { id: true } });
  if (!team) return Response.json({ ok: true, members: [], items: [] });
  const [rows, members] = await Promise.all([
    prisma.ticketTeam.findMany({
      where: { teamId: team.id, access: "holder", ticket: { status: "pending", type: { notIn: ["device_request", "donation"] } } },
      orderBy: { addedAt: "asc" },
      take: 500,
      select: {
        addedAt: true,
        ticket: { select: { ticketNumber: true, caseCode: true, beneficiaryName: true, phone1: true, phone2: true, description: true, type: true, researchRequestType: true, triageLevel: true, slaClass: true, stages: { where: { stage: "research", endedAt: null }, select: { dueAt: true }, take: 1 } } },
      },
    }),
    prisma.user.findMany({ where: { isActive: true, teams: { some: { teamId: team.id } } }, select: { username: true } }),
  ]);
  const items = rows.map((r) => {
    const code = normalizeDigits(r.ticket.caseCode ?? "").replace(/\D/g, "");
    return {
      code, noCode: !code,
      name: r.ticket.beneficiaryName,
      // رقم الموبايل وتفاصيل التذكرة — تاب «الطوارئ» في الأبحاث بيعرضهم (الاستبيان بييجي من غير كود: الاسم والموبايل بس)
      phone: [r.ticket.phone1, r.ticket.phone2].map((x) => (x ?? "").trim()).filter(Boolean).join(" / "),
      details: (r.ticket.description ?? "").trim().slice(0, 600),
      ticketNumber: r.ticket.ticketNumber,
      type: TYPE_LABELS[r.ticket.type],
      emergency: r.ticket.type === "emergency" || r.ticket.triageLevel === "emergency",
      // اللي من غير نوع (قديم) بيتحسب «بحث»
      researchType: r.ticket.researchRequestType || "بحث",
      // تصنيف الـSLA (A/B/C) وموعد نهاية مهلة الأبحاث — فاضيين للتذاكر القديمة
      slaClass: r.ticket.slaClass, stageDue: r.ticket.stages[0]?.dueAt.toISOString() ?? null,
      since: r.addedAt.toISOString(),
    };
  });
  return Response.json({ ok: true, members: members.map((m) => m.username.toLowerCase()), items });
}
