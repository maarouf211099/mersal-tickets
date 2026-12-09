// بعد أي تحديث للسيستم، الصفحة المفتوحة من قبل التحديث بتبقى شايلة ملفات قديمة: أول ضغطة ممكن تفشل
// (ChunkLoadError / Server Action مش موجود). الحل إن الصفحة تتحمّل من جديد مرة واحدة.
const STALE = /ChunkLoadError|Loading chunk|Loading CSS chunk|Failed to find Server Action|Failed to fetch dynamically imported module|Importing a module script failed|older or newer deployment/i;

export function isStaleDeployError(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  return STALE.test(`${e?.name ?? ""} ${e?.message ?? ""}`);
}

// بيرجّع true لو عمل reload (مرة واحدة كل دقيقة علشان ما يلفّش في حلقة)
export function reloadOnceIfStale(error: unknown): boolean {
  if (typeof window === "undefined" || !isStaleDeployError(error)) return false;
  try {
    const last = Number(sessionStorage.getItem("stale-reload-at") || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem("stale-reload-at", String(Date.now()));
  } catch { /* من غير sessionStorage: نحمّل مرة وخلاص */ }
  window.location.reload();
  return true;
}
