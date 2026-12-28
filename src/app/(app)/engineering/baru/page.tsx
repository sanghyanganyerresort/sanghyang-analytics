import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SetupNeeded } from "@/components/setup-needed";
import { formatDisplayUsername, isDashboardOnlyUser, isStrictDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { todayISO } from "@/lib/format-date";
import { dailyInventoryBackHref, defaultDepartmentForUsername, MY_WORK_ORDERS_HREF } from "@/lib/engineering/model";
import { getEngAccess } from "@/lib/engineering/queries";
import { BackToDailyInventory } from "../parts";
import { RabForm } from "./rab-form";
import { WoForm } from "./wo-form";

export const metadata = { title: "Buat dokumen Engineering" };

export default async function NewEngineeringDocPage({ searchParams }: { searchParams: Promise<{ jenis?: string }> }) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  if (isDashboardOnlyUser(me.username)) redirect("/");
  if (isStrictDataSheetsOnlyUser(me.username)) redirect("/data-sheets");
  const { jenis } = await searchParams;
  const kind = jenis === "rab" ? "rab" : "wo";
  const access = await getEngAccess(me);
  if (kind === "wo" ? !access.canCreateWo : !access.canEngineer) notFound();
  // Peminta tanpa hak lihat Engineering tidak bisa membuka tab Engineering, jadi kembalinya ke Daily Inventory.
  const backHref = dailyInventoryBackHref(access.canView);

  return (
    <div className="w-full max-w-5xl space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <BackToDailyInventory href={backHref} />
          {kind === "wo" && (
            <Link
              href={MY_WORK_ORDERS_HREF}
              className="inline-flex min-h-11 items-center rounded-md px-1 text-sm font-semibold text-navy-600 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
            >
              Riwayat WO
            </Link>
          )}
        </div>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">{kind === "wo" ? "Buat Work Order" : "Buat RAB"}</h1>
        <p className="mt-1 text-base text-navy-600">Nomor dibuat otomatis saat disimpan.</p>
      </div>
      {kind === "wo" ? (
        <WoForm
          today={todayISO()}
          canView={access.canView}
          backHref={backHref}
          defaultDepartment={defaultDepartmentForUsername(me.username)}
          defaultRequestedBy={formatDisplayUsername(me.username)}
        />
      ) : (
        <RabForm today={todayISO()} />
      )}
    </div>
  );
}
