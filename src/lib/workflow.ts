// منطق الـ workflow — دوال صافية من غير داتابيز عشان تتختبر لوحدها (workflow.test.ts)

export type TicketType = "new_case" | "follow_up" | "emergency" | "device_request" | "donation";
export type TicketSource = "call_center" | "social_media" | "reception" | "clinics";
export type TriageLevel = "emergency" | "urgent";
export type ResearchDecision = "accepted" | "rejected";

// ─── SLA ───────────────────────────────────────────────
export const SLA_MINUTES: Record<TicketType, number> = {
  new_case: 48 * 60,
  follow_up: 72 * 60,
  emergency: 30,
  device_request: 0, // من غير مهلة
  donation: 0, // التبرعات العينية — من غير مهلة
};

// تذاكر من غير مهلة (طلب جهاز طبي) بتاخد موعد بعيد جدًا بدل null — كده باقي الكود ما يتغيرش
export const NO_SLA_DEADLINE = new Date("2999-12-31T00:00:00Z");
export const hasSla = (t: { slaDeadline: Date }) => t.slaDeadline.getTime() < NO_SLA_DEADLINE.getTime() - 86_400_000;

// sla: المهل اللي المدير حددها في الإعدادات (لو مش متبعتة بنستخدم الافتراضي)
export function slaDeadlineFor(type: TicketType, createdAt: Date, sla: Record<TicketType, number> = SLA_MINUTES): Date {
  if (type === "device_request" || type === "donation" || !sla[type]) return NO_SLA_DEADLINE;
  return new Date(createdAt.getTime() + sla[type] * 60_000);
}

// تيكت طوارئ اتحولت للتسجيل والاتصال الخارجي → مهلتها بتبقى 48 ساعة من وقت التحويل
export const OUTBOUND_EMERGENCY_SLA_MINUTES = 48 * 60;

export function slaDeadlineAfterTransfer(type: TicketType, targetCode: string | null, at: Date): Date | null {
  if (type === "emergency" && targetCode === TEAM.REGISTRATION) {
    return new Date(at.getTime() + OUTBOUND_EMERGENCY_SLA_MINUTES * 60_000);
  }
  return null;
}

// استلام تيكت طوارئ: المهلة بتبدأ من جديد من لحظة الاستلام
// (48 ساعة لو عند التسجيل والاتصال الخارجي، غير كده 30 دقيقة)
export function slaDeadlineAfterReceive(
  type: TicketType, holderCodes: (string | null)[], at: Date, sla: Record<TicketType, number> = SLA_MINUTES,
): Date | null {
  if (type !== "emergency") return null;
  const minutes = holderCodes.includes(TEAM.REGISTRATION) ? OUTBOUND_EMERGENCY_SLA_MINUTES : sla.emergency;
  return new Date(at.getTime() + minutes * 60_000);
}

export const GENDERS = ["ذكر", "أنثى"];

// أسباب إغلاق التذكرة (قائمة منسدلة إلزامية)
export const CLOSE_CATEGORIES = [
  "تعذر الوصول لمدة أكثر من 24 ساعة",
  "عدم إرسال التقارير",
  "وفاة",
  "تم توفير الخدمة خارج مرسال",
  "مديونية",
  "مكررة",
  "رفض الخدمة",
  "استبعاد الأبحاث",
  "توفير الخدمة من وزارة الصحة أو التأمين",
  "تم استلام الحالة",
  "تم تكويدها",
];
// أسباب اتضافت بعد ما المدير حفظ قايمته (بطلب المدير): بتتضاف للقايمة المحفوظة مرة واحدة بس — ولو المدير شالها بعد كده مابترجعش
export const CLOSE_CATEGORIES_ADD_ONCE = ["تم تكويدها"];

export function minutesLabel(m: number): string {
  if (m < 60) return `${m} دقيقة`;
  if (m % 1440 === 0 && m > 4320) return `${m / 1440} يوم`;
  return m % 60 === 0 ? `${m / 60} ساعة` : `${Math.floor(m / 60)} ساعة و${m % 60} دقيقة`;
}

export function slaLabel(type: TicketType, sla: Record<TicketType, number> = SLA_MINUTES): string {
  if (type === "device_request" || type === "donation" || !sla[type]) return "بدون مهلة";
  return minutesLabel(sla[type]);
}

export type SlaState = "within" | "warning" | "breached" | "approved" | "approved_late" | "met" | "closed" | "none";

