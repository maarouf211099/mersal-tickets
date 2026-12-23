import { notFound } from "next/navigation";
import { caseDecisionSyncEnabled, caseRegisterEnabled, casesEnabled, fetchNewCaseLookups } from "@/lib/cases";
import { RegisterCaseCard } from "./register-case";
import { syncStageSla } from "@/lib/stage-sla";
import { StageSlaCard } from "@/components/tickets/stage-sla-card";
import { hasCaseCode, isSlaClass, medicalDoctorLabel } from "@/lib/workflow";
import { CaseHistoryCard } from "@/components/tickets/case-history";
import { prisma } from "@/lib/prisma";
import { getTicketForView } from "@/actions/tickets";
import { isManager } from "@/lib/access";
import { EGYPTIAN, hasSla, slaApprovedAt, SOURCE_LABELS, TRIAGE_LABELS, TYPE_LABELS, slaState, transferTargetsForTicket } from "@/lib/workflow";
import { SlaBadge, StatusBadge, TeamChip, TypeBadge } from "@/components/ui/badge";
import { SlaCountdown } from "@/components/tickets/sla-countdown";
import { displayName, formatBytes, formatDateTime, formatSince } from "@/lib/utils";
import { PLAYABLE_VIDEO } from "@/lib/storage";
import { TicketActions } from "./actions-panel";
import { CommentBox } from "./comment-box";
import { UploadBox } from "./upload-box";
import { CommentBody } from "./comment-item";
import Link from "next/link";
import { canRequestAmbulance } from "@/lib/ambulance-access";
import { STATUS_AR as AMB_STATUS, ambulanceEnabled, ambulanceLink, ambulanceStatus } from "@/lib/ambulance";
import { describeEvent } from "@/lib/event-text";
import { RichText } from "@/components/ui/rich-text";
import { getSettings } from "@/lib/settings";
import { DeviceActions } from "@/components/devices/device-actions";
import { DeviceStepper } from "@/components/devices/stepper";
import { DEVICE_STAGE_TEAM, TEAM, ageGroup, type DeviceStage } from "@/lib/workflow";
import { CopyButton } from "@/components/ui/copy-button";
import { Avatar } from "@/components/ui/avatar";

export const dynamic = "force-dynamic";

