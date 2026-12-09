"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { reloadOnceIfStale } from "@/lib/stale-deploy";

// أي خطأ غير متوقع في صفحة: رسالة عربي واضحة وزرار إعادة المحاولة بدل صفحة الخطأ الخام.
// لو السبب إن الصفحة مفتوحة من قبل تحديث السيستم: بتتحمّل من جديد لوحدها.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    console.error(error);
    if (reloadOnceIfStale(error)) setReloading(true);
  }, [error]);
  if (reloading) return <p className="mt-16 text-center text-sm text-slate-500">السيستم اتحدّث — جاري تحميل النسخة الجديدة…</p>;
  return (
    <div className="mx-auto mt-10 max-w-lg">
      <div className="card p-8 text-center">
        <div className="text-5xl">⚠️</div>
        <h1 className="mt-3 text-xl font-bold text-ink-900">حصلت مشكلة في تحميل الصفحة</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          غالبًا مشكلة مؤقتة في الاتصال. جرّب تاني، ولو فضلت تظهر بلّغ مسؤول النظام.
        </p>
        {error.digest && <p className="mt-2 font-mono text-xs text-slate-400" dir="ltr">رقم الخطأ: {error.digest}</p>}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={() => window.location.reload()} className="rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:from-brand-600 hover:to-brand-800">🔄 حاول تاني</button>
          <button type="button" onClick={reset} className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50">رجوع للصفحة</button>
          <Link href="/dashboard" className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50">الرئيسية</Link>
        </div>
      </div>
    </div>
  );
}