// مهلة التذكرة (بطلب المدير، ديسمبر 2026): من استلام الحالة لحد **تسجيل الموافقة المبدئية** — مش لحد تسجيل القرار في سيستم الحالات.
// القرار النهائي اللي اتاخد على طول من غير موافقة مبدئية بيوقفها كمان، ولو مفيش قرار خالص: لحد الإغلاق.
export type SlaClock = { slaDeadline: Date; closedAt?: Date | null; mersalPrelimAt: Date | null; mersalDecidedAt: Date | null };
const earliest = (...xs: (Date | null | undefined)[]) =>
  xs.reduce<Date | null>((a, x) => (x && (!a || x.getTime() < a.getTime()) ? x : a), null);
export const slaApprovedAt = (t: Pick<SlaClock, "mersalPrelimAt" | "mersalDecidedAt">) => earliest(t.mersalPrelimAt, t.mersalDecidedAt);
export const slaEndAt = (t: SlaClock) => earliest(slaApprovedAt(t), t.closedAt);
export const slaMet = (t: SlaClock) => { const end = slaEndAt(t); return !!end && end.getTime() <= t.slaDeadline.getTime(); };
// شرط Prisma للتذاكر اللي مهلتها لسه شغالة (يتحط مع status: "pending")
export const SLA_RUNNING = { mersalPrelimAt: null, mersalDecidedAt: null };

// ترتيب «الأقرب لانتهاء المهلة»: اللي مهلتها شغالة الأول، وبعدها اللي اتوافق عليها (الأحدث)
export const SLA_ORDER = [
  { mersalPrelimAt: { sort: "desc", nulls: "first" } }, { mersalDecidedAt: { sort: "desc", nulls: "first" } }, { slaDeadline: "asc" },
] as const;

// اللي مهلتها خلصت: بعد الموافقة approved / approved_late، وبعد الإغلاق met / closed.
// الشغالة: warning بعد 80% من الوقت، breached بعد الموعد.
export function slaState(t: SlaClock & { createdAt: Date }, now: Date = new Date()): SlaState {
  if (!hasSla(t)) return "none";
  // التذكرة اتقفلت: مابتتكتبش «متأخر» تاني (بطلب المدير) — بعد المهلة = «أُغلقت» بس
  if (t.closedAt) return slaMet(t) ? "met" : "closed";
  if (slaApprovedAt(t)) return slaMet(t) ? "approved" : "approved_late";
  if (now >= t.slaDeadline) return "breached";
  const total = t.slaDeadline.getTime() - t.createdAt.getTime();
  const elapsed = now.getTime() - t.createdAt.getTime();
  return elapsed / total >= 0.8 ? "warning" : "within";
}

// ─── Labels ────────────────────────────────────────────
export const TYPE_LABELS: Record<TicketType, string> = {
  new_case: "حالة جديدة",
  follow_up: "متابعة",
  emergency: "طوارئ",
  device_request: "طلب جهاز طبي",
  donation: "تبرع عيني",
};

export const TYPE_PREFIX: Record<TicketType, string> = {
  new_case: "NC",
  follow_up: "FU",
  emergency: "EM",
  device_request: "DV",
  donation: "DN",
};

export const SOURCE_LABELS: Record<TicketSource, string> = {
  call_center: "مركز الاتصال",
  social_media: "وسائل التواصل الاجتماعي",
  reception: "الاستقبال",
  clinics: "العيادات",
};

export const TRIAGE_LABELS: Record<TriageLevel, string> = {
  emergency: "طارئة",
  urgent: "عاجلة",
};

export const RELATIONSHIPS = [
  "الحالة نفسها", "أب", "أم", "زوج", "زوجة", "ابن", "ابنة", "أخ", "أخت", "قريب آخر", "أخرى",
];

export const EGYPTIAN = "مصري";
export const NATIONALITIES = [
  EGYPTIAN, "سوداني", "جنوب سوداني", "سوري", "يمني", "إريتري", "إثيوبي", "صومالي", "عراقي", "أخرى",
];

// ─── التيمات ───────────────────────────────────────────
// الأكواد دي ثابتة — الأسماء والألوان المدير يقدر يغيرها من صفحة التيمات
export const TEAM = {
  ALEXANDRIA: "ALEXANDRIA",
  EMERGENCY_HOTLINE: "EMERGENCY_HOTLINE",
  REGISTRATION: "REGISTRATION",
  HOTLINE_DOCTOR: "HOTLINE_DOCTOR",
  RESEARCH: "RESEARCH",
  FOLLOWUP_DOCTOR: "FOLLOWUP_DOCTOR",
  CALL_CENTER: "CALL_CENTER",
  SOCIAL_MEDIA: "SOCIAL_MEDIA",
  RECEPTION: "RECEPTION",
  CLINICS: "CLINICS",
  MERSAL_DECISIONS: "MERSAL_DECISIONS",
  WAREHOUSE: "WAREHOUSE",
  ENGINEERING: "ENGINEERING",
  PROCUREMENT: "PROCUREMENT",
  EMERGENCY_ADMIN: "EMERGENCY_ADMIN",
  // التبرعات العينية — فرق منفصلة عن المسار الطبي (كودها بيبدأ بـ DON_)
  DON_SOCIAL: "DON_SOCIAL",
  DON_CALL_CENTER: "DON_CALL_CENTER",
  DON_AHBA: "DON_AHBA",
  DON_DONOR_CARE: "DON_DONOR_CARE",
  DON_INKIND: "DON_INKIND",
  DON_SOCIAL_SERVICES: "DON_SOCIAL_SERVICES",
  DON_IT: "DON_IT",
  DON_OTHER: "DON_OTHER",
} as const;

