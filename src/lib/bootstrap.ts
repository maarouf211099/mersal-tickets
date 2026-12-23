import { randomBytes } from "node:crypto";
import { cleanupTmpUploads } from "./storage";
import { stageSlaTick } from "./stage-sla";
import { prisma } from "./prisma";
import { DEFAULT_TEAMS, SLA_RUNNING } from "./workflow";
import { notify, teamMemberIds } from "./notify";
import { backfillCaseDecisions, caseDecisionSyncTick } from "./case-sync";

const g = globalThis as unknown as { __mersalTicketsBoot?: boolean };

export async function bootstrap() {
  if (g.__mersalTicketsBoot) return;
  g.__mersalTicketsBoot = true;
  const bootAt = new Date();   // اللي اتاخد قبل اللحظة دي إرساله مستحيل يكون لسه شغال (العملية القديمة وقفت)

  try {
    await seedTeams();
    await seedAdmin();
  } catch (e) {
    // الغالب إن الـ migrations لسه ما اتعملتش: npm run db:migrate
    console.error("[mersal-tickets] bootstrap failed:", e);
  }

  setInterval(() => {
    slaBreachTick().catch((err) => console.error("[mersal-tickets] SLA tick failed:", err));
    socialDecisionTick().catch((err) => console.error("[mersal-tickets] social decision tick failed:", err));
    stageSlaTick().catch((err) => console.error("[mersal-tickets] stage SLA tick failed:", err));
    // قرارات/موافقات اتاخدت هنا وفشل تسجيلها «قرار» في ملف الحالة في سيستم الحالات → بتتعاد لوحدها
    caseDecisionSyncTick().catch((err) => console.error("[mersal-tickets] case decision sync tick failed:", err));
  }, 60_000).unref();
  // الملفات اللي اترفعت (/api/uploads) والفورم بتاعها ماتبعتش — بتتمسح بعد يوم
  setInterval(() => { cleanupTmpUploads().catch((err) => console.error("[mersal-tickets] tmp uploads cleanup failed:", err)); }, 3600_000).unref();

  // مرة مع كل تشغيل: القرارات اللي اتاخدت من زرار التذكرة في آخر 30 يوم ومااتسجلتش في سيستم الحالات بتدخل الطابور
  setTimeout(() => {
    backfillCaseDecisions(bootAt)
      .then((n) => { if (n) console.log(`[mersal-tickets] ${n} قرار/موافقة من التذاكر دخلوا طابور التسجيل في سيستم الحالات`); })
      .catch((err) => console.error("[mersal-tickets] case decision backfill failed:", err));
  }, 30_000).unref();
}

// بيضيف التيمات الأساسية لو مش موجودة (بالكود) — ما بيعدّلش أي تيم المدير غيّره
async function seedTeams() {
  for (const t of DEFAULT_TEAMS) {
    const exists = await prisma.team.findUnique({ where: { code: t.code } });
    if (exists) continue;
    await prisma.team.create({
      data: { code: t.code, name: t.name, color: t.color, description: t.description, isReceiver: t.isReceiver },
    });
  }
  for (const t of DEFAULT_TEAMS) {
    if (!t.transferOnlyFrom) continue;
    const [team, from] = await Promise.all([
      prisma.team.findUnique({ where: { code: t.code } }),
      prisma.team.findUnique({ where: { code: t.transferOnlyFrom } }),
    ]);
    if (team && from && !team.transferOnlyFromId) {
      await prisma.team.update({ where: { id: team.id }, data: { transferOnlyFromId: from.id } });
    }
  }
}

async function seedAdmin() {
  if ((await prisma.user.count()) > 0) return;
  const bcrypt = (await import("bcryptjs")).default;
  const username = (process.env.DEFAULT_ADMIN_USERNAME || "admin").toLowerCase();
  const password = process.env.DEFAULT_ADMIN_PASSWORD || randomBytes(9).toString("base64url");
  await prisma.user.create({
    data: {
      username,
      fullName: process.env.DEFAULT_ADMIN_NAME || "مدير النظام",
      passwordHash: await bcrypt.hash(password, 10),
      role: "manager",
      canReopen: true,
      canExport: true,
    },
  });
  console.log(`[mersal-tickets] تم إنشاء حساب المدير: ${username}` +
    (process.env.DEFAULT_ADMIN_PASSWORD ? " (كلمة المرور من .env)" : ` — كلمة المرور: ${password}`));
}

// إشعار مرة واحدة لكل تيكت عدّت موعد الـ SLA
async function slaBreachTick() {
  const now = new Date();
  const due = await prisma.ticket.findMany({
    where: { status: "pending", slaDeadline: { lt: now }, slaBreachNotifiedAt: null, ...SLA_RUNNING },
    select: {
      id: true, ticketNumber: true, createdById: true, assignedToId: true, beneficiaryName: true, caseCode: true,
      teams: { where: { access: "holder" }, select: { teamId: true } },
    },
    take: 200,
  });
  for (const t of due) {
    const claimed = await prisma.ticket.updateMany({
      where: { id: t.id, slaBreachNotifiedAt: null },
      data: { slaBreachNotifiedAt: now },
    });
    if (claimed.count === 0) continue;
    await prisma.ticketEvent.create({ data: { ticketId: t.id, action: "sla_breached" } });
    const members = await teamMemberIds(t.teams.map((x) => x.teamId));
    await notify({
      userIds: [...members, t.createdById, ...(t.assignedToId ? [t.assignedToId] : [])],
      ticketId: t.id,
      type: "sla_breached",
      title: `⛔ تجاوزت التذكرة مهلة الإنجاز: ${t.ticketNumber}`,
      body: `${t.beneficiaryName}${t.caseCode?.trim() ? ` — كود ${t.caseCode.trim()}` : ""}`,
    });
  }
}

// تنبيه قبل نهاية القرار الاجتماعي بـ7 أيام لطلبات الأجهزة اللي مع المرضى (مرة واحدة لكل طلب)
async function socialDecisionTick() {
  const now = new Date();
  const soon = new Date(now.getTime() + 7 * 86_400_000);
  const due = await prisma.deviceRequest.findMany({
    where: { stage: "with_patient", socialDecisionEnd: { lte: soon }, socialEndNotifiedAt: null },
    select: { id: true, ticketId: true, deviceType: true, socialDecisionEnd: true, ticket: { select: { ticketNumber: true, beneficiaryName: true, createdById: true } } },
    take: 100,
  });
  if (!due.length) return;
  const teams = await prisma.team.findMany({ where: { code: { in: ["FOLLOWUP_DOCTOR", "RESEARCH"] } }, select: { id: true } });
  const members = await teamMemberIds(teams.map((t) => t.id));
  for (const d of due) {
    const claimed = await prisma.deviceRequest.updateMany({ where: { id: d.id, socialEndNotifiedAt: null }, data: { socialEndNotifiedAt: now } });
    if (claimed.count === 0) continue;
    const ended = d.socialDecisionEnd! < now;
    await notify({
      userIds: [...members, d.ticket.createdById],
      ticketId: d.ticketId,
      type: "device_social_end",
      title: `${ended ? "⚠️ انتهى" : "⏳ قرب ينتهي"} القرار الاجتماعي — ${d.ticket.beneficiaryName} (${d.deviceType})`,
      body: `التذكرة ${d.ticket.ticketNumber} — الجهاز لسه مع المريض`,
    });
  }
}
