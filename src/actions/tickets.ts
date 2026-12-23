"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser, type SessionUser } from "@/lib/auth";
import { isManager, ticketPermissions, ticketScope } from "@/lib/access";
import { logSystem } from "@/lib/audit";
import { getSettings } from "@/lib/settings";
import { nextTicketNumber } from "@/lib/ticket-number";
import { notify, teamMemberIds } from "@/lib/notify";
import { collectAttachments, pickFiles, removeStoredFile, validateFiles } from "@/lib/storage";
import {
  EGYPTIAN, TEAM, TRIAGE_LABELS, hasCaseCode, identityError, normalizeDigits, parseMentions,
  GENDERS, OUTBOUND_EMERGENCY_SLA_MINUTES, researchOutcome, slaDeadlineAfterReceive, slaDeadlineAfterTransfer,
  slaApprovedAt, slaDeadlineFor, transferTargets, transferTargetsForTicket, triageHolders,
  RESEARCH_REQUEST_TYPES, isSlaClass, medicalDoctorLabel, type MersalDecision,
} from "@/lib/workflow";
import { applySlaClass, syncStageSlaSoon } from "@/lib/stage-sla";
import { applyMersalDecision, applyPreliminaryApproval, validateDecision } from "@/lib/mersal-decision";
import { syncCaseMedical } from "@/lib/case-sync";
import { caseDecisionSyncEnabled, caseRegisterEnabled, registerCaseFromTicket } from "@/lib/cases";

type Result = { ok: true; warning?: string } | { ok: false; error: string };

async function guard(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "حدث خطأ";
    return { ok: false, error: msg };
  }
}

async function loadTicket(ticketId: string) {
  return prisma.ticket.findUnique({
    where: { id: ticketId },
    include: { teams: { include: { team: { select: { id: true, code: true, name: true } } } }, teamVisits: { select: { teamId: true } } },
  });
}
type LoadedTicket = NonNullable<Awaited<ReturnType<typeof loadTicket>>>;

async function loadWithPerms(user: SessionUser, ticketId: string) {
  const ticket = await loadTicket(ticketId);
  if (!ticket) throw new Error("التذكرة غير موجودة");
  const perms = ticketPermissions(user, ticket);
  if (!perms.canView) throw new Error("غير مصرح");
  return { ticket, perms };
}

function refresh(ticketId?: string) {
  // أي حركة على تذكرة: مهلة المراحل (A/B/C) تتظبط على الوضع الجديد
  if (ticketId) syncStageSlaSoon(ticketId);
  if (ticketId) revalidatePath(`/tickets/${ticketId}`);
  revalidatePath("/tickets");
  revalidatePath("/dashboard");
}

async function teamsByCode(codes: string[]) {
  const teams = await prisma.team.findMany({ where: { code: { in: codes } } });
  if (teams.length !== codes.length) throw new Error("فرق المسار الطبي غير معرَّفة — يُرجى مراجعة صفحة الفرق");
  return teams;
}

// يحط التيم كـ holder (أو يرقّيه لو كان observer)
function upsertHolder(tx: Prisma.TransactionClient, ticketId: string, teamId: string) {
  return tx.ticketTeam.upsert({
    where: { ticketId_teamId: { ticketId, teamId } },
    update: { access: "holder" },
    create: { ticketId, teamId, access: "holder" },
  });
}

function setObserver(tx: Prisma.TransactionClient, ticketId: string, teamIds: string[]) {
  return tx.ticketTeam.updateMany({
    where: { ticketId, teamId: { in: teamIds } },
    data: { access: "observer" },
  });
}

// ─── بيانات المستفيد ────────────────────────────────────
const detailsSchema = z.object({
  beneficiaryName: z.string().trim().min(2, "اسم الحالة مطلوب"),
  phone1: z.string().trim().regex(/^\+?[0-9\s-]{6,20}$/, "رقم الهاتف الأول غير صحيح"),
  phone2: z.string().trim().regex(/^\+?[0-9\s-]{6,20}$/, "رقم الهاتف الثاني غير صحيح").or(z.literal("")),
  caseCode: z.string().trim().max(50),
  relationship: z.string().trim().min(1, "صلة القرابة مطلوبة"),
  nationality: z.string().trim().min(2, "الجنسية مطلوبة"),
  nationalId: z.string().trim(),
  unhcrNumber: z.string().trim().max(50),
  description: z.string().trim().max(5000),
  age: z.string().trim().regex(/^(\d{1,3})?$/, "السن يجب أن يكون رقمًا").refine((v) => !v || Number(v) <= 120, "السن غير صحيح"),
  gender: z.enum(["", ...GENDERS] as [string, ...string[]], { message: "النوع غير صحيح" }),
  location: z.string().trim().max(200, "مكان الحالة طويل جدًا"),
});