export type SeedTeam = {
  code: string; name: string; color: string; description: string;
  isReceiver: boolean; transferOnlyFrom?: string;
};

export const DEFAULT_TEAMS: SeedTeam[] = [
  // تيمات الاستقبال (بيتحول لها التيكت)
  { code: TEAM.ALEXANDRIA, name: "فريق SHC", color: "#0284c7", description: "فريق SHC", isReceiver: true },
  { code: TEAM.EMERGENCY_HOTLINE, name: "خط طوارئ مرسال", color: "#dc2626", description: "خط الطوارئ الساخن (Emergency Hotline)", isReceiver: true },
  { code: TEAM.REGISTRATION, name: "التسجيل والاتصال الخارجي", color: "#7c3aed", description: "التسجيل والاتصالات الصادرة (Registration / Outbound)", isReceiver: true },
  // مسار الدكاترة — مش ظاهر غير لمرسال إيمرجنسي هوت لاين
  { code: TEAM.HOTLINE_DOCTOR, name: "طبيب الخط الساخن", color: "#be185d", description: "التصنيف الطبي للحالات (Hotline Doctor)", isReceiver: false, transferOnlyFrom: TEAM.EMERGENCY_HOTLINE },
  { code: TEAM.RESEARCH, name: "الأبحاث", color: "#b45309", description: "قبول أو رفض الحالات", isReceiver: false, transferOnlyFrom: TEAM.HOTLINE_DOCTOR },
  { code: TEAM.FOLLOWUP_DOCTOR, name: "طبيب المتابعة", color: "#047857", description: "متابعة الحالات المقبولة", isReceiver: false, transferOnlyFrom: TEAM.HOTLINE_DOCTOR },
  // مصادر الإدخال
  { code: TEAM.CALL_CENTER, name: "مركز الاتصال", color: "#d97706", description: "مصدر إدخال", isReceiver: false },
  { code: TEAM.SOCIAL_MEDIA, name: "وسائل التواصل الاجتماعي", color: "#2563eb", description: "مصدر إدخال", isReceiver: false },
  { code: TEAM.RECEPTION, name: "الاستقبال", color: "#059669", description: "مصدر إدخال", isReceiver: false },
  { code: TEAM.CLINICS, name: "العيادات", color: "#0891b2", description: "مصدر إدخال", isReceiver: false },
  { code: TEAM.MERSAL_DECISIONS, name: "قرارات مرسال", color: "#4f46e5", description: "قرارات مرسال", isReceiver: true },
  // التبرعات العينية: الفرق دي مش ظاهرة في تحويلات التذاكر العادية (isReceiver: false)
  { code: TEAM.DON_SOCIAL, name: "السوشيال ميديا — تبرعات", color: "#2563eb", description: "مصدر تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_CALL_CENTER, name: "الكول سنتر — تبرعات", color: "#d97706", description: "مصدر تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_AHBA, name: "صفحة أهبة", color: "#db2777", description: "مصدر تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_DONOR_CARE, name: "الدونر كير", color: "#7c3aed", description: "مصدر واستقبال تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_INKIND, name: "إدارة التبرعات العينية", color: "#0f766e", description: "استقبال تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_SOCIAL_SERVICES, name: "الخدمات الاجتماعية", color: "#059669", description: "استقبال تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_IT, name: "IT", color: "#475569", description: "استقبال تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.DON_OTHER, name: "أخرى — تبرعات", color: "#64748b", description: "استقبال تذاكر التبرعات العينية", isReceiver: false },
  { code: TEAM.EMERGENCY_ADMIN, name: "Admin الطوارئ", color: "#9f1239", description: "إبلاغ الحالات بقرار الاستبعاد أو الغلق", isReceiver: false },
  // الأجهزة الطبية
  { code: TEAM.WAREHOUSE, name: "المخزن", color: "#0f766e", description: "صرف واستلام الأجهزة الطبية", isReceiver: false },
  { code: TEAM.ENGINEERING, name: "الهندسية", color: "#475569", description: "فحص وصيانة الأجهزة الطبية", isReceiver: false },
  { code: TEAM.PROCUREMENT, name: "المشتريات", color: "#a16207", description: "شراء الأجهزة الناقصة", isReceiver: false },
];

// تيم الإدخال → المصدر الافتراضي في فورم التيكت
export const SOURCE_BY_TEAM_CODE: Record<string, TicketSource> = {
  [TEAM.CALL_CENTER]: "call_center",
  [TEAM.SOCIAL_MEDIA]: "social_media",
  [TEAM.RECEPTION]: "reception",
  [TEAM.CLINICS]: "clinics",
};

export type TeamLite = {
  id: string;
  code: string | null;
  isActive: boolean;
  isReceiver: boolean;
  transferOnlyFromId: string | null;
  name?: string;
};

// فريق المفوضية (متعمل من لوحة المدير — مالوش كود ثابت): بيتعرف من اسمه
export function isCommissionTeam(t: { name?: string } | undefined): boolean {
  return !!t?.name && /مفوض/.test(t.name);
}

// التيمات اللي المستخدم يقدر يحوّل لها (أو يختارها وقت الإنشاء)
// - تيم مقيد (transferOnlyFrom): يظهر بس لأعضاء التيم المسموح له (والمدير)
// - غير كده: لازم يكون تيم استقبال
export function transferTargets<T extends TeamLite>(
  teams: T[], actorTeamIds: string[], isManager: boolean, exclude: string[] = [],
): T[] {
  return teams.filter((t) => {
    if (!t.isActive || exclude.includes(t.id)) return false;
    if (t.transferOnlyFromId) return isManager || actorTeamIds.includes(t.transferOnlyFromId);
    return t.isReceiver;
  });
}

// ─── مسار الهوت لاين دكتور ─────────────────────────────
// طارئة → الأبحاث أولاً. عاجلة → الفولو اب دكتور + الأبحاث في نفس الوقت.
export function triageHolders(level: TriageLevel): string[] {
  return level === "emergency" ? [TEAM.RESEARCH] : [TEAM.RESEARCH, TEAM.FOLLOWUP_DOCTOR];
}

// قبول → يروح للفولو اب دكتور (لو مش عنده أصلاً). رفض → يتقفل بكومنت إجباري.
export function researchOutcome(decision: ResearchDecision): {
  close: boolean; addHolders: string[]; requiresComment: boolean;
} {
  if (decision === "rejected") return { close: true, addHolders: [], requiresComment: true };
  return { close: false, addHolders: [TEAM.FOLLOWUP_DOCTOR], requiresComment: false };
}

// ─── Input helpers ─────────────────────────────────────
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

export function normalizeDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => {
    const i = AR_DIGITS.indexOf(d);
    return String(i >= 0 ? i : FA_DIGITS.indexOf(d));
  });
}