export default async function TicketDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // مهلة المراحل تتظبط على وضع التذكرة قبل العرض (لو ليها تصنيف A/B/C)
  await syncStageSla(id).catch(() => {});
  const view = await getTicketForView(id);
  if (!view) notFound();
  const { ticket, perms, user } = view;

  const approvedAt = slaApprovedAt(ticket);
  const holders = ticket.teams.filter((t) => t.access === "holder");
  const stageRows = ticket.slaClass ? await prisma.ticketStage.findMany({ where: { ticketId: ticket.id }, orderBy: { startedAt: "asc" } }) : [];
  // تذكرة تبرع عيني: بياناتها في جدول Donation
  const don = ticket.type === "donation" ? await prisma.donation.findUnique({ where: { ticketId: ticket.id } }) : null;
  const donSource = don ? await prisma.team.findUnique({ where: { code: don.sourceCode }, select: { name: true } }) : null;
  const [allTeams, people] = await Promise.all([
    prisma.team.findMany({ orderBy: { name: "asc" } }),
    // كل المستخدمين بيشوفوا التيكت — للمنشن، والإسناد بيتفلتر تحت على التيم اللي ماسكها
    prisma.user.findMany({
      where: {
        isActive: true,
      },
      select: { id: true, username: true, fullName: true, role: true, teams: { select: { teamId: true } } },
      orderBy: { fullName: "asc" },
    }),
  ]);
  const targets = transferTargetsForTicket(allTeams, user.teamIds, isManager(user), holders.map((h) => h.teamId), ticket.type, ticket.teamVisits.map((v) => v.teamId));
  const holderIds = new Set(holders.map((h) => h.teamId));
  const assignable = people.filter((p) => p.role !== "viewer" && p.teams.some((t) => holderIds.has(t.teamId)));

  type Item =
    | { kind: "comment"; at: Date; c: (typeof ticket.comments)[number] }
    | { kind: "event"; at: Date; e: (typeof ticket.events)[number] };
  const timeline: Item[] = [
    ...ticket.comments.map((c) => ({ kind: "comment" as const, at: c.createdAt, c })),
    // تعديل وحذف التحديثات مش بيظهروا في سجل التذكرة — بيتسجلوا في السجل العام للمدير بس
    ...ticket.events.filter((e) => !HIDDEN_EVENTS.has(e.action)).map((e) => ({ kind: "event" as const, at: e.createdAt, e })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  // طلبات الإسعاف: بنحدّث حالتها من نظام الإسعاف لو آخر قراءة أقدم من دقيقتين
  let ambReqs = await prisma.ambulanceRequest.findMany({
    where: { ticketId: ticket.id }, orderBy: { createdAt: "desc" }, include: { createdBy: { select: { fullName: true } } },
  });
  if (ambulanceEnabled() && ambReqs.some((r) => !r.lastCheckedAt || Date.now() - r.lastCheckedAt.getTime() > 120_000)) {
    await Promise.all(ambReqs.map(async (r) => {
      try {
        const st = await ambulanceStatus(r.remoteId);
        if (st.status) await prisma.ambulanceRequest.update({ where: { id: r.id }, data: { lastStatus: st.status, lastCheckedAt: new Date() } });
      } catch { /* نظام الإسعاف مش متاح — آخر حالة معروفة */ }
    }));
    ambReqs = await prisma.ambulanceRequest.findMany({
      where: { ticketId: ticket.id }, orderBy: { createdAt: "desc" }, include: { createdBy: { select: { fullName: true } } },
    });
  }
  const settings = await getSettings();
  // طلب جهاز طبي
  const dreq = ticket.type === "device_request" ? await prisma.deviceRequest.findUnique({ where: { ticketId: ticket.id } }) : null;
  const dDevice = dreq?.deviceId ? await prisma.device.findUnique({ where: { id: dreq.deviceId } }) : null;
  const dAvailable = dreq && ["awaiting_stock", "awaiting_delivery"].includes(dreq.stage)
    ? await prisma.device.findMany({ where: { type: dreq.deviceType, status: "in_stock" }, orderBy: { createdAt: "asc" }, select: { id: true, serial: true, internalPacking: true } })
    : [];
  const inTeam = (code: string) => isManager(user) || user.teamCodes.includes(code);
  const stageTeam = dreq ? DEVICE_STAGE_TEAM[dreq.stage as DeviceStage] : undefined;
  const canAmbulance = canRequestAmbulance(user) && ticket.status === "pending";

  const since = holders.reduce<Date | null>((a, h) => (!a || h.addedAt > a ? h.addedAt : a), null);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* الموبايل: الإجراءات تحت خالص — زرار عايم يودّي لها */}
      {ticket.status === "pending" && (
        <a href="#actions" className="no-print fixed bottom-24 left-3 z-30 inline-flex items-center gap-1.5 rounded-full bg-ink-800 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-ink-950/30 lg:hidden">
          ⚡ الإجراءات
        </a>
      )}
      <div className="space-y-6 lg:col-span-2">
        <div className={`card flex flex-wrap items-center gap-x-4 gap-y-2 border-r-4 p-4 ${ticket.status === "closed" ? "border-r-slate-400 bg-slate-50" : "border-r-brand-500 bg-brand-50/40"}`}>
          <span className="text-sm font-semibold text-slate-700">📍 التذكرة الآن:</span>
          {ticket.status === "closed" ? (
            <span className="text-sm text-slate-700">
              مغلقة{ticket.closedAt && <> {formatSince(ticket.closedAt)}</>}
              {ticket.closedBy && <> — أغلقها {displayName(ticket.closedBy.fullName)}</>}
            </span>
          ) : (
            <>
              <span className="flex flex-wrap items-center gap-1.5 text-sm text-slate-700">
                لدى {holders.map((h) => <TeamChip key={h.teamId} name={h.team.name} color={h.team.color} />)}
                {since && <span className="text-slate-500">{formatSince(since)}</span>}
              </span>
              <span className="text-sm text-slate-700">
                المسؤول: <b>{ticket.assignedTo ? displayName(ticket.assignedTo.fullName) : "لم يُسند بعد"}</b>
              </span>
              {ticket.receivedAt ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
                  📥 استلمها {ticket.receivedBy ? displayName(ticket.receivedBy.fullName) : "—"} {formatSince(ticket.receivedAt)}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200">
                  ⏳ لم تُستلم بعد
                </span>
              )}
              {perms.canAct && !holders.some((h) => user.teamIds.includes(h.teamId)) && (
                <span className="w-full text-xs text-slate-500">
                  التذكرة ليست لدى فريقك — يمكنك التعديل عليها، وكل تعديل يُسجَّل باسمك في سجل التذكرة.
                </span>
              )}
            </>
          )}
        </div>

        <div className="card overflow-hidden">
          <div className={`h-1.5 ${TYPE_BAND[ticket.type]}`} />
          <div className="p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-4">
              <span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-xl font-bold text-white shadow-sm ${TYPE_AVATAR[ticket.type]}`}>
                {ticket.beneficiaryName.trim().charAt(0)}
              </span>
              <div>
                <div className="flex items-center gap-1 font-mono text-sm text-slate-500">
                  {ticket.ticketNumber}<CopyButton text={ticket.ticketNumber} label="رقم التذكرة" />
                </div>
                <h1 className="text-2xl font-bold text-slate-900">{ticket.beneficiaryName}</h1>
                {hasCaseCode(ticket.caseCode) && (
                  <div className="mt-0.5 inline-flex items-center gap-1 rounded-lg bg-ink-800/[0.06] px-2 py-0.5 text-sm font-semibold text-ink-800">
                    كود الحالة: <span className="font-mono" dir="ltr">{ticket.caseCode}</span><CopyButton text={ticket.caseCode ?? ""} label="كود الحالة" />
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ticket.teams.map((t) => (
                    <TeamChip key={t.teamId} name={t.team.name} color={t.team.color} observer={t.access === "observer"} />
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <TypeBadge type={ticket.type} />
              <StatusBadge status={ticket.status} />
              <SlaBadge state={slaState(ticket)} />
            </div>
          </div>

          <div className="mb-4 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
            <Info label="مهلة الإنجاز">
              {!hasSla(ticket) ? "بدون مهلة" : approvedAt ? <>توقفت عند {ticket.mersalPrelimAt?.getTime() === approvedAt.getTime() ? "الموافقة المبدئية" : "القرار"}<div className="text-xs text-slate-500">{formatDateTime(approvedAt)}</div></> : ticket.status === "pending" ? <SlaCountdown deadline={ticket.slaDeadline.toISOString()} /> : formatDateTime(ticket.slaDeadline)}
            </Info>
            <Info label="تاريخ الإنشاء">{formatDateTime(ticket.createdAt)}</Info>
            <Info label="أنشأها">{displayName(ticket.createdBy.fullName)}</Info>
            <Info label="المسؤول">{ticket.assignedTo ? displayName(ticket.assignedTo.fullName) : "—"}</Info>
          </div>

{don ? (
          <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
            <Info label="رقم الهاتف" mono><Phone n={ticket.phone1} /></Info>
            <Info label="رقم الواتساب" mono>{don.whatsapp
              ? <a href={`https://wa.me/${don.whatsapp.replace(/\D/g, "").replace(/^0/, "20")}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-emerald-700 hover:underline">{don.whatsapp} 💬</a>
              : "—"}</Info>
            <Info label="نوع المتبرع">{don.donorType === "شركة" ? "🏢 شركة" : "👤 فرد"}</Info>
            <Info label="نوع التبرع"><span className="font-semibold text-rose-800">{don.donationType}</span></Info>
            <Info label="موجّه لمين">{don.directedTo}</Info>
            <Info label="مصدر التذكرة">{donSource?.name ?? don.sourceCode}</Info>
          </div>
          ) : (
          <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
            <Info label="الهاتف الأول" mono><Phone n={ticket.phone1} /></Info>
            {ticket.phone2 && <Info label="الهاتف الثاني" mono><Phone n={ticket.phone2} /></Info>}
            {!hasCaseCode(ticket.caseCode) && <Info label="كود الحالة"><span className="text-amber-700">لم يُسجَّل{ticket.caseCode?.trim() ? ` («${ticket.caseCode.trim()}»)` : ""}</span></Info>}
            {ticket.age != null && <Info label="السن">{ticket.age}</Info>}
            {ticket.gender && <Info label="النوع">{ticket.gender}</Info>}
            {ticket.location && <Info label="مكان الحالة">{ticket.location}</Info>}
            <Info label="صلة القرابة">{ticket.relationship}</Info>
            <Info label="الجنسية">{ticket.nationality}</Info>
            {ticket.nationality === EGYPTIAN
              ? ticket.nationalId && <Info label="الرقم القومي" mono>{ticket.nationalId}</Info>
              : ticket.unhcrNumber && <Info label="رقم المفوضية" mono>{ticket.unhcrNumber}</Info>}
            <Info label="المصدر">{SOURCE_LABELS[ticket.source]}</Info>
            <Info label="نوع التذكرة">{TYPE_LABELS[ticket.type]}</Info>
            {ticket.triageLevel && <Info label="تصنيف الطبيب">{TRIAGE_LABELS[ticket.triageLevel]}</Info>}
            {ticket.researchDecision && (
              <Info label="قرار الأبحاث">
                {{ pending: "⏳ في الانتظار", accepted: "✅ مقبولة", rejected: "❌ مرفوضة" }[ticket.researchDecision]}
                {ticket.researchDecidedBy && <span className="text-xs text-slate-400"> — {displayName(ticket.researchDecidedBy.fullName)}</span>}
              </Info>
            )}
            {ticket.mersalPrelimAt && (
              <Info label="موافقة مبدئية">
                <span className="font-bold text-amber-700">✅ موافقة مبدئية{!ticket.mersalDecision && " — مستنية القرار النهائي"}</span>
                {ticket.mersalPrelimBy && <span className="text-xs text-slate-400"> — {ticket.mersalPrelimBy}</span>}
                {ticket.mersalPrelimText && <span className="block text-xs text-slate-500 whitespace-pre-line">{ticket.mersalPrelimText}</span>}
              </Info>
            )}
            {ticket.mersalDecision && (
              <Info label="قرار مرسال">
                {/* التكفل أخضر والاستبعاد أحمر */}
                <span className={ticket.mersalDecision === "sponsor" ? "font-bold text-emerald-700" : ticket.mersalDecision === "exclude" ? "font-bold text-red-700" : "font-bold text-slate-600"}>
                  {{ sponsor: "🤝 تكفل", exclude: "🚫 استبعاد", close: "🔒 غلق" }[ticket.mersalDecision] ?? ticket.mersalDecision}
                </span>
                {ticket.mersalDecidedBy && <span className="text-xs text-slate-400"> — {displayName(ticket.mersalDecidedBy.fullName)}</span>}
              </Info>
            )}
            {ticket.sponsorAmount && <Info label="قيمة المساهمة">{ticket.sponsorAmount}</Info>}
            {ticket.sponsorRate && <Info label="معدل المساهمة">{ticket.sponsorRate}</Info>}
            {ticket.decisionDuration && <Info label="مدة القرار">{ticket.decisionDuration}</Info>}
            {ticket.decisionCommittee && <Info label="أعضاء لجنة القرار">{ticket.decisionCommittee}</Info>}
            {ticket.mersalDecision && ticket.decisionSource === "cases" && <Info label="مصدر القرار">🗂️ سيستم الحالات</Info>}
            {ticket.researchRequestType && <Info label="نوع طلب الأبحاث">{ticket.researchRequestType}</Info>}
          </div>
          )}

          {ticket.description && (
            <div className="mt-4">
              <div className="mb-1 text-xs font-medium text-slate-500">{don ? "ملاحظات" : "تفاصيل الحالة"}</div>
              <p className="rounded-lg bg-slate-50 p-3 text-sm leading-relaxed text-slate-800"><RichText text={ticket.description} /></p>
            </div>
          )}

          {ticket.status === "closed" && (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <span className="font-semibold">أُغلقت</span>
              {ticket.closedAt && <> في {formatDateTime(ticket.closedAt)}</>}
              {ticket.closedBy && <> بواسطة {displayName(ticket.closedBy.fullName)}</>}
              {ticket.closeCategory && (
                <div className="mt-1.5"><span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-700">سبب الإغلاق: {ticket.closeCategory}</span></div>
              )}
              {ticket.closeReason && <p className="mt-1 text-slate-700"><RichText text={ticket.closeReason} /></p>}
            </div>
          )}
          </div>
        </div>

        {isSlaClass(ticket.slaClass) && (
          <StageSlaCard ticketId={ticket.id} slaClass={ticket.slaClass} now={new Date().toISOString()}
            canChange={ticket.status === "pending" && (isManager(user) || user.teamCodes.includes(TEAM.HOTLINE_DOCTOR))}
            stages={stageRows.map((s) => ({ id: s.id, stage: s.stage, startedAt: s.startedAt.toISOString(), dueAt: s.dueAt.toISOString(), endedAt: s.endedAt?.toISOString() ?? null }))} />
        )}

        {!hasCaseCode(ticket.caseCode) && !don && !dreq && perms.canComment && (caseRegisterEnabled() ? (
          <RegisterCaseCard ticketId={ticket.id} ticketNumber={ticket.ticketNumber} oldValue={ticket.caseCode?.trim() || null}
            lookups={await fetchNewCaseLookups().catch(() => null)} />
        ) : isManager(user) && (
          <div className="card border-amber-200 bg-amber-50/60 p-4 text-sm text-amber-800">
            🗂️ تسجيل الحالة في سيستم الحالات من هنا مش متاح: ربط سيستم الحالات مش متظبط على السيرفر (CASES_URL + CASES_WEBHOOK_SECRET في .env).
          </div>
        ))}

        {casesEnabled() && ticket.caseCode?.trim() && <CaseHistoryCard ticketId={ticket.id} caseCode={ticket.caseCode.trim()} />}

        {(ambReqs.length > 0 || canAmbulance) && (
          <div className="card p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <SectionTitle icon="🚑" title="طلبات الإسعاف" count={ambReqs.length} />
              {canAmbulance && (
                <Link href={`/tickets/${ticket.id}/ambulance`} className="no-print inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-red-600/20 transition hover:-translate-y-0.5 hover:bg-red-700">
                  🚑 طلب إسعاف
                </Link>
              )}
            </div>
            {ambReqs.length === 0 ? (
              <p className="text-sm text-slate-400">لم يُرسل أي طلب إسعاف لهذه التذكرة بعد.</p>
            ) : (
              <ul className="space-y-2">
                {ambReqs.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 px-3 py-2.5 text-sm">
                    <div>
                      <a href={ambulanceLink(r.remoteId)} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-700 hover:underline">
                        بلاغ إسعاف #{r.remoteId}
                      </a>
                      <span className="text-slate-500"> — {r.service} · موعد الخدمة {r.serviceDate}</span>
                      <div className="text-xs text-slate-400">أرسله {displayName(r.createdBy.fullName)} • {formatDateTime(r.createdAt)}</div>
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${AMB_TONE[r.lastStatus ?? ""] ?? "bg-slate-100 text-slate-600"}`}>
                      {AMB_STATUS[r.lastStatus ?? ""] ?? "غير معروف"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {dreq && (
          <div className="card overflow-hidden">
            <div className="border-b border-slate-100 bg-gradient-to-l from-sky-50 to-white p-5">
              <SectionTitle icon="🩺" title={`طلب جهاز: ${dreq.deviceType}`} />
              <DeviceStepper stage={dreq.stage as DeviceStage} />
            </div>
            <div className="grid grid-cols-2 gap-3 p-5 text-sm md:grid-cols-3">
              <Info label="كود المريض" mono>{ticket.caseCode ?? "—"}</Info>
              <Info label="التصنيف العمري">{ageGroup(ticket.age) ?? "—"}</Info>
              <Info label="الديانة">{dreq.religion ?? "—"}</Info>
              <Info label="المحافظة">{dreq.governorate ?? "—"}</Info>
              <Info label="المدينة">{dreq.city ?? "—"}</Info>
              <Info label="المنطقة">{dreq.area ?? "—"}</Info>
              <div className="col-span-2 md:col-span-3"><Info label="العنوان بالتفصيل">{dreq.address ?? "—"}</Info></div>
              <Info label="زيارة تمريضية">{dreq.nursingVisit ? `نعم — ${dreq.nursingFrequency ?? ""}` : "لا"}</Info>
              <Info label="مساهمة">{dreq.hasContribution ? `${dreq.contributionType} — ${dreq.contributionAmount?.toLocaleString("ar-EG")} ج` : "لا"}</Info>
              <Info label="نهاية القرار الاجتماعي">
                {dreq.socialDecisionEnd ? (
                  <span className={dreq.socialDecisionEnd < new Date() ? "text-red-600" : ""}>
                    {new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeZone: "Africa/Cairo" }).format(dreq.socialDecisionEnd)}
                    {dreq.socialDecisionEnd < new Date() && " (منتهي)"}
                  </span>
                ) : "—"}
              </Info>
              {dreq.socialDecision && <div className="col-span-2 md:col-span-3"><Info label="آخر قرار اجتماعي"><RichText text={dreq.socialDecision} /></Info></div>}
            </div>
            {dDevice && (
              <div className="mx-5 mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div>
                  <div className="text-xs font-medium text-emerald-700">{dreq.stage === "with_patient" ? "الجهاز مع المريض" : "الجهاز اللي اتصرف"}</div>
                  <Link href={`/devices/${dDevice.id}`} className="font-mono text-base font-bold text-slate-900 hover:text-brand-700">{dDevice.serial}</Link>
                  {dDevice.internalPacking && <span className="mr-2 font-mono text-xs text-slate-500">IP {dDevice.internalPacking}</span>}
                </div>
                <div className="text-left text-xs text-slate-600">
                  {dreq.deliveredAt && <div>اتسلّم {formatDateTime(dreq.deliveredAt)} ({formatSince(dreq.deliveredAt)})</div>}
                  {dreq.returnedAt && <div>رجع {formatDateTime(dreq.returnedAt)}</div>}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="card p-6">
          <SectionTitle icon="📎" title="المرفقات" count={ticket.attachments.length} />
          <ul className="space-y-1.5">
            {ticket.attachments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 px-3 py-2.5 text-sm transition hover:border-brand-200 hover:bg-brand-50/40">
                <a href={`/api/attachments/${a.id}`} target="_blank" rel="noopener" className="flex min-w-0 items-center gap-2 font-medium text-brand-700 hover:underline">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-xs font-bold uppercase text-brand-700">{a.fileName.split(".").pop()?.slice(0, 4)}</span>
                  <span className="truncate">{a.fileName}</span>
                </a>
                <span className="shrink-0 text-xs text-slate-400">
                  {formatBytes(Number(a.size))} · {displayName(a.uploadedBy.fullName)} · {formatDateTime(a.createdAt)}
                </span>
                {PLAYABLE_VIDEO.has(a.mimeType) && (
                  // 🎬 الفيديو بيشتغل في مكانه (بيتحمّل جزء جزء — Range)
                  <video controls preload="metadata" className="no-print mt-1 max-h-80 w-full rounded-lg bg-black" src={`/api/attachments/${a.id}`} />
                )}
              </li>
            ))}
            {ticket.attachments.length === 0 && <li className="text-sm text-slate-400">لا توجد مرفقات</li>}
          </ul>
          {perms.canComment && <div className="no-print mt-3"><UploadBox ticketId={ticket.id} /></div>}
        </div>

        <div className="card p-6">
          <SectionTitle icon="🕘" title="السجل والتحديثات" count={timeline.length} />
          <ol className="stagger relative space-y-4 before:absolute before:bottom-2 before:right-[15px] before:top-2 before:w-px before:bg-slate-200">
            {timeline.map((it) =>
              it.kind === "comment" ? (
                <li key={it.c.id} className="relative flex gap-3">
                  <Avatar name={it.c.author.fullName} className="relative z-10 ring-4" />
                  <div className={`min-w-0 flex-1 rounded-xl border p-3 ${it.c.kind === "note" ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white shadow-sm"}`}>
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800">
                        {displayName(it.c.author.fullName)} <bdi dir="ltr" className="font-normal text-slate-400">@{it.c.author.username}</bdi>
                        <span className={`mr-2 rounded-full px-2 py-0.5 text-[10px] font-semibold ${it.c.kind === "note" ? "bg-amber-200 text-amber-900" : "bg-slate-100 text-slate-600"}`}>
                          {it.c.kind === "note" ? "📝 ملاحظة" : "🔄 تحديث"}
                        </span>
                      </span>
                      <span className="text-slate-400">
                        {formatDateTime(it.c.createdAt)}
                      </span>
                    </div>
                    <CommentBody id={it.c.id} body={it.c.body} mine={it.c.authorId === user.id && user.role !== "viewer"} canDelete={isManager(user)}>
                      <p className="text-sm leading-relaxed text-slate-800"><RichText text={it.c.body} /></p>
                    </CommentBody>
                  </div>
                </li>
              ) : (
                <li key={it.e.id} className="relative flex items-start gap-3">
                  <span className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center">
                    <span className={`h-3 w-3 rounded-full ring-4 ring-white ${EVENT_DOT[it.e.action] ?? "bg-slate-300"}`} />
                  </span>
                  <div className="min-w-0 pt-1 text-xs">
                    <div className="text-sm text-slate-700"><RichText text={describeEvent(it.e.action, it.e.metadata)} /></div>
                    <div className="mt-0.5 text-slate-400">{it.e.actor ? displayName(it.e.actor.fullName) : "النظام"} • {formatDateTime(it.e.createdAt)}</div>
                  </div>
                </li>
              ),
            )}
          </ol>
          {perms.canComment && (
            <div className="no-print mt-4">
              <CommentBox ticketId={ticket.id} people={people.map((p) => ({ username: p.username, fullName: p.fullName }))}
                medicalCode={caseDecisionSyncEnabled() && medicalDoctorLabel(user.teamCodes) && ticket.caseCode?.trim() ? ticket.caseCode.trim() : null} />
            </div>
          )}
        </div>
      </div>

      <div id="actions" className="no-print scroll-mt-24 space-y-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto lg:pb-4">
        {dreq && ticket.status === "pending" && (
          <DeviceActions ticketId={ticket.id} stage={dreq.stage} deviceType={dreq.deviceType} available={dAvailable}
            canDecide={!!stageTeam && ["doctor_review", "research_review", "decisions_review"].includes(dreq.stage) && inTeam(stageTeam)}
            canProcure={inTeam(TEAM.PROCUREMENT)} canWarehouse={inTeam(TEAM.WAREHOUSE)} canEdit={user.role !== "viewer"} />
        )}
        <TicketActions
          isDevice={!!dreq}
          deviceWithPatient={dreq?.stage === "with_patient"}
          ticketId={ticket.id}
          perms={perms}
          isManager={isManager(user)}
          targets={targets.map((t) => ({ id: t.id, name: t.name, isResearch: t.code === TEAM.RESEARCH }))}
          casesOn={casesEnabled()}
          // القرار بيتاخد من سيستم الحالات لما الربط العكسي مفعّل — والمدير بس يقدر ياخده من هنا كاحتياطي
          mersalInCases={!!process.env.CASES_WEBHOOK_SECRET && !isManager(user)}
          // التحويل للأبحاث من القرارات: نوع الطلب اختياري
          researchTypeOptional={inTeam(TEAM.MERSAL_DECISIONS) && ticket.teams.some((t) => t.access === "holder" && t.team.code === TEAM.MERSAL_DECISIONS)}
          caseLink={ticket.caseCode?.trim() ? `${(process.env.CASES_PUBLIC_URL || "https://mersal-ngo.info:4443").replace(/\/+$/, "")}/#case=${encodeURIComponent(ticket.caseCode.trim())}` : null}
          assignable={assignable.map((p) => ({ id: p.id, fullName: p.fullName }))}
          assignedToId={ticket.assignedToId}
          isEmergency={ticket.type === "emergency"}
          closeCategories={don ? settings.donationCloseCategories : settings.closeCategories}
          isDonation={!!don}
          details={{
            age: ticket.age, gender: ticket.gender, location: ticket.location,
            beneficiaryName: ticket.beneficiaryName, phone1: ticket.phone1, phone2: ticket.phone2,
            caseCode: ticket.caseCode, relationship: ticket.relationship, nationality: ticket.nationality,
            nationalId: ticket.nationalId, unhcrNumber: ticket.unhcrNumber, description: ticket.description,
          }}
        />
      </div>
    </div>
  );
}

const TYPE_BAND: Record<string, string> = {
  emergency: "bg-gradient-to-l from-red-500 to-rose-400",
  new_case: "bg-gradient-to-l from-violet-500 to-fuchsia-400",
  follow_up: "bg-gradient-to-l from-brand-600 to-brand-400",
  device_request: "bg-gradient-to-l from-sky-500 to-cyan-400",
  donation: "bg-gradient-to-l from-rose-500 to-pink-400",
};
const TYPE_AVATAR: Record<string, string> = {
  emergency: "bg-gradient-to-br from-red-500 to-rose-600",
  new_case: "bg-gradient-to-br from-violet-500 to-violet-700",
  follow_up: "bg-gradient-to-br from-brand-500 to-brand-700",
  device_request: "bg-gradient-to-br from-sky-500 to-sky-700",
  donation: "bg-gradient-to-br from-rose-500 to-rose-700",
};

function SectionTitle({ icon, title, count }: { icon: string; title: string; count?: number }) {
  return (
    <h2 className="mb-4 flex items-center gap-2 font-semibold text-slate-900">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-base">{icon}</span>
      {title}
      {count !== undefined && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">{count}</span>}
    </h2>
  );
}

// رقم التليفون بيتضغط عليه يتصل على طول (من الموبايل)
function Phone({ n }: { n: string }) {
  return (
    <a href={`tel:${n}`} className="inline-flex items-center gap-1 text-slate-800 hover:text-brand-700">
      {n}
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" /></svg>
    </a>
  );
}

function Info({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="rounded-xl bg-[#f4f7f6] px-3.5 py-2.5">
      <div className="text-[11px] font-semibold text-slate-400">{label}</div>
      <div className={`mt-0.5 font-medium text-slate-800 ${mono ? "font-mono text-sm" : ""}`} dir={mono ? "ltr" : undefined} style={mono ? { textAlign: "right" } : undefined}>
        {children}
      </div>
    </div>
  );
}

const AMB_TONE: Record<string, string> = {
  pending: "bg-amber-100 text-amber-800", "in-progress": "bg-sky-100 text-sky-800",
  "pending-close": "bg-violet-100 text-violet-800", completed: "bg-emerald-100 text-emerald-800", cancelled: "bg-slate-200 text-slate-600",
};

// case_medical_synced: نجاح تسجيل تحديث طبيب المتابعة في سيستم الحالات — مش بيظهر في التذكرة (بطلب المدير)، والفشل بس اللي بيظهر. لسه في السجل العام
const HIDDEN_EVENTS = new Set(["comment_edited", "comment_deleted", "case_medical_synced"]);

const EVENT_DOT: Record<string, string> = {
  ambulance_sent: "bg-red-600",
  created: "bg-brand-500",
  transferred: "bg-sky-500",
  triaged: "bg-pink-500",
  research_accepted: "bg-emerald-500",
  research_rejected: "bg-red-500",
  mersal_preliminary: "bg-amber-500",
  closed: "bg-slate-500",
  reopened: "bg-amber-500",
  sla_breached: "bg-red-600",
};
