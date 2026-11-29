import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { TEAM, TYPE_LABELS } from "@/lib/workflow";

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

  const [rows, members] = await Promise.all([
    prisma.ticketTeam.findMany({
      where: { teamId: team.id, access: "holder", ticket: { status: "pending", type: { not: "device_request" } } },
      orderBy: { addedAt: "asc" },
      take: 300,
      select: {
        addedAt: true,
        ticket: { select: { ticketNumber: true, caseCode: true, beneficiaryName: true, type: true, researchRequestType: true, researchDecision: true } },
      },
    }),
    prisma.user.findMany({
      where: { isActive: true, teams: { some: { teamId: team.id } } },
      select: { username: true },
    }),
  ]);

  const items = rows
    .filter((r) => r.ticket.caseCode?.trim())
    .map((r) => ({
      code: r.ticket.caseCode!.trim(),
      name: r.ticket.beneficiaryName,
      ticketNumber: r.ticket.ticketNumber,
      type: TYPE_LABELS[r.ticket.type],
      researchType: r.ticket.researchRequestType,
      researchAccepted: r.ticket.researchDecision === "accepted",
      since: r.addedAt.toISOString(),
    }));
  return Response.json({
    ok: true,
    members: members.map((m) => m.username.toLowerCase()),
    items,
    withoutCode: rows.length - items.length,
  });
}
