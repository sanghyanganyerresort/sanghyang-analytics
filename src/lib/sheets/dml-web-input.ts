/**
 * Logika murni input web DML (Daily Market List):
 * daftar outlet & tempat belanja nyata, validasi tambah/ubah/hapus baris belanja,
 * katalog saran barang dari riwayat DML, penamaan lembar DD-MM-YY, dan ekspor CSV.
 */

export const DML_OUTLETS: readonly string[] = [
  "MAIN KITCHEN",
  "SUNSET GRILL",
  "MAIN STORE",
  "BISTRO",
  "BAR",
  "DBC",
  "HOUSEKEEPING",
  "ENGINEERING",
  "MR",
] as const;

export const DML_CHANNELS: readonly string[] = [
  "DARUS PUTRA",
  "CASH ANYER",
  "CC CORPORATE",
  "ONLINE",
  "SUKANDA JAYA",
  "ADI SUKSES",
  "SURYA PERTIWI",
  "SINAR ANDARU",
  "ENG",
] as const;

export const DML_UNITS: readonly string[] = [
  "Kg",
  "Pack",
  "Pcs",
  "Can",
  "Btl",
  "Gln",
  "Jrg",
  "Carton",
  "Slop",
  "Ltr",
  "Tank",
  "Box",
  "Roll",
  "Drg",
  "Ikat",
  "Mtr",
] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Mengubah YYYY-MM-DD menjadi nama lembar DML baku DD-MM-YY (misal 2026-12-06 -> "06-12-26"). */
export function formatDmlSheetName(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  return `${isoDate.slice(8, 10)}-${isoDate.slice(5, 7)}-${isoDate.slice(2, 4)}`;
}

export interface DmlLineInput {
  sheetName: string;
  lineId?: string | null;
  outlet: string;
  itemCode?: string | null;
  itemName: string;
  unit?: string | null;
  price?: number | string | null;
  soh?: number | string | null;
  qtyReq?: number | string | null;
  purchaseChannel?: string | null;
  note?: string | null;
  expectedVersion?: number | null;
  changeNote?: string | null;
}

export interface ValidatedDmlLine {
  sheetName: string;
  lineId: string | null;
  outlet: string;
  itemCode: string | null;
  itemName: string;
  unit: string | null;
  price: number | null;
  soh: number | null;
  qtyReq: number | null;
  total: number | null;
  purchaseChannel: string | null;
  note: string | null;
  expectedVersion: number | null;
  changeNote: string | null;
}

function parseOptionalNumber(raw: number | string | null | undefined): { value: number | null; invalid: boolean } {
  if (raw === null || raw === undefined) return { value: null, invalid: false };
  const text = String(raw).trim();
  if (text === "") return { value: null, invalid: false };
  const num = Number(text);
  if (!Number.isFinite(num)) return { value: null, invalid: true };
  return { value: num, invalid: false };
}

