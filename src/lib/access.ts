import "server-only";
import type { Prisma } from "@prisma/client";
import type { SessionUser } from "./auth";
import { TEAM, isDonationTeamCode } from "./workflow";

export const isManager = (u: Pick<SessionUser, "role">) => u.role === "manager";

// الأبحاث وقرارات مرسال بس اللي شايفين تذاكرهم وحدهم — باقي الناس والمدير بيشوفوا كل التذاكر
const RESTRICTED_TEAMS: string[] = [TEAM.RESEARCH, TEAM.MERSAL_DECISIONS];
// اللي في فريق تاني كمان غير الأبحاث/القرارات بيشوف كل التذاكر زي أي حد
export const isRestricted = (u: Pick<SessionUser, "role" | "teamCodes" | "teamIds">) => {
  if (isManager(u)) return false;
  const restricted = u.teamCodes.filter((c) => RESTRICTED_TEAMS.includes(c)).length;
  // فرق التبرعات العينية ما بتفكّش تقييد الأبحاث/القرارات على التذاكر الطبية
  const medicalTeams = u.teamIds.length - u.teamCodes.filter((c) => isDonationTeamCode(c)).length;
  return restricted > 0 && restricted === medicalTeams;
};

// التبرعات العينية: بتظهر لأعضاء فرق التبرعات (المصدر والاستقبال) وللمدير بس
export const isDonationUser = (u: Pick<SessionUser, "role" | "teamCodes">) =>
  isManager(u) || u.teamCodes.some((c) => isDonationTeamCode(c));

// للأبحاث والقرارات: اللي عند فريقهم دلوقتي أو مرّت عليه قبل كده + اللي المستخدم عملها أو مسندة له
export function ticketScope(u: SessionUser): Prisma.TicketWhereInput {
  const base = medicalScope(u);
  if (isDonationUser(u)) return base;
  return { AND: [base, { type: { not: "donation" } }] };
}

function medicalScope(u: SessionUser): Prisma.TicketWhereInput {
  if (!isRestricted(u)) return {};
  return {
    OR: [
      { createdById: u.id },
      { assignedToId: u.id },
      ...(u.teamIds.length ? [
        { teams: { some: { teamId: { in: u.teamIds } } } },
        { teamVisits: { some: { teamId: { in: u.teamIds } } } },
      ] : []),
    ],
  };
}

// اللي عند فريق المستخدم دلوقتي (الافتراضي في القائمة والرئيسية علشان مفيش حاجة تتوه)
export function teamHoldScope(u: SessionUser): Prisma.TicketWhereInput {
  if (!isRestricted(u)) return {};
  return { teams: { some: { teamId: { in: u.teamIds }, access: "holder" } } };
}

type TicketForAccess = {
  status: "pending" | "closed";
  createdById: string;
  assignedToId?: string | null;
  teamVisits?: { teamId: string }[];
  triageLevel: string | null;
  researchDecision: string | null;
  type?: string;
  teams: { teamId: string; access: "holder" | "observer"; team: { code: string | null } }[];
  receivedAt?: Date | null;
};

export function ticketPermissions(u: SessionUser, t: TicketForAccess) {
  const manager = isManager(u);
  const holders = t.teams.filter((x) => x.access === "holder");
  const holderCodes = holders.map((h) => h.team.code);
  const canView = t.type === "donation"
    ? isDonationUser(u)
    : !isRestricted(u) || t.createdById === u.id || (!!t.assignedToId && t.assignedToId === u.id)
      || t.teams.some((x) => u.teamIds.includes(x.teamId)) || (t.teamVisits ?? []).some((x) => u.teamIds.includes(x.teamId));
  const pending = t.status === "pending";
  const writer = u.role !== "viewer";
  // أي مستخدم (غير المشاهد) يقدر يتصرف في أي تيكت مفتوحة — وكل تصرف بيتسجل في السجل باسمه
  const canAct = pending && writer;
  const memberOf = (code: string) => manager || u.teamCodes.includes(code);

  return {
    canView,
    canComment: canView && writer,
    canAct, // تحويل / إسناد / تعديل بيانات / قفل / مرفقات
    canClose: canAct,
    canReopen: !pending && canView && (manager || u.canReopen),
    canTriage: canAct && holderCodes.includes(TEAM.HOTLINE_DOCTOR) && !t.triageLevel && memberOf(TEAM.HOTLINE_DOCTOR),
    canResearch: canAct && holderCodes.includes(TEAM.RESEARCH) && t.researchDecision === "pending" && memberOf(TEAM.RESEARCH),
    // زراير قرارات مرسال (تكفل / استبعاد / غلق) — مش لطلبات الأجهزة (ليها مسار خاص)
    canMersalDecide: canAct && holderCodes.includes(TEAM.MERSAL_DECISIONS) && t.type !== "device_request" && memberOf(TEAM.MERSAL_DECISIONS),
    canDelete: manager,
    // زرار "استلام": لأعضاء الفريق اللي عنده التيكت (والمدير)، مرة واحدة بعد كل تحويل
    canReceive: pending && writer && !t.receivedAt && (manager || holders.some((h) => u.teamIds.includes(h.teamId))),
  };
}
