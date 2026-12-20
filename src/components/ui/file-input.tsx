"use client";
import { useEffect, useRef, useState } from "react";

// اختيار ملفات — من غير حد للحجم ولا للعدد (صور / PDF / Word / Excel / فيديو).
// كل ملف بيترفع لوحده أول ما يتختار (/api/uploads) بشريط تقدّم، والفورم بيبعت «الإيصالات» (uploaded) بدل الملفات.
// طول ما فيه ملف بيترفع الفورم مايتبعتش (خانة required فاضية بتمنعه برسالة).
export const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.xls,.xlsx,.txt,.mp4,.m4v,.mov,.webm,.3gp,.avi,.mkv,video/*";

type Item = { id: number; name: string; size: number; loaded: number; token?: string; error?: string; xhr?: XMLHttpRequest };

function fmt(n: number) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

let seq = 0;

export function FileInput({ id, name = "uploaded", required }: { id?: string; name?: string; required?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const guard = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const busy = items.some((i) => !i.token && !i.error);
  const ready = items.filter((i) => i.token);

  useEffect(() => {
    guard.current?.setCustomValidity(busy ? "استنى لحد ما الملفات تخلص رفع" : required && !ready.length ? "اختار ملف" : "");
  }, [busy, required, ready.length]);
  // لو الصفحة اتقفلت/الفورم اتمسح وهو بيرفع — نوقف الرفع
  useEffect(() => () => { items.forEach((i) => i.xhr?.abort()); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (iid: number, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.id === iid ? { ...x, ...p } : x)));

  function upload(file: File) {
    const it: Item = { id: ++seq, name: file.name, size: file.size, loaded: 0 };
    const xhr = new XMLHttpRequest();
    it.xhr = xhr;
    xhr.open("POST", `/api/uploads?name=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => patch(it.id, { loaded: e.loaded });
    xhr.onload = () => {
      let r: { token?: string; error?: string } = {};
      try { r = JSON.parse(xhr.responseText); } catch { /* مش JSON */ }
      if (xhr.status === 200 && r.token) patch(it.id, { token: r.token, loaded: file.size, xhr: undefined });
      else patch(it.id, { error: r.error || (xhr.status === 413 ? "الملف أكبر من المسموح على السيرفر" : `الرفع فشل (${xhr.status})`), xhr: undefined });
    };
    xhr.onerror = () => patch(it.id, { error: "النت وقع أثناء الرفع — جرّب تاني", xhr: undefined });
    xhr.onabort = () => patch(it.id, { error: "اتلغى", xhr: undefined });
    xhr.send(file);
    return it;
  }

  return (
    <div className="space-y-2">
      <div className="relative flex flex-wrap items-center gap-3">
        <input ref={ref} id={id} type="file" multiple className="sr-only" accept={ACCEPT}
          onChange={(e) => {
            const fs = Array.from(e.target.files ?? []);
            if (fs.length) { const added = fs.map(upload); setItems((xs) => [...xs, ...added]); }
            e.target.value = "";
          }} />
        <button type="button" onClick={() => ref.current?.click()}
          className="rounded-lg bg-brand-50 px-3 py-2 text-sm font-medium text-brand-700 ring-1 ring-brand-200 hover:bg-brand-100">
          📎 اختيار الملفات
        </button>
        <span className="text-sm text-slate-500">
          {items.length ? (busy ? "⏳ جاري الرفع…" : `${ready.length} ملف جاهز`) : "لم يُختر أي ملف — صور، PDF، Word، Excel، فيديو (من غير حد للحجم)"}
        </span>
        {/* بتمنع إرسال الفورم وهو لسه بيرفع (أو مفيش ملف لو الخانة إلزامية) */}
        <input ref={guard} tabIndex={-1} aria-hidden className="pointer-events-none absolute h-px w-px opacity-0" value={busy || (required && !ready.length) ? "" : "ok"} required={busy || !!required} onChange={() => {}} />
      </div>
      {ready.map((i) => <input key={i.id} type="hidden" name={name} value={i.token} />)}
      {items.length > 0 && (
        <ul className="space-y-1.5">
          {items.map((i) => {
            const pct = i.size ? Math.min(100, Math.round((i.loaded / i.size) * 100)) : 0;
            return (
              <li key={i.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium text-slate-700">{/\.(mp4|m4v|mov|webm|3gp|avi|mkv)$/i.test(i.name) ? "🎬 " : "📄 "}{i.name}</span>
                  <span className="flex shrink-0 items-center gap-2 text-slate-500">
                    {i.error ? <span className="text-red-600">⚠️ {i.error}</span> : i.token ? <span className="text-emerald-700">✓ {fmt(i.size)}</span> : <span>{pct}% من {fmt(i.size)}</span>}
                    <button type="button" className="text-slate-400 hover:text-red-600" title="شيل الملف"
                      onClick={() => { i.xhr?.abort(); setItems((xs) => xs.filter((x) => x.id !== i.id)); }}>✕</button>
                  </span>
                </div>
                {!i.token && !i.error && (
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-brand-600 transition-[width]" style={{ width: `${pct}%` }} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
