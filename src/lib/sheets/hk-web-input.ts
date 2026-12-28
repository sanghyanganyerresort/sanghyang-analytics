/**
 * Logika murni input stok web Housekeeping (HK):
 * daftar lokasi baku, validasi lembar harian multi-baris, tambah/koreksi barang,
 * pratinjau sisa stok, pembukaan bulan baru dari stok akhir bulan lalu, dan ekspor CSV bulanan.
 */

import { formatTimeWIB } from "@/lib/format-date";

export type StockMovementKind =
  | "legacy"
  | "in_vhp"
  | "in_manual"
  | "transfer_in"
  | "out_sales"
  | "out_usage"
  | "out_vhp"
  | "transfer_out"
  | "wip_in"
  | "wip_out"
  | "out_manual_menu";

export type StockItemSection = "standard" | "semi_finished";

export interface HkStockItemSummary {
  period_month: string;
  item_code: string;
  item_name: string;
  unit: string | null;
  item_section?: StockItemSection | null;
  wip_recipe_no?: number | null;
  stock_awal: number | null;
  total_in: number | null;
  total_transfer_in?: number | null;
  total_out: number | null;
  total_transfer_out?: number | null;
  stock_akhir: number | null;
  average_price: number | null;
  stock_value: number | null;
}

export interface StoreTransferRow {
  id: string;
  period_month: string;
  transfer_date: string;
  from_store: WebStockStore;
  to_store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  content: number | null;
  qty: number;
  unit_price: number | null;
  doc_no: string | null;
  note: string | null;
  status: "pending" | "posted" | "rejected" | "cancelled";
  source: "web_manual" | "vhp_sync";
  reconciled_by_transfer_id?: string | null;
  version: number;
  created_by_username: string | null;
  created_at: string;
  updated_at: string;
}

/** Kode divisi gudang dan outlet yang memakai sistem input stok web (outlet sejak 3 Des 2026, migrasi 0096; Security, Spa, Banquet, Laundry migrasi 0110; HRD, Souvenir, Sport, Admin, Sales, Front Office migrasi 0111). */
export type WebStockStore =
  | "hk"
  | "main"
  | "bev"
  | "eng"
  | "kitchen"
  | "sg_food"
  | "sg_bev"
  | "bar"
  | "dbc"
  | "bistro"
  | "security"
  | "spa"
  | "banquet"
  | "laundry"
  | "hrd"
  | "souvenir"
  | "sport"
  | "admin"
  | "sales"
  | "front_office";

export const WEB_STOCK_STORES: readonly WebStockStore[] = [
  "hk",
  "main",
  "bev",
  "eng",
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
  "security",
  "spa",
  "banquet",
  "laundry",
  "hrd",
  "souvenir",
  "sport",
  "admin",
  "sales",
  "front_office",
] as const;

export function isWebStockStore(value: string): value is WebStockStore {
  return (WEB_STOCK_STORES as readonly string[]).includes(value);
}

/** 19 divisi aktif yang tampil di Daily Inventory sebagai tujuan transfer (tanpa `bev` yang disembunyikan). */
export const TRANSFER_DESTINATION_STORES: readonly WebStockStore[] = [
  "hk",
  "main",
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
  "eng",
  "security",
  "spa",
  "banquet",
  "laundry",
  "hrd",
  "souvenir",
  "sport",
  "admin",
  "sales",
  "front_office",
] as const;

export function getTransferDestinations(fromStore: WebStockStore): WebStockStore[] {
  const list = TRANSFER_DESTINATION_STORES.filter((s) => s !== fromStore);
  // Alur utama pemilik: dari Main Store Outgoing ke Kitchen terlebih dahulu, baru Kitchen Outgoing ke dept lain.
  if (fromStore === "main") {
    return ["kitchen", ...list.filter((s) => s !== "kitchen")];
  }
  return list;
}

/** Kolom IN hanya ada di General Store (Main) karena Receiving VHP hanya masuk ke Main Store. */
export function supportsManualInColumn(store: WebStockStore): boolean {
  return store === "main";
}

/** Departemen yang masih diizinkan mengisi OUT manual; departemen lain terpotong otomatis dari kasir VHP (transfer tetap lewat Outgoing). */
export const MANUAL_OUT_ALLOWED_STORES: readonly WebStockStore[] = ["eng", "hk", "kitchen", "spa"];

const MANUAL_OUT_ALLOWED_STORE_SET: ReadonlySet<WebStockStore> = new Set(MANUAL_OUT_ALLOWED_STORES);

/** True bila departemen diizinkan mencatat OUT manual harian (Engineering, Housekeeping, Kitchen, Spa). */
export function supportsManualOutColumn(store: WebStockStore): boolean {
  return MANUAL_OUT_ALLOWED_STORE_SET.has(store);
}

const SEMI_FINISHED_FNB_STORES: ReadonlySet<WebStockStore> = new Set([
  "kitchen",
  "bistro",
  "sg_food",
  "sg_bev",
]);

/** Seksi Barang Setengah Jadi (WIP) hanya untuk departemen F&B yang memiliki Food & Beverage. */
export function supportsSemiFinishedSection(store: WebStockStore): boolean {
  return SEMI_FINISHED_FNB_STORES.has(store);
}

/** Departemen yang memiliki penjualan kasir POS dan pemotongan resep otomatis dari VHP. */
export const POS_OUT_COGS_STORES: readonly WebStockStore[] = [
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
  "banquet",
  "spa",
];

const POS_OUT_COGS_STORE_SET: ReadonlySet<WebStockStore> = new Set(POS_OUT_COGS_STORES);

/** True bila departemen memiliki penjualan kasir POS sehingga tab OUT Kasir & COGS relevan ditampilkan di dalam departemennya. */
export function supportsPosOutCogsTab(store: WebStockStore): boolean {
  return POS_OUT_COGS_STORE_SET.has(store);
}

const OUTLET_WEB_STORES: ReadonlySet<WebStockStore> = new Set([
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
]);

/** True untuk 6 divisi outlet F&B (label Keluar: Penjualan / Pemakaian), false untuk gudang & divisi non-outlet. */
export function isOutletWebStore(store: WebStockStore): boolean {
  return OUTLET_WEB_STORES.has(store);
}

/** Lokasi / tujuan pemakaian tiap divisi yang disarikan dari catatan operasional nyata Sanghyang. */
export const STORE_WEB_LOCATIONS: Record<WebStockStore, readonly string[]> = {
  hk: [
    "Room",
    "SRD",
    "Laundry",
    "PA",
    "BC",
    "Krakatau",
    "Baduy Condo",
    "DBC",
    "Bistro",
    "Kitchen",
    "Spa",
    "Sunset Grill",
    "Front Office",
    "Lobby",
    "Public Area",
  ],
  main: [
    "HK",
    "Sunset Grill",
    "Kitchen",
    "d'Bistro",
    "DBC",
    "Security",
    "Front Office",
    "Spa",
    "d'Bar",
    "Engineering",
    "Gardener",
    "Laundry",
    "Marketing",
    "AG",
  ],
  bev: ["DBC", "Sunset Grill", "d'Bistro", "d'Bar"],
  eng: [
    "Operasional",
    "SRD",
    "Laundry",
    "Sunset Grill",
    "d'Bar",
    "d'Bistro",
    "Kitchen",
    "DBC",
    "Pool",
    "Meeting Room",
    "Room",
    "Public Area",
    "Spa",
    "Front Office",
  ],
  // Outlet: transfer antar departemen wajib lewat Outgoing, bukan preset lokasi OUT manual.
  kitchen: ["Pemakaian"],
  sg_food: ["Pemakaian"],
  sg_bev: ["Pemakaian"],
  bistro: ["Pemakaian"],
  bar: ["Terjual botol", "Terjual mixing"],
  dbc: ["Terjual botol", "Terjual mixing"],
  security: ["Pemakaian"],
  spa: ["Pemakaian", "Tamu Spa"],
  banquet: ["Pemakaian", "Acara"],
  laundry: ["Pemakaian"],
  hrd: ["Pemakaian"],
  souvenir: ["Pemakaian", "Terjual"],
  sport: ["Pemakaian", "Tamu"],
  admin: ["Pemakaian"],
  sales: ["Pemakaian", "Acara"],
  front_office: ["Pemakaian", "Tamu"],
};

/** Alias daftar lokasi Housekeeping untuk menjaga kompatibilitas pemanggil lama. */
export const HK_WEB_LOCATIONS: readonly string[] = STORE_WEB_LOCATIONS.hk;

export function getStoreLocations(store: WebStockStore): readonly string[] {
  return STORE_WEB_LOCATIONS[store];
}

const STORE_CODE_PREFIX: Record<WebStockStore, string> = {
  hk: "HKW",
  main: "MSW",
  bev: "BVW",
  eng: "ENW",
  kitchen: "KTW",
  sg_food: "SFW",
  sg_bev: "SBW",
  bar: "BRW",
  dbc: "DCW",
  bistro: "BSW",
  security: "SCW",
  spa: "SPW",
  banquet: "BQW",
  laundry: "LDW",
  hrd: "HRW",
  souvenir: "SVW",
  sport: "SRW",
  admin: "AGW",
  sales: "SMW",
  front_office: "FOW",
};

export function storeItemCodePrefix(store: WebStockStore): string {
  return STORE_CODE_PREFIX[store];
}

const STORE_DISPLAY_LABEL: Record<WebStockStore, string> = {
  hk: "HK Housekeeping",
  main: "Main Store",
  bev: "Minuman (LH)",
  eng: "Engineering",
  kitchen: "Kitchen",
  sg_food: "SG Food",
  sg_bev: "SG Beverage",
  bar: "Bar",
  dbc: "DBC",
  bistro: "Bistro",
  security: "Security",
  spa: "Spa",
  banquet: "Banquet Store",
  laundry: "Laundry Store",
  hrd: "HRD",
  souvenir: "Souvenir Shop",
  sport: "Sport & Recreation",
  admin: "Admin & General",
  sales: "Sales & Marketing",
  front_office: "Front Office",
};