function readDetails(form: FormData) {
  const s = (k: string) => normalizeDigits(String(form.get(k) ?? ""));
  let nationality = s("nationality");
  if (nationality === "أخرى") nationality = s("nationalityOther").trim() || nationality;
  const parsed = detailsSchema.safeParse({
    beneficiaryName: s("beneficiaryName"), phone1: s("phone1"), phone2: s("phone2"),
    caseCode: s("caseCode"), relationship: s("relationship"), nationality,
    nationalId: s("nationalId").replace(/\s/g, ""), unhcrNumber: s("unhcrNumber"),
    description: s("description"), age: s("age"), gender: s("gender"), location: s("location"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "بيانات غير صحيحة" } as const;
  const d = parsed.data;
  const idErr = identityError(d.nationality, d.nationalId, d.unhcrNumber);
  if (idErr) return { error: idErr } as const;
  const egyptian = d.nationality === EGYPTIAN;
  return {
    data: {
      beneficiaryName: d.beneficiaryName,
      phone1: d.phone1,
      phone2: d.phone2 || null,
      caseCode: d.caseCode || null,
      relationship: d.relationship,
      nationality: d.nationality,
      nationalId: egyptian ? d.nationalId || null : null,
      unhcrNumber: egyptian ? null : d.unhcrNumber || null,
      description: d.description || null,
      age: d.age ? Number(d.age) : null,
      gender: d.gender || null,
      location: d.location || null,
    },
  } as const;
}

// ─── إنشاء ───────────────────────────────────────────────
const createMeta = z.object({
  type: z.enum(["new_case", "follow_up", "emergency"], { message: "يُرجى اختيار نوع الحالة" }),
  source: z.enum(["call_center", "social_media", "reception", "clinics"], { message: "يُرجى اختيار مصدر الحالة" }),
  teamId: z.string().min(1, "يُرجى اختيار الفريق الذي ستُحوَّل إليه التذكرة"),
});

// 🗂️ «سجّل الحالة في سيستم الحالات» — التذكرة من غير كود: المحافظة والمدينة إجباري، والديانة والمنطقة والخدمة (طوارئ) اختياري
function readCaseReg(form: FormData, caseCode: string | null) {
  if (String(form.get("caseReg") ?? "") !== "1" || hasCaseCode(caseCode) || !caseRegisterEnabled()) return { reg: null } as const;
  const s = (k: string) => normalizeDigits(String(form.get(k) ?? "")).replace(/\s+/g, " ").trim().slice(0, 120);
  const reg = { governorate: s("caseGov"), city: s("caseCity"), region: s("caseRegion") || null, religion: s("caseReligion") || null, service: s("caseService") || null };
  // الديانة اختيارية في الطوارئ (بطلب المدير)
  const miss = [["governorate", "المحافظة"], ["city", "المدينة"]].filter(([k]) => !reg[k as "city"]).map(([, l]) => l);
  if (miss.length) return { error: `علشان الحالة تتسجل في سيستم الحالات لازم تكمّل: ${miss.join("، ")} — أو شيل علامة «سجّل الحالة»` } as const;
  return { reg } as const;
}

// بيسجّل حالة التذكرة في سيستم الحالات ويحفظ الكود عليها — من فورم التذكرة الجديدة أو بعدين من صفحة التذكرة («برقم التذكرة»)
type CaseRegFields = { governorate: string; city: string; region: string | null; religion: string | null; service: string | null };
async function registerTicketCaseNow(
  t: { id: string; ticketNumber: string; caseCode: string | null; beneficiaryName: string; phone1: string; phone2: string | null; age: number | null; gender: string | null;
       nationality: string; nationalId: string | null; description: string | null; location: string | null },
  reg: CaseRegFields, user: SessionUser,
): Promise<{ caseCode?: string; warning?: string; error?: string }> {
  try {
    const r = await registerCaseFromTicket({
      ticketNumber: t.ticketNumber, by: user.name, name: t.beneficiaryName, mobile: t.phone1, phone: t.phone2, age: t.age,
      gender: t.gender, nationality: t.nationality, nationalId: t.nationalId, description: t.description, address: t.location, ...reg,
    });
    // نفس القيمة اللي كانت (فاضية أو نص من غير رقم) — لو حد كتب كود في نفس اللحظة مايتكتبش عليه
    await prisma.ticket.updateMany({ where: { id: t.id, caseCode: t.caseCode }, data: { caseCode: r.code } });
    await prisma.ticketEvent.create({ data: { ticketId: t.id, actorId: user.id, action: "case_registered",
      metadata: { code: r.code, existing: r.existing, why: r.why ?? null, service: reg.service } } });
    return { caseCode: r.code, warning: r.existing ? `الحالة موجودة قبل كده في سيستم الحالات بكود ${r.code}${r.why === "nationalId" ? " (نفس الرقم القومي)" : ""} — اتربطت بالتذكرة` : undefined };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "خطأ غير معروف";
    await prisma.ticketEvent.create({ data: { ticketId: t.id, actorId: user.id, action: "case_register_failed", metadata: { error: msg.slice(0, 300) } } }).catch(() => {});
    return { warning: `التذكرة اتحفظت، بس الحالة ماتسجلتش في سيستم الحالات: ${msg}`, error: msg };
  }
}

// 🗂️ تسجيل الحالة بعدين من صفحة التذكرة (التذكرة اتسجلت الأول من غير كود) — نفس بيانات التذكرة + المحافظة/المدينة/الديانة/الخدمة
export async function registerTicketCase(ticketId: string, form: FormData): Promise<{ ok: true; caseCode: string; warning?: string } | { ok: false; error: string }> {
  try {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canComment) return { ok: false, error: "غير مصرح" };
    if (!caseRegisterEnabled()) return { ok: false, error: "ربط سيستم الحالات غير مفعّل على السيرفر" };
    if (hasCaseCode(ticket.caseCode)) return { ok: false, error: `التذكرة ليها كود حالة بالفعل (${ticket.caseCode})` };
    if (ticket.type === "donation" || ticket.type === "device_request") return { ok: false, error: "النوع ده مش بيتسجل حالة" };
    form.set("caseReg", "1");
    const caseReg = readCaseReg(form, null);
    if ("error" in caseReg) return { ok: false, error: caseReg.error! };
    if (!caseReg.reg) return { ok: false, error: "ربط سيستم الحالات غير مفعّل على السيرفر" };
    const r = await registerTicketCaseNow(ticket, caseReg.reg, user);
    if (!r.caseCode) return { ok: false, error: `الحالة ماتسجلتش في سيستم الحالات: ${r.error ?? ""}` };
    refresh(ticketId);
    return { ok: true, caseCode: r.caseCode, warning: r.warning };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "حدث خطأ" };
  }
}

