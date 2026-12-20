import { auth } from "@/lib/auth";
import { allowedName, saveUploadStream } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// رفع ملف واحد من غير حد للحجم (فيديوهات وغيره) — جسم الطلب = الملف نفسه، والاسم في ?name=
// بيتكتب على الديسك على طول (stream) ويرجّع إيصال موقّع الفورم بيبعته بدل الملف (claimUploads).
// المسار ده برّه الـmiddleware (حد الـbody هناك 10 ميجا) — التحقق من الجلسة هنا.
export async function POST(req: Request) {
  const s = await auth();
  if (!s || s.user.mustChangePassword) return Response.json({ error: "سجّل دخول الأول" }, { status: 401 });
  if (s.user.role === "viewer") return Response.json({ error: "حسابك للاطلاع بس" }, { status: 403 });
  const name = (new URL(req.url).searchParams.get("name") ?? "").trim();
  if (!name) return Response.json({ error: "اسم الملف ناقص" }, { status: 400 });
  if (!allowedName(name)) return Response.json({ error: `نوع الملف غير مسموح: ${name}` }, { status: 415 });
  if (!req.body) return Response.json({ error: "الملف فاضي" }, { status: 400 });
  try {
    const r = await saveUploadStream(name, req.body, s.user.id);
    return Response.json({ ok: true, token: r.token, size: r.size });
  } catch (e) {
    console.error("[mersal-tickets] upload failed:", e);
    return Response.json({ error: e instanceof Error && /[\u0600-\u06FF]/.test(e.message) ? e.message : "الرفع وقف في النص — جرّب تاني" }, { status: 500 });
  }
}
