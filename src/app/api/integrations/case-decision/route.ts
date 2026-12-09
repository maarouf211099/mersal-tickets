import { timingSafeEqual } from "node:crypto";
import { syncStageSla } from "@/lib/stage-sla";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { TEAM, normalizeDigits } from "@/lib/workflow";
import { applyMersalDecision, applyPreliminaryApproval, decisionText, validateDecision } from "@/lib/mersal-decision";

export const dynamic = "force-dynamic";

// سيستم الحالات بيبعت هنا «قرار طوارئ» اتاخد عنده — والتذكرة اللي عند قرارات مرسال بنفس الكود بتتحرك:
// تكفل ← طبيب المتابعة، استبعاد / غلق ← Admin الطوارئ. الحماية بسر مشترك CASES_WEBHOOK_SECRET في الهيدر.
// «موافقة مبدئية» (decision = preliminary): التذكرة بتكمل لطبيب المتابعة وتفضل مستنية القرار النهائي، واللي
// بيتنفّذ عليها أول ما يوصل حتى لو مابقتش عند قرارات مرسال.
function authorized(req: Request): boolean {
  const secret = process.env.CASES_WEBHOOK_SECRET?.trim() ?? "";
  const got = req.headers.get("x-integration-secret")?.trim() ?? "";
  if (secret.length < 16 || !got) return false;
  const a = Buffer.from(secret), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

type Payload = {
  code?: string | number; decision?: string; text?: string; amount?: string; rate?: string; duration?: string;
  committee?: string; author?: string; authorName?: string;
  share?: string; // تكفل: "with" بمشاركة / "without" دون مشاركة (نص القرار بس)
  ticketNumber?: string; // تذكرة مالهاش كود حالة: القرار بيتنفّذ عليها هي بالرقم
};

export async function POST(req: Request) {
  if (!process.env.CASES_WEBHOOK_SECRET) return Response.json({ ok: false, error: "الربط مش مفعّل في نظام التذاكر (CASES_WEBHOOK_SECRET)" }, { status: 503 });
  if (!authorized(req)) return Response.json({ ok: false, error: "السر المشترك غلط" }, { status: 401 });

  const p = (await req.json().catch(() => null)) as Payload | null;
  if (!p) return Response.json({ ok: false, error: "بيانات غير صالحة" }, { status: 400 });
  const code = normalizeDigits(String(p.code ?? "")).replace(/\D/g, "");
  const ticketNumber = String(p.ticketNumber ?? "").trim();
  if (!code && !ticketNumber) return Response.json({ ok: false, error: "كود الحالة ناقص" }, { status: 400 });
  const preliminary = String(p.decision ?? "") === "preliminary";
  const prelimText = String(p.text ?? "").trim().slice(0, 4000);
  if (preliminary && prelimText.length < 3) return Response.json({ ok: false, error: "اكتب نص الموافقة المبدئية" }, { status: 400 });
  const v = preliminary ? null : validateDecision({ decision: String(p.decision ?? ""), text: p.text, amount: p.amount, rate: p.rate, duration: p.duration, committee: p.committee, share: p.share });
  if (v && !v.ok) return Response.json({ ok: false, error: v.error }, { status: 400 });

  // صاحب القرار: لو له حساب هنا بنفس اسم المستخدم بيتسجل باسمه
  const username = String(p.author ?? "").trim().toLowerCase();
  const user = username ? await prisma.user.findFirst({
    where: { isActive: true, OR: [{ username }, { username: { startsWith: `${username}@` } }] }, select: { id: true, fullName: true },
  }) : null;
  const actor = { userId: user?.id ?? null, name: user?.fullName ?? (String(p.authorName ?? p.author ?? "").trim() || "سيستم الحالات") };

  // من غير كود: التذكرة نفسها بالرقم. بالكود: كل التذاكر المفتوحة بالكود ده (زي الأول)
  const open = await prisma.ticket.findMany({
    where: code
      ? { caseCode: code, status: "pending", type: { not: "device_request" } }
      : { ticketNumber, status: "pending", type: { not: "device_request" } },
    select: {
      id: true, ticketNumber: true, type: true, caseCode: true, mersalPrelimAt: true, mersalDecision: true,
      teams: { where: { access: "holder" }, select: { team: { select: { code: true } } } },
    },
    orderBy: { createdAt: "desc" },
  });
  const atDecisions = open.filter((t) => t.teams.some((h) => h.team.code === TEAM.MERSAL_DECISIONS));
  // كملت بموافقة مبدئية ولسه من غير قرار نهائي — القرار النهائي بيتنفّذ عليها على طول
  const afterPrelim = open.filter((t) => !atDecisions.includes(t) && t.mersalPrelimAt && !t.mersalDecision);

  const applied: string[] = [];
  if (preliminary) {
    for (const t of atDecisions) {
      await applyPreliminaryApproval(t, prelimText, actor);
      applied.push(t.ticketNumber);
      await syncStageSla(t.id).catch(() => {});
    revalidatePath(`/tickets/${t.id}`);
    }
  } else if (v && v.ok) {
    for (const t of [...atDecisions, ...afterPrelim]) {
      await applyMersalDecision(t, v.data, actor, { source: "cases" });
      applied.push(t.ticketNumber);
      await syncStageSla(t.id).catch(() => {});
    revalidatePath(`/tickets/${t.id}`);
    }
  }

  // مفيش تذكرة عند قرارات مرسال: القرار بيتسجل ملاحظة على التذاكر المفتوحة بالكود ده من غير ما تتحرك
  const noted: string[] = [];
  if (!applied.length && open.length) {
    const authorId = actor.userId
      ?? (await prisma.user.findFirst({ where: { role: "manager", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
    if (authorId) {
      for (const t of open) {
        await prisma.ticketComment.create({
          data: { ticketId: t.id, authorId, kind: "note", body: `${v && v.ok ? decisionText(v.data) : `موافقة مبدئية من قرارات مرسال\n${prelimText}`}\n— قرار طوارئ من سيستم الحالات بواسطة ${actor.name} (التذكرة مكانتش عند قرارات مرسال فماتحركتش)` },
        });
        noted.push(t.ticketNumber);
        await syncStageSla(t.id).catch(() => {});
    revalidatePath(`/tickets/${t.id}`);
      }
    }
  }
  revalidatePath("/tickets"); revalidatePath("/dashboard");

  const message = applied.length
    ? (preliminary ? `موافقة مبدئية — التذكرة كملت لطبيب المتابعة ومستنية القرار النهائي: ${applied.join("، ")}` : `اتنفذ في نظام التذاكر: ${applied.join("، ")}`)
    : noted.length ? `مفيش تذكرة عند قرارات مرسال — اتسجل ملاحظة على: ${noted.join("، ")}`
    : code ? "مفيش تذكرة مفتوحة في نظام التذاكر بالكود ده" : `التذكرة ${ticketNumber} مش مفتوحة في نظام التذاكر`;
  return Response.json({ ok: true, applied, noted, message });
}
