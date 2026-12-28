import { storeDisplayName, type StockItemSection, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type { PosMenuConsumptionPart } from "./recipe-cogs";
import type { InventoryAuditBalanceRow } from "./schema";
import {
  isVhpMappedDailyInventoryStore,
  mapVhpStoreToDailyInventoryStore,
  normalizeVhpArticleCode,
} from "./transform";

export type InventoryAuditCategory =
  | "opening_mismatch"
  | "balance_drift"
  | "receiving_mismatch"
  | "transfer_mismatch"
  | "unmatched_code"
  | "master_name_mismatch"
  | "obsolete_recipe_ingredient";

export type InventoryAuditSeverity = "warning" | "error";

export interface SheetItemAuditRow {
  store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  stock_awal: number;
  total_in: number;
  total_transfer_in: number;
  total_out: number;
  total_transfer_out: number;
  stock_akhir: number;
}

export interface VhpMasterAuditRow {
  item_code: string;
  item_name: string;
  unit: string | null;
  subgroup_no?: number | null;
}

const FRESH_MARKET_DML_SUBGROUPS = new Set<number>([100, 101, 103, 104]);
const FRESH_MARKET_DML_CODE_PREFIXES = ["1100", "1101", "1103", "1104"] as const;

/**
 * Mengidentifikasi bahan segar belanja pasar harian (DML non-stok gudang) secara deterministik
 * dari subgrup VHP (`zwkum` 100 Unggas, 101 Ikan/Seafood, 103 Buah Segar, 104 Sayur/Bumbu Segar)
 * atau awalan nomor artikel VHP (`1100/1101/1103/1104`) bila `subgroupNo` belum tersedia pada alert lama.
 * Kode nonaktif berawalan/memuat `xxx` selalu dikecualikan agar tetap tampil di daftar perbaikan resep VHP.
 */
export function isFreshMarketDmlIngredient(params: {
  itemCode?: string | null;
  itemName?: string | null;
  subgroupNo?: number | null;
  details?: Record<string, unknown> | null;
}): boolean {
  const name = (params.itemName ?? "").trim();
  if (name && /\bxxx\b|^xxx\b/i.test(name)) return false;

  const detailFlag = params.details?.is_fresh_dml;
  if (typeof detailFlag === "boolean") return detailFlag;

  const rawSub =
    params.subgroupNo ??
    (typeof params.details?.subgroup_no === "number"
      ? params.details.subgroup_no
      : typeof params.details?.subgroup_no === "string"
        ? Number(params.details.subgroup_no)
        : null);
  if (rawSub !== null && Number.isInteger(rawSub) && rawSub > 0) {
    return FRESH_MARKET_DML_SUBGROUPS.has(rawSub);
  }

  const normCode = normalizeVhpArticleCode(params.itemCode ?? "");
  if (!normCode || !/^\d{7}$/.test(normCode)) return false;
  return FRESH_MARKET_DML_CODE_PREFIXES.some((prefix) => normCode.startsWith(prefix));
}

export interface PosConsumptionAuditRow {
  item_code: string;
  item_name: string;
  unit: string | null;
  qty_consumed: number;
  total_cogs: number;
  target_store: WebStockStore;
  outlet_name: string;
  menu_breakdown?: readonly PosMenuConsumptionPart[];
}

const MAX_OBSOLETE_ALERT_MENUS = 15;

/** Menggabungkan rincian menu pemakai bahan (dari `menu_breakdown` JSONB) untuk disimpan pada alert bahan kode lama. */
export function aggregateObsoleteAlertMenus(
  parts: readonly PosMenuConsumptionPart[],
  maxItems = MAX_OBSOLETE_ALERT_MENUS,
): PosMenuConsumptionPart[] {
  if (!parts || parts.length === 0) return [];
  const byMenu = new Map<string, PosMenuConsumptionPart>();
  for (const m of parts) {
    if (!m || typeof m.itemName !== "string" || !m.itemName.trim()) continue;
    const artNo = Number(m.artNo) || 0;
    const recipeNo = Number(m.recipeNo) || 0;
    const key = `${artNo}:${recipeNo}:${m.itemName.trim().toLowerCase()}`;
    const prev = byMenu.get(key);
    const qtySold = Number(m.qtySold) || 0;
    const qtyConsumed = Number(m.qtyConsumed) || 0;
    const cogs = Number(m.cogs) || 0;
    if (prev) {
      prev.qtySold += qtySold;
      prev.qtyConsumed += qtyConsumed;
      prev.cogs += cogs;
    } else {
      byMenu.set(key, {
        artNo,
        itemName: m.itemName.trim(),
        recipeNo,
        qtySold,
        qtyConsumed,
        cogs,
      });
    }
  }
  return [...byMenu.values()]
    .sort((a, b) => b.cogs - a.cogs || b.qtySold - a.qtySold || a.itemName.localeCompare(b.itemName, "id"))
    .slice(0, maxItems)
    .map((m) => ({
      ...m,
      qtySold: Math.round(m.qtySold * 1000) / 1000,
      qtyConsumed: Math.round(m.qtyConsumed * 1_000_000) / 1_000_000,
      cogs: Math.round(m.cogs * 100) / 100,
    }));
}

/** Meratakan keluaran `jsonb_agg(menu_breakdown)` (array of arrays atau array datar) menjadi daftar `PosMenuConsumptionPart`. */
export function flattenAggregatedMenuBreakdowns(raw: unknown): PosMenuConsumptionPart[] {
  if (!Array.isArray(raw)) return [];
  const out: PosMenuConsumptionPart[] = [];
  const pushIfValid = (entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.itemName !== "string" || !rec.itemName.trim()) return;
    out.push({
      artNo: Number(rec.artNo) || 0,
      itemName: rec.itemName.trim(),
      recipeNo: Number(rec.recipeNo) || 0,
      qtySold: Number(rec.qtySold) || 0,
      qtyConsumed: Number(rec.qtyConsumed) || 0,
      cogs: Number(rec.cogs) || 0,
    });
  };
  for (const item of raw) {
    if (Array.isArray(item)) {
      for (const nested of item) pushIfValid(nested);
    } else {
      pushIfValid(item);
    }
  }
  return out;
}