// الرقم القومي ورقم المفوضية اختياريين. لو الرقم القومي اتكتب لازم يبقى 14 رقم.
export function identityError(nationality: string, nationalId: string, _unhcrNumber: string): string | null {
  if (nationality === EGYPTIAN && nationalId && !/^\d{14}$/.test(nationalId)) {
    return "يجب أن يتكون الرقم القومي من 14 رقمًا";
  }
  return null;
}

// فريق الأبحاث: والتذكرة عنده، يقدر يرجّعها لطبيب الخط الساخن أو يحوّلها لقرارات مرسال
// وخط طوارئ مرسال: لو الكومنت سيستم ناقص مثلًا، الأبحاث ترجّعها لهم يكملوه ويبعتوها تاني
// وطبيب المتابعة: «رجوع لطبيب المتابعة» (زرار سيستم الحالات بيروح له — بطلب المدير) — يكمّل ويرجّعها للأبحاث
export const RESEARCH_TRANSFER_CODES: string[] = [TEAM.HOTLINE_DOCTOR, TEAM.MERSAL_DECISIONS, TEAM.EMERGENCY_HOTLINE, TEAM.FOLLOWUP_DOCTOR];
// قرارات مرسال بتحوّل للفرق دي بس (والقرار نفسه بزراير تكفل / استبعاد / غلق)
export const DECISIONS_TRANSFER_CODES: string[] = [TEAM.RESEARCH, TEAM.FOLLOWUP_DOCTOR, TEAM.HOTLINE_DOCTOR];

// معدل المساهمة: مرة واحدة، أو متكرر (يوميًا / شهريًا)
export const SPONSOR_RATES = ["مرة واحدة", "متكرر — يوميًا", "متكرر — شهريًا"] as const;

export const RESEARCH_REQUEST_TYPES = ["بحث", "إعادة مناقشة", "استبيان"] as const;