/** Memvalidasi 1 baris permintaan belanja DML sebelum dikirim ke database. */
export function validateDmlLineInput(input: DmlLineInput): { line: ValidatedDmlLine | null; error: string | null } {
  const sheetName = String(input.sheetName ?? "").trim();
  if (!sheetName) return { line: null, error: "Pilih lembar DML terlebih dahulu." };

  const outlet = String(input.outlet ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  if (!outlet) return { line: null, error: "Pilih outlet atau seksi tujuan terlebih dahulu." };
  if (outlet.length > 48) return { line: null, error: "Nama outlet terlalu panjang (maksimal 48 huruf)." };

  const itemName = String(input.itemName ?? "").trim().replace(/\s+/g, " ");
  if (itemName.length < 2) return { line: null, error: "Nama barang minimal 2 huruf." };
  if (itemName.length > 160) return { line: null, error: "Nama barang terlalu panjang (maksimal 160 huruf)." };

  const priceRes = parseOptionalNumber(input.price);
  if (priceRes.invalid || (priceRes.value !== null && priceRes.value < 0)) {
    return { line: null, error: "Harga harus berupa angka dan tidak boleh negatif." };
  }

  const sohRes = parseOptionalNumber(input.soh);
  if (sohRes.invalid || (sohRes.value !== null && sohRes.value < 0)) {
    return { line: null, error: "Sisa stok (SOH) harus berupa angka yang sah dan tidak boleh negatif." };
  }

  const qtyRes = parseOptionalNumber(input.qtyReq);
  if (qtyRes.invalid || (qtyRes.value !== null && qtyRes.value < 0)) {
    return { line: null, error: "Jumlah diminta tidak boleh negatif." };
  }

  const total =
    priceRes.value !== null && qtyRes.value !== null ? Math.round(priceRes.value * qtyRes.value * 100) / 100 : null;

  const itemCode = String(input.itemCode ?? "").trim();
  const unit = String(input.unit ?? "").trim();
  const purchaseChannel = String(input.purchaseChannel ?? "").trim().replace(/\s+/g, " ");
  const note = String(input.note ?? "").trim();
  const lineId = String(input.lineId ?? "").trim() || null;
  const expectedVersion =
    input.expectedVersion !== null && input.expectedVersion !== undefined && Number.isInteger(input.expectedVersion)
      ? input.expectedVersion
      : null;
  const changeNote = String(input.changeNote ?? "").trim();
  if (lineId && changeNote.length < 3) {
    return {
      line: null,
      error: "Catatan / alasan perubahan baris DML wajib diisi minimal 3 karakter agar tercatat di log permanen.",
    };
  }
  if (changeNote.length > 300) {
    return { line: null, error: "Catatan / alasan perubahan maksimal 300 karakter." };
  }

  return {
    line: {
      sheetName,
      lineId,
      outlet,
      itemCode: itemCode ? itemCode.slice(0, 40) : null,
      itemName,
      unit: unit ? unit.slice(0, 32) : null,
      price: priceRes.value,
      soh: sohRes.value,
      qtyReq: qtyRes.value,
      total,
      purchaseChannel: purchaseChannel ? purchaseChannel.slice(0, 80) : null,
      note: note ? note.slice(0, 200) : null,
      expectedVersion,
      changeNote: changeNote || null,
    },
    error: null,
  };
}

export interface DmlCatalogEntry {
  item_code: string | null;
  item_name: string;
  unit: string | null;
  price: number | null;
  purchase_channel: string | null;
  outlet: string;
}

/** Menyusun katalog barang unik dari riwayat DML terbaru agar form tambah barang bisa otomatis mengisi satuan, harga, dan tempat belanja. */
export function buildDmlCatalog(lines: readonly DmlCatalogEntry[]): DmlCatalogEntry[] {
  const byKey = new Map<string, DmlCatalogEntry>();
  for (const row of lines) {
    const cleanName = row.item_name.trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...row, item_name: cleanName });
      continue;
    }
    if (existing.price === null && row.price !== null) {
      byKey.set(key, { ...row, item_name: cleanName });
    }
  }
  return [...byKey.values()].sort((a, b) => a.item_name.localeCompare(b.item_name, "id"));
}

/** Menyarankan tanggal DML baru yang belum terpakai (mulai dari hari ini, geser +1 hari bila tanggal hari ini sudah ada). */
export function suggestNewDmlDate(existingDates: readonly string[], todayIso: string): string {
  if (!isValidIsoDate(todayIso)) return todayIso;
  const taken = new Set(existingDates);
  const [y, m, d] = todayIso.split("-").map(Number);
  for (let offset = 0; offset <= 30; offset++) {
    const candidate = new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
    if (!taken.has(candidate)) return candidate;
  }
  return todayIso;
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface DmlCsvRow {
  outlet: string;
  item_code: string | null;
  item_name: string;
  unit: string | null;
  price: number | null;
  soh: number | null;
  qty_req: number | null;
  total: number | null;
  purchase_channel: string | null;
  note: string | null;
}

/** Membuat file CSV DML ber-BOM UTF-8 siap buka di Excel. */
export function buildDmlCsv(lines: readonly DmlCsvRow[]): string {
  const header = "Outlet,Kode Barang,Nama Barang,Satuan,Harga,Stok (SOH),Diminta,Total,Beli di / Dept,Catatan";
  const body = lines.map((l) =>
    [
      csvCell(l.outlet),
      csvCell(l.item_code ?? ""),
      csvCell(l.item_name),
      csvCell(l.unit ?? ""),
      csvCell(l.price ?? ""),
      csvCell(l.soh ?? ""),
      csvCell(l.qty_req ?? ""),
      csvCell(l.total !== null ? Math.round(l.total) : ""),
      csvCell(l.purchase_channel ?? ""),
      csvCell(l.note ?? ""),
    ].join(","),
  );
  return `\uFEFF${[header, ...body].join("\r\n")}\r\n`;
}
