import type { FoTurnoverParseResult } from "@/lib/parsers/fo-turnover-parser";
import type { ParsedPurchaseRow } from "@/lib/parsers/purchase-receipts";
import { resolveJournalOutlet } from "@/lib/dashboard/range-report";
import { isFoRevenue } from "@/lib/sales/fo-journal-parser";
import type {
  FoJournalStream,
  FoTurnoverStream,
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
