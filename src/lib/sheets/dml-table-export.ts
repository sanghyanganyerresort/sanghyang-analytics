import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import type { ClientXlsxCellValue, ClientXlsxSheet } from "@/lib/export/client-xlsx";
import {
  dmlMatchStatusLabel,
  type DmlLateTrackedPurchase,
  type DmlOutletReconciliationSummary,
  type DmlOutsidePurchaseItem,
  type DmlReconciledItem,
  type DmlVhpMatchStatus,
} from "./dml-vhp-compare";

export const DML_NO_SUPPLIER_TOKEN = "__NO_SUPPLIER__";
export const DML_NO_SUPPLIER_LABEL = "Belum ada supplier VHP";

export type DmlSupplierFilterMode = "all" | "with_supplier" | "without_supplier" | "values";

export interface DmlSupplierFilterRule {
  mode: DmlSupplierFilterMode;
  /** Nilai supplier VHP terpilih (atau `DML_NO_SUPPLIER_TOKEN`) saat `mode === "values"`. */
  selectedSuppliers?: string[];
}

export interface DmlSupplierOption {
  value: string;
  label: string;
  count: number;
  isEmptyOption: boolean;
}

export type DmlReconcileSortKey =
  | "item"
  | "dmlQty"
  | "vhpQty"
  | "diff"
  | "vhpInfo"
  | "vhpSupplier"
  | "status";

export interface DmlReconcileSort {
  key: DmlReconcileSortKey;
  dir: "asc" | "desc";
}

export type DmlOutsideSortKey = "code" | "desc" | "dates" | "supplier" | "qty" | "amount";

export interface DmlOutsideSort {
  key: DmlOutsideSortKey;
  dir: "asc" | "desc";
}

export interface DmlOutletDetailExportItem {
  itemCode: string | null;
  itemName: string;
  dmlUnit: string | null;
  outletQtyReq: number | null;
  outletTotal: number | null;
  vhpQty: number;
  vhpUnit: string | null;
  vhpDates: string[];
  vhpSuppliers: string[];
  status: DmlVhpMatchStatus;
  lateTracked: DmlLateTrackedPurchase | null;
}

export interface DmlOutletSummaryExportRow extends DmlOutletReconciliationSummary {
  otherTotal: number;
}

