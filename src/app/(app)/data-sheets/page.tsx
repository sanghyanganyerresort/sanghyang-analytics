import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import {
  canPullDataSheets,
  canTriggerUnifiedSync,
  getUserCapabilities,
  outgoingNotificationStoresForUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { SetupNeeded } from "@/components/setup-needed";
import { formatDateTimeID, todayISO } from "@/lib/format-date";
import {
  getDmlLines,
  getDmlSheets,
  getDmlVhpPurchasesForWindow,
  getDmlWebMeta,
  getHkItems,
  getHkMovements,
  getOutgoingDay1To8DiscrepanciesForProperty,
  getSheetAuditLogs,
  getStoreTransfers,
  getStoreWebMeta,
  getSyncStates,
  type DmlLineRow,
  type DmlVhpWindowData,
  type DmlWebMeta,
  type HkItemRow,
  type HkMovementRow,
  type SheetAuditLogsResult,
  type StoreTransferRow,
  type StoreTransfersResult,
  type StoreWebMeta,
  type SyncState,
} from "@/lib/sheets/queries";
import {
  computeDmlLateTrackingWindow,
  computeDmlVhpWindow,
  filterActiveGoogleSheetDml,
  filterLateVhpRowsForDmlLines,
} from "@/lib/sheets/dml-vhp-compare";
import { isOutletStore, SHEET_SOURCES, type StockStore } from "@/lib/sheets/source";
import { sheetPullSources } from "@/lib/sheets/sync";
import { MAIN_STORE_PARTS, mainStorePart } from "@/lib/sheets/main-store-parts";
import { stockCategoriesPresent, stockCategory } from "@/lib/sheets/stock-category";
import { outletDestinationShares } from "@/lib/sheets/outlet-sheets";
import { storeDestinationShares } from "@/lib/sheets/store-sheets";
import { SyncButton } from "./sync-button";
import { OutgoingDiscrepancyBell } from "./outgoing-discrepancy-bell";
import { AutoOpenWebMonths } from "./auto-open-web-months";
import { SheetsDashboardTabs, type LocationUsageGroup, type StoreTab } from "./sheets-dashboard-tabs";
import { TopBarActions } from "@/components/topbar-actions";
import { hkLocationShares } from "@/lib/dashboard/dashboard-calc";
import { chooseHkMonth, hkMonths } from "@/lib/sheets/hk-months";
import { findStoresNeedingAutoOpen, isWebStockStore, type WebStockStore } from "@/lib/sheets/hk-web-input";
import { jobNumberFromNote } from "@/lib/engineering/model";
import { getEngAccess, listJobs } from "@/lib/engineering/queries";
import { getHkVhpRoomBreakdownForMonth } from "@/lib/sheets/hk-vhp-room-breakdown";
import { getVhpPosDailyAuditSummary } from "@/lib/sheets/vhp-master-queries";
import { isManualBreakfastOrBanquetMenu, isVhpPosAutoPostOutEnabled } from "@/lib/vhp-cloud/recipe-cogs";
import type { EngineeringJobsData } from "./engineering-jobs";

/** Menghitung jumlah menu unik yang belum memiliki COGS (`missing_recipe` atau `zero_cost_recipe`) bulan aktif untuk lencana tombol CHECK COGS. */
async function loadActiveMonthMissingCogsCount(
  propertyId: string,
  todayIso: string,
): Promise<number> {
  try {
    const monthStart = `${todayIso.slice(0, 7)}-01`;
    const audit = await getVhpPosDailyAuditSummary(propertyId, {
      dateFrom: monthStart,
      dateTo: todayIso,
    });
    if (!audit.schemaReady || audit.rows.length === 0) return 0;
    const uniqueMenus = new Set<string>();
    for (const row of audit.rows) {
      if (row.cost_status === "missing_recipe" || row.cost_status === "zero_cost_recipe") {
        if (isManualBreakfastOrBanquetMenu(row.item_name)) continue;
        uniqueMenus.add(`${row.dept_no}:${row.art_no}`);
      }
    }
    return uniqueMenus.size;
  } catch (err) {
    // Fail-open agar halaman /data-sheets tetap terbuka walau lencana CHECK COGS gagal dihitung sementara.
    console.error("[data-sheets] Gagal menghitung lencana CHECK COGS:", err instanceof Error ? err.message : String(err));
    return 0;
  }
}

/** WO/RAB list for the Engineering tab, only for accounts given Engineering access (owner, 7 Dec 2026). */
async function loadEngineeringJobs(
  me: { username: string; role: string; propertyId: string | null },
  propertyId: string,
  today: string,
): Promise<EngineeringJobsData | undefined> {
  try {
    const access = await getEngAccess(me);
    if (!access.schemaReady) return access.isAdmin ? { state: "missing" } : undefined;
    if (!access.canView) return undefined;
    const jobs = await listJobs(propertyId);
    return { state: "ready", jobs, today, canCreateWo: access.canCreateWo, canEngineer: access.canEngineer };
  } catch (err) {
    // A WO/RAB read failure must not take down the stock tabs; the Pekerjaan view shows the message instead.
    return { state: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Daily Inventory sections after HK, in the owner's order (3 Dec 2026). SG Food and SG Beverage share
 * one "SG" tab. The gudang LH beverage store is left out of this page at the owner's request (Bar and
 * DBC cover it); it is still pulled because the dashboard counts it.
 */
const STORE_TABS: { store: StockStore; label: string; title: string; sheetName: string; group?: { id: string; label: string } }[] = [
  { store: "main", label: "General Store (Main)", title: "General Store (Main Store)", sheetName: "Google Sheets Main Store" },
  { store: "kitchen", label: "Main Kitchen", title: "Main Kitchen Storage", sheetName: "Google Sheets F&B (Main Kitchen)" },
  { store: "sg_food", label: "Food", title: "Sunset Grill Food", sheetName: "Google Sheets F&B (Sunset Grill Food)", group: { id: "sg", label: "Sunset Grill" } },
  { store: "sg_bev", label: "Beverage", title: "Sunset Grill Beverage", sheetName: "Google Sheets F&B (Sunset Grill Beverage)", group: { id: "sg", label: "Sunset Grill" } },
  { store: "bar", label: "d'Bar Store", title: "d'Bar Store", sheetName: "Google Sheets Beverages, tab dbar" },
  { store: "dbc", label: "Dragon Beach Club (DBC)", title: "Dragon Beach Club (DBC)", sheetName: "Google Sheets Beverages, tab DBC" },
  { store: "bistro", label: "d'Bistro", title: "d'Bistro Resto", sheetName: "Google Sheets F&B (d'Bistro)" },
  { store: "eng", label: "Engineering Store", title: "Engineering Store", sheetName: "Google Sheets Engineering" },
  // Only in the owner's stock PDFs (8 Dec 2026); no Google Sheet behind them.
  { store: "security", label: "Security", title: "Security", sheetName: "PDF stok pemilik" },
  { store: "spa", label: "Spa", title: "Spa", sheetName: "PDF stok pemilik" },
  { store: "banquet", label: "Banquet Store", title: "Banquet Store", sheetName: "PDF stok pemilik" },
  { store: "laundry", label: "Laundry Store", title: "Laundry Store", sheetName: "PDF stok pemilik" },
  { store: "hrd", label: "HRD", title: "HRD", sheetName: "PDF stok pemilik" },
  { store: "souvenir", label: "Souvenir Shop", title: "Souvenir Shop", sheetName: "PDF stok pemilik" },
  { store: "sport", label: "Sport & Recreation", title: "Sport & Recreation", sheetName: "PDF stok pemilik" },
  { store: "admin", label: "Admin & General", title: "Admin & General", sheetName: "PDF stok pemilik" },
  { store: "sales", label: "Sales & Marketing", title: "Sales & Marketing", sheetName: "PDF stok pemilik" },
  { store: "front_office", label: "Front Office", title: "Front Office", sheetName: "PDF stok pemilik" },
];

const EMPTY_STORE_WEB_META: StoreWebMeta = {
  schemaReady: true,
  monthModes: {},
  monthUpdatedAt: {},
  itemVersions: {},
  lockedItems: {},
  lockedPrices: {},
  movementNotes: {},
};

const EMPTY_DML_WEB_META: DmlWebMeta = {
  schemaReady: true,
  sheetModes: {},
  sheetUpdatedAt: {},
  lineVersions: {},
};

const EMPTY_AUDIT_LOGS: SheetAuditLogsResult = {
  schemaReady: true,
  logs: [],
  totalCount: 0,
};

const EMPTY_STORE_TRANSFERS: StoreTransfersResult = {
  schemaReady: true,
  transfers: [],
};

// "Tarik Data Sekarang" runs the full pull inside this route (~10–20 s).
export const maxDuration = 300;

function StatusCard({ label, state, configured }: { label: string; state: SyncState | undefined; configured: boolean }) {
  const icon = !configured ? (
    <CircleDashed className="h-5 w-5 text-slate-400" />
  ) : !state ? (
    <CircleDashed className="h-5 w-5 text-slate-400" />
  ) : state.status === "error" ? (
    <XCircle className="h-5 w-5 text-rose-600" />
  ) : state.warnings.length > 0 ? (
    <AlertTriangle className="h-5 w-5 text-amber-600" />
  ) : (
    <CheckCircle2 className="h-5 w-5 text-emerald-700" />
  );

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="text-lg font-bold text-slate-900">{label}</h2>
      </div>
      {!configured ? (
        <p className="mt-2 text-base text-slate-600">Sumber data belum terhubung. Hubungi pengelola sistem.</p>
      ) : !state ? (
        <p className="mt-2 text-base text-slate-600">Belum pernah ditarik.</p>
      ) : (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-500">Dicek</dt>
          <dd className="text-slate-800">{formatDateTimeID(state.last_checked_at)}</dd>
          <dt className="text-slate-500">Isi sheet berubah</dt>
          <dd className="text-slate-800">{state.last_changed_at ? formatDateTimeID(state.last_changed_at) : "-"}</dd>
          {state.status === "error" && (
            <>
              <dt className="text-rose-700">Galat</dt>
              <dd className="text-rose-700">{state.error}</dd>
            </>
          )}
          {state.warnings.length > 0 && (
            <>
              <dt className="text-amber-700">Peringatan</dt>
              <dd className="text-amber-800">{state.warnings.length} (catatan sheet)</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

interface LocationGroupAcc {
  label: string;
  value: number;
  entries: number;
  unpriced: number;
  itemMap: Map<
    string,
    {
      code: string;
      name: string;
      unit: string | null;
      qty: number;
      averagePrice: number | null;
      cost: number | null;
      jobs: Set<string>;
    }
  >;
}

/** Out × average price per "Digunakan (Di mana)" entry; hierarchical breakdown by item. */
function usageByLocation(
  items: HkItemRow[],
  movements: HkMovementRow[],
  shares: (raw: string | null) => { key: string; label: string; share: number }[] = hkLocationShares,
  jobOf: (m: HkMovementRow) => string | null = () => null,
): LocationUsageGroup[] {
  const itemLookup = new Map(items.map((i) => [i.item_code, i]));
  const groups = new Map<string, LocationGroupAcc>();

  for (const m of movements) {
    if (!m.qty_out) continue;
    // Transfer antar-divisi (Outgoing) tidak boleh mencemari laporan pemakaian operasional.
    if (m.movement_kind === "transfer_out") continue;
    // Catatan keluar manual yang sudah dicocokkan dengan OUT POS VHP tidak boleh terhitung ganda.
    if (m.reconciled_by_movement_id) continue;
    const item = itemLookup.get(m.item_code);
    const rawPrice = item?.average_price ?? null;
    const p = rawPrice !== null && rawPrice >= 0 ? rawPrice : null;
    // Same location rules as the dashboard: names as written (typos folded), combined entries split equally.
    for (const { key, label, share } of shares(m.location)) {
      let g = groups.get(key);
      if (!g) {
        g = { label, value: 0, entries: 0, unpriced: 0, itemMap: new Map() };
        groups.set(key, g);
      }
      const q = m.qty_out * share;
      if (p === null) g.unpriced += 1;
      else g.value += q * p;
      g.entries += 1;
      let itemEntry = g.itemMap.get(m.item_code);
      if (!itemEntry) {
        itemEntry = { code: m.item_code, name: item?.item_name ?? m.item_code, unit: item?.unit ?? null, qty: 0, averagePrice: p, cost: null, jobs: new Set() };
        g.itemMap.set(m.item_code, itemEntry);
      }
      itemEntry.qty += q;
      if (p !== null) itemEntry.cost = (itemEntry.cost ?? 0) + q * p;
      const job = jobOf(m);
      if (job) itemEntry.jobs.add(job);
    }
  }

  return [...groups.values()]
    .map((g) => ({
      label: g.label,
      value: g.value,
      entries: g.entries,
      unpriced: g.unpriced,
      items: [...g.itemMap.values()]
        .map(({ jobs, ...it }) => (jobs.size > 0 ? { ...it, jobs: [...jobs].sort() } : it))
        .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0)),
    }))
    .sort((a, b) => b.value - a.value);
}

function LoadError({ message }: { message: string }) {
  const missingTable = /could not find the table|does not exist|schema cache/i.test(message);
  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-base text-rose-800">
      <p className="font-semibold">Data Daily Inventory belum bisa dibaca.</p>
      <p className="mt-1">{message}</p>
      {missingTable && (
        <p className="mt-2">
          Struktur penyimpanan data belum siap. Hubungi pengelola sistem untuk mengaktifkannya.
        </p>
      )}
    </div>
  );
}

export default async function DataSheetsPage({
  searchParams,
}: {
  searchParams: Promise<{ dml?: string; tab?: string; hk?: string; part?: string; view?: string }>;
}) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  const propertyId = me.propertyId;
  const params = await searchParams;
  const caps = getUserCapabilities(me.username);
  if (caps.dashboardOnly) redirect("/");
  const allowedTabs = new Set<string>(caps.allowedDataSheetTabs);
  if (allowedTabs.size === 0) {
    return (
      <div className="w-full space-y-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Daily Inventory</h1>
        <LoadError message="Anda tidak memiliki izin untuk mengakses tab Data Sheets." />
      </div>
    );
  }
  const allowHk = allowedTabs.has("hk");
  const allowDml = allowedTabs.has("dml");
  const canEdit = caps.canEditDataSheets;
  const readOnly = caps.isReadOnly;
  const dataSheetsOnly = caps.dataSheetsOnly;
  const allowedStoreDefs = STORE_TABS.filter((t) => allowedTabs.has(t.store));
  const allowedWebStores: WebStockStore[] = [...allowedTabs].filter((t): t is WebStockStore => isWebStockStore(t));
  // Khusus lonceng notifikasi Outgoing manual: yudi & gita memantau seluruh departemen seperti amy,
  // tanpa memperluas allowedTabs / allowedWebStores untuk tab gudang, DML, CHECK COGS, atau Master Barang.
  const outgoingNotificationStores: readonly WebStockStore[] = outgoingNotificationStoresForUser(me.username);
  // Tabel Selisih dengan VHP dihapus atas keputusan pemilik (13 Des 2026); CHECK COGS fokus audit COGS/kode sementara (non-dataSheetsOnly).
  const allowCheckCogs = !dataSheetsOnly;
  // Fitur khusus pemakaian bahan manual Breakfast FIT & Banquet terbuka untuk akun F&B (Kitchen, d'Bistro, Banquet) dan full/editor/read-only non-dataSheetsOnly.
  const allowManualMenuCogs =
    !dataSheetsOnly || allowedTabs.has("kitchen") || allowedTabs.has("bistro") || allowedTabs.has("banquet");
  // Akun tampilan sederhana (Engineering dan departemen) hanya mengisi gudangnya sendiri: tanpa Master Barang (pemilik, 11 Des 2026).
  const allowMasterCatalog = !dataSheetsOnly;

  const defaultTab = allowHk ? "hk" : (allowedStoreDefs[0]?.store ?? (allowDml ? "dml" : "hk"));
  const resolvedInitialTab = (() => {
    const requested = params.tab?.trim();
    if (!requested) return defaultTab;
    if (requested === "hk" && allowHk) return "hk";
    if (requested === "dml" && allowDml) return "dml";
    if (requested === "master" && allowMasterCatalog) return "master";
    if (requested === "barang-masuk") return "barang-masuk";
    if (requested === "out-cogs" && !dataSheetsOnly) return "out-cogs";
    if (requested === "breakfast-banquet" && allowManualMenuCogs) return "breakfast-banquet";
    if (requested === "check-cogs" && allowCheckCogs) return "check-cogs";
    if (allowedStoreDefs.some((t) => t.store === requested)) return requested;
    const groupedMatch = allowedStoreDefs.find((t) => t.group?.id === requested);
    if (groupedMatch) return groupedMatch.store;
    return defaultTab;
  })();

  let data: {
    states: SyncState[];
    dmlSheets: Awaited<ReturnType<typeof getDmlSheets>>;
    dmlVhpPurchases: DmlVhpWindowData | null;
    hkItems: HkItemRow[];
    hkMovements: HkMovementRow[];
    hkTransfers: StoreTransfersResult;
    hkWebMeta: StoreWebMeta;
    hkAuditLogs: SheetAuditLogsResult;
    lines: DmlLineRow[];
    stores: {
      store: StockStore;
      items: HkItemRow[];
      movements: HkMovementRow[];
      transfers: StoreTransfersResult;
      webMeta: StoreWebMeta;
      auditLogs: SheetAuditLogsResult;
    }[];
  };
  try {
    // Fase 1 (O(bulan), < 10 KB per gudang): baca daftar bulan dari sheet_hk_months terlebih dahulu
    // agar Fase 2 memuat item, movement, transfer, dan webMeta khusus 1 bulan terpilih (O(1) per cache entry, aman 10+ tahun).
    const [states, dmlSheetsAll, dmlWebMetaAll, hkMonthsMeta, storeMonthsMetas] = await Promise.all([
      getSyncStates(propertyId),
      allowDml ? getDmlSheets(propertyId) : Promise.resolve([]),
      allowDml ? getDmlWebMeta(propertyId) : Promise.resolve(EMPTY_DML_WEB_META),
      allowHk ? getStoreWebMeta(propertyId, "hk", { monthsOnly: true }) : Promise.resolve(EMPTY_STORE_WEB_META),
      Promise.all(
        allowedStoreDefs.map(({ store }) => getStoreWebMeta(propertyId, store, { monthsOnly: true })),
      ),
    ]);

    const hkKnownMonths = hkMonths([], Object.keys(hkMonthsMeta.monthModes));
    const hkSelectedMonth = chooseHkMonth(hkKnownMonths, resolvedInitialTab === "hk" ? params.hk : undefined);

    const [
      hkItems,
      hkMovements,
      hkTransfers,
      hkWebMeta,
      hkAuditLogs,
      stores,
    ] = await Promise.all([
      allowHk ? getHkItems(propertyId, "hk", hkSelectedMonth) : Promise.resolve([]),
      allowHk ? getHkMovements(propertyId, "hk", hkSelectedMonth) : Promise.resolve([]),
      allowHk ? getStoreTransfers(propertyId, "hk", hkSelectedMonth) : Promise.resolve(EMPTY_STORE_TRANSFERS),
      allowHk
        ? hkSelectedMonth
          ? getStoreWebMeta(propertyId, "hk", hkSelectedMonth)
          : Promise.resolve(hkMonthsMeta)
        : Promise.resolve(EMPTY_STORE_WEB_META),
      allowHk ? getSheetAuditLogs(propertyId, "hk") : Promise.resolve(EMPTY_AUDIT_LOGS),
      Promise.all(
        allowedStoreDefs.map(async ({ store }, idx) => {
          const monthMeta = storeMonthsMetas[idx] ?? EMPTY_STORE_WEB_META;
          const knownMonths = hkMonths([], Object.keys(monthMeta.monthModes));
          const selectedMonth = chooseHkMonth(knownMonths, resolvedInitialTab === store ? params.hk : undefined);
          const [items, movements, transfers, webMeta, auditLogs] = await Promise.all([
            getHkItems(propertyId, store, selectedMonth),
            getHkMovements(propertyId, store, selectedMonth),
            getStoreTransfers(propertyId, store, selectedMonth),
            selectedMonth ? getStoreWebMeta(propertyId, store, selectedMonth) : Promise.resolve(monthMeta),
            getSheetAuditLogs(propertyId, store),
          ]);
          return { store, items, movements, transfers, webMeta, auditLogs };
        }),
      ),
    ]);
    // Keputusan pemilik (16 Des 2026): DML fokus Google Sheet mulai 13/12/2026 ke depan,
    // tanpa lembar Input Web kosong dan tanpa arsip sebelum 13/12/2026.
    const dmlSheets = filterActiveGoogleSheetDml(dmlSheetsAll, dmlWebMetaAll.sheetModes);
    const selected = allowDml ? (dmlSheets.find((s) => s.sheet_name === params.dml) ?? dmlSheets[0]) : undefined;
    const vhpWindow = selected ? computeDmlVhpWindow(selected.list_date) : null;
    const lateWindow = selected ? computeDmlLateTrackingWindow(selected.list_date) : null;
    const [lines, rawDmlVhpPurchases] = await Promise.all([
      allowDml && selected ? getDmlLines(propertyId, selected.sheet_name) : Promise.resolve([]),
      allowDml && vhpWindow
        ? getDmlVhpPurchasesForWindow(propertyId, vhpWindow.dateFrom, vhpWindow.dateTo, lateWindow?.dateTo)
        : Promise.resolve(null),
    ]);
    // Pangkas baris susulan di sisi server agar payload RSC hanya membawa barang yang muncul di lembar DML aktif.
    const dmlVhpPurchases = rawDmlVhpPurchases
      ? {
          ...rawDmlVhpPurchases,
          lateRows: filterLateVhpRowsForDmlLines(lines, rawDmlVhpPurchases.lateRows ?? []),
        }
      : null;
    data = {
      states,
      dmlSheets,
      dmlVhpPurchases,
      hkItems,
      hkMovements,
      hkTransfers,
      hkWebMeta,
      hkAuditLogs,
      lines,
      stores,
    };
  } catch (err) {
    return (
      <div className="w-full space-y-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Daily Inventory</h1>
        <LoadError message={err instanceof Error ? err.message : String(err)} />
      </div>
    );
  }

  const { states, dmlSheets, lines } = data;
  // Gabungkan bulan dari sheet_hk_items dan sheet_hk_months (monthModes) agar bulan web kosong tidak hilang.
  const months = hkMonths(data.hkItems, Object.keys(data.hkWebMeta.monthModes));
  const hkMonth = chooseHkMonth(months, resolvedInitialTab === "hk" ? params.hk : undefined);
  const storeTabs: StoreTab[] = data.stores.map(({ store, items, movements, transfers, webMeta, auditLogs }) => {
    const meta = STORE_TABS.find((t) => t.store === store)!;
    const storeMonths = hkMonths(items, Object.keys(webMeta.monthModes));
    const month = chooseHkMonth(storeMonths, resolvedInitialTab === store ? params.hk : undefined);
    const its = items.filter((i) => i.period_month === month);
    const mvs = movements.filter((m) => m.period_month === month);
    const trs: StoreTransferRow[] = transfers.transfers.filter((t) => t.period_month === month);
    const shares = isOutletStore(store) ? outletDestinationShares : storeDestinationShares;
    const jobOf =
      store === "eng" ? (m: HkMovementRow) => jobNumberFromNote(webMeta.movementNotes[m.id ?? ""]?.note) : undefined;
    const standardIts = its.filter((i) => i.item_section !== "semi_finished");
    const wipIts = its.filter((i) => i.item_section === "semi_finished");
    const wipCodes = new Set(wipIts.map((i) => i.item_code));
    const wipMvs = mvs.filter((m) => wipCodes.has(m.item_code) || m.movement_kind === "wip_in");
    const wipTrs = trs.filter((t) => wipCodes.has(t.item_code));
    const standardMvs = mvs.filter((m) => !wipCodes.has(m.item_code) && m.movement_kind !== "wip_in");
    const standardTrs = trs.filter((t) => !wipCodes.has(t.item_code));

    // Main Store keeps its own Makanan/Minuman/Lain-lain split (owner, 3 Dec).
    // F&B Food & Beverage stores (Main Kitchen, d'Bistro, Sunset Grill Food & Beverage) mendapatkan section Barang Setengah Jadi.
    // Departemen non-F&B (HK, Eng, Bar, DBC, Spa, Banquet, dll.) tidak memakai section Barang Setengah Jadi.
    const categories =
      store === "main" ||
      store === "eng" ||
      store === "bar" ||
      store === "sg_food" ||
      store === "sg_bev" ||
      store === "bistro" ||
      store === "kitchen"
        ? []
        : stockCategoriesPresent(standardIts.map((i) => i.item_code));
    const parts =
      store === "main"
        ? MAIN_STORE_PARTS.map(({ id, label }) => {
            const partItems = standardIts.filter((i) => mainStorePart(i.item_code) === id);
            const partMovements = standardMvs.filter((m) => mainStorePart(m.item_code) === id);
            const partTransfers = standardTrs.filter((t) => mainStorePart(t.item_code) === id);
            return { id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage: usageByLocation(partItems, partMovements, shares) };
          })
        : store === "bistro" || store === "kitchen"
          ? [
              { id: "food", label: "Food", match: (c: string) => !["beverage", "material", "engineering", "project"].includes(stockCategory(c)), always: true },
              { id: "beverage", label: "Beverage", match: (c: string) => stockCategory(c) === "beverage", always: true },
              { id: "material", label: "Material", match: (c: string) => stockCategory(c) === "material", always: false },
              { id: "engineering", label: "Engineering", match: (c: string) => stockCategory(c) === "engineering", always: false },
              { id: "project", label: "Project", match: (c: string) => stockCategory(c) === "project", always: false },
            ]
              .map(({ id, label, match, always }) => {
                const partItems = standardIts.filter((i) => match(i.item_code));
                const partMovements = standardMvs.filter((m) => match(m.item_code));
                const partTransfers = standardTrs.filter((t) => match(t.item_code));
                return { id, label, always, items: partItems, movements: partMovements, transfers: partTransfers, usage: usageByLocation(partItems, partMovements, shares, jobOf) };
              })
              .filter((p) => p.always || p.items.length > 0)
              .map(({ id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage }) => ({ id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage }))
              .concat([
                {
                  id: "semi_finished",
                  label: "Barang Setengah Jadi",
                  items: wipIts,
                  movements: wipMvs,
                  transfers: wipTrs,
                  usage: usageByLocation(wipIts, wipMvs, shares, jobOf),
                },
              ])
          : store === "sg_food" || store === "sg_bev"
            ? [
                {
                  id: "bahan",
                  label: store === "sg_food" ? "Bahan Baku Food" : "Bahan Baku Beverage",
                  items: standardIts,
                  movements: standardMvs,
                  transfers: standardTrs,
                  usage: usageByLocation(standardIts, standardMvs, shares, jobOf),
                },
                {
                  id: "semi_finished",
                  label: "Barang Setengah Jadi",
                  items: wipIts,
                  movements: wipMvs,
                  transfers: wipTrs,
                  usage: usageByLocation(wipIts, wipMvs, shares, jobOf),
                },
              ]
            : categories.length > 0
              ? categories.map(({ id, label }) => {
                  const partItems = standardIts.filter((i) => stockCategory(i.item_code) === id);
                  const partMovements = standardMvs.filter((m) => stockCategory(m.item_code) === id);
                  const partTransfers = standardTrs.filter((t) => stockCategory(t.item_code) === id);
                  return { id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage: usageByLocation(partItems, partMovements, shares, jobOf) };
                })
              : undefined;
    return {
      id: store,
      label: meta.label,
      title: meta.title,
      sheetName: meta.sheetName,
      group: meta.group,
      parts,
      hideAllPart: store === "bistro" || store === "sg_food" || store === "sg_bev" ? true : undefined,
      freeTextDestinations: !isOutletStore(store),
      items: its,
      movements: mvs,
      transfers: trs,
      stagedTransfers: (transfers.stagedTransfers ?? []).filter((t) => t.period_month === month),
      transferSchemaReady: transfers.schemaReady,
      usage: usageByLocation(its, mvs, shares, jobOf),
      months: storeMonths,
      activeMonth: month,
      webMeta,
      auditLogs,
    };
  });
  const hkItems = data.hkItems.filter((i) => i.period_month === hkMonth);
  const hkMovements = data.hkMovements.filter((m) => m.period_month === hkMonth);
  const hkTransfers = data.hkTransfers.transfers.filter((t) => t.period_month === hkMonth);
  const hkStagedTransfers = (data.hkTransfers.stagedTransfers ?? []).filter((t) => t.period_month === hkMonth);
  const selectedDmlSheet = dmlSheets.find((s) => s.sheet_name === params.dml) ?? dmlSheets[0];
  const hkUsageGroups = usageByLocation(hkItems, hkMovements);
  // HK stays one unified list without sub-category tabs (owner, 8 Dec 2026).
  const configured = Object.fromEntries(SHEET_SOURCES.map((s) => [s.source, Boolean(process.env[s.env]?.trim())]));
  const todayIso = todayISO();
  const autoOpen = readOnly
    ? null
    : findStoresNeedingAutoOpen(
        [
          ...(allowHk ? [{ store: "hk" as const, months, schemaReady: data.hkWebMeta.schemaReady }] : []),
          ...data.stores.map(({ store, items, webMeta }) => ({
            store,
            months: hkMonths(items, Object.keys(webMeta.monthModes)),
            schemaReady: webMeta.schemaReady,
          })),
        ],
        todayIso,
      );

  const [engineering, activeMonthMissingCogsCount, outgoingDiscrepancies, hkVhpRoomBreakdown] = await Promise.all([
    allowedTabs.has("eng") ? loadEngineeringJobs(me, propertyId, todayIso) : Promise.resolve(undefined),
    !dataSheetsOnly ? loadActiveMonthMissingCogsCount(propertyId, todayIso) : Promise.resolve(0),
    getOutgoingDay1To8DiscrepanciesForProperty(propertyId, todayIso, outgoingNotificationStores).catch((err) => {
      console.error(
        "[data-sheets] Gagal memuat notifikasi Outgoing manual belum masuk VHP:",
        err instanceof Error ? err.message : String(err),
      );
      return [];
    }),
    allowHk && hkMonth
      ? getHkVhpRoomBreakdownForMonth(propertyId, hkMonth).catch((err) => {
          // Fail-open agar halaman /data-sheets tetap terbuka walau arsip VHP kamar gagal dibaca sementara.
          console.error(
            "[data-sheets] Gagal memuat arsip VHP Room Revenue Breakdown:",
            err instanceof Error ? err.message : String(err),
          );
          return { days: [], schemaReady: true };
        })
      : Promise.resolve({ days: [], schemaReady: true }),
  ]);

  // DML berjalan dari Google Sheet (keputusan pemilik 16 Des 2026), sehingga aplikasi tidak lagi membuka lembar DML web kosong otomatis.
  const ensureDmlDate = null;

  const visibleStates = states.filter((s) => allowedTabs.has(s.source));
  const initialTab = resolvedInitialTab;
  const rawView = params.view?.trim();
  const initialView: "input" | "jobs" | "hk" | "stock" | undefined =
    rawView === "input" || rawView === "jobs" || rawView === "hk" || rawView === "stock"
      ? rawView
      : undefined;
  const visibleSheetSources = sheetPullSources().filter((s) => s.source !== "bev" && allowedTabs.has(s.source));

  return (
    <div className="w-full space-y-4">
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">Daily Inventory</h1>
      <TopBarActions>
        <OutgoingDiscrepancyBell discrepancies={outgoingDiscrepancies} />
        {canPullDataSheets(me.username) && (
          <SyncButton enableCompanionSync={canTriggerUnifiedSync(me.username)} />
        )}
      </TopBarActions>

      {/* A sheet that cannot be pulled (no ID, or the last pull failed) is the only status worth a card. */}
      {visibleSheetSources.some((s) => !configured[s.source] || visibleStates.find((x) => x.source === s.source)?.status === "error") && (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleSheetSources
            .filter((s) => !configured[s.source] || visibleStates.find((x) => x.source === s.source)?.status === "error")
            .map((s) => (
              <StatusCard key={s.source} label={s.label} state={visibleStates.find((x) => x.source === s.source)} configured={configured[s.source]} />
            ))}
        </div>
      )}

      {!readOnly && autoOpen && autoOpen.targetMonth && autoOpen.stores.length > 0 && (
        <AutoOpenWebMonths
          targetMonth={autoOpen.targetMonth}
          stores={autoOpen.stores}
          ensureDmlDate={ensureDmlDate}
        />
      )}

      {/* Interactive Tabs: HK, Store Sheets & DML Sections */}
      <SheetsDashboardTabs
        key={initialTab}
        initialTab={initialTab}
        initialPart={params.part}
        initialView={initialView}
        allowHk={allowHk}
        allowDml={allowDml}
        allowMasterCatalog={allowMasterCatalog}
        allowCheckCogs={allowCheckCogs}
        allowManualMenuCogs={allowManualMenuCogs}
        allowedWebStores={allowedWebStores}
        canRequestWo={caps.canRequestWo && Boolean(propertyId)}
        canViewWoHistory={(caps.canRequestWo || (readOnly && !caps.dashboardOnly)) && Boolean(propertyId)}
        canViewDailyMonitor={caps.canViewDailyMonitor}
        missingCogsCount={activeMonthMissingCogsCount}
        allowReceivingSummary
        allowOutCogs={!dataSheetsOnly}
        autoPostOutEnabled={isVhpPosAutoPostOutEnabled()}
        canEdit={canEdit}
        readOnly={readOnly}
        states={visibleStates}
        dmlSheets={dmlSheets}
        selectedDmlSheet={selectedDmlSheet}
        dmlLines={lines}
        dmlVhpPurchases={data.dmlVhpPurchases}
        autoOpeningDml={false}
        hkItems={hkItems}
        hkMovements={hkMovements}
        hkTransfers={hkTransfers}
        hkStagedTransfers={hkStagedTransfers}
        hkTransferSchemaReady={data.hkTransfers.schemaReady}
        hkUsageGroups={hkUsageGroups}
        hkParts={undefined}
        hkMonths={months}
        hkActiveMonth={hkMonth}
        hkWebMeta={data.hkWebMeta}
        hkAuditLogs={data.hkAuditLogs}
        hkVhpRoomDays={hkVhpRoomBreakdown.days}
        todayIso={todayIso}
        stores={storeTabs}
        engineering={engineering}
      />
    </div>
  );
}