export interface NightlyInventoryAuditInput {
  auditDate: string;
  periodMonth: string;
  fullVhpSnapshot: boolean;
  vhpBalances: ReadonlyArray<InventoryAuditBalanceRow>;
  sheetItems: ReadonlyArray<SheetItemAuditRow>;
  /** Total qty_out bertipe `out_vhp` per `${store}|${item_code}` untuk bulan aktif; dikeluarkan dari perbandingan saldo VHP. */
  sheetOutVhpByStoreItem: ReadonlyMap<string, number>;
  masterItems: ReadonlyArray<VhpMasterAuditRow>;
  posConsumption: ReadonlyArray<PosConsumptionAuditRow>;
  customMapping?: Readonly<Record<string, WebStockStore>>;
  /** Daftar divisi yang memiliki bulan aktif pada `/data-sheets`. Bila kosong/tidak diisi, diturunkan dari `sheetItems` + gudang VHP terpetakan. */
  openWebStores?: ReadonlySet<WebStockStore>;
}

export interface InventoryAuditAlertDraft {
  auditDate: string;
  periodMonth: string;
  store: WebStockStore | null;
  category: InventoryAuditCategory;
  severity: InventoryAuditSeverity;
  itemCode: string | null;
  itemName: string | null;
  sheetQty: number | null;
  vhpQty: number | null;
  deltaQty: number | null;
  summaryText: string;
  details: Record<string, unknown>;
}

