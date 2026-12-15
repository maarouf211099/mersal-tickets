import { revalidatePath } from "next/cache";
import { syncStageSla } from "@/lib/stage-sla";
import { prisma } from "@/lib/prisma";
import { notify, teamMemberIds } from "@/lib/notify";
import { TEAM } from "@/lib/workflow";
import { integrationAuthorized, integrationEnabled } from "@/lib/integration-auth";

export const dynamic = "force-dynamic";

// إجراء الأبحاث من سيستم الحالات على تذكرة عندها:
//   decisions — تتحول لقرارات مرسال ومعاها خلاصة البحث وتوصيته (بتتسجل تحديث على التذكرة)
//   emergency — «رجوع لطبيب المتابعة» (بطلب المدير — كانت بترجع لخط طوارئ مرسال): بالسبب اللي الباحث كتبه، يكمّل اللي ناقص ويرجّعها للأبحاث
//               (المفتاح فضل "emergency" علشان سيستم الحالات — ومهلة الأبحاث مابتقفش وهي عند طبيب المتابعة، زي الرجوع للطوارئ زمان)
//   hotline   — «رجوع لطبيب الخط الساخن» (بطلب المدير): نفس الرجوع بالسبب بس لفريق طبيب الخط الساخن
//   close     — التذكرة بتتقفل بالسبب اللي الباحث كتبه (نص) — سبب الإغلاق «غلق من الأبحاث» والتفاصيل = النص
type Payload = {
  ticketNumber?: string; action?: string; conclusions?: string; recommendation?: string; note?: string;
  author?: string; authorName?: string;
};

const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const RESEARCH_CLOSE_CATEGORY = "غلق من الأبحاث";

