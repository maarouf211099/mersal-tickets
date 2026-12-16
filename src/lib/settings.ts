import "server-only";
import { cache } from "react";
import { prisma } from "./prisma";
import { CLOSE_CATEGORIES, CLOSE_CATEGORIES_ADD_ONCE, DONATION_CLOSE_CATEGORIES, SLA_CLASSES, SLA_MINUTES, STAGE_SLA_MINUTES, type StageSla, type TicketType } from "./workflow";

export type Announcement = { text: string; tone: "info" | "warning" | "danger"; active: boolean };
export type Settings = {
  sla: Record<TicketType, number>; // بالدقايق
  stageSla: StageSla; // مهلة مراحل الطوارئ بالتصنيف A/B/C (بالدقايق)
  closeCategories: string[];
  donationCloseCategories: string[]; // أسباب إغلاق تذاكر التبرعات العينية
  announcement: Announcement;
  // تغيير كلمة المرور الإجباري عند أول دخول / بعد ما المدير يعيد تعيينها — مقفول افتراضيًا
  forcePasswordChange: boolean;
};

const DEFAULTS: Settings = {
  sla: { ...SLA_MINUTES },
  stageSla: STAGE_SLA_MINUTES,
  closeCategories: [...CLOSE_CATEGORIES],
  donationCloseCategories: [...DONATION_CLOSE_CATEGORIES],
  announcement: { text: "", tone: "info", active: false },
  forcePasswordChange: false,
};

// إعدادات المدير — بتتقري مرة واحدة في كل request، ولو مفيش حاجة متسجلة بترجع القيم الافتراضية
export const getSettings = cache(async (): Promise<Settings> => {
  try {
    const rows = await prisma.setting.findMany();
    const m = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
    const sla = { ...DEFAULTS.sla, ...((m.sla as Partial<Settings["sla"]>) ?? {}) };
    for (const k of Object.keys(sla) as TicketType[]) if (!(sla[k] >= 1)) sla[k] = DEFAULTS.sla[k];
    let cats = Array.isArray(m.closeCategories) && m.closeCategories.length ? (m.closeCategories as string[]) : DEFAULTS.closeCategories;
    // سبب جديد (CLOSE_CATEGORIES_ADD_ONCE) على قايمة متحفظة قبله ← يتضاف مرة واحدة ويتعلّم إنه اتضاف (closeCategoriesAddedOnce)
    if (Array.isArray(m.closeCategories) && m.closeCategories.length) {
      const done = Array.isArray(m.closeCategoriesAddedOnce) ? (m.closeCategoriesAddedOnce as string[]) : [];
      const add = CLOSE_CATEGORIES_ADD_ONCE.filter((c) => !done.includes(c));
      if (add.length) {
        cats = [...new Set([...cats, ...add])];
        await prisma.$transaction([
          prisma.setting.upsert({ where: { key: "closeCategories" }, update: { value: cats }, create: { key: "closeCategories", value: cats } }),
          prisma.setting.upsert({ where: { key: "closeCategoriesAddedOnce" }, update: { value: [...done, ...add] }, create: { key: "closeCategoriesAddedOnce", value: [...done, ...add] } }),
        ]).catch(() => {});
      }
    }
    const dcats = Array.isArray(m.donationCloseCategories) && m.donationCloseCategories.length ? (m.donationCloseCategories as string[]) : DEFAULTS.donationCloseCategories;
    return { sla, stageSla: readStageSla(m.stageSla), closeCategories: cats, donationCloseCategories: dcats, announcement: { ...DEFAULTS.announcement, ...((m.announcement as Partial<Announcement>) ?? {}) }, forcePasswordChange: m.forcePasswordChange === true };
  } catch {
    return DEFAULTS;
  }
});

// القيم الناقصة أو الغلط بترجع للافتراضي (جدول الـSLA)
function readStageSla(v: unknown): StageSla {
  const raw = (v ?? {}) as Partial<Record<string, unknown>>;
  const num = (x: unknown, d: number) => (typeof x === "number" && x >= 1 && x <= 43200 ? Math.round(x) : d);
  const out = { followup: num(raw.followup, STAGE_SLA_MINUTES.followup) } as StageSla;
  for (const c of SLA_CLASSES) {
    const r = (raw[c] ?? {}) as { research?: unknown; decisions?: unknown };
    out[c] = { research: num(r.research, STAGE_SLA_MINUTES[c].research), decisions: num(r.decisions, STAGE_SLA_MINUTES[c].decisions) };
  }
  return out;
}