export type MersalDecision = "sponsor" | "exclude" | "close";
export const MERSAL_DECISION_LABELS: Record<MersalDecision, string> = { sponsor: "تكفل", exclude: "استبعاد", close: "غلق" };
// التكفل ← طبيب المتابعة، الاستبعاد والغلق ← Admin الطوارئ يبلّغ الحالة
export function mersalDecisionTarget(d: MersalDecision): string {
  return d === "sponsor" ? TEAM.FOLLOWUP_DOCTOR : TEAM.EMERGENCY_ADMIN;
}

export function transferTargetsForTicket<T extends TeamLite>(
  teams: T[], actorTeamIds: string[], isManager: boolean, holderIds: string[], ticketType?: string, visitedIds: string[] = [],
): T[] {
  const out = transferTargetsInner(teams, actorTeamIds, isManager, holderIds, ticketType, visitedIds);
  // فريق المفوضية مابيحوّلش للأبحاث ولا للقرارات (بطلب المدير) — لو المستخدم بيشتغل على التذكرة من فريق المفوضية بس
  if (isManager) return out;
  const holding = actorTeamIds.filter((id) => holderIds.includes(id));
  const acting = (holding.length ? holding : actorTeamIds).map((id) => teams.find((t) => t.id === id));
  if (!acting.length || !acting.every((t) => isCommissionTeam(t))) return out;
  return out.filter((t) => t.code !== TEAM.RESEARCH && t.code !== TEAM.MERSAL_DECISIONS);
}

function transferTargetsInner<T extends TeamLite>(
  teams: T[], actorTeamIds: string[], isManager: boolean, holderIds: string[], ticketType?: string, visitedIds: string[] = [],
): T[] {
  // تذكرة تبرع عيني بتتحول لفرق استقبال التبرعات بس
  if (ticketType === "donation") {
    return teams.filter((t) => t.isActive && !holderIds.includes(t.id) && !!t.code && DONATION_TARGET_CODES.includes(t.code));
  }
  const research = teams.find((t) => t.code === TEAM.RESEARCH);
  if (!isManager && research && holderIds.includes(research.id) && actorTeamIds.includes(research.id)) {
    return teams.filter((t) => t.isActive && !holderIds.includes(t.id) && !!t.code && RESEARCH_TRANSFER_CODES.includes(t.code));
  }
  const decisions = teams.find((t) => t.code === TEAM.MERSAL_DECISIONS);
  if (!isManager && decisions && holderIds.includes(decisions.id) && actorTeamIds.includes(decisions.id)) {
    const limited = teams.filter((t) => t.isActive && !holderIds.includes(t.id) && !!t.code && DECISIONS_TRANSFER_CODES.includes(t.code));
    // لو المستخدم في فريق تاني كمان (زي المفوضية) يفضل عنده التحويلات العادية بتاعة فريقه التاني
    const otherTeams = actorTeamIds.filter((id) => id !== decisions.id);
    if (!otherTeams.length) return limited;
    const normal = transferTargets(teams, otherTeams, false, holderIds);
    return [...limited, ...normal.filter((t) => !limited.some((l) => l.id === t.id))];
  }
  const out = transferTargets(teams, actorTeamIds, isManager, holderIds);
  // طبيب المتابعة والتذكرة عنده: يقدر يحوّلها للأبحاث حتى لو ماعدّتش عليها قبل كده (بطلب المدير)
  const followup = teams.find((t) => t.code === TEAM.FOLLOWUP_DOCTOR);
  const atFollowup = !!followup && holderIds.includes(followup.id) && actorTeamIds.includes(followup.id);
  // التذكرة عدّت على الأبحاث قبل كده (ورجعت مثلًا لطبيب المتابعة أو للطوارئ تكمّل الناقص): اللي ماسكها يقدر يرجّعها للأبحاث
  if (research && research.isActive && (atFollowup || visitedIds.includes(research.id)) && !holderIds.includes(research.id) && !out.some((t) => t.id === research.id)) {
    out.push(research);
  }
  return out;
}

export function parseMentions(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/(^|[^a-zA-Z0-9._-])@([a-zA-Z0-9._-]{2,})/g)) {
    out.add(m[2].replace(/[._-]+$/, "").toLowerCase());
  }
  return [...out];
}

// ─── الأجهزة الطبية ─────────────────────────────────────
export const DEVICE_TYPES = [
  "BiPap", "Cpap", "اسطوانة أكسجين", "جهاز سكر", "جهاز تنفس صناعي متنقل", "جهاز شفط",
  "جهاز قياس نسبة الاكسجين", "مرتبة هوائية", "مولد اكسجين 10 لتر", "مولد اكسجين 8 لتر",
  "مولد اكسجين 5 لتر", "مولد اكسجين 3 لتر", "جهاز نيبولايزر",
];