function fmtQtyId(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function normalizeSuppliers(raw: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of raw) {
    const trimmed = String(s ?? "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Mengambil daftar supplier VHP aktual yang tampil di bawah tanggal pada kolom "Tanggal & Supplier VHP". */
export function getReconcileItemVhpSuppliers(
  item: Pick<DmlReconciledItem, "vhpDates" | "vhpSuppliers" | "lateTracked">,
): string[] {
  if (item.vhpDates.length > 0) {
    return normalizeSuppliers(item.vhpSuppliers);
  }
  if (item.lateTracked) {
    return normalizeSuppliers(item.lateTracked.suppliers);
  }
  return [];
}

/** Mengambil daftar supplier VHP pada item tab "Di Luar DML". */
export function getOutsideItemVhpSuppliers(item: Pick<DmlOutsidePurchaseItem, "suppliers">): string[] {
  return normalizeSuppliers(item.suppliers);
}

/** True bila aturan saringan supplier VHP sedang aktif membatasi baris. */
export function isDmlSupplierFilterActive(rule: DmlSupplierFilterRule | undefined): boolean {
  if (!rule) return false;
  return rule.mode !== "all";
}

/** Mengumpulkan pilihan supplier VHP unik beserta jumlah barang yang cocok (urutan A–Z, kosong di paling bawah). */
export function collectDmlSupplierOptions(
  supplierLists: readonly (readonly string[])[],
): DmlSupplierOption[] {
  const counts = new Map<string, number>();
  let emptyCount = 0;

  for (const list of supplierLists) {
    const unique = normalizeSuppliers(list);
    if (unique.length === 0) {
      emptyCount += 1;
      continue;
    }
    for (const sup of unique) {
      counts.set(sup, (counts.get(sup) ?? 0) + 1);
    }
  }

  const options: DmlSupplierOption[] = [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "id-ID"))
    .map(([value, count]) => ({
      value,
      label: value,
      count,
      isEmptyOption: false,
    }));

  if (emptyCount > 0) {
    options.push({
      value: DML_NO_SUPPLIER_TOKEN,
      label: DML_NO_SUPPLIER_LABEL,
      count: emptyCount,
      isEmptyOption: true,
    });
  }

  return options;
}

/** Memeriksa apakah satu daftar supplier VHP milik sebuah baris memenuhi aturan saringan aktif. */
export function matchesDmlSupplierFilter(
  suppliers: readonly string[],
  rule: DmlSupplierFilterRule | undefined,
): boolean {
  if (!rule || rule.mode === "all") return true;
  const normalized = normalizeSuppliers(suppliers);
  if (rule.mode === "with_supplier") return normalized.length > 0;
  if (rule.mode === "without_supplier") return normalized.length === 0;
  if (rule.mode === "values") {
    const selected = rule.selectedSuppliers ?? [];
    if (selected.length === 0) return false;
    const selectedSet = new Set(selected);
    if (normalized.length === 0) {
      return selectedSet.has(DML_NO_SUPPLIER_TOKEN);
    }
    return normalized.some((s) => selectedSet.has(s));
  }
  return true;
}

/** Menghasilkan himpunan checkbox awal saat popover saringan supplier VHP dibuka. */
export function resolveCheckedSuppliersForRule(
  options: readonly DmlSupplierOption[],
  rule: DmlSupplierFilterRule | undefined,
): Set<string> {
  if (!rule || rule.mode === "all") {
    return new Set(options.map((o) => o.value));
  }
  if (rule.mode === "with_supplier") {
    return new Set(options.filter((o) => !o.isEmptyOption).map((o) => o.value));
  }
  if (rule.mode === "without_supplier") {
    return new Set(options.filter((o) => o.isEmptyOption).map((o) => o.value));
  }
  if (rule.mode === "values") {
    const allowed = new Set(rule.selectedSuppliers ?? []);
    return new Set(options.filter((o) => allowed.has(o.value)).map((o) => o.value));
  }
  return new Set(options.map((o) => o.value));
}

/** True hanya bila setiap pilihan supplier yang tersedia pada daftar sedang tercentang. */
export function areAllSuppliersChecked(
  options: readonly DmlSupplierOption[],
  checked: ReadonlySet<string>,
): boolean {
  return options.length > 0 && options.every((o) => checked.has(o.value));
}

/** Ringkasan singkat saringan supplier VHP untuk tombol toolbar dan chip aktif. */
export function describeDmlSupplierFilter(rule: DmlSupplierFilterRule | undefined): string | null {
  if (!rule || rule.mode === "all") return null;
  if (rule.mode === "with_supplier") return "Ada supplier VHP";
  if (rule.mode === "without_supplier") return DML_NO_SUPPLIER_LABEL;
  const selected = rule.selectedSuppliers ?? [];
  if (selected.length === 0) return "Tidak ada dipilih";
  if (selected.length === 1) {
    return selected[0] === DML_NO_SUPPLIER_TOKEN ? DML_NO_SUPPLIER_LABEL : selected[0];
  }
  return `${selected.length} supplier`;
}

export function dmlItemStatusRank(status: DmlVhpMatchStatus, lateTracked: DmlLateTrackedPurchase | null): number {
  switch (status) {
    case "matched_less":
      return 1;
    case "matched_more":
      return 2;
    case "matched_exact":
      return 3;
    case "unpurchased":
      return lateTracked ? 4 : 5;
  }
}

export function formatDmlStatusLabel(
  status: DmlVhpMatchStatus,
  lateTracked?: DmlLateTrackedPurchase | null,
  listDate?: string | null,
): string {
  if (status === "unpurchased" && lateTracked) {
    const formatted = formatDateID(lateTracked.firstDate);
    const crossYear = Boolean(listDate) && lateTracked.firstDate.slice(0, 4) !== String(listDate).slice(0, 4);
    const dateLabel = crossYear
      ? `${formatted.slice(0, 6)}${formatted.slice(8, 10)}`
      : formatted.slice(0, 5);
    return `Masuk Susulan · ${dateLabel}`;
  }
  return dmlMatchStatusLabel(status);
}

export function getDmlReconcileSortValue(item: DmlReconciledItem, key: DmlReconcileSortKey): number | string | null {
  switch (key) {
    case "item":
      return item.itemName;
    case "dmlQty":
      return item.dmlTotal;
    case "vhpQty":
      return item.vhpQty;
    case "diff":
      return item.status === "unpurchased" ? null : item.qtyDiff;
    case "vhpInfo":
      return item.vhpDates[0] ?? item.lateTracked?.firstDate ?? null;
    case "vhpSupplier": {
      const suppliers = getReconcileItemVhpSuppliers(item);
      return suppliers.length > 0 ? suppliers.join(", ") : null;
    }
    case "status":
      return dmlItemStatusRank(item.status, item.lateTracked);
  }
}

function normalizeSortableValue(v: number | string | null): number | string | null {
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v;
}

function compareSortValues(rawX: number | string | null, rawY: number | string | null, dir: 1 | -1): number {
  const x = normalizeSortableValue(rawX);
  const y = normalizeSortableValue(rawY);
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return (
    (typeof x === "number" && typeof y === "number"
      ? x - y
      : String(x).localeCompare(String(y), "id-ID")) * dir
  );
}

/**
 * Mengurutkan item tab "Cocokkan dengan VHP" secara identik antara tabel frontend dan ekspor `.xlsx`.
 * Nilai kosong (`null`) selalu diletakkan di bagian akhir baik untuk urutan naik maupun turun.
 */
export function sortDmlReconcileItems(
  items: readonly DmlReconciledItem[],
  sort: DmlReconcileSort | null,
): DmlReconciledItem[] {
  if (!sort) return [...items];
  const dir: 1 | -1 = sort.dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) =>
    compareSortValues(getDmlReconcileSortValue(a, sort.key), getDmlReconcileSortValue(b, sort.key), dir),
  );
}