export async function createTicket(form: FormData): Promise<{ ok: true; id: string; caseCode?: string; warning?: string } | { ok: false; error: string }> {
  try {
    const user = await requireUser();
    if (user.role === "viewer") return { ok: false, error: "غير مصرح" };

    const meta = createMeta.safeParse({ type: form.get("type"), source: form.get("source"), teamId: form.get("teamId") });
    if (!meta.success) return { ok: false, error: meta.error.issues[0]?.message ?? "بيانات غير صحيحة" };
    const details = readDetails(form);
    if ("error" in details) return { ok: false, error: details.error! };

    const caseReg = readCaseReg(form, details.data.caseCode);
    if ("error" in caseReg) return { ok: false, error: caseReg.error! };

    const files = pickFiles(form);
    const fileErr = validateFiles(files);
    if (fileErr) return { ok: false, error: fileErr };

    const allTeams = await prisma.team.findMany();
    const target = transferTargets(allTeams, user.teamIds, isManager(user)).find((t) => t.id === meta.data.teamId);
    if (!target) return { ok: false, error: "لا يُسمح لك بالتحويل إلى هذا الفريق" };

    const ticketNumber = await nextTicketNumber(meta.data.type);
    const createdAt = new Date();
    const att = await collectAttachments(form, user.id);
    if ("error" in att) return { ok: false, error: att.error! };
    const saved = att.saved;

    const ticket = await prisma.ticket.create({
      data: {
        ticketNumber,
        type: meta.data.type,
        source: meta.data.source,
        ...details.data,
        createdById: user.id,
        createdAt,
        slaDeadline: slaDeadlineFor(meta.data.type, createdAt, (await getSettings()).sla),
        teams: { create: { teamId: target.id, access: "holder" } },
        attachments: { create: saved.map((f) => ({ ...f, uploadedById: user.id })) },
        events: {
          create: {
            actorId: user.id, action: "created",
            metadata: { to: target.name, type: meta.data.type, source: meta.data.source, files: saved.length },
          },
        },
      },
    });

    await notify({
      userIds: await teamMemberIds([target.id], user.id),
      ticketId: ticket.id,
      type: meta.data.type === "emergency" ? "emergency" : "new_ticket",
      title: `${meta.data.type === "emergency" ? "🚨 طوارئ" : "تذكرة جديدة"} ${ticket.ticketNumber} — ${target.name}`,
      body: details.data.beneficiaryName,
    });

    // 🗂️ التذكرة اتحفظت — بعدين الحالة في سيستم الحالات (لو فشل التذكرة بتفضل والموظف بياخد تنبيه)
    const { caseCode, warning } = caseReg.reg
      ? await registerTicketCaseNow({ id: ticket.id, ticketNumber, ...details.data }, caseReg.reg, user)
      : { caseCode: undefined, warning: undefined };

    refresh();
    return { ok: true, id: ticket.id, caseCode, warning };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "حدث خطأ" };
  }
}

// ─── تعليقات / تحديثات + منشن ────────────────────────────
// المنشن بيوصل بس للي يقدر يشوف التيكت
async function resolveMentions(text: string, ticket: Parameters<typeof ticketPermissions>[1]) {
  const usernames = parseMentions(text);
  const candidates = usernames.length
    ? await prisma.user.findMany({
        where: { username: { in: usernames }, isActive: true },
        include: { teams: { include: { team: { select: { code: true, isActive: true } } } } },
      })
    : [];
  const mentioned = candidates.filter((c) => {
    const teams = c.teams.filter((m) => m.team.isActive);
    const asSession: SessionUser = {
      id: c.id, username: c.username, name: c.fullName, role: c.role,
      canReopen: c.canReopen, canExport: c.canExport, mustChangePassword: c.mustChangePassword,
      teamIds: teams.map((m) => m.teamId),
      teamCodes: teams.map((m) => m.team.code).filter((x): x is string => !!x),
    };
    return ticketPermissions(asSession, ticket).canView;
  });
  return { usernames, mentioned };
}

// تعديل / حذف التحديث أو الملاحظة — لصاحبها بس، والنص القديم بيتسجل في السجل العام (مش ظاهر في صفحة التذكرة)
async function loadOwnComment(user: SessionUser, commentId: string) {
  const c = await prisma.ticketComment.findUnique({ where: { id: commentId } });
  if (!c) throw new Error("التحديث غير موجود");
  if (c.authorId !== user.id) throw new Error("يمكن لصاحب التحديث فقط تعديله أو حذفه");
  if (user.role === "viewer") throw new Error("غير مصرح");
  return c;
}

export async function editComment(commentId: string, body: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const c = await loadOwnComment(user, commentId);
    const clean = body.trim();
    if (!clean) return { ok: false, error: "يُرجى كتابة نص أولًا" };
    if (clean.length > 5000) return { ok: false, error: "النص طويل جداً" };
    if (clean === c.body) return { ok: true };
    const { ticket } = await loadWithPerms(user, c.ticketId);
    const { mentioned } = await resolveMentions(clean, ticket);
    await prisma.$transaction([
      prisma.ticketComment.update({
        where: { id: c.id },
        data: { body: clean, editedAt: new Date(), mentions: mentioned.map((m) => m.username) },
      }),
      prisma.ticketEvent.create({
        data: { ticketId: c.ticketId, actorId: user.id, action: "comment_edited", metadata: { kind: c.kind, from: c.body, to: clean } },
      }),
    ]);
    // إشعار للي اتعملهم منشن جديد بس
    const fresh = mentioned.filter((m) => !c.mentions.includes(m.username) && m.id !== user.id);
    await notify({
      userIds: fresh.map((m) => m.id), ticketId: c.ticketId, type: "mention",
      title: `أشار إليك ${user.name} في ${ticket.ticketNumber}`, body: clean.slice(0, 140),
    });
    refresh(c.ticketId);
    return { ok: true };
  });
}