export function storeDisplayName(store: WebStockStore): string {
  return STORE_DISPLAY_LABEL[store];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BATCH_ENTRIES = 300;

/**
 * Keputusan pemilik (13 Des 2026): seluruh /data-sheets dibuka untuk pengisian mundur (backdate) tanpa batasan hari.
 * Hanya tanggal/bulan masa depan yang tetap ditolak. Selaras dengan `_stock_earliest_input_date` & `_assert_stock_period_open` (migrasi 0126).
 * Masa tenggang sinkronisasi otomatis VHP Cloud diselaraskan ke 8 hari (tutup buku VHP tgl 1–8; mulai tgl 9 acuan tunggal VHP, ADR-015).
 */
export const VHP_AUTO_SYNC_GRACE_DAYS = 8;
export const STOCK_BACKDATE_GRACE_DAYS = VHP_AUTO_SYNC_GRACE_DAYS;
export const STOCK_INPUT_OPEN_FROM: string | null = "2000-01-01";

/** Tanggal paling lama yang boleh diisi (terbuka penuh tanpa batas backdate 3 hari; hanya bulan/tanggal masa depan yang ditolak). */
export function earliestStockInputDate(
  _todayIso: string,
  _graceDays = STOCK_BACKDATE_GRACE_DAYS,
  _openFrom: string | null = STOCK_INPUT_OPEN_FROM,
): string {
  void _todayIso;
  void _graceDays;
  void _openFrom;
  return "2000-01-01";
}

export interface StockPeriodWindow {
  /** Tanggal pertama bulan aktif (YYYY-MM-01). */
  monthStart: string;
  /** Tanggal kalender terakhir bulan aktif (YYYY-MM-28..31). */
  monthEnd: string;
  /** Hari terakhir masa tenggang periode (monthEnd + graceDays). */
  graceDeadline: string;
  /** Hari pertama periode terkunci penuh (monthEnd + graceDays + 1). */
  locksOn: string;
  /** True bila todayIso > graceDeadline sehingga periode sudah terkunci penuh. */
  periodLocked: boolean;
  /** True bila bulan lampau masih berada di masa tenggang 3 hari (monthEnd < todayIso <= graceDeadline). */
  inEndOfPeriodGrace: boolean;
  /** True bila bulan aktif masih di masa depan (todayIso < monthStart). */
  isFutureMonth: boolean;
  /** Tanggal paling awal yang boleh diisi pada lembar harian bulan ini (null bila terkunci atau masa depan). */
  inputMinDate: string | null;
  /** Tanggal paling akhir yang boleh diisi pada lembar harian bulan ini (null bila terkunci atau masa depan). */
  inputMaxDate: string | null;
  /** Tanggal paling akhir yang boleh dipakai editor saat koreksi transaksi di bulan ini (null bila terkunci atau masa depan). */
  editMaxDate: string | null;
  /** Tanggal bawaan yang langsung dipilih saat membuka bulan ini. */
  defaultDate: string;
}

export interface DailyMovementDraft {
  itemCode: string;
  qtyIn: number;
  qtyOut: number;
  location: string;
  note?: string | null;
  movementKind?: StockMovementKind;
}

export interface NormalizedMovementEntry {
  itemCode: string;
  qtyIn: number;
  qtyOut: number;
  location: string | null;
  note: string | null;
  movementKind?: StockMovementKind;
}

export interface WebStockItemInput {
  periodMonth: string;
  itemCode?: string;
  itemName: string;
  unit?: string | null;
  content?: number | null;
  stockAwal: number;
  averagePrice: number | null;
  lastPrice?: number | null;
  expectedVersion?: number | null;
  mode?: "create" | "update";
  changeNote?: string | null;
}

export interface ValidatedWebStockItem {
  periodMonth: string;
  itemCode: string;
  itemName: string;
  unit: string | null;
  content?: number | null;
  stockAwal: number;
  averagePrice: number | null;
  lastPrice?: number | null;
  expectedVersion: number | null;
  mode: "create" | "update";
  changeNote: string | null;
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function fmtIsoId(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Menggeser tanggal ISO (`YYYY-MM-DD`) sebanyak `deltaDays` hari berbasis UTC kalender. */
export function addDaysIso(isoDate: string, deltaDays: number): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Mengembalikan tanggal terakhir bulan kalender untuk `YYYY-MM-01` (mendukung tahun kabisat). */
export function monthEndIso(periodMonth: string): string {
  const year = Number(periodMonth.slice(0, 4));
  const month = Number(periodMonth.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${periodMonth.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`;
}

/**
 * Menghitung jendela tanggal yang sah untuk 1 bulan stok web.
 * Seluruh bulan non-masa-depan dibuka terus tanpa batasan backdate 3 hari (keputusan pemilik 13 Des 2026).
 */
export function computeStockPeriodWindow(
  periodMonth: string,
  todayIso: string,
  graceDays = STOCK_BACKDATE_GRACE_DAYS,
  _openFrom: string | null = STOCK_INPUT_OPEN_FROM,
): StockPeriodWindow {
  void _openFrom;
  const safeGrace = Math.max(0, Math.floor(graceDays));
  const monthStart = `${periodMonth.slice(0, 7)}-01`;
  const monthEnd = monthEndIso(monthStart);
  const graceDeadline = addDaysIso(monthEnd, safeGrace);
  const locksOn = addDaysIso(monthEnd, safeGrace + 1);
  const isFutureMonth = isValidIsoDate(todayIso) && todayIso < monthStart;

  if (isFutureMonth) {
    return {
      monthStart,
      monthEnd,
      graceDeadline,
      locksOn,
      periodLocked: false,
      inEndOfPeriodGrace: false,
      isFutureMonth: true,
      inputMinDate: null,
      inputMaxDate: null,
      editMaxDate: null,
      defaultDate: monthStart,
    };
  }

  const inputMinDate = monthStart;
  const inputMaxDate = isValidIsoDate(todayIso) && todayIso < monthEnd ? todayIso : monthEnd;

  return {
    monthStart,
    monthEnd,
    graceDeadline,
    locksOn,
    periodLocked: false,
    inEndOfPeriodGrace: false,
    isFutureMonth: false,
    inputMinDate,
    inputMaxDate,
    editMaxDate: inputMaxDate,
    defaultDate: inputMaxDate,
  };
}

/**
 * Tanggal yang boleh dibuka di lembar harian vs tanggal yang boleh diisi (terbuka penuh hingga hari ini).
 */
export function stockDayView(
  win: StockPeriodWindow,
  date: string,
): { viewMinDate: string; viewMaxDate: string; canInput: boolean } {
  const viewMinDate = win.monthStart;
  const viewMaxDate = win.inputMaxDate ?? (win.isFutureMonth ? win.monthStart : win.monthEnd);
  const canInput = Boolean(win.inputMinDate && win.inputMaxDate && date >= win.inputMinDate && date <= win.inputMaxDate);
  return { viewMinDate, viewMaxDate, canInput };
}

/** Memvalidasi tanggal input masuk/keluar harian: bebas backdate tanpa batas hari, hanya menolak tanggal masa depan. */
export function validateDailyMovementDateWindow(
  movementDate: string,
  todayIso: string,
  _graceDays = STOCK_BACKDATE_GRACE_DAYS,
  _openFrom: string | null = STOCK_INPUT_OPEN_FROM,
): string | null {
  void _graceDays;
  void _openFrom;
  if (!isValidIsoDate(movementDate)) {
    return "Tanggal catatan tidak valid. Pilih tanggal yang benar.";
  }
  if (!isValidIsoDate(todayIso)) return null;
  if (movementDate > todayIso) {
    return `Tanggal input stok tidak boleh melebihi hari ini (${fmtIsoId(todayIso)}).`;
  }
  return null;
}

/** Memvalidasi periode bulan stok web: bulan berjalan & bulan lampau tetap terbuka untuk backdate, hanya menolak bulan masa depan. */
export function validateStockPeriodNotLocked(
  periodMonth: string,
  todayIso: string,
  graceDays = STOCK_BACKDATE_GRACE_DAYS,
): string | null {
  if (!isValidIsoDate(periodMonth) || !periodMonth.endsWith("-01")) {
    return "Bulan stok tidak valid.";
  }
  if (!isValidIsoDate(todayIso)) return null;
  const win = computeStockPeriodWindow(periodMonth, todayIso, graceDays);
  if (win.isFutureMonth) {
    return `Periode bulan ${periodMonth.slice(0, 7)} belum memasuki bulan berjalan (${todayIso.slice(0, 7)}) sehingga belum dapat dibuka atau diubah.`;
  }
  return null;
}

/** Mengembalikan tanggal pertama bulan kalender sebelumnya (`YYYY-MM-01`) dari sebuah tanggal ISO. */
export function previousPeriodMonthIso(isoDate: string): string | null {
  if (!isValidIsoDate(isoDate)) return null;
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const dt = new Date(Date.UTC(year, month - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Penjaga khusus sinkronisasi otomatis latar belakang VHP Cloud (`ingest.ts`, `pos-audit-persist.ts`):
 * memastikan proses otomatis VHP hanya memutasi/prune bulan berjalan, bulan dalam masa tenggang
 * tutup buku (+8 hari = tgl 1–8 sesuai ADR-015), atau bulan yang masih terbuka pada `activeVhpInventoryPeriodMonth`
 * tanpa pernah menyentuh bulan masa depan maupun bulan arsip yang sudah ditutup.
 */
export function isVhpAutoSyncPeriodOpen(
  periodMonth: string,
  todayIso: string,
  graceDays = VHP_AUTO_SYNC_GRACE_DAYS,
  activeVhpInventoryPeriodMonth?: string | null,
): boolean {
  if (!isValidIsoDate(periodMonth) || !periodMonth.endsWith("-01")) return false;
  if (!isValidIsoDate(todayIso)) return true;
  const monthStart = `${periodMonth.slice(0, 7)}-01`;
  const currentMonthWib = `${todayIso.slice(0, 7)}-01`;
  if (monthStart > currentMonthWib || todayIso < monthStart) return false;
  const monthEnd = monthEndIso(monthStart);
  const deadline = addDaysIso(monthEnd, Math.max(0, Math.floor(graceDays)));
  if (todayIso <= deadline) return true;
  if (
    activeVhpInventoryPeriodMonth &&
    isValidIsoDate(activeVhpInventoryPeriodMonth) &&
    activeVhpInventoryPeriodMonth.endsWith("-01") &&
    monthStart >= activeVhpInventoryPeriodMonth
  ) {
    return true;
  }
  return false;
}

/** Menggabungkan pilihan chip lokasi & ketikan bebas tanpa duplikat dengan pemisah " & " (selaras hkLocationShares). */
export function formatLocationsSelection(selected: readonly string[], custom?: string): string {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const pushPart = (raw: string) => {
    const clean = raw.trim().replace(/\s+/g, " ");
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(clean);
  };

  for (const s of selected) {
    for (const part of s.split("&")) pushPart(part);
  }
  if (custom) {
    for (const part of custom.split("&")) pushPart(part);
  }
  return ordered.join(" & ");
}

/** Memecah string lokasi gabungan ("SRD & BC & Ruang Baru") kembali ke daftar chip preset dan teks khusus. */
export function parseLocationsSelection(
  raw: string | null | undefined,
  locations: readonly string[] = HK_WEB_LOCATIONS,
): { selected: string[]; custom: string } {
  if (!raw?.trim()) return { selected: [], custom: "" };
  const presetMap = new Map(locations.map((loc) => [loc.toLowerCase(), loc]));
  const selected: string[] = [];
  const customParts: string[] = [];
  const seen = new Set<string>();

  for (const part of raw.split("&")) {
    const clean = part.trim().replace(/\s+/g, " ");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const preset = presetMap.get(key);
    if (preset) selected.push(preset);
    else customParts.push(clean);
  }
  return { selected, custom: customParts.join(" & ") };
}

/** Memvalidasi 1 batch catatan masuk/keluar harian sebelum dikirim ke RPC database. */
export function validateDailyMovementBatch(
  movementDate: string,
  drafts: readonly DailyMovementDraft[],
  allowedItemCodes?: ReadonlySet<string>,
): { entries: NormalizedMovementEntry[]; error: string | null } {
  if (!isValidIsoDate(movementDate)) {
    return { entries: [], error: "Tanggal catatan tidak valid. Pilih tanggal yang benar." };
  }
  if (!Array.isArray(drafts) || drafts.length === 0) {
    return { entries: [], error: "Tambahkan minimal 1 barang sebelum menyimpan." };
  }
  if (drafts.length > MAX_BATCH_ENTRIES) {
    return { entries: [], error: `Maksimal ${MAX_BATCH_ENTRIES} baris dalam sekali simpan.` };
  }

  const entries: NormalizedMovementEntry[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const rowNo = i + 1;
    const d = drafts[i];
    const itemCode = String(d.itemCode ?? "").trim();
    if (!itemCode) {
      return { entries: [], error: `Baris ${rowNo}: pilih barang terlebih dahulu.` };
    }
    if (allowedItemCodes && !allowedItemCodes.has(itemCode)) {
      return { entries: [], error: `Baris ${rowNo}: kode barang "${itemCode}" tidak ditemukan di bulan ini.` };
    }

    const qtyIn = Number(d.qtyIn ?? 0);
    const qtyOut = Number(d.qtyOut ?? 0);
    if (!Number.isFinite(qtyIn) || !Number.isFinite(qtyOut) || qtyIn < 0 || qtyOut < 0) {
      return { entries: [], error: `Baris ${rowNo}: jumlah masuk/keluar tidak boleh negatif.` };
    }
    if (qtyIn === 0 && qtyOut === 0) {
      return { entries: [], error: `Baris ${rowNo}: isi jumlah masuk atau jumlah keluar lebih dari 0.` };
    }

    const location = formatLocationsSelection([String(d.location ?? "")]);
    if (qtyOut > 0 && !location) {
      return { entries: [], error: `Baris ${rowNo}: pilih lokasi pemakaian untuk barang keluar.` };
    }

    const note = String(d.note ?? "").trim();
    if (note.length > 200) {
      return { entries: [], error: `Baris ${rowNo}: catatan maksimal 200 karakter.` };
    }
    if (d.movementKind !== undefined) {
      if (!["legacy", "in_manual", "out_sales", "out_usage"].includes(d.movementKind)) {
        return { entries: [], error: `Baris ${rowNo}: jenis transaksi harian tidak valid.` };
      }
      if (d.movementKind === "in_manual" && (qtyIn <= 0 || qtyOut > 0)) {
        return { entries: [], error: `Baris ${rowNo}: masuk manual harus mengisi jumlah Masuk saja.` };
      }
      if ((d.movementKind === "out_sales" || d.movementKind === "out_usage") && (qtyOut <= 0 || qtyIn > 0)) {
        return { entries: [], error: `Baris ${rowNo}: transaksi keluar harus mengisi jumlah Keluar saja.` };
      }
    }
    const entry: NormalizedMovementEntry = {
      itemCode,
      qtyIn,
      qtyOut,
      location: qtyOut > 0 ? location : null,
      note: note || null,
    };
    if (d.movementKind !== undefined) {
      entry.movementKind = d.movementKind;
    }
    entries.push(entry);
  }

  return { entries, error: null };
}

/** Membuat kode barang unik (misal HKW-/MSW-/BVW-/ENW-) ketika admin menambah barang baru tanpa kode. */
export function generateWebItemCode(
  itemName: string,
  existingCodes: ReadonlySet<string>,
  prefix = "HKW",
): string {
  const base =
    itemName
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 14)
      .replace(/-+$/g, "") || "ITEM";
  let candidate = `${prefix}-${base}`;
  let seq = 2;
  while (existingCodes.has(candidate)) {
    candidate = `${prefix}-${base}-${seq}`;
    seq += 1;
  }
  return candidate;
}

/** Memvalidasi input tambah barang baru atau koreksi stok awal/harga opname. */
export function validateWebStockItem(
  input: WebStockItemInput,
  existingCodes: ReadonlySet<string> = new Set(),
  codePrefix = "HKW",
): { item: ValidatedWebStockItem | null; error: string | null } {
  if (!isValidIsoDate(input.periodMonth) || !input.periodMonth.endsWith("-01")) {
    return { item: null, error: "Bulan stok tidak valid." };
  }
  const itemName = String(input.itemName ?? "").trim().replace(/\s+/g, " ");
  if (itemName.length < 2) {
    return { item: null, error: "Nama barang minimal 2 huruf." };
  }

  const expectedVersion =
    input.expectedVersion !== null && input.expectedVersion !== undefined && Number.isInteger(input.expectedVersion)
      ? input.expectedVersion
      : null;
  const mode: "create" | "update" = input.mode ?? (expectedVersion !== null ? "update" : "create");

  // Pada mode update, pertahankan item_code persis apa adanya agar barang arsip berkode campuran tidak gagal dicari.
  const trimmedCode = String(input.itemCode ?? "").trim();
  const itemCode =
    mode === "update"
      ? trimmedCode
      : trimmedCode
        ? trimmedCode.toUpperCase().replace(/\s+/g, "-")
        : generateWebItemCode(itemName, existingCodes, codePrefix);
  if (!itemCode) {
    return { item: null, error: "Kode barang wajib diisi saat mengubah data barang." };
  }
  if (itemCode.length > 40) {
    return { item: null, error: "Kode barang terlalu panjang (maksimal 40 karakter)." };
  }

  const stockAwal = Number(input.stockAwal);
  if (!Number.isFinite(stockAwal) || stockAwal < 0) {
    return { item: null, error: "Stok awal harus berupa angka yang sah dan tidak boleh negatif." };
  }

  let averagePrice: number | null = null;
  if (input.averagePrice !== null && input.averagePrice !== undefined && String(input.averagePrice).trim() !== "") {
    const p = Number(input.averagePrice);
    if (!Number.isFinite(p) || p < 0) {
      return { item: null, error: "Harga rata-rata tidak boleh negatif." };
    }
    averagePrice = p;
  }

  let content: number | null | undefined = undefined;
  if (input.content !== undefined) {
    if (input.content === null || String(input.content).trim() === "") {
      content = null;
    } else {
      const c = Number(input.content);
      if (!Number.isFinite(c) || c <= 0) {
        return { item: null, error: "Isi kemasan (content) harus berupa angka lebih dari 0." };
      }
      content = c;
    }
  }

  let lastPrice: number | null | undefined = undefined;
  if (input.lastPrice !== undefined) {
    if (input.lastPrice === null || String(input.lastPrice).trim() === "") {
      lastPrice = null;
    } else {
      const lp = Number(input.lastPrice);
      if (!Number.isFinite(lp) || lp < 0) {
        return { item: null, error: "Harga beli terakhir tidak boleh negatif." };
      }
      lastPrice = lp;
    }
  }

  const unit = String(input.unit ?? "").trim();
  const rawChangeNote = String(input.changeNote ?? "").trim();
  if (mode === "update" && rawChangeNote.length < 3) {
    return {
      item: null,
      error: "Catatan / alasan perubahan wajib diisi minimal 3 karakter agar tercatat di log audit permanen.",
    };
  }
  if (rawChangeNote.length > 300) {
    return { item: null, error: "Catatan / alasan perubahan maksimal 300 karakter." };
  }

  const validatedItem: ValidatedWebStockItem = {
    periodMonth: input.periodMonth,
    itemCode,
    itemName,
    unit: unit ? unit.slice(0, 32) : null,
    stockAwal,
    averagePrice,
    expectedVersion,
    mode,
    changeNote: rawChangeNote || null,
  };
  if (content !== undefined) validatedItem.content = content;
  if (lastPrice !== undefined) validatedItem.lastPrice = lastPrice;

  return {
    item: validatedItem,
    error: null,
  };
}

/** Menyarankan bulan berjalan (YYYY-MM-01) bila divisi sudah punya bulan sebelumnya namun bulan ini belum dibuka di tabel stok. */
export function suggestNextWebMonth(existingMonths: readonly string[], todayIso: string): string | null {
  if (!isValidIsoDate(todayIso)) return null;
  if (existingMonths.length === 0) return null;
  const currentMonth = `${todayIso.slice(0, 7)}-01`;
  return existingMonths.includes(currentMonth) ? null : currentMonth;
}

/** Memilih daftar divisi stok yang sudah punya bulan sebelumnya dan siap dibuka otomatis untuk bulan berjalan. */
export function findStoresNeedingAutoOpen(
  candidates: ReadonlyArray<{ store: WebStockStore; months: readonly string[]; schemaReady: boolean }>,
  todayIso: string,
): { targetMonth: string | null; stores: WebStockStore[] } {
  if (!isValidIsoDate(todayIso)) return { targetMonth: null, stores: [] };
  const targetMonth = `${todayIso.slice(0, 7)}-01`;
  const stores: WebStockStore[] = [];
  for (const c of candidates) {
    if (!c.schemaReady) continue;
    if (c.months.length === 0) continue;
    if (c.months.includes(targetMonth)) continue;
    stores.push(c.store);
  }
  return { targetMonth: stores.length > 0 ? targetMonth : null, stores };
}

const MONTHS_FULL_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const MONTHS_SHORT_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** Mengembalikan label tanggal akhir bulan sebelumnya secara dinamis (misal 2026-12-01 -> "30 November 2026" & "30 Nov"). */
export function previousMonthEndLabel(periodMonth: string): { full: string; short: string } {
  const year = Number(periodMonth.slice(0, 4));
  const month = Number(periodMonth.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return { full: "bulan sebelumnya", short: "Awal" };
  }
  const prevEnd = new Date(Date.UTC(year, month - 1, 0));
  const d = prevEnd.getUTCDate();
  const mIdx = prevEnd.getUTCMonth();
  const y = prevEnd.getUTCFullYear();
  return {
    full: `${d} ${MONTHS_FULL_ID[mIdx]} ${y}`,
    short: `${d} ${MONTHS_SHORT_ID[mIdx]}`,
  };
}

/** Menggeser tanggal 1 hari maju/mundur dalam batas bulan aktif; mengembalikan null bila melewati batas. */
export function shiftDateWithinMonth(
  currentDate: string,
  deltaDays: number,
  minDate: string,
  maxDate: string,
): string | null {
  if (!isValidIsoDate(currentDate)) return null;
  const [y, m, d] = currentDate.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const iso = next.toISOString().slice(0, 10);
  if (iso < minDate || iso > maxDate) return null;
  return iso;
}

/** Memotong daftar barang menjadi halaman tetap (misal 50 item per halaman) dengan clamping aman. */
export function paginateItems<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize = 50,
): {
  pageItems: T[];
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
} {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const page = Math.min(Math.max(1, requestedPage), totalPages);
  const start = (page - 1) * safeSize;
  const pageItems = items.slice(start, start + safeSize);
  return {
    pageItems,
    page,
    totalPages,
    startIndex: items.length === 0 ? 0 : start + 1,
    endIndex: start + pageItems.length,
  };
}

/**
 * Mengurutkan daftar barang mengikuti nomor baris daftar stok pemilik (urutan lembar opname / PDF), supaya pemilik
 * bisa mencocokkan baris demi baris dengan kertasnya (keputusan pemilik 8 Des 2026). Barang tanpa nomor baris di akhir, A-Z.
 */
export function sortHkItemsForInput<T extends { item_name: string; stock_akhir: number | null; row_no?: number | null }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const aRow = a.row_no ?? Number.POSITIVE_INFINITY;
    const bRow = b.row_no ?? Number.POSITIVE_INFINITY;
    if (aRow !== bRow) return aRow - bRow;
    return a.item_name.localeCompare(b.item_name, "id");
  });
}

/** Pratinjau sisa stok sesudah input masuk/keluar. */
export function computeItemPreviewStock(
  currentClosing: number,
  qtyIn: number,
  qtyOut: number,
): { nextClosing: number; willBeNegative: boolean } {
  const nextClosing = Math.round((currentClosing + (Number(qtyIn) || 0) - (Number(qtyOut) || 0)) * 1000) / 1000;
  return { nextClosing, willBeNegative: nextClosing < 0 };
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Membuat isi file CSV ber-BOM UTF-8 agar langsung terbaca rapi saat dibuka di Microsoft Excel. */
export function buildHkMonthlyCsv(items: readonly HkStockItemSummary[]): string {
  const header = "Kode Barang,Nama Barang,Satuan,Stok Awal,Masuk,Ingoing,Keluar,Outgoing,Stok Akhir,Harga Rata-rata,Nilai Stok";
  const lines = items.map((i) =>
    [
      csvCell(i.item_code),
      csvCell(i.item_name),
      csvCell(i.unit ?? ""),
      csvCell(i.stock_awal ?? 0),
      csvCell(i.total_in ?? 0),
      csvCell(i.total_transfer_in ?? 0),
      csvCell(i.total_out ?? 0),
      csvCell(i.total_transfer_out ?? 0),
      csvCell(i.stock_akhir ?? 0),
      csvCell(i.average_price ?? ""),
      csvCell(i.stock_value !== null ? Math.round(i.stock_value) : ""),
    ].join(","),
  );
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}

export interface DuplicateCandidateMovement {
  id?: string;
  item_code: string;
  movement_date: string;
  qty_in: number | null;
  movement_kind?: StockMovementKind | null;
  reconciled_by_movement_id?: string | null;
  vhp_doc_no?: string | null;
  vhp_delivery_note?: string | null;
  vhp_supplier?: string | null;
}

export interface VhpInDuplicateMatch {
  manualMovementId: string;
  vhpMovementId: string;
  matchKind: "exact" | "similar";
  vhpDate: string;
  vhpQty: number;
  vhpDocNo: string | null;
  vhpDeliveryNote: string | null;
  vhpSupplier: string | null;
}

function isoDayDiffAbs(a: string, b: string): number {
  if (!isValidIsoDate(a) || !isValidIsoDate(b)) return Number.POSITIVE_INFINITY;
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  const diffMs = Math.abs(Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd));
  return Math.round(diffMs / 86_400_000);
}

/**
 * Anti-dobel Opsi A untuk tab Masuk (IN): mencocokkan catatan masuk manual yang belum direkonsiliasi
 * terhadap catatan Receiving VHP (`in_vhp`) untuk barang sama dalam selisih tanggal <= 1 hari.
 * - `exact`: tanggal, barang, dan jumlah persis sama.
 * - `similar`: barang sama pada tanggal +-1 hari dengan jumlah berbeda (atau beda 1 hari).
 */
export function findVhpInDuplicateCandidates(
  manualMovements: readonly DuplicateCandidateMovement[],
  vhpMovements: readonly DuplicateCandidateMovement[],
): Record<string, VhpInDuplicateMatch> {
  const result: Record<string, VhpInDuplicateMatch> = {};
  const claimedVhpIds = new Set<string>();
  for (const m of manualMovements) {
    if (m.reconciled_by_movement_id) claimedVhpIds.add(m.reconciled_by_movement_id);
  }
  const vhpByCode = new Map<string, DuplicateCandidateMovement[]>();

  for (const v of vhpMovements) {
    if (!v.id || claimedVhpIds.has(v.id) || !(v.qty_in && v.qty_in > 0)) continue;
    const list = vhpByCode.get(v.item_code) ?? [];
    list.push(v);
    vhpByCode.set(v.item_code, list);
  }

  for (const m of manualMovements) {
    if (!m.id || m.reconciled_by_movement_id || !(m.qty_in && m.qty_in > 0)) continue;
    const candidates = vhpByCode.get(m.item_code);
    if (!candidates || candidates.length === 0) continue;

    let bestExact: DuplicateCandidateMovement | null = null;
    let bestSimilar: { v: DuplicateCandidateMovement; dayDiff: number; qtyDiff: number } | null = null;

    for (const v of candidates) {
      const dayDiff = isoDayDiffAbs(m.movement_date, v.movement_date);
      if (dayDiff > 1) continue;
      const qtyDiff = Math.abs((v.qty_in ?? 0) - (m.qty_in ?? 0));
      if (dayDiff === 0 && qtyDiff <= 1e-6) {
        if (!bestExact) bestExact = v;
        continue;
      }
      if (
        !bestSimilar ||
        dayDiff < bestSimilar.dayDiff ||
        (dayDiff === bestSimilar.dayDiff && qtyDiff < bestSimilar.qtyDiff)
      ) {
        bestSimilar = { v, dayDiff, qtyDiff };
      }
    }

    const chosen = bestExact ?? bestSimilar?.v ?? null;
    if (chosen && chosen.id) {
      result[m.id] = {
        manualMovementId: m.id,
        vhpMovementId: chosen.id,
        matchKind: bestExact ? "exact" : "similar",
        vhpDate: chosen.movement_date,
        vhpQty: chosen.qty_in ?? 0,
        vhpDocNo: chosen.vhp_doc_no ?? null,
        vhpDeliveryNote: chosen.vhp_delivery_note ?? null,
        vhpSupplier: chosen.vhp_supplier ?? null,
      };
    }
  }

  return result;
}

export interface OutDuplicateCandidateMovement {
  id?: string;
  item_code: string;
  movement_date: string;
  qty_in?: number | null;
  qty_out: number | null;
  location?: string | null;
  movement_kind?: StockMovementKind | null;
  reconciled_by_movement_id?: string | null;
}

export interface VhpOutDuplicateMatch {
  manualMovementId: string;
  vhpMovementId: string;
  matchKind: "exact" | "similar";
  vhpDate: string;
  vhpQty: number;
  vhpLocation: string | null;
}

const MANUAL_OUT_RECONCILE_KINDS: ReadonlySet<string> = new Set(["out_sales", "out_usage", "legacy"]);

/**
 * Anti-dobel untuk OUT harian: mencocokkan catatan keluar manual (`out_sales`/`out_usage`/`legacy`)
 * yang belum direkonsiliasi terhadap catatan OUT otomatis Kasir VHP (`out_vhp`) untuk barang sama
 * pada bulan stok yang sama dalam selisih tanggal <= 1 hari.
 * - `exact`: tanggal, barang, dan jumlah keluar persis sama.
 * - `similar`: barang sama pada bulan yang sama dalam +-1 hari (atau jumlah berbeda).
 */
export function findVhpOutDuplicateCandidates(
  manualMovements: readonly OutDuplicateCandidateMovement[],
  vhpMovements: readonly OutDuplicateCandidateMovement[],
): Record<string, VhpOutDuplicateMatch> {
  const result: Record<string, VhpOutDuplicateMatch> = {};
  const claimedVhpIds = new Set<string>();
  for (const m of manualMovements) {
    if (m.reconciled_by_movement_id) claimedVhpIds.add(m.reconciled_by_movement_id);
  }
  const vhpByCode = new Map<string, OutDuplicateCandidateMovement[]>();

  for (const v of vhpMovements) {
    if (!v.id || claimedVhpIds.has(v.id) || !(v.qty_out && v.qty_out > 0)) continue;
    if (v.movement_kind && v.movement_kind !== "out_vhp") continue;
    const list = vhpByCode.get(v.item_code) ?? [];
    list.push(v);
    vhpByCode.set(v.item_code, list);
  }

  for (const m of manualMovements) {
    if (!m.id || m.reconciled_by_movement_id || !(m.qty_out && m.qty_out > 0)) continue;
    if (m.qty_in && m.qty_in > 0) continue;
    if (m.movement_kind && !MANUAL_OUT_RECONCILE_KINDS.has(m.movement_kind)) continue;
    const candidates = vhpByCode.get(m.item_code);
    if (!candidates || candidates.length === 0) continue;

    let bestExact: OutDuplicateCandidateMovement | null = null;
    let bestSimilar: { v: OutDuplicateCandidateMovement; dayDiff: number; qtyDiff: number } | null = null;

    for (const v of candidates) {
      if (m.movement_date.slice(0, 7) !== v.movement_date.slice(0, 7)) continue;
      const dayDiff = isoDayDiffAbs(m.movement_date, v.movement_date);
      if (dayDiff > 1) continue;
      const qtyDiff = Math.abs((v.qty_out ?? 0) - (m.qty_out ?? 0));
      if (dayDiff === 0 && qtyDiff <= 1e-6) {
        if (!bestExact) bestExact = v;
        continue;
      }
      if (
        !bestSimilar ||
        dayDiff < bestSimilar.dayDiff ||
        (dayDiff === bestSimilar.dayDiff && qtyDiff < bestSimilar.qtyDiff)
      ) {
        bestSimilar = { v, dayDiff, qtyDiff };
      }
    }

    const chosen = bestExact ?? bestSimilar?.v ?? null;
    if (chosen && chosen.id) {
      result[m.id] = {
        manualMovementId: m.id,
        vhpMovementId: chosen.id,
        matchKind: bestExact ? "exact" : "similar",
        vhpDate: chosen.movement_date,
        vhpQty: chosen.qty_out ?? 0,
        vhpLocation: chosen.location ?? null,
      };
    }
  }

  return result;
}

export interface TransferDuplicateCandidate {
  id: string;
  period_month: string;
  transfer_date: string;
  from_store: WebStockStore;
  to_store: WebStockStore;
  item_code: string;
  qty: number;
  doc_no?: string | null;
  status: "pending" | "posted" | "rejected" | "cancelled";
  source: "web_manual" | "vhp_sync";
  reconciled_by_transfer_id?: string | null;
}

export interface VhpTransferDuplicateMatch {
  manualTransferId: string;
  vhpTransferId: string;
  matchKind: "exact" | "similar";
  vhpDate: string;
  vhpQty: number;
  vhpDocNo: string | null;
}

export interface StagedVhpTransferRow {
  period_month: string;
  transfer_date: string;
  from_store: WebStockStore;
  to_store: WebStockStore;
  item_code: string;
  qty: number;
}

/**
 * Anti-dobel untuk transfer antar-departemen: mencocokkan transfer manual (`web_manual`, `posted`)
 * yang belum direkonsiliasi terhadap transfer otomatis VHP (`vhp_sync`, `posted`) dengan bulan,
 * departemen asal, departemen tujuan, dan kode barang sama dalam selisih tanggal <= 1 hari.
 *
 * Anti-alarm palsu (ADR-015 §3.2): bila `stagedVhpTransfers` (`vhp_transfer_staging`) tersedia,
 * baris `web_manual` tidak ditandai sebagai duplikat dari `vhp_sync` pada tanggal tetangga (`±1 hari`)
 * selama total `manual + vhp_sync` untuk rute+barang pada bulan tersebut tidak melebihi total staging VHP.
 */
export function findVhpTransferDuplicateCandidates(
  manualTransfers: readonly TransferDuplicateCandidate[],
  vhpTransfers: readonly TransferDuplicateCandidate[],
  stagedVhpTransfers?: readonly StagedVhpTransferRow[],
): Record<string, VhpTransferDuplicateMatch> {
  const result: Record<string, VhpTransferDuplicateMatch> = {};
  const claimedVhpIds = new Set<string>();
  for (const m of manualTransfers) {
    if (m.reconciled_by_transfer_id) claimedVhpIds.add(m.reconciled_by_transfer_id);
  }

  const vhpByKey = new Map<string, TransferDuplicateCandidate[]>();
  const activeTotalByNormKey = new Map<string, number>();
  for (const v of vhpTransfers) {
    if (!v.id || v.source !== "vhp_sync" || v.status !== "posted" || !(v.qty > 0)) {
      continue;
    }
    const normCode = normalizeCompareItemCode(v.item_code);
    const key = `${v.period_month.slice(0, 7)}|${v.from_store}|${v.to_store}|${normCode}`;
    // Seluruh transfer vhp_sync yang posted tetap aktif di stok & staging meskipun sudah dipakai merekonsiliasi manual lama.
    activeTotalByNormKey.set(key, (activeTotalByNormKey.get(key) ?? 0) + v.qty);
    if (claimedVhpIds.has(v.id)) {
      continue;
    }
    const list = vhpByKey.get(key) ?? [];
    list.push(v);
    vhpByKey.set(key, list);
  }

  for (const m of manualTransfers) {
    if (
      !m.id ||
      m.source !== "web_manual" ||
      m.status !== "posted" ||
      m.reconciled_by_transfer_id ||
      !(m.qty > 0)
    ) {
      continue;
    }
    const normCode = normalizeCompareItemCode(m.item_code);
    const key = `${m.period_month.slice(0, 7)}|${m.from_store}|${m.to_store}|${normCode}`;
    activeTotalByNormKey.set(key, (activeTotalByNormKey.get(key) ?? 0) + m.qty);
  }

  const stagedTotalByNormKey = new Map<string, number>();
  if (stagedVhpTransfers && stagedVhpTransfers.length > 0) {
    for (const s of stagedVhpTransfers) {
      if (!(s.qty > 0)) continue;
      const normCode = normalizeCompareItemCode(s.item_code);
      const key = `${s.period_month.slice(0, 7)}|${s.from_store}|${s.to_store}|${normCode}`;
      stagedTotalByNormKey.set(key, (stagedTotalByNormKey.get(key) ?? 0) + s.qty);
    }
  }

  for (const m of manualTransfers) {
    if (
      !m.id ||
      m.source !== "web_manual" ||
      m.status !== "posted" ||
      m.reconciled_by_transfer_id ||
      !(m.qty > 0)
    ) {
      continue;
    }
    const normCode = normalizeCompareItemCode(m.item_code);
    const key = `${m.period_month.slice(0, 7)}|${m.from_store}|${m.to_store}|${normCode}`;
    const candidates = vhpByKey.get(key);
    if (!candidates || candidates.length === 0) continue;

    const stagedTotal = stagedTotalByNormKey.get(key);
    const activeTotal = activeTotalByNormKey.get(key) ?? 0;
    const suppressNeighborDateAlarm = stagedTotal !== undefined && activeTotal <= stagedTotal + 1e-4;

    let bestExact: TransferDuplicateCandidate | null = null;
    let bestSimilar: { v: TransferDuplicateCandidate; dayDiff: number; qtyDiff: number } | null = null;

    for (const v of candidates) {
      const dayDiff = isoDayDiffAbs(m.transfer_date, v.transfer_date);
      if (dayDiff > 1) continue;
      if (dayDiff > 0 && suppressNeighborDateAlarm) continue;
      const qtyDiff = Math.abs(v.qty - m.qty);
      if (dayDiff === 0 && qtyDiff <= 1e-6) {
        if (!bestExact) bestExact = v;
        continue;
      }
      if (
        !bestSimilar ||
        dayDiff < bestSimilar.dayDiff ||
        (dayDiff === bestSimilar.dayDiff && qtyDiff < bestSimilar.qtyDiff)
      ) {
        bestSimilar = { v, dayDiff, qtyDiff };
      }
    }

    const chosen = bestExact ?? bestSimilar?.v ?? null;
    if (chosen) {
      result[m.id] = {
        manualTransferId: m.id,
        vhpTransferId: chosen.id,
        matchKind: bestExact ? "exact" : "similar",
        vhpDate: chosen.transfer_date,
        vhpQty: chosen.qty,
        vhpDocNo: chosen.doc_no ?? null,
      };
    }
  }

  return result;
}

export interface CarryOverMonthMeta {
  period_month: string;
  input_mode: "sheet" | "web";
}

export interface CarryOverPrevItem {
  row_no: number;
  item_code: string;
  item_name: string;
  unit: string | null;
  content: number | null;
  stock_akhir: number | null;
  average_price: number | null;
  last_price: number | null;
}

export interface CarryOverTargetItem {
  id: string;
  row_no: number;
  item_code: string;
  stock_awal: number | null;
  average_price: number | null;
  last_price: number | null;
  version: number;
  /** True bila stok awal pernah dikoreksi manual (opname web), sehingga tidak boleh ditimpa tarikan Google Sheet. */
  opening_locked?: boolean;
  /** True bila harga rata-rata pernah dikoreksi manual di web, sehingga tidak boleh ditimpa harga dari sheet. */
  price_locked?: boolean;
}

export interface OpeningCarryOverPlan {
  updates: Array<{
    id: string;
    item_code: string;
    stock_awal: number;
    average_price: number | null;
    last_price: number | null;
    version: number;
  }>;
  inserts: Array<{
    row_no: number;
    item_code: string;
    item_name: string;
    unit: string | null;
    content: number | null;
    stock_awal: number;
    average_price: number | null;
    last_price: number | null;
  }>;
}

/** Menemukan pasangan bulan transisi (bulan arsip sheet tepat sebelum bulan mode web, misal 2026-11-01 -> 2026-12-01). */
export function findSheetToWebTransitions(
  months: readonly CarryOverMonthMeta[],
): Array<{ sourceMonth: string; targetMonth: string }> {
  const sorted = [...months].sort((a, b) => a.period_month.localeCompare(b.period_month));
  const pairs: Array<{ sourceMonth: string; targetMonth: string }> = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].input_mode === "sheet" && sorted[i].input_mode === "web") {
      pairs.push({
        sourceMonth: sorted[i - 1].period_month,
        targetMonth: sorted[i].period_month,
      });
    }
  }
  return pairs;
}

function sameNum(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= 1e-6;
}

/**
 * Menghitung pembaruan stok awal (dan barang baru) dari stok akhir bulan arsip sheet ke bulan mode web.
 * Barang baru yang dibuat manual di web tidak pernah dihapus, barang yang sudah dikoreksi opname manual
 * (`opening_locked = true`) tidak pernah ditimpa, barang yang sengaja dihapus (`deletedItemCodes`)
 * tidak pernah dibangkitkan kembali, dan transaksi harian web tetap utuh.
 */
export function planOpeningStockCarryOver(
  prevItems: readonly CarryOverPrevItem[],
  targetItems: readonly CarryOverTargetItem[],
  deletedItemCodes?: ReadonlySet<string>,
): OpeningCarryOverPlan {
  const targetByCode = new Map(targetItems.map((t) => [t.item_code, t]));
  let nextRowNo = targetItems.reduce((max, t) => Math.max(max, t.row_no), 0) + 1;

  const updates: OpeningCarryOverPlan["updates"] = [];
  const inserts: OpeningCarryOverPlan["inserts"] = [];

  for (const prev of prevItems) {
    const opening = prev.stock_akhir ?? 0;
    const existing = targetByCode.get(prev.item_code);
    if (existing) {
      const openingLocked = Boolean(existing.opening_locked);
      const priceLocked = existing.price_locked !== undefined ? Boolean(existing.price_locked) : openingLocked;
      if (openingLocked && priceLocked) continue;
      const nextOpening = openingLocked ? (existing.stock_awal ?? 0) : opening;
      const nextAvg = priceLocked ? existing.average_price : (prev.average_price ?? existing.average_price);
      const nextLast = priceLocked ? existing.last_price : (prev.last_price ?? existing.last_price);
      const openingChanged = !sameNum(existing.stock_awal ?? 0, nextOpening);
      const priceChanged = !sameNum(existing.average_price, nextAvg) || !sameNum(existing.last_price, nextLast);
      if (openingChanged || priceChanged) {
        updates.push({
          id: existing.id,
          item_code: existing.item_code,
          stock_awal: nextOpening,
          average_price: nextAvg,
          last_price: nextLast,
          version: (existing.version ?? 1) + 1,
        });
      }
    } else {
      if (deletedItemCodes?.has(prev.item_code)) continue;
      inserts.push({
        row_no: nextRowNo++,
        item_code: prev.item_code,
        item_name: prev.item_name,
        unit: prev.unit,
        content: prev.content,
        stock_awal: opening,
        average_price: prev.average_price,
        last_price: prev.last_price,
      });
    }
  }

  return { updates, inserts };
}

export interface AutoNoteMovementInput {
  item_code: string;
  movement_date: string;
  movement_kind?: StockMovementKind | null;
  qty_in?: number | null;
  qty_out?: number | null;
  location?: string | null;
  note?: string | null;
  /** Catatan penuh (mis. daftar menu VHP tak terpotong) untuk tooltip per baris agar tidak bocor antar outlet. */
  full_note?: string | null;
  counterparty_store?: WebStockStore | null;
  created_at?: string | null;
  actor_name?: string | null;
  reconciled_by_movement_id?: string | null;
}

export interface AutoNoteEntry {
  text: string;
  title?: string;
}

/** Merapikan username penginput stok menjadi label singkat terbaca manusia; mengembalikan null untuk akun sistem/VHP. */
export function formatStockActorLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const low = trimmed.toLowerCase();
  if (low.startsWith("system:") || low === "system" || low === "vhp" || low.startsWith("vhp:")) {
    return null;
  }
  const base = trimmed.includes("@") ? trimmed.split("@")[0] : trimmed;
  const words = base
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

/** Merapikan catatan & nomor bon transfer agar nomor dokumen VHP tidak tampil dua kali. */
export function cleanTransferNote(
  docNo: string | null | undefined,
  note: string | null | undefined,
): string {
  const doc = docNo?.trim() ?? "";
  let clean = note?.trim() ?? "";
  if (clean && doc) {
    const escapedDoc = doc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clean = clean
      .replace(new RegExp(`^(?:Outgoing|Transfer)\\s+VHP\\s*\\|\\s*Dok:\\s*${escapedDoc}$`, "i"), "")
      .replace(new RegExp(`\\|?\\s*Dok:\\s*${escapedDoc}`, "i"), "")
      .replace(/^(?:Outgoing|Transfer)\s+VHP$/i, "")
      .trim();
  }
  const parts: string[] = [];
  if (doc) parts.push(`Bon: ${doc}`);
  if (clean) parts.push(clean);
  return parts.join(" · ");
}

function fmtNoteQty(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

/**
 * Mengisi entri Catatan otomatis beserta tooltip per baris (bila daftar menu penuh > 300 karakter terpotong)
 * dari log pergerakan berjalan pada tanggal terpilih (OUT, Outgoing, Ingoing, IN, WIP).
 */
export function buildItemAutoNoteEntriesForDate(
  movements: readonly AutoNoteMovementInput[],
  movementDate: string,
): Record<string, AutoNoteEntry[]> {
  const byCode: Record<string, Array<{ sortKey: string; entry: AutoNoteEntry }>> = {};
  for (const m of movements) {
    if (m.movement_date !== movementDate) continue;
    if (m.reconciled_by_movement_id) continue;
    const kind = m.movement_kind ?? "legacy";
    const qtyIn = Number(m.qty_in ?? 0);
    const qtyOut = Number(m.qty_out ?? 0);
    const cleanNote = m.note?.trim() ?? "";
    const cleanFullNote = m.full_note?.trim() ?? "";
    const cleanLoc = m.location?.trim() ?? "";
    const timeSuffix = m.created_at ? formatTimeWIB(m.created_at) : "";
    const actor = kind === "in_vhp" || kind === "out_vhp" ? null : formatStockActorLabel(m.actor_name);

    let label = "";
    if (kind === "transfer_out" && qtyOut > 0) {
      const dst = m.counterparty_store ? storeDisplayName(m.counterparty_store) : cleanLoc.replace(/^Outgoing ke\s+|^Transfer ke\s+/i, "");
      label = `Outgoing -${fmtNoteQty(qtyOut)}${dst ? ` ke ${dst}` : ""}`;
    } else if (kind === "transfer_in" && qtyIn > 0) {
      const src = m.counterparty_store ? storeDisplayName(m.counterparty_store) : cleanLoc.replace(/^Ingoing dari\s+/i, "");
      label = `Ingoing +${fmtNoteQty(qtyIn)}${src ? ` dari ${src}` : ""}`;
    } else if (kind === "wip_in" && qtyIn > 0) {
      label = `Produksi +${fmtNoteQty(qtyIn)}`;
    } else if (kind === "wip_out" && qtyOut > 0) {
      label = `WIP OUT -${fmtNoteQty(qtyOut)}${cleanLoc ? ` (${cleanLoc})` : ""}`;
    } else if (kind === "out_manual_menu" && qtyOut > 0) {
      label = `OUT -${fmtNoteQty(qtyOut)}${cleanLoc ? ` (${cleanLoc})` : ""}`;
    } else if (qtyOut > 0 && qtyIn === 0) {
      const tag = kind === "out_vhp" ? "OUT Kasir" : "OUT";
      label = `${tag} -${fmtNoteQty(qtyOut)}${cleanLoc ? ` ke ${cleanLoc}` : ""}`;
    } else if (qtyIn > 0 && qtyOut === 0) {
      const tag = kind === "in_vhp" ? "IN VHP" : "IN";
      label = `${tag} +${fmtNoteQty(qtyIn)}`;
    } else if (qtyIn > 0 && qtyOut > 0) {
      label = `IN +${fmtNoteQty(qtyIn)} / OUT -${fmtNoteQty(qtyOut)}${cleanLoc ? ` ke ${cleanLoc}` : ""}`;
    }

    if (!label) continue;
    const parts = [label];
    if (cleanNote) {
      parts.push(cleanNote);
      if (actor) parts.push(`oleh ${actor}`);
    } else {
      if (actor) parts.push(`oleh ${actor}`);
      if (timeSuffix) parts.push(timeSuffix);
    }
    const text = parts.join(" · ");
    const entry: AutoNoteEntry =
      cleanFullNote && cleanFullNote !== cleanNote ? { text, title: cleanFullNote } : { text };
    const list = byCode[m.item_code] ?? [];
    list.push({ sortKey: m.created_at ?? "", entry });
    byCode[m.item_code] = list;
  }

  const out: Record<string, AutoNoteEntry[]> = {};
  for (const [code, entries] of Object.entries(byCode)) {
    entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    out[code] = entries.map((e) => e.entry);
  }
  return out;
}

/**
 * Mengisi kolom Catatan otomatis dari log pergerakan berjalan pada tanggal terpilih (OUT, Outgoing, Ingoing, IN, WIP).
 * Menampilkan nama penginput manusia (bila bukan transaksi otomatis VHP) dan jam kejadian (HH.mm WIB) saat keterangan kosong.
 */
export function buildItemAutoNotesForDate(
  movements: readonly AutoNoteMovementInput[],
  movementDate: string,
): Record<string, string[]> {
  const entriesByCode = buildItemAutoNoteEntriesForDate(movements, movementDate);
  const out: Record<string, string[]> = {};
  for (const [code, entries] of Object.entries(entriesByCode)) {
    out[code] = entries.map((e) => e.text);
  }
  return out;
}

export type StoreMutationGroup = "in" | "in_transfer" | "out" | "outgoing";

export interface StoreMutationEntry {
  id: string;
  date: string;
  createdAt: string;
  timeWib: string;
  group: StoreMutationGroup;
  kindLabel: string;
  itemCode: string;
  itemName: string;
  unit: string;
  qty: number;
  direction: "+" | "-";
  targetOrSource: string;
  actorLabel: string | null;
  isVhp: boolean;
  note: string;
  fullNote?: string;
}

export interface StoreMutationTimelineResult {
  rows: StoreMutationEntry[];
  counts: {
    all: number;
    in: number;
    in_transfer: number;
    out: number;
    outgoing: number;
  };
}

/**
 * Menggabungkan seluruh mutasi stok (Masuk IN, In Transfer, Keluar OUT, Outgoing) menjadi satu linimasa
 * seragam yang bisa disaring menurut rentang tanggal, jenis mutasi, dan kata kunci pencarian.
 */
export function buildStoreMutationTimeline(params: {
  store: WebStockStore;
  items: readonly { item_code: string; item_name: string; unit: string | null }[];
  movements: readonly {
    id?: string;
    movement_date: string;
    item_code: string;
    qty_in: number | null;
    qty_out: number | null;
    location: string | null;
    movement_kind?: StockMovementKind | null;
    transfer_id?: string | null;
    counterparty_store?: string | null;
    vhp_doc_no?: string | null;
    vhp_delivery_note?: string | null;
    vhp_supplier?: string | null;
    reconciled_by_movement_id?: string | null;
  }[];
  transfers: readonly StoreTransferRow[];
  movementNotes?: Readonly<
    Record<
      string,
      { note: string | null; created_at: string | null; actor_username?: string | null; pos_full_note?: string | null }
    >
  >;
  dateFrom?: string;
  dateTo?: string;
  groupFilter?: "all" | StoreMutationGroup;
  search?: string;
}): StoreMutationTimelineResult {
  const { store, items, movements, transfers, movementNotes = {}, dateFrom, dateTo, groupFilter = "all", search } = params;
  const itemByCode = new Map(items.map((it) => [it.item_code, it]));
  const transferById = new Map(transfers.map((tr) => [tr.id, tr]));
  const seenTransferIds = new Set<string>();
  const allEntries: StoreMutationEntry[] = [];

  for (let idx = 0; idx < movements.length; idx++) {
    const m = movements[idx];
    if (m.reconciled_by_movement_id) continue;
    const kind = m.movement_kind ?? "legacy";
    const meta = m.id ? movementNotes[m.id] : undefined;
    const item = itemByCode.get(m.item_code);
    const itemName = item?.item_name ?? m.item_code;
    const unit = item?.unit ?? "";

    // Transfer movements: pakai metadata transfer (doc_no, created_by_username, source) bila tersedia
    if (kind === "transfer_out" || kind === "transfer_in") {
      const linked = m.transfer_id ? transferById.get(m.transfer_id) : undefined;
      if (linked) {
        if (linked.status !== "posted" || linked.reconciled_by_transfer_id) continue;
        seenTransferIds.add(linked.id);
      } else if (m.transfer_id) {
        seenTransferIds.add(m.transfer_id);
      }
      const isOut = kind === "transfer_out";
      const q = isOut ? Number(m.qty_out ?? linked?.qty ?? 0) : Number(m.qty_in ?? linked?.qty ?? 0);
      if (q <= 0) continue;
      const counterRaw =
        (isOut ? linked?.to_store : linked?.from_store) ??
        (m.counterparty_store && isWebStockStore(m.counterparty_store) ? m.counterparty_store : null);
      const targetOrSource = counterRaw
        ? isOut
          ? `Ke ${storeDisplayName(counterRaw)}`
          : `Dari ${storeDisplayName(counterRaw)}`
        : m.location?.trim() || (isOut ? "Outgoing" : "In Transfer");
      const createdAt = linked?.created_at ?? meta?.created_at ?? "";
      const isVhp = linked?.source === "vhp_sync";
      const actorLabel = isVhp
        ? null
        : formatStockActorLabel(linked?.created_by_username ?? meta?.actor_username ?? null);
      const cleanNote = linked
        ? cleanTransferNote(linked.doc_no, linked.note)
        : (meta?.note?.trim() ?? "");

      allEntries.push({
        id: m.id ?? `mv-tr-${idx}`,
        date: m.movement_date,
        createdAt,
        timeWib: createdAt ? formatTimeWIB(createdAt) : "",
        group: isOut ? "outgoing" : "in_transfer",
        kindLabel: isOut ? "Outgoing" : "In Transfer",
        itemCode: m.item_code,
        itemName: linked?.item_name || itemName,
        unit: linked?.unit ?? unit,
        qty: q,
        direction: isOut ? "-" : "+",
        targetOrSource,
        actorLabel,
        isVhp,
        note: cleanNote,
      });
      continue;
    }

    const qIn = Number(m.qty_in ?? 0);
    const qOut = Number(m.qty_out ?? 0);
    const createdAt = meta?.created_at ?? "";
    const timeWib = createdAt ? formatTimeWIB(createdAt) : "";

    if (qIn > 0) {
      const isVhp = kind === "in_vhp";
      const actorLabel = isVhp ? null : formatStockActorLabel(meta?.actor_username ?? null);
      const targetOrSource =
        kind === "in_vhp"
          ? m.vhp_supplier?.trim() || "Receiving VHP"
          : kind === "wip_in"
            ? "Produksi Setengah Jadi"
            : "Masuk Manual";
      const noteParts = isVhp
        ? [m.vhp_doc_no ? `Dok: ${m.vhp_doc_no}` : null, m.vhp_delivery_note ? `SJ: ${m.vhp_delivery_note}` : null]
            .filter(Boolean)
            .join(" · ")
        : (meta?.note?.trim() ?? "");
      allEntries.push({
        id: m.id ? `${m.id}-in` : `mv-in-${idx}`,
        date: m.movement_date,
        createdAt,
        timeWib,
        group: "in",
        kindLabel: kind === "in_vhp" ? "Receiving VHP" : kind === "wip_in" ? "Produksi WIP" : "Masuk (IN)",
        itemCode: m.item_code,
        itemName,
        unit,
        qty: qIn,
        direction: "+",
        targetOrSource,
        actorLabel,
        isVhp,
        note: noteParts,
      });
    }

    if (qOut > 0) {
      const isVhp = kind === "out_vhp";
      const actorLabel = isVhp ? null : formatStockActorLabel(meta?.actor_username ?? null);
      const kindLabel =
        kind === "out_vhp"
          ? "OUT Kasir VHP"
          : kind === "out_manual_menu"
            ? "Breakfast / Banquet"
            : kind === "wip_out"
              ? "Bahan Produksi WIP"
              : "Keluar (OUT)";
      allEntries.push({
        id: m.id ? `${m.id}-out` : `mv-out-${idx}`,
        date: m.movement_date,
        createdAt,
        timeWib,
        group: "out",
        kindLabel,
        itemCode: m.item_code,
        itemName,
        unit,
        qty: qOut,
        direction: "-",
        targetOrSource: m.location?.trim() || (isVhp ? "Kasir VHP" : "Pemakaian"),
        actorLabel,
        isVhp,
        note: meta?.note?.trim() ?? "",
        ...(meta?.pos_full_note?.trim() ? { fullNote: meta.pos_full_note.trim() } : {}),
      });
    }
  }

  for (const tr of transfers) {
    if (tr.status !== "posted" || tr.reconciled_by_transfer_id || seenTransferIds.has(tr.id)) continue;
    const isOut = tr.from_store === store;
    const isIn = tr.to_store === store;
    if (!isOut && !isIn) continue;
    const isVhp = tr.source === "vhp_sync";
    const createdAt = tr.created_at ?? "";
    allEntries.push({
      id: `tr-${tr.id}`,
      date: tr.transfer_date,
      createdAt,
      timeWib: createdAt ? formatTimeWIB(createdAt) : "",
      group: isOut ? "outgoing" : "in_transfer",
      kindLabel: isOut ? "Outgoing" : "In Transfer",
      itemCode: tr.item_code,
      itemName: tr.item_name || itemByCode.get(tr.item_code)?.item_name || tr.item_code,
      unit: tr.unit ?? itemByCode.get(tr.item_code)?.unit ?? "",
      qty: tr.qty,
      direction: isOut ? "-" : "+",
      targetOrSource: isOut ? `Ke ${storeDisplayName(tr.to_store)}` : `Dari ${storeDisplayName(tr.from_store)}`,
      actorLabel: isVhp ? null : formatStockActorLabel(tr.created_by_username),
      isVhp,
      note: cleanTransferNote(tr.doc_no, tr.note),
    });
  }

  const tokens = (search ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const inRangeAndSearch = allEntries.filter((entry) => {
    if (dateFrom && entry.date < dateFrom) return false;
    if (dateTo && entry.date > dateTo) return false;
    if (tokens.length > 0) {
      const hay = `${entry.itemCode} ${entry.itemName} ${entry.targetOrSource} ${entry.actorLabel ?? ""} ${entry.isVhp ? "vhp" : ""} ${entry.note} ${entry.fullNote ?? ""} ${entry.kindLabel}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) return false;
    }
    return true;
  });

  const counts = {
    all: inRangeAndSearch.length,
    in: 0,
    in_transfer: 0,
    out: 0,
    outgoing: 0,
  };
  for (const e of inRangeAndSearch) {
    counts[e.group] += 1;
  }

  const rows = (groupFilter === "all" ? inRangeAndSearch : inRangeAndSearch.filter((e) => e.group === groupFilter)).sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.itemName.localeCompare(b.itemName, "id"),
  );

  return { rows, counts };
}

