"use client";
import { useEffect, useState } from "react";
import { reloadOnceIfStale } from "@/lib/stale-deploy";

// آخر خط دفاع: خطأ في أي مكان بره صفحات التطبيق (بدل «Application error: a client-side exception»)
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    console.error(error);
    if (reloadOnceIfStale(error)) setReloading(true);
  }, [error]);
  return (
    <html lang="ar" dir="rtl">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#f3f5f4", margin: 0 }}>
        <div style={{ maxWidth: 460, margin: "80px auto", padding: 32, background: "#fff", borderRadius: 18, textAlign: "center", border: "1px solid #e3e8e7" }}>
          <div style={{ fontSize: 44 }}>{reloading ? "🔄" : "⚠️"}</div>
          <h1 style={{ fontSize: 20, color: "#072f2d" }}>{reloading ? "السيستم اتحدّث — جاري تحميل النسخة الجديدة…" : "حصلت مشكلة في تحميل الصفحة"}</h1>
          {!reloading && (
            <>
              <p style={{ color: "#475569", fontSize: 14, lineHeight: 1.8 }}>غالبًا السيستم اتحدّث وإنت فاتحه. اضغط «تحديث الصفحة»، ولو فضلت تظهر بلّغ مسؤول النظام.</p>
              <button type="button" onClick={() => window.location.reload()}
                style={{ marginTop: 12, padding: "10px 22px", borderRadius: 12, border: 0, background: "#0d9488", color: "#fff", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
                🔄 تحديث الصفحة
              </button>
            </>
          )}
        </div>
      </body>
    </html>
  );
}
