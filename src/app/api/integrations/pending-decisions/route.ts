import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { TEAM, TYPE_LABELS, normalizeDigits } from "@/lib/workflow";

export const dynamic = "force-dynamic";

// سيستم الحالات بيسأل هنا: إيه الحالات اللي مستنية «قرار طوارئ» (التذاكر اللي عند قرارات مرسال دلوقتي)
// ومين أعضاء فريق القرارات (علشان القايمة تظهر لهم بس). الحماية بنفس السر المشترك CASES_WEBHOOK_SECRET.
function authorized(req: Request): boolean {
  const secret = process.env.CASES_WEBHOOK_SECRET?.trim() ?? "";
  const got = req.headers.get("x-integration-secret")?.trim() ?? "";
  if (secret.length < 16 || !got) return false;
  const a = Buffer.from(secret), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!process.env.CASES_WEBHOOK_SECRET) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر" }, { status: 503 });
  if (!authorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });

  const team = await prisma.team.findUnique({ where: { code: TEAM.MERSAL_DECISIONS }, select: { id: true } });
  if (!team) return Response.json({ ok: true, members: [], items: [], withoutCode: 0 });

  const [rows, members, prelim] = await Promise.all([
    prisma.ticketTeam.findMany({
      where: { teamId: team.id, access: "holder", ticket: { status: "pending", type: { not: "device_request" } } },
      orderBy: { addedAt: "asc" },
      take: 300,
      select: {
        addedAt: true,
        ticket: { select: { ticketNumber: true, caseCode: true, beneficiaryName: true, type: true, researchRequestType: true, researchDecision: true, slaClass: true, stages: { where: { stage: "decisions", endedAt: null }, select: { dueAt: true }, take: 1 } } },
      },
    }),
    prisma.user.findMany({
      where: { isActive: true, teams: { some: { teamId: team.id } } },
      select: { username: true },
    }),
    // موافقة مبدئية ولسه من غير قرار نهائي — كملت لطبيب المتابعة بس لسه مستنية القرار
    prisma.ticket.findMany({
      // اللي قرارات مرسال نقلتها لطبيب المتابعة / الخط الساخن (decisions-transfer) مابتفضلش هنا
      where: { status: "pending", type: { not: "device_request" }, mersalPrelimAt: { not: null }, mersalDecision: null, events: { none: { action: "decisions_released" } } },
      orderBy: { mersalPrelimAt: "asc" },
      take: 300,
      select: { ticketNumber: true, caseCode: true, beneficiaryName: true, type: true, researchRequestType: true, researchDecision: true, slaClass: true,
                stages: { where: { stage: "decisions", endedAt: null }, select: { dueAt: true }, take: 1 },
                mersalPrelimAt: true, mersalPrelimText: true, mersalPrelimBy: true },
    }),
  ]);

  // التذاكر اللي من غير كود حالة (فاضي أو «لا يوجد» أو «-») بتيجي برضه بـ noCode — سيستم الحالات بيكتب القرار
  // عليها برقم التذكرة بدل ما يفتح ملف حالة
  type Item = {
    code: string; noCode: boolean; name: string; ticketNumber: string; type: string;
    researchType: string | null; researchAccepted: boolean; since: string;
    preliminary: boolean; prelimText?: string; prelimBy?: string;
    slaClass: string | null; stageDue: string | null; // تصنيف الـSLA وموعد نهاية مهلة القرارات
  };
  const items: Item[] = rows
    .map((r) => {
      const code = normalizeDigits(r.ticket.caseCode ?? "").replace(/\D/g, "");
      return { r, code };
    })
    .map(({ r, code }) => ({
      code,
      noCode: !code,
      name: r.ticket.beneficiaryName,
      ticketNumber: r.ticket.ticketNumber,
      type: TYPE_LABELS[r.ticket.type],
      researchType: r.ticket.researchRequestType,
      researchAccepted: r.ticket.researchDecision === "accepted",
      since: r.addedAt.toISOString(),
      preliminary: false,
      slaClass: r.ticket.slaClass, stageDue: r.ticket.stages[0]?.dueAt.toISOString() ?? null,
    }));
  const seen = new Set(items.map((x) => x.ticketNumber));
  for (const t of prelim) {
    if (seen.has(t.ticketNumber)) continue;
    const code = normalizeDigits(t.caseCode ?? "").replace(/\D/g, "");
    items.push({
      code, noCode: !code, name: t.beneficiaryName, ticketNumber: t.ticketNumber, type: TYPE_LABELS[t.type],
      researchType: t.researchRequestType, researchAccepted: t.researchDecision === "accepted",
      since: (t.mersalPrelimAt ?? new Date()).toISOString(),
      preliminary: true, prelimText: t.mersalPrelimText ?? "", prelimBy: t.mersalPrelimBy ?? "",
      slaClass: t.slaClass, stageDue: t.stages[0]?.dueAt.toISOString() ?? null,
    });
  }
  return Response.json({
    ok: true,
    members: members.map((m) => m.username.toLowerCase()),
    items,
    withoutCode: items.filter((x) => x.noCode).length,
  });
}
