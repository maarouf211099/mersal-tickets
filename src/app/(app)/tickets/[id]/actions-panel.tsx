"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/form";
import { DetailsFields, type DetailsDefaults } from "@/components/tickets/details-fields";
import { displayName } from "@/lib/utils";
import { RESEARCH_REQUEST_TYPES, SLA_CLASSES, SLA_CLASS_LABELS, type SlaClass } from "@/lib/workflow";
import { toast } from "@/components/ui/toast";
import {
  assignTicket, closeTicket, decideMersal, decideMersalPreliminary, decideResearch, deleteTicket, receiveTicket, reopenTicket,
  setSlaClass, transferTicket, triageTicket, updateTicketDetails,
} from "@/actions/tickets";

type Perms = {
  canAct: boolean; canClose: boolean; canReopen: boolean;
  canTriage: boolean; canResearch: boolean; canMersalDecide: boolean; canDelete: boolean; canReceive: boolean;
};

type Props = {
  ticketId: string;
  perms: Perms;
  isManager: boolean;
  targets: { id: string; name: string; isResearch?: boolean }[];
  casesOn?: boolean;
  mersalInCases?: boolean;
  researchTypeOptional?: boolean;
  caseLink?: string | null;
  assignable: { id: string; fullName: string }[];
  assignedToId: string | null;
  details: DetailsDefaults;
  isEmergency: boolean;
  closeCategories: string[];
  isDevice?: boolean;
  isDonation?: boolean;
  deviceWithPatient?: boolean;
};

