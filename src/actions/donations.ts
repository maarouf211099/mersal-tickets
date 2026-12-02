"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { donationSourcesFor } from "@/lib/donations";
import { isDonationUser, isManager } from "@/lib/access";
import { notify, teamMemberIds } from "@/lib/notify";
import { nextTicketNumber } from "@/lib/ticket-number";
import { pickFiles, saveFile, validateFiles } from "@/lib/storage";
import {
  DONATION_SOURCE_MAP, DONATION_TARGET_CODES, DONOR_TYPES, NO_SLA_DEADLINE, normalizeDigits,
} from "@/lib/workflow";

type Result = { ok: true; id?: string } | { ok: false; error: string };
const fail = (e: unknown): Result => ({ ok: false, error: e instanceof Error ? e.message : "حدث خطأ" });

const PHONE = /^\+?[0-9\s-]{6,20}$/;
const donationSchema = z.object({
  donorName: z.string().trim().min(2, "اسم المتبرع مطلوب").max(120),
  phone: z.string().trim().regex(PHONE, "رقم الهاتف غير صحيح"),
  whatsapp: z.string().trim().regex(PHONE, "رقم الواتساب غير صحيح").or(z.literal("")),
  donationType: z.string().trim().min(2, "نوع التبرع مطلوب").max(100),
  directedTo: z.string().trim().min(2, "اكتب التبرع موجّه لمين").max(200),
  donorType: z.enum(DONOR_TYPES as unknown as [string, ...string[]], { message: "اختار نوع المتبرع: فرد أو شركة" }),
  notes: z.string().trim().max(4000),
});

function readDonation(form: FormData) {
  const s = (k: string) => normalizeDigits(String(form.get(k) ?? ""));
  return donationSchema.safeParse({
    donorName: String(form.get("donorName") ?? ""), phone: s("phone"), whatsapp: s("whatsapp"),
    donationType: String(form.get("donationType") ?? ""), directedTo: String(form.get("directedTo") ?? ""),
    donorType: String(form.get("donorType") ?? ""), notes: String(form.get("notes") ?? ""),
  });
}

// ─── تذكرة تبرع عيني جديدة (فرق المصدر بس: السوشيال ميديا / الكول سنتر / صفحة أهبة / الدونر كير) ───
export async function createDonation(form: FormData): Promise<Result> {
  try {
    const user = await requireUser();
    if (user.role === "viewer") return { ok: false, error: "غير مصرح" };
    const sources = await donationSourcesFor(user);
    if (!sources.length) return { ok: false, error: "إنشاء تذاكر التبرعات العينية لفرق المصدر بس (السوشيال ميديا / الكول سنتر / صفحة أهبة / الدونر كير)" };

    const parsed = readDonation(form);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "بيانات غير صحيحة" };
    const d = parsed.data;
    const source = sources.find((t) => t.id === String(form.get("sourceTeamId") ?? "")) ?? (sources.length === 1 ? sources[0] : null);
    if (!source) return { ok: false, error: "اختار مصدر التذكرة" };
    const target = await prisma.team.findFirst({
      where: { id: String(form.get("targetTeamId") ?? ""), code: { in: DONATION_TARGET_CODES }, isActive: true },
    });
    if (!target) return { ok: false, error: "اختار الفريق اللي هتتحوّل له التذكرة" };

    const files = pickFiles(form);
    const fileErr = validateFiles(files);
    if (fileErr) return { ok: false, error: fileErr };
    const saved = await Promise.all(files.map(saveFile));
    const ticketNumber = await nextTicketNumber("donation");

    const ticket = await prisma.ticket.create({
      data: {
        ticketNumber, type: "donation", source: DONATION_SOURCE_MAP[source.code!] ?? "call_center",
        beneficiaryName: d.donorName, phone1: d.phone, phone2: d.whatsapp || null,
        relationship: d.donorType === "شركة" ? "شركة متبرعة" : "متبرع", nationality: "—",
        description: d.notes || null,
        createdById: user.id, slaDeadline: NO_SLA_DEADLINE,
        donation: { create: { whatsapp: d.whatsapp || null, donationType: d.donationType, directedTo: d.directedTo, donorType: d.donorType, sourceCode: source.code! } },
        teams: { create: { teamId: target.id, access: "holder" } },
        attachments: { create: saved.map((f) => ({ ...f, uploadedById: user.id })) },
        events: { create: { actorId: user.id, action: "created", metadata: { to: target.name, type: "donation", source: source.name, files: saved.length } } },
      },
    });
    await notify({
      userIds: await teamMemberIds([target.id], user.id),
      ticketId: ticket.id, type: "new_ticket",
      title: `🎁 تبرع عيني جديد ${ticket.ticketNumber} — ${d.donationType}`,
      body: `${d.donorName} (${d.donorType}) — من ${source.name}`,
    });
    revalidatePath("/donations");
    return { ok: true, id: ticket.id };
  } catch (e) { return fail(e); }
}

// ─── تعديل بيانات تذكرة التبرع (أي حد من فرق التبرعات والتذكرة مفتوحة) — التغييرات بتتسجل ───
export async function updateDonation(ticketId: string, form: FormData): Promise<Result> {
  try {
    const user = await requireUser();
    if (user.role === "viewer" || !isDonationUser(user)) return { ok: false, error: "غير مصرح" };
    const t = await prisma.ticket.findUnique({ where: { id: ticketId }, include: { donation: true } });
    if (!t || t.type !== "donation" || !t.donation) return { ok: false, error: "التذكرة غير موجودة" };
    if (t.status !== "pending") return { ok: false, error: "التذكرة مغلقة" };
    const parsed = readDonation(form);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "بيانات غير صحيحة" };
    const d = parsed.data;

    const before = { donorName: t.beneficiaryName, phone: t.phone1, whatsapp: t.donation.whatsapp ?? "", donationType: t.donation.donationType, directedTo: t.donation.directedTo, donorType: t.donation.donorType, notes: t.description ?? "" };
    const LABELS: Record<keyof typeof before, string> = { donorName: "اسم المتبرع", phone: "رقم الهاتف", whatsapp: "رقم الواتساب", donationType: "نوع التبرع", directedTo: "موجّه إلى", donorType: "نوع المتبرع", notes: "ملاحظات" };
    const changes = (Object.keys(before) as (keyof typeof before)[])
      .filter((k) => (before[k] ?? "") !== (d[k] ?? ""))
      .map((k) => ({ label: LABELS[k], from: before[k] || "—", to: d[k] || "—" }));
    if (!changes.length) return { ok: true, id: ticketId };

    await prisma.$transaction([
      prisma.donation.update({ where: { ticketId }, data: { whatsapp: d.whatsapp || null, donationType: d.donationType, directedTo: d.directedTo, donorType: d.donorType } }),
      prisma.ticket.update({
        where: { id: ticketId },
        data: {
          beneficiaryName: d.donorName, phone1: d.phone, phone2: d.whatsapp || null, description: d.notes || null,
          relationship: d.donorType === "شركة" ? "شركة متبرعة" : "متبرع",
          events: { create: { actorId: user.id, action: "details_updated", metadata: { changes } } },
        },
      }),
    ]);
    revalidatePath(`/tickets/${ticketId}`); revalidatePath("/donations");
    return { ok: true, id: ticketId };
  } catch (e) { return fail(e); }
}
