import "server-only";
import { prisma } from "./prisma";
import type { SessionUser } from "./auth";
import { isManager } from "./access";
import { DONATION_SOURCE_CODES, DONATION_TARGET_CODES } from "./workflow";

// فرق المصدر اللي المستخدم يقدر يعمل تذكرة تبرع باسمها (المدير: كلها)
export async function donationSourcesFor(u: SessionUser) {
  const teams = await prisma.team.findMany({ where: { code: { in: DONATION_SOURCE_CODES }, isActive: true }, orderBy: { name: "asc" } });
  return isManager(u) ? teams : teams.filter((t) => u.teamIds.includes(t.id));
}

export async function donationTargets() {
  const teams = await prisma.team.findMany({ where: { code: { in: DONATION_TARGET_CODES }, isActive: true } });
  return DONATION_TARGET_CODES.map((c) => teams.find((t) => t.code === c)).filter((t): t is NonNullable<typeof t> => !!t);
}