const QTY_EPS = 0.005;
export const OPENING_SYNC_EPS = 0.0005;
const MANUAL_WEB_CODE_RE = /^[A-Z]{2,4}W-/i;

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Mengenali kode barang manual/sementara web (`*W-*`, `WIP-*`, atau kode non-numerik di luar VHP)
 * agar sinkronisasi stok awal VHP tidak pernah menolkan item manual maupun barang setengah jadi.
 */
export function isManualWebItemCode(itemCode: string, vhpKnownCodes?: ReadonlySet<string>): boolean {
  const code = normalizeVhpArticleCode(itemCode);
  if (!code) return false;
  if (MANUAL_WEB_CODE_RE.test(code)) return true;
  if (!/^\d+$/.test(code) && !(vhpKnownCodes && vhpKnownCodes.has(code))) {
    return true;
  }
  return false;
}

export interface SheetOpeningSyncRow {
  store: WebStockStore;
  item_code: string;
  item_name: string;
  stock_awal: number;
  item_section?: StockItemSection | string | null;
  opening_locked?: boolean;
}

export interface PlanVhpOpeningBalanceSyncInput {
  fullVhpSnapshot: boolean;
  editableWebStores: ReadonlySet<WebStockStore>;
  vhpBalances: ReadonlyArray<Pick<InventoryAuditBalanceRow, "store_no" | "item_code" | "opening_qty">>;
  sheetItems: ReadonlyArray<SheetOpeningSyncRow>;
  masterItems: ReadonlyArray<Pick<VhpMasterAuditRow, "item_code">>;
  customMapping?: Readonly<Record<string, WebStockStore>>;
}

export interface VhpOpeningBalanceUpdatePlan {
  store: WebStockStore;
  rawItemCode: string;
  itemCode: string;
  itemName: string;
  currentStockAwal: number;
  vhpOpeningQty: number;
  deltaQty: number;
}

/**
 * Menyusun rencana penyesuaian otomatis `stock_awal` ("Stok akhir bulan lalu") di `/data-sheets`
 * terhadap `opening_qty` (`l-bestand.anz-anf-best`) VHP Cloud secara deterministik tanpa hardcode:
 * - Hanya berjalan bila `fullVhpSnapshot === true` dan `vhpBalances.length > 0` agar snapshot parsial/kosong
 *   tidak pernah menolkan stok awal barang.
 * - Melindungi penuh barang berkode manual/sementara (`*W-*`), barang setengah jadi (`semi_finished` / WIP),
 *   gudang non-`web`, dan gudang yang tidak terpetakan ke VHP (mis. `bev`).
 * - Mengikuti kontrak acuan tunggal VHP: seluruh barang berkode resmi VHP di gudang terpetakan VHP
 *   diselaraskan penuh ke `opening_qty` VHP (`0` bila sudah di-adjust 0 dan absen dari `l-bestand`,
 *   termasuk barang lama hasil seed PDF dengan `opening_locked = true`).
 */
