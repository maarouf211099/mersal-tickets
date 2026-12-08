import "server-only";
import { timingSafeEqual } from "node:crypto";

// الربط مع سيستم الحالات: سر مشترك CASES_WEBHOOK_SECRET في هيدر x-integration-secret
export function integrationEnabled() {
  return !!process.env.CASES_WEBHOOK_SECRET;
}
export function integrationAuthorized(req: Request): boolean {
  const secret = process.env.CASES_WEBHOOK_SECRET?.trim() ?? "";
  const got = req.headers.get("x-integration-secret")?.trim() ?? "";
  if (secret.length < 16 || !got) return false;
  const a = Buffer.from(secret), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}
