import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CheckCircle2, Plus, Printer } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import { PillLink } from "@/components/skeuo/ui";
import {
  canManageDeptMaterialRequest,
  canViewAllMaterialRequests,
  getUserCapabilities,
  isDashboardOnlyUser,
  isStrictDataSheetsOnlyUser,
  woPeerUsernames,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { dailyInventoryBackHref, NEW_MATERIAL_REQUEST_HREF } from "@/lib/engineering/model";
import { getEngAccess, listMaterialRequests } from "@/lib/engineering/queries";
import { BackToDailyInventory } from "../parts";
import { MrList } from "./mr-list";

export const metadata = { title: "Riwayat MR" };

/**
 * Riwayat Material Request (MR):
 * - Pemantau penuh (trian, awi, gm, hera, demon, farras, dan tim Engineering): seluruh MR lintas departemen.
 * - Staf departemen: MR buatan sendiri serta rekan satu divisi yang sama.
 * - Akun Marketing (fadil) dan Direksi (owner/direksi) tidak memiliki akses.
 */
export default async function MaterialRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ tersimpan?: string; id?: string }>;
}) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  if (isDashboardOnlyUser(me.username)) redirect("/");
  if (isStrictDataSheetsOnlyUser(me.username)) redirect("/data-sheets");

  const caps = getUserCapabilities(me.username);
  const access = await getEngAccess(me);
  if (!access.schemaReady) {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
        Daftar Material Request belum siap ditampilkan. Hubungi admin bila pesan ini masih muncul.
      </p>
    );
  }

  const canViewAll = access.isAdmin || access.canView || canViewAllMaterialRequests(me.username);
  if (!caps.canRequestWo && !canViewAll) notFound();

  const showCreateButton = !caps.isReadOnly && caps.canRequestWo;
  const canManageDeptMr = !caps.isReadOnly && !caps.dashboardOnly && (access.isAdmin || canManageDeptMaterialRequest(me.username));
  const peers = woPeerUsernames(me.username);
  const isSharedDivision = !canViewAll && peers.length > 1;
  const showCreator = canViewAll || isSharedDivision;

  const [{ tersimpan, id: savedIdParam }, result] = await Promise.all([
    searchParams,
    listMaterialRequests(me.propertyId, me.username, canViewAll),
  ]);

  const savedItem = tersimpan
    ? result.items.find((item) => item.number === tersimpan || (savedIdParam ? item.id === savedIdParam : false))
    : undefined;
  const savedPrintId = savedItem?.id ?? savedIdParam ?? null;

  const subtitle = canViewAll
    ? "Seluruh Material Request dari semua departemen maupun yang terhubung ke Work Order dan RAB."
    : isSharedDivision
      ? "Material Request yang dibuat oleh divisi Anda. Rekan satu divisi dapat saling mengecek dan mencetak ulang."
      : "Material Request yang Anda buat beserta tautan cetak A4.";

  const emptyText = canViewAll
    ? "Belum ada Material Request yang tercatat dari departemen mana pun."
    : isSharedDivision
      ? "Belum ada Material Request yang dibuat di divisi Anda."
      : "Belum ada Material Request yang Anda buat.";

  return (
    <div className="w-full max-w-5xl space-y-5">
      <BackToDailyInventory href={dailyInventoryBackHref(access.canView)} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-navy-900 md:text-4xl">
            {canViewAll ? "Riwayat Semua MR" : "Riwayat MR"}
          </h1>
          <p className="mt-1 text-base text-navy-600">{subtitle}</p>
        </div>
        {showCreateButton && (
          <PillLink href={NEW_MATERIAL_REQUEST_HREF} icon={Plus}>
            Buat MR
          </PillLink>
        )}
      </div>

      {tersimpan && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-base font-medium text-emerald-900"
        >
          <p className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <span>MR {tersimpan} berhasil dibuat dan siap dicetak.</span>
          </p>
          {savedPrintId && (
            <Link
              href={`/cetak/engineering/mr/${savedPrintId}`}
              target="_blank"
              className="skeuo-pill-dark inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold hover:brightness-110"
            >
              <Printer className="h-4 w-4" aria-hidden />
              Cetak A4
            </Link>
          )}
        </div>
      )}

      {result.schemaPending && (
        <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Pembaruan fitur MR semua departemen sedang disiapkan. Daftar MR yang terhubung ke Work Order tetap ditampilkan di bawah ini.
        </p>
      )}

      <MrList
        items={result.items}
        showCreator={showCreator}
        canViewJobDetail={access.canView}
        canManageDeptMr={canManageDeptMr}
        highlightNumber={tersimpan ?? null}
        emptyText={emptyText}
      />
    </div>
  );
}
