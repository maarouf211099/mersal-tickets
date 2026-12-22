import "server-only";

// ربط نظام التذاكر بسيستم الحالات (mersal-case-system) — قراءة بيانات المريض بالكود
// الإعدادات في .env:
//   CASES_URL      (مثلًا http://127.0.0.1:4000 أو https://mersal-ngo.info:4443)
//   CASES_API_KEY  مفتاح «قراءة بس» من سيستم الحالات (المديرين ← مفاتيح API)

export type CasePatient = {
  code: string; name: string; age: number | null; gender: string | null; nationality: string | null;
  religion: string | null; governorate: string | null; city: string | null; area: string | null;
  address: string | null; phone1: string | null; phone2: string | null;
  lastDecision: string | null; lastDecisionDate: string | null;
};

export function casesEnabled() {
  return !!(process.env.CASES_URL && process.env.CASES_API_KEY);
}

type Basic = { label: string; value: string };
type CaseResponse = {
  error?: string; code?: string | number; name?: string | null;
  profile?: { basic?: Basic[] } | null;
  decisions?: { text?: string; date?: string }[];
};

const clean = (v: string | undefined | null) => {
  const t = (v ?? "").toString().trim();
  return t && t !== "—" && t !== "-" ? t : null;
};
const digits = (v: string | null) => (v ? v.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^\d+]/g, "") || null : null);

function normGender(v: string | null) {
  if (!v) return null;
  if (/أنث|انث|female|^f$/i.test(v)) return "أنثى";
  if (/ذكر|male|^m$/i.test(v)) return "ذكر";
  return null;
}

// سبب فشل الاتصال بالعربي — علشان نعرف المشكلة من رسالة الموظف
function netReason(e: unknown, url: string): string {
  const err = e as { name?: string; cause?: { code?: string; message?: string }; message?: string };
  const code = err?.cause?.code ?? "";
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return `سيستم الحالات اتأخر أكتر من ${TIMEOUT_MS / 1000} ثانية (${url})`;
  if (code === "ECONNREFUSED") return `مفيش حاجة شغالة على ${url} — العنوان أو البورت غلط أو سيستم الحالات واقف (ECONNREFUSED)`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `اسم السيرفر مش معروف (${url})`;
  if (code.startsWith("ERR_TLS") || /certificate|SSL|TLS/i.test(err?.cause?.message ?? "")) return `مشكلة شهادة HTTPS مع ${url} — جرّب http://127.0.0.1:4000`;
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return `الاتصال اتقفل من ناحية سيستم الحالات (${url})`;
  return `${code || err?.message || "خطأ غير معروف"} (${url})`;
}

const TIMEOUT_MS = 45_000;