export type DeviceStatus = "in_stock" | "with_patient" | "maintenance" | "out_of_stock";
export const DEVICE_STATUS_LABELS: Record<DeviceStatus, string> = {
  in_stock: "في المخزن", with_patient: "مع مريض", maintenance: "في الهندسية", out_of_stock: "بره الاستوك",
};

export type DeviceStage =
  | "doctor_review" | "research_review" | "decisions_review" | "awaiting_stock"
  | "awaiting_delivery" | "with_patient" | "returned" | "cancelled";
export const DEVICE_STAGE_LABELS: Record<DeviceStage, string> = {
  doctor_review: "عند طبيب المتابعة", research_review: "عند الأبحاث", decisions_review: "عند قرارات مرسال",
  awaiting_stock: "في انتظار توفر جهاز (المشتريات)", awaiting_delivery: "جاهز للصرف (المخزن)",
  with_patient: "الجهاز مع المريض", returned: "الجهاز رجع", cancelled: "اتلغى",
};
// الفريق اللي بيتصرف في كل مرحلة
export const DEVICE_STAGE_TEAM: Partial<Record<DeviceStage, string>> = {
  doctor_review: TEAM.FOLLOWUP_DOCTOR, research_review: TEAM.RESEARCH, decisions_review: TEAM.MERSAL_DECISIONS,
  awaiting_stock: TEAM.PROCUREMENT, awaiting_delivery: TEAM.WAREHOUSE, with_patient: TEAM.WAREHOUSE,
};

export const ADULT_AGE = 18;
export function ageGroup(age: number | null | undefined): string | null {
  if (age == null || Number.isNaN(age)) return null;
  return age >= ADULT_AGE ? "فوق السن" : "تحت السن";
}

// موافقة / رفض في مراحل المراجعة
// الرفض من الأبحاث أو القرارات بيرجّع الطلب لطبيب المتابعة، ورفض الطبيب بيلغي الطلب
export function deviceDecisionOutcome(stage: DeviceStage, decision: "approve" | "reject", stockAvailable: number):
  { next: DeviceStage; team: string | null; close: boolean } {
  if (decision === "reject") {
    if (stage === "doctor_review") return { next: "cancelled", team: null, close: true };
    return { next: "doctor_review", team: TEAM.FOLLOWUP_DOCTOR, close: false };
  }
  if (stage === "doctor_review") return { next: "research_review", team: TEAM.RESEARCH, close: false };
  if (stage === "research_review") return { next: "decisions_review", team: TEAM.MERSAL_DECISIONS, close: false };
  return stockAvailable > 0
    ? { next: "awaiting_delivery", team: TEAM.WAREHOUSE, close: false }
    : { next: "awaiting_stock", team: TEAM.PROCUREMENT, close: false };
}

// ─── التبرعات العينية ───────────────────────────────────
// الفرق اللي بتعمل التذكرة (المصدر) والفرق اللي بتستقبلها
export const DONATION_SOURCE_CODES: string[] = [TEAM.DON_SOCIAL, TEAM.DON_CALL_CENTER, TEAM.DON_AHBA, TEAM.DON_DONOR_CARE];
export const DONATION_TARGET_CODES: string[] = [TEAM.DON_INKIND, TEAM.DON_DONOR_CARE, TEAM.DON_SOCIAL_SERVICES, TEAM.DON_IT, TEAM.DON_OTHER];
export const isDonationTeamCode = (code: string | null | undefined) => !!code && code.startsWith("DON_");
// مصدر التذكرة العام (عمود source الإجباري) لكل فريق مصدر — المصدر الحقيقي متسجل في Donation.sourceCode
export const DONATION_SOURCE_MAP: Record<string, TicketSource> = {
  DON_SOCIAL: "social_media", DON_AHBA: "social_media", DON_CALL_CENTER: "call_center", DON_DONOR_CARE: "call_center",
};
export const DONOR_TYPES = ["فرد", "شركة"] as const;
export const DONATION_TYPE_SUGGESTIONS = ["ملابس", "أدوية", "أجهزة طبية", "مستلزمات طبية", "أغذية", "أثاث", "أجهزة كهربائية", "كتب وأدوات مدرسية", "ألعاب", "أخرى"];
export const DONATION_CLOSE_CATEGORIES = [
  "تم استلام التبرع",
  "تم توجيه التبرع للجهة المطلوبة",
  "تم التنسيق مع المتبرع",
  "التبرع غير مطابق للاحتياج",
  "المتبرع اعتذر",
  "تعذر التواصل مع المتبرع",
  "مكررة",
  "أخرى",
];

