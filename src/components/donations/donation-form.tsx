"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createDonation, updateDonation } from "@/actions/donations";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/form";
import { FileInput } from "@/components/ui/file-input";
import { toast } from "@/components/ui/toast";
import { DONATION_TYPE_SUGGESTIONS, DONOR_TYPES } from "@/lib/workflow";

type Team = { id: string; name: string; color: string };
export type DonationValues = {
  donorName: string; phone: string; whatsapp: string; donationType: string; directedTo: string; donorType: string; notes: string;
};
export const EMPTY_DONATION: DonationValues = { donorName: "", phone: "", whatsapp: "", donationType: "", directedTo: "", donorType: "", notes: "" };

// فورم التبرع العيني — إنشاء (مع المصدر والفريق المستلم والمرفقات) أو تعديل البيانات
export function DonationForm({ mode, ticketId, initial = EMPTY_DONATION, sources = [], targets = [] }: {
  mode: "create" | "edit"; ticketId?: string; initial?: DonationValues; sources?: Team[]; targets?: Team[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState(initial);
  const [sameWa, setSameWa] = useState(mode === "create" ? false : !!initial.whatsapp && initial.whatsapp === initial.phone);
  const [sourceId, setSourceId] = useState(sources.length === 1 ? sources[0].id : "");
  const [targetId, setTargetId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof DonationValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((s) => ({ ...s, [k]: e.target.value }));

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    const fd = new FormData(e.currentTarget);
    for (const [k, val] of Object.entries(v)) fd.set(k, val);
    if (sameWa) fd.set("whatsapp", v.phone);
    if (mode === "create") { fd.set("sourceTeamId", sourceId); fd.set("targetTeamId", targetId); }
    start(async () => {
      const r = mode === "create" ? await createDonation(fd) : await updateDonation(ticketId!, fd);
      if (!r.ok) { setErr(r.error); toast(r.error, "error"); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
      toast(mode === "create" ? "تم إنشاء تذكرة التبرع" : "تم حفظ التعديلات");
      router.push(`/tickets/${r.id ?? ticketId}`);
      router.refresh();
    });
  }

  const target = targets.find((t) => t.id === targetId);
  return (
    <form onSubmit={submit} className="stagger space-y-5">
      {err && <div className="animate-expand rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{err}</div>}

      <Section n={1} title="بيانات المتبرع">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="md:col-span-2"><Label required>الاسم</Label><Input value={v.donorName} onChange={set("donorName")} required maxLength={120} placeholder="اسم المتبرع أو الشركة" /></div>
          <div><Label required>رقم الهاتف</Label><Input type="tel" dir="ltr" value={v.phone} onChange={set("phone")} required inputMode="tel" /></div>
          <div>
            <Label>رقم الواتساب</Label>
            <Input type="tel" dir="ltr" value={sameWa ? v.phone : v.whatsapp} onChange={set("whatsapp")} disabled={sameWa} inputMode="tel" />
            <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={sameWa} onChange={(e) => setSameWa(e.target.checked)} className="accent-teal-700" /> نفس رقم الهاتف
            </label>
          </div>
          <div className="md:col-span-2">
            <Label required>نوع المتبرع</Label>
            <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
              {DONOR_TYPES.map((t) => (
                <button key={t} type="button" aria-pressed={v.donorType === t} onClick={() => setV((s) => ({ ...s, donorType: t }))}
                  className={`rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${v.donorType === t ? "border-rose-500 bg-rose-50 text-rose-800 shadow-sm" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}>
                  {t === "فرد" ? "👤 فرد" : "🏢 شركة"}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Section>

      <Section n={2} title="التبرع">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <Label required>نوع التبرع</Label>
            <Input value={v.donationType} onChange={set("donationType")} list="donation-types" required maxLength={100} placeholder="مثلًا: ملابس، أدوية، أجهزة طبية…" />
            <datalist id="donation-types">{DONATION_TYPE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}</datalist>
          </div>
          <div><Label required>موجّه لمين</Label><Input value={v.directedTo} onChange={set("directedTo")} required maxLength={200} placeholder="مثلًا: حالة معيّنة، مستشفى، قسم…" /></div>
          <div className="md:col-span-2"><Label>ملاحظات</Label><Textarea value={v.notes} onChange={set("notes")} className="min-h-[70px]" placeholder="أي تفاصيل إضافية: الكمية، الحالة، مكان الاستلام…" /></div>
          {mode === "create" && <div className="md:col-span-2"><Label>المرفقات</Label><FileInput id="files" /></div>}
        </div>
      </Section>

      {mode === "create" && (
        <Section n={3} title="المصدر والتحويل">
          {sources.length > 1 && (
            <div className="mb-4">
              <Label required>مصدر التذكرة</Label>
              <div className="flex flex-wrap gap-2">
                {sources.map((t) => <TeamPick key={t.id} t={t} on={sourceId === t.id} onClick={() => setSourceId(t.id)} />)}
              </div>
            </div>
          )}
          {sources.length === 1 && <p className="mb-4 text-sm text-slate-600">المصدر: <b>{sources[0].name}</b></p>}
          <Label required>تُحوَّل إلى</Label>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
            {targets.map((t) => <TeamPick key={t.id} t={t} on={targetId === t.id} onClick={() => setTargetId(t.id)} />)}
          </div>
        </Section>
      )}

      <div className="sticky bottom-20 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/90 p-3 shadow-lg backdrop-blur lg:bottom-4">
        <span className="text-sm text-slate-600">
          {v.donationType ? <>🎁 <b>{v.donationType}</b>{v.donorName && <> — {v.donorName}</>}{target && <> ← {target.name}</>}</> : <span className="text-slate-400">اكتب بيانات التبرع</span>}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={() => router.back()}>إلغاء</Button>
          <Button type="submit" size="lg" loading={pending}
            disabled={mode === "create" && (!targetId || (sources.length > 1 && !sourceId) || !v.donorType)}>
            {mode === "create" ? "حفظ وتحويل" : "حفظ التعديلات"}
          </Button>
        </div>
      </div>
    </form>
  );
}

function TeamPick({ t, on, onClick }: { t: Team; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-semibold transition ${on ? "shadow-md" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}
      style={on ? { borderColor: t.color, background: `${t.color}14`, color: t.color } : undefined}>
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />{t.name}
    </button>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-4 flex items-center gap-3 font-bold text-slate-900">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-100 text-sm font-bold text-rose-700">{n}</span>{title}
      </h2>
      {children}
    </section>
  );
}