export interface OutgoingCompareRow {
  transfer_date: string;
  from_store: WebStockStore;
  to_store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  qty: number;
  doc_no?: string | null;
  source?: string | null;
  created_by_username?: string | null;
}

function normalizeCompareItemCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  return /^\d+$/.test(cleaned) ? cleaned.replace(/^0+(?=\d)/, "") : cleaned || raw.trim().toUpperCase();
}

/**
 * Memilih baris Outgoing aktif yang dipakai sebagai sisi web untuk pembandingan lonceng tgl 9+:
 * pada kunci `(tanggal, asal, tujuan, kode_barang)` yang memiliki input manual (`web_manual`), hanya baris
 * `web_manual` yang dihitung sehingga tidak terjumlah ganda dengan `vhp_sync` historis yang belum dipangkas.
 */
export function selectEffectivePostedDay1To8Transfers(
  rows: readonly OutgoingCompareRow[],
): OutgoingCompareRow[] {
  const manualKeys = new Set<string>();
  for (const r of rows) {
    if (r.source === "web_manual") {
      manualKeys.add(`${r.transfer_date}|${r.from_store}|${r.to_store}|${normalizeCompareItemCode(r.item_code)}`);
    }
  }
  if (manualKeys.size === 0) return [...rows];
  return rows.filter((r) => {
    if (r.source === "web_manual") return true;
    const key = `${r.transfer_date}|${r.from_store}|${r.to_store}|${normalizeCompareItemCode(r.item_code)}`;
    return !manualKeys.has(key);
  });
}