export async function deleteComment(commentId: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    // المدير يقدر يحذف تحديث أي حد (بيتسجل في السجل العام)، غير كده صاحب التحديث بس
    const c = isManager(user)
      ? await prisma.ticketComment.findUnique({ where: { id: commentId } }).then((x) => { if (!x) throw new Error("التحديث غير موجود"); return x; })
      : await loadOwnComment(user, commentId);
    await prisma.$transaction([
      prisma.ticketComment.delete({ where: { id: c.id } }),
      prisma.ticketEvent.create({
        data: { ticketId: c.ticketId, actorId: user.id, action: "comment_deleted", metadata: { kind: c.kind, body: c.body } },
      }),
    ]);
    refresh(c.ticketId);
    return { ok: true };
  });
}
export async function addComment(ticketId: string, kind: "update" | "note", body: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canComment) return { ok: false, error: "غير مصرح" };
    const clean = body.trim();
    if (!clean) return { ok: false, error: "يُرجى كتابة نص أولًا" };
    if (clean.length > 5000) return { ok: false, error: "النص طويل جداً" };

    const { usernames, mentioned } = await resolveMentions(clean, ticket);

    const created = await prisma.ticketComment.create({
      data: { ticketId, authorId: user.id, kind, body: clean, mentions: mentioned.map((m) => m.username) },
    });
    // 🩺 «تحديث» من طبيب المتابعة أو طبيب الخط الساخن ← الجزء الطبي في ملف الحالة في سيستم الحالات
    // اللي كاتبه لازم يكون عضو في فريق منهم — غيرهم (حتى المدير) تحديثه على التذكرة بس
    const doctor = medicalDoctorLabel(user.teamCodes);
    const followup = !!doctor;
    const noCode = kind === "update" && followup && !ticket.caseCode?.trim() && caseDecisionSyncEnabled();
    const medical = noCode
      ? { warning: "التحديث اتسجل على التذكرة بس — التذكرة مفيهاش كود حالة علشان يتسجل في الجزء الطبي في سيستم الحالات" }
      : kind === "update" && followup && !!ticket.caseCode?.trim()
      ? await syncCaseMedical({
        ticketId, ticketNumber: ticket.ticketNumber, caseCode: ticket.caseCode, commentId: created.id, at: created.createdAt,
        body: clean, by: user.name, actorId: user.id, doctor: doctor ?? undefined,
      })
      : {};

    const label = kind === "note" ? "ملاحظة" : "تحديث";
    await notify({
      userIds: mentioned.map((m) => m.id).filter((id) => id !== user.id),
      ticketId, type: "mention",
      title: `أشار إليك ${user.name} في ${ticket.ticketNumber}`,
      body: clean.slice(0, 140),
    });
    const others = [ticket.createdById, ticket.assignedToId]
      .filter((id): id is string => !!id && id !== user.id && !mentioned.some((m) => m.id === id));
    await notify({
      userIds: others, ticketId, type: "comment",
      title: `${label} جديد على ${ticket.ticketNumber}`,
      body: clean.slice(0, 140),
    });

    const skipped = usernames.length - mentioned.length;
    refresh(ticketId);
    const warns = [
      ...(skipped > 0 ? [`${skipped} من المشار إليهم غير موجودين أو لا يملكون صلاحية الاطلاع على التذكرة — لم يُرسَل إليهم إشعار`] : []),
      ...(medical.warning ? [medical.warning] : []),
    ];
    return warns.length ? { ok: true, warning: warns.join(" · ") } : { ok: true };
  });
}

