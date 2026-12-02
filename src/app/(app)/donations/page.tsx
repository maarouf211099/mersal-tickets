import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isDonationUser } from "@/lib/access";
import { donationSourcesFor, donationTargets } from "@/lib/donations";
import { DONATION_SOURCE_CODES, DONOR_TYPES, normalizeDigits } from "@/lib/workflow";
import { PageHeader } from "@/components/ui/page-header";
import { CountUp } from "@/components/ui/count-up";
import { StatusBadge, TeamChip } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
const PAGE = 100;

type F = { status?: string; team?: string; source?: string; donor?: string; q?: string };

export default async function DonationsPage({ searchParams }: { searchParams: Promise<F> }) {
  const s = await auth();
  if (!s) redirect("/login");
  // القسم ده لفرق التبرعات العينية والمدير بس
  if (!isDonationUser(s.user)) notFound();
  const f = await searchParams;
  const status = f.status === "closed" ? "closed" : f.status === "all" ? "all" : "pending";
  const q = normalizeDigits(f.q?.trim() ?? "");

  const [targets, sourceTeams, canCreate] = await Promise.all([
    donationTargets(),
    prisma.team.findMany({ where: { code: { in: DONATION_SOURCE_CODES } }, select: { code: true, name: true } }),
    donationSourcesFor(s.user).then((x) => x.length > 0 && s.user.role !== "viewer"),
  ]);
  const sourceName = (code: string) => sourceTeams.find((t) => t.code === code)?.name ?? code;

  const base: Prisma.TicketWhereInput = { type: "donation" };
  const where: Prisma.TicketWhereInput = {
    AND: [
      base,
      ...(status !== "all" ? [{ status } as Prisma.TicketWhereInput] : []),
      ...(f.team ? [{ teams: { some: { teamId: f.team, access: "holder" as const } } }] : []),
      ...(f.source ? [{ donation: { sourceCode: f.source } }] : []),
      ...(f.donor ? [{ donation: { donorType: f.donor } }] : []),
      ...(q ? [{ OR: [
        { ticketNumber: { contains: q, mode: "insensitive" as const } }, { beneficiaryName: { contains: q, mode: "insensitive" as const } },
        { phone1: { contains: q } }, { phone2: { contains: q } },
        { donation: { donationType: { contains: q, mode: "insensitive" as const } } }, { donation: { directedTo: { contains: q, mode: "insensitive" as const } } },
      ] }] : []),
    ],
  };
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const [rows, total, open, closedMonth, byTeam] = await Promise.all([
    prisma.ticket.findMany({
      where, orderBy: status === "closed" ? { closedAt: "desc" } : { createdAt: "desc" }, take: PAGE,
      include: { donation: true, teams: { where: { access: "holder" }, include: { team: true } }, createdBy: { select: { fullName: true } } },
    }),
    prisma.ticket.count({ where }),
    prisma.ticket.count({ where: { ...base, status: "pending" } }),
    prisma.ticket.count({ where: { ...base, status: "closed", closedAt: { gte: monthStart } } }),
    prisma.ticketTeam.groupBy({ by: ["teamId"], where: { access: "holder", ticket: { type: "donation", status: "pending" } }, _count: true }),
  ]);
  const teamCount = (id: string) => byTeam.find((x) => x.teamId === id)?._count ?? 0;
  const qs = (extra: Partial<F>) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <div className="space-y-5">
      <PageHeader icon="🎁" title="التبرعات العينية" subtitle="تذاكر التبرعات العينية من السوشيال ميديا والكول سنتر وصفحة أهبة والدونر كير">
        {canCreate && (
          <Link href="/donations/new" className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-rose-500 to-rose-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-rose-900/20 transition hover:-translate-y-0.5">
            + تبرع جديد
          </Link>
        )}
      </PageHeader>

      <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Kpi label="مفتوحة" value={open} tone="bg-gradient-to-br from-rose-400 to-rose-600" href={`/donations?${qs({ status: "pending", team: "" })}`} active={status === "pending" && !f.team} />
        <Kpi label="اتقفلت الشهر ده" value={closedMonth} tone="bg-gradient-to-br from-emerald-400 to-emerald-600" href={`/donations?${qs({ status: "closed", team: "" })}`} active={status === "closed"} />
        {targets.map((t) => (
          <Kpi key={t.id} label={`عند ${t.name}`} value={teamCount(t.id)} color={t.color} href={`/donations?${qs({ status: "pending", team: t.id })}`} active={f.team === t.id} />
        ))}
      </div>

      <form method="get" className="card-glass grid grid-cols-2 gap-3 p-4 md:grid-cols-6">
        <Input name="q" defaultValue={q} placeholder="بحث: الاسم، الهاتف، نوع التبرع، موجّه لمين…" className="col-span-2" />
        <Select name="status" defaultValue={status}>
          <option value="pending">المفتوحة</option><option value="closed">المغلقة</option><option value="all">الكل</option>
        </Select>
        <Select name="team" defaultValue={f.team ?? ""}>
          <option value="">كل الفرق</option>{targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <Select name="source" defaultValue={f.source ?? ""}>
          <option value="">كل المصادر</option>{sourceTeams.map((t) => <option key={t.code} value={t.code!}>{t.name}</option>)}
        </Select>
        <div className="flex gap-2">
          <Select name="donor" defaultValue={f.donor ?? ""}><option value="">فرد / شركة</option>{DONOR_TYPES.map((d) => <option key={d}>{d}</option>)}</Select>
          <button className="rounded-xl bg-ink-800 px-4 text-sm font-semibold text-white hover:bg-ink-900">تصفية</button>
        </div>
      </form>

      <div className="px-1 text-sm text-slate-500">{total} تذكرة{total > PAGE && ` (أول ${PAGE})`}</div>
      <div className="card overflow-x-auto">
        <table className="data-table rows-in min-w-[960px]">
          <thead><tr><th>المتبرع</th><th>نوع التبرع</th><th>موجّه لمين</th><th>المصدر</th><th>لدى فريق</th><th>الحالة</th><th>أنشأها / التاريخ</th></tr></thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id} className="group relative cursor-pointer">
                <td className="border-r-4 border-r-rose-400">
                  <Link href={`/tickets/${t.id}`} className="font-medium text-brand-700 after:absolute after:inset-0 group-hover:underline">{t.beneficiaryName}</Link>
                  <div className="text-xs text-slate-500">
                    <span className="font-mono" dir="ltr">{t.phone1}</span> · {t.donation?.donorType === "شركة" ? "🏢 شركة" : "👤 فرد"}
                  </div>
                  <div className="font-mono text-[11px] text-slate-400">{t.ticketNumber}</div>
                </td>
                <td><span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800 ring-1 ring-rose-100">{t.donation?.donationType}</span></td>
                <td className="max-w-[220px] truncate text-sm text-slate-700">{t.donation?.directedTo}</td>
                <td className="text-xs text-slate-600">{t.donation ? sourceName(t.donation.sourceCode) : "—"}</td>
                <td><div className="flex flex-wrap gap-1">{t.teams.map((x) => <TeamChip key={x.teamId} name={x.team.name} color={x.team.color} />)}</div></td>
                <td>
                  <StatusBadge status={t.status} />
                  {t.closeCategory && <div className="mt-1 text-[11px] text-slate-500">{t.closeCategory}</div>}
                </td>
                <td className="whitespace-nowrap text-xs text-slate-500">{t.createdBy.fullName}<div>{formatDateTime(t.createdAt)}</div></td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={7} className="py-14 text-center text-sm text-slate-400"><div className="mb-2 text-4xl">🎁</div>مفيش تذاكر تبرعات مطابقة</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Kpi({ label, value, tone, color, href, active }: { label: string; value: number; tone?: string; color?: string; href: string; active?: boolean }) {
  return (
    <Link href={href} className={`card card-hover group flex items-center gap-3 p-3.5 ${active ? "ring-2 ring-rose-300" : ""}`}>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-md ${tone ?? ""}`} style={color ? { background: color } : undefined}>🎁</span>
      <div className="min-w-0">
        <div className="text-2xl font-bold leading-tight tabular-nums text-ink-900"><CountUp value={value} /></div>
        <div className="truncate text-xs text-slate-500">{label}</div>
      </div>
    </Link>
  );
}