export interface OutgoingDay1To8Discrepancy {
  key: string;
  transferDate: string;
  fromStore: WebStockStore;
  toStore: WebStockStore;
  itemCode: string;
  itemName: string;
  unit: string | null;
  manualQty: number;
  vhpQty: number;
  diffQty: number;
  kind: "only_manual" | "only_vhp" | "qty_mismatch";
  docNos: string[];
  /** Daftar username penginput manual (ADR-015 §3.2) yang mencatat Outgoing di aplikasi tetapi belum masuk VHP. */
  actorUsernames?: string[];
}

/** Membentuk label penginput manusiawi dari daftar username (mis. `fadli` -> `Fadli`). */
export function formatOutgoingActorNames(actorUsernames?: readonly string[] | null): string {
  const labels = (actorUsernames ?? [])
    .map((u) => formatStockActorLabel(u))
    .filter((v): v is string => Boolean(v));
  const unique = [...new Set(labels)];
  return unique.length > 0 ? unique.join(", ") : "Staf";
}

/**
 * Membentuk kalimat peringatan baku sesuai ADR-015 §3.2(2):
 * `<NamaUser> melakukan Outgoing manual <Asal> -> <Tujuan> · <NamaBarang> (<Qty> <Satuan>) pada DD/MM/YYYY, tetapi belum diinput di VHP.`
 */
