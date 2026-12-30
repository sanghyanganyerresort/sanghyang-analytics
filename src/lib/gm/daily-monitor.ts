import "server-only";

import { formatActorDepartments } from "@/lib/auth/capabilities";
import { getPropertyUserDepartments } from "@/lib/auth/user-departments";
import { db } from "@/lib/db";
import {
  daysBetween,
  departmentLabel,
  dueText,
  formatTanggal,
  isOverdue,
  MR_STATUS_LABEL,
  MY_MATERIAL_REQUESTS_HREF,
  requesterStatusLabel,
  statusLabel,
  type Classification,
  type JobKind,
  type JobStatus,
  type MrStatus,
} from "@/lib/engineering/model";
import { listJobs, type EngJob } from "@/lib/engineering/queries";
import { formatDateID, todayISO } from "@/lib/format-date";
import { GUEST_REVIEWS_ONLY, OUTLET_KEYS } from "@/lib/market/outlet-filters";
import { visibleThemes } from "@/lib/market/review-outlet-tagger";
import {
  computeDmlVhpWindow,
  filterActiveGoogleSheetDml,
  reconcileDmlWithVhpPurchases,
  type DmlVhpReconciliationResult,
} from "@/lib/sheets/dml-vhp-compare";
import {
  addDaysIso,
  formatOutgoingActorNames,
  formatOutgoingMissingVhpSentence,
  isWebStockStore,
  MANUAL_OUT_ALLOWED_STORES,
  storeDisplayName,
  TRANSFER_DESTINATION_STORES,
  type OutgoingDay1To8Discrepancy,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { isFreshMarketDmlIngredient } from "@/lib/vhp-cloud/inventory-audit";
import {
  getDmlLines,
  getDmlSheets,
  getDmlVhpPurchasesForWindow,
  getDmlWebMeta,
  getOutgoingDay1To8DiscrepanciesForProperty,
  type DmlSheetSummary,
  type DmlVhpWindowData,
} from "@/lib/sheets/queries";
import {
  getVhpInventoryAuditAlerts,
  getVhpPosDailyAuditSummary,
  type VhpInventoryAuditAlertRow,
  type VhpPosDailyAuditRow,
} from "@/lib/sheets/vhp-master-queries";
import { createClient } from "@/lib/supabase/server";
import { isManualBreakfastOrBanquetMenu } from "@/lib/vhp-cloud/recipe-cogs";
import { getVhpCloudSyncIndicator, type VhpCloudSyncIndicator } from "@/lib/vhp-cloud/status";

/**
 * Modul Pantauan Harian GM (operasional non-rupiah lintas departemen).
 *
 * Invarian mutlak:
 * - ZERO RUPIAH LEAK: tidak ada nominal rupiah (omzet, COGS, harga, nilai DML, estimasi belanja,
 *   maupun nilai stok) pada tipe data `GmDailyMonitorData` maupun teks salin WhatsApp.
 * - ZERO MOCK DATA: semua angka berasal dari basis data hidup; kekosongan ditulis `null` atau
 *   status tidak tersedia secara eksplisit.
 */

const MANUAL_INPUT_LOOKBACK_DAYS = 7;
const GUEST_COMPLAINT_WINDOW_DAYS = 30;
const MAX_GUEST_COMPLAINTS = 15;
const MAX_RECENT_MRS = 30;
const VHP_SYNC_STALE_HOURS = 26;

const MANUAL_MOVEMENT_KINDS = [
  "out_usage",
  "out_sales",
  "in_manual",
  "legacy",
  "out_manual_menu",
  "wip_in",
  "wip_out",
] as const;

const AUTO_OR_TRANSFER_KINDS: ReadonlySet<string> = new Set([
  "in_vhp",
  "out_vhp",
  "transfer_in",
  "transfer_out",
]);

const INTERNAL_OUTLET_SLUGS: ReadonlySet<string> = new Set(OUTLET_KEYS);
const AI_OR_CRAWLER_TOKEN_RE = /\b(gemini|openai|chatgpt|claude|llm|crawl4ai|playwright)\b/i;

export type GmVhpBadgeTone = "ok" | "late" | "error";

export interface GmVhpSyncStatus {
  available: boolean;
  rawStatus: "ok" | "partial" | "error" | null;
  badgeTone: GmVhpBadgeTone;
  badgeLabel: "Aman" | "Terlambat" | "Gangguan";
  lastSyncedAt: string | null;
  businessDate: string | null;
  latestAuditDate: string | null;
  occupancy: {
    businessDate: string | null;
    inHouse: number;
    sleepingRooms: number;
    reservedFuture: number;
    occupancyPct: number | null;
  } | null;
}

export interface GmMissingRecipeMenu {
  deptNo: number;
  outletName: string;
  artNo: number;
  itemName: string;
  subgroupName: string | null;
  qtySold: number;
  saleDates: string[];
  reason: "missing_recipe" | "zero_cost_recipe";
  reasonLabel: string;
}

export interface GmObsoleteIngredient {
  id: string;
  itemCode: string;
  itemName: string;
  unit: string | null;
  qtyUsed: number | null;
  outlets: string[];
  menuNames: string[];
  priorityKind: "minuman" | "nonaktif_xxx" | "belum_di_stok";
  priorityLabel: string;
}

export interface GmTempCodeItem {
  id: string;
  store: WebStockStore | null;
  storeLabel: string;
  itemCode: string;
  itemName: string;
  sheetQty: number | null;
}

export interface GmOutgoingDiscrepancy {
  key: string;
  transferDate: string;
  fromStore: WebStockStore;
  toStore: WebStockStore;
  fromStoreLabel: string;
  toStoreLabel: string;
  itemCode: string;
  itemName: string;
  unit: string | null;
  manualQty: number;
  vhpQty: number;
  diffQty: number;
  kind: "only_manual" | "only_vhp" | "qty_mismatch";
  kindLabel: string;
  docNos: string[];
  actorUsernames: string[];
  actorLabel: string;
  /** Label departemen / peran resmi penginput (diambil dari `profiles.department` di DB dengan cadangan `STAFF_ACCESS`). */
  departmentLabel: string;
  summarySentence: string;
}

export interface GmPakTrianSection {
  missingRecipeCount: number;
  obsoleteIngredientCount: number;
  tempCodeCount: number;
  totalCogsIssues: number;
  vhpDiffCount: number;
  missingMenus: GmMissingRecipeMenu[];
  obsoleteIngredients: GmObsoleteIngredient[];
  tempCodeItems: GmTempCodeItem[];
  outgoingDiscrepancies: GmOutgoingDiscrepancy[];
}

export interface GmDmlOutletProgress {
  outlet: string;
  requestedCount: number;
  purchasedCount: number;
  unpurchasedCount: number;
  fulfillmentPct: number | null;
}

export interface GmDmlUnpurchasedItem {
  key: string;
  itemCode: string | null;
  itemName: string;
  unit: string | null;
  qtyRequested: number | null;
  outlets: string[];
  outletBreakdown: Array<{ outlet: string; qtyReq: number | null }>;
  channels: string[];
  notes: string[];
}

export interface GmDmlOutsideItem {
  artNo: string;
  description: string;
  unit: string | null;
  vhpQty: number;
  dates: string[];
  suppliers: string[];
  receiptCount: number;
}

export interface GmPurchasingSection {
  hasActiveSheet: boolean;
  sheetName: string | null;
  listDate: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  totalUniqueItems: number;
  purchasedItemCount: number;
  unpurchasedCount: number;
  partialCount: number;
  overCount: number;
  fulfillmentRatePct: number | null;
  outsideDmlCount: number;
  vhpLatestPurchaseDate: string | null;
  outlets: GmDmlOutletProgress[];
  unpurchasedItems: GmDmlUnpurchasedItem[];
  outsideItems: GmDmlOutsideItem[];
}

export interface GmNegativeStockItem {
  itemCode: string;
  itemName: string;
  unit: string | null;
  stockAkhir: number;
}

export interface GmNegativeStockDepartment {
  store: WebStockStore;
  storeLabel: string;
  href: string;
  itemCount: number;
  worstStock: number;
  items: GmNegativeStockItem[];
  /** Bulan sumber data stok (`YYYY-MM-01`); dapat berupa bulan sebelumnya bila departemen belum membuka bulan berjalan. */
  sourcePeriodMonth?: string | null;
  /** True bila stok minus departemen ini dibaca dari bulan sebelumnya karena bulan berjalan belum dibuka. */
  isPreviousMonth?: boolean;
}

export interface GmNegativeStockPreviousMonthStore {
  store: WebStockStore;
  storeLabel: string;
  periodMonth: string;
}

export interface GmManualInputComplianceRow {
  store: WebStockStore;
  storeLabel: string;
  href: string;
  lastInputDate: string | null;
  daysSinceLastInput: number | null;
  entryCount7d: number;
  status: "ok" | "stale";
  statusLabel: string;
}

export interface GmWorkOrderAttentionItem {
  id: string;
  kind: JobKind;
  number: string;
  title: string;
  departmentLabel: string;
  location: string;
  status: JobStatus;
  statusLabel: string;
  engineeringStatusLabel: string;
  classification: Classification | null;
  isUrgent: boolean;
  isOverdue: boolean;
  isUnreceived: boolean;
  dueDate: string | null;
  dueLabel: string;
  jobDate: string;
  createdAt: string;
  href: string;
}

export interface GmRecentMaterialRequest {
  id: string;
  jobId: string | null;
  number: string;
  mrDate: string;
  requestedBy: string;
  departmentLabel: string;
  status: MrStatus;
  statusLabel: string;
  isStandalone: boolean;
  createdBy: string;
  createdAt: string;
  href: string;
}

export interface GmDepartmentsSection {
  totalNegativeItems: number;
  affectedDepartmentCount: number;
  negativeStockDepartments: GmNegativeStockDepartment[];
  /** Daftar departemen yang belum membuka bulan berjalan sehingga pantauan stok minusnya masih memakai bulan sebelumnya. */
  negativeStockPreviousMonthStores?: GmNegativeStockPreviousMonthStore[];
  staleManualInputCount: number;
  manualInputCompliance: GmManualInputComplianceRow[];
  woAttentionCount: number;
  woOverdueCount: number;
  woUrgentCount: number;
  woUnreceivedCount: number;
  woOpenTotalCount: number;
  attentionWorkOrders: GmWorkOrderAttentionItem[];
  recentMrCount: number;
  recentMaterialRequests: GmRecentMaterialRequest[];
}

export interface GmGuestComplaint {
  id: string;
  outletName: string;
  rating: number;
  reviewDate: string;
  source: string;
  sourceUrl: string | null;
  excerpt: string;
  themes: string[];
}

export interface GmGuestComplaintsSection {
  available: boolean;
  errorMessage: string | null;
  windowDays: number;
  items: GmGuestComplaint[];
}

export interface GmDailyMonitorData {
  todayIso: string;
  periodMonth: string;
  vhpSync: GmVhpSyncStatus;
  pakTrian: GmPakTrianSection;
  purchasing: GmPurchasingSection;
  departments: GmDepartmentsSection;
  guestComplaints: GmGuestComplaintsSection;
  waTexts: {
    pakTrian: string;
    purchasing: string;
    purchasingByOutlet: Record<string, string>;
    departments: string;
  };
  warnings: string[];
}

function fmtQty(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Menilai kesehatan tarik data VHP Cloud menjadi Aman / Terlambat / Gangguan tanpa nominal rupiah. */
export function classifyVhpSyncHealth(
  indicator: VhpCloudSyncIndicator | null,
  todayIso: string,
  nowMs: number = Date.now(),
): GmVhpSyncStatus {
  if (!indicator) {
    return {
      available: false,
      rawStatus: null,
      badgeTone: "error",
      badgeLabel: "Gangguan",
      lastSyncedAt: null,
      businessDate: null,
      latestAuditDate: null,
      occupancy: null,
    };
  }

  let badgeTone: GmVhpBadgeTone = "ok";
  let badgeLabel: "Aman" | "Terlambat" | "Gangguan" = "Aman";

  if (indicator.status === "error") {
    badgeTone = "error";
    badgeLabel = "Gangguan";
  } else if (indicator.status === "partial") {
    badgeTone = "late";
    badgeLabel = "Terlambat";
  } else {
    const syncedMs = indicator.lastSyncedAt ? Date.parse(indicator.lastSyncedAt) : Number.NaN;
    const ageHours = Number.isFinite(syncedMs) ? (nowMs - syncedMs) / 3_600_000 : Number.POSITIVE_INFINITY;
    const syncedDayWib = Number.isFinite(syncedMs) ? todayISO(new Date(syncedMs)) : null;
    const dayLag = syncedDayWib ? daysBetween(syncedDayWib, todayIso) : 99;
    if (ageHours > VHP_SYNC_STALE_HOURS || dayLag >= 2) {
      badgeTone = "late";
      badgeLabel = "Terlambat";
    }
  }

  const occ = indicator.occupancySummary;
  const occupancy = occ
    ? {
        businessDate: occ.businessDate,
        inHouse: occ.inHouse,
        sleepingRooms: occ.sleepingRooms,
        reservedFuture: occ.reservedFuture,
        occupancyPct: occ.sleepingRooms > 0 ? round1((occ.inHouse / occ.sleepingRooms) * 100) : null,
      }
    : null;

  return {
    available: true,
    rawStatus: indicator.status,
    badgeTone,
    badgeLabel,
    lastSyncedAt: indicator.lastSyncedAt || null,
    businessDate: indicator.businessDate,
    latestAuditDate: indicator.latestAuditDate,
    occupancy,
  };
}

/**
 * Mengelompokkan menu terjual yang belum memiliki resep atau komposisi resepnya kosong
 * tanpa menyertakan angka rupiah omzet maupun COGS.
 * Menu Breakfast FIT & Banquet dikecualikan karena dihitung manual di tab khusus.
 */
export function summarizeMissingRecipeMenus(rows: readonly VhpPosDailyAuditRow[]): GmMissingRecipeMenu[] {
  const byMenu = new Map<string, GmMissingRecipeMenu>();

  for (const r of rows) {
    if (r.cost_status !== "missing_recipe" && r.cost_status !== "zero_cost_recipe") continue;
    if (isManualBreakfastOrBanquetMenu(r.item_name)) continue;

    const key = `${r.dept_no}:${r.art_no}`;
    let entry = byMenu.get(key);
    if (!entry) {
      entry = {
        deptNo: r.dept_no,
        outletName: r.outlet_name.trim() || `Dept ${r.dept_no}`,
        artNo: r.art_no,
        itemName: r.item_name.trim(),
        subgroupName: r.subgroup_name?.trim() || null,
        qtySold: 0,
        saleDates: [],
        reason: r.cost_status,
        reasonLabel: r.cost_status === "missing_recipe" ? "Belum ada resep" : "Komposisi resep kosong",
      };
      byMenu.set(key, entry);
    } else if (r.cost_status === "missing_recipe") {
      entry.reason = "missing_recipe";
      entry.reasonLabel = "Belum ada resep";
    }

    entry.qtySold += Number(r.qty_sold ?? 0);
    if (r.sale_date && !entry.saleDates.includes(r.sale_date)) {
      entry.saleDates.push(r.sale_date);
    }
  }

  return [...byMenu.values()]
    .map((m) => ({
      ...m,
      qtySold: Math.round(m.qtySold * 1000) / 1000,
      saleDates: [...m.saleDates].sort(),
    }))
    .sort(
      (a, b) =>
        (a.reason === b.reason ? 0 : a.reason === "missing_recipe" ? -1 : 1) ||
        b.qtySold - a.qtySold ||
        a.outletName.localeCompare(b.outletName, "id") ||
        a.itemName.localeCompare(b.itemName, "id"),
    );
}

function priorityRankObsolete(kind: GmObsoleteIngredient["priorityKind"]): number {
  if (kind === "minuman") return 0;
  if (kind === "nonaktif_xxx") return 1;
  return 2;
}

function extractSafeMenuNames(alert: VhpInventoryAuditAlertRow): string[] {
  const raw = alert.details?.menus;
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.itemName === "string" ? rec.itemName.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
    if (names.length >= 4) break;
  }
  return names;
}

/**
 * Memisahkan temuan audit malam VHP menjadi bahan resep kode lama dan barang kode sementara.
 * Selisih audit stok/transfer (`opening_mismatch`, `balance_drift`, `receiving_mismatch`, `transfer_mismatch`)
 * tidak ditampilkan di Pantauan Harian untuk menghindari alarm palsu pemakaian harian HK/Spa/Engineering.
 * Seluruh angka rupiah dari `details` dibuang total.
 */
export function summarizeInventoryAuditAlerts(alerts: readonly VhpInventoryAuditAlertRow[]): {
  obsoleteIngredients: GmObsoleteIngredient[];
  tempCodeItems: GmTempCodeItem[];
} {
  const dedup = new Map<string, VhpInventoryAuditAlertRow>();
  for (const row of alerts) {
    const key = `${row.category}|${row.store ?? "global"}|${row.item_code ?? row.id}`;
    const prev = dedup.get(key);
    if (!prev || row.audit_date > prev.audit_date) {
      dedup.set(key, row);
    }
  }
  const latestRows = [...dedup.values()];

  const obsoleteIngredients: GmObsoleteIngredient[] = [];
  const tempCodeItems: GmTempCodeItem[] = [];

  for (const row of latestRows) {
    if (row.category === "obsolete_recipe_ingredient") {
      // Bahan segar belanja pasar harian (DML non-stok) dipisahkan di UI CHECK COGS agar tidak membanjiri tugas perbaikan VHP.
      const hasDmlMeta = row.details?.is_fresh_dml !== undefined || row.details?.subgroup_no !== undefined;
      if (
        hasDmlMeta &&
        isFreshMarketDmlIngredient({
          itemCode: row.item_code,
          itemName: row.item_name,
          details: row.details,
        })
      ) {
        continue;
      }
      const code = row.item_code?.trim() || "-";
      const name = row.item_name?.trim() || code;
      const isXxx = /xxx/i.test(name);
      const isBev = code.startsWith("22");
      const priorityKind: GmObsoleteIngredient["priorityKind"] = isXxx
        ? "nonaktif_xxx"
        : isBev
          ? "minuman"
          : "belum_di_stok";
      const priorityLabel =
        priorityKind === "nonaktif_xxx"
          ? "Kode nonaktif (xxx)"
          : priorityKind === "minuman"
            ? "Minuman (prioritas)"
            : "Belum ada di stok VHP";
      const outlets = Array.isArray(row.details?.outlets)
        ? (row.details.outlets as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
      const unit = typeof row.details?.unit === "string" && row.details.unit.trim() ? row.details.unit.trim() : null;

      obsoleteIngredients.push({
        id: row.id,
        itemCode: code,
        itemName: name,
        unit,
        qtyUsed: row.sheet_qty !== null && Number.isFinite(row.sheet_qty) ? row.sheet_qty : null,
        outlets,
        menuNames: extractSafeMenuNames(row),
        priorityKind,
        priorityLabel,
      });
    } else if (row.category === "unmatched_code") {
      tempCodeItems.push({
        id: row.id,
        store: row.store,
        storeLabel: row.store ? storeDisplayName(row.store) : "-",
        itemCode: row.item_code?.trim() || "-",
        itemName: row.item_name?.trim() || "-",
        sheetQty: row.sheet_qty !== null && Number.isFinite(row.sheet_qty) ? row.sheet_qty : null,
      });
    }
  }

  obsoleteIngredients.sort(
    (a, b) =>
      priorityRankObsolete(a.priorityKind) - priorityRankObsolete(b.priorityKind) ||
      (b.qtyUsed ?? 0) - (a.qtyUsed ?? 0) ||
      a.itemName.localeCompare(b.itemName, "id"),
  );

  tempCodeItems.sort(
    (a, b) => a.storeLabel.localeCompare(b.storeLabel, "id") || a.itemName.localeCompare(b.itemName, "id"),
  );

  return { obsoleteIngredients, tempCodeItems };
}

/** Mengubah Outgoing manual yang belum masuk VHP menjadi baris siap baca tanpa kategori terbalik "Hanya di VHP" (ADR-015 §3.2). */
export function mapOutgoingDiscrepancies(
  rows: readonly OutgoingDay1To8Discrepancy[],
  dbDepartments?: Readonly<Record<string, string>> | null,
): GmOutgoingDiscrepancy[] {
  return rows
    .filter((d) => d.kind !== "only_vhp")
    .map((d) => {
      const actorUsernames = [...(d.actorUsernames ?? [])];
      const actorLabel = formatOutgoingActorNames(actorUsernames);
      const actorDepartmentLabel = formatActorDepartments(actorUsernames, dbDepartments);
      return {
        key: d.key,
        transferDate: d.transferDate,
        fromStore: d.fromStore,
        toStore: d.toStore,
        fromStoreLabel: storeDisplayName(d.fromStore),
        toStoreLabel: storeDisplayName(d.toStore),
        itemCode: d.itemCode,
        itemName: d.itemName,
        unit: d.unit,
        manualQty: d.manualQty,
        vhpQty: d.vhpQty,
        diffQty: d.diffQty,
        kind: d.kind,
        kindLabel: d.kind === "qty_mismatch" ? "Jumlah berbeda" : "Belum diinput di VHP",
        docNos: d.docNos,
        actorUsernames,
        actorLabel,
        departmentLabel: actorDepartmentLabel,
        summarySentence: formatOutgoingMissingVhpSentence(d),
      };
    });
}

/**
 * Membangun ringkasan progres DML & pembelian di luar DML secara murni non-rupiah.
 * Seluruh kolom nominal harga & nilai rupiah dibuang di lapisan ini.
 */
export function buildGmDmlSummary(
  activeSheet: Pick<DmlSheetSummary, "sheet_name" | "list_date"> | null,
  reconciliation: DmlVhpReconciliationResult | null,
): GmPurchasingSection {
  if (!activeSheet || !reconciliation) {
    return {
      hasActiveSheet: false,
      sheetName: null,
      listDate: null,
      windowStart: null,
      windowEnd: null,
      totalUniqueItems: 0,
      purchasedItemCount: 0,
      unpurchasedCount: 0,
      partialCount: 0,
      overCount: 0,
      fulfillmentRatePct: null,
      outsideDmlCount: 0,
      vhpLatestPurchaseDate: null,
      outlets: [],
      unpurchasedItems: [],
      outsideItems: [],
    };
  }

  const outlets: GmDmlOutletProgress[] = reconciliation.outlets
    .map((o) => ({
      outlet: o.outlet,
      requestedCount: o.lineCount,
      purchasedCount: o.purchasedLines,
      unpurchasedCount: o.unpurchasedLines,
      fulfillmentPct: o.fulfillmentPct,
    }))
    .sort(
      (a, b) =>
        b.unpurchasedCount - a.unpurchasedCount ||
        b.requestedCount - a.requestedCount ||
        a.outlet.localeCompare(b.outlet, "id"),
    );

  const unpurchasedItems: GmDmlUnpurchasedItem[] = reconciliation.items
    .filter((it) => it.status === "unpurchased")
    .map((it) => ({
      key: it.key,
      itemCode: it.itemCode,
      itemName: it.itemName,
      unit: it.dmlUnit,
      qtyRequested: it.dmlQty,
      outlets: it.outletNames,
      outletBreakdown: it.outlets.map((o) => ({ outlet: o.outlet, qtyReq: o.qtyReq })),
      channels: it.dmlChannels,
      notes: it.dmlNotes,
    }))
    .sort(
      (a, b) =>
        b.outlets.length - a.outlets.length ||
        (b.qtyRequested ?? 0) - (a.qtyRequested ?? 0) ||
        a.itemName.localeCompare(b.itemName, "id"),
    );

  const outsideItems: GmDmlOutsideItem[] = reconciliation.outsideDml
    .map((o) => ({
      artNo: o.artNo,
      description: o.description,
      unit: o.unit,
      vhpQty: o.vhpQty,
      dates: o.dates,
      suppliers: o.suppliers,
      receiptCount: o.receiptCount,
    }))
    .sort(
      (a, b) =>
        b.vhpQty - a.vhpQty ||
        b.receiptCount - a.receiptCount ||
        a.description.localeCompare(b.description, "id"),
    );

  return {
    hasActiveSheet: true,
    sheetName: activeSheet.sheet_name,
    listDate: String(activeSheet.list_date).slice(0, 10),
    windowStart: reconciliation.summary.windowStart,
    windowEnd: reconciliation.summary.windowEnd,
    totalUniqueItems: reconciliation.summary.dmlUniqueItemCount,
    purchasedItemCount: reconciliation.summary.purchasedItemCount,
    unpurchasedCount: reconciliation.summary.unpurchasedCount,
    partialCount: reconciliation.summary.lessCount,
    overCount: reconciliation.summary.moreCount,
    fulfillmentRatePct: reconciliation.summary.fulfillmentRatePct,
    outsideDmlCount: reconciliation.summary.outsideDmlCount,
    vhpLatestPurchaseDate: reconciliation.summary.vhpLatestPurchaseDate,
    outlets,
    unpurchasedItems,
    outsideItems,
  };
}

const SHORT_MONTHS_ID = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
] as const;

function formatShortMonthId(periodMonth: string): string {
  const m = Number(periodMonth.slice(5, 7));
  const y = periodMonth.slice(0, 4);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !/^\d{4}$/.test(y)) return periodMonth;
  return `${SHORT_MONTHS_ID[m - 1]} ${y}`;
}

