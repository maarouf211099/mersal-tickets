import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isDonationUser } from "@/lib/access";
import { PageHeader } from "@/components/ui/page-header";
import { DonationForm } from "@/components/donations/donation-form";

export const dynamic = "force-dynamic";

export default async function EditDonationPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await auth();
  if (!s) redirect("/login");
  if (!isDonationUser(s.user)) notFound();
  const { id } = await params;
  const t = await prisma.ticket.findUnique({ where: { id }, include: { donation: true } });
  if (!t || t.type !== "donation" || !t.donation) notFound();
  if (t.status !== "pending") redirect(`/tickets/${id}`);
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader icon="✏️" title="تعديل بيانات التبرع" subtitle={t.ticketNumber} />
      <DonationForm mode="edit" ticketId={t.id} initial={{
        donorName: t.beneficiaryName, phone: t.phone1, whatsapp: t.donation.whatsapp ?? "",
        donationType: t.donation.donationType, directedTo: t.donation.directedTo, donorType: t.donation.donorType, notes: t.description ?? "",
      }} />
    </div>
  );
}
