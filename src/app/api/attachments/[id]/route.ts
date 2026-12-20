import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ticketScope } from "@/lib/access";
import { INLINE_TYPES, storedFileSize, storedFileStream } from "@/lib/storage";

export const runtime = "nodejs";

// تنزيل مرفق — بيتأكد إن المستخدم من حقه يشوف التيكت. بيتبعت stream وبيدعم Range (تقديم/ترجيع الفيديو)
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await auth();
  if (!s || s.user.mustChangePassword) return new Response("unauthorized", { status: 401 });
  const { id } = await params;
  const file = await prisma.attachment.findFirst({
    where: { id, ticket: ticketScope(s.user) },
  });
  if (!file) return new Response("not found", { status: 404 });

  let size: number;
  try {
    size = await storedFileSize(file.storageKey);
  } catch {
    return new Response("file missing", { status: 410 });
  }
  const inline = INLINE_TYPES.has(file.mimeType);
  const headers: Record<string, string> = {
    "Content-Type": inline ? file.mimeType : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && size > 0 && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    start = Math.max(0, start); end = Math.max(start, end);
    return new Response(storedFileStream(file.storageKey, { start, end }), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(storedFileStream(file.storageKey), { headers: { ...headers, "Content-Length": String(size) } });
}
