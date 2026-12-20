import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// المرفقات بتتحفظ على الديسك برّه فولدر الكود (UPLOAD_DIR) عشان ما تتمسحش مع كل نشر
// من غير حد للحجم ولا للعدد (بطلب المدير — فيديوهات): الملف بيترفع لوحده على /api/uploads ويتكتب على الديسك على طول (stream)،
// والفورم بيبعت «إيصال» موقّع (uploadToken) بدل الملف نفسه. الطريقة القديمة (الملف جوه الفورم) لسه شغالة بحد الـserver action.

const ALLOWED: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".txt": "text/plain",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".3gp": "video/3gpp",
  ".avi": "video/x-msvideo",
  ".mkv": "video/x-matroska",
};
export const ACCEPT_ATTR = Object.keys(ALLOWED).join(",");

// بيتعرض في المتصفح مباشرة؛ أي نوع تاني بيتنزل كملف
export const INLINE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "video/quicktime"]);
// بيتعرض مشغّل فيديو في صفحة التذكرة
export const PLAYABLE_VIDEO = new Set(["video/mp4", "video/webm", "video/quicktime"]);

function uploadRoot() {
  return path.resolve(process.env.UPLOAD_DIR || "./uploads");
}

export function pickFiles(form: FormData, field = "files"): File[] {
  return form.getAll(field).filter((f): f is File => f instanceof File && f.size > 0);
}

export function validateFiles(files: File[]): string | null {
  for (const f of files) {
    if (!ALLOWED[path.extname(f.name).toLowerCase()]) return `نوع الملف غير مسموح: ${f.name}`;
  }
  return null;
}

export function allowedName(name: string) {
  return !!ALLOWED[path.extname(name).toLowerCase()];
}

export async function saveFile(file: File) {
  const ext = path.extname(file.name).toLowerCase();
  const d = new Date();
  const key = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${randomUUID()}${ext}`;
  const full = path.join(uploadRoot(), key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, Buffer.from(await file.arrayBuffer()));
  return {
    storageKey: key,
    fileName: path.basename(file.name).slice(0, 200),
    mimeType: ALLOWED[ext],
    size: BigInt(file.size),
  };
}

// ─── الرفع المباشر (stream) ──────────────────────────────
const TMP = "tmp";
const TOKEN_TTL_MS = 24 * 3600_000;
type UploadClaim = { k: string; n: string; m: string; s: number; u: string; t: number };

function tokenKey() {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET مش متظبط");
  return createHmac("sha256", secret).update("mersal-upload-token").digest();
}
function sign(body: string) {
  return createHmac("sha256", tokenKey()).update(body).digest("base64url");
}

// بيكتب الملف في tmp/ وبيرجّع إيصال موقّع باسم المستخدم — بيتنقل لمكانه النهائي لما الفورم يتبعت (claimUploads)
export async function saveUploadStream(name: string, body: ReadableStream<Uint8Array>, userId: string): Promise<{ token: string; size: number }> {
  const ext = path.extname(name).toLowerCase();
  if (!ALLOWED[ext]) throw new Error(`نوع الملف غير مسموح: ${name}`);
  const key = `${TMP}/${randomUUID()}${ext}`;
  const full = path.join(uploadRoot(), key);
  await mkdir(path.dirname(full), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), createWriteStream(full));
  } catch (e) {
    await unlink(full).catch(() => {});
    throw e;
  }
  const size = (await stat(full)).size;
  if (!size) { await unlink(full).catch(() => {}); throw new Error("الملف فاضي"); }
  const claim: UploadClaim = { k: key, n: path.basename(name).slice(0, 200), m: ALLOWED[ext], s: size, u: userId, t: Date.now() };
  const body64 = Buffer.from(JSON.stringify(claim)).toString("base64url");
  return { token: `${body64}.${sign(body64)}`, size };
}

function readToken(token: string, userId: string): UploadClaim | null {
  const [b, sig] = String(token).split(".");
  if (!b || !sig) return null;
  const want = Buffer.from(sign(b)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(b, "base64url").toString()) as UploadClaim;
    if (c.u !== userId || Date.now() - c.t > TOKEN_TTL_MS || !c.k.startsWith(`${TMP}/`)) return null;
    return c;
  } catch { return null; }
}

// الإيصالات اللي جاية مع الفورم ← الملفات بتتنقل من tmp لمكانها النهائي
export async function claimUploads(form: FormData, userId: string, field = "uploaded") {
  const tokens = form.getAll(field).map(String).filter(Boolean);
  const claims: UploadClaim[] = [];
  for (const t of tokens) {
    const c = readToken(t, userId);
    if (!c) return { error: "رفع الملفات انتهت صلاحيته أو مش سليم — اختار الملفات تاني" } as const;
    if (!claims.some((x) => x.k === c.k)) claims.push(c);
  }
  const saved: { storageKey: string; fileName: string; mimeType: string; size: bigint }[] = [];
  for (const c of claims) {
    const d = new Date();
    const key = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${path.basename(c.k)}`;
    const dest = path.join(uploadRoot(), key);
    await mkdir(path.dirname(dest), { recursive: true });
    try { await rename(safePath(c.k), dest); }
    catch { return { error: `الملف ${c.n} مش موجود على السيرفر — ارفعه تاني` } as const; }
    saved.push({ storageKey: key, fileName: c.n, mimeType: c.m, size: BigInt(c.s) });
  }
  return { saved } as const;
}

// الملفات اللي اترفعت والفورم ماتبعتش (أقدم من يوم) بتتمسح
export async function cleanupTmpUploads() {
  const dir = path.join(uploadRoot(), TMP);
  const names = await readdir(dir).catch(() => [] as string[]);
  const old = Date.now() - TOKEN_TTL_MS - 3600_000;
  for (const n of names) {
    const f = path.join(dir, n);
    const st = await stat(f).catch(() => null);
    if (st && st.mtimeMs < old) await unlink(f).catch(() => {});
  }
}

export async function storedFileSize(key: string) {
  return (await stat(safePath(key))).size;
}
export function storedFileStream(key: string, range?: { start: number; end: number }) {
  return Readable.toWeb(createReadStream(safePath(key), range)) as ReadableStream<Uint8Array>;
}

function safePath(key: string) {
  const root = uploadRoot();
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("invalid key");
  return full;
}

export async function readStoredFile(key: string) {
  return readFile(safePath(key));
}

export async function removeStoredFile(key: string) {
  await unlink(safePath(key)).catch(() => {});
}

// مرفقات الفورم: الإيصالات (الرفع المباشر) + أي ملف جاي جوه الفورم نفسه (الطريقة القديمة)
export async function collectAttachments(form: FormData, userId: string) {
  const files = pickFiles(form);
  const err = validateFiles(files);
  if (err) return { error: err } as const;
  const claimed = await claimUploads(form, userId);
  if ("error" in claimed) return { error: claimed.error } as const;
  const direct = await Promise.all(files.map(saveFile));
  return { saved: [...claimed.saved, ...direct] } as const;
}