export function formatOutgoingMissingVhpSentence(
  d: Pick<
    OutgoingDay1To8Discrepancy,
    "actorUsernames" | "fromStore" | "toStore" | "itemName" | "manualQty" | "vhpQty" | "unit" | "transferDate" | "kind"
  >,
): string {
  const actor = formatOutgoingActorNames(d.actorUsernames);
  const unitSuffix = d.unit ? ` ${d.unit}` : "";
  const qtyText = `${(Math.round(d.manualQty * 1000) / 1000).toLocaleString("id-ID", { maximumFractionDigits: 3 })}${unitSuffix}`;
  const dateText = fmtIsoId(d.transferDate);
  const routeText = `${storeDisplayName(d.fromStore)} -> ${storeDisplayName(d.toStore)}`;
  if (d.kind === "qty_mismatch") {
    const vhpText = `${(Math.round(d.vhpQty * 1000) / 1000).toLocaleString("id-ID", { maximumFractionDigits: 3 })}${unitSuffix}`;
    return `${actor} melakukan Outgoing manual ${routeText} · ${d.itemName} (${qtyText}) pada ${dateText}, berbeda dengan VHP (${vhpText}).`;
  }
  return `${actor} melakukan Outgoing manual ${routeText} · ${d.itemName} (${qtyText}) pada ${dateText}, tetapi belum diinput di VHP.`;
}

