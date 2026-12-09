"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { setSlaClass } from "@/actions/tickets";
import { SlaCountdown } from "@/components/tickets/sla-countdown";
import { toast } from "@/components/ui/toast";
import { SLA_CLASSES, SLA_CLASS_LABELS, STAGE_LABELS, minutesLabel, type SlaClass, type StageKey } from "@/lib/workflow";

export type StageView = { id: string; stage: string; startedAt: string; dueAt: string; endedAt: string | null };

const fmt = (iso: string) => new Intl.DateTimeFormat("ar-EG", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Cairo" }).format(new Date(iso));
const dur = (ms: number) => minutesLabel(Math.max(1, Math.round(ms / 60_000)));

// مهلة مراحل الطوارئ (A/B/C): لكل مرحلة وقت البداية والمهلة والحالة — والمفتوحة بعدّاد
export function StageSlaCard({ ticketId, slaClass, stages, canChange, now }: {
  ticketId: string; slaClass: SlaClass; stages: StageView[]; canChange: boolean; now: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const nowMs = new Date(now).getTime();
  return (
    <div className="card p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-slate-900">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink-800 text-sm font-extrabold text-white">{slaClass}</span>
          مهلة المراحل
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">{SLA_CLASS_LABELS[slaClass]}</span>
        </h2>
        {canChange && (
          <label className="no-print flex items-center gap-2 text-xs text-slate-500">
            تغيير التصنيف
            <select value={slaClass} disabled={pending} aria-label="تصنيف الـSLA"
              onChange={(e) => { const v = e.target.value; start(async () => {
                const r = await setSlaClass(ticketId, v);
                if (!r.ok) { toast(r.error, "error"); return; }
                toast(`التصنيف بقى ${v}`); router.refresh();
              }); }}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm font-semibold text-slate-800">
              {SLA_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        )}
      </div>
      {stages.length === 0 ? (
        <p className="text-sm text-slate-500">العدّ بيبدأ أول ما التذكرة توصل الأبحاث.</p>
      ) : (
        <ul className="space-y-2">
          {stages.map((s) => {
            const due = new Date(s.dueAt).getTime(), st = new Date(s.startedAt).getTime();
            const end = s.endedAt ? new Date(s.endedAt).getTime() : null;
            const late = (end ?? nowMs) > due;
            const tone = end ? (late ? "border-red-200 bg-red-50/60" : "border-emerald-200 bg-emerald-50/60") : late ? "border-red-300 bg-red-50" : "border-sky-200 bg-sky-50/60";
            return (
              <li key={s.id} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border px-4 py-3 ${tone}`}>
                <div>
                  <div className="font-semibold text-slate-900">{STAGE_LABELS[s.stage as StageKey] ?? s.stage}
                    <span className="mr-2 text-xs font-normal text-slate-500">المهلة {dur(due - st)}</span>
                  </div>
                  <div className="text-xs text-slate-500">بدأت {fmt(s.startedAt)}{s.endedAt && ` — خلصت ${fmt(s.endedAt)}`}</div>
                </div>
                <div className="text-sm font-semibold">
                  {end
                    ? late ? <span className="text-red-700">⛔ خلصت متأخرة بـ {dur(end - due)}</span> : <span className="text-emerald-700">✅ خلصت في الموعد ({dur(end - st)})</span>
                    : <SlaCountdown deadline={s.dueAt} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
