import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { notify, teamMemberIds } from "@/lib/notify";
import { TEAM } from "@/lib/workflow";
import { integrationAuthorized, integrationEnabled } from "@/lib/integration-auth";

export const dynamic = "force-dynamic";

// إجراء الأبحاث من سيستم الحالات على تذكرة عندها:
//   decisions — تتحول لقرارات مرسال ومعاها خلاصة البحث وتوصيته (بتتسجل تحديث على التذكرة)
//   emergency — ترجع لخط طوارئ مرسال بالسبب (مثلًا الكومنت سيستم مش مكتوب) يكملوه ويبعتوها تاني
type Payload = {
  ticketNumber?: string; action?: string; conclusions?: string; recommendation?: string; note?: string;
  author?: string; authorName?: string;
};

const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export async function POST(req: Request) {
  if (!integrationEnabled()) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر" }, { status: 503 });
  if (!integrationAuthorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });
  const p = (await req.json().catch(() => null)) as Payload | null;
  if (!p) return Response.json({ ok: false, error: "بيانات غير صالحة" }, { status: 400 });

  const ticketNumber = clip(p.ticketNumber, 60);
  const action = p.action === "decisions" ? "decisions" : p.action === "emergency" ? "emergency" : null;
  if (!ticketNumber || !action) return Response.json({ ok: false, error: "رقم التذكرة أو الإجراء ناقص" }, { status: 400 });
  const conclusions = clip(p.conclusions, 4000), recommendation = clip(p.recommendation, 4000), note = clip(p.note, 2000);
  if (action === "decisions" && !conclusions && !recommendation) return Response.json({ ok: false, error: "مفيش بحث (خلاصة أو توصية) يتبعت مع التذكرة" }, { status: 400 });
  if (action === "emergency" && note.length < 3) return Response.json({ ok: false, error: "اكتب سبب الرجوع للطوارئ" }, { status: 400 });

  const ticket = await prisma.ticket.findUnique({
    where: { ticketNumber },
    select: { id: true, ticketNumber: true, status: true, type: true, researchDecision: true, teams: { select: { teamId: true, access: true, team: { select: { code: true, name: true } } } } },
  });
  if (!ticket || ticket.status !== "pending") return Response.json({ ok: false, error: "التذكرة مش موجودة أو مقفولة" }, { status: 404 });
  const research = ticket.teams.find((t) => t.access === "holder" && t.team.code === TEAM.RESEARCH);
  if (!research) return Response.json({ ok: false, error: "التذكرة مابقتش عند الأبحاث — حد حرّكها قبلك" }, { status: 409 });
  const target = await prisma.team.findUnique({ where: { code: action === "decisions" ? TEAM.MERSAL_DECISIONS : TEAM.EMERGENCY_HOTLINE } });
  if (!target) return Response.json({ ok: false, error: "الفريق المطلوب مش متعرّف في نظام التذاكر" }, { status: 500 });

  // صاحب الإجراء: لو له حساب هنا بنفس اسم المستخدم بيتسجل باسمه، وإلا التعليق بيتسجل باسم أول مدير
  const username = clip(p.author, 120).toLowerCase();
  const user = username ? await prisma.user.findFirst({
    where: { isActive: true, OR: [{ username }, { username: { startsWith: `${username}@` } }] }, select: { id: true, fullName: true },
  }) : null;
  const byName = user?.fullName ?? (clip(p.authorName, 120) || clip(p.author, 120) || "سيستم الحالات");
  const authorId = user?.id
    ?? (await prisma.user.findFirst({ where: { role: "manager", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!authorId) return Response.json({ ok: false, error: "مفيش مدير في نظام التذاكر يتسجل باسمه الإجراء" }, { status: 500 });

  const body = action === "decisions"
    ? ["🔬 بحث الحالة — اتحوّلت لقرارات مرسال", conclusions && `الخلاصة: ${conclusions}`, recommendation && `التوصية: ${recommendation}`, note && `ملاحظة: ${note}`, `— من سيستم الحالات بواسطة ${byName}`].filter(Boolean).join("\n")
    : `↩️ رجعت من الأبحاث للطوارئ: ${note}\n— من سيستم الحالات بواسطة ${byName}`;

  await prisma.$transaction([
    prisma.ticketTeam.delete({ where: { ticketId_teamId: { ticketId: ticket.id, teamId: research.teamId } } }),
    prisma.ticketTeam.upsert({
      where: { ticketId_teamId: { ticketId: ticket.id, teamId: target.id } },
      update: { access: "holder" }, create: { ticketId: ticket.id, teamId: target.id, access: "holder" },
    }),
    prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        assignedToId: null, receivedAt: null, receivedById: null,
        // قرار الأبحاث المعلّق بيتلغي زي التحويل اليدوي من الأبحاث
        ...(ticket.researchDecision === "pending" && { researchDecision: null }),
      },
    }),
    prisma.ticketComment.create({ data: { ticketId: ticket.id, authorId, kind: "note", body } }),
    prisma.ticketEvent.create({
      data: {
        ticketId: ticket.id, actorId: user?.id ?? null, action: "transferred",
        metadata: { from: [research.team.name], to: target.name, note: action === "emergency" ? note : (note || "بحث الحالة من سيستم الحالات"), source: "cases", by: byName },
      },
    }),
  ]);
  await notify({
    userIds: await teamMemberIds([target.id], user?.id),
    ticketId: ticket.id, type: "transferred",
    title: action === "decisions"
      ? `🔬 الأبحاث حوّلت ${ticket.ticketNumber} لقرارات مرسال ومعاها البحث`
      : `↩️ الأبحاث رجّعت ${ticket.ticketNumber} للطوارئ — ${note.slice(0, 80)}`,
  });
  revalidatePath(`/tickets/${ticket.id}`); revalidatePath("/tickets"); revalidatePath("/dashboard");
  return Response.json({ ok: true, ticketNumber: ticket.ticketNumber, to: target.name, message: `التذكرة ${ticket.ticketNumber} اتحوّلت لـ ${target.name}` });
}