// GET على سيستم الحالات — CASES_URL ممكن يبقى أكتر من عنوان مفصولين بفاصلة (بيجرّبهم بالترتيب لو الاتصال فشل)
async function casesGet<T>(path: string): Promise<T> {
  if (!casesEnabled()) throw new Error("ربط سيستم الحالات غير مفعّل على السيرفر بعد");
  const bases = process.env.CASES_URL!.split(",").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean);
  let r: Response | null = null;
  const reasons: string[] = [];
  for (const base of bases) {
    try {
      r = await fetch(`${base}${path}`, {
        headers: { "x-api-key": process.env.CASES_API_KEY!.trim(), accept: "application/json" },
        cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      break;
    } catch (e) {
      const why = netReason(e, base);
      console.error("[mersal-tickets] cases lookup failed:", why, e);
      reasons.push(why);
    }
  }
  if (!r) throw new Error(`مش قادر يوصل لسيستم الحالات — ${reasons.join(" / ")}`);
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (r.status === 401 || r.status === 403) throw new Error(j.error ? `سيستم الحالات رفض المفتاح: ${j.error}` : "مفتاح سيستم الحالات غير صالح — راجع CASES_API_KEY");
  if (r.status === 404) throw new Error(j.error || "الكود ده مش موجود في سيستم الحالات");
  if (!r.ok || j.error) throw new Error(j.error || `سيستم الحالات رجّع خطأ (${r.status})`);
  return j;
}

// ─── آخر البحوث وآخر القرارات (للعرض في صفحة التذكرة) ───
export type CaseHistoryItem = { text: string; extra: string | null; date: string | null; author: string | null };
export type CaseHistory = { code: string; name: string; decisions: CaseHistoryItem[]; investigations: CaseHistoryItem[] };

type RawDecision = { text?: string | null; date?: string | null; author?: string | null };
type RawInvestigation = {
  conclusions?: string | null; recommendation?: string | null; date?: string | null;
  author?: string | null; researcher?: string | null;
};
const HISTORY_LIMIT = 5;
const byNewest = (a: { date: string | null }, b: { date: string | null }) =>
  (b.date ? Date.parse(b.date) || 0 : 0) - (a.date ? Date.parse(a.date) || 0 : 0);
const clip = (v: string | null | undefined, n = 3000) => { const t = (v ?? "").toString().trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

export async function fetchCaseHistory(code: string): Promise<CaseHistory> {
  const enc = encodeURIComponent(code);
  // البحوث القديمة والقرارات من جدول القرارات بتيجي من المرحلة التانية (extras) — لو فشلت نكمّل باللي في الأساسية
  const [core, ex] = await Promise.all([
    casesGet<CaseResponse & { investigations?: RawInvestigation[] }>(`/api/cases/${enc}`),
    casesGet<{ extras?: { investigations?: RawInvestigation[]; qararat?: RawDecision[] } | null }>(`/api/cases/${enc}/extras`).catch(() => null),
  ]);
  const seen = new Set<string>();
  const decisions = [...(core.decisions ?? []), ...(ex?.extras?.qararat ?? [])]
    .map((d: RawDecision) => ({ text: clip(d.text), extra: null, date: d.date ?? null, author: clean(d.author) }))
    .filter((d) => d.text && !seen.has(`${d.text}|${d.date}`) && seen.add(`${d.text}|${d.date}`))
    .sort(byNewest).slice(0, HISTORY_LIMIT);
  const investigations = (ex?.extras?.investigations ?? core.investigations ?? [])
    .map((x) => ({ text: clip(x.conclusions), extra: clip(x.recommendation) || null, date: x.date ?? null, author: clean(x.researcher) ?? clean(x.author) }))
    .filter((x) => x.text || x.extra)
    .sort(byNewest).slice(0, HISTORY_LIMIT);
  return { code: String(core.code ?? code), name: clean(core.name) ?? "", decisions, investigations };
}

export async function fetchCasePatient(code: string): Promise<CasePatient> {
  const j = await casesGet<CaseResponse>(`/api/cases/${encodeURIComponent(code)}`);

  const basic = j.profile?.basic ?? [];
  const get = (...labels: string[]) => clean(basic.find((b) => labels.includes(b.label))?.value);
  const ageNum = Number(digits(get("السن")));
  const last = (j.decisions ?? []).find((d) => clean(d.text));
  return {
    code: String(j.code ?? code),
    name: clean(j.name) ?? get("اسم الحالة") ?? "",
    age: Number.isFinite(ageNum) && ageNum > 0 && ageNum < 130 ? ageNum : null,
    gender: normGender(get("الجنس", "النوع")),
    nationality: get("الجنسية"),
    religion: get("الديانة"),
    governorate: get("المحافظة"),
    city: get("المدينة"),
    area: get("المنطقة"),
    address: get("العنوان"),
    phone1: digits(get("موبايل")),
    phone2: digits(get("التليفون")),
    lastDecision: last?.text?.trim().slice(0, 1000) ?? null,
    lastDecisionDate: last?.date ?? null,
  };
}

// ─── تسجيل قرار في سيستم الحالات (محتاج مفتاح بصلاحية كاملة مش قراءة بس) ───
// ─── تسجيل قرار / موافقة مبدئية «قرار» في ملف الحالة في سيستم الحالات ───
// بالسر المشترك CASES_WEBHOOK_SECRET (نفس TICKETS_WEBHOOK_SECRET هناك) على /api/integrations/ticket-decision — مش محتاج مفتاح API.
// لو السر مش متظبط هنا، أو سيستم الحالات لسه نسخة قديمة (404): بمفتاح API «كامل» على /api/cases/:code/comments زي الأول.
// العنوان: CASES_URL، ولو فاضي CASES_PUBLIC_URL. التنفيذ والطابور (إعادة اللي يفشل) في case-sync.ts
function caseBases(): string[] {
  const raw = process.env.CASES_URL?.trim() || process.env.CASES_PUBLIC_URL?.trim() || "";
  return raw.split(",").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean);
}
export function caseDecisionSyncEnabled() {
  return caseBases().length > 0 && !!(process.env.CASES_WEBHOOK_SECRET?.trim() || process.env.CASES_API_KEY?.trim());
}

// POST على أول عنوان بيرد — مابيكررش الإرسال على عنوان تاني لو الأول وصل (علشان القرار مايتسجلش مرتين)
type PostReply = { ok?: boolean; error?: string; duplicate?: boolean; skipped?: string; code?: number | string; existing?: boolean; why?: string };
async function casesPost(path: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; j: PostReply }> {
  const reasons: string[] = [];
  for (const base of caseBases()) {
    let r: Response;
    try {
      r = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      reasons.push(netReason(e, base));
      continue;
    }
    return { status: r.status, j: (await r.json().catch(() => ({}))) as PostReply };
  }
  throw new Error(`مش قادر يوصل لسيستم الحالات — ${reasons.join(" / ") || "مفيش عنوان (CASES_URL)"}`);
}

// سيستم الحالات رفض القرار نفسه (400 — مثلًا كود الحالة غلط): إعادة الإرسال مش هتفرق
export class CaseDecisionRejected extends Error {
  readonly permanent = true;
}

// meta.at = وقت القرار الأصلي — سيستم الحالات بيسجّل التعليق بيه (اللي بيوصل متأخر مايبانش كأنه «آخر قرار»)
export async function pushCaseDecision(
  code: string, text: string, meta: { ticketNumber?: string; by?: string; committee?: string; at?: Date | null; kind?: string } = {},
): Promise<{ duplicate?: boolean; skipped?: boolean }> {
  const medical = meta.kind === "medical";
  if (!caseDecisionSyncEnabled()) throw new Error("ربط سيستم الحالات غير مفعّل على السيرفر (CASES_URL + CASES_WEBHOOK_SECRET)");
  const secret = process.env.CASES_WEBHOOK_SECRET?.trim() ?? "";
  const key = process.env.CASES_API_KEY?.trim() ?? "";
  if (secret) {
    const { status, j } = await casesPost("/api/integrations/ticket-decision", { "x-integration-secret": secret }, {
      code, text, ticketNumber: meta.ticketNumber ?? "", by: meta.by ?? "", committee: meta.committee ?? "", ...(medical && { type: "medical" }),
      ...(meta.at && { at: meta.at.toISOString() }),
    });
    if (status !== 404 || !key) {
      // رسالتنا إحنا (مش رسالة سيستم الحالات) — علشان اسم المتغيّر يبقى صح من ناحية التذاكر
      if (status === 401) throw new Error("سيستم الحالات رفض السر المشترك — CASES_WEBHOOK_SECRET في نظام التذاكر لازم يبقى زي TICKETS_WEBHOOK_SECRET في سيستم الحالات");
      if (status === 404) throw new Error("سيستم الحالات لسه نسخة قديمة من غير تسجيل القرارات بالسر المشترك — هيتعاد بعد ما يتحدّث");
      if (status === 400) throw new CaseDecisionRejected(`سيستم الحالات رفض القرار: ${j.error || "بيانات غير صحيحة"}`);
      if (status < 200 || status >= 300 || !j.ok) throw new Error(j.error || `سيستم الحالات رجّع خطأ (${status})`);
      return { duplicate: !!j.duplicate, skipped: !!j.skipped };   // skipped = سيستم الحالات موقّف تسجيل قرارات التذاكر (بطلب المدير)
    }
    // 404 = سيستم الحالات لسه نسخة قديمة → بالمفتاح زي الأول
  }
  const oldCases = !!secret;   // وصلنا هنا بعد 404 على اللينك الجديد
  const { status, j } = await casesPost(`/api/cases/${encodeURIComponent(code)}/comments`, { "x-api-key": key }, { type: medical ? "medical" : "qarar", text });
  if (status === 403 && oldCases) {
    throw new Error("سيستم الحالات لسه نسخة قديمة (مافيهاش تسجيل القرارات بالسر المشترك) والمفتاح مارضيش يكتب — هيتعاد لوحده بعد ما سيستم الحالات يتحدّث");
  }
  if (status === 403) {
    // سيستم الحالات بيرد 403 في حالتين: المفتاح قراءة بس، أو صاحب المفتاح مالوش صلاحية إضافة تعليقات
    throw new Error(/للقراءة/.test(j.error ?? "")
      ? `المفتاح المستخدم (${key.slice(0, 12)}…) للقراءة بس — اظبط CASES_WEBHOOK_SECRET (نفس TICKETS_WEBHOOK_SECRET في سيستم الحالات) أو حط مفتاح «كامل»`
      : `سيستم الحالات رفض الكتابة بالمفتاح (${key.slice(0, 12)}…): ${j.error || "403"} — صاحب المفتاح محتاج صلاحية إضافة تعليقات/قرارات`);
  }
  if (status === 401) throw new Error(j.error || "مفتاح سيستم الحالات غير صالح");
  if (status < 200 || status >= 300 || j.error) throw new Error(j.error || `سيستم الحالات رجّع خطأ (${status})`);
  return {};
}

// ─── 🆕 تسجيل حالة جديدة في سيستم الحالات من التذكرة ───
// بالسر المشترك على /api/integrations/new-case-lookups (القوايم) و /api/integrations/ticket-new-case (التسجيل — الكود بيرجع يتحفظ على التذكرة).
// الخدمة: من خدمات الطوارئ في سيستم الحالات بس، أو فاضية.
export function caseRegisterEnabled() {
  return caseBases().length > 0 && !!process.env.CASES_WEBHOOK_SECRET?.trim();
}
export type NewCaseLookups = { governorates: string[]; religions: string[]; services: string[] };
let lookupsCache: { at: number; v: NewCaseLookups | null } | null = null;
export async function fetchNewCaseLookups(): Promise<NewCaseLookups | null> {
  if (!caseRegisterEnabled()) return null;
  if (lookupsCache && Date.now() - lookupsCache.at < (lookupsCache.v ? 10 * 60_000 : 60_000)) return lookupsCache.v;
  let v: NewCaseLookups | null = null;
  for (const base of caseBases()) {
    try {
      const r = await fetch(`${base}/api/integrations/new-case-lookups`, {
        headers: { "x-integration-secret": process.env.CASES_WEBHOOK_SECRET!.trim(), accept: "application/json" },
        cache: "no-store", signal: AbortSignal.timeout(6000),
      });
      const j = (await r.json().catch(() => ({}))) as Partial<NewCaseLookups> & { ok?: boolean };
      if (r.ok && j.ok) {
        const arr = (x: unknown) => (Array.isArray(x) ? x.map(String).filter(Boolean) : []);
        v = { governorates: arr(j.governorates), religions: arr(j.religions), services: arr(j.services) };
      }
      break;
    } catch (e) {
      console.error("[mersal-tickets] new-case lookups failed:", netReason(e, base));
    }
  }
  lookupsCache = { at: Date.now(), v };
  return v;
}
export type NewCasePayload = {
  ticketNumber: string; by: string; name: string; mobile: string; phone?: string | null; age?: number | null;
  gender?: string | null; nationality: string; nationalId?: string | null; description?: string | null; address?: string | null;
  governorate: string; city: string; region?: string | null; religion?: string | null; service?: string | null;
};
export async function registerCaseFromTicket(p: NewCasePayload): Promise<{ code: string; existing: boolean; why?: string }> {
  if (!caseRegisterEnabled()) throw new Error("ربط سيستم الحالات غير مفعّل على السيرفر (CASES_URL + CASES_WEBHOOK_SECRET)");
  const { status, j } = await casesPost("/api/integrations/ticket-new-case", { "x-integration-secret": process.env.CASES_WEBHOOK_SECRET!.trim() }, p);
  if (status === 401) throw new Error("سيستم الحالات رفض السر المشترك (CASES_WEBHOOK_SECRET)");
  if (status === 404) throw new Error("سيستم الحالات لسه نسخة قديمة من غير تسجيل الحالات من التذاكر");
  if (status < 200 || status >= 300 || !j.ok || j.code == null) throw new Error(j.error || `سيستم الحالات رجّع خطأ (${status})`);
  return { code: String(j.code), existing: !!j.existing, why: j.why };
}
