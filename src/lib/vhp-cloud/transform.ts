import crypto from "node:crypto";
import type { FoTurnoverParseResult } from "@/lib/parsers/fo-turnover-parser";
import type { ParsedPurchaseRow } from "@/lib/parsers/purchase-receipts";
import { resolveJournalOutlet } from "@/lib/dashboard/range-report";
import { isFoRevenue } from "@/lib/sales/fo-journal-parser";
import { isWebStockStore, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type {
  FoJournalStream,
  FoTurnoverStream,
  InventoryTransfersStream,
  PosJournalStream,
  ReceivingStream,
} from "./schema";

const PAYMENT_ART_FROM = 9800;
const COMPLIMENTARY_RE = /coupon|entertain|officer\s*check|compliment/i;
/** Baris transfer antar-bill F/O pada NiteHist rf=50 berawalan "*79195; 14/11/26 RmNo ...". */
const FO_BILL_TRANSFER_RE = /^\*\d+;\s*\d{2}\/\d{2}\/\d{2}/;

export interface TransformedSalesLine {
  sale_date: string;
  outlet_name: string;
  art_no: string | null;
  description: string;
  qty: number;
  sales_amount: number;
  coupon_amount: number;
  source: "pos" | "fo";
  category: string | null;
  segment: string | null;
  room_no: string | null;
  bill_no: string | null;
}

/**
 * Mengubah stream `fo-turnover` (NiteHist rf=85) menjadi bentuk `FoTurnoverParseResult`
 * yang setara 1:1 dengan `parseFoTurnoverReport` agar seluruh agregator dasbor identik.
 */
export function transformFoTurnoverStream(
  stream: FoTurnoverStream,
  periodStart: string,
  periodEnd: string,
): FoTurnoverParseResult {
  const departments = stream.departments_turnover.map((d) => {
    const articles = (d.articles ?? [])
      .filter((a) => a.mtd_gross !== 0)
      .map((a) => ({
        artNo: String(a.art_no).trim(),
        description: a.description.trim(),
        mtdGros: a.mtd_gross,
      }));
    return {
      departmentCode: String(d.dept_no).trim(),
      departmentName: d.name.trim(),
      mtdNett: d.mtd_net ?? 0,
      mtdService: 0,
      mtdTax: 0,
      mtdGros: d.mtd_gross,
      articles: articles.length > 0 ? articles : undefined,
    };
  });

  let lastDayLodging: number | null = null;
  for (const d of stream.departments_turnover) {
    if (String(d.dept_no).trim() === "0") {
      const lodging = (d.articles ?? []).find((a) => String(a.art_no).trim() === "100");
      if (lodging) lastDayLodging = lodging.day_gross ?? 0;
    }
  }

  const sumGros = departments.reduce((s, d) => s + d.mtdGros, 0);
  const sumNett = departments.reduce((s, d) => s + d.mtdNett, 0);
  const grandTotalMtdGros = stream.grand_total_turnover?.mtd_gross ?? sumGros;
  const grandTotalMtdNett = stream.grand_total_turnover?.mtd_net ?? sumNett;

  const warnings: string[] = [];
  if (stream.grand_total_turnover && Math.abs(sumGros - grandTotalMtdGros) >= 1) {
    warnings.push(
      `Jumlah MTD-Gros per departemen (${sumGros.toLocaleString("id-ID")}) tidak sama dengan GRAND TOTAL (${grandTotalMtdGros.toLocaleString("id-ID")}).`,
    );
  }
  if (stream.report_date !== periodEnd) {
    warnings.push(`Tanggal laporan F/O Turnover (${stream.report_date}) berbeda dengan akhir periode (${periodEnd}).`);
  }

  return {
    periodStart,
    periodEnd,
    departments,
    grandTotalMtdNett,
    grandTotalMtdGros,
    lastDayLodging,
    warnings,
    fatal: departments.length === 0,
    error: departments.length === 0 ? "Stream F/O Turnover tidak memuat departemen." : undefined,
  };
}

/**
 * Mengubah stream `pos-journal` (NiteHist rf=10 + pembatalan rf=11) menjadi baris `weekly_sales_lines`
 * (`source = "pos"`), membuang baris transfer antar-meja/kamar (`art_no = 0`) dan memisahkan
 * pembayaran komplimen (`art_no >= 9800`) agar rekonsiliasi 1:1 dengan `parseJournalByArticle`.
 */
export function transformPosJournalStream(
  stream: PosJournalStream,
  periodStart: string,
  periodEnd: string,
  knownOutlets: string[] = [],
): {
  salesLines: TransformedSalesLine[];
  excludedTransferCount: number;
  outOfPeriodCount: number;
  cancellationCount: number;
} {
  const combined = [...stream.items, ...(stream.cancellations ?? [])];
  const salesLines: TransformedSalesLine[] = [];
  let excludedTransferCount = 0;
  let outOfPeriodCount = 0;

  for (const row of combined) {
    if (row.tx_date < periodStart || row.tx_date > periodEnd) {
      outOfPeriodCount++;
      continue;
    }
    const artDigits = row.art_no.replace(/^0+(?=\d)/, "");
    const artNum = /^\d+$/.test(artDigits) ? Number(artDigits) : 0;
    // art_no = 0 pada NiteHist rf=10 adalah transfer meja/kamar ("To Table", "Transfer *...", "RmNo ...").
    if (artNum === 0) {
      excludedTransferCount++;
      continue;
    }

    const isPayment = artNum >= PAYMENT_ART_FROM;
    const isComplimentary =
      isPayment &&
      row.amount !== 0 &&
      COMPLIMENTARY_RE.test(`${row.description} ${row.category ?? ""}`);

    if (isPayment && !isComplimentary) continue;

    const salesAmount = isPayment ? 0 : row.amount;
    const couponAmount = isComplimentary ? -row.amount : 0;
    if (salesAmount === 0 && couponAmount === 0) continue;

    const outletName = resolveJournalOutlet(row.department, knownOutlets) || row.department.trim();
    salesLines.push({
      sale_date: row.tx_date,
      outlet_name: outletName,
      art_no: artDigits || null,
      description: row.description.trim(),
      qty: row.qty,
      sales_amount: salesAmount,
      coupon_amount: couponAmount,
      source: "pos",
      category: row.category?.trim() || null,
      segment: null,
      room_no: null,
      bill_no: row.bill_no?.trim() || null,
    });
  }

  return {
    salesLines,
    excludedTransferCount,
    outOfPeriodCount,
    cancellationCount: (stream.cancellations ?? []).length,
  };
}

/**
 * Mengubah stream `fo-journal` (NiteHist rf=50 + pembatalan rf=52) menjadi baris `weekly_sales_lines`
 * (`source = "fo"`), membuang transfer antar-bill (`*bill;dd/mm/yy`) dan menyaring revenue memakai
 * `isFoRevenue` yang persis sama dengan `parseFoJournal`.
 */
export function transformFoJournalStream(
  stream: FoJournalStream,
  periodStart: string,
  periodEnd: string,
  knownOutlets: string[] = [],
): {
  salesLines: TransformedSalesLine[];
  excludedTransferCount: number;
  outOfPeriodCount: number;
  cancellationCount: number;
} {
  const combined = [...stream.items, ...(stream.cancellations ?? [])];
  const salesLines: TransformedSalesLine[] = [];
  let excludedTransferCount = 0;
  let outOfPeriodCount = 0;

  for (const row of combined) {
    if (row.tx_date < periodStart || row.tx_date > periodEnd) {
      outOfPeriodCount++;
      continue;
    }
    const artNo = row.art_no.replace(/^0+(?=\d)/, "");
    const outletName = resolveJournalOutlet(row.department, knownOutlets) || row.department.trim();
    if (!isFoRevenue(outletName, artNo)) continue;
    const desc = row.description.trim();
    if (FO_BILL_TRANSFER_RE.test(desc)) {
      excludedTransferCount++;
      continue;
    }
    if (row.amount === 0) continue;

    salesLines.push({
      sale_date: row.tx_date,
      outlet_name: outletName,
      art_no: artNo || null,
      description: desc,
      qty: row.qty,
      sales_amount: row.amount,
      coupon_amount: 0,
      source: "fo",
      category: desc,
      segment: row.segment?.trim() || null,
      room_no: row.room_no?.trim() || null,
      bill_no: row.bill_no?.trim() || null,
    });
  }

  return {
    salesLines,
    excludedTransferCount,
    outOfPeriodCount,
    cancellationCount: (stream.cancellations ?? []).length,
  };
}

export type ReceivingSourceMode = "rcv_to_gl" | "hybrid" | "live_stock_in";

/**
 * Mengubah stream `receiving` (RCV To GL jtype=6 dan/atau receiving harian live stock-inlistbl.p)
 * menjadi `ParsedPurchaseRow[]` yang setara 1:1 dengan `parseClosedReceiving` / `parsePurchaseReceipts`:
 * - Hanya mengambil `rcv_kind !== "FIXED_ASSET"` (aset tetap GL tidak mencampuri pembelian bahan/divisi).
 * - Kode artikel numerik dipad 9 digit (`padStart(9, "0")`) agar `articleGroup()` konsisten 100%.
 */
export function transformReceivingStream(
  stream: ReceivingStream,
  periodStart: string,
  periodEnd: string,
): {
  purchaseRows: ParsedPurchaseRow[];
  excludedFixedAssets: number;
  outOfPeriodCount: number;
  coveredDates: string[];
  receivingSource: ReceivingSourceMode;
  glPosted: boolean;
  glMaxDate: string | null;
  fullPeriodCovered: boolean;
  qtyIsPhysical: boolean;
  warnings: string[];
} {
  const purchaseRows: ParsedPurchaseRow[] = [];
  let excludedFixedAssets = 0;
  let outOfPeriodCount = 0;
  const dateSet = new Set<string>();
  const warnings: string[] = [];

  if (stream.summary && stream.summary.reconciled === false) {
    warnings.push("Rekonsiliasi debit vs kredit jurnal pembelian GL (jtype=6) belum seimbang.");
  }

  let allPhysicalFlags = true;
  let sawPhysicalFlag = false;
  stream.items.forEach((item, idx) => {
    if (item.rcv_kind === "FIXED_ASSET") {
      excludedFixedAssets++;
      return;
    }
    if (item.receive_date < periodStart || item.receive_date > periodEnd) {
      outOfPeriodCount++;
      return;
    }
    if (typeof item.qty_is_physical === "boolean") {
      sawPhysicalFlag = true;
      if (!item.qty_is_physical) allPhysicalFlags = false;
    }
    const rawArt = item.art_no.trim();
    const paddedArt = /^\d+$/.test(rawArt) ? rawArt.padStart(9, "0") : rawArt;
    const qty = Number.isFinite(item.qty) && (item.qty !== 0 || item.qty_is_physical === true) ? item.qty : 1;
    const value = item.value;
    const price = item.unit_price ?? (qty !== 0 ? value / qty : value);

    dateSet.add(item.receive_date);
    purchaseRows.push({
      lineNo: idx + 1,
      businessDate: item.receive_date,
      ingredientCode: paddedArt,
      description: item.description.trim(),
      unit: item.unit?.trim() || "PCS",
      price,
      qty,
      value,
      supplier: item.supplier_name.trim() || "Supplier Tidak Tercatat",
      documentNo: item.doc_no?.trim() || "",
      deliverNote: item.delivery_note?.trim() || "",
    });
  });

  const receivingSource: ReceivingSourceMode = stream.summary?.receiving_source ?? "rcv_to_gl";
  const glPosted =
    typeof stream.summary?.gl_posted === "boolean"
      ? stream.summary.gl_posted
      : receivingSource !== "live_stock_in" && purchaseRows.length > 0;
  const fullPeriodCovered = stream.summary?.full_period_covered === true;
  const qtyIsPhysical =
    typeof stream.summary?.qty_is_physical === "boolean"
      ? stream.summary.qty_is_physical
      : receivingSource === "live_stock_in" || (sawPhysicalFlag && allPhysicalFlags);
  const glMaxDate = stream.summary?.gl_max_date ?? null;

  return {
    purchaseRows,
    excludedFixedAssets,
    outOfPeriodCount,
    coveredDates: [...dateSet].sort(),
    receivingSource,
    glPosted,
    glMaxDate,
    fullPeriodCovered,
    qtyIsPhysical,
    warnings,
  };
}

const DOC_COUNT_ONLY_VHP_PURCHASE_RE = /^vhp_cloud_readonly:receiving(?:-(?:gl|hybrid))?:/;

/**
 * True hanya untuk arsip pembelian VHP Cloud yang tidak memuat kuantitas fisik per satuan
 * (format lama `receiving:` atau GL-only `receiving-gl:` / `receiving-hybrid:` tanpa padanan `l-op.anzahl`).
 */
export function isDocCountOnlyVhpPurchase(filename: string | null | undefined): boolean {
  if (!filename) return false;
  return DOC_COUNT_ONLY_VHP_PURCHASE_RE.test(filename);
}

/**
 * Menyusun `purchase_filename` deterministik yang membedakan sumber receiving (live, hybrid, RCV To GL)
 * serta status kuantitas fisik tanpa memerlukan perubahan skema basis data.
 */
export function resolveVhpPurchaseFilename(
  periodStart: string,
  periodEnd: string,
  transformed: Pick<
    ReturnType<typeof transformReceivingStream>,
    "purchaseRows" | "coveredDates" | "receivingSource" | "fullPeriodCovered" | "qtyIsPhysical"
  >,
): string | null {
  const hasRows = transformed.purchaseRows.length > 0;
  if (!hasRows && !transformed.fullPeriodCovered) return null;
  const maxReceiveDate = transformed.coveredDates.at(-1) ?? null;
  const spanEnd = transformed.fullPeriodCovered ? periodEnd : (maxReceiveDate ?? periodEnd);

  let streamTag = "receiving";
  if (transformed.receivingSource === "live_stock_in") {
    streamTag = "receiving-live";
  } else if (transformed.receivingSource === "hybrid") {
    streamTag = transformed.qtyIsPhysical ? "receiving-hybrid-qty" : "receiving-hybrid";
  } else if (transformed.fullPeriodCovered) {
    streamTag = transformed.qtyIsPhysical ? "receiving-gl-qty" : "receiving-gl";
  } else if (transformed.qtyIsPhysical) {
    streamTag = "receiving-gl-qty";
  }

  return `vhp_cloud_readonly:${streamTag}:${periodStart}_${spanEnd}`;
}

/**
 * Mengambil tanggal terakhir aktual cakupan pembelian dari summary stream `receiving`.
 * - Bila `full_period_covered === true` (receiving harian live + cek GL), seluruh periode sampai `date_to` tercakup.
 * - Untuk summary lama tanpa `full_period_covered`, memprioritaskan `max_receive_date` dan null saat 0 baris.
 */
export function resolveReceivingDateTo(
  summary: Record<string, unknown> | null | undefined,
  inventoryRows: number | null,
): string | null {
  if (!summary) return null;
  if (summary.full_period_covered === true) {
    if (typeof summary.date_to === "string" && /^\d{4}-\d{2}-\d{2}/.test(summary.date_to)) {
      return summary.date_to.slice(0, 10);
    }
  }
  if (inventoryRows === null || inventoryRows <= 0) return null;
  if (typeof summary.max_receive_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(summary.max_receive_date)) {
    return summary.max_receive_date.slice(0, 10);
  }
  if (typeof summary.date_to === "string" && /^\d{4}-\d{2}-\d{2}/.test(summary.date_to)) {
    return summary.date_to.slice(0, 10);
  }
  return null;
}

/** Pemetaan baku nomor gudang VHP (`l-lager.lager_nr`) ke kode divisi Daily Inventory (keputusan pemilik 8 Des 2026 + Gudang 10 Engineering dari dump-l-lagerbl.p). */
const DEFAULT_VHP_STORE_TO_DAILY_STORE: Readonly<Record<string, WebStockStore>> = {
  "01": "main",
  "03": "kitchen",
  "05": "hk",
  "10": "eng",
  "12": "admin",
  "13": "sales",
  "14": "security",
  "15": "front_office",
  "16": "spa",
  "17": "hrd",
  "21": "bistro",
  "23": "bar",
  "25": "souvenir",
  "26": "sport",
  "28": "dbc",
  "31": "banquet",
  "40": "laundry",
};

/** Menormalkan kode artikel VHP untuk pencocokan dengan Daily Inventory (buang nol di depan pada kode numerik). */
export function normalizeVhpArticleCode(artNo: string | null | undefined): string {
  const trimmed = String(artNo ?? "").trim();
  if (!trimmed) return "";
  if (/^\d+$/.test(trimmed)) {
    return trimmed.replace(/^0+(?=\d)/, "");
  }
  return trimmed;
}

/** Menormalkan nomor gudang VHP menjadi 2 digit jika berupa angka 1 digit ("3" -> "03"). */
export function normalizeVhpStoreNo(storeNo: string | null | undefined): string {
  const trimmed = String(storeNo ?? "").trim();
  if (!trimmed) return "";
  if (/^\d$/.test(trimmed)) return `0${trimmed}`;
  return trimmed;
}

/** Membaca peta tambahan `store_no -> WebStockStore` dari JSON (mis. env `VHP_STORE_MAPPING_JSON` atau pengaturan properti). */
export function parseVhpStoreMapping(raw: unknown): Record<string, WebStockStore> {
  if (!raw) return {};
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const result: Record<string, WebStockStore> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = normalizeVhpStoreNo(k);
    if (!key || typeof v !== "string") continue;
    const val = v.trim();
    if (isWebStockStore(val)) {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Memetakan nomor gudang Receiving VHP (`store_no`) + kode barang (`itemCode`) ke divisi Daily Inventory.
 * Opsi A Sunset Grill (Gudang 29): kode barang berawalan `1` (`11xxxxx`) -> `sg_food`, berawalan `2` (`22xxxxx`) -> `sg_bev`.
 */
export function mapVhpStoreToDailyInventoryStore(
  storeNo: string | null | undefined,
  itemCode: string | null | undefined,
  customMapping?: Readonly<Record<string, WebStockStore>>,
): WebStockStore | null {
  const normStore = normalizeVhpStoreNo(storeNo);
  if (!normStore) return null;

  if (customMapping && normStore in customMapping) {
    const mapped = customMapping[normStore];
    return isWebStockStore(mapped) ? mapped : null;
  }

  if (normStore === "29") {
    const normCode = normalizeVhpArticleCode(itemCode);
    if (!normCode) return null;
    if (normCode.startsWith("2")) return "sg_bev";
    return "sg_food";
  }

  return DEFAULT_VHP_STORE_TO_DAILY_STORE[normStore] ?? null;
}

/**
 * Menentukan apakah divisi Daily Inventory memiliki pemetaan gudang resmi di VHP Cloud
 * (19 divisi aktif termasuk pecahan Sunset Grill 29 -> sg_food/sg_bev, atau pemetaan khusus properti).
 * Gudang yang tidak terpetakan ke VHP (mis. `bev` lama) selalu mengembalikan false agar tidak pernah dinolkan.
 */
export function isVhpMappedDailyInventoryStore(
  store: WebStockStore,
  customMapping?: Readonly<Record<string, WebStockStore>>,
): boolean {
  const effectiveMap: Record<string, WebStockStore> = { ...DEFAULT_VHP_STORE_TO_DAILY_STORE };
  let hasCustom29 = false;
  if (customMapping) {
    for (const [k, v] of Object.entries(customMapping)) {
      const norm = normalizeVhpStoreNo(k);
      if (norm && isWebStockStore(v)) {
        effectiveMap[norm] = v;
        if (norm === "29") hasCustom29 = true;
      }
    }
  }
  if (!hasCustom29 && (store === "sg_food" || store === "sg_bev")) {
    return true;
  }
  return Object.values(effectiveMap).includes(store);
}

export interface VhpInventoryMovementCandidate {
  store: WebStockStore;
  periodMonth: string;
  movementDate: string;
  day: number;
  itemCode: string;
  itemName: string;
  unit: string | null;
  qty: number;
  unitPrice: number | null;
  docNo: string | null;
  deliveryNote: string | null;
  supplier: string | null;
  sourceHash: string;
}

/** Hash SHA-256 deterministik per baris Receiving VHP agar posting ke `sheet_hk_movements` 100% idempoten. */
export function computeVhpReceivingMovementHash(input: {
  store: WebStockStore;
  movementDate: string;
  itemCode: string;
  docNo: string | null;
  deliveryNote: string | null;
  qty: number;
  value: number;
  occurrenceIndex: number;
}): string {
  const qtyStr = Number.isFinite(input.qty) ? input.qty.toFixed(4) : "0.0000";
  const valStr = Number.isFinite(input.value) ? input.value.toFixed(2) : "0.00";
  const canonical = [
    "vhp_in_v1",
    input.store,
    input.movementDate,
    input.itemCode,
    input.docNo ?? "",
    input.deliveryNote ?? "",
    qtyStr,
    valStr,
    String(input.occurrenceIndex),
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Menyaring baris Receiving VHP yang berkuantitas fisik sejati (`qty_is_physical === true`) untuk diposting ke Daily Inventory (`in_vhp`).
 * Baris tanpa kuantitas fisik (`qty_is_physical !== true`), aset tetap (`FIXED_ASSET`), jumlah <= 0, atau gudang tidak terpetakan dilewati.
 */
export function extractPhysicalVhpInventoryInputs(
  stream: ReceivingStream,
  periodStart: string,
  periodEnd: string,
  customMapping?: Readonly<Record<string, WebStockStore>>,
): VhpInventoryMovementCandidate[] {
  const candidates: VhpInventoryMovementCandidate[] = [];
  const occurrenceCounter = new Map<string, number>();

  for (const item of stream.items) {
    if (item.rcv_kind === "FIXED_ASSET") continue;
    if (item.qty_is_physical !== true) continue;
    if (item.receive_date < periodStart || item.receive_date > periodEnd) continue;
    if (!Number.isFinite(item.qty) || item.qty <= 0) continue;

    const itemCode = normalizeVhpArticleCode(item.art_no);
    if (!itemCode) continue;

    const store = mapVhpStoreToDailyInventoryStore(item.store_no, itemCode, customMapping);
    if (!store) continue;

    const docNo = item.doc_no?.trim() || null;
    const deliveryNote = item.delivery_note?.trim() || null;
    const supplier = item.supplier_name?.trim() || null;
    const value = Number.isFinite(item.value) ? item.value : 0;
    const rawUnitPrice =
      item.unit_price !== undefined && Number.isFinite(item.unit_price)
        ? item.unit_price
        : item.qty > 0
          ? value / item.qty
          : null;
    const unitPrice = rawUnitPrice !== null && Number.isFinite(rawUnitPrice) && rawUnitPrice >= 0 ? Math.round(rawUnitPrice * 100) / 100 : null;

    const baseKey = `${store}|${item.receive_date}|${itemCode}|${docNo ?? ""}|${deliveryNote ?? ""}|${item.qty.toFixed(4)}|${value.toFixed(2)}`;
    const occurrenceIndex = occurrenceCounter.get(baseKey) ?? 0;
    occurrenceCounter.set(baseKey, occurrenceIndex + 1);

    const sourceHash = computeVhpReceivingMovementHash({
      store,
      movementDate: item.receive_date,
      itemCode,
      docNo,
      deliveryNote,
      qty: item.qty,
      value,
      occurrenceIndex,
    });

    candidates.push({
      store,
      periodMonth: `${item.receive_date.slice(0, 7)}-01`,
      movementDate: item.receive_date,
      day: Number(item.receive_date.slice(8, 10)),
      itemCode,
      itemName: item.description.trim() || itemCode,
      unit: item.unit?.trim() || null,
      qty: item.qty,
      unitPrice,
      docNo,
      deliveryNote,
      supplier,
      sourceHash,
    });
  }

  return candidates;
}

export interface VhpTransferCandidate {
  fromStore: WebStockStore;
  toStore: WebStockStore;
  periodMonth: string;
  transferDate: string;
  day: number;
  itemCode: string;
  qty: number;
  amount: number;
  unitPrice: number | null;
  docNo: string | null;
  sourceHash: string;
}

/** Hash SHA-256 deterministik per baris transfer antar-gudang VHP agar sinkron ke `sheet_stock_transfers` 100% idempoten. */
export function computeVhpTransferHash(input: {
  fromStore: WebStockStore;
  toStore: WebStockStore;
  transferDate: string;
  itemCode: string;
  docNo: string | null;
  qty: number;
  amount: number;
  occurrenceIndex: number;
}): string {
  const qtyStr = Number.isFinite(input.qty) ? input.qty.toFixed(4) : "0.0000";
  const amtStr = Number.isFinite(input.amount) ? input.amount.toFixed(2) : "0.00";
  const canonical = [
    "vhp_tr_v1",
    input.fromStore,
    input.toStore,
    input.transferDate,
    input.itemCode,
    input.docNo ?? "",
    qtyStr,
    amtStr,
    String(input.occurrenceIndex),
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Menyaring baris transfer antar-gudang aktif dari VHP (`op-art = 4`, `loeschflag = 0`)
 * menjadi kandidat idempoten untuk `sheet_stock_transfers` (`source = 'vhp_sync'`).
 */
export function extractVhpTransferInputs(
  stream: InventoryTransfersStream,
  periodStart: string,
  periodEnd: string,
  customMapping?: Readonly<Record<string, WebStockStore>>,
): VhpTransferCandidate[] {
  const effectiveStart = stream.date_from ?? periodStart;
  const effectiveEnd = stream.date_to ?? periodEnd;
  const candidates: VhpTransferCandidate[] = [];
  const occurrenceCounter = new Map<string, number>();

  for (const item of stream.items) {
    if (item.transfer_date < effectiveStart || item.transfer_date > effectiveEnd) continue;
    if (!Number.isFinite(item.qty) || item.qty <= 0) continue;

    const itemCode = normalizeVhpArticleCode(item.item_code);
    if (!itemCode) continue;

    const fromStore = mapVhpStoreToDailyInventoryStore(item.from_store_no, itemCode, customMapping);
    const toStore = mapVhpStoreToDailyInventoryStore(item.to_store_no, itemCode, customMapping);
    if (!fromStore || !toStore || fromStore === toStore) continue;

    const docNo = item.doc_no?.trim() || null;
    const amount = Number.isFinite(item.amount) ? item.amount : 0;
    const rawUnitPrice =
      item.unit_price !== undefined && Number.isFinite(item.unit_price) && item.unit_price > 0
        ? item.unit_price
        : item.qty > 0 && amount > 0
          ? amount / item.qty
          : null;
    const unitPrice =
      rawUnitPrice !== null && Number.isFinite(rawUnitPrice) && rawUnitPrice >= 0
        ? Math.round(rawUnitPrice * 100) / 100
        : null;

    const baseKey = `${fromStore}|${toStore}|${item.transfer_date}|${itemCode}|${docNo ?? ""}|${item.qty.toFixed(4)}|${amount.toFixed(2)}`;
    const occurrenceIndex = occurrenceCounter.get(baseKey) ?? 0;
    occurrenceCounter.set(baseKey, occurrenceIndex + 1);

    const sourceHash = computeVhpTransferHash({
      fromStore,
      toStore,
      transferDate: item.transfer_date,
      itemCode,
      docNo,
      qty: item.qty,
      amount,
      occurrenceIndex,
    });

    candidates.push({
      fromStore,
      toStore,
      periodMonth: `${item.transfer_date.slice(0, 7)}-01`,
      transferDate: item.transfer_date,
      day: Number(item.transfer_date.slice(8, 10)),
      itemCode,
      qty: item.qty,
      amount,
      unitPrice,
      docNo,
      sourceHash,
    });
  }

  return candidates;
}
