import { formatActorDepartments } from "@/lib/auth/capabilities";
import type { ClientXlsxCellValue, ClientXlsxSheet } from "@/lib/export/client-xlsx";
import { formatDateID } from "@/lib/format-date";
import { isValidIsoDate } from "@/lib/sheets/hk-web-input";
import type { GmOutgoingDiscrepancy } from "./daily-monitor";

function fmtQtyId(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function formatDiscrepancyRemark(row: GmOutgoingDiscrepancy): string {
  if (row.kind === "qty_mismatch") {
    const cleanUnit = row.unit?.trim();
    return `${row.kindLabel} (VHP ${fmtQtyId(row.vhpQty)}${cleanUnit ? ` ${cleanUnit}` : ""})`;
  }
  return row.kindLabel;
}

/**
 * Membangun lembar kerja Excel (.xlsx) untuk seluruh baris bagian "Outgoing Manual Belum Masuk VHP"
 * di `/pantauan-harian` (tanpa pemotongan 25 baris layar, tanpa nominal rupiah, dan tanpa `only_vhp`).
 * Kolom mengikuti keputusan pemilik 30 Des 2026:
 * Tanggal, Penginput, Departemen, Dari → Ke, Kode Barang, Nama Barang, Qty Manual, Satuan, Keterangan.
 */
export function buildPantauanOutgoingXlsxSheet(rows: readonly GmOutgoingDiscrepancy[]): ClientXlsxSheet {
  const safeRows = rows.filter((r) => r.kind !== "only_vhp");
  const dataRows: ClientXlsxCellValue[][] = safeRows.map((row) => {
    const rawDept = row.departmentLabel?.trim() || formatActorDepartments(row.actorUsernames);
    const dept = rawDept === "-" ? "" : rawDept;
    const unit = row.unit?.trim() ?? "";
    const dateText = isValidIsoDate(row.transferDate) ? formatDateID(row.transferDate) : row.transferDate;
    return [
      dateText,
      row.actorLabel,
      dept,
      `${row.fromStoreLabel} → ${row.toStoreLabel}`,
      row.itemCode,
      row.itemName,
      Number.isFinite(row.manualQty) ? row.manualQty : null,
      unit,
      formatDiscrepancyRemark(row),
    ];
  });

  return {
    name: "Outgoing Belum Masuk VHP",
    columns: [
      { header: "Tanggal", align: "center", width: 13 },
      { header: "Penginput", align: "left", width: 18 },
      { header: "Departemen", align: "left", width: 28 },
      { header: "Dari → Ke", align: "left", width: 24 },
      { header: "Kode Barang", align: "left", width: 15 },
      { header: "Nama Barang", align: "left", width: 34 },
      { header: "Qty Manual", align: "right", numFmt: "decimal", width: 14 },
      { header: "Satuan", align: "left", width: 11 },
      { header: "Keterangan", align: "left", width: 28 },
    ],
    rows: dataRows,
  };
}

/** Membentuk nama berkas unduhan `.xlsx` yang konsisten dan aman lintas sistem operasi. */
export function buildPantauanOutgoingXlsxFilename(todayIso: string): string {
  const clean = todayIso.trim();
  const dateTag = isValidIsoDate(clean) ? formatDateID(clean).replace(/\//g, "-") : "export";
  return `Outgoing_Manual_Belum_Masuk_VHP_${dateTag}.xlsx`;
}
