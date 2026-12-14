import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CheckCircle2, Plus } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import { PillLink } from "@/components/skeuo/ui";
import {
  canViewAllWorkOrders,
  formatDisplayUsername,
  isDashboardOnlyUser,
  isReadOnlyUser,
  woPeerUsernames,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { formatDateTimeWIB, todayISO } from "@/lib/format-date";
import { DAILY_INVENTORY_HREF, departmentLabel, dueText, isOverdue, NEW_WORK_ORDER_HREF, requesterStatusLabel, stepPosition } from "@/lib/engineering/model";
import { getEngAccess, listAllWorkOrders, listMyWorkOrders } from "@/lib/engineering/queries";
import { cn } from "@/lib/utils";
import { BackToDailyInventory, UrgentTag } from "../parts";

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
  const readOnly = isReadOnlyUser(me.username);
  const access = await getEngAccess(me);
  if (!access.schemaReady) {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
        Tabel Engineering belum terpasang di database.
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
          <h1 className="text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">Riwayat WO</h1>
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

      <section className="skeuo-card p-4 md:p-5" aria-label={canViewAll ? "Daftar semua WO" : "Daftar WO Anda"}>
        {jobs.length === 0 ? (
          <p className="text-base text-navy-600">{emptyText}</p>
        ) : (
          <>
          {/* Ponsel: satu kartu per WO, seluruh kartu bisa disentuh untuk membuka detailnya. */}
          <ul data-wo-cards className="space-y-3 sm:hidden">
            {jobs.map((j) => {
              const pos = stepPosition(j.kind, j.status);
              const late = isOverdue(j, today);
              return (
                <li key={j.id}>
                  <Link
                    href={`/engineering/${j.id}`}
                    className={cn(
                      "block rounded-xl border border-cream-200 bg-white p-4 hover:bg-cream-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300",
                      j.id === saved?.id && "border-emerald-300 bg-emerald-50/60",
                    )}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums text-navy-600">{j.number}</span>
                      {j.classification === "urgent" && <UrgentTag />}
                    </span>
                    <span className="mt-1 block text-base font-semibold text-navy-900">{j.title}</span>
                    <span className="block text-sm text-navy-500">
                      {departmentLabel(j.department, j.department_other)} · {j.location}
                    </span>
                    {showCreatorColumn && (
                      <span className="block text-sm text-navy-600">Dibuat oleh {formatDisplayUsername(j.created_by)}</span>
                    )}
                    <span className="mt-2 block text-sm font-semibold text-navy-800">{`Langkah ${pos.index} dari ${pos.total} · ${requesterStatusLabel(j.kind, j.status)}`}</span>
                    <span className="mt-1 block text-sm text-navy-600">Masuk {formatDateTimeWIB(j.created_at)}</span>
                    <span className={cn("block text-sm", late ? "font-bold text-ember-700" : "text-navy-600")}>Batas selesai {dueText(j, today)}</span>
                    <span className="block text-sm text-navy-600">Tgl Terima {j.received_at ? formatDateTimeWIB(j.received_at) : "Belum diterima"}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <div data-wo-table className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[880px] text-left text-sm">
              <thead className="bg-cream-100 text-xs font-semibold text-navy-600">
                <tr>
                  <th className="px-3 py-2">No. WO</th>
                  <th className="px-3 py-2">Masuk</th>
                  <th className="px-3 py-2">Departemen</th>
                  {showCreatorColumn && <th className="px-3 py-2">Pembuat</th>}
                  <th className="px-3 py-2">Masalah</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Batas selesai</th>
                  <th className="px-3 py-2">Tgl Terima</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {jobs.map((j) => {
                  const pos = stepPosition(j.kind, j.status);
                  const late = isOverdue(j, today);
                  return (
                    <tr key={j.id} className={cn("align-top text-navy-800", j.id === saved?.id && "bg-emerald-50/60")}>
                      <td className="whitespace-nowrap px-3 py-2.5 font-semibold tabular-nums text-navy-900">
                        <Link href={`/engineering/${j.id}`} className="underline underline-offset-4 hover:text-navy-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300">
                          {j.number}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">{formatDateTimeWIB(j.created_at)}</td>
                      <td className="px-3 py-2.5">{departmentLabel(j.department, j.department_other)}</td>
                      {showCreatorColumn && (
                        <td className="whitespace-nowrap px-3 py-2.5 text-navy-700">{formatDisplayUsername(j.created_by)}</td>
                      )}
                      <td className="px-3 py-2.5">
                        {j.classification === "urgent" && (
                          <span className="mr-1.5">
                            <UrgentTag />
                          </span>
                        )}
                        <Link href={`/engineering/${j.id}`} className="font-semibold text-navy-900 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300">
                          {j.title}
                        </Link>
                        <span className="block text-xs text-navy-500">{j.location}</span>
                      </td>
                      <td className="px-3 py-2.5">{`Langkah ${pos.index} dari ${pos.total} · ${requesterStatusLabel(j.kind, j.status)}`}</td>
                      <td className={cn("whitespace-nowrap px-3 py-2.5", late && "font-bold text-ember-700")}>{dueText(j, today)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">{j.received_at ? formatDateTimeWIB(j.received_at) : "Belum diterima"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
    </div>
  );
}
