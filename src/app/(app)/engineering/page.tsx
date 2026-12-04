import { notFound } from "next/navigation";
import { ClipboardList, Plus } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import { PillLink } from "@/components/skeuo/ui";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { todayISO } from "@/lib/format-date";
import { getEngAccess, listJobs } from "@/lib/engineering/queries";
import { JobList } from "./job-list";

export const metadata = { title: "Engineering" };

export default async function EngineeringPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  const access = await getEngAccess(me);

  if (!access.schemaReady) {
    return (
      <div className="w-full space-y-5">
        <h1 className="text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">Engineering</h1>
        <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
          Tabel Engineering belum terpasang di database. Pasang migrasi 0098_engineering_work_orders.sql terlebih dahulu.
        </p>
      </div>
    );
  }
  if (!access.canView) notFound();

  const jobs = await listJobs(me.propertyId);
  const today = todayISO();

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        {/* Tanpa paragraf penjelasan: pemilik meminta judul saja di Daily Inventory (3 Des 2026). */}
        <h1 className="text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">Engineering</h1>
        <div className="flex flex-wrap gap-2.5">
          {access.canCreateWo && (
            <PillLink href="/engineering/baru?jenis=wo" icon={Plus}>
              Buat WO
            </PillLink>
          )}
          {access.canEngineer && (
            <PillLink href="/engineering/baru?jenis=rab" tone="light" icon={ClipboardList}>
              Buat RAB
            </PillLink>
          )}
        </div>
      </div>

      <JobList jobs={jobs} today={today} />
    </div>
  );
}
