import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { donationSourcesFor, donationTargets } from "@/lib/donations";
import { PageHeader } from "@/components/ui/page-header";
import { DonationForm } from "@/components/donations/donation-form";

export const dynamic = "force-dynamic";

export default async function NewDonationPage() {
  const s = await auth();
  if (!s) redirect("/login");
  const [sources, targets] = await Promise.all([donationSourcesFor(s.user), donationTargets()]);
  if (!sources.length || s.user.role === "viewer") redirect("/donations");
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader icon="🎁" title="تبرع عيني جديد" subtitle="بيانات المتبرع والتبرع، والفريق اللي هيستلم التذكرة" />
      <DonationForm mode="create"
        sources={sources.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
        targets={targets.map((t) => ({ id: t.id, name: t.name, color: t.color }))} />
    </div>
  );
}