// ─── تحويل لتيم تاني ──────────────────────────────────────
export async function transferTicket(ticketId: string, targetTeamId: string, note: string, researchType?: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canAct) return { ok: false, error: "غير مصرح" };
    if (ticket.type === "device_request") return { ok: false, error: "طلب الجهاز بيتحرك بالموافقات من كارت «طلب الجهاز»" };

    const holders = ticket.teams.filter((t) => t.access === "holder");
    const allTeams = await prisma.team.findMany();
    const target = transferTargetsForTicket(allTeams, user.teamIds, isManager(user), holders.map((h) => h.teamId), ticket.type, ticket.teamVisits.map((v) => v.teamId))
      .find((t) => t.id === targetTeamId);
    if (!target) return { ok: false, error: "لا يُسمح لك بالتحويل إلى هذا الفريق" };
    const toResearch = target.code === TEAM.RESEARCH;
    const rType = toResearch ? (researchType ?? "").trim() : "";

    // التيمات اللي بتسلّم: تيمات المستخدم اللي ماسكة التيكت — ولو هو مش منها (أو مدير) كل الماسكين
    const mineHolding = holders.filter((h) => user.teamIds.includes(h.teamId));
    const from = isManager(user) || mineHolding.length === 0 ? holders : mineHolding;
    // من القرارات للأبحاث: نوع الطلب اختياري (بطلب المدير) — لو مااتختارش بيفضل النوع القديم
    const typeOptional = from.some((h) => h.team.code === TEAM.MERSAL_DECISIONS);
    if (toResearch && (rType || !typeOptional) && !(RESEARCH_REQUEST_TYPES as readonly string[]).includes(rType)) {
      return { ok: false, error: "اختار نوع الطلب للأبحاث: بحث أو إعادة مناقشة أو استبيان" };
    }
    const fromIds = from.map((h) => h.teamId);
    // لو التيم الجديد مقيد على تيم المحوِّل (زي الهوت لاين دكتور) — التيم المحوِّل يفضل متابع
    const keepObserving = target.transferOnlyFromId && fromIds.includes(target.transferOnlyFromId)
      ? [target.transferOnlyFromId] : [];
    // بعد الموافقة المبدئية / القرار المهلة واقفة — التحويل والاستلام مابيبدأوش مهلة جديدة
    const newDeadline = ticket.status === "pending" && !slaApprovedAt(ticket) ? slaDeadlineAfterTransfer(ticket.type, target.code, new Date()) : null;
    // الأبحاث سلّمت التذكرة من غير قرار: قرارها المعلّق بيتلغي، ولو رجعت لطبيب الخط الساخن يصنّفها من جديد
    const researchLeaves = from.some((h) => h.team.code === TEAM.RESEARCH);
    const medicalReset = {
      ...(researchLeaves && ticket.researchDecision === "pending" && { researchDecision: null }),
      ...(target.code === TEAM.HOTLINE_DOCTOR && { triageLevel: null, researchDecision: null }),
    };

    await prisma.$transaction([
      prisma.ticketTeam.deleteMany({ where: { ticketId, teamId: { in: fromIds.filter((id) => !keepObserving.includes(id)) } } }),
      prisma.ticketTeam.updateMany({ where: { ticketId, teamId: { in: keepObserving } }, data: { access: "observer" } }),
      prisma.ticketTeam.upsert({
        where: { ticketId_teamId: { ticketId, teamId: target.id } },
        update: { access: "holder" },
        create: { ticketId, teamId: target.id, access: "holder" },
      }),
      prisma.ticket.update({
        where: { id: ticketId },
        data: {
          assignedToId: null, receivedAt: null, receivedById: null, ...medicalReset,
          // رايحة للأبحاث: قرارها يبقى «في الانتظار» (كارت القبول/الرفض في التذكرة) ونوع الطلب يتسجل
          ...(toResearch && { ...(rType && { researchRequestType: rType }), researchDecision: "pending" }),
          ...(newDeadline && { slaDeadline: newDeadline, slaBreachNotifiedAt: null }),
        },
      }),
      prisma.ticketEvent.create({
        data: {
          ticketId, actorId: user.id, action: "transferred",
          metadata: {
            from: from.map((h) => h.team.name), to: target.name, note: note.trim() || null,
            ...(toResearch && rType && { researchType: rType }),
            ...(newDeadline && { slaHours: OUTBOUND_EMERGENCY_SLA_MINUTES / 60 }),
          },
        },
      }),
    ]);

    await notify({
      userIds: await teamMemberIds([target.id], user.id),
      ticketId, type: "transferred",
      title: `${ticket.type === "emergency" ? "🚨 " : ""}حُوِّلت التذكرة ${ticket.ticketNumber} إلى ${target.name}${rType ? ` — ${rType}` : ""}`,
      body: note.trim() || undefined,
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── الهوت لاين دكتور: تصنيف الحالة ───────────────────────
export async function triageTicket(ticketId: string, level: "emergency" | "urgent", note: string, slaClass?: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canTriage) return { ok: false, error: "التصنيف من صلاحية فريق طبيب الخط الساخن فقط" };
    if (level !== "emergency" && level !== "urgent") return { ok: false, error: "تصنيف غير صحيح" };
    if (!isSlaClass(slaClass)) return { ok: false, error: "اختار تصنيف الـSLA: A أو B أو C" };

    const [hotlineDoctor] = await teamsByCode([TEAM.HOTLINE_DOCTOR]);
    const targets = await teamsByCode(triageHolders(level));

    await prisma.$transaction(async (tx) => {
      await setObserver(tx, ticketId, [hotlineDoctor.id]);
      for (const t of targets) await upsertHolder(tx, ticketId, t.id);
      await tx.ticket.update({
        where: { id: ticketId },
        data: { triageLevel: level, slaClass, researchDecision: "pending", researchRequestType: "بحث", assignedToId: null, receivedAt: null, receivedById: null },
      });
      await tx.ticketEvent.create({
        data: {
          ticketId, actorId: user.id, action: "triaged",
          metadata: { level, slaClass, to: targets.map((t) => t.name), note: note.trim() || null },
        },
      });
    });

    await notify({
      userIds: await teamMemberIds(targets.map((t) => t.id), user.id),
      ticketId, type: "triaged",
      title: `حالة ${TRIAGE_LABELS[level]} — تصنيف ${slaClass}: ${ticket.ticketNumber}`,
      body: note.trim() || undefined,
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── الأبحاث: قبول / رفض ──────────────────────────────────
export async function decideResearch(ticketId: string, decision: "accepted" | "rejected", comment: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canResearch) return { ok: false, error: "القرار من صلاحية فريق الأبحاث فقط" };
    if (decision !== "accepted" && decision !== "rejected") return { ok: false, error: "قرار غير صحيح" };
    const outcome = researchOutcome(decision);
    const text = comment.trim();
    if (outcome.requiresComment && text.length < 3) return { ok: false, error: "يجب كتابة سبب الرفض" };

    const [research] = await teamsByCode([TEAM.RESEARCH]);
    const add = outcome.addHolders.length ? await teamsByCode(outcome.addHolders) : [];
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      if (outcome.close) {
        await tx.ticket.update({
          where: { id: ticketId },
          data: {
            researchDecision: "rejected", researchDecidedAt: now, researchDecidedById: user.id,
            status: "closed", closedAt: now, closedById: user.id, closeReason: text, closeCategory: "استبعاد الأبحاث",
          },
        });
      } else {
        await setObserver(tx, ticketId, [research.id]);
        for (const t of add) await upsertHolder(tx, ticketId, t.id);
        await tx.ticket.update({
          where: { id: ticketId },
          data: { researchDecision: "accepted", researchDecidedAt: now, researchDecidedById: user.id, receivedAt: null, receivedById: null },
        });
      }
      if (text) await tx.ticketComment.create({ data: { ticketId, authorId: user.id, kind: "note", body: text } });
      await tx.ticketEvent.create({
        data: {
          ticketId, actorId: user.id, action: decision === "accepted" ? "research_accepted" : "research_rejected",
          metadata: { comment: text || null, to: add.map((t) => t.name) },
        },
      });
    });

    const allTeamIds = ticket.teams.map((t) => t.teamId);
    await notify({
      userIds: outcome.close
        ? [...(await teamMemberIds(allTeamIds, user.id)), ticket.createdById].filter((id) => id !== user.id)
        : await teamMemberIds(add.map((t) => t.id), user.id),
      ticketId, type: "research",
      title: outcome.close
        ? `❌ رفضت الأبحاث ${ticket.ticketNumber} وأُغلقت التذكرة`
        : `✅ قبلت الأبحاث ${ticket.ticketNumber} — حُوِّلت إلى طبيب المتابعة`,
      body: text || undefined,
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── قرار قرارات مرسال: تكفل ← طبيب المتابعة / استبعاد أو غلق ← Admin الطوارئ ───
// المنطق نفسه في lib/mersal-decision.ts (نفس اللي بيستخدمه القرار الجاي من سيستم الحالات)
export async function decideMersal(
  ticketId: string, decision: MersalDecision, comment: string, sponsor?: { amount: string; rate: string; duration: string },
): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canMersalDecide) return { ok: false, error: "القرار من صلاحية فريق قرارات مرسال فقط" };
    const v = validateDecision({ decision, text: comment, ...sponsor });
    if (!v.ok) return { ok: false, error: v.error };
    const { warning } = await applyMersalDecision(ticket, v.data, { userId: user.id, name: user.name }, { source: "tickets" });
    refresh(ticketId);
    return warning ? { ok: true, warning } : { ok: true };
  });
}