export function TicketActions(p: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  function run(key: string, okText: string, fn: () => Promise<{ ok: boolean; error?: string; warning?: string }>, after?: () => void) {
    setWarn(null);
    setErr(null);
    setBusy(key);
    start(async () => {
      const r = await fn();
      setBusy(null);
      if (!r.ok) { setErr(r.error ?? "خطأ"); toast(r.error ?? "حدث خطأ", "error"); return; }
      toast(okText);
      if (r.warning) { setWarn(r.warning); toast(r.warning, "error"); }
      after?.();
      router.refresh();
    });
  }

  const nothing = !p.perms.canAct && !p.perms.canReopen && !p.perms.canDelete;

  const transferCard = (bare: boolean) => (
    <TransferCard bare={bare} targets={p.targets} pending={pending} busy={busy === "transfer"} researchTypeOptional={p.researchTypeOptional}
      onSubmit={(teamId, note, name, rType, clear) => run("transfer", `تم التحويل إلى ${name}${rType ? ` — ${rType}` : ""}`, () => transferTicket(p.ticketId, teamId, note, rType), clear)} />
  );

  return (
    <div className="space-y-4">
      {err && <div className="animate-expand rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
      {warn && <div className="animate-expand rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">⚠️ {warn}</div>}

      {p.perms.canReceive && !p.isDevice && (
        <div className="card animate-expand border-brand-300 bg-gradient-to-b from-brand-50 to-white p-4">
          <p className="mb-3 text-sm text-slate-700">
            {p.isEmergency ? "عند الاستلام تبدأ مهلة الإنجاز من جديد، وتُسند التذكرة إليك إن لم تكن مُسندة." : "اضغط «استلام» لتأكيد أن فريقك استلم التذكرة وبدأ العمل عليها، وتُسند إليك إن لم تكن مُسندة."}
          </p>
          <Button type="button" size="lg" className="w-full" loading={busy === "receive"} disabled={pending}
            onClick={() => run("receive", "تم استلام التذكرة", () => receiveTicket(p.ticketId))}>📥 استلام التذكرة</Button>
        </div>
      )}

      {p.perms.canTriage && (
        // التصنيف والتحويل حاجة واحدة: تصنيف + ملاحظة + «حوّل إلى» (طارئة / عاجلة / أي فريق تاني) + زرار واحد
        <TriageCard pending={pending} busy={busy === "triage"} targets={p.perms.canAct && !p.isDevice ? p.targets : []}
          onTriage={(level, note, cls) => run("triage", `تم تصنيف الحالة — ${cls}`, () => triageTicket(p.ticketId, level, note, cls))}
          onTransfer={(teamId, note, name, rType, cls, clear) => run("triage", `تم التحويل إلى ${name}${rType ? ` — ${rType}` : ""}`, async () => {
            if (cls) { const r = await setSlaClass(p.ticketId, cls); if (!r.ok) return r; }
            return transferTicket(p.ticketId, teamId, note, rType);
          }, clear)} />
      )}
      {p.perms.canMersalDecide && !p.isDevice && p.mersalInCases && (
        <Card title="⚖️ قرار مرسال" tone="doctor">
          <p className="text-sm leading-relaxed text-slate-700">
            القرار بيتاخد من <b>سيستم الحالات</b>: افتح الحالة ← تاب <b>القرارات</b> ← <b>«قرار طوارئ»</b>.
            أول ما تسجّله هناك، التذكرة هتتحرك هنا لوحدها (تكفل ← طبيب المتابعة، استبعاد / غلق ← Admin الطوارئ).
          </p>
          {p.caseLink
            ? <a href={p.caseLink} target="_blank" rel="noopener noreferrer" className="mt-3 flex items-center justify-center gap-1.5 rounded-xl bg-ink-800 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-ink-900">🗂️ افتح الحالة في سيستم الحالات</a>
            : <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">التذكرة مفيهاش كود حالة — ضيف الكود من «تعديل البيانات» علشان القرار يوصل.</p>}
          <PrelimForm pending={pending} busy={busy === "mersal-prelim"}
            onSubmit={(t, clear) => run("mersal-prelim", PRELIM_OK, () => decideMersalPreliminary(p.ticketId, t), clear)} />
          <NegativeDecisionForm pending={pending} busy={busy}
            onSubmit={(d, c, clear) => run(`mersal-${d}`, "تم القرار — اتحوّلت لـ Admin الطوارئ لإبلاغ الحالة", () => decideMersal(p.ticketId, d, c), clear)} />
        </Card>
      )}
      {p.perms.canMersalDecide && !p.isDevice && !p.mersalInCases && <MersalDecisionCard pending={pending} busy={busy}
        onSubmit={(d, c, sp, clear) => run(`mersal-${d}`, d === "sponsor" ? "تم التكفل — اتحوّلت لطبيب المتابعة" : "تم القرار — اتحوّلت لـ Admin الطوارئ لإبلاغ الحالة", () => decideMersal(p.ticketId, d, c, sp), clear)}
        onPrelim={(t, clear) => run("mersal-prelim", PRELIM_OK, () => decideMersalPreliminary(p.ticketId, t), clear)} />}
      {p.perms.canResearch && <ResearchCard pending={pending} onSubmit={(d, c) => run("research", d === "accepted" ? "تم قبول الحالة" : "تم رفض الحالة وإغلاق التذكرة", () => decideResearch(p.ticketId, d, c))} />}

      {p.perms.canAct && !p.isDevice && !p.perms.canTriage && transferCard(false)}

      {p.perms.canAct && (
        <Card title="المسؤول عن التذكرة" icon="👤">
          <AssignForm assignable={p.assignable} current={p.assignedToId} pending={pending} busy={busy === "assign"}
            onSave={(id) => run("assign", id ? "تم إسناد التذكرة" : "تم إلغاء الإسناد", () => assignTicket(p.ticketId, id))} />
        </Card>
      )}

      {p.perms.canAct && p.isDonation && (
        <Card title="بيانات التبرع" icon="🎁">
          <a href={`/donations/${p.ticketId}/edit`} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50">✏️ تعديل بيانات التبرع</a>
        </Card>
      )}
      {p.perms.canAct && !p.isDevice && !p.isDonation && (
        <EditCard details={p.details} casesOn={p.casesOn} pending={pending} busy={busy === "edit"}
          onSubmit={(form, close) => run("edit", "تم حفظ التعديلات", () => updateTicketDetails(p.ticketId, form), close)} />
      )}

      {p.perms.canClose && !p.deviceWithPatient && (
        <CloseCard categories={p.closeCategories} pending={pending} busy={busy === "close"}
          onSubmit={(cat, t, clear) => run("close", "تم إغلاق التذكرة", () => closeTicket(p.ticketId, cat, t), clear)} />
      )}

      {p.perms.canReopen && (
        <NoteAction title="إعادة فتح" icon="🔄" placeholder="سبب إعادة الفتح (إلزامي)" button="إعادة فتح"
          variant="primary" pending={pending} busy={busy === "reopen"} onSubmit={(t, clear) => run("reopen", "تم إعادة فتح التذكرة", () => reopenTicket(p.ticketId, t), clear)} />
      )}

      <Card title="أخرى" icon="⋯">
        <div className="flex flex-col gap-2">
          <Button type="button" variant="secondary" onClick={() => window.print()}>🖨️ طباعة</Button>
          {p.perms.canDelete && (
            <Button type="button" variant="danger" disabled={pending}
              onClick={() => {
                if (!confirm("هل تريد حذف التذكرة نهائيًا مع سجلها ومرفقاتها؟ لا يمكن التراجع عن هذا الإجراء.")) return;
                run("delete", "تم حذف التذكرة", () => deleteTicket(p.ticketId), () => router.push("/tickets"));
              }}>
              🗑️ حذف نهائي (للمدير)
            </Button>
          )}
          {nothing && <p className="text-xs text-slate-500">حسابك للمشاهدة فقط — يمكنك متابعة التذكرة دون تعديلها.</p>}
        </div>
      </Card>
    </div>
  );
}

function Card({ title, children, tone, icon }: { title: string; children: React.ReactNode; tone?: "doctor"; icon?: string }) {
  return (
    <div className={`card p-4 transition-shadow hover:shadow-md ${tone === "doctor" ? "border-pink-300 bg-gradient-to-b from-pink-50/70 to-white" : ""}`}>
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-800">
        {icon && <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 text-sm">{icon}</span>}
        {title}
      </h3>
      {children}
    </div>
  );
}

function TriageCard({ pending, busy, targets, onTriage, onTransfer }: {
  pending: boolean; busy: boolean;
  targets: { id: string; name: string; isResearch?: boolean }[];
  onTriage: (l: "emergency" | "urgent", note: string, cls: SlaClass) => void;
  onTransfer: (teamId: string, note: string, name: string, rType: string | undefined, cls: SlaClass | undefined, clear: () => void) => void;
}) {
  const [note, setNote] = useState("");
  const [cls, setCls] = useState<SlaClass | "">("");
  const [dest, setDest] = useState("");
  const [rType, setRType] = useState("");
  const HINT: Record<SlaClass, string> = { A: "8 ساعات", B: "24 ساعة", C: "48 ساعة" };
  const isTriage = dest === "emergency" || dest === "urgent";
  const team = targets.find((t) => t.id === dest);
  const needType = !!team?.isResearch;
  const ready = !!dest && (isTriage ? !!cls : !!team && (!needType || !!rType));
  const clear = () => { setNote(""); setCls(""); setDest(""); setRType(""); };
  const submit = () => {
    if (!ready) return;
    if (isTriage) onTriage(dest as "emergency" | "urgent", note, cls as SlaClass);
    else if (team) onTransfer(team.id, note, team.name, needType ? rType : undefined, cls || undefined, clear);
  };
  return (
    <Card title="🩺 تصنيف وتحويل — طبيب الخط الساخن" tone="doctor">
      <p className="mb-1.5 text-xs font-semibold text-slate-600">تصنيف الـSLA {isTriage || !dest ? <span className="text-red-500">*</span> : <span className="font-normal text-slate-400">(اختياري)</span>}</p>
      <div className="mb-3 grid grid-cols-3 gap-1.5">
        {SLA_CLASSES.map((c) => (
          <button key={c} type="button" aria-pressed={cls === c} onClick={() => setCls(cls === c ? "" : c)} title={SLA_CLASS_LABELS[c]}
            className={`rounded-xl border px-2 py-2 text-center transition ${cls === c ? "border-ink-800 bg-ink-800 text-white shadow" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`}>
            <span className="block text-lg font-extrabold leading-none">{c}</span>
            <span className={`mt-1 block text-[10.5px] ${cls === c ? "text-white/80" : "text-slate-500"}`}>{SLA_CLASS_LABELS[c].split(" — ")[1]} · {HINT[c]}</span>
          </button>
        ))}
      </div>
      <p className="mb-1.5 text-xs font-semibold text-slate-600">حوّل إلى <span className="text-red-500">*</span></p>
      <Select value={dest} onChange={(e) => { setDest(e.target.value); setRType(""); }} aria-label="حوّل إلى">
        <option value="">اختر...</option>
        <optgroup label="التصنيف الطبي">
          <option value="emergency">🔴 طارئة ← الأبحاث أولاً</option>
          <option value="urgent">🟢 عاجلة ← طبيب المتابعة + الأبحاث معًا</option>
        </optgroup>
        {targets.length > 0 && (
          <optgroup label="فريق تاني">
            {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </optgroup>
        )}
      </Select>
      {needType && (
        <div className="animate-expand mt-2">
          <p className="mb-1.5 text-xs font-semibold text-slate-600">نوع الطلب للأبحاث <span className="text-red-500">*</span></p>
          <div className="grid grid-cols-3 gap-1.5">
            {RESEARCH_REQUEST_TYPES.map((x) => (
              <button key={x} type="button" onClick={() => setRType(x)} aria-pressed={rType === x}
                className={`rounded-lg border px-2 py-2 text-sm transition ${rType === x ? "border-amber-500 bg-amber-50 font-semibold text-amber-900" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>{x}</button>
            ))}
          </div>
        </div>
      )}
      <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة الطبيب / سبب التحويل (اختياري)" className="mt-2 min-h-[70px]" />
      <Button type="button" className="mt-3 w-full" variant={dest === "emergency" ? "danger" : "primary"} loading={busy} disabled={pending || !ready} onClick={submit}>
        {dest === "emergency" ? "طارئة ← الأبحاث أولاً" : dest === "urgent" ? "عاجلة ← طبيب المتابعة + الأبحاث معًا" : team ? `تحويل إلى ${team.name}` : "تحويل"}
      </Button>
      {isTriage && !cls && <p className="mt-2 text-xs text-slate-500">اختار A أو B أو C الأول.</p>}
    </Card>
  );
}

function ResearchCard({ pending, onSubmit }: { pending: boolean; onSubmit: (d: "accepted" | "rejected", c: string) => void }) {
  const [comment, setComment] = useState("");
  return (
    <Card title="🔬 قرار الأبحاث" tone="doctor">
      <Textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="تعليق (إلزامي في حالة الرفض)" className="min-h-[70px]" />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button type="button" variant="primary" disabled={pending} onClick={() => onSubmit("accepted", comment)}>✅ قبول</Button>
        <Button type="button" variant="danger" disabled={pending || comment.trim().length < 3}
          onClick={() => { if (confirm("سيؤدي الرفض إلى إغلاق التذكرة. هل أنت متأكد؟")) onSubmit("rejected", comment); }}>❌ رفض وإغلاق</Button>
      </div>
    </Card>
  );
}

// ✅ موافقة مبدئية: التذكرة بتكمل لطبيب المتابعة والقرار النهائي (تكفل / استبعاد / غلق) بيتكتب بعدين
const PRELIM_OK = "تمت الموافقة المبدئية — اتحوّلت لطبيب المتابعة";
const PRELIM_ASK = "موافقة مبدئية؟ التذكرة هتكمل لطبيب المتابعة عادي، والقرار النهائي (تكفل / استبعاد / غلق) هيتسجل عليها بعدين.";

function PrelimForm({ pending, busy, onSubmit }: { pending: boolean; busy: boolean; onSubmit: (text: string, clear: () => void) => void }) {
  const [text, setText] = useState("");
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3">
      <p className="text-sm font-semibold text-amber-900">✅ موافقة مبدئية</p>
      <p className="text-xs leading-relaxed text-slate-600">
        التذكرة هتكمل لـ <b>طبيب المتابعة</b> عادي، والقرار النهائي بيتكتب بعدين في <b>سيستم الحالات</b> ويتنفّذ عليها على طول.
      </p>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="نص الموافقة المبدئية (إلزامي)" className="min-h-[70px] bg-white" />
      <Button type="button" className="w-full" loading={busy} disabled={pending || text.trim().length < 3}
        onClick={() => { if (confirm(PRELIM_ASK)) onSubmit(text, () => setText("")); }}>✅ موافقة مبدئية ← طبيب المتابعة</Button>
    </div>
  );
}

// 🚫 استبعاد / 🔒 غلق من التذكرة مباشرة (حتى والقرار بيتاخد من سيستم الحالات) ← Admin الطوارئ
function NegativeDecisionForm({ pending, busy, onSubmit }: {
  pending: boolean; busy: string | null; onSubmit: (d: "exclude" | "close", c: string, clear: () => void) => void;
}) {
  const [text, setText] = useState("");
  const short = text.trim().length < 3;
  const go = (d: "exclude" | "close", ask: string) => { if (confirm(ask)) onSubmit(d, text, () => setText("")); };
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-red-200 bg-red-50/50 p-3">
      <p className="text-sm font-semibold text-red-900">🚫 استبعاد / 🔒 غلق</p>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="سبب الاستبعاد أو الغلق (إلزامي) — هيتضاف في سجل التذكرة" className="min-h-[70px] bg-white" />
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="danger" loading={busy === "mersal-exclude"} disabled={pending || short}
          onClick={() => go("exclude", "استبعاد الحالة؟ التذكرة هتروح لـ Admin الطوارئ يبلّغ الحالة.")}>🚫 استبعاد</Button>
        <Button type="button" variant="secondary" loading={busy === "mersal-close"} disabled={pending || short}
          onClick={() => go("close", "غلق الحالة؟ التذكرة هتروح لـ Admin الطوارئ يبلّغ الحالة.")}>🔒 غلق</Button>
      </div>
      <p className="text-xs text-slate-500">التذكرة بتروح لـ <b>Admin الطوارئ</b> يبلّغوا الحالة ويقفلوها.</p>
    </div>
  );
}

function MersalDecisionCard({ pending, busy, onSubmit, onPrelim }: {
  pending: boolean; busy: string | null;
  onSubmit: (d: "sponsor" | "exclude" | "close", c: string, sponsor: { amount: string; rate: string; duration: string } | undefined, clear: () => void) => void;
  onPrelim: (text: string, clear: () => void) => void;
}) {
  const [mode, setMode] = useState<"" | "once" | "repeat">("");
  const [every, setEvery] = useState<"" | "يوميًا" | "شهريًا">("");
  const [duration, setDuration] = useState("");
  const [comment, setComment] = useState("");
  const [sponsorOpen, setSponsorOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const rate = mode === "once" ? "مرة واحدة" : mode === "repeat" && every ? `متكرر — ${every}` : "";
  const short = comment.trim().length < 3;
  const clear = () => { setComment(""); setAmount(""); setMode(""); setEvery(""); setDuration(""); setSponsorOpen(false); };
  const go = (d: "exclude" | "close", ask: string) => { if (confirm(ask)) onSubmit(d, comment, undefined, clear); };
  return (
    <Card title="⚖️ قرار مرسال" tone="doctor">
      <Textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="اكتب القرار والتفاصيل — هيتضاف في سجل التذكرة (إلزامي في الموافقة المبدئية والاستبعاد والغلق)" className="min-h-[80px]" />
      <div className="mt-3 grid grid-cols-1 gap-2">
        <Button type="button" variant="outline" loading={busy === "mersal-prelim"} disabled={pending || short}
          className="border-amber-400 text-amber-800 hover:bg-amber-50"
          onClick={() => { if (confirm(PRELIM_ASK)) onPrelim(comment, clear); }}>✅ موافقة مبدئية ← طبيب المتابعة</Button>
        {!sponsorOpen ? (
          <Button type="button" variant="primary" disabled={pending} onClick={() => setSponsorOpen(true)}>🤝 تكفل ← طبيب المتابعة</Button>
        ) : (
          <div className="animate-expand space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <p className="text-sm font-semibold text-emerald-900">🤝 بيانات التكفل</p>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="قيمة المساهمة (مثلًا: 1500 جنيه)" autoFocus />
            <div>
              <p className="mb-1 text-xs font-semibold text-slate-600">معدل المساهمة</p>
              <div className="grid grid-cols-2 gap-1.5">
                {([["once", "مرة واحدة"], ["repeat", "متكرر"]] as const).map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={mode === k} onClick={() => { setMode(k); if (k === "once") setEvery(""); }}
                    className={`rounded-lg border px-2 py-2 text-sm transition ${mode === k ? "border-emerald-500 bg-white font-semibold text-emerald-900 shadow-sm" : "border-slate-200 bg-white/60 text-slate-600 hover:border-slate-300"}`}>{l}</button>
                ))}
              </div>
              {mode === "repeat" && (
                <div className="animate-expand mt-1.5 grid grid-cols-2 gap-1.5">
                  {(["يوميًا", "شهريًا"] as const).map((x) => (
                    <button key={x} type="button" aria-pressed={every === x} onClick={() => setEvery(x)}
                      className={`rounded-lg border px-2 py-1.5 text-sm transition ${every === x ? "border-emerald-500 bg-emerald-600 font-semibold text-white" : "border-slate-200 bg-white/60 text-slate-600 hover:border-slate-300"}`}>{x}</button>
                  ))}
                </div>
              )}
            </div>
            <Input value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="مدة القرار (مثلًا: 6 شهور)" />
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="primary" loading={busy === "mersal-sponsor"} disabled={pending || !amount.trim() || !rate || !duration.trim()}
                onClick={() => onSubmit("sponsor", comment, { amount, rate, duration }, clear)}>تأكيد التكفل</Button>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => setSponsorOpen(false)}>إلغاء</Button>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="danger" loading={busy === "mersal-exclude"} disabled={pending || short}
            onClick={() => go("exclude", "استبعاد الحالة؟ التذكرة هتروح لـ Admin الطوارئ يبلّغ الحالة.")}>🚫 استبعاد</Button>
          <Button type="button" variant="secondary" loading={busy === "mersal-close"} disabled={pending || short}
            onClick={() => go("close", "غلق الحالة؟ التذكرة هتروح لـ Admin الطوارئ يبلّغ الحالة.")}>🔒 غلق</Button>
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">الموافقة المبدئية بتكمّل التذكرة لـ <b>طبيب المتابعة</b> والقرار النهائي بيتسجل بعدين. الاستبعاد والغلق بيروحوا لـ <b>Admin الطوارئ</b> يبلّغوا الحالة ويقفلوا التذكرة.</p>
    </Card>
  );
}

function TransferCard({ targets, pending, busy, onSubmit, researchTypeOptional, bare }: {
  targets: { id: string; name: string; isResearch?: boolean }[]; pending: boolean; busy: boolean; researchTypeOptional?: boolean; bare?: boolean;
  onSubmit: (teamId: string, note: string, name: string, researchType: string | undefined, clear: () => void) => void;
}) {
  const [teamId, setTeamId] = useState("");
  const [note, setNote] = useState("");
  const [rType, setRType] = useState("");
  const target = targets.find((t) => t.id === teamId);
  const showType = !!target?.isResearch;
  const needType = showType && !researchTypeOptional;
  const body = (
    <>
      <Select value={teamId} onChange={(e) => { setTeamId(e.target.value); setRType(""); }}>
        <option value="">اختر الفريق...</option>
        {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </Select>
      {showType && (
        <div className="animate-expand mt-2">
          <p className="mb-1.5 text-xs font-semibold text-slate-600">نوع الطلب للأبحاث {needType ? <span className="text-red-500">*</span> : <span className="font-normal text-slate-400">(اختياري)</span>}</p>
          <div className="grid grid-cols-3 gap-1.5">
            {RESEARCH_REQUEST_TYPES.map((x) => (
              <button key={x} type="button" onClick={() => setRType(rType === x && !needType ? "" : x)} aria-pressed={rType === x}
                className={`rounded-lg border px-2 py-2 text-sm transition ${rType === x ? "border-amber-500 bg-amber-50 font-semibold text-amber-900" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>{x}</button>
            ))}
          </div>
        </div>
      )}
      <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="سبب التحويل / ملاحظة (اختياري)" className="mt-2 min-h-[60px]" />
      <Button type="button" className="mt-2 w-full" disabled={pending || !teamId || (needType && !rType)} loading={busy}
        onClick={() => onSubmit(teamId, note, target?.name ?? "", showType && rType ? rType : undefined, () => { setTeamId(""); setNote(""); setRType(""); })}>تحويل</Button>
    </>
  );
  // bare = جوه كارت تاني (كارت تصنيف طبيب الخط الساخن)
  return bare
    ? <div className="mt-4 border-t border-dashed border-pink-200 pt-4"><h4 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">↪️ أو حوّلها لفريق تاني</h4>{body}</div>
    : <Card title="التحويل إلى فريق آخر" icon="↪️">{body}</Card>;
}

function AssignForm({ assignable, current, pending, busy, onSave }: {
  assignable: { id: string; fullName: string }[]; current: string | null; pending: boolean; busy: boolean; onSave: (id: string | null) => void;
}) {
  const [v, setV] = useState(current ?? "");
  return (
    <div className="flex gap-2">
      <Select value={v} onChange={(e) => setV(e.target.value)}>
        <option value="">— بدون —</option>
        {assignable.map((u) => <option key={u.id} value={u.id}>{displayName(u.fullName)}</option>)}
      </Select>
      <Button size="sm" variant="secondary" disabled={pending || v === (current ?? "")} loading={busy} onClick={() => onSave(v || null)}>حفظ</Button>
    </div>
  );
}

function EditCard({ details, casesOn, pending, busy, onSubmit }: {
  details: DetailsDefaults; casesOn?: boolean; pending: boolean; busy: boolean; onSubmit: (form: FormData, close: () => void) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card title="بيانات المستفيد" icon="📝">
      {!open ? (
        <Button type="button" variant="secondary" className="w-full" onClick={() => setOpen(true)}>✏️ تعديل البيانات</Button>
      ) : (
        <form className="animate-expand" onSubmit={(e) => { e.preventDefault(); onSubmit(new FormData(e.currentTarget), () => setOpen(false)); }}>
          <DetailsFields d={details} casesOn={casesOn} />
          <div className="mt-3 flex gap-2">
            <Button type="submit" disabled={pending} loading={busy}>حفظ</Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>إلغاء</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function CloseCard({ categories, pending, busy, onSubmit }: {
  categories: string[]; pending: boolean; busy: boolean; onSubmit: (category: string, text: string, clear: () => void) => void;
}) {
  const [cat, setCat] = useState("");
  const [text, setText] = useState("");
  return (
    <Card title="إغلاق التذكرة" icon="✅">
      <Select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="سبب إغلاق التذكرة">
        <option value="">سبب إغلاق التذكرة (إلزامي)...</option>
        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
      </Select>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="سبب الغلق / تفاصيل (اختياري)" className="mt-2 min-h-[60px]" />
      <Button type="button" variant="secondary" className="mt-2 w-full" disabled={pending || !cat} loading={busy}
        onClick={() => onSubmit(cat, text, () => { setCat(""); setText(""); })}>إغلاق التذكرة</Button>
    </Card>
  );
}

function NoteAction({ title, icon, placeholder, button, variant, pending, busy, onSubmit }: {
  title: string; icon: string; placeholder: string; button: string; variant: "primary" | "secondary";
  pending: boolean; busy: boolean; onSubmit: (text: string, clear: () => void) => void;
}) {
  const [text, setText] = useState("");
  return (
    <Card title={title} icon={icon}>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} className="min-h-[60px]" />
      <Button type="button" variant={variant} className="mt-2 w-full" disabled={pending || text.trim().length < 3} loading={busy}
        onClick={() => onSubmit(text, () => setText(""))}>{button}</Button>
    </Card>
  );
}