export interface NegativeStockRawRow {
  store: string;
  period_month?: string | null;
  item_code: string;
  item_name: string;
  unit: string | null;
  stock_akhir: number | string | null;
}

/** Mengelompokkan item stok minus lintas 19 departemen aktif dari satu kueri gabungan (memilih bulan terbaru <= requestedPeriodMonth per departemen). */
export function summarizeNegativeStocks(
  rows: readonly NegativeStockRawRow[],
  requestedPeriodMonth?: string | null,
): {
  totalNegativeItems: number;
  affectedDepartmentCount: number;
  departments: GmNegativeStockDepartment[];
} {
  const allowedSet = new Set<string>(TRANSFER_DESTINATION_STORES);
  // Pastikan tiap departemen hanya mengambil 1 bulan terbaru (<= requestedPeriodMonth) bila baris lintas bulan ikut masuk.
  const latestMonthByStore = new Map<WebStockStore, string>();
  for (const r of rows) {
    if (!allowedSet.has(r.store) || !isWebStockStore(r.store)) continue;
    const pm = r.period_month ? String(r.period_month).slice(0, 10) : null;
    if (!pm || !/^\d{4}-\d{2}-01$/.test(pm)) continue;
    if (requestedPeriodMonth && pm > requestedPeriodMonth) continue;
    const prev = latestMonthByStore.get(r.store);
    if (!prev || pm > prev) latestMonthByStore.set(r.store, pm);
  }

  const byStore = new Map<WebStockStore, GmNegativeStockItem[]>();

  for (const r of rows) {
    if (!allowedSet.has(r.store) || !isWebStockStore(r.store)) continue;
    const pm = r.period_month ? String(r.period_month).slice(0, 10) : null;
    const latestPm = latestMonthByStore.get(r.store);
    if (pm && requestedPeriodMonth && pm > requestedPeriodMonth) continue;
    if (pm && latestPm && pm !== latestPm) continue;

    const stockAkhir = Number(r.stock_akhir ?? 0);
    if (!Number.isFinite(stockAkhir) || stockAkhir >= 0) continue;
    const list = byStore.get(r.store) ?? [];
    list.push({
      itemCode: String(r.item_code ?? "").trim(),
      itemName: String(r.item_name ?? r.item_code ?? "").trim(),
      unit: r.unit ? String(r.unit).trim() || null : null,
      stockAkhir: Math.round(stockAkhir * 1000) / 1000,
    });
    byStore.set(r.store, list);
  }

  const departments: GmNegativeStockDepartment[] = [...byStore.entries()]
    .map(([store, items]) => {
      items.sort((a, b) => a.stockAkhir - b.stockAkhir || a.itemName.localeCompare(b.itemName, "id"));
      const sourcePeriodMonth = latestMonthByStore.get(store) ?? requestedPeriodMonth ?? null;
      const isPreviousMonth = Boolean(
        requestedPeriodMonth && sourcePeriodMonth && sourcePeriodMonth < requestedPeriodMonth,
      );
      return {
        store,
        storeLabel: storeDisplayName(store),
        href: `/data-sheets?tab=${store}`,
        itemCount: items.length,
        worstStock: items[0]?.stockAkhir ?? 0,
        items,
        ...(sourcePeriodMonth ? { sourcePeriodMonth } : {}),
        ...(isPreviousMonth ? { isPreviousMonth: true } : {}),
      };
    })
    .sort(
      (a, b) =>
        b.itemCount - a.itemCount ||
        a.worstStock - b.worstStock ||
        a.storeLabel.localeCompare(b.storeLabel, "id"),
    );

  const totalNegativeItems = departments.reduce((sum, d) => sum + d.itemCount, 0);
  return {
    totalNegativeItems,
    affectedDepartmentCount: departments.length,
    departments,
  };
}