// ✅ موافقة مبدئية من زرار التذكرة: التذكرة بتكمل لطبيب المتابعة والقرار النهائي لسه (زي اللي من سيستم الحالات)
export async function decideMersalPreliminary(ticketId: string, text: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canMersalDecide) return { ok: false, error: "القرار من صلاحية فريق قرارات مرسال فقط" };
    const t = text.trim().slice(0, 4000);
    if (t.length < 3) return { ok: false, error: "اكتب نص الموافقة المبدئية" };
    const { warning } = await applyPreliminaryApproval(ticket, t, { userId: user.id, name: user.name }, { source: "tickets" });
    refresh(ticketId);
    return warning ? { ok: true, warning } : { ok: true };
  });
}

// ─── تغيير تصنيف الـSLA (A/B/C) بعد التصنيف: لطبيب الخط الساخن والمدير ───
export async function setSlaClass(ticketId: string, slaClass: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket } = await loadWithPerms(user, ticketId);
    if (!isManager(user) && !user.teamCodes.includes(TEAM.HOTLINE_DOCTOR)) return { ok: false, error: "تغيير التصنيف لطبيب الخط الساخن أو المدير" };
    if (!isSlaClass(slaClass)) return { ok: false, error: "تصنيف غير صحيح" };
    if (ticket.status !== "pending") return { ok: false, error: "التذكرة مغلقة" };
    if (ticket.type === "device_request" || ticket.type === "donation") return { ok: false, error: "التصنيف لتذاكر الحالات بس" };
    if (ticket.slaClass === slaClass) return { ok: true };
    await applySlaClass(ticketId, slaClass);
    await prisma.ticketEvent.create({ data: { ticketId, actorId: user.id, action: "sla_class_changed", metadata: { from: ticket.slaClass, to: slaClass } } });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── قفل / إعادة فتح ─────────────────────────────────────
export async function closeTicket(ticketId: string, category: string, reason: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canClose) return { ok: false, error: "غير مصرح" };
    const st = await getSettings();
    const allowed = ticket.type === "donation" ? st.donationCloseCategories : st.closeCategories;
    if (!allowed.includes(category)) return { ok: false, error: "يُرجى اختيار سبب إغلاق التذكرة من القائمة" };
    if (ticket.type === "device_request") {
      const dr = await prisma.deviceRequest.findUnique({ where: { ticketId } });
      if (dr?.stage === "with_patient") return { ok: false, error: "الجهاز مع المريض — المخزن يستلمه الأول (التذكرة بتتقفل لوحدها مع الاستلام)" };
    }
    const text = reason.trim();
    if (text.length > 2000) return { ok: false, error: "النص طويل جداً" };
    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        status: "closed", closedAt: new Date(), closedById: user.id, closeCategory: category, closeReason: text || null,
        events: { create: { actorId: user.id, action: "closed", metadata: { category, reason: text || null } } },
      },
    });
    await notify({
      userIds: [ticket.createdById, ticket.assignedToId].filter((id): id is string => !!id && id !== user.id),
      ticketId, type: "closed", title: `أُغلقت التذكرة ${ticket.ticketNumber} — ${category}`, body: text || undefined,
    });
    refresh(ticketId);
    return { ok: true };
  });
}

