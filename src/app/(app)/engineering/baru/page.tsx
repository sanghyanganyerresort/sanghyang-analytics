import Link from "next/link";
import { notFound } from "next/navigation";
import { SetupNeeded } from "@/components/setup-needed";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { todayISO } from "@/lib/format-date";
import { ENGINEERING_JOBS_HREF } from "@/lib/engineering/model";
import { getEngAccess } from "@/lib/engineering/queries";
import { RabForm } from "./rab-form";
import { WoForm } from "./wo-form";

export const metadata = { title: "Buat dokumen Engineering" };

export default async function NewEngineeringDocPage({ searchParams }: { searchParams: Promise<{ jenis?: string }> }) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  const { jenis } = await searchParams;
  const kind = jenis === "rab" ? "rab" : "wo";
  const access = await getEngAccess(me);
  if (kind === "wo" ? !access.canCreateWo : !access.canEngineer) notFound();

  return (
    <div className="w-full max-w-5xl space-y-5">
      <div>
        <Link href={ENGINEERING_JOBS_HREF} className="text-sm font-semibold text-navy-600 underline-offset-4 hover:underline">
          Kembali ke daftar pekerjaan
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">{kind === "wo" ? "Buat Work Order" : "Buat RAB"}</h1>
        <p className="mt-1 text-base text-navy-600">Nomor dibuat otomatis saat disimpan.</p>
      </div>
      {kind === "wo" ? <WoForm today={todayISO()} /> : <RabForm today={todayISO()} />}
    </div>
  );
}