export interface ManualMovementRawRow {
  store: string;
  movement_date: string;
  qty_in: number | string | null;
  qty_out: number | string | null;
  movement_kind?: string | null;
}

/** Menghitung kepatuhan input harian manual khusus 4 departemen input manual (Engineering, HK, Kitchen, Spa). */
export function summarizeManualInputCompliance(
  rows: readonly ManualMovementRawRow[],
  todayIso: string,
): {
  staleCount: number;
  rows: GmManualInputComplianceRow[];
} {
  const stats = new Map<WebStockStore, { lastDate: string | null; count: number }>();
  for (const store of MANUAL_OUT_ALLOWED_STORES) {
    stats.set(store, { lastDate: null, count: 0 });
  }

  for (const r of rows) {
    if (!isWebStockStore(r.store)) continue;
    const bucket = stats.get(r.store);
    if (!bucket) continue;
    const kind = r.movement_kind?.trim() || "legacy";
    if (AUTO_OR_TRANSFER_KINDS.has(kind)) continue;
    const qtyIn = Number(r.qty_in ?? 0);
    const qtyOut = Number(r.qty_out ?? 0);
    if (!(qtyIn > 0 || qtyOut > 0)) continue;

    const date = String(r.movement_date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > todayIso) continue;
    bucket.count += 1;
    if (!bucket.lastDate || date > bucket.lastDate) {
      bucket.lastDate = date;
    }
  }

  const out: GmManualInputComplianceRow[] = MANUAL_OUT_ALLOWED_STORES.map((store) => {
    const entry = stats.get(store) ?? { lastDate: null, count: 0 };
    const daysSince = entry.lastDate ? Math.max(0, daysBetween(entry.lastDate, todayIso)) : null;
    const isOk = daysSince !== null && daysSince <= 1;
    const status: "ok" | "stale" = isOk ? "ok" : "stale";
    let statusLabel: string;
    if (daysSince === 0) {
      statusLabel = "Sudah input hari ini";
    } else if (daysSince === 1) {
      statusLabel = "Sudah input kemarin";
    } else if (daysSince !== null) {
      statusLabel = `Belum ada input ${daysSince} hari`;
    } else {
      statusLabel = "Belum ada input 2+ hari";
    }

    return {
      store,
      storeLabel: storeDisplayName(store),
      href: `/data-sheets?tab=${store}`,
      lastInputDate: entry.lastDate,
      daysSinceLastInput: daysSince,
      entryCount7d: entry.count,
      status,
      statusLabel,
    };
  }).sort(
    (a, b) =>
      (a.status === b.status ? 0 : a.status === "stale" ? -1 : 1) ||
      (b.daysSinceLastInput ?? 999) - (a.daysSinceLastInput ?? 999) ||
      a.storeLabel.localeCompare(b.storeLabel, "id"),
  );

  return {
    staleCount: out.filter((r) => r.status === "stale").length,
    rows: out,
  };
}