export function planVhpOpeningBalanceSync(input: PlanVhpOpeningBalanceSyncInput): VhpOpeningBalanceUpdatePlan[] {
  if (!input.fullVhpSnapshot || input.vhpBalances.length === 0 || input.editableWebStores.size === 0) {
    return [];
  }

  const vhpKnownCodes = new Set<string>();
  for (const m of input.masterItems) {
    const code = normalizeVhpArticleCode(m.item_code);
    if (code) vhpKnownCodes.add(code);
  }

  const vhpOpeningByStoreItem = new Map<string, number>();
  for (const b of input.vhpBalances) {
    const code = normalizeVhpArticleCode(b.item_code);
    if (!code) continue;
    vhpKnownCodes.add(code);
    const store = mapVhpStoreToDailyInventoryStore(b.store_no, code, input.customMapping);
    if (!store || !input.editableWebStores.has(store)) continue;
    const key = `${store}|${code}`;
    vhpOpeningByStoreItem.set(key, (vhpOpeningByStoreItem.get(key) ?? 0) + (Number(b.opening_qty) || 0));
  }

  const updates: VhpOpeningBalanceUpdatePlan[] = [];
  for (const row of input.sheetItems) {
    if (!input.editableWebStores.has(row.store)) continue;
    if (!isVhpMappedDailyInventoryStore(row.store, input.customMapping)) continue;
    if (row.item_section === "semi_finished") continue;

    const code = normalizeVhpArticleCode(row.item_code);
    if (!code) continue;
    if (isManualWebItemCode(code, vhpKnownCodes)) continue;

    const key = `${row.store}|${code}`;
    const vhpOpening = round4(vhpOpeningByStoreItem.get(key) ?? 0);
    const curOpening = round4(Number(row.stock_awal) || 0);
    const deltaQty = round4(vhpOpening - curOpening);
    if (Math.abs(deltaQty) <= OPENING_SYNC_EPS) continue;

    updates.push({
      store: row.store,
      rawItemCode: row.item_code,
      itemCode: code,
      itemName: row.item_name,
      currentStockAwal: curOpening,
      vhpOpeningQty: vhpOpening,
      deltaQty,
    });
  }

  return updates.sort(
    (a, b) =>
      (a.store < b.store ? -1 : a.store > b.store ? 1 : 0) ||
      (a.itemCode < b.itemCode ? -1 : a.itemCode > b.itemCode ? 1 : 0),
  );
}

