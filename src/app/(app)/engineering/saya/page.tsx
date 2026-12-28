import { notFound, redirect } from "next/navigation";
import { CheckCircle2, Plus } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import { PillLink } from "@/components/skeuo/ui";
import {
  canViewAllWorkOrders,
  isDashboardOnlyUser,
  isReadOnlyUser,
  isStrictDataSheetsOnlyUser,
  woPeerUsernames,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { todayISO } from "@/lib/format-date";
import { DAILY_INVENTORY_HREF, isOverdue, NEW_WORK_ORDER_HREF } from "@/lib/engineering/model";
import { getEngAccess, listAllWorkOrders, listMyWorkOrders } from "@/lib/engineering/queries";
import { BackToDailyInventory } from "../parts";
import { SayaWoList } from "./saya-wo-list";

export const metadata = { title: "Riwayat WO" };

/**
 * Riwayat WO:
 * - Peminta divisi: WO buatan sendiri serta rekan 1 divisi yang sama (keputusan pemilik 14 Des 2026).
 * - Engineering (farhan/devita): WO buatan tim Engineering (seluruh WO/RAB juga tetap tampil di tab Engineering -> Pekerjaan).
 * - Pak Trian, GM, dan developer admin: seluruh WO lintas departemen (GM baca-saja tanpa tombol Buat WO).
 */
export default async function MyWorkOrdersPage({ searchParams }: { searchParams: Promise<{ tersimpan?: string }> }) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  if (isDashboardOnlyUser(me.username)) redirect("/");
  if (isStrictDataSheetsOnlyUser(me.username)) redirect("/data-sheets");
  const readOnly = isReadOnlyUser(me.username);
  const access = await getEngAccess(me);
  if (!access.schemaReady) {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
        Daftar Work Order belum siap ditampilkan. Hubungi admin bila pesan ini masih muncul.
      </p>
    );
  }
  const canViewAll = access.canView && (access.isAdmin || canViewAllWorkOrders(me.username));
  if (!access.canCreateWo && !canViewAll) notFound();

  const peers = woPeerUsernames(me.username);
  const isSharedDivision = !canViewAll && peers.length > 1;
  const showCreatorColumn = canViewAll || isSharedDivision;
  const showCreateButton = !readOnly && access.canCreateWo;

  const [{ tersimpan }, jobs] = await Promise.all([
    searchParams,
    canViewAll ? listAllWorkOrders(me.propertyId) : listMyWorkOrders(me.propertyId, me.username),
  ]);
  const saved = tersimpan ? jobs.find((j) => j.id === tersimpan) : undefined;
  const today = todayISO();

  const overdueCount = jobs.filter((j) => isOverdue(j, today)).length;
  const urgentActiveCount = jobs.filter((j) => j.classification === "urgent" && j.status !== "selesai").length;

  const subtitle = canViewAll
    ? "Semua Work Order dari seluruh departemen beserta status pengerjaannya di Engineering."
    : isSharedDivision
      ? "Work Order yang dikirim oleh divisi Anda ke Engineering. Rekan satu divisi bisa saling memantau progresnya."
      : "Work Order yang Anda kirim ke Engineering. Statusnya berubah saat Engineering mengerjakannya.";
  const emptyText = canViewAll
    ? "Belum ada Work Order yang masuk dari departemen mana pun."
    : isSharedDivision
      ? "Belum ada WO yang dibuat di divisi Anda."
      : "Belum ada WO yang Anda buat.";

  return (
    <div className="w-full max-w-5xl space-y-5">
      <BackToDailyInventory href={DAILY_INVENTORY_HREF} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">
              {canViewAll ? "Riwayat Semua WO" : "Riwayat WO"}
            </h1>
            {canViewAll && overdueCount > 0 && (
              <span className="inline-flex h-7 items-center rounded-full bg-ember-50 px-3 text-xs font-bold tabular-nums text-ember-700">
                {overdueCount} terlambat
              </span>
            )}
            {canViewAll && urgentActiveCount > 0 && (
              <span className="inline-flex h-7 items-center rounded-full bg-amber-100 px-3 text-xs font-bold tabular-nums text-amber-900">
                {urgentActiveCount} urgent
              </span>
            )}
          </div>
          <p className="mt-1 text-base text-navy-600">{subtitle}</p>
        </div>
        {showCreateButton && (
          <PillLink href={NEW_WORK_ORDER_HREF} icon={Plus}>
            Buat WO
          </PillLink>
        )}
      </div>

      {saved && (
        <p role="status" className="flex items-start gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-base font-medium text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          WO {saved.number} sudah terkirim ke Engineering.
        </p>
      )}

      <SayaWoList
        jobs={jobs}
        today={today}
        showCreatorColumn={showCreatorColumn}
        savedId={saved?.id ?? null}
        emptyText={emptyText}
        ariaLabel={canViewAll ? "Daftar semua WO" : "Daftar WO Anda"}
      />
    </div>
  );
}