function workOrderPriorityRank(item: { isOverdue: boolean; isUrgent: boolean; isUnreceived: boolean }): number {
  if (item.isOverdue && item.isUrgent) return 0;
  if (item.isOverdue) return 1;
  if (item.isUrgent) return 2;
  if (item.isUnreceived) return 3;
  return 4;
}

/** Menyaring & memprioritaskan WO/pekerjaan Engineering yang terlambat, urgent, atau belum diterima. */
export function summarizeEngineeringWorkOrders(
  jobs: readonly EngJob[],
  todayIso: string,
): {
  attentionCount: number;
  overdueCount: number;
  urgentCount: number;
  unreceivedCount: number;
  openTotalCount: number;
  items: GmWorkOrderAttentionItem[];
} {
  let openTotalCount = 0;
  let overdueCount = 0;
  let urgentCount = 0;
  let unreceivedCount = 0;
  const items: GmWorkOrderAttentionItem[] = [];

  for (const job of jobs) {
    if (job.status === "selesai") continue;
    openTotalCount += 1;

    const overdue = isOverdue(job, todayIso);
    const urgent = job.classification === "urgent";
    const unreceived = job.kind === "wo" && job.status === "masuk";

    if (overdue) overdueCount += 1;
    if (urgent) urgentCount += 1;
    if (unreceived) unreceivedCount += 1;

    if (!overdue && !urgent && !unreceived) continue;

    items.push({
      id: job.id,
      kind: job.kind,
      number: job.number,
      title: job.title,
      departmentLabel: departmentLabel(job.department, job.department_other),
      location: job.location,
      status: job.status,
      statusLabel: requesterStatusLabel(job.kind, job.status),
      engineeringStatusLabel: statusLabel(job.kind, job.status),
      classification: job.classification,
      isUrgent: urgent,
      isOverdue: overdue,
      isUnreceived: unreceived,
      dueDate: job.due_date,
      dueLabel: dueText(job, todayIso),
      jobDate: job.job_date,
      createdAt: job.created_at,
      href: `/engineering/${job.id}`,
    });
  }

  items.sort(
    (a, b) =>
      workOrderPriorityRank(a) - workOrderPriorityRank(b) ||
      (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31") ||
      a.createdAt.localeCompare(b.createdAt),
  );

  return {
    attentionCount: items.length,
    overdueCount,
    urgentCount,
    unreceivedCount,
    openTotalCount,
    items,
  };
}

/** Memetakan nama entitas registri Sanghyang menjadi nama outlet sehari-hari yang ringkas. */
export function friendlyOwnOutletName(competitorName: string): string {
  if (/sunset\s+grill/i.test(competitorName)) return "Sunset Grill";
  if (/dragon\s+beach\s+club/i.test(competitorName)) return "Dragon Beach Club";
  if (/d['’]?bistro/i.test(competitorName)) return "D'Bistro";
  if (/d['’]?bar/i.test(competitorName)) return "D'Bar & Karaoke";
  if (/d['’]?spa/i.test(competitorName)) return "D'Spa";
  if (/sanghyang/i.test(competitorName)) return "Kamar & Resort";
  return competitorName.replace(/\s*\(Sanghyang\)\s*/gi, "").trim() || "Resort";
}

function sanitizePublicSource(raw: string | null | undefined): string {
  const cleaned = String(raw ?? "")
    .replace(AI_OR_CRAWLER_TOKEN_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "Ulasan tamu";
}

function buildReviewExcerpt(title: string | null | undefined, text: string | null | undefined): string {
  const cleanTitle = (title ?? "").replace(/\s+/g, " ").trim();
  const cleanText = (text ?? "").replace(/\s+/g, " ").trim();
  const combined =
    cleanTitle && cleanText && !cleanText.toLowerCase().startsWith(cleanTitle.toLowerCase())
      ? `${cleanTitle} — ${cleanText}`
      : cleanText || cleanTitle || "(Ulasan tanpa catatan teks)";
  if (combined.length <= 240) return combined;
  return `${combined.slice(0, 237).trimEnd()}…`;
}

function filterPublicReviewThemes(themes: readonly string[]): string[] {
  return visibleThemes([...themes]).filter(
    (t) => !INTERNAL_OUTLET_SLUGS.has(t.toLowerCase()) && !AI_OR_CRAWLER_TOKEN_RE.test(t),
  );
}

/** Membentuk pesan WhatsApp siap kirim ke Pak Trian (VHP & Resep), murni tanpa nominal rupiah. */
export function formatWaFollowUpPakTrian(section: GmPakTrianSection, todayIso: string): string {
  const dateLabel = formatTanggal(todayIso, "long");
  const lines: string[] = [`*Pantauan VHP & Resep — ${dateLabel}*`];

  const hasIssues =
    section.missingMenus.length > 0 ||
    section.obsoleteIngredients.length > 0 ||
    section.tempCodeItems.length > 0 ||
    section.outgoingDiscrepancies.length > 0;

  if (!hasIssues) {
    lines.push(
      "Halo Pak Trian, pantauan VHP hari ini aman: semua menu terjual sudah punya resep dan tidak ada Outgoing manual yang belum masuk VHP.",
    );
    return lines.join("\n");
  }

  lines.push("Halo Pak Trian, mohon bantuannya untuk pengecekan VHP berikut:");

  let secNo = 1;
  if (section.missingMenus.length > 0) {
    lines.push("", `*${secNo}. Menu Terjual Belum Ada Resep (${section.missingRecipeCount} menu)*`);
    secNo += 1;
    for (const m of section.missingMenus.slice(0, 15)) {
      lines.push(`- ${m.outletName}: ${m.itemName} (#${m.artNo}, terjual ${fmtQty(m.qtySold)} porsi)`);
    }
    if (section.missingMenus.length > 15) {
      lines.push(`...dan ${section.missingMenus.length - 15} menu lainnya (lihat di Check COGS).`);
    }
  }

  if (section.obsoleteIngredients.length > 0) {
    lines.push("", `*${secNo}. Bahan Resep Kode Lama / Belum Ada Stok (${section.obsoleteIngredientCount} bahan)*`);
    secNo += 1;
    for (const item of section.obsoleteIngredients.slice(0, 15)) {
      const outletText = item.outlets.length > 0 ? ` [${item.outlets.slice(0, 2).join(", ")}]` : "";
      lines.push(`- ${item.itemCode} ${item.itemName}${outletText} — ${item.priorityLabel}`);
    }
    if (section.obsoleteIngredientCount > 15) {
      lines.push(`...dan ${section.obsoleteIngredientCount - 15} bahan lainnya (lihat di Check COGS).`);
    }
  }

  if (section.tempCodeItems.length > 0) {
    lines.push("", `*${secNo}. Barang Berkode Sementara (${section.tempCodeCount} barang)*`);
    secNo += 1;
    for (const item of section.tempCodeItems.slice(0, 10)) {
      lines.push(`- ${item.storeLabel}: ${item.itemCode} — ${item.itemName}`);
    }
    if (section.tempCodeCount > 10) {
      lines.push(`...dan ${section.tempCodeCount - 10} barang lainnya (lihat di Check COGS).`);
    }
  }

  const totalOutgoing = section.outgoingDiscrepancies.length;
  if (totalOutgoing > 0) {
    lines.push("", `*${secNo}. Outgoing Manual Belum Masuk VHP (${totalOutgoing} temuan)*`);
    for (const out of section.outgoingDiscrepancies.slice(0, 10)) {
      lines.push(`- ${out.summarySentence}`);
    }
    if (totalOutgoing > 10) {
      lines.push(`...dan ${totalOutgoing - 10} Outgoing manual lainnya di Daily Inventory.`);
    }
  }

  lines.push("", "Terima kasih.");
  return lines.join("\n");
}

/** Membentuk pesan WhatsApp siap kirim ke tim Pembelian & Gudang (DML), murni tanpa nominal rupiah. */
export function formatWaFollowUpPurchasing(
  section: GmPurchasingSection,
  todayIso: string,
  outletFilter?: string | null,
): string {
  const dateLabel = formatTanggal(todayIso, "long");
  const cleanOutlet = outletFilter && outletFilter !== "all" ? outletFilter.trim() : null;
  const lines: string[] = [`*Tindak Lanjut DML & Pembelian — ${dateLabel}*`];

  if (!section.hasActiveSheet || !section.listDate) {
    lines.push("Belum ada lembar DML aktif untuk ditindaklanjuti hari ini.");
    return lines.join("\n");
  }

  const windowText =
    section.windowStart && section.windowEnd
      ? ` (cek pembelian VHP ${formatDateID(section.windowStart)} s.d. ${formatDateID(section.windowEnd)})`
      : "";
  lines.push(`Lembar DML: ${formatTanggal(section.listDate, "short")}${windowText}`);
  if (cleanOutlet) {
    lines.push(`Fokus outlet: ${cleanOutlet}`);
  }

  const filteredUnpurchased = cleanOutlet
    ? section.unpurchasedItems.filter((it) => it.outlets.includes(cleanOutlet))
    : section.unpurchasedItems;

  const pctText = section.fulfillmentRatePct !== null ? `${section.fulfillmentRatePct}%` : "-";
  lines.push(
    `Progres keseluruhan: ${section.purchasedItemCount}/${section.totalUniqueItems} barang sudah dibeli (${pctText}), belum dibeli ${filteredUnpurchased.length} barang${cleanOutlet ? ` untuk ${cleanOutlet}` : ""}, di luar DML ${section.outsideDmlCount} barang.`,
  );

  if (filteredUnpurchased.length > 0) {
    lines.push("", `*Barang Belum Dibeli (${filteredUnpurchased.length}):*`);
    for (const item of filteredUnpurchased.slice(0, 20)) {
      const qtyPart =
        item.qtyRequested !== null ? ` (${fmtQty(item.qtyRequested)}${item.unit ? ` ${item.unit}` : ""})` : "";
      const outletPart = cleanOutlet ? "" : ` — ${item.outlets.join(", ")}`;
      lines.push(`- ${item.itemName}${qtyPart}${outletPart}`);
    }
    if (filteredUnpurchased.length > 20) {
      lines.push(`...dan ${filteredUnpurchased.length - 20} barang lainnya di tab DML.`);
    }
  }

  if (!cleanOutlet && section.outsideItems.length > 0) {
    lines.push("", `*Pembelian di Luar DML (${section.outsideDmlCount}):*`);
    for (const item of section.outsideItems.slice(0, 10)) {
      const unitPart = item.unit ? ` ${item.unit}` : "";
      const supplierPart = item.suppliers.length > 0 ? `, ${item.suppliers[0]}` : "";
      lines.push(`- ${item.description} (${fmtQty(item.vhpQty)}${unitPart}${supplierPart})`);
    }
    if (section.outsideDmlCount > 10) {
      lines.push(`...dan ${section.outsideDmlCount - 10} barang lainnya di tab DML.`);
    }
  }

  if (filteredUnpurchased.length === 0 && (cleanOutlet || section.outsideItems.length === 0)) {
    lines.push("", `Seluruh permintaan DML${cleanOutlet ? ` untuk ${cleanOutlet}` : ""} sudah terealisasi.`);
    return lines.join("\n");
  }

  lines.push("", "Mohon update progres pembeliannya. Terima kasih.");
  return lines.join("\n");
}

/** Membentuk pesan WhatsApp siap kirim ke Kepala Departemen & Engineering, murni tanpa nominal rupiah. */
export function formatWaFollowUpDepartments(section: GmDepartmentsSection, todayIso: string): string {
  const dateLabel = formatTanggal(todayIso, "long");
  const lines: string[] = [`*Tindak Lanjut Departemen & Engineering — ${dateLabel}*`];

  const staleStores = section.manualInputCompliance.filter((r) => r.status === "stale");
  const activeMrs = section.recentMaterialRequests.filter((m) => m.status !== "barang_datang").slice(0, 8);

  const hasIssues =
    section.negativeStockDepartments.length > 0 ||
    staleStores.length > 0 ||
    section.attentionWorkOrders.length > 0 ||
    activeMrs.length > 0;

  if (!hasIssues) {
    lines.push(
      "Pantauan departemen dan Engineering hari ini aman: tidak ada stok minus, semua input harian rutin terjaga, dan tidak ada WO terlambat atau urgent.",
    );
    return lines.join("\n");
  }

  lines.push("Mohon tindak lanjut dari masing-masing Kepala Departemen dan Engineering:");

  let secNo = 1;
  if (section.negativeStockDepartments.length > 0) {
    lines.push(
      "",
      `*${secNo}. Stok Minus (${section.totalNegativeItems} barang di ${section.affectedDepartmentCount} departemen)*`,
    );
    secNo += 1;
    for (const dept of section.negativeStockDepartments.slice(0, 12)) {
      const sample = dept.items
        .slice(0, 2)
        .map((it) => `${it.itemName} (${fmtQty(it.stockAkhir)}${it.unit ? ` ${it.unit}` : ""})`)
        .join(", ");
      const prevHint =
        dept.isPreviousMonth && dept.sourcePeriodMonth
          ? ` [data ${formatShortMonthId(dept.sourcePeriodMonth)}]`
          : "";
      lines.push(`- ${dept.storeLabel}${prevHint}: ${dept.itemCount} barang minus${sample ? ` — mis. ${sample}` : ""}`);
    }
    if (section.negativeStockDepartments.length > 12) {
      lines.push(`...dan ${section.negativeStockDepartments.length - 12} departemen lainnya.`);
    }
  }

  if (staleStores.length > 0) {
    lines.push("", `*${secNo}. Input Harian Belum Terisi (${staleStores.length} departemen)*`);
    secNo += 1;
    for (const row of staleStores) {
      const lastText = row.lastInputDate ? ` (terakhir ${formatTanggal(row.lastInputDate, "short")})` : "";
      lines.push(`- ${row.storeLabel}: ${row.statusLabel}${lastText}`);
    }
  }

  if (section.attentionWorkOrders.length > 0) {
    lines.push("", `*${secNo}. Work Order Perlu Perhatian (${section.woAttentionCount} WO)*`);
    secNo += 1;
    for (const wo of section.attentionWorkOrders.slice(0, 12)) {
      const flags: string[] = [];
      if (wo.isUrgent) flags.push("URGENT");
      if (wo.isOverdue) flags.push("Terlambat");
      if (wo.isUnreceived) flags.push("Belum diterima");
      const flagText = flags.length > 0 ? `[${flags.join(" · ")}] ` : "";
      lines.push(`- ${wo.number} ${flagText}${wo.departmentLabel}: ${wo.title} (${wo.statusLabel}, ${wo.dueLabel})`);
    }
    if (section.attentionWorkOrders.length > 12) {
      lines.push(`...dan ${section.attentionWorkOrders.length - 12} WO lainnya di Riwayat WO.`);
    }
  }

  if (activeMrs.length > 0) {
    lines.push("", `*${secNo}. Material Request Menunggu Proses (${activeMrs.length})*`);
    for (const mr of activeMrs) {
      lines.push(`- ${mr.number} (${mr.departmentLabel}) — peminta ${mr.requestedBy} · ${mr.statusLabel}`);
    }
  }

  lines.push("", "Mohon segera ditindaklanjuti masing-masing PIC. Terima kasih.");
  return lines.join("\n");
}

function isMissingColumnError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "42703" || err.code === "PGRST204") return true;
  return /column .* does not exist|could not find the ['"]?\w+['"]? column/i.test(err.message ?? "");
}

function isMissingRelationError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "PGRST205") return true;
  return /does not exist|could not find the table|schema cache/i.test(err.message ?? "");
}

interface RawMrRow {
  id: string;
  job_id: string | null;
  number: string;
  mr_date: string;
  requested_by: string;
  department?: string | null;
  department_other?: string | null;
  status: string;
  created_by: string;
  created_at: string;
}

async function queryRecentMaterialRequests(
  supabase: Awaited<ReturnType<typeof createClient>>,
  propertyId: string,
): Promise<RawMrRow[]> {
  const fullSelect =
    "id, job_id, number, mr_date, requested_by, department, department_other, status, created_by, created_at";
  const legacySelect = "id, job_id, number, mr_date, requested_by, status, created_by, created_at";

  const fullRes = await supabase
    .from("eng_material_requests")
    .select(fullSelect)
    .eq("property_id", propertyId)
    .order("created_at", { ascending: false })
    .limit(MAX_RECENT_MRS);

  let data: unknown[] | null = fullRes.data as unknown[] | null;
  let error = fullRes.error;

  if (error && isMissingColumnError(error)) {
    // ZERO-FALLBACK: migrasi 0132 (kolom department & department_other pada eng_material_requests)
    // mungkin belum terpasang di lingkungan target; baca kolom dasar 0098 secara eksplisit.
    const legacyRes = await supabase
      .from("eng_material_requests")
      .select(legacySelect)
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false })
      .limit(MAX_RECENT_MRS);
    data = legacyRes.data as unknown[] | null;
    error = legacyRes.error;
  }

  if (error) {
    if (isMissingRelationError(error)) {
      // ZERO-FALLBACK: tabel eng_material_requests belum ada di lingkungan lama; kembalikan kosong.
      return [];
    }
    throw new Error(`Daftar Material Request gagal dibaca: ${error.message}`);
  }

  return (data ?? []) as RawMrRow[];
}

interface NegativeStockQueryResult {
  rows: NegativeStockRawRow[];
  previousMonthStores: GmNegativeStockPreviousMonthStore[];
}

async function queryNegativeStockRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  propertyId: string,
  periodMonth: string,
): Promise<NegativeStockQueryResult> {
  // Cari bulan aktif terbaru (<= requestedMonth) per departemen dari sheet_hk_months (tabel kecil, 1 baris/store/bulan)
  // agar pada pagi 1 Jan sebelum bulan baru dibuka, GM tidak mendapat status "0 barang minus · Aman" palsu.
  const latestMonthByStore = new Map<WebStockStore, string>();
  const allowedSet = new Set<string>(TRANSFER_DESTINATION_STORES);

  const buildMonthsQuery = () => {
    const base = supabase
      .from("sheet_hk_months")
      .select("store, period_month")
      .eq("property_id", propertyId)
      .in("store", [...TRANSFER_DESTINATION_STORES]);
    const bounded =
      typeof (base as { lte?: unknown }).lte === "function" ? base.lte("period_month", periodMonth) : base;
    return bounded.order("period_month", { ascending: false });
  };

  let monthRows: Array<{ store?: string | null; period_month?: string | null }> = [];
  const monthsProbe = buildMonthsQuery();
  if (typeof (monthsProbe as { range?: unknown }).range === "function") {
    const seenStores = new Set<string>();
    for (let from = 0; ; from += 1000) {
      const pageRes = await buildMonthsQuery().range(from, from + 999);
      if (pageRes.error) {
        if (isMissingRelationError(pageRes.error)) {
          monthRows = [];
          break;
        }
        throw new Error(`Daftar bulan stok departemen gagal dibaca: ${pageRes.error.message}`);
      }
      const chunk = (pageRes.data ?? []) as Array<{ store?: string | null; period_month?: string | null }>;
      monthRows.push(...chunk);
      for (const r of chunk) {
        const st = String(r.store ?? "");
        const pm = String(r.period_month ?? "").slice(0, 10);
        if (allowedSet.has(st) && /^\d{4}-\d{2}-01$/.test(pm) && pm <= periodMonth) {
          seenStores.add(st);
        }
      }
      // Karena terurut period_month DESC, begitu seluruh 19 store aktif sudah menemukan bulan terbarunya
      // (atau halaman terakhir < 1000), pembacaan halaman berikutnya tidak lagi diperlukan.
      if (chunk.length < 1000 || seenStores.size >= allowedSet.size) break;
    }
  } else {
    const monthsRes = await monthsProbe.limit(1000);
    if (monthsRes.error && !isMissingRelationError(monthsRes.error)) {
      throw new Error(`Daftar bulan stok departemen gagal dibaca: ${monthsRes.error.message}`);
    }
    monthRows = (monthsRes.data ?? []) as Array<{ store?: string | null; period_month?: string | null }>;
  }

  for (const row of monthRows) {
    const store = String(row.store ?? "");
    const pm = String(row.period_month ?? "").slice(0, 10);
    if (!allowedSet.has(store) || !isWebStockStore(store)) continue;
    if (!/^\d{4}-\d{2}-01$/.test(pm) || pm > periodMonth) continue;
    const prev = latestMonthByStore.get(store);
    if (!prev || pm > prev) {
      latestMonthByStore.set(store, pm);
    }
  }

  const previousMonthStores: GmNegativeStockPreviousMonthStore[] = [...latestMonthByStore.entries()]
    .filter(([, pm]) => pm < periodMonth)
    .map(([store, pm]) => ({
      store,
      storeLabel: storeDisplayName(store),
      periodMonth: pm,
    }))
    .sort((a, b) => a.storeLabel.localeCompare(b.storeLabel, "id"));

  if (latestMonthByStore.size > 0) {
    // Kelompokkan store berdasarkan bulan terbarunya dan kueri per kelompok bulan agar baris bulan lama
    // milik gudang yang sudah maju ke bulan baru (mis. 1 gudang di 2027-01, 18 gudang masih di 2026-12)
    // tidak pernah ikut tertarik dan memakan kuota limit(1000) gudang lain.
    const storesByMonth = new Map<string, WebStockStore[]>();
    for (const [store, pm] of latestMonthByStore.entries()) {
      const list = storesByMonth.get(pm) ?? [];
      list.push(store);
      storesByMonth.set(pm, list);
    }

    const monthBatches = await Promise.all(
      [...storesByMonth.entries()].map(async ([pm, stores]) => {
        const { data, error } = await supabase
          .from("sheet_hk_items")
          .select("store, period_month, item_code, item_name, unit, stock_akhir")
          .eq("property_id", propertyId)
          .in("period_month", [pm])
          .in("store", stores)
          .lt("stock_akhir", 0)
          .order("stock_akhir", { ascending: true })
          .limit(1000);

        if (error) {
          throw new Error(`Data stok minus gagal dibaca: ${error.message}`);
        }
        return (data ?? []) as unknown as NegativeStockRawRow[];
      }),
    );

    const filtered: NegativeStockRawRow[] = [];
    for (const batch of monthBatches) {
      for (const r of batch) {
        if (!allowedSet.has(r.store) || !isWebStockStore(r.store)) continue;
        const expectedMonth = latestMonthByStore.get(r.store);
        const rowMonth = r.period_month ? String(r.period_month).slice(0, 10) : null;
        if (expectedMonth && rowMonth && rowMonth !== expectedMonth) continue;
        filtered.push({
          ...r,
          period_month: rowMonth ?? expectedMonth ?? periodMonth,
        });
      }
    }
    return { rows: filtered, previousMonthStores };
  }

  // Fallback jika sheet_hk_months kosong (mis. mock tes lama atau lingkungan baru): baca langsung <= periodMonth.
  const itemsQueryBase = supabase
    .from("sheet_hk_items")
    .select("store, period_month, item_code, item_name, unit, stock_akhir")
    .eq("property_id", propertyId);

  const itemsRes =
    typeof (itemsQueryBase as { lte?: unknown }).lte === "function"
      ? await itemsQueryBase
          .lte("period_month", periodMonth)
          .in("store", [...TRANSFER_DESTINATION_STORES])
          .lt("stock_akhir", 0)
          .order("stock_akhir", { ascending: true })
          .limit(1000)
      : await itemsQueryBase
          .eq("period_month", periodMonth)
          .in("store", [...TRANSFER_DESTINATION_STORES])
          .lt("stock_akhir", 0)
          .order("stock_akhir", { ascending: true })
          .limit(1000);

  if (itemsRes.error) {
    throw new Error(`Data stok minus gagal dibaca: ${itemsRes.error.message}`);
  }

  const rawRows = (itemsRes.data ?? []) as unknown as NegativeStockRawRow[];
  const fallbackLatestByStore = new Map<WebStockStore, string>();
  for (const r of rawRows) {
    if (!allowedSet.has(r.store) || !isWebStockStore(r.store)) continue;
    const pm = r.period_month ? String(r.period_month).slice(0, 10) : null;
    if (!pm || !/^\d{4}-\d{2}-01$/.test(pm) || pm > periodMonth) continue;
    const prev = fallbackLatestByStore.get(r.store);
    if (!prev || pm > prev) fallbackLatestByStore.set(r.store, pm);
  }

  const fallbackPrevStores: GmNegativeStockPreviousMonthStore[] = [...fallbackLatestByStore.entries()]
    .filter(([, pm]) => pm < periodMonth)
    .map(([store, pm]) => ({
      store,
      storeLabel: storeDisplayName(store),
      periodMonth: pm,
    }))
    .sort((a, b) => a.storeLabel.localeCompare(b.storeLabel, "id"));

  return { rows: rawRows, previousMonthStores: fallbackPrevStores };
}

async function queryManualMovements7d(
  supabase: Awaited<ReturnType<typeof createClient>>,
  propertyId: string,
  sevenDaysAgo: string,
): Promise<ManualMovementRawRow[]> {
  const manualKindFilter = `movement_kind.is.null,movement_kind.in.(${MANUAL_MOVEMENT_KINDS.join(",")})`;
  const res = await supabase
    .from("sheet_hk_movements")
    .select("store, movement_date, qty_in, qty_out, movement_kind")
    .eq("property_id", propertyId)
    .in("store", [...MANUAL_OUT_ALLOWED_STORES])
    .gte("movement_date", sevenDaysAgo)
    .or(manualKindFilter)
    .order("movement_date", { ascending: false })
    .limit(1000);

  if (res.error && isMissingColumnError(res.error)) {
    // ZERO-FALLBACK: migrasi 0112 (kolom movement_kind) belum terpasang; baca kolom dasar 0061.
    const legacy = await supabase
      .from("sheet_hk_movements")
      .select("store, movement_date, qty_in, qty_out")
      .eq("property_id", propertyId)
      .in("store", [...MANUAL_OUT_ALLOWED_STORES])
      .gte("movement_date", sevenDaysAgo)
      .order("movement_date", { ascending: false })
      .limit(1000);
    if (legacy.error) {
      throw new Error(`Data kepatuhan input harian gagal dibaca: ${legacy.error.message}`);
    }
    return (legacy.data ?? []) as unknown as ManualMovementRawRow[];
  }

  if (res.error) {
    throw new Error(`Data kepatuhan input harian gagal dibaca: ${res.error.message}`);
  }
  return (res.data ?? []) as unknown as ManualMovementRawRow[];
}

async function queryRecentGuestComplaints(todayIso: string): Promise<GmGuestComplaintsSection> {
  const cutoffIso = addDaysIso(todayIso, -GUEST_COMPLAINT_WINDOW_DAYS);
  const cutoffDate = new Date(`${cutoffIso}T00:00:00+07:00`);

  try {
    const rows = await db.competitorReview.findMany({
      where: {
        archivedAt: null,
        ...GUEST_REVIEWS_ONLY,
        rating: { lte: 3 },
        reviewDate: { gte: cutoffDate },
        competitor: {
          active: true,
          name: { contains: "Sanghyang", mode: "insensitive" },
        },
      },
      select: {
        id: true,
        source: true,
        sourceUrl: true,
        rating: true,
        reviewDate: true,
        title: true,
        text: true,
        themes: true,
        competitor: {
          select: {
            name: true,
          },
        },
      },
      orderBy: [{ reviewDate: "desc" }, { rating: "asc" }, { externalId: "asc" }],
      take: MAX_GUEST_COMPLAINTS,
    });

    const items: GmGuestComplaint[] = rows.map((r) => ({
      id: r.id,
      outletName: friendlyOwnOutletName(r.competitor.name),
      rating: Math.round(Number(r.rating) * 10) / 10,
      reviewDate: todayISO(r.reviewDate),
      source: sanitizePublicSource(r.source),
      sourceUrl: r.sourceUrl?.trim() || null,
      excerpt: buildReviewExcerpt(r.title, r.text),
      themes: filterPublicReviewThemes(r.themes ?? []),
    }));

    return {
      available: true,
      errorMessage: null,
      windowDays: GUEST_COMPLAINT_WINDOW_DAYS,
      items,
    };
  } catch (err) {
    // ZERO-FALLBACK: basis data ulasan Market Intelligence (Prisma) terpisah dari koneksi Supabase Auth;
    // jika koneksi ulasan tidak tersedia, laporkan secara eksplisit tanpa menyamarkan sebagai 0 keluhan.
    console.warn(
      "[pantauan-harian] Gagal memuat ulasan keluhan tamu:",
      err instanceof Error ? err.message : String(err),
    );
    return {
      available: false,
      errorMessage: "Data keluhan tamu belum tersambung saat ini.",
      windowDays: GUEST_COMPLAINT_WINDOW_DAYS,
      items: [],
    };
  }
}

/**
 * Memuat seluruh data Pantauan Harian GM secara paralel (`Promise.all`) dengan 1 kueri gabungan
 * stok minus (19 departemen) dan 1 kueri kepatuhan input harian (4 departemen manual).
 */
export async function loadGmDailyMonitorData(
  propertyId: string,
  todayIso: string = todayISO(),
): Promise<GmDailyMonitorData> {
  const periodMonth = `${todayIso.slice(0, 7)}-01`;
  const sevenDaysAgo = addDaysIso(todayIso, -MANUAL_INPUT_LOOKBACK_DAYS);
  const warnings: string[] = [];
  const supabase = await createClient();

  const capture = async <T>(label: string, promise: Promise<T>, fallbackValue: T): Promise<T> => {
    try {
      return await promise;
    } catch (err) {
      // ZERO-FALLBACK: setiap kegagalan sumber dicatat di warnings agar tampil terbuka di layar, bukan diam-diam 0.
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[pantauan-harian] ${label}:`, detail);
      warnings.push(`${label} belum berhasil dimuat.`);
      return fallbackValue;
    }
  };

  // Fase 1: seluruh sumber independen jalan serentak dalam 1 gelombang Promise.all.
  const [
    vhpIndicator,
    posAuditResult,
    inventoryAlertsResult,
    outgoingDiscrepanciesRaw,
    userDepartments,
    dmlSheetsAll,
    dmlWebMeta,
    negativeStockResult,
    manualMovementRows,
    engJobs,
    recentMrRaw,
    guestComplaints,
  ] = await Promise.all([
    capture("Status tarik data VHP", getVhpCloudSyncIndicator(propertyId), null),
    capture(
      "Audit resep & penjualan kasir",
      getVhpPosDailyAuditSummary(propertyId, { dateFrom: periodMonth, dateTo: todayIso }),
      {
        schemaReady: false,
        rows: [],
        totals: {
          totalSales: 0,
          totalCogs: 0,
          costedCount: 0,
          missingRecipeCount: 0,
          packageHeaderCount: 0,
          openItemCount: 0,
        },
      },
    ),
    capture(
      "Audit stok & bahan resep VHP",
      getVhpInventoryAuditAlerts(propertyId, {
        periodMonth,
        allowedStores: TRANSFER_DESTINATION_STORES,
        includeGlobal: true,
      }),
      { schemaReady: false, periodMonth, alerts: [] },
    ),
    capture(
      "Outgoing manual belum masuk VHP",
      getOutgoingDay1To8DiscrepanciesForProperty(propertyId, todayIso, TRANSFER_DESTINATION_STORES),
      [],
    ),
    capture("Daftar departemen user", getPropertyUserDepartments(propertyId), {}),
    capture("Daftar lembar DML", getDmlSheets(propertyId), []),
    capture("Metadata lembar DML", getDmlWebMeta(propertyId), {
      schemaReady: false,
      sheetModes: {},
      sheetUpdatedAt: {},
      lineVersions: {},
    }),
    capture("Stok minus departemen", queryNegativeStockRows(supabase, propertyId, periodMonth), {
      rows: [],
      previousMonthStores: [],
    }),
    capture("Kepatuhan input harian departemen", queryManualMovements7d(supabase, propertyId, sevenDaysAgo), []),
    capture("Daftar Work Order Engineering", listJobs(propertyId), []),
    capture("Daftar Material Request terbaru", queryRecentMaterialRequests(supabase, propertyId), []),
    queryRecentGuestComplaints(todayIso),
  ]);

  // Fase 2: rincian lembar DML Google Sheet aktif terbaru + pembelian VHP jendela H+1..H+5.
  const activeDmlSheets = filterActiveGoogleSheetDml(dmlSheetsAll, dmlWebMeta.sheetModes);
  const activeDmlSheet = activeDmlSheets[0] ?? null;

  let dmlReconciliation: DmlVhpReconciliationResult | null = null;
  if (activeDmlSheet) {
    const win = computeDmlVhpWindow(activeDmlSheet.list_date);
    const [dmlLines, vhpWindowData] = await Promise.all([
      capture("Rincian barang DML terbaru", getDmlLines(propertyId, activeDmlSheet.sheet_name), []),
      capture<DmlVhpWindowData | null>(
        "Pembelian VHP untuk pencocokan DML",
        getDmlVhpPurchasesForWindow(propertyId, win.dateFrom, win.dateTo),
        null,
      ),
    ]);
    if (dmlLines.length > 0 || vhpWindowData) {
      dmlReconciliation = reconcileDmlWithVhpPurchases({
        listDate: activeDmlSheet.list_date,
        dmlLines,
        vhpPurchases: vhpWindowData?.rows ?? [],
      });
    }
  }

  // Proyeksi seluruh blok ke struktur murni non-rupiah.
  const vhpSync = classifyVhpSyncHealth(vhpIndicator, todayIso);

  const missingMenus = summarizeMissingRecipeMenus(posAuditResult.rows);
  const { obsoleteIngredients, tempCodeItems } = summarizeInventoryAuditAlerts(
    inventoryAlertsResult.alerts,
  );
  const outgoingDiscrepancies = mapOutgoingDiscrepancies(outgoingDiscrepanciesRaw, userDepartments);

  const pakTrian: GmPakTrianSection = {
    missingRecipeCount: missingMenus.length,
    obsoleteIngredientCount: obsoleteIngredients.length,
    tempCodeCount: tempCodeItems.length,
    totalCogsIssues: missingMenus.length + obsoleteIngredients.length + tempCodeItems.length,
    vhpDiffCount: outgoingDiscrepancies.length,
    missingMenus,
    obsoleteIngredients,
    tempCodeItems,
    outgoingDiscrepancies,
  };

  const purchasing = buildGmDmlSummary(activeDmlSheet, dmlReconciliation);

  const negStock = summarizeNegativeStocks(negativeStockResult.rows, periodMonth);
  const manualCompliance = summarizeManualInputCompliance(manualMovementRows, todayIso);
  const woSummary = summarizeEngineeringWorkOrders(engJobs, todayIso);

  const jobById = new Map(engJobs.map((j) => [j.id, j]));
  const recentMaterialRequests: GmRecentMaterialRequest[] = recentMrRaw.map((mr) => {
    const linkedJob = mr.job_id ? jobById.get(mr.job_id) : undefined;
    const deptText = mr.department
      ? departmentLabel(mr.department, mr.department_other)
      : linkedJob
        ? departmentLabel(linkedJob.department, linkedJob.department_other)
        : "Engineering";
    const status: MrStatus =
      mr.status === "acc" || mr.status === "barang_datang" ? mr.status : "menunggu_acc";

    return {
      id: mr.id,
      jobId: mr.job_id,
      number: mr.number,
      mrDate: String(mr.mr_date).slice(0, 10),
      requestedBy: mr.requested_by,
      departmentLabel: deptText,
      status,
      statusLabel: MR_STATUS_LABEL[status],
      isStandalone: mr.job_id === null,
      createdBy: mr.created_by,
      createdAt: mr.created_at,
      href: linkedJob && mr.job_id ? `/engineering/${mr.job_id}` : MY_MATERIAL_REQUESTS_HREF,
    };
  });

  const recentMrCount = recentMaterialRequests.filter(
    (m) => m.status !== "barang_datang" || m.mrDate >= sevenDaysAgo,
  ).length;

  const departments: GmDepartmentsSection = {
    totalNegativeItems: negStock.totalNegativeItems,
    affectedDepartmentCount: negStock.affectedDepartmentCount,
    negativeStockDepartments: negStock.departments,
    ...(negativeStockResult.previousMonthStores.length > 0
      ? { negativeStockPreviousMonthStores: negativeStockResult.previousMonthStores }
      : {}),
    staleManualInputCount: manualCompliance.staleCount,
    manualInputCompliance: manualCompliance.rows,
    woAttentionCount: woSummary.attentionCount,
    woOverdueCount: woSummary.overdueCount,
    woUrgentCount: woSummary.urgentCount,
    woUnreceivedCount: woSummary.unreceivedCount,
    woOpenTotalCount: woSummary.openTotalCount,
    attentionWorkOrders: woSummary.items,
    recentMrCount,
    recentMaterialRequests,
  };

  // Pre-compute seluruh teks WA di server agar komponen client tidak pernah mengimpor modul server-only.
  const purchasingByOutlet: Record<string, string> = {};
  for (const o of purchasing.outlets) {
    purchasingByOutlet[o.outlet] = formatWaFollowUpPurchasing(purchasing, todayIso, o.outlet);
  }
  const waTexts = {
    pakTrian: formatWaFollowUpPakTrian(pakTrian, todayIso),
    purchasing: formatWaFollowUpPurchasing(purchasing, todayIso),
    purchasingByOutlet,
    departments: formatWaFollowUpDepartments(departments, todayIso),
  };

  return {
    todayIso,
    periodMonth,
    vhpSync,
    pakTrian,
    purchasing,
    departments,
    guestComplaints,
    waTexts,
    warnings,
  };
}