export function getDmlOutsideSortValue(item: DmlOutsidePurchaseItem, key: DmlOutsideSortKey): number | string | null {
  switch (key) {
    case "code":
      return item.artNo;
    case "desc":
      return item.description;
    case "dates":
      return item.dates[0] ?? null;
    case "supplier": {
      const suppliers = getOutsideItemVhpSuppliers(item);
      return suppliers.length > 0 ? suppliers.join(", ") : null;
    }
    case "qty":
      return item.vhpQty;
    case "amount":
      return item.vhpClosedAmount;
  }
}

/** Mengurutkan item tab "Di Luar DML" secara identik antara tabel frontend dan ekspor `.xlsx`. */
export function sortDmlOutsideItems(
  items: readonly DmlOutsidePurchaseItem[],
  sort: DmlOutsideSort | null,
): DmlOutsidePurchaseItem[] {
  if (!sort) return [...items];
  const dir: 1 | -1 = sort.dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) =>
    compareSortValues(getDmlOutsideSortValue(a, sort.key), getDmlOutsideSortValue(b, sort.key), dir),
  );
}

function formatDateTag(isoDate: string): string {
  return formatDateID(isoDate).replace(/\//g, "-");
}

/**
 * Menyusun satu worksheet sederhana untuk tabel "Cocokkan dengan VHP" (tanpa ringkasan tambahan),
 * mengikuti persis baris hasil filter dan urutan sort aktif di frontend.
 */
export function buildDmlReconcileSheet(
  items: readonly DmlReconciledItem[],
  listDate: string,
): ClientXlsxSheet {
  const rows: ClientXlsxCellValue[][] = items.map((r) => {
    const outletsText = r.outlets.map((o) => `${o.outlet} (${fmtQtyId(o.qtyReq)})`).join(", ");
    const vhpUnit = r.vhpQty > 0 ? (r.vhpUnit ?? r.dmlUnit ?? "") : "";
    const vhpAmountCell: ClientXlsxCellValue =
      r.vhpQty <= 0
        ? null
        : r.vhpClosedAmount !== null
          ? r.vhpLiveRowsWithoutAmount > 0
            ? `${formatRp(Math.round(r.vhpClosedAmount))} + berjalan`
            : Math.round(r.vhpClosedAmount)
          : "Menunggu tutup hari";
    const diffCell: ClientXlsxCellValue =
      r.status === "unpurchased" ? null : r.status === "matched_exact" ? 0 : r.qtyDiff;
    const vhpDateCell =
      r.vhpDates.length > 0
        ? r.vhpDates.map((d) => formatDateID(d)).join(", ")
        : r.lateTracked
          ? `Masuk ${formatDateID(r.lateTracked.firstDate)}`
          : "";
    const supplierCell = getReconcileItemVhpSuppliers(r).join(", ");
    const statusCell = formatDmlStatusLabel(r.status, r.lateTracked, listDate);

    return [
      r.itemCode ?? "",
      r.itemName,
      outletsText,
      r.dmlQty,
      r.dmlUnit ?? "",
      Math.round(r.dmlTotal),
      r.vhpQty > 0 ? r.vhpQty : null,
      vhpUnit,
      vhpAmountCell,
      diffCell,
      vhpDateCell,
      supplierCell,
      statusCell,
    ];
  });

  return {
    name: `DML ${formatDateTag(listDate)}`,
    columns: [
      { header: "Kode VHP", width: 14 },
      { header: "Nama Barang", width: 34 },
      { header: "Outlet", width: 30 },
      { header: "Diminta DML", align: "right", numFmt: "decimal", width: 16 },
      { header: "Satuan DML", width: 15 },
      { header: "Estimasi DML (Rp)", align: "right", numFmt: "currency", width: 22 },
      { header: "Dibeli VHP", align: "right", numFmt: "decimal", width: 15 },
      { header: "Satuan VHP", width: 15 },
      { header: "Nilai VHP (Rp)", align: "right", numFmt: "currency", width: 22 },
      { header: "Selisih", align: "right", numFmt: "decimal", width: 13 },
      { header: "Tanggal VHP", width: 20 },
      { header: "Supplier VHP", width: 28 },
      { header: "Status", width: 22 },
    ],
    rows,
  };
}

/** Menyusun satu worksheet sederhana untuk tabel "Di Luar DML" sesuai filter & sort frontend. */
export function buildDmlOutsideSheet(
  items: readonly DmlOutsidePurchaseItem[],
  listDate: string,
): ClientXlsxSheet {
  const rows: ClientXlsxCellValue[][] = items.map((r) => [
    r.artNo,
    r.description,
    r.dates.map((d) => formatDateID(d)).join(", "),
    getOutsideItemVhpSuppliers(r).join(", "),
    r.vhpQty,
    r.unit ?? "",
    r.vhpClosedAmount !== null
      ? r.vhpLiveRowsWithoutAmount > 0
        ? `${formatRp(Math.round(r.vhpClosedAmount))} + berjalan`
        : Math.round(r.vhpClosedAmount)
      : "Menunggu tutup hari",
  ]);

  return {
    name: `Di Luar DML ${formatDateTag(listDate)}`,
    columns: [
      { header: "Kode VHP", width: 15 },
      { header: "Nama Barang", width: 34 },
      { header: "Tanggal Beli", width: 20 },
      { header: "Supplier VHP", width: 28 },
      { header: "Jumlah Dibeli", align: "right", numFmt: "decimal", width: 17 },
      { header: "Satuan", width: 13 },
      { header: "Nilai VHP (Rp)", align: "right", numFmt: "currency", width: 22 },
    ],
    rows,
  };
}

/** Menyusun satu worksheet sederhana untuk tabel "Ringkasan per Outlet" (saat tidak ada outlet terbuka). */
export function buildDmlOutletsSummarySheet(
  outlets: readonly DmlOutletSummaryExportRow[],
  listDate: string,
  compareDate: string | null,
): ClientXlsxSheet {
  const columns: ClientXlsxSheet["columns"] = compareDate
    ? [
        { header: "Outlet", width: 26 },
        { header: "Jumlah Barang", align: "right", numFmt: "integer", width: 15 },
        { header: "Sudah Dibeli", align: "right", numFmt: "integer", width: 14 },
        { header: "Belum Dibeli", align: "right", numFmt: "integer", width: 14 },
        { header: `DML ${formatDateID(listDate)} (Rp)`, align: "right", numFmt: "currency", width: 22 },
        { header: `DML ${formatDateID(compareDate)} (Rp)`, align: "right", numFmt: "currency", width: 22 },
        { header: "Realisasi (%)", align: "right", numFmt: "decimal", width: 14 },
      ]
    : [
        { header: "Outlet", width: 26 },
        { header: "Jumlah Barang", align: "right", numFmt: "integer", width: 15 },
        { header: "Sudah Dibeli", align: "right", numFmt: "integer", width: 14 },
        { header: "Belum Dibeli", align: "right", numFmt: "integer", width: 14 },
        { header: "Permintaan DML (Rp)", align: "right", numFmt: "currency", width: 20 },
        { header: "Realisasi (%)", align: "right", numFmt: "decimal", width: 14 },
      ];

  const rows: ClientXlsxCellValue[][] = outlets.map((o) =>
    compareDate
      ? [
          o.outlet,
          o.lineCount,
          o.purchasedLines,
          o.unpurchasedLines,
          Math.round(o.totalRequest),
          Math.round(o.otherTotal),
          o.fulfillmentPct,
        ]
      : [
          o.outlet,
          o.lineCount,
          o.purchasedLines,
          o.unpurchasedLines,
          Math.round(o.totalRequest),
          o.fulfillmentPct,
        ],
  );

  return {
    name: `Per Outlet ${formatDateTag(listDate)}`,
    columns,
    rows,
  };
}

/** Menyusun satu worksheet sederhana untuk tabel rincian barang 1 outlet yang sedang dibuka di tab "Ringkasan per Outlet". */
export function buildDmlOutletDetailSheet(
  outletName: string,
  items: readonly DmlOutletDetailExportItem[],
  listDate: string,
): ClientXlsxSheet {
  const rows: ClientXlsxCellValue[][] = items.map((it) => {
    const vhpUnit = it.vhpQty > 0 ? (it.vhpUnit ?? it.dmlUnit ?? "") : "";
    const vhpDateCell =
      it.vhpDates.length > 0
        ? it.vhpDates.map((d) => formatDateID(d)).join(", ")
        : it.lateTracked
          ? `Masuk ${formatDateID(it.lateTracked.firstDate)}`
          : "";
    const supplierCell = getReconcileItemVhpSuppliers(it).join(", ");

    return [
      it.itemCode ?? "",
      it.itemName,
      it.outletQtyReq,
      it.dmlUnit ?? "",
      it.outletTotal !== null ? Math.round(it.outletTotal) : null,
      it.vhpQty > 0 ? it.vhpQty : null,
      vhpUnit,
      vhpDateCell,
      supplierCell,
      formatDmlStatusLabel(it.status, it.lateTracked, listDate),
    ];
  });

  return {
    name: `Outlet ${outletName}`,
    columns: [
      { header: "Kode VHP", width: 14 },
      { header: "Barang", width: 34 },
      { header: "Diminta Outlet", align: "right", numFmt: "decimal", width: 18 },
      { header: "Satuan DML", width: 15 },
      { header: "Estimasi Outlet (Rp)", align: "right", numFmt: "currency", width: 24 },
      { header: "Dibeli VHP", align: "right", numFmt: "decimal", width: 15 },
      { header: "Satuan VHP", width: 15 },
      { header: "Tanggal VHP", width: 20 },
      { header: "Supplier VHP", width: 28 },
      { header: "Status", width: 22 },
    ],
    rows,
  };
}