// ─── SLA الطوارئ بالتصنيف (A / B / C) ───────────────────
// الطبيب بيحدد التصنيف وقت التصنيف الطبي. لكل تصنيف مهلة للأبحاث ومهلة للقرارات (ساعات عادية 24/7)،
// كل واحدة بتتعدّ من وصول التذكرة للفريق، وبعد القرار ساعة لطبيب المتابعة.
export type SlaClass = "A" | "B" | "C";
export const SLA_CLASSES: SlaClass[] = ["A", "B", "C"];
export const SLA_CLASS_LABELS: Record<SlaClass, string> = { A: "A — عاجل جدًا", B: "B — عاجل", C: "C — حجوزات داخلية" };
export type StageKey = "research" | "decisions" | "followup";
export const STAGE_KEYS: StageKey[] = ["research", "decisions", "followup"];
export const STAGE_LABELS: Record<StageKey, string> = { research: "الأبحاث", decisions: "القرارات", followup: "طبيب المتابعة" };
export const STAGE_TEAM: Record<StageKey, string> = { research: TEAM.RESEARCH, decisions: TEAM.MERSAL_DECISIONS, followup: TEAM.FOLLOWUP_DOCTOR };
export type StageSla = { A: { research: number; decisions: number }; B: { research: number; decisions: number }; C: { research: number; decisions: number }; followup: number };
// بالدقايق — الإجمالي: A = 8 ساعات، B = 24 ساعة، C = 48 ساعة
export const STAGE_SLA_MINUTES: StageSla = {
  A: { research: 5 * 60, decisions: 3 * 60 },
  B: { research: 16 * 60, decisions: 8 * 60 },
  C: { research: 32 * 60, decisions: 16 * 60 },
  followup: 60,
};
export const isSlaClass = (v: unknown): v is SlaClass => v === "A" || v === "B" || v === "C";
export function stageMinutes(cls: SlaClass, stage: StageKey, sla: StageSla = STAGE_SLA_MINUTES): number {
  return stage === "followup" ? sla.followup : sla[cls][stage];
}

