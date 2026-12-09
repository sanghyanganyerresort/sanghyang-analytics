import { AlertTriangle, CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import { getUserCapabilities } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { SetupNeeded } from "@/components/setup-needed";
import { formatDateTimeWIB, rangeText, todayISO } from "@/lib/format-date";
import {
  getDmlCatalogLines,
  getDmlLines,
  getDmlSheets,
  getDmlWebMeta,
  getHkItems,
  getHkMovements,
  getSheetAuditLogs,
  getStoreTransfers,
  getStoreWebMeta,
  getSyncStates,
  type DmlCatalogRow,
  type DmlLineRow,
  type DmlWebMeta,
  type HkItemRow,
  type HkMovementRow,
  type SheetAuditLogsResult,
  type StoreTransferRow,
  type StoreTransfersResult,
  type StoreWebMeta,
  type SyncState,
} from "@/lib/sheets/queries";
import { isOutletStore, SHEET_SOURCES, type StockStore } from "@/lib/sheets/source";
import { sheetPullSources } from "@/lib/sheets/sync";
import { MAIN_STORE_PARTS, mainStorePart } from "@/lib/sheets/main-store-parts";
import { stockCategoriesPresent, stockCategory } from "@/lib/sheets/stock-category";
import { outletDestinationShares } from "@/lib/sheets/outlet-sheets";
import { storeDestinationShares } from "@/lib/sheets/store-sheets";
import { SyncButton } from "./sync-button";
import { AutoOpenWebMonths } from "./auto-open-web-months";
import { SheetsDashboardTabs, type LocationUsageGroup, type StoreTab } from "./sheets-dashboard-tabs";
import { WarningsBell, type WarningGroup } from "./warnings-bell";
import { TopBarActions } from "@/components/topbar-actions";
import { hkLocationShares } from "@/lib/dashboard/dashboard-calc";
import { formatDmlSheetName } from "@/lib/sheets/dml-web-input";
import { chooseHkMonth, hkMonths } from "@/lib/sheets/hk-months";
import { findStoresNeedingAutoOpen, isWebStockStore, type WebStockStore } from "@/lib/sheets/hk-web-input";
import { filterAndFormatInventoryAuditWarnings } from "@/lib/sheets/inventory-audit-warnings";
import { jobNumberFromNote } from "@/lib/engineering/model";
import { getEngAccess, listJobs } from "@/lib/engineering/queries";
import {
  getVhpInventoryAuditAlerts,
  getVhpPosDailyAuditSummary,
  type VhpPosDailyAuditRow,
} from "@/lib/sheets/vhp-master-queries";
import { isVhpPosAutoPostOutEnabled } from "@/lib/vhp-cloud/recipe-cogs";
import type { EngineeringJobsData } from "./engineering-jobs";

/** Mengelompokkan menu terjual tanpa resep (`missing_recipe`) per tanggal terbaru untuk lonceng peringatan. */
function formatPosMissingRecipeWarnings(rows: readonly VhpPosDailyAuditRow[]): string[] {
  const byDate = new Map<string, { count: number; outlets: string[] }>();
  for (const row of rows) {
    if (row.cost_status !== "missing_recipe") continue;
    let bucket = byDate.get(row.sale_date);
    if (!bucket) {
      bucket = { count: 0, outlets: [] };
      byDate.set(row.sale_date, bucket);
    }
    bucket.count += 1;
    const outlet = row.outlet_name.trim();
    if (outlet && !bucket.outlets.includes(outlet)) {
      bucket.outlets.push(outlet);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([saleDate, info]) => {
      const outletLabel =
        info.outlets.length === 0
          ? "outlet kasir"
          : info.outlets.length <= 3
            ? info.outlets.join(", ")
            : `${info.outlets.slice(0, 2).join(", ")} +${info.outlets.length - 2} outlet lain`;
      return `${rangeText(saleDate, saleDate)}: ${info.count} menu di ${outletLabel} belum punya resep (OUT belum keluar)`;
    });
}

/** Membaca peringatan menu tanpa resep bulan aktif secara aman (fail-open ke [] agar halaman stok tidak pernah gagal). */
async function loadActiveMonthPosMissingRecipeWarnings(
  propertyId: string,
  todayIso: string,
): Promise<string[]> {
  try {
    const monthStart = `${todayIso.slice(0, 7)}-01`;
    const audit = await getVhpPosDailyAuditSummary(propertyId, {
      dateFrom: monthStart,
      dateTo: todayIso,
    });
    if (!audit.schemaReady || audit.rows.length === 0) return [];
    return formatPosMissingRecipeWarnings(audit.rows);
  } catch {
    return [];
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
  { store: "kitchen", label: "Main Kitchen", title: "Main Kitchen Storage", sheetName: "Google Sheets F&B, tab KITCHEN- 2026- gita" },
  { store: "sg_food", label: "Food", title: "Sunset Grill Food", sheetName: "Google Sheets F&B, tab SG FOOD-2026- sg", group: { id: "sg", label: "Sunset Grill" } },
  { store: "sg_bev", label: "Beverage", title: "Sunset Grill Beverage", sheetName: "Google Sheets F&B, tab SG BEV-2026- AJO", group: { id: "sg", label: "Sunset Grill" } },
  { store: "bar", label: "d'Bar Store", title: "d'Bar Store", sheetName: "Google Sheets Beverages, tab dbar" },
  { store: "dbc", label: "Dragon Beach Club (DBC)", title: "Dragon Beach Club (DBC)", sheetName: "Google Sheets Beverages, tab DBC" },
  { store: "bistro", label: "d'Bistro", title: "d'Bistro Resto", sheetName: "Google Sheets F&B, tab BISTRO-2026- bistro" },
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
        <p className="mt-2 text-base text-slate-600">ID sheet belum diisi di pengaturan server (env).</p>
      ) : !state ? (
        <p className="mt-2 text-base text-slate-600">Belum pernah ditarik.</p>
      ) : (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-500">Dicek</dt>
          <dd className="text-slate-800">{formatDateTimeWIB(state.last_checked_at)}</dd>
          <dt className="text-slate-500">Isi sheet berubah</dt>
          <dd className="text-slate-800">{state.last_changed_at ? formatDateTimeWIB(state.last_changed_at) : "-"}</dd>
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
      <p className="font-semibold">Data Google Sheets belum bisa dibaca.</p>
      <p className="mt-1">{message}</p>
      {missingTable && (
        <p className="mt-2">
          Tabel belum ada di database: migrasi <code className="rounded bg-rose-100 px-1">0061_google_sheets_sync.sql</code> perlu dijalankan.
        </p>
      )}
    </div>
  );
}

export default async function DataSheetsPage({
  searchParams,
}: {
  searchParams: Promise<{ dml?: string; tab?: string; hk?: string; part?: string }>;
}) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  const propertyId = me.propertyId;
  const params = await searchParams;
  const caps = getUserCapabilities(me.username);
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

  let data: {
    states: SyncState[];
    dmlSheets: Awaited<ReturnType<typeof getDmlSheets>>;
    dmlWebMeta: DmlWebMeta;
    dmlAuditLogs: SheetAuditLogsResult;
    dmlCatalogRows: DmlCatalogRow[];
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
    const [
      states,
      dmlSheetsAll,
      dmlCatalogRows,
      dmlWebMetaAll,
      dmlAuditLogs,
      hkItems,
      hkMovements,
      hkTransfers,
      hkWebMeta,
      hkAuditLogs,
      stores,
    ] = await Promise.all([
      getSyncStates(propertyId),
      allowDml ? getDmlSheets(propertyId) : Promise.resolve([]),
      allowDml ? getDmlCatalogLines(propertyId) : Promise.resolve([]),
      allowDml ? getDmlWebMeta(propertyId) : Promise.resolve(EMPTY_DML_WEB_META),
      allowDml ? getSheetAuditLogs(propertyId, "dml") : Promise.resolve(EMPTY_AUDIT_LOGS),
      allowHk ? getHkItems(propertyId) : Promise.resolve([]),
      allowHk ? getHkMovements(propertyId) : Promise.resolve([]),
      allowHk ? getStoreTransfers(propertyId, "hk") : Promise.resolve(EMPTY_STORE_TRANSFERS),
      allowHk ? getStoreWebMeta(propertyId, "hk") : Promise.resolve(EMPTY_STORE_WEB_META),
      allowHk ? getSheetAuditLogs(propertyId, "hk") : Promise.resolve(EMPTY_AUDIT_LOGS),
      Promise.all(
        allowedStoreDefs.map(async ({ store }) => {
          const [items, movements, transfers, webMeta, auditLogs] = await Promise.all([
            getHkItems(propertyId, store),
            getHkMovements(propertyId, store),
            getStoreTransfers(propertyId, store),
            getStoreWebMeta(propertyId, store),
            getSheetAuditLogs(propertyId, store),
          ]);
          return { store, items, movements, transfers, webMeta, auditLogs };
        }),
      ),
    ]);
    // Simpan seluruh lembar DML (web + tarikan Google Sheet) agar arsip November tetap bisa dicek,
    // dengan lembar web terbaru sebagai tampilan bawaan saat membuka tab DML.
    const dmlSheets = dmlSheetsAll;
    const firstWebDml =
      allowDml && dmlWebMetaAll.schemaReady
        ? dmlSheets.find((s) => dmlWebMetaAll.sheetModes[s.sheet_name] === "web")
        : undefined;
    const selected = allowDml ? (dmlSheets.find((s) => s.sheet_name === params.dml) ?? firstWebDml ?? dmlSheets[0]) : undefined;
    const [lines, dmlWebMeta] = await Promise.all([
      allowDml && selected ? getDmlLines(propertyId, selected.sheet_name) : Promise.resolve([]),
      allowDml && selected ? getDmlWebMeta(propertyId, selected.sheet_name) : Promise.resolve(dmlWebMetaAll),
    ]);
    data = {
      states,
      dmlSheets,
      dmlWebMeta,
      dmlAuditLogs,
      dmlCatalogRows,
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

  const defaultTab = allowHk ? "hk" : (allowedStoreDefs[0]?.store ?? (allowDml ? "dml" : "hk"));
  const resolvedInitialTab = (() => {
    const requested = params.tab?.trim();
    if (!requested) return defaultTab;
    if (requested === "hk" && allowHk) return "hk";
    if (requested === "dml" && allowDml) return "dml";
    if (requested === "master") return "master";
    if (requested === "barang-masuk") return "barang-masuk";
    if (requested === "out-cogs" && !dataSheetsOnly) return "out-cogs";
    if (allowedStoreDefs.some((t) => t.store === requested)) return requested;
    const groupedMatch = allowedStoreDefs.find((t) => t.group?.id === requested);
    if (groupedMatch) return groupedMatch.store;
    return defaultTab;
  })();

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
    // Main Store keeps its own Makanan/Minuman/Lain-lain split (owner, 3 Dec). Engineering, HK, Bar, and SG Food/Bev
    // stay without sub-category tabs (owner, 8 Dec 2026); Bistro mirrors SG with Food and Beverage only.
    const categories =
      store === "main" || store === "eng" || store === "bar" || store === "sg_food" || store === "sg_bev" || store === "bistro"
        ? []
        : stockCategoriesPresent(its.map((i) => i.item_code));
    const parts =
      store === "main"
        ? MAIN_STORE_PARTS.map(({ id, label }) => {
            const partItems = its.filter((i) => mainStorePart(i.item_code) === id);
            const partMovements = mvs.filter((m) => mainStorePart(m.item_code) === id);
            const partTransfers = trs.filter((t) => mainStorePart(t.item_code) === id);
            return { id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage: usageByLocation(partItems, partMovements, shares) };
          })
        : store === "bistro"
          ? [
              { id: "food", label: "Food", match: (c: string) => !["beverage", "material", "engineering", "project"].includes(stockCategory(c)), always: true },
              { id: "beverage", label: "Beverage", match: (c: string) => stockCategory(c) === "beverage", always: true },
              { id: "material", label: "Material", match: (c: string) => stockCategory(c) === "material", always: false },
              { id: "engineering", label: "Engineering", match: (c: string) => stockCategory(c) === "engineering", always: false },
              { id: "project", label: "Project", match: (c: string) => stockCategory(c) === "project", always: false },
            ]
              .map(({ id, label, match, always }) => {
                const partItems = its.filter((i) => match(i.item_code));
                const partMovements = mvs.filter((m) => match(m.item_code));
                const partTransfers = trs.filter((t) => match(t.item_code));
                return { id, label, always, items: partItems, movements: partMovements, transfers: partTransfers, usage: usageByLocation(partItems, partMovements, shares, jobOf) };
              })
              .filter((p) => p.always || p.items.length > 0)
              .map(({ id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage }) => ({ id, label, items: partItems, movements: partMovements, transfers: partTransfers, usage }))
          : categories.length > 0
            ? categories.map(({ id, label }) => {
                const partItems = its.filter((i) => stockCategory(i.item_code) === id);
                const partMovements = mvs.filter((m) => stockCategory(m.item_code) === id);
                const partTransfers = trs.filter((t) => stockCategory(t.item_code) === id);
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
      hideAllPart: store === "bistro" ? true : undefined,
      freeTextDestinations: !isOutletStore(store),
      items: its,
      movements: mvs,
      transfers: trs,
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
  const firstWebDml = data.dmlWebMeta.schemaReady
    ? dmlSheets.find((s) => data.dmlWebMeta.sheetModes[s.sheet_name] === "web")
    : undefined;
  const selectedDmlSheet = dmlSheets.find((s) => s.sheet_name === params.dml) ?? firstWebDml ?? dmlSheets[0];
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

  const allowedAuditStores = [...allowedTabs].filter((t): t is WebStockStore => isWebStockStore(t));
  const [engineering, posMissingRecipeWarnings, nightlyInventoryAuditWarnings] = await Promise.all([
    allowedTabs.has("eng") ? loadEngineeringJobs(me, propertyId, todayIso) : Promise.resolve(undefined),
    !dataSheetsOnly ? loadActiveMonthPosMissingRecipeWarnings(propertyId, todayIso) : Promise.resolve<string[]>([]),
    getVhpInventoryAuditAlerts(propertyId, {
      periodMonth: `${todayIso.slice(0, 7)}-01`,
      allowedStores: allowedAuditStores,
      includeGlobal: !dataSheetsOnly,
    })
      .then((res) => (res.schemaReady ? filterAndFormatInventoryAuditWarnings(res.alerts, me.username) : []))
      .catch(() => [] as string[]),
  ]);

  const hasWebDmlSheet = allowDml && dmlSheets.some((s) => data.dmlWebMeta.sheetModes[s.sheet_name] === "web");
  const todayDmlName = formatDmlSheetName(todayIso);
  const todayDmlAlreadyExists =
    allowDml && dmlSheets.some((s) => s.sheet_name === todayDmlName || s.list_date === todayIso);
  const todayDmlDeletedByUser =
    allowDml &&
    data.dmlAuditLogs.logs.some(
      (l) => l.action === "dml_sheet_delete" && l.period_key === todayDmlName,
    );
  // Hanya buka lembar DML web otomatis bila belum ada lembar web, tanggal hari ini tidak bentrok arsip sheet,
  // dan lembar hari ini tidak baru saja sengaja dihapus pengguna.
  const ensureDmlDate =
    !readOnly && allowDml && data.dmlWebMeta.schemaReady && !hasWebDmlSheet && !todayDmlAlreadyExists && !todayDmlDeletedByUser
      ? todayIso
      : null;

  const visibleStates = states.filter((s) => allowedTabs.has(s.source));
  const initialTab = resolvedInitialTab;
  const visibleSheetSources = sheetPullSources().filter((s) => s.source !== "bev" && allowedTabs.has(s.source));
  const warningGroups: WarningGroup[] = [
    ...(allowHk && data.hkWebMeta.monthModes[hkMonth ?? ""] !== "web"
      ? [{ title: "Inventory HK", items: visibleStates.find((x) => x.source === "hk")?.warnings ?? [] }]
      : []),
    ...data.stores.flatMap(({ store, items, webMeta }) => {
      const meta = STORE_TABS.find((t) => t.store === store)!;
      const storeMonths = hkMonths(items, Object.keys(webMeta.monthModes));
      const month = chooseHkMonth(storeMonths, resolvedInitialTab === store ? params.hk : undefined);
      if (webMeta.monthModes[month ?? ""] === "web") return [];
      return [{ title: meta.title, items: visibleStates.find((x) => x.source === store)?.warnings ?? [] }];
    }),
    ...(allowDml && selectedDmlSheet && data.dmlWebMeta.sheetModes[selectedDmlSheet.sheet_name] !== "web"
      ? [{ title: `DML ${selectedDmlSheet.sheet_name}`, items: selectedDmlSheet.warnings }]
      : []),
    ...(!dataSheetsOnly && posMissingRecipeWarnings.length > 0
      ? [{ title: "Menu Belum Punya Resep (OUT Kasir)", items: posMissingRecipeWarnings }]
      : []),
    ...(nightlyInventoryAuditWarnings.length > 0
      ? [{ title: "Audit Malam Stok vs VHP", items: nightlyInventoryAuditWarnings }]
      : []),
  ];

  return (
    <div className="w-full space-y-4">
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">Daily Inventory</h1>
      <TopBarActions>
        <WarningsBell groups={warningGroups} />
        {!dataSheetsOnly && !readOnly && canEdit && <SyncButton />}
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

      {!readOnly && autoOpen && (
        <AutoOpenWebMonths targetMonth={autoOpen.targetMonth} stores={autoOpen.stores} ensureDmlDate={ensureDmlDate} />
      )}

      {/* Interactive Tabs: HK, Store Sheets & DML Sections */}
      <SheetsDashboardTabs
        key={initialTab}
        initialTab={initialTab}
        initialPart={params.part}
        allowHk={allowHk}
        allowDml={allowDml}
        allowMasterCatalog
        allowReceivingSummary
        allowOutCogs={!dataSheetsOnly}
        autoPostOutEnabled={isVhpPosAutoPostOutEnabled()}
        canEdit={canEdit}
        readOnly={readOnly}
        states={visibleStates}
        dmlSheets={dmlSheets}
        selectedDmlSheet={selectedDmlSheet}
        dmlLines={lines}
        dmlWebMeta={data.dmlWebMeta}
        dmlAuditLogs={data.dmlAuditLogs}
        dmlCatalogRows={data.dmlCatalogRows}
        autoOpeningDml={!readOnly && Boolean(ensureDmlDate)}
        hkItems={hkItems}
        hkMovements={hkMovements}
        hkTransfers={hkTransfers}
        hkTransferSchemaReady={data.hkTransfers.schemaReady}
        hkUsageGroups={hkUsageGroups}
        hkParts={undefined}
        hkMonths={months}
        hkActiveMonth={hkMonth}
        hkWebMeta={data.hkWebMeta}
        hkAuditLogs={data.hkAuditLogs}
        todayIso={todayIso}
        stores={storeTabs}
        engineering={engineering}
      />
    </div>
  );
}