export async function reopenTicket(ticketId: string, note: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canReopen) return { ok: false, error: "إعادة الفتح تتطلب صلاحية يمنحها المدير" };
    if (ticket.type === "device_request") return { ok: false, error: "طلبات الأجهزة لا يُعاد فتحها — اعمل طلب جديد" };
    const text = note.trim();
    if (text.length < 3) return { ok: false, error: "يُرجى كتابة سبب إعادة الفتح" };
    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        status: "pending", closedAt: null, closedById: null, closeReason: null, closeCategory: null,
        events: { create: { actorId: user.id, action: "reopened", metadata: { note: text } } },
      },
    });
    const holders = ticket.teams.filter((t) => t.access === "holder").map((t) => t.teamId);
    await notify({
      userIds: [...(await teamMemberIds(holders, user.id)), ticket.createdById].filter((id) => id !== user.id),
      ticketId, type: "reopened", title: `🔄 إعادة فتح ${ticket.ticketNumber}`, body: text,
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── استلام التذكرة (الفريق اللي عنده التيكت) ─────────────
// الطوارئ: المهلة بتبدأ من جديد من لحظة الاستلام. وبتتسند للي استلمها لو مش متسندة لحد.
export async function receiveTicket(ticketId: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canReceive) return { ok: false, error: "الاستلام للفريق الذي لديه التذكرة" };
    if (ticket.receivedAt) return { ok: false, error: "تم استلام التذكرة بالفعل" };
    const now = new Date();
    const holderCodes = ticket.teams.filter((t) => t.access === "holder").map((t) => t.team.code);
    const deadline = slaApprovedAt(ticket) ? null : slaDeadlineAfterReceive(ticket.type, holderCodes, now, (await getSettings()).sla);
    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        receivedAt: now, receivedById: user.id,
        ...(!ticket.assignedToId && { assignedToId: user.id }),
        ...(deadline && { slaDeadline: deadline, slaBreachNotifiedAt: null }),
        events: {
          create: {
            actorId: user.id, action: "received",
            metadata: deadline ? { slaMinutes: Math.round((deadline.getTime() - now.getTime()) / 60_000) } : {},
          },
        },
      },
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── إسناد لموظف من التيم ────────────────────────────────
export async function assignTicket(ticketId: string, assigneeId: string | null): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canAct) return { ok: false, error: "غير مصرح" };
    let name: string | null = null;
    if (assigneeId) {
      const holderIds = ticket.teams.filter((t) => t.access === "holder").map((t) => t.teamId);
      const member = await prisma.user.findFirst({
        where: { id: assigneeId, isActive: true, role: { not: "viewer" }, teams: { some: { teamId: { in: holderIds } } } },
      });
      if (!member) return { ok: false, error: "يجب أن يكون الموظف من الفريق المسؤول عن التذكرة" };
      name = member.fullName;
    }
    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        assignedToId: assigneeId,
        events: { create: { actorId: user.id, action: "assigned", metadata: { to: name } } },
      },
    });
    if (assigneeId && assigneeId !== user.id) {
      await notify({ userIds: [assigneeId], ticketId, type: "assigned", title: `أُسندت إليك التذكرة ${ticket.ticketNumber}` });
    }
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── توزيع جماعي: المشرف (أو المدير) يسند مجموعة تذاكر لموظف، أو بالتساوي على موظفي الفريق ───
export async function bulkAssign(ticketIds: string[], assignee: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const manager = isManager(user);
    if (!manager && user.role !== "supervisor") return { ok: false, error: "التوزيع الجماعي للمشرف فقط" };
    const ids = [...new Set(ticketIds)].slice(0, 200);
    if (!ids.length || !assignee) return { ok: false, error: "حدّد التذاكر والموظف" };

    const tickets = await prisma.ticket.findMany({
      where: { AND: [{ id: { in: ids }, status: "pending" }, ticketScope(user)] },
      select: { id: true, ticketNumber: true, assignedToId: true, teams: { where: { access: "holder" }, select: { teamId: true } } },
      orderBy: { createdAt: "asc" },
    });
    // المشرف بيوزّع التذاكر اللي عند فريقه بس
    const mine = tickets.filter((t) => manager || t.teams.some((h) => user.teamIds.includes(h.teamId)));
    if (!mine.length) return { ok: false, error: "التذاكر المحددة مش عند فريقك" };

    const teamIds = [...new Set(mine.flatMap((t) => t.teams.map((h) => h.teamId)))].filter((id) => manager || user.teamIds.includes(id));
    const people = await prisma.user.findMany({
      where: { isActive: true, role: { not: "viewer" }, teams: { some: { teamId: { in: teamIds } } } },
      select: { id: true, fullName: true, role: true, teams: { select: { teamId: true } }, _count: { select: { assignedTickets: { where: { status: "pending" } } } } },
    });
    const eligible = (t: (typeof mine)[number]) => people.filter((p) => p.teams.some((m) => t.teams.some((h) => h.teamId === m.teamId)));

    const load = new Map(people.map((p) => [p.id, p._count.assignedTickets]));
    const plan: { ticket: (typeof mine)[number]; to: (typeof people)[number] }[] = [];
    for (const t of mine) {
      const pool = eligible(t);
      let to: (typeof people)[number] | undefined;
      if (assignee === "even") {
        // بالتساوي: للموظف الأقل شغلًا (الموظفين أولًا، ولو مفيش يبقى أي عضو)
        const agents = pool.filter((p) => p.role === "agent");
        to = [...(agents.length ? agents : pool)].sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0))[0];
      } else to = pool.find((p) => p.id === assignee);
      if (!to || to.id === t.assignedToId) continue;
      load.set(to.id, (load.get(to.id) ?? 0) + 1);
      plan.push({ ticket: t, to });
    }
    if (!plan.length) return { ok: false, error: "مفيش تذاكر تتوزع — الموظف لازم يكون من الفريق اللي عنده التذاكر" };

    await prisma.$transaction(plan.map(({ ticket, to }) => prisma.ticket.update({
      where: { id: ticket.id },
      data: { assignedToId: to.id, events: { create: { actorId: user.id, action: "bulk_assigned", metadata: { to: to.fullName } } } },
    })));
    const per = new Map<string, string[]>();
    for (const { ticket, to } of plan) per.set(to.id, [...(per.get(to.id) ?? []), ticket.ticketNumber]);
    for (const [uid, nums] of per) {
      if (uid === user.id) continue;
      await notify({ userIds: [uid], type: "assigned", title: `أُسندت إليك ${nums.length} تذكرة`, body: nums.slice(0, 8).join("، ") + (nums.length > 8 ? "…" : "") });
    }
    refresh();
    const skipped = ids.length - plan.length;
    return { ok: true, warning: `تم توزيع ${plan.length} تذكرة على ${per.size} موظف${skipped ? ` — ${skipped} اتسابت زي ما هي` : ""}` };
  });
}