type StageRow = { stage: string; startedAt: Date; endedAt: Date | null };
export type StagePlan = { end: { stage: StageKey; at: Date }[]; start: { stage: StageKey; at: Date }[] };
// بيقرر إيه المراحل اللي تتقفل وإيه اللي تبدأ من حالة التذكرة دلوقتي — دالة صافية علشان تتختبر
export function planStages(t: {
  closed: boolean; closedAt: Date | null; holderCodes: (string | null)[];
  visitAt: Partial<Record<string, Date>>; // آخر مرة كل فريق مسك التذكرة (بالكود)
  finalDecisionAt: Date | null; prelimPending: boolean; stages: StageRow[];
  prelimAt?: Date | null; // وقت تسجيل الموافقة المبدئية — نهاية مهلة القرارات (بطلب المدير)
  researchDecision?: string | null; // "accepted" = الأبحاث قبلت الحالة (فخروجها لطبيب المتابعة نهاية مرحلة الأبحاث مش رجوع)
}, now: Date): StagePlan {
  const H = new Set(t.holderCodes.filter((c): c is string => !!c));
  const plan: StagePlan = { end: [], start: [] };
  const open = (k: StageKey) => t.stages.find((s) => s.stage === k && !s.endedAt) ?? null;
  const last = (k: StageKey) => t.stages.filter((s) => s.stage === k).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0] ?? null;
  const closeAt = t.closedAt ?? now;
  // مرحلة جديدة تبدأ لو الفريق ماسك التذكرة ومفيش مرحلة قبل كده، أو مسكها تاني بعد ما المرحلة اللي فاتت اتقفلت
  const canStart = (k: StageKey) => {
    const at = t.visitAt[STAGE_TEAM[k]];
    const prev = last(k);
    return !t.closed && H.has(STAGE_TEAM[k]) && !!at && (!prev || (!!prev.endedAt && at.getTime() > prev.endedAt.getTime())) ? at : null;
  };

  // الأبحاث: المهلة شغالة من الوصول لحد ما التذكرة تروح القرارات أو تخرج من الأبحاث لفريق تاني.
  // الرجوع للطوارئ (خط الطوارئ / طبيب الخط الساخن) أو لطبيب المتابعة يكمّل الناقص ما بيوقفش العدّ —
  // إلا لو الأبحاث قبلت الحالة (researchDecision = accepted) وراحت لطبيب المتابعة: ده نهاية مرحلة الأبحاث
  const r = open("research");
  if (r) {
    const returned = (c: string) => c === TEAM.EMERGENCY_HOTLINE || c === TEAM.HOTLINE_DOCTOR || (c === TEAM.FOLLOWUP_DOCTOR && t.researchDecision !== "accepted");
    const backToEmergency = !H.has(TEAM.RESEARCH) && H.size > 0 && [...H].every(returned);
    if (t.closed) plan.end.push({ stage: "research", at: closeAt });
    else if (H.has(TEAM.MERSAL_DECISIONS) || (!H.has(TEAM.RESEARCH) && H.size > 0 && !backToEmergency)) plan.end.push({ stage: "research", at: now });
  } else { const at = canStart("research"); if (at) plan.start.push({ stage: "research", at }); }

  // القرارات (بطلب المدير، ديسمبر 2026): المهلة من استلام الحالة لحد **تسجيل الموافقة المبدئية** — مش لحد تسجيل القرار في سيستم الحالات.
  // لو مفيش موافقة مبدئية (قرار نهائي على طول): لحد القرار النهائي. وبعد الموافقة المبدئية مفيش مهلة قرارات جديدة لحد ما القرار النهائي يتسجل.
  const d = open("decisions");
  let decisionsEndedAt: Date | null = null;
  const prelimAt = t.prelimAt ?? null;
  if (d) {
    const inStage = (x: Date | null) => (x && x.getTime() >= d.startedAt.getTime() ? x : null);
    const pre = inStage(prelimAt), fin = inStage(t.finalDecisionAt);
    if (pre || fin) decisionsEndedAt = pre && fin ? (pre.getTime() <= fin.getTime() ? pre : fin) : (pre ?? fin);
    else if (t.closed) decisionsEndedAt = closeAt;
    else if (!H.has(TEAM.MERSAL_DECISIONS) && !t.prelimPending && H.size > 0) decisionsEndedAt = now;
    if (decisionsEndedAt) plan.end.push({ stage: "decisions", at: decisionsEndedAt });
  } else if (!t.prelimPending) { const at = canStart("decisions"); if (at) plan.start.push({ stage: "decisions", at }); }

  // طبيب المتابعة: ساعة من القرار النهائي لو التذكرة راحت له
  const f = open("followup");
  if (f) {
    if (t.closed) plan.end.push({ stage: "followup", at: closeAt });
    else if (!H.has(TEAM.FOLLOWUP_DOCTOR) && H.size > 0) plan.end.push({ stage: "followup", at: now });
  } else if (!t.closed && H.has(TEAM.FOLLOWUP_DOCTOR) && t.finalDecisionAt) {
    // مرحلة القرارات اتقفلت بالقرار ده — أو بالموافقة المبدئية اللي قبله (المهلة بقت بتتقفل عندها)
    const byDecision = (at: Date | null | undefined) => !!at && (at.getTime() === t.finalDecisionAt!.getTime()
      || (!!prelimAt && at.getTime() === prelimAt.getTime() && prelimAt.getTime() <= t.finalDecisionAt!.getTime()));
    const decided = byDecision(decisionsEndedAt) || t.stages.some((s) => s.stage === "decisions" && byDecision(s.endedAt));
    const prev = last("followup");
    // طبيب المتابعة مسكها بعد القرار النهائي بفترة (مثلًا رجعت له من الأبحاث في إعادة مناقشة) — دي مش «ساعة المتابعة» بتاعة القرار ده
    const fuAt = t.visitAt[TEAM.FOLLOWUP_DOCTOR];
    const fresh = !fuAt || fuAt.getTime() <= t.finalDecisionAt.getTime() + 10 * 60_000;
    if (decided && fresh && (!prev || prev.startedAt.getTime() < t.finalDecisionAt.getTime())) plan.start.push({ stage: "followup", at: t.finalDecisionAt });
  }
  return plan;
}

// كود حالة حقيقي = فيه رقم. التذاكر القديمة فيها نصوص زي «لا يوجد» / «جديد» / «-» في خانة الكود — دي بتتعامل كأنها من غير كود
// 🩺 «تحديث» مين بيروح الجزء الطبي في ملف الحالة: اللي كاتبه عضو في فريق طبيب المتابعة أو طبيب الخط الساخن **بس** (بطلب المدير، ديسمبر 2026) —
// مش أي حد كتب والتذكرة عند الطبيب، ولا المدير لو مش في الفريق. بيرجّع اسم الطبيب اللي يتكتب في التعليق هناك، أو null لو مايتبعتش
export function medicalDoctorLabel(writerTeamCodes: (string | null)[]): string | null {
  if (writerTeamCodes.includes(TEAM.FOLLOWUP_DOCTOR)) return "طبيب المتابعة";
  if (writerTeamCodes.includes(TEAM.HOTLINE_DOCTOR)) return "طبيب الخط الساخن";
  return null;
}

export function hasCaseCode(c?: string | null): boolean {
  return /[0-9٠-٩]/.test(c ?? "");
}