function fmtQty(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return rounded.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

/** Normalisasi nama barang agar beda huruf besar/spasi atau tanda baca ringan tidak dianggap tidak cocok. */
export function normalizeMasterNameForAudit(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*([/\-&(),.])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

interface AggregatedVhpStoreItem {
  store: WebStockStore;
  itemCode: string;
  openingQty: number;
  inQty: number;
  outQty: number;
  actualQty: number;
  receivingInQty: number;
  transferInQty: number;
  transferOutQty: number;
  hasOpBreakdown: boolean;
}

/**
 * Mesin audit malam murni: membandingkan saldo & mutasi stok VHP (`l-bestand` + `l-op`),
 * Master Barang VHP, serta pemakaian bahan resep POS terhadap `/data-sheets`.
 *
 * Prinsip anti alarm palsu:
 * - Pemotongan `out_vhp` (baik pratinjau maupun auto-post) ditambahkan kembali sebelum membandingkan
 *   saldo akhir dengan VHP (`l-bestand.actual_qty`), karena VHP baru memotong resep (`op-art=3`) saat tutup bulan.
 * - Perbedaan huruf besar/kecil atau spasi ganda pada nama barang diabaikan.
 * - Bahan resep berkode lama / stok 0 di seluruh gudang VHP dicatat dengan `store = null` agar hanya tampil ke operasional dan GM.
 */
export function computeNightlyInventoryAuditAlerts(input: NightlyInventoryAuditInput): InventoryAuditAlertDraft[] {
  const alerts: InventoryAuditAlertDraft[] = [];

  const masterByCode = new Map<string, VhpMasterAuditRow>();
  for (const m of input.masterItems) {
    const code = normalizeVhpArticleCode(m.item_code);
    if (!code) continue;
    masterByCode.set(code, { ...m, item_code: code });
  }

  // Total stok lintas seluruh gudang VHP (termasuk gudang yang belum dipetakan) untuk mendeteksi bahan resep kode lama.
  const vhpGlobalStockByCode = new Map<string, { opening: number; inQty: number; actual: number }>();
  const vhpByStoreItem = new Map<string, AggregatedVhpStoreItem>();
  let streamHasAnyOpBreakdown = false;

  for (const row of input.vhpBalances) {
    const code = normalizeVhpArticleCode(row.item_code);
    if (!code) continue;

    const g = vhpGlobalStockByCode.get(code) ?? { opening: 0, inQty: 0, actual: 0 };
    g.opening += Math.max(0, Number(row.opening_qty) || 0);
    g.inQty += Math.max(0, Number(row.in_qty) || 0);
    g.actual += Math.max(0, Number(row.actual_qty) || 0);
    vhpGlobalStockByCode.set(code, g);

    const hasRowOpBreakdown =
      row.receiving_in_qty !== undefined ||
      row.transfer_in_qty !== undefined ||
      row.transfer_out_qty !== undefined;
    if (hasRowOpBreakdown) streamHasAnyOpBreakdown = true;

    const store = mapVhpStoreToDailyInventoryStore(row.store_no, code, input.customMapping);
    if (!store) continue;

    const key = `${store}|${code}`;
    const existing = vhpByStoreItem.get(key);
    if (!existing) {
      vhpByStoreItem.set(key, {
        store,
        itemCode: code,
        openingQty: Number(row.opening_qty) || 0,
        inQty: Number(row.in_qty) || 0,
        outQty: Number(row.out_qty) || 0,
        actualQty: Number(row.actual_qty) || 0,
        receivingInQty: Number(row.receiving_in_qty) || 0,
        transferInQty: Number(row.transfer_in_qty) || 0,
        transferOutQty: Number(row.transfer_out_qty) || 0,
        hasOpBreakdown: hasRowOpBreakdown,
      });
    } else {
      existing.openingQty += Number(row.opening_qty) || 0;
      existing.inQty += Number(row.in_qty) || 0;
      existing.outQty += Number(row.out_qty) || 0;
      existing.actualQty += Number(row.actual_qty) || 0;
      existing.receivingInQty += Number(row.receiving_in_qty) || 0;
      existing.transferInQty += Number(row.transfer_in_qty) || 0;
      existing.transferOutQty += Number(row.transfer_out_qty) || 0;
      existing.hasOpBreakdown = existing.hasOpBreakdown || hasRowOpBreakdown;
    }
  }

  const sheetByStoreItem = new Map<string, SheetItemAuditRow>();
  const observedStores = new Set<WebStockStore>();
  for (const item of input.sheetItems) {
    const code = normalizeVhpArticleCode(item.item_code);
    if (!code) continue;
    observedStores.add(item.store);
    sheetByStoreItem.set(`${item.store}|${code}`, { ...item, item_code: code });
  }

  const auditedStores: ReadonlySet<WebStockStore> =
    input.openWebStores && input.openWebStores.size > 0
      ? input.openWebStores
      : new Set<WebStockStore>([...observedStores, ...[...vhpByStoreItem.values()].map((v) => v.store)]);

  // 1. Pemeriksaan master barang (kode tidak cocok & nama berbeda) untuk seluruh barang di /data-sheets.
  if (masterByCode.size > 0) {
    for (const item of sheetByStoreItem.values()) {
      if (!auditedStores.has(item.store)) continue;
      const storeLabel = storeDisplayName(item.store);
      const master = masterByCode.get(item.item_code);
      if (!master) {
        alerts.push({
          auditDate: input.auditDate,
          periodMonth: input.periodMonth,
          store: item.store,
          category: "unmatched_code",
          severity: "warning",
          itemCode: item.item_code,
          itemName: item.item_name,
          sheetQty: round4(item.stock_akhir),
          vhpQty: null,
          deltaQty: null,
          summaryText: `Kode barang ${item.item_code} (${item.item_name}) di ${storeLabel} belum terdaftar di Master Barang VHP.`,
          details: { store_label: storeLabel, sheet_unit: item.unit },
        });
      } else if (normalizeMasterNameForAudit(item.item_name) !== normalizeMasterNameForAudit(master.item_name)) {
        alerts.push({
          auditDate: input.auditDate,
          periodMonth: input.periodMonth,
          store: item.store,
          category: "master_name_mismatch",
          severity: "warning",
          itemCode: item.item_code,
          itemName: item.item_name,
          sheetQty: round4(item.stock_akhir),
          vhpQty: null,
          deltaQty: null,
          summaryText: `Nama barang ${item.item_code} di ${storeLabel} ("${item.item_name}") berbeda dengan Master Barang VHP ("${master.item_name}").`,
          details: {
            store_label: storeLabel,
            sheet_name: item.item_name,
            vhp_name: master.item_name,
          },
        });
      }
    }
  }

  // 2. Perbandingan stok awal, penerimaan, transfer, dan saldo akhir per (gudang, barang).
  const allStoreItemKeys = new Set<string>([...sheetByStoreItem.keys(), ...vhpByStoreItem.keys()]);
  const sortedKeys = [...allStoreItemKeys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const key of sortedKeys) {
    const sheet = sheetByStoreItem.get(key) ?? null;
    const vhp = vhpByStoreItem.get(key) ?? null;
    const store = sheet?.store ?? vhp?.store;
    const itemCode = sheet?.item_code ?? vhp?.itemCode;
    if (!store || !itemCode || !auditedStores.has(store)) continue;

    const storeLabel = storeDisplayName(store);
    const master = masterByCode.get(itemCode);
    const itemName = sheet?.item_name ?? master?.item_name ?? itemCode;

    // 2a. Stok awal vs VHP opening_qty
    const sheetOpening = Number(sheet?.stock_awal ?? 0);
    const vhpOpening = Number(vhp?.openingQty ?? 0);
    const openingDelta = round4(sheetOpening - vhpOpening);
    if (Math.abs(openingDelta) > QTY_EPS) {
      alerts.push({
        auditDate: input.auditDate,
        periodMonth: input.periodMonth,
        store,
        category: "opening_mismatch",
        severity: Math.abs(openingDelta) >= 5 ? "error" : "warning",
        itemCode,
        itemName,
        sheetQty: round4(sheetOpening),
        vhpQty: round4(vhpOpening),
        deltaQty: openingDelta,
        summaryText: `Stok awal ${itemName} (${itemCode}) di ${storeLabel} (${fmtQty(sheetOpening)}) berbeda dengan VHP (${fmtQty(vhpOpening)}).`,
        details: { store_label: storeLabel, missing_in_sheet: sheet === null },
      });
    }

    // 2b. Penerimaan barang (IN) vs VHP
    const sheetIn = round4(Number(sheet?.total_in ?? 0));
    const vhpReceiving = streamHasAnyOpBreakdown
      ? Number(vhp?.receivingInQty ?? 0)
      : store === "main"
        ? Number(vhp?.inQty ?? 0)
        : null;
    if (vhpReceiving !== null) {
      const rcvDelta = round4(sheetIn - vhpReceiving);
      if (Math.abs(rcvDelta) > QTY_EPS) {
        alerts.push({
          auditDate: input.auditDate,
          periodMonth: input.periodMonth,
          store,
          category: "receiving_mismatch",
          severity: "warning",
          itemCode,
          itemName,
          sheetQty: round4(sheetIn),
          vhpQty: round4(vhpReceiving),
          deltaQty: rcvDelta,
          summaryText: `Barang masuk ${itemName} (${itemCode}) di ${storeLabel} (${fmtQty(sheetIn)}) berbeda dengan penerimaan VHP (${fmtQty(vhpReceiving)}).`,
          details: { store_label: storeLabel },
        });
      }
    }

    // 2c. Mutasi transfer (In Transfer & TRANSFER OUT) vs VHP
    const sheetTrIn = Number(sheet?.total_transfer_in ?? 0);
    const sheetTrOut = Number(sheet?.total_transfer_out ?? 0);
    if (streamHasAnyOpBreakdown) {
      const vhpTrIn = Number(vhp?.transferInQty ?? 0);
      const vhpTrOut = Number(vhp?.transferOutQty ?? 0);
      const trInDelta = round4(sheetTrIn - vhpTrIn);
      const trOutDelta = round4(sheetTrOut - vhpTrOut);
      if (Math.abs(trInDelta) > QTY_EPS || Math.abs(trOutDelta) > QTY_EPS) {
        const sheetNet = round4(sheetTrIn - sheetTrOut);
        const vhpNet = round4(vhpTrIn - vhpTrOut);
        const netDelta = round4(sheetNet - vhpNet);
        const parts: string[] = [];
        if (Math.abs(trInDelta) > QTY_EPS) {
          parts.push(`masuk ${fmtQty(sheetTrIn)} vs VHP ${fmtQty(vhpTrIn)}`);
        }
        if (Math.abs(trOutDelta) > QTY_EPS) {
          parts.push(`keluar ${fmtQty(sheetTrOut)} vs VHP ${fmtQty(vhpTrOut)}`);
        }
        alerts.push({
          auditDate: input.auditDate,
          periodMonth: input.periodMonth,
          store,
          category: "transfer_mismatch",
          severity: "warning",
          itemCode,
          itemName,
          sheetQty: sheetNet,
          vhpQty: vhpNet,
          deltaQty: Math.abs(netDelta) > QTY_EPS ? netDelta : Math.abs(trOutDelta) > QTY_EPS ? trOutDelta : trInDelta,
          summaryText: `Transfer ${itemName} (${itemCode}) di ${storeLabel} belum cocok (${parts.join(", ")}).`,
          details: {
            store_label: storeLabel,
            sheet_transfer_in: round4(sheetTrIn),
            vhp_transfer_in: round4(vhpTrIn),
            sheet_transfer_out: round4(sheetTrOut),
            vhp_transfer_out: round4(vhpTrOut),
          },
        });
      }
    } else if (store === "main" && vhp) {
      const vhpTrOut = Number(vhp.outQty ?? 0);
      const trOutDelta = round4(sheetTrOut - vhpTrOut);
      if (Math.abs(trOutDelta) > QTY_EPS) {
        alerts.push({
          auditDate: input.auditDate,
          periodMonth: input.periodMonth,
          store,
          category: "transfer_mismatch",
          severity: "warning",
          itemCode,
          itemName,
          sheetQty: round4(sheetTrOut),
          vhpQty: round4(vhpTrOut),
          deltaQty: trOutDelta,
          summaryText: `Transfer keluar ${itemName} (${itemCode}) di ${storeLabel} (${fmtQty(sheetTrOut)}) berbeda dengan VHP (${fmtQty(vhpTrOut)}).`,
          details: { store_label: storeLabel },
        });
      }
    }

    // 2d. Saldo akhir vs VHP actual_qty (MENGECUALIKAN out_vhp agar tidak memicu alarm palsu terhadap pemotongan resep akhir bulan VHP)
    const outVhpExcluded = Number(input.sheetOutVhpByStoreItem.get(key) ?? 0);
    const effectiveSheetBalance = round4(Number(sheet?.stock_akhir ?? 0) + outVhpExcluded);
    const vhpActual = round4(Number(vhp?.actualQty ?? 0));
    const balanceDelta = round4(effectiveSheetBalance - vhpActual);
    if (Math.abs(balanceDelta) > QTY_EPS) {
      alerts.push({
        auditDate: input.auditDate,
        periodMonth: input.periodMonth,
        store,
        category: "balance_drift",
        severity: Math.abs(balanceDelta) >= 5 ? "error" : "warning",
        itemCode,
        itemName,
        sheetQty: effectiveSheetBalance,
        vhpQty: vhpActual,
        deltaQty: balanceDelta,
        summaryText: `Sisa stok ${itemName} (${itemCode}) di ${storeLabel} (${fmtQty(effectiveSheetBalance)}) selisih ${balanceDelta > 0 ? "+" : ""}${fmtQty(balanceDelta)} dibanding VHP (${fmtQty(vhpActual)}).`,
        details: {
          store_label: storeLabel,
          raw_sheet_stock_akhir: round4(Number(sheet?.stock_akhir ?? 0)),
          out_vhp_excluded: round4(outVhpExcluded),
          opening_delta: openingDelta,
          missing_in_sheet: sheet === null,
        },
      });
    }
  }

  // 3. Bahan resep POS yang terpakai namun stoknya 0 di seluruh gudang VHP (kode lama / tidak aktif).
  if (input.fullVhpSnapshot && input.posConsumption.length > 0) {
    const consumedByCode = new Map<
      string,
      {
        itemCode: string;
        itemName: string;
        unit: string | null;
        totalQty: number;
        totalCogs: number;
        outlets: Set<string>;
        stores: Set<WebStockStore>;
        menuParts: PosMenuConsumptionPart[];
      }
    >();
    for (const row of input.posConsumption) {
      const code = normalizeVhpArticleCode(row.item_code);
      if (!code || !Number.isFinite(row.qty_consumed) || row.qty_consumed <= QTY_EPS) continue;
      let agg = consumedByCode.get(code);
      if (!agg) {
        agg = {
          itemCode: code,
          itemName: row.item_name,
          unit: row.unit,
          totalQty: 0,
          totalCogs: 0,
          outlets: new Set(),
          stores: new Set(),
          menuParts: [],
        };
        consumedByCode.set(code, agg);
      }
      agg.totalQty += row.qty_consumed;
      agg.totalCogs += Number(row.total_cogs) || 0;
      if (row.outlet_name) agg.outlets.add(row.outlet_name);
      agg.stores.add(row.target_store);
      if (row.menu_breakdown && row.menu_breakdown.length > 0) {
        agg.menuParts.push(...row.menu_breakdown);
      }
    }

    for (const agg of [...consumedByCode.values()].sort((a, b) => b.totalCogs - a.totalCogs || a.itemCode.localeCompare(b.itemCode))) {
      const globalStock = vhpGlobalStockByCode.get(agg.itemCode);
      const hasAnyStockInVhp = Boolean(
        globalStock &&
          (globalStock.opening > QTY_EPS || globalStock.inQty > QTY_EPS || globalStock.actual > QTY_EPS),
      );
      if (hasAnyStockInVhp) continue;

      const outlets = [...agg.outlets].sort();
      const targetStores = [...agg.stores].sort();
      const menus = aggregateObsoleteAlertMenus(agg.menuParts);
      const unitLabel = agg.unit ? ` ${agg.unit}` : "";
      const masterMeta = masterByCode.get(agg.itemCode);
      const subgroupNo =
        masterMeta?.subgroup_no !== undefined && masterMeta?.subgroup_no !== null
          ? Number(masterMeta.subgroup_no)
          : null;
      const isFreshDml = isFreshMarketDmlIngredient({
        itemCode: agg.itemCode,
        itemName: agg.itemName,
        subgroupNo,
      });
      alerts.push({
        auditDate: input.auditDate,
        periodMonth: input.periodMonth,
        store: null,
        category: "obsolete_recipe_ingredient",
        severity: "warning",
        itemCode: agg.itemCode,
        itemName: agg.itemName,
        sheetQty: round4(agg.totalQty),
        vhpQty: 0,
        deltaQty: round4(-agg.totalQty),
        summaryText: `Bahan resep "${agg.itemName}" (${agg.itemCode}) terpakai ${fmtQty(agg.totalQty)}${unitLabel} dari penjualan kasir, tetapi stoknya 0 di seluruh gudang VHP (kemungkinan kode lama).`,
        details: {
          unit: agg.unit,
          outlets,
          target_stores: targetStores,
          total_cogs_preview: Math.round(agg.totalCogs * 100) / 100,
          ...(subgroupNo !== null && Number.isInteger(subgroupNo) ? { subgroup_no: subgroupNo } : {}),
          is_fresh_dml: isFreshDml,
          ...(menus.length > 0 ? { menus } : {}),
        },
      });
    }
  }

  return alerts;
}