export async function POST(req: Request) {
  if (!integrationEnabled()) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر" }, { status: 503 });
  if (!integrationAuthorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });
  const p = (await req.json().catch(() => null)) as Payload | null;
  if (!p) return Response.json({ ok: false, error: "بيانات غير صالحة" }, { status: 400 });

  const ticketNumber = clip(p.ticketNumber, 60);
  const action = p.action === "decisions" ? "decisions" : p.action === "emergency" ? "emergency" : p.action === "hotline" ? "hotline" : p.action === "close" ? "close" : null;
  if (!ticketNumber || !action) return Response.json({ ok: false, error: "رقم التذكرة أو الإجراء ناقص" }, { status: 400 });
  const conclusions = clip(p.conclusions, 4000), recommendation = clip(p.recommendation, 4000), note = clip(p.note, 2000);
  if (action === "decisions" && !conclusions && !recommendation) return Response.json({ ok: false, error: "مفيش بحث (خلاصة أو توصية) يتبعت مع التذكرة" }, { status: 400 });
  if (action === "emergency" && note.length < 3) return Response.json({ ok: false, error: "اكتب سبب الرجوع لطبيب المتابعة" }, { status: 400 });
  if (action === "hotline" && note.length < 3) return Response.json({ ok: false, error: "اكتب سبب الرجوع لطبيب الخط الساخن" }, { status: 400 });
  if (action === "close" && note.length < 3) return Response.json({ ok: false, error: "اكتب سبب الغلق" }, { status: 400 });

  const ticket = await prisma.ticket.findUnique({
    where: { ticketNumber },
    select: {
      id: true, ticketNumber: true, status: true, type: true, researchDecision: true, createdById: true, assignedToId: true,
      teams: { select: { teamId: true, access: true, team: { select: { code: true, name: true } } } },
    },
  });
  if (!ticket || ticket.status !== "pending") return Response.json({ ok: false, error: "التذكرة مش موجودة أو مقفولة" }, { status: 404 });
  const research = ticket.teams.find((t) => t.access === "holder" && t.team.code === TEAM.RESEARCH);
  if (!research) return Response.json({ ok: false, error: "التذكرة مابقتش عند الأبحاث — حد حرّكها قبلك" }, { status: 409 });

  // صاحب الإجراء: لو له حساب هنا بنفس اسم المستخدم بيتسجل باسمه، وإلا التعليق بيتسجل باسم أول مدير
  const username = clip(p.author, 120).toLowerCase();
  const user = username ? await prisma.user.findFirst({
    where: { isActive: true, OR: [{ username }, { username: { startsWith: `${username}@` } }] }, select: { id: true, fullName: true },
  }) : null;
  const byName = user?.fullName ?? (clip(p.authorName, 120) || clip(p.author, 120) || "سيستم الحالات");
  const authorId = user?.id
    ?? (await prisma.user.findFirst({ where: { role: "manager", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!authorId) return Response.json({ ok: false, error: "مفيش مدير في نظام التذاكر يتسجل باسمه الإجراء" }, { status: 500 });

  // 🔒 غلق من الأبحاث: التذكرة بتتقفل في مكانها (زي «إغلاق التذكرة») والسبب نص الباحث
  if (action === "close") {
    const now = new Date();
    await prisma.$transaction([
      prisma.ticket.update({
        where: { id: ticket.id },
        data: {
          status: "closed", closedAt: now, closedById: user?.id ?? null, closeCategory: RESEARCH_CLOSE_CATEGORY, closeReason: note,
          ...(ticket.researchDecision === "pending" && { researchDecision: null }),
        },
      }),
      prisma.ticketComment.create({ data: { ticketId: ticket.id, authorId, kind: "note", body: `🔒 اتقفلت من الأبحاث: ${note}\n— من سيستم الحالات بواسطة ${byName}` } }),
      prisma.ticketEvent.create({
        data: {
          ticketId: ticket.id, actorId: user?.id ?? null, action: "closed",
          metadata: { category: RESEARCH_CLOSE_CATEGORY, reason: note, source: "cases", by: byName },
        },
      }),
    ]);
    await notify({
      userIds: [ticket.createdById, ticket.assignedToId].filter((id): id is string => !!id && id !== user?.id),
      ticketId: ticket.id, type: "closed",
      title: `🔒 الأبحاث قفلت التذكرة ${ticket.ticketNumber} — ${note.slice(0, 80)}`, body: note,
    });
    await syncStageSla(ticket.id).catch(() => {});
    revalidatePath(`/tickets/${ticket.id}`); revalidatePath("/tickets"); revalidatePath("/dashboard");
    return Response.json({ ok: true, ticketNumber: ticket.ticketNumber, closed: true, message: `التذكرة ${ticket.ticketNumber} اتقفلت` });
  }

  const target = await prisma.team.findUnique({ where: { code: action === "decisions" ? TEAM.MERSAL_DECISIONS : action === "hotline" ? TEAM.HOTLINE_DOCTOR : TEAM.FOLLOWUP_DOCTOR } });
  if (!target) return Response.json({ ok: false, error: "الفريق المطلوب مش متعرّف في نظام التذاكر" }, { status: 500 });

  const body = action === "decisions"
    ? ["🔬 بحث الحالة — اتحوّلت لقرارات مرسال", conclusions && `الخلاصة: ${conclusions}`, recommendation && `التوصية: ${recommendation}`, note && `ملاحظة: ${note}`, `— من سيستم الحالات بواسطة ${byName}`].filter(Boolean).join("\n")
    : `↩️ رجعت من الأبحاث لـ${target.name}: ${note}\n— من سيستم الحالات بواسطة ${byName}`;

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
        metadata: { from: [research.team.name], to: target.name, note: action !== "decisions" ? note : (note || "بحث الحالة من سيستم الحالات"), source: "cases", by: byName },
      },
    }),
  ]);
  await notify({
    userIds: await teamMemberIds([target.id], user?.id),
    ticketId: ticket.id, type: "transferred",
    title: action === "decisions"
      ? `🔬 الأبحاث حوّلت ${ticket.ticketNumber} لقرارات مرسال ومعاها البحث`
      : `↩️ الأبحاث رجّعت ${ticket.ticketNumber} لـ${target.name} — ${note.slice(0, 80)}`,
  });
  await syncStageSla(ticket.id).catch(() => {});
    revalidatePath(`/tickets/${ticket.id}`); revalidatePath("/tickets"); revalidatePath("/dashboard");
  return Response.json({ ok: true, ticketNumber: ticket.ticketNumber, to: target.name, message: `التذكرة ${ticket.ticketNumber} اتحوّلت لـ ${target.name}` });
}
