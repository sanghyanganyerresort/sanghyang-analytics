/**
 * Modul murni pencocokan DML (Daily Market List) Google Sheet terhadap pembelian sistem VHP.
 *
 * Aturan bisnis pemilik (16 Des 2026):
 * - DML berjalan di Google Sheet, difokuskan mulai 13 Desember 2026 ("2026-12-13") ke depan.
 * - Lembar lama (< 13 Des 2026) dan lembar Input Web kosong tidak ditampilkan / dibersihkan.
 * - Setiap lembar DML bertanggal T (mis. 13/12/2026) dicocokkan terhadap pembelian VHP
 *   pada periode T+1 s.d. T+5 hari (mis. 14/12/2026 s.d. 18/12/2026), begitu seterusnya.
 */

export const DML_GOOGLE_SHEET_MIN_DATE = "2026-12-13";
export const DML_VHP_WINDOW_START_OFFSET_DAYS = 1;
export const DML_VHP_WINDOW_END_OFFSET_DAYS = 5;
export const DML_VHP_LATE_TRACK_END_OFFSET_DAYS = 30;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ONLINE_CHANNEL_RE = /\bonline\b/i;
const QTY_TOLERANCE = 0.001;

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

function tryParseIsoDateUtc(raw: unknown): { iso: string; dt: Date } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const m = ISO_DATE_RE.exec(trimmed);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return { iso: trimmed, dt };
}

/** True bila `raw` adalah string tanggal ISO kalender valid `YYYY-MM-DD`. */
export function isValidIsoDateString(raw: unknown): raw is string {
  return tryParseIsoDateUtc(raw) !== null;
}

function parseIsoDateUtc(iso: string): Date {
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) throw new Error(`Tanggal harus berformat YYYY-MM-DD, diterima "${iso}".`);
  const parsed = tryParseIsoDateUtc(iso);
  if (!parsed) {
    throw new Error(`Tanggal tidak sah: "${iso}".`);
  }
  return parsed.dt;
}

