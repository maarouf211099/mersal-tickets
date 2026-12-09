"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveSettings } from "@/actions/admin";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/form";
import { toast } from "@/components/ui/toast";
import { TYPE_LABELS, minutesLabel, type TicketType, SLA_CLASSES, SLA_CLASS_LABELS, type StageSla } from "@/lib/workflow";

type S = {
  sla: Record<TicketType, number>;
  stageSla: StageSla;
  closeCategories: string[];
  donationCloseCategories: string[];
  announcement: { text: string; tone: "info" | "warning" | "danger"; active: boolean };
  forcePasswordChange: boolean;
};
const TYPES: { key: TicketType; icon: string }[] = [{ key: "emergency", icon: "🚨" }, { key: "new_case", icon: "🆕" }, { key: "follow_up", icon: "📋" }];
const TONE: Record<string, string> = {
  info: "border-brand-200 bg-brand-50 text-brand-900", warning: "border-amber-200 bg-amber-50 text-amber-900", danger: "border-red-200 bg-red-50 text-red-900",
};

export function SettingsForm({ initial }: { initial: S }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // المهلة بتتكتب بوحدة مريحة: دقايق للأقل من ساعة، وساعات للباقي
  const [sla, setSla] = useState(() => Object.fromEntries(TYPES.map(({ key }) => {
    const m = initial.sla[key];
    return [key, m % 60 === 0 ? { n: String(m / 60), unit: "h" } : { n: String(m), unit: "m" }];
  })) as Record<TicketType, { n: string; unit: string }>);
  // مهلة مراحل الطوارئ بالساعات (بتتخزن بالدقايق)
  const [stage, setStage] = useState(() => ({
    A: { research: String(initial.stageSla.A.research / 60), decisions: String(initial.stageSla.A.decisions / 60) },
    B: { research: String(initial.stageSla.B.research / 60), decisions: String(initial.stageSla.B.decisions / 60) },
    C: { research: String(initial.stageSla.C.research / 60), decisions: String(initial.stageSla.C.decisions / 60) },
    followup: String(initial.stageSla.followup / 60),
  }));
  const hrs = (v: string) => Math.round(Number(v) * 60);
  const [cats, setCats] = useState(initial.closeCategories);
  const [dcats, setDcats] = useState(initial.donationCloseCategories);
  const [ann, setAnn] = useState(initial.announcement);
  const [forcePw, setForcePw] = useState(initial.forcePasswordChange);
  const minutes = (k: TicketType) => Math.round(Number(sla[k].n) * (sla[k].unit === "h" ? 60 : 1));

  function save() {
    for (const { key } of TYPES) if (!(minutes(key) >= 1)) { toast(`مهلة «${TYPE_LABELS[key]}» غير صحيحة`, "error"); return; }
    start(async () => {
      const r = await saveSettings({
        sla: { emergency: minutes("emergency"), new_case: minutes("new_case"), follow_up: minutes("follow_up") },
        stageSla: {
          A: { research: hrs(stage.A.research), decisions: hrs(stage.A.decisions) },
          B: { research: hrs(stage.B.research), decisions: hrs(stage.B.decisions) },
          C: { research: hrs(stage.C.research), decisions: hrs(stage.C.decisions) },
          followup: hrs(stage.followup),
        },
        closeCategories: cats, donationCloseCategories: dcats, announcement: ann, forcePasswordChange: forcePw,
      });
      if (!r.ok) { toast(r.error, "error"); return; }
      toast("تم حفظ الإعدادات");
      router.refresh();
    });
  }

  return (
    <div className="stagger space-y-5">
      <section className="card p-5">
        <h2 className="mb-1 font-bold text-slate-900">⏱ مهلة الإنجاز (SLA)</h2>
        <p className="mb-4 text-sm text-slate-500">تُطبَّق على التذاكر التي تُنشأ بعد الحفظ. التذاكر الحالية تحتفظ بمهلتها.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {TYPES.map(({ key, icon }) => (
            <div key={key} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              <Label>{icon} {TYPE_LABELS[key]}</Label>
              <div className="flex gap-2">
                <Input type="number" min={1} dir="ltr" value={sla[key].n} onChange={(e) => setSla({ ...sla, [key]: { ...sla[key], n: e.target.value } })} />
                <Select value={sla[key].unit} onChange={(e) => setSla({ ...sla, [key]: { ...sla[key], unit: e.target.value } })} className="w-28">
                  <option value="m">دقيقة</option><option value="h">ساعة</option>
                </Select>
              </div>
              <div className="mt-1.5 text-xs text-slate-500">= {minutes(key) >= 1 ? minutesLabel(minutes(key)) : "—"}</div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">ملاحظة: تذكرة الطوارئ المحوَّلة إلى «التسجيل والاتصال الخارجي» تبقى مهلتها 48 ساعة من وقت التحويل.</p>
      </section>

      <section className="card p-5">
        <h2 className="mb-1 font-bold text-slate-900">🅰️ مهلة مراحل الطوارئ بالتصنيف (A / B / C)</h2>
        <p className="mb-4 text-sm text-slate-500">طبيب الخط الساخن بيحدد التصنيف. المهلة بالساعات العادية، وبتتعدّ لكل فريق من وصول التذكرة له. التعديل بيطبّق على المراحل اللي تبدأ بعد الحفظ.</p>
        <div className="overflow-x-auto">
          <table className="data-table min-w-[520px]">
            <thead><tr><th>التصنيف</th><th>الأبحاث (ساعة)</th><th>القرارات (ساعة)</th><th>الإجمالي</th></tr></thead>
            <tbody>
              {SLA_CLASSES.map((c) => (
                <tr key={c}>
                  <td className="font-semibold">{SLA_CLASS_LABELS[c]}</td>
                  <td><Input type="number" min={1} step="0.5" dir="ltr" className="w-28" aria-label={`الأبحاث ${c}`} value={stage[c].research} onChange={(e) => setStage({ ...stage, [c]: { ...stage[c], research: e.target.value } })} /></td>
                  <td><Input type="number" min={1} step="0.5" dir="ltr" className="w-28" aria-label={`القرارات ${c}`} value={stage[c].decisions} onChange={(e) => setStage({ ...stage, [c]: { ...stage[c], decisions: e.target.value } })} /></td>
                  <td className="font-semibold text-ink-800">{(Number(stage[c].research) || 0) + (Number(stage[c].decisions) || 0)} ساعة</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          طبيب المتابعة بعد القرار:
          <Input type="number" min={0.5} step="0.5" dir="ltr" className="w-24" aria-label="طبيب المتابعة" value={stage.followup} onChange={(e) => setStage({ ...stage, followup: e.target.value })} /> ساعة
        </div>
      </section>

      <CatEditor title="✅ أسباب إغلاق التذكرة" desc="القائمة التي يختار منها الموظف عند الإغلاق. الترتيب هنا هو ترتيب ظهورها." items={cats} setItems={setCats} />
      <CatEditor title="🎁 أسباب إغلاق تذاكر التبرعات العينية" desc="بتظهر بس في تذاكر التبرعات العينية بدل أسباب الإغلاق العادية." items={dcats} setItems={setDcats} />

      <section className="card p-5">
        <h2 className="mb-1 font-bold text-slate-900">🔑 تغيير كلمة المرور الإجباري</h2>
        <p className="mb-3 text-sm text-slate-500">لو مفعّل: أي موظف جديد، أو موظف المدير غيّرله كلمة المرور، لازم يختار كلمة مرور جديدة أول ما يدخل قبل ما يفتح أي حاجة. لو مقفول: بيدخل على طول بالكلمة اللي المدير حطها.</p>
        <button
          type="button"
          role="switch"
          aria-checked={forcePw}
          onClick={() => setForcePw((v) => !v)}
          className={`flex w-full items-center gap-3 rounded-xl border-2 px-4 py-3 text-right text-sm font-semibold transition ${
            forcePw ? "border-emerald-500 bg-emerald-50 text-emerald-900" : "border-slate-300 bg-slate-50 text-slate-700"
          }`}
        >
          <span className="text-2xl leading-none" aria-hidden>{forcePw ? "🔒" : "🔓"}</span>
          <span className="flex-1">
            إجبار الموظف على تغيير كلمة المرور عند أول دخول
            <span className="mt-0.5 block text-xs font-normal opacity-75">
              {forcePw ? "مفعّل — الموظف لازم يغيّر كلمة المرور" : "مقفول — الموظف بيدخل على طول"}
            </span>
          </span>
          <span
            className={`relative inline-block h-7 w-12 shrink-0 rounded-full transition-colors ${forcePw ? "bg-emerald-500" : "bg-slate-300"}`}
            aria-hidden
          >
            <span
              className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${forcePw ? "left-0.5" : "left-[1.375rem]"}`}
            />
          </span>
        </button>
        <p className="mt-2 text-xs text-slate-500">بعد ما تغيّرها اضغط «حفظ الإعدادات» تحت.</p>
      </section>

      <section className="card p-5">
        <h2 className="mb-1 font-bold text-slate-900">📢 إعلان لكل المستخدمين</h2>
        <p className="mb-4 text-sm text-slate-500">يظهر شريطًا أعلى كل الصفحات لكل من يسجّل الدخول.</p>
        <Textarea value={ann.text} onChange={(e) => setAnn({ ...ann, text: e.target.value })} maxLength={300} placeholder="مثال: صيانة للنظام اليوم الساعة 10 مساءً لمدة نصف ساعة" className="min-h-[70px]" />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Select value={ann.tone} onChange={(e) => setAnn({ ...ann, tone: e.target.value as S["announcement"]["tone"] })} className="w-40">
            <option value="info">معلومة (أخضر)</option><option value="warning">تنبيه (أصفر)</option><option value="danger">مهم (أحمر)</option>
          </Select>
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
            <input type="checkbox" checked={ann.active} onChange={(e) => setAnn({ ...ann, active: e.target.checked })} /> إظهار الإعلان الآن
          </label>
        </div>
        {ann.text.trim() && (
          <div className={`mt-3 rounded-xl border px-4 py-2.5 text-sm ${TONE[ann.tone]} ${ann.active ? "" : "opacity-50"}`}>
            📢 {ann.text} {!ann.active && <span className="text-xs">(معاينة — غير ظاهر)</span>}
          </div>
        )}
      </section>

      <div className="sticky bottom-20 z-10 flex justify-end rounded-2xl border border-slate-200 bg-white/90 p-3 shadow-lg backdrop-blur lg:bottom-4">
        <Button size="lg" loading={pending} onClick={save}>حفظ الإعدادات</Button>
      </div>
    </div>
  );
}

// محرر قايمة أسباب الإغلاق (ترتيب / حذف / إضافة)
function CatEditor({ title, desc, items, setItems }: { title: string; desc: string; items: string[]; setItems: (v: string[]) => void }) {
  const [newCat, setNewCat] = useState("");
  function addCat() {
    const v = newCat.trim();
    if (v.length < 2) return;
    if (items.includes(v)) { toast("السبب موجود بالفعل", "error"); return; }
    setItems([...items, v]); setNewCat("");
  }
  const move = (i: number, d: number) => {
    const j = i + d; if (j < 0 || j >= items.length) return;
    const c = [...items]; [c[i], c[j]] = [c[j], c[i]]; setItems(c);
  };
  return (
    <section className="card p-5">
      <h2 className="mb-1 font-bold text-slate-900">{title}</h2>
      <p className="mb-4 text-sm text-slate-500">{desc}</p>
      <ul className="space-y-1.5">
        {items.map((c, i) => (
          <li key={c} className="flex items-center gap-2 rounded-xl border border-slate-100 bg-white px-3 py-2 text-sm">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-500">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{c}</span>
            <button type="button" aria-label="لأعلى" disabled={i === 0} onClick={() => move(i, -1)} className="rounded-md px-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30">▲</button>
            <button type="button" aria-label="لأسفل" disabled={i === items.length - 1} onClick={() => move(i, 1)} className="rounded-md px-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30">▼</button>
            <button type="button" aria-label="حذف" disabled={items.length === 1} onClick={() => setItems(items.filter((x) => x !== c))} className="rounded-md px-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30">✕</button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <Input value={newCat} onChange={(e) => setNewCat(e.target.value)} maxLength={80} placeholder="سبب جديد…"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCat(); } }} />
        <Button type="button" variant="secondary" onClick={addCat} disabled={newCat.trim().length < 2}>إضافة</Button>
      </div>
      <p className="mt-2 text-xs text-slate-500">حذف سبب لا يغيّر التذاكر التي أُغلقت به من قبل.</p>
    </section>
  );
}
