import Link from "next/link";
import { redirect } from "next/navigation";
import { SetupNeeded } from "@/components/setup-needed";
import {
  canRequestWorkOrder,
  defaultHomePathForUser,
  formatDisplayUsername,
  getUserCapabilities,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import {
  dailyInventoryBackHref,
  defaultDepartmentForUsername,
  MY_MATERIAL_REQUESTS_HREF,
} from "@/lib/engineering/model";
import { getEngAccess } from "@/lib/engineering/queries";
import { todayISO } from "@/lib/format-date";
import { BackToDailyInventory } from "../../parts";
import { DeptMrForm } from "./mr-form";

export const metadata = { title: "Buat Material Request (MR)" };

export default async function NewMaterialRequestPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  if (isReadOnlyUser(me.username) || !canRequestWorkOrder(me.username)) {
    redirect(defaultHomePathForUser(me.username));
  }
  const access = await getEngAccess(me);
  if (!access.schemaReady) {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
        Formulir Material Request belum siap digunakan. Hubungi admin bila pesan ini masih muncul.
      </p>
    );
  }

  const backHref = dailyInventoryBackHref(access.canView);
  const caps = getUserCapabilities(me.username);

  return (
    <div className="w-full max-w-5xl space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <BackToDailyInventory href={backHref} />
          <Link
            href={MY_MATERIAL_REQUESTS_HREF}
            className="inline-flex min-h-11 items-center rounded-md px-1 text-sm font-semibold text-navy-600 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
          >
            Riwayat MR
          </Link>
        </div>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">Buat Material Request (MR)</h1>
        <p className="mt-1 text-base text-navy-600">
          Ajukan kebutuhan barang departemen Anda. Nomor MR dibuat otomatis saat disimpan dan langsung siap dicetak A4.
        </p>
      </div>
      <DeptMrForm
        today={todayISO()}
        defaultDepartment={defaultDepartmentForUsername(me.username)}
        defaultRequestedBy={formatDisplayUsername(me.username)}
        backHref={backHref}
        canSearchVhpMaster={caps.canAccessDailyInventory}
      />
    </div>
  );
}
