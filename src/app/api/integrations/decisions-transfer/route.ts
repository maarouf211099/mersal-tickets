import { revalidatePath } from "next/cache";
import { syncStageSla } from "@/lib/stage-sla";
import { prisma } from "@/lib/prisma";
import { notify, teamMemberIds } from "@/lib/notify";
import { TEAM } from "@/lib/workflow";
import { integrationAuthorized, integrationEnabled } from "@/lib/integration-auth";

export const dynamic = "force-dynamic";

// «↪️ نقل لطبيب المتابعة / طبيب الخط الساخن» من قايمة «في انتظار قرار طوارئ» في سيستم الحالات (بطلب المدير):
//   التذكرة اللي مش بتاعة قرارات مرسال بتتنقل بالسبب — الفرق اللي ماسكاها (holder) بتتشال والفريق المطلوب بيمسكها،
//   وبيتسجل حدث «decisions_released» فالتذكرة مابتفضلش في القايمة حتى لو عليها موافقة مبدئية (pending-decisions)
type Payload = { ticketNumber?: string; target?: string; note?: string; author?: string; authorName?: string };
const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export async function POST(req: Request) {
  if (!integrationEnabled()) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر" }, { status: 503 });
  if (!integrationAuthorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });
  const p = (await req.json().catch(() => null)) as Payload | null;
  if (!p) return Response.json({ ok: false, error: "بيانات غير صالحة" }, { status: 400 });
  const ticketNumber = clip(p.ticketNumber, 60);
  const target = p.target === "hotline" ? "hotline" : p.target === "followup" ? "followup" : null;
  const note = clip(p.note, 2000);
  if (!ticketNumber || !target) return Response.json({ ok: false, error: "رقم التذكرة أو الفريق ناقص" }, { status: 400 });
  if (note.length < 3) return Response.json({ ok: false, error: "اكتب سبب النقل" }, { status: 400 });

  const ticket = await prisma.ticket.findUnique({
    where: { ticketNumber },
    select: {
      id: true, ticketNumber: true, status: true, mersalPrelimAt: true, mersalDecision: true,
      teams: { select: { teamId: true, access: true, team: { select: { code: true, name: true } } } },
    },
  });
  if (!ticket || ticket.status !== "pending") return Response.json({ ok: false, error: "التذكرة مش موجودة أو مقفولة" }, { status: 404 });
  const holders = ticket.teams.filter((t) => t.access === "holder");
  const atDecisions = holders.some((t) => t.team.code === TEAM.MERSAL_DECISIONS);
  const prelimWaiting = !!ticket.mersalPrelimAt && !ticket.mersalDecision;
  if (!atDecisions && !prelimWaiting) return Response.json({ ok: false, error: "التذكرة مابقتش في «في انتظار قرار طوارئ» — حد حرّكها قبلك" }, { status: 409 });

  const team = await prisma.team.findUnique({ where: { code: target === "hotline" ? TEAM.HOTLINE_DOCTOR : TEAM.FOLLOWUP_DOCTOR } });
  if (!team) return Response.json({ ok: false, error: "الفريق المطلوب مش متعرّف في نظام التذاكر" }, { status: 500 });

  const username = clip(p.author, 120).toLowerCase();
  const user = username ? await prisma.user.findFirst({
    where: { isActive: true, OR: [{ username }, { username: { startsWith: `${username}@` } }] }, select: { id: true, fullName: true },
  }) : null;
  const byName = user?.fullName ?? (clip(p.authorName, 120) || clip(p.author, 120) || "سيستم الحالات");
  const authorId = user?.id
    ?? (await prisma.user.findFirst({ where: { role: "manager", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!authorId) return Response.json({ ok: false, error: "مفيش مدير في نظام التذاكر يتسجل باسمه الإجراء" }, { status: 500 });

  const from = holders.filter((t) => t.teamId !== team.id);
  const already = holders.some((t) => t.teamId === team.id) && !from.length;
  await prisma.$transaction([
    ...from.map((t) => prisma.ticketTeam.delete({ where: { ticketId_teamId: { ticketId: ticket.id, teamId: t.teamId } } })),
    prisma.ticketTeam.upsert({
      where: { ticketId_teamId: { ticketId: ticket.id, teamId: team.id } },
      update: { access: "holder" }, create: { ticketId: ticket.id, teamId: team.id, access: "holder" },
    }),
    ...(already ? [] : [prisma.ticket.update({ where: { id: ticket.id }, data: { assignedToId: null, receivedAt: null, receivedById: null } })]),
    prisma.ticketComment.create({ data: { ticketId: ticket.id, authorId, kind: "note", body: `↪️ قرارات مرسال نقلتها لـ${team.name}: ${note}\n— من سيستم الحالات بواسطة ${byName}` } }),
    prisma.ticketEvent.create({
      data: { ticketId: ticket.id, actorId: user?.id ?? null, action: "transferred", metadata: { from: from.map((t) => t.team.name), to: team.name, note, source: "cases-decisions", by: byName } },
    }),
    prisma.ticketEvent.create({ data: { ticketId: ticket.id, actorId: user?.id ?? null, action: "decisions_released", metadata: { to: team.name, note, by: byName } } }),
  ]);
  if (!already) await notify({ userIds: await teamMemberIds([team.id], user?.id), ticketId: ticket.id, type: "transferred", title: `↪️ قرارات مرسال نقلت ${ticket.ticketNumber} لـ${team.name} — ${note.slice(0, 80)}` });
  await syncStageSla(ticket.id).catch(() => {});
  revalidatePath(`/tickets/${ticket.id}`); revalidatePath("/tickets"); revalidatePath("/dashboard");
  return Response.json({ ok: true, ticketNumber: ticket.ticketNumber, to: team.name, message: `التذكرة ${ticket.ticketNumber} اتنقلت لـ ${team.name}` });
}