// ─── تعديل بيانات المستفيد (مع تسجيل التغيير في الهيستوري) ─
const FIELD_LABELS: Record<string, string> = {
  beneficiaryName: "الاسم", phone1: "الهاتف الأول", phone2: "الهاتف الثاني", caseCode: "الكود",
  relationship: "صلة القرابة", nationality: "الجنسية", nationalId: "الرقم القومي",
  unhcrNumber: "رقم المفوضية", description: "الوصف",
  age: "السن", gender: "النوع", location: "مكان الحالة",
};

export async function updateTicketDetails(ticketId: string, form: FormData): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { ticket, perms } = await loadWithPerms(user, ticketId);
    if (!perms.canAct) return { ok: false, error: "غير مصرح" };
    const details = readDetails(form);
    if ("error" in details) return { ok: false, error: details.error! };

    const before = ticket as unknown as Record<string, string | null>;
    const changes = Object.entries(details.data)
      .filter(([k, v]) => (before[k] ?? null) !== v)
      .map(([k, v]) => ({ field: k, label: FIELD_LABELS[k], from: before[k] ?? null, to: v }));
    if (changes.length === 0) return { ok: true };

    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        ...details.data,
        events: { create: { actorId: user.id, action: "details_updated", metadata: { changes } } },
      },
    });
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── مرفقات ──────────────────────────────────────────────
export async function uploadAttachments(ticketId: string, form: FormData): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    const { perms } = await loadWithPerms(user, ticketId);
    if (!perms.canComment) return { ok: false, error: "غير مصرح" };
    const att = await collectAttachments(form, user.id);
    if ("error" in att) return { ok: false, error: att.error! };
    const saved = att.saved;
    if (saved.length === 0) return { ok: false, error: "يُرجى اختيار ملف" };
    await prisma.$transaction([
      prisma.attachment.createMany({ data: saved.map((f) => ({ ...f, ticketId, uploadedById: user.id })) }),
      prisma.ticketEvent.create({
        data: { ticketId, actorId: user.id, action: "attachment_added", metadata: { files: saved.map((f) => f.fileName) } },
      }),
    ]);
    refresh(ticketId);
    return { ok: true };
  });
}

// ─── حذف نهائي (المدير بس) ────────────────────────────────
export async function deleteTicket(ticketId: string): Promise<Result> {
  return guard(async () => {
    const user = await requireUser();
    if (!isManager(user)) return { ok: false, error: "هذا الإجراء للمدير فقط" };
    const files = await prisma.attachment.findMany({ where: { ticketId }, select: { storageKey: true } });
    const gone = await prisma.ticket.delete({ where: { id: ticketId } });
    await logSystem(user.id, "ticket_deleted", { ticketNumber: gone.ticketNumber, beneficiaryName: gone.beneficiaryName });
    await Promise.all(files.map((f) => removeStoredFile(f.storageKey)));
    refresh();
    return { ok: true };
  });
}

// ─── للعرض ───────────────────────────────────────────────
export async function getTicketForView(ticketId: string) {
  const user = await requireUser();
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [{ id: ticketId }, ticketScope(user)] },
    include: {
      teams: { include: { team: true }, orderBy: { addedAt: "asc" } },
      teamVisits: { select: { teamId: true } },
      createdBy: { select: { fullName: true, username: true } },
      assignedTo: { select: { id: true, fullName: true } },
      closedBy: { select: { fullName: true } },
      receivedBy: { select: { fullName: true } },
      researchDecidedBy: { select: { fullName: true } },
      mersalDecidedBy: { select: { fullName: true } },
      comments: { orderBy: { createdAt: "asc" }, include: { author: { select: { fullName: true, username: true } } } },
      events: { orderBy: { createdAt: "asc" }, include: { actor: { select: { fullName: true } } } },
      attachments: { orderBy: { createdAt: "asc" }, include: { uploadedBy: { select: { fullName: true } } } },
    },
  });
  if (!ticket) return null;
  return { ticket, perms: ticketPermissions(user, ticket), user };
}

export type TicketView = NonNullable<Awaited<ReturnType<typeof getTicketForView>>>;
export type { LoadedTicket };