/**
 * Memantau Outgoing manual (`web_manual`) yang belum tercatat di VHP Cloud (atau berbeda qty) sesuai ADR-015 §3.2:
 * - Mulai tanggal 9 (`todayDay >= 9`): memantau bulan berjalan (`1–31`).
 * - Pada tanggal 1–8 (`todayDay < 9`): tetap memantau Outgoing manual bulan sebelumnya (mis. 28–31 Des selama masa
 *   rekonsiliasi 1–8 Jan), sambil tetap menyembunyikan Outgoing manual tgl 1–8 bulan berjalan.
 * - Kategori terbalik `"only_vhp"` ("Hanya di VHP") dihapus total karena VHP menjadi acuan tunggal; setiap baris
 *   menyertakan `actorUsernames`.
 */
export function computeOutgoingDay1To8Discrepancies(params: {
  todayIso: string;
  manualTransfers: readonly OutgoingCompareRow[];
  vhpTransfers: readonly OutgoingCompareRow[];
  allowedStores?: ReadonlySet<WebStockStore>;
  /** Batas tanggal kalender tertinggi dalam bulan target (bawaan `31` agar mencakup tgl 1–8 dan 9–31). */
  maxDay?: number;
}): OutgoingDay1To8Discrepancy[] {
  const { todayIso, manualTransfers, vhpTransfers, allowedStores } = params;
  if (!isValidIsoDate(todayIso)) return [];
  const todayDay = Number(todayIso.slice(8, 10));
  if (!Number.isInteger(todayDay) || todayDay < 1) return [];

  const maxDay = Math.max(1, Math.min(31, Math.trunc(params.maxDay ?? 31)));
  let targetYm = todayIso.slice(0, 7);
  if (todayDay < 9) {
    const prevMonth = previousPeriodMonthIso(todayIso);
    if (!prevMonth) return [];
    targetYm = prevMonth.slice(0, 7);
  }
  const inWindow = (r: OutgoingCompareRow) => {
    if (!isValidIsoDate(r.transfer_date)) return false;
    if (r.transfer_date.slice(0, 7) !== targetYm) return false;
    const d = Number(r.transfer_date.slice(8, 10));
    if (d < 1 || d > maxDay) return false;
    if (allowedStores && !allowedStores.has(r.from_store) && !allowedStores.has(r.to_store)) return false;
    return r.qty > 0;
  };

  interface Bucket {
    transferDate: string;
    fromStore: WebStockStore;
    toStore: WebStockStore;
    itemCode: string;
    itemName: string;
    unit: string | null;
    manualQty: number;
    vhpQty: number;
    docNos: Set<string>;
    actorUsernames: Set<string>;
  }

  const buckets = new Map<string, Bucket>();
  const ensure = (r: OutgoingCompareRow) => {
    const normCode = normalizeCompareItemCode(r.item_code);
    const key = `${r.transfer_date}|${r.from_store}|${r.to_store}|${normCode}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        transferDate: r.transfer_date,
        fromStore: r.from_store,
        toStore: r.to_store,
        itemCode: normCode,
        itemName: r.item_name,
        unit: r.unit,
        manualQty: 0,
        vhpQty: 0,
        docNos: new Set<string>(),
        actorUsernames: new Set<string>(),
      };
      buckets.set(key, b);
    }
    if (!b.unit && r.unit) b.unit = r.unit;
    if (r.doc_no?.trim()) b.docNos.add(r.doc_no.trim());
    if (r.created_by_username?.trim()) b.actorUsernames.add(r.created_by_username.trim());
    return b;
  };

  for (const r of manualTransfers) {
    if (!inWindow(r)) continue;
    ensure(r).manualQty += r.qty;
  }
  for (const r of vhpTransfers) {
    if (!inWindow(r)) continue;
    ensure(r).vhpQty += r.qty;
  }

  const discrepancies: OutgoingDay1To8Discrepancy[] = [];
  for (const [key, b] of buckets.entries()) {
    const manualQty = Math.round(b.manualQty * 10000) / 10000;
    const vhpQty = Math.round(b.vhpQty * 10000) / 10000;
    // ADR-015 §3.2(2): Hapus total kategori terbalik "only_vhp" (data VHP langsung diposting sebagai acuan tunggal).
    if (manualQty <= 1e-4) continue;
    const diffQty = Math.round((manualQty - vhpQty) * 10000) / 10000;
    if (Math.abs(diffQty) <= 1e-4) continue;
    const kind: OutgoingDay1To8Discrepancy["kind"] = vhpQty <= 1e-4 ? "only_manual" : "qty_mismatch";
    discrepancies.push({
      key,
      transferDate: b.transferDate,
      fromStore: b.fromStore,
      toStore: b.toStore,
      itemCode: b.itemCode,
      itemName: b.itemName,
      unit: b.unit,
      manualQty,
      vhpQty,
      diffQty,
      kind,
      docNos: [...b.docNos].sort(),
      actorUsernames: [...b.actorUsernames].sort((a, bName) => a.localeCompare(bName, "id")),
    });
  }

  discrepancies.sort(
    (a, b) =>
      a.transferDate.localeCompare(b.transferDate) ||
      a.fromStore.localeCompare(b.fromStore) ||
      a.toStore.localeCompare(b.toStore) ||
      a.itemCode.localeCompare(b.itemCode),
  );
  return discrepancies;
}