export function shiftIsoDate(iso: string, deltaDays: number): string {
  const dt = parseIsoDateUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function diffIsoDays(fromIso: string, toIso: string): number {
  const fromMs = parseIsoDateUtc(fromIso).getTime();
  const toMs = parseIsoDateUtc(toIso).getTime();
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Menentukan batas tanggal paling awal tab Google Sheet DML yang ditarik & disimpan.
 * Minimal selalu 2026-12-13 (keputusan pemilik 16 Des 2026); env `DML_MIN_LIST_DATE`
 * hanya bisa memajukan batas lebih baru, tidak memundurkannya ke sebelum 2026-12-13.
 */
export function resolveDmlMinListDate(envValue?: string | null): string {
  const raw = envValue?.trim();
  if (!raw) return DML_GOOGLE_SHEET_MIN_DATE;
  if (!ISO_DATE_RE.test(raw)) {
    throw new Error(`DML_MIN_LIST_DATE harus YYYY-MM-DD, terisi "${raw}".`);
  }
  // Validasi kalender agar tanggal mustahil (mis. 2026-02-30) langsung ditolak.
  parseIsoDateUtc(raw);
  return raw > DML_GOOGLE_SHEET_MIN_DATE ? raw : DML_GOOGLE_SHEET_MIN_DATE;
}

/**
 * Menyaring daftar lembar DML agar hanya menampilkan lembar Google Sheet aktif sejak 13 Des 2026,
 * bebas dari lembar Input Web kosong dan arsip sebelum 13 Des 2026.
 */
export function filterActiveGoogleSheetDml<T extends { sheet_name: string; list_date: string }>(
  sheets: readonly T[],
  sheetModes?: Readonly<Record<string, "sheet" | "web">>,
  minDate: string = DML_GOOGLE_SHEET_MIN_DATE,
): T[] {
  return sheets
    .filter((s) => {
      if (sheetModes?.[s.sheet_name] === "web") return false;
      const date = String(s.list_date ?? "").slice(0, 10);
      return date >= minDate;
    })
    .sort((a, b) => b.list_date.localeCompare(a.list_date) || b.sheet_name.localeCompare(a.sheet_name));
}

/**
 * Menghitung jendela pencocokan pembelian VHP untuk satu lembar DML bertanggal `listDate`:
 * bawaan H+1 s.d. H+5 (mis. DML 2026-12-13 -> pembelian VHP 2026-12-14 s.d. 2026-12-18).
 */
export function computeDmlVhpWindow(
  listDate: string,
  startOffsetDays: number = DML_VHP_WINDOW_START_OFFSET_DAYS,
  endOffsetDays: number = DML_VHP_WINDOW_END_OFFSET_DAYS,
): { dateFrom: string; dateTo: string } {
  const dateFrom = shiftIsoDate(listDate, startOffsetDays);
  const dateTo = shiftIsoDate(listDate, endOffsetDays);
  return { dateFrom, dateTo };
}

/**
 * Menghitung jendela pelacakan pembelian susulan di VHP setelah periode normal H+5 selesai:
 * bawaan H+6 s.d. H+30 (mis. DML 2026-12-13 -> susulan 2026-12-19 s.d. 2027-01-12).
 */
export function computeDmlLateTrackingWindow(
  listDate: string,
  normalEndOffsetDays: number = DML_VHP_WINDOW_END_OFFSET_DAYS,
  lateEndOffsetDays: number = DML_VHP_LATE_TRACK_END_OFFSET_DAYS,
): { dateFrom: string; dateTo: string } {
  if (!Number.isInteger(normalEndOffsetDays) || !Number.isInteger(lateEndOffsetDays) || lateEndOffsetDays <= normalEndOffsetDays) {
    throw new Error("Rentang pelacakan susulan harus lebih panjang daripada periode normal DML.");
  }
  const dateFrom = shiftIsoDate(listDate, normalEndOffsetDays + 1);
  const dateTo = shiftIsoDate(listDate, lateEndOffsetDays);
  return { dateFrom, dateTo };
}

/** True bila saluran pembelian DML di Google Sheet bertanda belanja Online (mis. "Online" / "ONLINE"). */
export function isDmlOnlinePurchaseChannel(channels: readonly (string | null | undefined)[]): boolean {
  return channels.some((c) => typeof c === "string" && ONLINE_CHANNEL_RE.test(c));
}

/**
 * Menyaring baris pembelian VHP susulan agar hanya mempertahankan barang yang kode artikel
 * atau nama persisnya (untuk baris tanpa kode) muncul di lembar DML aktif, sehingga payload
 * RSC ke browser tetap ringkas dan tidak memuat seluruh transaksi 25 hari gudang.
 */
export function filterLateVhpRowsForDmlLines(
  dmlLines: readonly Pick<DmlReconcileLineInput, "item_code" | "item_name">[],
  lateRows: readonly DmlVhpPurchaseRow[],
): DmlVhpPurchaseRow[] {
  if (dmlLines.length === 0 || lateRows.length === 0) return [];
  const dmlCodes = new Set<string>();
  const codelessNames = new Set<string>();
  for (const line of dmlLines) {
    const code = normalizeDmlArticleCode(line.item_code);
    if (code) {
      dmlCodes.add(code);
    } else {
      const nameKey = normalizeItemNameKey(line.item_name ?? "");
      if (nameKey) codelessNames.add(nameKey);
    }
  }
  return lateRows.filter((row) => {
    const code = normalizeDmlArticleCode(row.art_no);
    if (code && dmlCodes.has(code)) return true;
    if (codelessNames.size > 0) {
      const nameKey = normalizeItemNameKey(row.description ?? "");
      if (nameKey && codelessNames.has(nameKey)) return true;
    }
    return false;
  });
}

/** Menormalkan kode artikel VHP (buang nol di depan seperti "001104003" -> "1104003"). */
export function normalizeDmlArticleCode(raw: string | null | undefined): string | null {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) {
    const stripped = cleaned.replace(/^0+/, "");
    return stripped.length > 0 ? stripped : null;
  }
  return cleaned.toUpperCase();
}

function normalizeItemNameKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

export interface DmlReconcileLineInput {
  row_no: number;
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

export interface DmlVhpPurchaseRow {
  receive_date: string;
  art_no: string;
  description: string;
  unit: string | null;
  qty: number;
  /** Nilai rupiah dari `weekly_purchase_lines` (tutup hari VHP); null untuk receiving hari berjalan (`in_vhp`). */
  amount: number | null;
  supplier_name: string | null;
  doc_no: string | null;
  source: "vhp_closed" | "vhp_live";
}

export interface DmlVhpWindowData {
  dateFrom: string;
  dateTo: string;
  rows: DmlVhpPurchaseRow[];
  /** Rentang pelacakan pembelian susulan setelah `dateTo` (bawaan H+6 s.d. H+30). */
  lateTrackingFrom?: string | null;
  lateTrackingTo?: string | null;
  /** Baris pembelian VHP strictly setelah `dateTo` hingga `lateTrackingTo` untuk melacak barang yang telat masuk. */
  lateRows?: DmlVhpPurchaseRow[];
  vhpLastSyncedAt: string | null;
  vhpBusinessDate: string | null;
  vhpClosedMaxDate: string | null;
}

export interface ClosedVhpPurchaseInput {
  receive_date: string;
  supplier_name: string | null;
  art_no: string | null;
  description: string;
  unit: string | null;
  qty: number;
  amount: number;
}

export interface LiveVhpReceivingInput {
  movement_date: string;
  item_code: string;
  item_name: string;
  unit: string | null;
  qty_in: number;
  vhp_supplier: string | null;
  vhp_doc_no: string | null;
  vhp_delivery_note: string | null;
}

/**
 * Menggabungkan pembelian tutup hari VHP (`weekly_purchase_lines`) dengan receiving hari berjalan
 * (`sheet_hk_movements` jenis `in_vhp`) tanpa penghitungan ganda.
 * Setiap pasangan `(tanggal, kode artikel)` yang sudah ada di `weekly_purchase_lines` memakai
 * baris tutup hari (bernilai Rp pasti); tanggal berjalan yang belum masuk `weekly_purchase_lines`
 * otomatis dilengkapi dari `in_vhp` dengan `amount = null` (Zero Mock Data).
 */
export function mergeVhpPurchaseSources(
  closedRows: readonly ClosedVhpPurchaseInput[],
  liveRows: readonly LiveVhpReceivingInput[],
): DmlVhpPurchaseRow[] {
  const closedDateCodes = new Set<string>();
  const out: DmlVhpPurchaseRow[] = [];

  for (const r of closedRows) {
    const date = String(r.receive_date ?? "").slice(0, 10);
    const code = normalizeDmlArticleCode(r.art_no);
    const qty = Number(r.qty ?? 0);
    if (!date || !code || !Number.isFinite(qty) || qty <= 0) continue;
    closedDateCodes.add(`${date}|${code}`);
    const amt = Number(r.amount);
    out.push({
      receive_date: date,
      art_no: code,
      description: String(r.description ?? code).trim() || code,
      unit: r.unit?.trim() || null,
      qty: round4(qty),
      amount: Number.isFinite(amt) ? round2(amt) : null,
      supplier_name: r.supplier_name?.trim() || null,
      doc_no: null,
      source: "vhp_closed",
    });
  }

  for (const r of liveRows) {
    const date = String(r.movement_date ?? "").slice(0, 10);
    const code = normalizeDmlArticleCode(r.item_code);
    const qty = Number(r.qty_in ?? 0);
    if (!date || !code || !Number.isFinite(qty) || qty <= 0) continue;
    if (closedDateCodes.has(`${date}|${code}`)) continue;
    out.push({
      receive_date: date,
      art_no: code,
      description: String(r.item_name ?? code).trim() || code,
      unit: r.unit?.trim() || null,
      qty: round4(qty),
      amount: null,
      supplier_name: r.vhp_supplier?.trim() || null,
      doc_no: r.vhp_doc_no?.trim() || r.vhp_delivery_note?.trim() || null,
      source: "vhp_live",
    });
  }

  return out.sort(
    (a, b) =>
      a.receive_date.localeCompare(b.receive_date) ||
      a.art_no.localeCompare(b.art_no) ||
      a.source.localeCompare(b.source),
  );
}

export type DmlVhpMatchStatus = "matched_exact" | "matched_less" | "matched_more" | "unpurchased";

export interface DmlOutletShare {
  outlet: string;
  qtyReq: number | null;
  total: number | null;
  soh: number | null;
  channel: string | null;
  note: string | null;
  rowNo: number;
}

export interface DmlLateTrackedPurchase {
  /** Tanggal pertama barang terlacak masuk di Pembelian VHP setelah periode normal 5 hari berakhir. */
  firstDate: string;
  /** Seluruh tanggal masuk susulan dalam jendela pelacakan (terurut naik). */
  dates: string[];
  /** Jumlah (qty) yang tercatat pada tanggal pertama susulan agar tidak tercampur belanja minggu berikutnya. */
  qty: number;
  unit: string | null;
  /** Nilai rupiah tutup hari pada tanggal pertama susulan; null bila masih transaksi hari berjalan. */
  closedAmount: number | null;
  liveRowsWithoutAmount: number;
  suppliers: string[];
  docs: string[];
  receiptCount: number;
  /** Selisih hari kalender sejak tanggal DML sampai tanggal pertama masuk VHP. */
  daysAfterDml: number;
  matchedBy: "code" | "name";
}

export interface DmlReconciledItem {
  key: string;
  itemCode: string | null;
  hasCode: boolean;
  itemName: string;
  dmlUnit: string | null;
  dmlQty: number | null;
  dmlPrice: number | null;
  dmlTotal: number;
  dmlChannels: string[];
  dmlNotes: string[];
  isOnline: boolean;
  outlets: DmlOutletShare[];
  outletNames: string[];
  vhpQty: number;
  vhpUnit: string | null;
  vhpDescription: string | null;
  /** Total Rp dari transaksi VHP yang sudah tutup hari; null bila belum dibeli atau hanya ada receiving hari berjalan. */
  vhpClosedAmount: number | null;
  vhpLiveRowsWithoutAmount: number;
  vhpDates: string[];
  vhpSuppliers: string[];
  vhpDocs: string[];
  vhpReceiptCount: number;
  qtyDiff: number | null;
  status: DmlVhpMatchStatus;
  matchedBy: "code" | "name" | null;
  unitMismatch: boolean;
  /** Terisi otomatis bila status 5 hari masih `unpurchased` tetapi barang ditemukan masuk VHP di tanggal susulan (H+6..H+30). */
  lateTracked: DmlLateTrackedPurchase | null;
}

export interface DmlOutsidePurchaseItem {
  artNo: string;
  description: string;
  unit: string | null;
  vhpQty: number;
  vhpClosedAmount: number | null;
  vhpLiveRowsWithoutAmount: number;
  dates: string[];
  suppliers: string[];
  docs: string[];
  receiptCount: number;
}

export interface DmlOutletReconciliationSummary {
  outlet: string;
  lineCount: number;
  totalRequest: number;
  purchasedLines: number;
  exactLines: number;
  partialOrMoreLines: number;
  unpurchasedLines: number;
  fulfillmentPct: number | null;
}

export interface DmlVhpReconciliationSummary {
  windowStart: string;
  windowEnd: string;
  dmlLineCount: number;
  dmlUniqueItemCount: number;
  dmlTotalAmount: number;
  purchasedItemCount: number;
  exactCount: number;
  lessCount: number;
  moreCount: number;
  unpurchasedCount: number;
  unpurchasedEstimateTotal: number;
  onlineItemCount: number;
  onlinePurchasedCount: number;
  onlineLateTrackedCount: number;
  lateTrackedCount: number;
  lateTrackedEstimateTotal: number;
  lateWindowStart: string | null;
  lateWindowEnd: string | null;
  fulfillmentRatePct: number | null;
  outsideDmlCount: number;
  outsideDmlClosedAmount: number;
  vhpTotalClosedAmount: number;
  vhpMatchedClosedAmount: number;
  vhpLiveRowCount: number;
  vhpLiveDates: string[];
  vhpCoveredDates: string[];
  vhpLatestPurchaseDate: string | null;
}

export interface DmlVhpReconciliationResult {
  summary: DmlVhpReconciliationSummary;
  items: DmlReconciledItem[];
  outsideDml: DmlOutsidePurchaseItem[];
  outlets: DmlOutletReconciliationSummary[];
}

interface VhpAggBucket {
  artNo: string;
  description: string;
  unit: string | null;
  qty: number;
  closedAmount: number;
  hasClosedAmount: boolean;
  liveRowsWithoutAmount: number;
  dates: Set<string>;
  suppliers: Set<string>;
  docs: Set<string>;
  receiptCount: number;
}

function buildLateTrackedMatch(
  rows: readonly DmlVhpPurchaseRow[],
  listDate: string,
  matchedBy: "code" | "name",
): DmlLateTrackedPurchase | null {
  if (rows.length === 0) return null;
  const dates = [...new Set(rows.map((r) => r.receive_date))].sort();
  const firstDate = dates[0];
  if (!firstDate) return null;
  const firstDayRows = rows.filter((r) => r.receive_date === firstDate);
  let qty = 0;
  let closedAmount = 0;
  let hasClosedAmount = false;
  let liveRowsWithoutAmount = 0;
  let unit: string | null = null;
  const suppliers = new Set<string>();
  const docs = new Set<string>();

  for (const r of firstDayRows) {
    qty = round4(qty + r.qty);
    if (!unit && r.unit?.trim()) unit = r.unit.trim();
    if (r.amount !== null && Number.isFinite(r.amount)) {
      closedAmount = round2(closedAmount + r.amount);
      hasClosedAmount = true;
    } else {
      liveRowsWithoutAmount += 1;
    }
    if (r.supplier_name?.trim()) suppliers.add(r.supplier_name.trim());
    if (r.doc_no?.trim()) docs.add(r.doc_no.trim());
  }

  return {
    firstDate,
    dates,
    qty,
    unit,
    closedAmount: hasClosedAmount ? closedAmount : null,
    liveRowsWithoutAmount,
    suppliers: [...suppliers].sort(),
    docs: [...docs].sort(),
    receiptCount: firstDayRows.length,
    daysAfterDml: diffIsoDays(listDate, firstDate),
    matchedBy,
  };
}

/**
 * Mencocokkan seluruh item DML pada satu lembar tanggal `listDate` terhadap pembelian VHP
 * pada periode `listDate + 1` s.d. `listDate + 5` hari.
 *
 * Barang yang diminta lebih dari satu outlet (mis. Main Kitchen + Sunset Grill) digabungkan
 * berdasarkan kode artikel VHP karena Purchasing melakukan pembelian gabungan per kode artikel,
 * sementara rincian permintaan per outlet tetap dipertahankan untuk transparansi.
 *
 * Bila `lateVhpPurchases` disertakan, barang yang masih berstatus `unpurchased` di periode 5 hari
 * otomatis dilacak pada pembelian VHP susulan (`> dateTo` s.d. `lateWindow.dateTo`, bawaan H+30)
 * tanpa mengubah angka realisasi 5 hari.
 */
export function reconcileDmlWithVhpPurchases(params: {
  listDate: string;
  dmlLines: readonly DmlReconcileLineInput[];
  vhpPurchases: readonly DmlVhpPurchaseRow[];
  windowOverride?: { dateFrom: string; dateTo: string };
  lateVhpPurchases?: readonly DmlVhpPurchaseRow[];
  lateWindowOverride?: { dateFrom: string; dateTo: string };
}): DmlVhpReconciliationResult {
  const window = params.windowOverride ?? computeDmlVhpWindow(params.listDate);
  const { dateFrom, dateTo } = window;
  const hasLateInput = Boolean(params.lateWindowOverride || (params.lateVhpPurchases && params.lateVhpPurchases.length > 0));
  const rawLateWindow = hasLateInput
    ? (params.lateWindowOverride ?? {
        dateFrom: shiftIsoDate(dateTo, 1),
        dateTo: computeDmlLateTrackingWindow(params.listDate).dateTo,
      })
    : null;
  const lateWindow =
    rawLateWindow &&
    isValidIsoDateString(rawLateWindow.dateFrom) &&
    isValidIsoDateString(rawLateWindow.dateTo) &&
    rawLateWindow.dateFrom <= rawLateWindow.dateTo &&
    rawLateWindow.dateTo > dateTo
      ? rawLateWindow
      : null;

  // Saring ketat ke rentang [dateFrom, dateTo] dengan validasi ISO kalender agar tanggal kosong/tidak sah diabaikan.
  const scopedPurchases: DmlVhpPurchaseRow[] = [];
  for (const p of params.vhpPurchases) {
    const validDate = tryParseIsoDateUtc(p.receive_date)?.iso ?? null;
    if (validDate !== null && validDate >= dateFrom && validDate <= dateTo && Number.isFinite(p.qty) && p.qty > 0) {
      scopedPurchases.push(validDate === p.receive_date ? p : { ...p, receive_date: validDate });
    }
  }

  // Saring ketat pembelian susulan strictly setelah dateTo dengan kondisi positif & validasi ISO kalender.
  const lateByCode = new Map<string, DmlVhpPurchaseRow[]>();
  const lateByName = new Map<string, Map<string, DmlVhpPurchaseRow[]>>();
  if (lateWindow && params.lateVhpPurchases && params.lateVhpPurchases.length > 0) {
    for (const p of params.lateVhpPurchases) {
      const validDate = tryParseIsoDateUtc(p.receive_date)?.iso ?? null;
      if (
        validDate === null ||
        !(validDate > dateTo && validDate >= lateWindow.dateFrom && validDate <= lateWindow.dateTo) ||
        !Number.isFinite(p.qty) ||
        p.qty <= 0
      ) {
        continue;
      }
      const code = normalizeDmlArticleCode(p.art_no);
      if (!code) continue;
      const normalizedRow: DmlVhpPurchaseRow = { ...p, receive_date: validDate, art_no: code };
      const codeList = lateByCode.get(code) ?? [];
      codeList.push(normalizedRow);
      lateByCode.set(code, codeList);

      const nameKey = normalizeItemNameKey(p.description ?? "");
      if (nameKey) {
        let byCodeMap = lateByName.get(nameKey);
        if (!byCodeMap) {
          byCodeMap = new Map();
          lateByName.set(nameKey, byCodeMap);
        }
        const nameRows = byCodeMap.get(code) ?? [];
        nameRows.push(normalizedRow);
        byCodeMap.set(code, nameRows);
      }
    }
  }

  // 1. Agregasi pembelian VHP per kode artikel
  const vhpByCode = new Map<string, VhpAggBucket>();
  const vhpByName = new Map<string, VhpAggBucket[]>();
  const vhpCoveredDatesSet = new Set<string>();
  const vhpLiveDatesSet = new Set<string>();
  let vhpTotalClosedAmount = 0;
  let vhpLiveRowCount = 0;

  for (const p of scopedPurchases) {
    const code = normalizeDmlArticleCode(p.art_no);
    if (!code) continue;
    vhpCoveredDatesSet.add(p.receive_date);
    if (p.amount !== null && Number.isFinite(p.amount)) {
      vhpTotalClosedAmount += p.amount;
    } else {
      vhpLiveRowCount += 1;
      vhpLiveDatesSet.add(p.receive_date);
    }

    let bucket = vhpByCode.get(code);
    if (!bucket) {
      bucket = {
        artNo: code,
        description: p.description?.trim() || code,
        unit: p.unit?.trim() || null,
        qty: 0,
        closedAmount: 0,
        hasClosedAmount: false,
        liveRowsWithoutAmount: 0,
        dates: new Set(),
        suppliers: new Set(),
        docs: new Set(),
        receiptCount: 0,
      };
      vhpByCode.set(code, bucket);
    } else {
      if (!bucket.unit && p.unit?.trim()) bucket.unit = p.unit.trim();
      if (bucket.description === bucket.artNo && p.description?.trim()) bucket.description = p.description.trim();
    }

    bucket.qty = round4(bucket.qty + p.qty);
    if (p.amount !== null && Number.isFinite(p.amount)) {
      bucket.closedAmount = round2(bucket.closedAmount + p.amount);
      bucket.hasClosedAmount = true;
    } else {
      bucket.liveRowsWithoutAmount += 1;
    }
    bucket.dates.add(p.receive_date);
    if (p.supplier_name?.trim()) bucket.suppliers.add(p.supplier_name.trim());
    if (p.doc_no?.trim()) bucket.docs.add(p.doc_no.trim());
    bucket.receiptCount += 1;
  }

  for (const bucket of vhpByCode.values()) {
    const nameKey = normalizeItemNameKey(bucket.description);
    if (!nameKey) continue;
    const list = vhpByName.get(nameKey) ?? [];
    list.push(bucket);
    vhpByName.set(nameKey, list);
  }

  // 2. Agregasi baris DML per barang unik (kode artikel VHP utama, fallback nama untuk baris tanpa kode)
  interface DmlAgg {
    key: string;
    itemCode: string | null;
    itemName: string;
    dmlUnit: string | null;
    dmlQty: number;
    hasQty: boolean;
    dmlPrice: number | null;
    dmlTotal: number;
    channels: Set<string>;
    notes: Set<string>;
    outlets: DmlOutletShare[];
  }

  const dmlByKey = new Map<string, DmlAgg>();
  for (const line of params.dmlLines) {
    const code = normalizeDmlArticleCode(line.item_code);
    const cleanName = line.item_name.trim();
    // Barang dengan kode artikel digabung lintas outlet; item tanpa kode digabung bila namanya persis sama.
    const effectiveKey = code ? `code:${code}` : `name:${normalizeItemNameKey(cleanName)}`;
    let agg = dmlByKey.get(effectiveKey);
    if (!agg) {
      agg = {
        key: effectiveKey,
        itemCode: code,
        itemName: cleanName || code || "-",
        dmlUnit: line.unit?.trim() || null,
        dmlQty: 0,
        hasQty: false,
        dmlPrice: line.price !== null && Number.isFinite(line.price) ? line.price : null,
        dmlTotal: 0,
        channels: new Set(),
        notes: new Set(),
        outlets: [],
      };
      dmlByKey.set(effectiveKey, agg);
    } else {
      if (!agg.dmlUnit && line.unit?.trim()) agg.dmlUnit = line.unit.trim();
      if (agg.dmlPrice === null && line.price !== null && Number.isFinite(line.price)) agg.dmlPrice = line.price;
    }

    const qty = line.qty_req !== null && Number.isFinite(line.qty_req) ? line.qty_req : null;
    if (qty !== null) {
      agg.dmlQty = round4(agg.dmlQty + qty);
      agg.hasQty = true;
    }
    const lineTotal = line.total !== null && Number.isFinite(line.total) ? line.total : null;
    if (lineTotal !== null) {
      agg.dmlTotal = round2(agg.dmlTotal + lineTotal);
    }
    if (line.purchase_channel?.trim()) agg.channels.add(line.purchase_channel.trim());
    if (line.note?.trim()) agg.notes.add(line.note.trim());
    agg.outlets.push({
      outlet: line.outlet,
      qtyReq: qty,
      total: lineTotal,
      soh: line.soh !== null && Number.isFinite(line.soh) ? line.soh : null,
      channel: line.purchase_channel?.trim() || null,
      note: line.note?.trim() || null,
      rowNo: line.row_no,
    });
  }

  // 3. Cocokkan tiap barang unik DML terhadap agregasi VHP
  const matchedVhpCodes = new Set<string>();
  const items: DmlReconciledItem[] = [];
  const itemStatusByKey = new Map<string, DmlVhpMatchStatus>();

  let exactCount = 0;
  let lessCount = 0;
  let moreCount = 0;
  let unpurchasedCount = 0;
  let unpurchasedEstimateTotal = 0;
  let onlineItemCount = 0;
  let onlinePurchasedCount = 0;
  let onlineLateTrackedCount = 0;
  let lateTrackedCount = 0;
  let lateTrackedEstimateTotal = 0;
  let vhpMatchedClosedAmount = 0;
  let dmlTotalAmount = 0;

  for (const agg of dmlByKey.values()) {
    dmlTotalAmount = round2(dmlTotalAmount + agg.dmlTotal);
    let matchedBucket: VhpAggBucket | null = null;
    let matchedBy: "code" | "name" | null = null;

    if (agg.itemCode) {
      const hit = vhpByCode.get(agg.itemCode);
      if (hit) {
        matchedBucket = hit;
        matchedBy = "code";
        matchedVhpCodes.add(hit.artNo);
      }
    } else {
      // Hanya untuk baris tanpa kode artikel: cocokkan bila ada tepat 1 barang VHP dengan nama persis sama.
      const candidates = vhpByName.get(normalizeItemNameKey(agg.itemName));
      if (candidates && candidates.length === 1) {
        matchedBucket = candidates[0];
        matchedBy = "name";
        matchedVhpCodes.add(candidates[0].artNo);
      }
    }

    const dmlQty = agg.hasQty ? agg.dmlQty : null;
    const vhpQty = matchedBucket ? matchedBucket.qty : 0;
    const qtyDiff = dmlQty !== null ? round4(vhpQty - dmlQty) : null;

    let status: DmlVhpMatchStatus;
    if (!matchedBucket || vhpQty <= 0) {
      status = "unpurchased";
      unpurchasedCount += 1;
      unpurchasedEstimateTotal = round2(unpurchasedEstimateTotal + agg.dmlTotal);
    } else if (dmlQty !== null && Math.abs(vhpQty - dmlQty) <= QTY_TOLERANCE) {
      status = "matched_exact";
      exactCount += 1;
    } else if (dmlQty !== null && vhpQty < dmlQty - QTY_TOLERANCE) {
      status = "matched_less";
      lessCount += 1;
    } else {
      status = "matched_more";
      moreCount += 1;
    }

    if (matchedBucket?.hasClosedAmount) {
      vhpMatchedClosedAmount = round2(vhpMatchedClosedAmount + matchedBucket.closedAmount);
    }

    const unitMismatch = Boolean(
      matchedBucket &&
        agg.dmlUnit &&
        matchedBucket.unit &&
        agg.dmlUnit.toLowerCase() !== matchedBucket.unit.toLowerCase(),
    );

    const outletNames = [...new Set(agg.outlets.map((o) => o.outlet))];
    const dmlChannels = [...agg.channels];
    const isOnline = isDmlOnlinePurchaseChannel(dmlChannels);
    if (isOnline) {
      onlineItemCount += 1;
      if (status !== "unpurchased") onlinePurchasedCount += 1;
    }

    let lateTracked: DmlLateTrackedPurchase | null = null;
    if (status === "unpurchased" && lateWindow) {
      if (agg.itemCode) {
        const lateRowsForCode = lateByCode.get(agg.itemCode);
        if (lateRowsForCode && lateRowsForCode.length > 0) {
          lateTracked = buildLateTrackedMatch(lateRowsForCode, params.listDate, "code");
        }
      } else {
        const lateCandidates = lateByName.get(normalizeItemNameKey(agg.itemName));
        if (lateCandidates && lateCandidates.size === 1) {
          const [onlyRows] = [...lateCandidates.values()];
          if (onlyRows && onlyRows.length > 0) {
            lateTracked = buildLateTrackedMatch(onlyRows, params.listDate, "name");
          }
        }
      }
      if (lateTracked) {
        lateTrackedCount += 1;
        lateTrackedEstimateTotal = round2(lateTrackedEstimateTotal + agg.dmlTotal);
        if (isOnline) onlineLateTrackedCount += 1;
      }
    }

    itemStatusByKey.set(agg.key, status);

    items.push({
      key: agg.key,
      itemCode: agg.itemCode,
      hasCode: agg.itemCode !== null,
      itemName: agg.itemName,
      dmlUnit: agg.dmlUnit,
      dmlQty,
      dmlPrice: agg.dmlPrice,
      dmlTotal: agg.dmlTotal,
      dmlChannels,
      dmlNotes: [...agg.notes],
      isOnline,
      outlets: agg.outlets,
      outletNames,
      vhpQty,
      vhpUnit: matchedBucket?.unit ?? null,
      vhpDescription: matchedBucket?.description ?? null,
      vhpClosedAmount: matchedBucket?.hasClosedAmount ? matchedBucket.closedAmount : null,
      vhpLiveRowsWithoutAmount: matchedBucket?.liveRowsWithoutAmount ?? 0,
      vhpDates: matchedBucket ? [...matchedBucket.dates].sort() : [],
      vhpSuppliers: matchedBucket ? [...matchedBucket.suppliers].sort() : [],
      vhpDocs: matchedBucket ? [...matchedBucket.docs].sort() : [],
      vhpReceiptCount: matchedBucket?.receiptCount ?? 0,
      qtyDiff,
      status,
      matchedBy,
      unitMismatch,
      lateTracked,
    });
  }

  // 4. Pembelian VHP pada periode [dateFrom, dateTo] yang TIDAK tercantum di DML
  const outsideDml: DmlOutsidePurchaseItem[] = [];
  let outsideDmlClosedAmount = 0;

  for (const bucket of vhpByCode.values()) {
    if (matchedVhpCodes.has(bucket.artNo)) continue;
    if (bucket.hasClosedAmount) {
      outsideDmlClosedAmount = round2(outsideDmlClosedAmount + bucket.closedAmount);
    }
    outsideDml.push({
      artNo: bucket.artNo,
      description: bucket.description,
      unit: bucket.unit,
      vhpQty: bucket.qty,
      vhpClosedAmount: bucket.hasClosedAmount ? bucket.closedAmount : null,
      vhpLiveRowsWithoutAmount: bucket.liveRowsWithoutAmount,
      dates: [...bucket.dates].sort(),
      suppliers: [...bucket.suppliers].sort(),
      docs: [...bucket.docs].sort(),
      receiptCount: bucket.receiptCount,
    });
  }
  outsideDml.sort(
    (a, b) =>
      (b.vhpClosedAmount ?? -1) - (a.vhpClosedAmount ?? -1) ||
      b.vhpQty - a.vhpQty ||
      a.description.localeCompare(b.description, "id"),
  );

  // 5. Ringkasan progres realisasi per outlet
  const outletMap = new Map<
    string,
    {
      lineCount: number;
      totalRequest: number;
      purchasedLines: number;
      exactLines: number;
      partialOrMoreLines: number;
      unpurchasedLines: number;
    }
  >();

  for (const line of params.dmlLines) {
    const code = normalizeDmlArticleCode(line.item_code);
    const key = code ? `code:${code}` : `name:${normalizeItemNameKey(line.item_name)}`;
    const status = itemStatusByKey.get(key) ?? "unpurchased";
    const cur = outletMap.get(line.outlet) ?? {
      lineCount: 0,
      totalRequest: 0,
      purchasedLines: 0,
      exactLines: 0,
      partialOrMoreLines: 0,
      unpurchasedLines: 0,
    };
    cur.lineCount += 1;
    if (line.total !== null && Number.isFinite(line.total)) {
      cur.totalRequest = round2(cur.totalRequest + line.total);
    }
    if (status === "unpurchased") {
      cur.unpurchasedLines += 1;
    } else {
      cur.purchasedLines += 1;
      if (status === "matched_exact") cur.exactLines += 1;
      else cur.partialOrMoreLines += 1;
    }
    outletMap.set(line.outlet, cur);
  }

  const outlets: DmlOutletReconciliationSummary[] = [...outletMap.entries()]
    .map(([outlet, d]) => ({
      outlet,
      ...d,
      fulfillmentPct: d.lineCount > 0 ? round1((d.purchasedLines / d.lineCount) * 100) : null,
    }))
    .sort((a, b) => b.totalRequest - a.totalRequest || a.outlet.localeCompare(b.outlet, "id"));

  const dmlUniqueItemCount = items.length;
  const purchasedItemCount = exactCount + lessCount + moreCount;
  const vhpCoveredDates = [...vhpCoveredDatesSet].sort();
  const vhpLiveDates = [...vhpLiveDatesSet].sort();

  return {
    summary: {
      windowStart: dateFrom,
      windowEnd: dateTo,
      dmlLineCount: params.dmlLines.length,
      dmlUniqueItemCount,
      dmlTotalAmount,
      purchasedItemCount,
      exactCount,
      lessCount,
      moreCount,
      unpurchasedCount,
      unpurchasedEstimateTotal,
      onlineItemCount,
      onlinePurchasedCount,
      onlineLateTrackedCount,
      lateTrackedCount,
      lateTrackedEstimateTotal,
      lateWindowStart: lateWindow?.dateFrom ?? null,
      lateWindowEnd: lateWindow?.dateTo ?? null,
      fulfillmentRatePct: dmlUniqueItemCount > 0 ? round1((purchasedItemCount / dmlUniqueItemCount) * 100) : null,
      outsideDmlCount: outsideDml.length,
      outsideDmlClosedAmount,
      vhpTotalClosedAmount: round2(vhpTotalClosedAmount),
      vhpMatchedClosedAmount,
      vhpLiveRowCount,
      vhpLiveDates,
      vhpCoveredDates,
      vhpLatestPurchaseDate: vhpCoveredDates.at(-1) ?? null,
    },
    items,
    outsideDml,
    outlets,
  };
}

export function dmlMatchStatusLabel(status: DmlVhpMatchStatus): string {
  switch (status) {
    case "matched_exact":
      return "Sesuai";
    case "matched_less":
      return "Sebagian";
    case "matched_more":
      return "Melebihi";
    case "unpurchased":
      return "Belum Dibeli";
  }
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Membuat CSV rekonsiliasi DML vs Pembelian VHP ber-BOM UTF-8 siap buka di Excel. */
export function buildDmlReconciliationCsv(items: readonly DmlReconciledItem[]): string {
  const header =
    "Kode VHP,Nama Barang,Outlet Peminta,Diminta DML,Satuan DML,Nilai DML (Rp),Dibeli VHP,Satuan VHP,Selisih Qty,Nilai VHP (Rp),Status,Tanggal Beli VHP,Supplier VHP,Beli di (Sheet)";
  const body = items.map((it) =>
    [
      csvCell(it.itemCode ?? ""),
      csvCell(it.itemName),
      csvCell(it.outlets.map((o) => `${o.outlet} (${o.qtyReq ?? "-"})`).join(" + ")),
      csvCell(it.dmlQty ?? ""),
      csvCell(it.dmlUnit ?? ""),
      csvCell(Math.round(it.dmlTotal)),
      csvCell(it.vhpQty > 0 ? it.vhpQty : 0),
      csvCell(it.vhpUnit ?? ""),
      csvCell(it.qtyDiff ?? ""),
      csvCell(it.vhpClosedAmount !== null ? Math.round(it.vhpClosedAmount) : ""),
      csvCell(
        it.status === "unpurchased" && it.lateTracked
          ? `Masuk Susulan (${it.lateTracked.firstDate})`
          : dmlMatchStatusLabel(it.status),
      ),
      csvCell(
        it.status === "unpurchased" && it.lateTracked
          ? it.lateTracked.firstDate
          : it.vhpDates.join("; "),
      ),
      csvCell(
        it.status === "unpurchased" && it.lateTracked
          ? it.lateTracked.suppliers.join("; ")
          : it.vhpSuppliers.join("; "),
      ),
      csvCell(it.dmlChannels.join("; ")),
    ].join(","),
  );
  return `\uFEFF${[header, ...body].join("\r\n")}\r\n`;
}
