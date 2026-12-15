"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { registerTicketCase } from "@/actions/tickets";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { CaseRegisterFields, type CaseRegProps } from "../new/case-register";

// 🗂️ التذكرة اتسجلت الأول من غير كود — الموظف بيسجّل الحالة في سيستم الحالات بعدين من هنا (برقم التذكرة) والكود بيرجع يتحفظ عليها
export function RegisterCaseCard({ ticketId, ticketNumber, lookups, oldValue = null }: CaseRegProps & { ticketId: string; ticketNumber: string; oldValue?: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(null);
    start(async () => {
      const r = await registerTicketCase(ticketId, form);
      if (!r.ok) { setError(r.error); toast(r.error, "error"); return; }
      toast(r.warning ?? `اتسجلت في سيستم الحالات بكود ${r.caseCode}`, r.warning ? "error" : "success");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="card border-violet-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold text-slate-900">🗂️ الحالة لسه ماتكوّدتش</h2>
          <p className="text-sm text-slate-500">
            سجّلها في سيستم الحالات برقم التذكرة <span className="font-mono" dir="ltr">{ticketNumber}</span> — الكود بيرجع يتحفظ هنا لوحده.
          </p>
          {oldValue && <p className="text-xs text-amber-700">المكتوب في خانة الكود دلوقتي «{oldValue}» — مش كود حالة، وهيتبدّل بالكود الجديد.</p>}
        </div>
        {!open && <Button type="button" onClick={() => setOpen(true)}>سجّل الحالة وهات الكود</Button>}
      </div>
      {open && (
        <form onSubmit={onSubmit} className="animate-expand mt-4 space-y-4">
          <p className="text-xs text-slate-500">الاسم والتليفونات والسن والنوع والجنسية والرقم القومي والتفاصيل بتتاخد من بيانات التذكرة — عدّلها من «تعديل البيانات» لو محتاج قبل التسجيل.</p>
          <CaseRegisterFields lookups={lookups} defaultOn toggle={false} />
          {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
          <div className="flex gap-2">
            <Button type="submit" loading={pending}>سجّل في سيستم الحالات</Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={pending}>إلغاء</Button>
          </div>
        </form>
      )}
    </div>
  );
}
