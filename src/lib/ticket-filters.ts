import "server-only";
import type { Prisma } from "@prisma/client";
import type { SessionUser } from "./auth";
import { teamHoldScope, ticketScope } from "./access";
import { SLA_RUNNING, normalizeDigits } from "./workflow";

export type TicketFilters = {
  status?: string; type?: string; source?: string; teamId?: string;
  q?: string; sla?: string; recv?: string; mine?: string; page?: string; view?: string;
  period?: string; sort?: string; dir?: string;
};

// فترة الإنشاء: اليوم / آخر 7 أيام / آخر 30 يوم (بتوقيت القاهرة)
function periodStart(period: string | undefined): Date | null {
  if (period !== "today" && period !== "7d" && period !== "30d") return null;
  const cairoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
  const start = new Date(`${cairoToday}T00:00:00+02:00`);
  const days = period === "today" ? 0 : period === "7d" ? 6 : 29;
  return new Date(start.getTime() - days * 86_400_000);
}

export const UNRECEIVED: Prisma.TicketWhereInput = { status: "pending", receivedAt: null, type: { not: "device_request" } };
export const isUnreceived = (t: { status: string; receivedAt: Date | null; type: string }) =>
  t.status === "pending" && !t.receivedAt && t.type !== "device_request";

// نفس الفلاتر للقائمة وللتصدير — والـ scope دايماً بيتطبق
export function buildTicketWhere(user: SessionUser, f: TicketFilters): Prisma.TicketWhereInput {
  const and: Prisma.TicketWhereInput[] = [ticketScope(user)];
  const status = f.status ?? "all";
  if (status === "pending" || status === "closed") and.push({ status });
  if (f.type === "new_case" || f.type === "follow_up" || f.type === "emergency" || f.type === "device_request" || f.type === "donation") and.push({ type: f.type });
  // التبرعات العينية ليها قسم لوحدها — مش بتظهر في قايمة التذاكر العادية
  if (f.type !== "donation") and.push({ type: { not: "donation" } });
  if (f.source === "call_center" || f.source === "social_media" || f.source === "reception" || f.source === "clinics") {
    and.push({ source: f.source });
  }
  // الافتراضي لغير المدير: اللي عند فريقه دلوقتي — view=all يعرض كل اللي مرّ على فريقه
  if (f.view !== "all") and.push(teamHoldScope(user));
  if (f.teamId === "mine") and.push({ OR: [{ createdById: user.id }, { teams: { some: { teamId: { in: user.teamIds } } } }] });
  else if (f.teamId) and.push({ teams: { some: { teamId: f.teamId, access: "holder" } } });
  if (f.mine === "1") and.push({ assignedToId: user.id });
  const from = periodStart(f.period);
  if (from) and.push({ createdAt: { gte: from } });
  // 🔔 لسه محدش استلمها (التذاكر المفتوحة — طلبات الأجهزة مالهاش استلام)
  if (f.recv === "no") and.push(UNRECEIVED);
  if (f.sla === "breached") and.push({ status: "pending", slaDeadline: { lt: new Date() }, ...SLA_RUNNING });
  const q = normalizeDigits(f.q?.trim() ?? "");
  if (q) {
    const c = { contains: q, mode: "insensitive" as const };
    and.push({
      OR: [
        { ticketNumber: c }, { beneficiaryName: c }, { phone1: c }, { phone2: c },
        { caseCode: c }, { nationalId: c }, { unhcrNumber: c },
      ],
    });
  }
  return { AND: and };
}
