/**
 * Mesin kalkulasi P&L Eksekutif (murni, deterministik, bebas I/O) untuk akun GM & Direksi.
 *
 * Prinsip akuntansi (USALI & Zero Mock Data):
 * 1. Bulan yang sudah tutup buku di VHP (`closed_gl`) memakai saldo GL otoritatif (`gl-acct.actual[m]`),
 *    dengan pemisahan revenue `dept=23` (Sunset Grill, Dragon Beach Club, d'Bar & Karaoke) dan `dept=24`
 *    (Watersport vs Sport, Recreation & Souvenir) di luar VHP Cloud dari rincian POS/dbar_parts.
 * 2. Bulan terbuka / berjalan (`live_provisional`) menggabungkan:
 *    - Revenue Nett harian live dari VHP Cloud per outlet (terpisah bersih untuk DBC, d'Bar & Karaoke, Watersport).
 *    - Biaya jurnal GL harian (`jtype 0..5`) yang sudah terbukukan, termasuk atribusi langsung outlet `dept=23`.
 *    - `stock_out` (`stock-outlist-btn-gobl.p`) hanya bila `OUT To GL` (`jtype=3`) belum masuk (nol hitungan ganda).
 *    - Belanja bahan F&B live (`Food` + `Beverage`) hanya bila jurnal HPP bulanan `JV- INV` belum masuk;
 *      otomatis hilang dan tergantikan angka GL resmi begitu akunting memposting `JV- INV` atau `Close Month`.
 * 3. Biaya bersama yang digabung VHP di satu cost center (F&B Kitchen, F&B Service, serta pool `dept=23` tanpa label
 *    outlet) TIDAK pernah dipecah secara fiktif, melainkan ditampilkan transparan agar total P&L selalu cocok 100% ke VHP.
 */

import { samePeriodLastMonth } from "./revenue-nett";

export type ExecutiveDivisionId = "room" | "fnb" | "others";

export type PnlDataMode = "closed_gl" | "gl_with_inv" | "live_provisional" | "mixed";

export interface PnlEntryRow {
  period_month: string;
  entry_date: string;
  source_kind: "closed_gl" | "gl_journal" | "stock_out" | "store_transfer";
  jtype: number;
  dept_no: number;
  dept_name: string;
  fs_type: 7 | 8 | 9 | 10;
  fibukonto: string;
  account_name: string;
  outlet_hint: string | null;
  amount: number;
}

export interface PnlMonthStatusRow {
  period_month: string;
  status: "closed_gl" | "gl_with_inv" | "live_provisional";
  has_close_month: boolean;
  has_out_to_gl: boolean;
  has_jv_inv: boolean;
  has_rcv_to_gl: boolean;
  has_payroll: boolean;
  accounting_close_date: string | null;
  inventory_gl_date: string | null;
  rcv_gl_date: string | null;
  data_through: string | null;
}

export interface LiveOutletRevenueRow {
  /** YYYY-MM-DD (harian) atau YYYY-MM (bulanan). */
  date: string;
  outletId: string;
  nettRevenue: number;
  grossRevenue: number;
}

export interface LiveFnbPurchaseRow {
  date: string;
  division: "Food" | "Beverage";
  amount: number;
}

export interface ExecutiveOutletLine {
  id: string;
  name: string;
  division: ExecutiveDivisionId;
  revenue: number;
  grossRevenue: number;
  /** Share terhadap total Revenue Departemen (Room + F&B + Others, di luar Other Income) (%). */
  revenueSharePct: number;
  /** Share terhadap total Operating Revenue resor (GL fs=7 termasuk Other Income) (%). */
  operatingRevenueSharePct: number;
  /** Share terhadap total Revenue divisinya (%). */
  divisionSharePct: number;
  directCost: number;
  cogs: number;
  directOpex: number;
  profit: number;
  marginPct: number | null;
  /** True untuk outlet yang dilengkapi di luar sketsa papan tulis (mis. d'Bar & Karaoke, Banquet, Room Service, Laundry). */
  addedBeyondSketch: boolean;
  /** True bila outlet dipisahkan dari data gabungan VHP di luar VHP Cloud (DBC, d'Bar & Karaoke, Watersport). */
  splitOutsideVhp: boolean;
  /** True bila sebagian biaya outlet (mis. HPP / gaji tetap BAR dept 23) masih tergabung di pool bersama VHP. */
  hasPooledCostInVhp: boolean;
  /** Nilai transfer gudang langsung ke outlet (dari stock-translist) pada bulan berjalan bila tersedia. */
  storeTransferAmount: number;
  /** Ringkasan sumber biaya untuk transparansi eksekutif. */
  costNote: string | null;
}

export interface SharedCostLine {
  id: string;
  label: string;
  division: ExecutiveDivisionId | "undistributed" | "non_operating";
  amount: number;
  sourceTag: "Final GL" | "Jurnal GL" | "Stock-Out Live" | "Belanja F&B Live";
  note: string;
}

export interface ExecutiveDivisionSummary {
  id: ExecutiveDivisionId;
  name: string;
  revenue: number;
  grossRevenue: number;
  /** Persentase kontribusi revenue divisi terhadap Total Revenue Departemen (% Room, % F&B, % Others; di luar Other Income). */
  revenueSharePct: number;
  /** Persentase kontribusi revenue divisi terhadap Total Operating Revenue resor (GL fs=7 termasuk Other Income). */
  operatingRevenueSharePct: number;
  /** Biaya langsung seluruh outlet dalam divisi. */
  directCost: number;
  /** Biaya bersama dalam divisi (mis. F&B Kitchen, F&B Service, Pool Bar dept 23, Belanja F&B Live). */
  sharedCost: number;
  /** Total biaya divisi = directCost + sharedCost. */
  totalCost: number;
  /** Profit divisi = revenue - totalCost. */
  profit: number;
  marginPct: number | null;
  outlets: ExecutiveOutletLine[];
  sharedCostItems: SharedCostLine[];
}

export interface UndistributedDeptLine {
  deptNo: number;
  id: string;
  name: string;
  amount: number;
  pctOfRevenue: number | null;
}

export interface ExecutivePnlMonthlyPoint {
  month: string;
  label: string;
  status: "closed_gl" | "gl_with_inv" | "live_provisional";
  /** True bila hari kalender bulan telah tercapai penuh (untuk tren Revenue). */
  complete: boolean;
  /** True hanya bila bulan sudah tutup buku GL penuh (`closed_gl` / `gl_with_inv`) untuk tren Profit & Cost. */
  isFinalGl: boolean;
  dataThrough: string | null;
  /** Subtotal Revenue Departemen (Room + F&B + Others, GL fs=7 di luar dept 80). */
  departmentalRevenue: number;
  /** Total Operating Revenue sesuai P&L VHP (GL fs=7 = departmentalRevenue + otherIncome). */
  operatingRevenue: number;
  roomRevenue: number;
  fnbRevenue: number;
  othersRevenue: number;
  cogs: number;
  /** HPP umum/non-divisional (mis. fs=8 dept 80) di luar 3 divisi operasional agar Room + F&B + Others + HPP Umum + Overhead = Semua Operasional tepat Rp 0. */
  unallocatedCogs: number;
  /** Gross Profit sesuai P&L VHP (= operatingRevenue - cogs). */
  grossProfit: number;
  deptOpex: number;
  totalDeptCost: number;
  departmentalProfit: number;
  undistributedCost: number;
  gop: number;
  otherIncome: number;
  nonOperatingCost: number;
  netProfit: number;
  /** Rincian per outlet per bulan untuk filter grafik di tab Revenue, Profit, dan Cost. */
  byOutlet: Record<string, { revenue: number; cost: number; profit: number }>;
  /** Rincian per divisi per bulan. */
  byDivision: Record<ExecutiveDivisionId, { revenue: number; cost: number; profit: number }>;
}

export interface ExecutivePnlDailyPoint {
  date: string;
  revenue: number;
  otherIncome: number;
  operatingRevenue: number;
  recordedCost: number;
  fnbLivePurchase: number;
  roomRevenue: number;
  fnbRevenue: number;
  othersRevenue: number;
}

export interface ExecutivePnlPeriodTotals {
  /** Subtotal Revenue Departemen (Room + F&B + Others, GL fs=7 di luar Other Income dept 80). */
  departmentalRevenue: number;
  /** Total Operating Revenue sesuai P&L VHP (GL fs=7 = departmentalRevenue + otherIncome). */
  operatingRevenue: number;
  grossOperatingRevenue: number;
  cogs: number;
  /** HPP umum/non-divisional (mis. fs=8 dept 80) di luar 3 divisi operasional. */
  unallocatedCogs: number;
  /** Gross Profit sesuai P&L VHP (= operatingRevenue - cogs). */
  grossProfit: number;
  deptOpex: number;
  totalDeptCost: number;
  departmentalProfit: number;
  departmentalMarginPct: number | null;
  /** Total Departmental Profit standar USALI (= operatingRevenue - totalDeptCost = departmentalProfit + otherIncome), tepat Rp 0 ke GOP setelah Overhead. */
  totalDepartmentalProfitUsali: number;
  undistributedCost: number;
  totalOperatingCost: number;
  /** GOP sesuai P&L VHP (= grossProfit - deptOpex - undistributedCost = operatingRevenue - totalOperatingCost). */
  gop: number;
  gopMarginPct: number | null;
  otherIncome: number;
  otherIncomeSharePct: number | null;
  nonOperatingCost: number;
  /** Net Profit sesuai P&L VHP (= gop - nonOperatingCost). */
  netProfit: number;
  netMarginPct: number | null;
}

export interface ExecutivePnlReconciliationBridge {
  glDepartmentalRevenue: number;
  glOtherIncome: number;
  glOperatingRevenue: number;
  glCogs: number;
  glGrossProfit: number;
  glDeptOpex: number;
  glUndistributedCost: number;
  glGop: number;
  glNonOperatingCost: number;
  glNetProfit: number;
  provisionalPreGlRevenue: number;
  provisionalStockOutCogs: number;
  provisionalStockOutDeptOpex: number;
  provisionalStockOutUndist: number;
  provisionalStockOutNonOp: number;
  provisionalFnbLivePurchase: number;
  totalProvisionalCost: number;
}

export interface ExecutivePnlViewSnapshot {
  totals: ExecutivePnlPeriodTotals;
  previous: {
    start: string;
    end: string;
    departmentalRevenue: number;
    otherIncome: number;
    operatingRevenue: number;
    cogs: number;
    deptOpex: number;
    undistributedCost: number;
    totalOperatingCost: number;
    departmentalProfit: number;
    gop: number;
    nonOperatingCost: number;
    netProfit: number;
    byDivision: Record<ExecutiveDivisionId, { revenue: number; cost: number; profit: number }>;
    byOutlet: Record<string, { revenue: number; cost: number; profit: number }>;
  } | null;
  divisions: ExecutiveDivisionSummary[];
  undistributed: UndistributedDeptLine[];
  monthlySeries: ExecutivePnlMonthlyPoint[];
  dailySeries: ExecutivePnlDailyPoint[];
  costBreakdownRows: {
    id: string;
    division: string;
    divisionId: ExecutiveDivisionId | "undistributed" | "non_operating";
    outletOrDept: string;
    category: "COGS / HPP" | "Biaya Operasional" | "Overhead Resor" | "Non-Operasional & Penyusutan";
    amount: number;
    pctOfRevenue: number | null;
    sourceTag: "Final GL" | "Jurnal GL" | "Stock-Out Live" | "Belanja F&B Live";
    note: string | null;
  }[];
}

export interface ExecutivePnlPayload {
  period: {
    start: string;
    end: string;
    days: number;
    mode: PnlDataMode;
    statusLabel: string;
    accountingCloseDate: string | null;
    inventoryGlDate: string | null;
    latestDataDate: string | null;
    hasPnlTableData: boolean;
  };
  totals: ExecutivePnlPeriodTotals;
  previous: ExecutivePnlViewSnapshot["previous"];
  divisions: ExecutiveDivisionSummary[];
  undistributed: UndistributedDeptLine[];
  monthlySeries: ExecutivePnlMonthlyPoint[];
  dailySeries: ExecutivePnlDailyPoint[];
  costBreakdownRows: ExecutivePnlViewSnapshot["costBreakdownRows"];
  /** True bila periode aktif memiliki tambahan biaya provisi pra-jurnal (stock-out live atau belanja F&B live). */
  hasProvisionalAdjustments: boolean;
  /** Jembatan rekonsiliasi tepat Rp 0 antara Buku Besar VHP (GL Aktual) dan Estimasi Operasional Live. */
  reconciliationBridge: ExecutivePnlReconciliationBridge;
  /** Snapshot murni Buku Besar VHP (GL saja tanpa provisi pra-jurnal) untuk verifikasi 1-klik terhadap laporan P&L VHP. */
  glView: ExecutivePnlViewSnapshot | null;
  transparencyNotes: string[];
}

export interface BuildExecutivePnlInput {
  start: string;
  end: string;
  prevStart: string;
  prevEnd: string;
  pnlEntries: PnlEntryRow[];
  monthStatuses: PnlMonthStatusRow[];
  /** Revenue live harian (untuk rentang aktif, periode lalu, dan bulan terbuka). */
  dailyRevenue: LiveOutletRevenueRow[];
  /** Revenue bulanan per outlet (untuk memecah `dept=23` & `dept=24` pada bulan tutup buku Jan–Okt dan mengisi bulan tanpa closed_gl). */
  monthlyOutletRevenue: LiveOutletRevenueRow[];
  /** Belanja F&B harian (Food & Beverage) dari `weekly_purchase_lines` untuk bulan yang belum ada jurnal HPP `JV- INV`. */
  dailyFnbPurchases: LiveFnbPurchaseRow[];
  /** Apakah tabel `vhp_pnl_entries` sudah tersinkron. */
  hasPnlTableData: boolean;
}

const MONTHS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

export const WATERSPORT_DESC_RE =
  /\b(watersport|water\s*sport|banana\s*boat|donat\s*boat|boat\s*mo+r+ing|jetski|jet\s*ski|snork(?:el|ling)?|canoe|kayak)\b/i;

export function isWatersportItem(description: string | null | undefined): boolean {
  return WATERSPORT_DESC_RE.test(String(description ?? ""));
}

/** Menormalkan nama outlet VHP (dari weekly_outlet_metrics / weekly_sales_lines) ke ID outlet P&L kanonis. */
export function canonicalPnlOutletId(rawOutlet: string, description?: string | null): string | null {
  const norm = rawOutlet.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!norm) return null;
  if (norm === "front office" || norm === "room" || norm === "fo") return "room";
  if (norm.includes("bistro")) return "dbistro";
  if (norm === "dragon beach club" || norm === "dbc") return "dragon_beach_club";
  if (norm.includes("sunset")) return "sunset_grill";
  if (norm === "d bar karaoke" || norm === "d bar & karaoke" || norm === "dbar karaoke" || norm === "karaoke") {
    return "dbar_karaoke";
  }
  if (norm.includes("banquet")) return "banquet";
  if (norm.includes("room service")) return "room_service";
  if (norm.includes("spa")) return "spa";
  if (norm === "watersport" || norm === "water sport") return "watersport";
  if (norm.includes("souvenir") || norm.includes("sport") || norm.endsWith(" sr") || norm === "sr") {
    return description && isWatersportItem(description) ? "watersport" : "sport_recreation";
  }
  if (norm.includes("laundry") || norm.includes("telephone")) return "laundry";
  return null;
}

interface OutletSpec {
  id: string;
  name: string;
  division: ExecutiveDivisionId;
  addedBeyondSketch: boolean;
  splitOutsideVhp: boolean;
  hasPooledCostInVhp: boolean;
}

export const EXECUTIVE_OUTLET_SPECS: readonly OutletSpec[] = [
  { id: "room", name: "Room (Front Office & HK)", division: "room", addedBeyondSketch: false, splitOutsideVhp: false, hasPooledCostInVhp: false },
  { id: "dbistro", name: "d'Bistro", division: "fnb", addedBeyondSketch: false, splitOutsideVhp: false, hasPooledCostInVhp: true },
  { id: "dragon_beach_club", name: "Dragon Beach Club", division: "fnb", addedBeyondSketch: false, splitOutsideVhp: true, hasPooledCostInVhp: true },
  { id: "sunset_grill", name: "Sunset Grill", division: "fnb", addedBeyondSketch: false, splitOutsideVhp: false, hasPooledCostInVhp: true },
  { id: "dbar_karaoke", name: "d'Bar & Karaoke", division: "fnb", addedBeyondSketch: true, splitOutsideVhp: true, hasPooledCostInVhp: true },
  { id: "banquet", name: "Banquet", division: "fnb", addedBeyondSketch: true, splitOutsideVhp: false, hasPooledCostInVhp: true },
  { id: "room_service", name: "Room Service", division: "fnb", addedBeyondSketch: true, splitOutsideVhp: false, hasPooledCostInVhp: true },
  { id: "spa", name: "d'Spa", division: "others", addedBeyondSketch: false, splitOutsideVhp: false, hasPooledCostInVhp: false },
  { id: "watersport", name: "Watersport", division: "others", addedBeyondSketch: false, splitOutsideVhp: true, hasPooledCostInVhp: false },
  { id: "sport_recreation", name: "Sport, Recreation & Souvenir", division: "others", addedBeyondSketch: true, splitOutsideVhp: true, hasPooledCostInVhp: false },
  { id: "laundry", name: "Laundry & Lainnya", division: "others", addedBeyondSketch: true, splitOutsideVhp: false, hasPooledCostInVhp: false },
];

const UNDISTRIBUTED_SPECS: readonly { deptNo: number; id: string; name: string }[] = [
  { deptNo: 65, id: "ag", name: "Admin & General (A&G)" },
  { deptNo: 70, id: "hrd", name: "Human Resources (HRD)" },
  { deptNo: 73, id: "sm", name: "Sales & Marketing (S&M)" },
  { deptNo: 74, id: "eng", name: "Engineering / POMEC" },
];

const DIVISION_NAMES: Record<ExecutiveDivisionId, string> = {
  room: "Room",
  fnb: "F&B",
  others: "Others",
};

const round2 = (v: number) => {
  const r = Math.round((v + Number.EPSILON) * 100) / 100;
  return r === 0 ? 0 : r;
};
const pct = (num: number, den: number): number | null => (den > 0 ? round2((num / den) * 100) : null);

function monthLabel(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return `${MONTHS_ID[m - 1] ?? ym.slice(5, 7)} ${ym.slice(2, 4)}`;
}

function monthEndIso(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(d).padStart(2, "0")}`;
}

function listMonthsBetween(start: string, end: string): string[] {
  const out: string[] = [];
  let cur = start.slice(0, 7);
  const last = end.slice(0, 7);
  while (cur <= last) {
    out.push(cur);
    const y = Number(cur.slice(0, 4));
    const m = Number(cur.slice(5, 7));
    cur = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
}

function isFullSingleMonth(start: string, end: string): boolean {
  const ym = start.slice(0, 7);
  return end.slice(0, 7) === ym && start === `${ym}-01` && end === monthEndIso(ym);
}

/**
 * Jendela 12 bulan bergulir (rolling 12 months) yang berakhir di bulan tanggal `endDate`
 * (mis. `2027-01-05` -> `2026-02` s.d. `2027-01`; `2026-12-31` -> `2026-01` s.d. `2026-12`).
 * Dipakai khusus untuk grafik tren bulanan Direksi tanpa mencampur angka YTD antar tahun fiskal.
 */
export function rolling12MonthWindow(endDate: string): {
  startMonth: string;
  endMonth: string;
  startDate: string;
  endDate: string;
} {
  const endMonth = endDate.slice(0, 7);
  const y = Number(endMonth.slice(0, 4));
  const m = Number(endMonth.slice(5, 7));
  const startDt = new Date(Date.UTC(y, m - 1 - 11, 1));
  const startMonth = `${startDt.getUTCFullYear()}-${String(startDt.getUTCMonth() + 1).padStart(2, "0")}`;
  return {
    startMonth,
    endMonth,
    startDate: `${startMonth}-01`,
    endDate: monthEndIso(endMonth),
  };
}

/**
 * Periode pembanding P&L: bila [start, end] adalah satu bulan kalender penuh (mis. 1–30 Nov atau 1–28 Feb),
 * bandingkan ke bulan kalender penuh sebelumnya (1–31 Okt atau 1–31 Jan) agar tidak memotong tanggal 31
 * dan tidak memprorata bulan tutup buku GL; selain itu ikuti tanggal sama bulan lalu (`samePeriodLastMonth`).
 */
export function previousPnlPeriod(start: string, end: string): { start: string; end: string } {
  if (isFullSingleMonth(start, end)) {
    const y = Number(start.slice(0, 4));
    const m = Number(start.slice(5, 7));
    const prevYm = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    return { start: `${prevYm}-01`, end: monthEndIso(prevYm) };
  }
  return samePeriodLastMonth(start, end);
}

function daysBetween(start: string, end: string): number {
  return Math.max(1, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1);
}

interface PeriodAccumulator {
  outletRev: Record<string, number>;
  outletGross: Record<string, number>;
  outletCogs: Record<string, number>;
  outletOpex: Record<string, number>;
  outletStoreTransfer: Record<string, number>;
  fnbKitchenCost: number;
  fnbKitchenCogs: number;
  fnbServiceCost: number;
  fnbServiceCogs: number;
  dept23SharedCogs: number;
  dept23SharedOpex: number;
  otherUnallocatedCogs: number;
  fnbLivePurchaseFood: number;
  fnbLivePurchaseBev: number;
  roomFoOpex: number;
  roomHkOpex: number;
  undistributed: Record<number, number>;
  otherIncome: number;
  nonOperatingCost: number;
  depreciationCost: number;
  usedClosedGl: boolean;
  usedClosedProrated: boolean;
  usedGlWithInv: boolean;
  usedPartialGlWithInv: boolean;
  usedLiveProvisional: boolean;
  usedStockOut: boolean;
  usedFnbLivePurchase: boolean;
  sourceTagByKey: Record<string, "Final GL" | "Jurnal GL" | "Stock-Out Live" | "Belanja F&B Live">;
}

const FNB_FOOD_BEV_COGS_ACCTS = new Set([
  "51021001",
  "51021002",
  "51021010",
  "51021011",
  "52022001",
  "52022002",
  "53023001",
  "53023002",
  "57027001",
  "57027002",
]);

function emptyAcc(): PeriodAccumulator {
  const outletRev: Record<string, number> = {};
  const outletGross: Record<string, number> = {};
  const outletCogs: Record<string, number> = {};
  const outletOpex: Record<string, number> = {};
  const outletStoreTransfer: Record<string, number> = {};
  for (const s of EXECUTIVE_OUTLET_SPECS) {
    outletRev[s.id] = 0;
    outletGross[s.id] = 0;
    outletCogs[s.id] = 0;
    outletOpex[s.id] = 0;
    outletStoreTransfer[s.id] = 0;
  }
  return {
    outletRev,
    outletGross,
    outletCogs,
    outletOpex,
    outletStoreTransfer,
    fnbKitchenCost: 0,
    fnbKitchenCogs: 0,
    fnbServiceCost: 0,
    fnbServiceCogs: 0,
    dept23SharedCogs: 0,
    dept23SharedOpex: 0,
    otherUnallocatedCogs: 0,
    fnbLivePurchaseFood: 0,
    fnbLivePurchaseBev: 0,
    roomFoOpex: 0,
    roomHkOpex: 0,
    undistributed: { 65: 0, 70: 0, 73: 0, 74: 0 },
    otherIncome: 0,
    nonOperatingCost: 0,
    depreciationCost: 0,
    usedClosedGl: false,
    usedClosedProrated: false,
    usedGlWithInv: false,
    usedPartialGlWithInv: false,
    usedLiveProvisional: false,
    usedStockOut: false,
    usedFnbLivePurchase: false,
    sourceTagByKey: {},
  };
}

/**
 * Memecah total GL departemen gabungan (mis. dept 23 = SG/DBC/d'Bar, dept 24 = Watersport/SR) secara deterministik
 * memakai bobot POS dengan sisa pembulatan dialokasikan ke kontributor terbesar agar total anak === induk GL (selisih Rp 0).
 */
function allocateExactByWeights<K extends string>(
  total: number,
  keys: readonly K[],
  weights: Record<string, number>,
  fallbackKey: K,
): Record<K, number> {
  const out = Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  if (Math.abs(total) < 0.005) return out;
  const sumW = keys.reduce((s, k) => s + Math.max(0, weights[k] ?? 0), 0);
  if (sumW <= 0) {
    out[fallbackKey] = round2(total);
    return out;
  }
  const largestKey = keys.reduce((best, k) => ((weights[k] ?? 0) > (weights[best] ?? 0) ? k : best), keys[0]);
  let allocated = 0;
  for (const k of keys) {
    if (k === largestKey) continue;
    const share = round2((total * Math.max(0, weights[k] ?? 0)) / sumW);
    out[k] = share;
    allocated += share;
  }
  out[largestKey] = round2(total - allocated);
  return out;
}

const DEPT23_OUTLET_KEYS = ["sunset_grill", "dragon_beach_club", "dbar_karaoke"] as const;
const DEPT24_OUTLET_KEYS = ["watersport", "sport_recreation"] as const;

/**
 * Menerapkan baris GL Revenue (fs_type=7) secara eksak ke setiap outlet (tanpa hitung ganda Art 190 & tanpa drift rasio),
 * sekaligus memecah dept 23 (SG/DBC/d'Bar) dan dept 24 (Watersport/SR) memakai bobot POS agar jumlahnya 100% cocok ke GL.
 */
function applyGlRevenueEntries(
  acc: PeriodAccumulator,
  entries: PnlEntryRow[],
  posWeightsNett: Record<string, number>,
  includeOtherIncomeDept80: boolean,
) {
  let glDept23Rev = 0;
  let glDept24Unattributed = 0;
  let directWatersport = 0;
  let directSportRec = 0;

  for (const e of entries) {
    if (e.fs_type !== 7) continue;
    if (e.dept_no === 11) acc.outletRev.room += e.amount;
    else if (e.dept_no === 21) acc.outletRev.dbistro += e.amount;
    else if (e.dept_no === 22) acc.outletRev.room_service += e.amount;
    else if (e.dept_no === 23) glDept23Rev += e.amount;
    else if (e.dept_no === 27) acc.outletRev.banquet += e.amount;
    else if (e.dept_no === 28) acc.outletRev.dbar_karaoke += e.amount;
    else if (e.dept_no === 26) acc.outletRev.spa += e.amount;
    else if (e.dept_no === 24 || e.dept_no === 25 || e.dept_no === 29) {
      if (e.outlet_hint === "watersport") {
        acc.outletRev.watersport += e.amount;
        directWatersport += e.amount;
      } else if (e.fibukonto === "41324901" || e.fibukonto === "41324999" || e.outlet_hint !== "sport_recreation") {
        // Akun gabungan SR Other Income/Rebate (41324901/41324999) menampung WATERSPORT + FUN GAMES sekaligus di VHP.
        glDept24Unattributed += e.amount;
      } else {
        acc.outletRev.sport_recreation += e.amount;
        directSportRec += e.amount;
      }
    } else if (e.dept_no === 50 || e.dept_no === 60) {
      acc.outletRev.laundry += e.amount;
    } else if (includeOtherIncomeDept80) {
      acc.otherIncome += e.amount;
    }
  }

  if (Math.abs(glDept23Rev) >= 0.005) {
    const split23 = allocateExactByWeights(glDept23Rev, DEPT23_OUTLET_KEYS, posWeightsNett, "dragon_beach_club");
    for (const k of DEPT23_OUTLET_KEYS) acc.outletRev[k] += split23[k];
  }

  if (Math.abs(glDept24Unattributed) >= 0.005) {
    const remWeights = {
      watersport: Math.max(0, (posWeightsNett.watersport ?? 0) - Math.max(0, directWatersport)),
      sport_recreation: Math.max(0, (posWeightsNett.sport_recreation ?? 0) - Math.max(0, directSportRec)),
    };
    const fallbackWeights =
      remWeights.watersport + remWeights.sport_recreation > 0 ? remWeights : posWeightsNett;
    const split24 = allocateExactByWeights(
      glDept24Unattributed,
      DEPT24_OUTLET_KEYS,
      fallbackWeights,
      "sport_recreation",
    );
    for (const k of DEPT24_OUTLET_KEYS) acc.outletRev[k] += split24[k];
  }
}

function addCostLine(
  acc: PeriodAccumulator,
  deptNo: number,
  fsType: 8 | 9 | 10,
  outletHint: string | null,
  amount: number,
  tag: "Final GL" | "Jurnal GL" | "Stock-Out Live",
) {
  if (Math.abs(amount) < 0.005) return;

  if (fsType === 10) {
    if (deptNo === 0) acc.depreciationCost += amount;
    else acc.nonOperatingCost += amount;
    acc.sourceTagByKey["non_op"] = tag;
    return;
  }

  // Room Division (dept 11 FO + dept 40 HK)
  if (deptNo === 11 || deptNo === 40) {
    if (fsType === 8) acc.outletCogs.room += amount;
    else acc.outletOpex.room += amount;
    if (deptNo === 11) acc.roomFoOpex += amount;
    else acc.roomHkOpex += amount;
    acc.sourceTagByKey["room"] = tag;
    return;
  }

  // F&B Direct Outlets
  if (deptNo === 21) {
    if (fsType === 8) acc.outletCogs.dbistro += amount;
    else acc.outletOpex.dbistro += amount;
    acc.sourceTagByKey["dbistro"] = tag;
    return;
  }
  if (deptNo === 22) {
    if (fsType === 8) acc.outletCogs.room_service += amount;
    else acc.outletOpex.room_service += amount;
    acc.sourceTagByKey["room_service"] = tag;
    return;
  }
  if (deptNo === 27) {
    if (fsType === 8) acc.outletCogs.banquet += amount;
    else acc.outletOpex.banquet += amount;
    acc.sourceTagByKey["banquet"] = tag;
    return;
  }
  if (deptNo === 28) {
    if (fsType === 8) acc.outletCogs.dbar_karaoke += amount;
    else acc.outletOpex.dbar_karaoke += amount;
    acc.sourceTagByKey["dbar_karaoke"] = tag;
    return;
  }
  if (deptNo === 23) {
    if (outletHint === "sunset_grill" || outletHint === "dragon_beach_club" || outletHint === "dbar_karaoke") {
      if (fsType === 8) acc.outletCogs[outletHint] += amount;
      else acc.outletOpex[outletHint] += amount;
      acc.sourceTagByKey[outletHint] = tag;
    } else {
      if (fsType === 8) acc.dept23SharedCogs += amount;
      else acc.dept23SharedOpex += amount;
      acc.sourceTagByKey["dept23_shared"] = tag;
    }
    return;
  }
  if (deptNo === 20) {
    if (fsType === 8) {
      acc.fnbServiceCogs += amount;
      acc.sourceTagByKey["fnb_service_cogs"] = tag;
    } else {
      acc.fnbServiceCost += amount;
      acc.sourceTagByKey["fnb_service"] = tag;
    }
    return;
  }
  if (deptNo === 30) {
    if (fsType === 8) {
      acc.fnbKitchenCogs += amount;
      acc.sourceTagByKey["fnb_kitchen_cogs"] = tag;
    } else {
      acc.fnbKitchenCost += amount;
      acc.sourceTagByKey["fnb_kitchen"] = tag;
    }
    return;
  }

  // Others Division
  if (deptNo === 26) {
    if (fsType === 8) acc.outletCogs.spa += amount;
    else acc.outletOpex.spa += amount;
    acc.sourceTagByKey["spa"] = tag;
    return;
  }
  if (deptNo === 24 || deptNo === 25 || deptNo === 29) {
    const target = outletHint === "watersport" ? "watersport" : "sport_recreation";
    if (fsType === 8) acc.outletCogs[target] += amount;
    else acc.outletOpex[target] += amount;
    acc.sourceTagByKey[target] = tag;
    return;
  }
  if (deptNo === 50 || deptNo === 60) {
    if (fsType === 8) acc.outletCogs.laundry += amount;
    else acc.outletOpex.laundry += amount;
    acc.sourceTagByKey["laundry"] = tag;
    return;
  }

  // Undistributed Operating Overhead (A&G, HRD, S&M, Engineering); tetap hormati fs=8 sebagai COGS
  if (deptNo === 65 || deptNo === 70 || deptNo === 73 || deptNo === 74) {
    if (fsType === 8) {
      acc.otherUnallocatedCogs += amount;
      acc.sourceTagByKey["other_cogs"] = tag;
      return;
    }
    acc.undistributed[deptNo] = (acc.undistributed[deptNo] ?? 0) + amount;
    acc.sourceTagByKey[`undist_${deptNo}`] = tag;
    return;
  }

  // Fallback lintas-departemen wajib tetap menghormati fs_type VHP (fs=8 selalu COGS, fs=9 selalu di atas GOP;
  // hanya fs=10 yang masuk Non-Operasional). Mencegah akun COA nyata seperti 59990001 (fs=8, dept=80) bocor ke Non-Op.
  if (fsType === 8) {
    acc.otherUnallocatedCogs += amount;
    acc.sourceTagByKey["other_cogs"] = tag;
  } else {
    acc.undistributed[65] = (acc.undistributed[65] ?? 0) + amount;
    acc.sourceTagByKey["undist_65"] = tag;
  }
}

const DEPT_REV_NUMBERS = new Set([11, 21, 22, 23, 24, 25, 26, 27, 28, 29, 50, 60]);

/**
 * Menghitung P&L untuk satu potongan bulan [sliceStart, sliceEnd] (bagian dari bulan `ym`).
 * Bila `includeProvisional === false`, hanya memasukkan data resmi Buku Besar VHP (Closed GL & Jurnal GL).
 */
function accumulateMonthSlice(
  acc: PeriodAccumulator,
  ym: string,
  sliceStart: string,
  sliceEnd: string,
  input: BuildExecutivePnlInput,
  statusMap: Map<string, PnlMonthStatusRow>,
  includeProvisional: boolean,
) {
  const status = statusMap.get(ym);
  const fullMonth = isFullSingleMonth(sliceStart, sliceEnd);
  const monthEntries = input.pnlEntries.filter((e) => e.period_month === ym);
  const closedEntries = monthEntries.filter((e) => e.source_kind === "closed_gl");
  const isClosedMonth = Boolean(status?.has_close_month && closedEntries.length > 0);

  if (isClosedMonth && fullMonth) {
    acc.usedClosedGl = true;

    // 1. Revenue dari Closed GL (fs=7), dengan pemecahan eksak dept=23 (SG, DBC, d'Bar) & dept=24 (Watersport, SR)
    //    memakai bobot POS bulan yang sama di luar VHP Cloud (total anak === induk GL, selisih Rp 0).
    const posMonthRows = input.monthlyOutletRevenue.filter((r) => r.date === ym);
    const posNettById: Record<string, number> = {};
    const posGrossById: Record<string, number> = {};
    for (const r of posMonthRows) {
      posNettById[r.outletId] = (posNettById[r.outletId] ?? 0) + r.nettRevenue;
      posGrossById[r.outletId] = (posGrossById[r.outletId] ?? 0) + r.grossRevenue;
    }
    for (const spec of EXECUTIVE_OUTLET_SPECS) {
      acc.outletGross[spec.id] += posGrossById[spec.id] ?? 0;
    }

    applyGlRevenueEntries(acc, closedEntries, posNettById, true);

    // 2. Biaya dari Closed GL; bila ada gl_journal untuk bulan ini (mis. Okt 2026), pisahkan biaya langsung dept=23
    //    yang bertanda SG/DBC/d'Bar dan masukkan sisanya ke pool bersama dept=23 (total 100% cocok ke GL!).
    const journalDept23Direct = {
      cogs: { sunset_grill: 0, dragon_beach_club: 0, dbar_karaoke: 0 },
      opex: { sunset_grill: 0, dragon_beach_club: 0, dbar_karaoke: 0 },
    };
    const monthJournals = monthEntries.filter((e) => e.source_kind === "gl_journal" && e.dept_no === 23);
    for (const j of monthJournals) {
      if (j.outlet_hint === "sunset_grill" || j.outlet_hint === "dragon_beach_club" || j.outlet_hint === "dbar_karaoke") {
        if (j.fs_type === 8) journalDept23Direct.cogs[j.outlet_hint] += j.amount;
        else if (j.fs_type === 9) journalDept23Direct.opex[j.outlet_hint] += j.amount;
      }
    }

    let closedDept23Cogs = 0;
    let closedDept23Opex = 0;
    for (const e of closedEntries) {
      if (e.fs_type === 7) continue;
      if (e.dept_no === 23) {
        if (e.fs_type === 8) closedDept23Cogs += e.amount;
        else if (e.fs_type === 9) closedDept23Opex += e.amount;
        else addCostLine(acc, e.dept_no, e.fs_type, e.outlet_hint, e.amount, "Final GL");
        continue;
      }
      addCostLine(acc, e.dept_no, e.fs_type, e.outlet_hint, e.amount, "Final GL");
    }

    const directCogsSum =
      journalDept23Direct.cogs.sunset_grill +
      journalDept23Direct.cogs.dragon_beach_club +
      journalDept23Direct.cogs.dbar_karaoke;
    const directOpexSum =
      journalDept23Direct.opex.sunset_grill +
      journalDept23Direct.opex.dragon_beach_club +
      journalDept23Direct.opex.dbar_karaoke;

    const applyDirectCogs = directCogsSum > 0 && directCogsSum <= closedDept23Cogs + 0.01;
    const applyDirectOpex = directOpexSum > 0 && directOpexSum <= closedDept23Opex + 0.01;
    if (applyDirectCogs) {
      for (const k of DEPT23_OUTLET_KEYS) {
        if (journalDept23Direct.cogs[k] !== 0) {
          acc.outletCogs[k] += journalDept23Direct.cogs[k];
          acc.sourceTagByKey[k] = "Final GL";
        }
      }
    }
    if (applyDirectOpex) {
      for (const k of DEPT23_OUTLET_KEYS) {
        if (journalDept23Direct.opex[k] !== 0) {
          acc.outletOpex[k] += journalDept23Direct.opex[k];
          acc.sourceTagByKey[k] = "Final GL";
        }
      }
    }
    const remDept23Cogs = applyDirectCogs ? Math.max(0, closedDept23Cogs - directCogsSum) : closedDept23Cogs;
    const remDept23Opex = applyDirectOpex ? Math.max(0, closedDept23Opex - directOpexSum) : closedDept23Opex;
    acc.dept23SharedCogs += remDept23Cogs;
    acc.dept23SharedOpex += remDept23Opex;
    if (Math.abs(remDept23Cogs) > 0.005 || Math.abs(remDept23Opex) > 0.005) {
      acc.sourceTagByKey["dept23_shared"] = "Final GL";
    }
    return;
  }

  // --- Rentang Parsial di dalam Bulan Tutup Buku GL (mis. 1–7 Okt sebagai pembanding 1–7 Nov) ---
  // Mencegah Cost = Rp 0 (Margin 100%) pada bulan yang sudah tutup buku dan tidak menyimpan jurnal harian di gl-jouhdr.
  if (isClosedMonth && !fullMonth) {
    acc.usedClosedGl = true;
    acc.usedClosedProrated = true;

    const totalMonthDays = daysBetween(`${ym}-01`, monthEndIso(ym));
    const sliceDays = daysBetween(sliceStart, sliceEnd);
    const dayRatio = sliceDays / totalMonthDays;

    const dailySliceRev = input.dailyRevenue.filter((r) => r.date >= sliceStart && r.date <= sliceEnd);
    const sliceGlRevRows = monthEntries.filter(
      (e) =>
        e.source_kind === "gl_journal" &&
        e.fs_type === 7 &&
        DEPT_REV_NUMBERS.has(e.dept_no) &&
        e.entry_date >= sliceStart &&
        e.entry_date <= sliceEnd,
    );
    const glRevDates = new Set(sliceGlRevRows.map((e) => e.entry_date));
    const glIaDeptDates = new Set(sliceGlRevRows.filter((e) => e.jtype === 1).map((e) => e.entry_date));
    const posWeightsOnGlDates: Record<string, number> = {};
    let sliceOpRev = 0;

    for (const r of dailySliceRev) {
      if (r.outletId in acc.outletGross) acc.outletGross[r.outletId] += r.grossRevenue;
      if (glRevDates.has(r.date)) {
        posWeightsOnGlDates[r.outletId] = (posWeightsOnGlDates[r.outletId] ?? 0) + r.nettRevenue;
      }
      if (!glIaDeptDates.has(r.date) && includeProvisional && r.outletId in acc.outletRev) {
        acc.outletRev[r.outletId] += r.nettRevenue;
        sliceOpRev += r.nettRevenue;
      }
    }
    if (sliceGlRevRows.length > 0) {
      applyGlRevenueEntries(acc, sliceGlRevRows, posWeightsOnGlDates, false);
      sliceOpRev += sliceGlRevRows.reduce((s, e) => s + e.amount, 0);
    } else if (dailySliceRev.length === 0 || !includeProvisional) {
      // Bulan tutup buku tanpa jurnal harian (atau mode GL murni tanpa estimasi POS):
      // prorata revenue closed_gl memakai dayRatio agar tidak menampilkan Revenue Departemen Rp 0 / rugi semu.
      const posMonthWeights: Record<string, number> = {};
      for (const r of input.monthlyOutletRevenue) {
        if (r.date === ym) {
          posMonthWeights[r.outletId] = (posMonthWeights[r.outletId] ?? 0) + r.nettRevenue;
          if (dailySliceRev.length === 0 && r.outletId in acc.outletGross) {
            acc.outletGross[r.outletId] += r.grossRevenue * dayRatio;
          }
        }
      }
      const proratedClosedDeptRev = closedEntries
        .filter((e) => e.fs_type === 7 && DEPT_REV_NUMBERS.has(e.dept_no))
        .map((e) => ({ ...e, amount: e.amount * dayRatio }));
      applyGlRevenueEntries(acc, proratedClosedDeptRev, posMonthWeights, false);
      sliceOpRev = proratedClosedDeptRev.reduce((s, e) => s + e.amount, 0);
    }

    const fullClosedRev = closedEntries
      .filter((e) => e.fs_type === 7 && DEPT_REV_NUMBERS.has(e.dept_no))
      .reduce((s, e) => s + e.amount, 0);
    const revRatio = fullClosedRev > 0 && sliceOpRev > 0 ? sliceOpRev / fullClosedRev : dayRatio;

    for (const e of closedEntries) {
      if (e.fs_type === 7) {
        if (!DEPT_REV_NUMBERS.has(e.dept_no)) acc.otherIncome += e.amount * dayRatio;
        continue;
      }
      // COGS (fs=8) mengikuti porsi revenue rentang; OpEx & Overhead (fs=9,10) mengikuti porsi hari kalender.
      const factor = e.fs_type === 8 ? revRatio : dayRatio;
      addCostLine(acc, e.dept_no, e.fs_type, e.outlet_hint, e.amount * factor, "Final GL");
    }
    return;
  }

  // --- Mode Live / Harian / Rentang Parsial pada Bulan Terbuka ---
  const sliceJournals = monthEntries.filter(
    (e) => e.source_kind === "gl_journal" && e.entry_date >= sliceStart && e.entry_date <= sliceEnd,
  );
  if (status?.status === "gl_with_inv") {
    const hasClosingEntryInSlice = sliceJournals.some((e) => e.jtype === 0 || e.jtype === 3);
    if (fullMonth || hasClosingEntryInSlice || sliceEnd >= monthEndIso(ym)) {
      acc.usedGlWithInv = true;
    } else {
      acc.usedPartialGlWithInv = true;
    }
  } else {
    acc.usedLiveProvisional = true;
  }

  const dailySliceRev = input.dailyRevenue.filter((r) => r.date >= sliceStart && r.date <= sliceEnd);

  // 1. Revenue GL-First: pada setiap tanggal yang sudah memiliki jurnal Income Audit (fs=7, dept departemen),
  //    pakai angka GL VHP eksak (nol hitung ganda Art 190 & nol drift rasio), lalu pecah dept 23 & 24 dengan bobot POS.
  //    Pada mode provisi (Operasional Live), tanggal yang belum terposting IA memakai dailyRevenue (Art 190 -> Other Income).
  //    Pada mode GL murni (includeProvisional === false), revenue HANYA berasal dari jurnal GL VHP (0 data POS pra-GL).
  const sliceGlDeptRev = sliceJournals.filter((e) => e.fs_type === 7 && DEPT_REV_NUMBERS.has(e.dept_no));
  const glRevDates = new Set(sliceGlDeptRev.map((e) => e.entry_date));
  const glIaDeptDates = new Set(sliceGlDeptRev.filter((e) => e.jtype === 1).map((e) => e.entry_date));
  const glIaDates = new Set(
    sliceJournals
      .filter((e) => e.fs_type === 7 && e.jtype === 1)
      .map((e) => e.entry_date),
  );
  const posWeightsOnGlDates: Record<string, number> = {};

  if (dailySliceRev.length > 0) {
    for (const r of dailySliceRev) {
      if (glRevDates.has(r.date)) {
        posWeightsOnGlDates[r.outletId] = (posWeightsOnGlDates[r.outletId] ?? 0) + r.nettRevenue;
      }
      if (glIaDeptDates.has(r.date)) {
        if (r.outletId in acc.outletGross) acc.outletGross[r.outletId] += r.grossRevenue;
      } else if (includeProvisional) {
        if (r.outletId in acc.outletGross) acc.outletGross[r.outletId] += r.grossRevenue;
        if (r.outletId === "fo_other_income") {
          if (!glIaDates.has(r.date)) acc.otherIncome += r.nettRevenue;
        } else if (r.outletId in acc.outletRev) {
          acc.outletRev[r.outletId] += r.nettRevenue;
        }
      }
    }
  } else if (fullMonth && sliceGlDeptRev.length === 0 && includeProvisional) {
    // Fallback bulanan dari weekly_outlet_metrics bila baris harian dan jurnal GL keduanya kosong (khusus mode live).
    for (const r of input.monthlyOutletRevenue) {
      if (r.date === ym && r.outletId in acc.outletRev) {
        acc.outletRev[r.outletId] += r.nettRevenue;
        acc.outletGross[r.outletId] += r.grossRevenue;
      }
    }
  } else if (fullMonth && sliceGlDeptRev.length > 0) {
    for (const r of input.monthlyOutletRevenue) {
      if (r.date === ym) {
        posWeightsOnGlDates[r.outletId] = (posWeightsOnGlDates[r.outletId] ?? 0) + r.nettRevenue;
        if (r.outletId in acc.outletGross) acc.outletGross[r.outletId] += r.grossRevenue;
      }
    }
  }

  if (sliceGlDeptRev.length > 0) {
    applyGlRevenueEntries(acc, sliceGlDeptRev, posWeightsOnGlDates, false);
  }

  // 2. Baris GL journal harian pada [sliceStart, sliceEnd] (Other Income non-departemen + seluruh biaya fs=8, 9, 10 termasuk FA Depr jtype=7).
  let alreadyRecordedFnbFoodBevCogs = 0;
  for (const e of sliceJournals) {
    if (e.fs_type === 7) {
      if (!DEPT_REV_NUMBERS.has(e.dept_no)) acc.otherIncome += e.amount;
      continue;
    }
    if (e.fs_type === 8 && FNB_FOOD_BEV_COGS_ACCTS.has(e.fibukonto)) {
      alreadyRecordedFnbFoodBevCogs += e.amount;
    }
    addCostLine(acc, e.dept_no, e.fs_type, e.outlet_hint, e.amount, "Jurnal GL");
  }

  // 3. Stock-Out live (stock-outlist-btn-gobl.p) HANYA jika mode provisi aktif dan OUT To GL (jtype=3) belum dibukukan bulan ini.
  const hasOutToGl = Boolean(status?.has_out_to_gl || status?.has_close_month);
  if (includeProvisional && !hasOutToGl) {
    const sliceStockOut = monthEntries.filter(
      (e) => e.source_kind === "stock_out" && e.entry_date >= sliceStart && e.entry_date <= sliceEnd,
    );
    for (const e of sliceStockOut) {
      if (e.fs_type === 7) continue;
      acc.usedStockOut = true;
      if (e.fs_type === 8 && FNB_FOOD_BEV_COGS_ACCTS.has(e.fibukonto)) {
        alreadyRecordedFnbFoodBevCogs += e.amount;
      }
      addCostLine(acc, e.dept_no, e.fs_type, e.outlet_hint, e.amount, "Stock-Out Live");
    }
  }

  // 4. Belanja Bahan F&B Live (Food + Beverage dari weekly_purchase_lines) HANYA jika mode provisi aktif dan JV- INV belum masuk.
  //    Kurangi net COGS Food/Beverage yang sudah masuk lewat stock-out/GL agar tidak terjadi hitungan ganda (jurnal balik ikut mengurangi).
  const hasJvInv = Boolean(status?.has_jv_inv || status?.has_close_month);
  if (includeProvisional && !hasJvInv) {
    let rawFood = 0;
    let rawBev = 0;
    const sliceFnbPurchases = input.dailyFnbPurchases.filter((p) => p.date >= sliceStart && p.date <= sliceEnd);
    for (const p of sliceFnbPurchases) {
      if (Math.abs(p.amount) < 0.005) continue;
      if (p.division === "Food") rawFood += p.amount;
      else rawBev += p.amount;
    }
    const rawTotal = rawFood + rawBev;
    const netAlreadyRecorded = Math.max(0, alreadyRecordedFnbFoodBevCogs);
    const netLiveTotal = Math.max(0, rawTotal - netAlreadyRecorded);
    if (netLiveTotal >= 0.005 && rawTotal > 0) {
      const scale = netLiveTotal / rawTotal;
      acc.usedFnbLivePurchase = true;
      acc.fnbLivePurchaseFood += rawFood * scale;
      acc.fnbLivePurchaseBev += rawBev * scale;
    }
  }

  // 5. Telemetri transfer gudang per outlet (hanya dalam rentang [sliceStart..sliceEnd], tidak dihitung ganda terhadap HPP).
  for (const e of monthEntries) {
    if (
      e.source_kind === "store_transfer" &&
      e.entry_date >= sliceStart &&
      e.entry_date <= sliceEnd &&
      e.outlet_hint &&
      e.outlet_hint in acc.outletStoreTransfer
    ) {
      acc.outletStoreTransfer[e.outlet_hint] += e.amount;
    }
  }
}

function summarizeAcc(acc: PeriodAccumulator) {
  const outletMap = new Map<string, ExecutiveOutletLine>();
  const departmentalRevenue = round2(EXECUTIVE_OUTLET_SPECS.reduce((s, o) => s + acc.outletRev[o.id], 0));
  const grossOperatingRevenue = round2(EXECUTIVE_OUTLET_SPECS.reduce((s, o) => s + acc.outletGross[o.id], 0));
  const otherIncome = round2(acc.otherIncome);
  // Sesuai P&L VHP (fs=7): Total Operating Revenue mencakup Revenue Departemen + Other Income (46090099).
  const operatingRevenue = round2(departmentalRevenue + otherIncome);
  const pctDenom = operatingRevenue > 0 ? operatingRevenue : departmentalRevenue;

  const divRev: Record<ExecutiveDivisionId, number> = { room: 0, fnb: 0, others: 0 };
  const divGross: Record<ExecutiveDivisionId, number> = { room: 0, fnb: 0, others: 0 };
  for (const spec of EXECUTIVE_OUTLET_SPECS) {
    divRev[spec.division] += acc.outletRev[spec.id];
    divGross[spec.division] += acc.outletGross[spec.id];
  }

  for (const spec of EXECUTIVE_OUTLET_SPECS) {
    const rev = round2(acc.outletRev[spec.id]);
    const gross = round2(acc.outletGross[spec.id]);
    const cogs = round2(acc.outletCogs[spec.id]);
    const opex = round2(acc.outletOpex[spec.id]);
    const directCost = round2(cogs + opex);
    const profit = round2(rev - directCost);
    const transfer = round2(acc.outletStoreTransfer[spec.id]);
    let costNote: string | null = null;
    if (spec.id === "room") {
      costNote = `Front Office ${formatCompactNote(acc.roomFoOpex)} · Housekeeping ${formatCompactNote(acc.roomHkOpex)}`;
    } else if (spec.id === "dragon_beach_club" || spec.id === "sunset_grill" || spec.id === "dbar_karaoke") {
      costNote = "Biaya langsung bertanda outlet; HPP & gaji tetap pool Bar (dept 23) ditampilkan pada Biaya Bersama F&B";
    } else if (spec.id === "dbistro" || spec.id === "banquet" || spec.id === "room_service") {
      costNote = "HPP langsung outlet; gaji Kitchen & F&B Service ditampilkan pada Biaya Bersama F&B";
    }

    outletMap.set(spec.id, {
      id: spec.id,
      name: spec.name,
      division: spec.division,
      revenue: rev,
      grossRevenue: gross,
      revenueSharePct: pct(rev, departmentalRevenue) ?? 0,
      operatingRevenueSharePct: pct(rev, operatingRevenue) ?? 0,
      divisionSharePct: pct(rev, divRev[spec.division]) ?? 0,
      directCost,
      cogs,
      directOpex: opex,
      profit,
      marginPct: pct(profit, rev),
      addedBeyondSketch: spec.addedBeyondSketch,
      splitOutsideVhp: spec.splitOutsideVhp,
      hasPooledCostInVhp: spec.hasPooledCostInVhp,
      storeTransferAmount: transfer,
      costNote,
    });
  }

  const fnbSharedItems: SharedCostLine[] = [];
  if (Math.abs(acc.dept23SharedCogs) >= 0.005) {
    fnbSharedItems.push({
      id: "dept23_shared_cogs",
      label: "HPP Bersama Bar · DBC · Sunset Grill (dept 23)",
      division: "fnb",
      amount: round2(acc.dept23SharedCogs),
      sourceTag: acc.sourceTagByKey["dept23_shared"] ?? (acc.usedClosedGl ? "Final GL" : "Stock-Out Live"),
      note: "VHP GL menggabungkan akun 53023xxx untuk Sunset Grill, DBC, dan d'Bar & Karaoke dalam satu cost center.",
    });
  }
  if (Math.abs(acc.dept23SharedOpex) >= 0.005) {
    fnbSharedItems.push({
      id: "dept23_shared_opex",
      label: "Biaya Operasional & Gaji Bersama Bar (dept 23)",
      division: "fnb",
      amount: round2(acc.dept23SharedOpex),
      sourceTag: acc.sourceTagByKey["dept23_shared"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Gaji tetap staf Bar dan biaya operasional dept 23 tanpa penandaan outlet khusus pada jurnal VHP.",
    });
  }
  if (Math.abs(acc.fnbKitchenCogs) >= 0.005) {
    fnbSharedItems.push({
      id: "fnb_kitchen_cogs",
      label: "HPP F&B Kitchen (dept 30)",
      division: "fnb",
      amount: round2(acc.fnbKitchenCogs),
      sourceTag: acc.sourceTagByKey["fnb_kitchen_cogs"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Beban pokok penjualan (fs=8) pada departemen F&B Kitchen bersama.",
    });
  }
  if (Math.abs(acc.fnbKitchenCost) >= 0.005) {
    fnbSharedItems.push({
      id: "fnb_kitchen",
      label: "F&B Kitchen (dept 30)",
      division: "fnb",
      amount: round2(acc.fnbKitchenCost),
      sourceTag: acc.sourceTagByKey["fnb_kitchen"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Gaji, gas, dan operasional dapur bersama untuk seluruh outlet F&B.",
    });
  }
  if (Math.abs(acc.fnbServiceCogs) >= 0.005) {
    fnbSharedItems.push({
      id: "fnb_service_cogs",
      label: "HPP F&B Service (dept 20)",
      division: "fnb",
      amount: round2(acc.fnbServiceCogs),
      sourceTag: acc.sourceTagByKey["fnb_service_cogs"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Beban pokok penjualan (fs=8) pada departemen F&B Service bersama.",
    });
  }
  if (Math.abs(acc.fnbServiceCost) >= 0.005) {
    fnbSharedItems.push({
      id: "fnb_service",
      label: "F&B Service (dept 20)",
      division: "fnb",
      amount: round2(acc.fnbServiceCost),
      sourceTag: acc.sourceTagByKey["fnb_service"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Biaya pelayanan restoran, banquet, dan room service bersama.",
    });
  }
  const fnbLiveTotal = round2(acc.fnbLivePurchaseFood + acc.fnbLivePurchaseBev);
  if (Math.abs(fnbLiveTotal) >= 0.005) {
    fnbSharedItems.push({
      id: "fnb_live_purchase",
      label: "Belanja Bahan F&B Live (pra-jurnal HPP bulanan)",
      division: "fnb",
      amount: fnbLiveTotal,
      sourceTag: "Belanja F&B Live",
      note: `Food ${formatCompactNote(acc.fnbLivePurchaseFood)} + Beverage ${formatCompactNote(acc.fnbLivePurchaseBev)} dari penerimaan harian; otomatis tergantikan saat akunting memposting jurnal HPP bulanan.`,
    });
  }

  // HPP umum/non-divisional (acc.otherUnallocatedCogs, mis. fs=8 dept 80) tidak dibebankan ke divisi Others
  // agar prinsip matching divisi Spa/Watersport/S&R/Laundry tetap bersih, namun tetap penuh di totals.cogs & costBreakdownRows.
  const buildDiv = (id: ExecutiveDivisionId): ExecutiveDivisionSummary => {
    const outlets = EXECUTIVE_OUTLET_SPECS.filter((s) => s.division === id).map((s) => outletMap.get(s.id)!);
    const sharedItems = id === "fnb" ? fnbSharedItems : [];
    const revenue = round2(divRev[id]);
    const grossRevenue = round2(divGross[id]);
    const directCost = round2(outlets.reduce((s, o) => s + o.directCost, 0));
    const sharedCost = round2(sharedItems.reduce((s, c) => s + c.amount, 0));
    const totalCost = round2(directCost + sharedCost);
    const profit = round2(revenue - totalCost);
    return {
      id,
      name: DIVISION_NAMES[id],
      revenue,
      grossRevenue,
      revenueSharePct: pct(revenue, departmentalRevenue) ?? 0,
      operatingRevenueSharePct: pct(revenue, operatingRevenue) ?? 0,
      directCost,
      sharedCost,
      totalCost,
      profit,
      marginPct: pct(profit, revenue),
      outlets,
      sharedCostItems: sharedItems,
    };
  };

  const divisions: ExecutiveDivisionSummary[] = [buildDiv("room"), buildDiv("fnb"), buildDiv("others")];

  const undistributed: UndistributedDeptLine[] = UNDISTRIBUTED_SPECS.map((u) => {
    const amt = round2(acc.undistributed[u.deptNo] ?? 0);
    return {
      deptNo: u.deptNo,
      id: u.id,
      name: u.name,
      amount: amt,
      pctOfRevenue: pct(amt, pctDenom),
    };
  });

  const cogs = round2(
    EXECUTIVE_OUTLET_SPECS.reduce((s, o) => s + acc.outletCogs[o.id], 0) +
      acc.dept23SharedCogs +
      acc.fnbKitchenCogs +
      acc.fnbServiceCogs +
      acc.otherUnallocatedCogs +
      fnbLiveTotal,
  );
  const deptOpex = round2(
    EXECUTIVE_OUTLET_SPECS.reduce((s, o) => s + acc.outletOpex[o.id], 0) +
      acc.dept23SharedOpex +
      acc.fnbKitchenCost +
      acc.fnbServiceCost,
  );
  const totalDeptCost = round2(cogs + deptOpex);
  const departmentalProfit = round2(departmentalRevenue - totalDeptCost);
  const totalDepartmentalProfitUsali = round2(operatingRevenue - totalDeptCost);
  const undistributedCost = round2(undistributed.reduce((s, u) => s + u.amount, 0));
  const totalOperatingCost = round2(totalDeptCost + undistributedCost);
  const grossProfit = round2(operatingRevenue - cogs);
  // Sesuai P&L VHP (Page 163): GOP = Gross Profit - (Dept OpEx + Undistributed Overhead) = Operating Revenue - Total Operating Cost.
  const gop = round2(grossProfit - deptOpex - undistributedCost);
  const nonOperatingCost = round2(acc.nonOperatingCost + acc.depreciationCost);
  const netProfit = round2(gop - nonOperatingCost);

  const totals: ExecutivePnlPeriodTotals = {
    departmentalRevenue,
    operatingRevenue,
    grossOperatingRevenue,
    cogs,
    unallocatedCogs: round2(acc.otherUnallocatedCogs),
    grossProfit,
    deptOpex,
    totalDeptCost,
    departmentalProfit,
    departmentalMarginPct: pct(departmentalProfit, departmentalRevenue),
    totalDepartmentalProfitUsali,
    undistributedCost,
    totalOperatingCost,
    gop,
    gopMarginPct: pct(gop, operatingRevenue),
    otherIncome,
    otherIncomeSharePct: pct(otherIncome, operatingRevenue),
    nonOperatingCost,
    netProfit,
    netMarginPct: pct(netProfit, operatingRevenue),
  };

  const costBreakdownRows: ExecutivePnlPayload["costBreakdownRows"] = [];
  for (const div of divisions) {
    for (const o of div.outlets) {
      const srcTag = acc.sourceTagByKey[o.id] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL");
      if (Math.abs(o.cogs) >= 0.005) {
        costBreakdownRows.push({
          id: `${o.id}_cogs`,
          division: div.name,
          divisionId: div.id,
          outletOrDept: o.name,
          category: "COGS / HPP",
          amount: o.cogs,
          pctOfRevenue: pct(o.cogs, pctDenom),
          sourceTag: srcTag,
          note: o.costNote,
        });
      }
      if (Math.abs(o.directOpex) >= 0.005) {
        costBreakdownRows.push({
          id: `${o.id}_opex`,
          division: div.name,
          divisionId: div.id,
          outletOrDept: o.name,
          category: "Biaya Operasional",
          amount: o.directOpex,
          pctOfRevenue: pct(o.directOpex, pctDenom),
          sourceTag: srcTag,
          note: o.costNote,
        });
      }
    }
    for (const sh of div.sharedCostItems) {
      costBreakdownRows.push({
        id: sh.id,
        division: div.name,
        divisionId: div.id,
        outletOrDept: sh.label,
        category: sh.id.includes("cogs") || sh.id === "fnb_live_purchase" ? "COGS / HPP" : "Biaya Operasional",
        amount: sh.amount,
        pctOfRevenue: pct(sh.amount, pctDenom),
        sourceTag: sh.sourceTag,
        note: sh.note,
      });
    }
  }
  if (Math.abs(acc.otherUnallocatedCogs) >= 0.005) {
    costBreakdownRows.push({
      id: "other_unallocated_cogs",
      division: "Umum / Lainnya",
      divisionId: "undistributed",
      outletOrDept: "HPP Lainnya (dept 80 / umum)",
      category: "COGS / HPP",
      amount: round2(acc.otherUnallocatedCogs),
      pctOfRevenue: pct(acc.otherUnallocatedCogs, pctDenom),
      sourceTag: acc.sourceTagByKey["other_cogs"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Beban pokok penjualan (fs=8) di luar 3 divisi operasional (mis. akun 59990001 dept 80) dihitung penuh dalam COGS sesuai GL VHP tanpa mengurangi margin divisi Others.",
    });
  }
  for (const u of undistributed) {
    if (Math.abs(u.amount) < 0.005) continue;
    costBreakdownRows.push({
      id: `undist_${u.deptNo}`,
      division: "Overhead Resor",
      divisionId: "undistributed",
      outletOrDept: u.name,
      category: "Overhead Resor",
      amount: u.amount,
      pctOfRevenue: u.pctOfRevenue,
      sourceTag: acc.sourceTagByKey[`undist_${u.deptNo}`] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Biaya overhead resor tidak terdistribusi ke outlet (USALI).",
    });
  }
  if (Math.abs(acc.depreciationCost) >= 0.005) {
    costBreakdownRows.push({
      id: "nonop_depr",
      division: "Non-Operasional",
      divisionId: "non_operating",
      outletOrDept: "Penyusutan Aset Tetap (dept 0)",
      category: "Non-Operasional & Penyusutan",
      amount: round2(acc.depreciationCost),
      pctOfRevenue: pct(acc.depreciationCost, pctDenom),
      sourceTag: acc.sourceTagByKey["non_op"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Beban penyusutan bangunan & peralatan hotel.",
    });
  }
  if (Math.abs(acc.nonOperatingCost) >= 0.005) {
    costBreakdownRows.push({
      id: "nonop_other",
      division: "Non-Operasional",
      divisionId: "non_operating",
      outletOrDept: "Asuransi, Bunga Pinjaman & Pajak (dept 80)",
      category: "Non-Operasional & Penyusutan",
      amount: round2(acc.nonOperatingCost),
      pctOfRevenue: pct(acc.nonOperatingCost, pctDenom),
      sourceTag: acc.sourceTagByKey["non_op"] ?? (acc.usedClosedGl ? "Final GL" : "Jurnal GL"),
      note: "Beban non-operasional (asuransi, bunga pinjaman, dan pajak).",
    });
  }
  costBreakdownRows.sort((a, b) => b.amount - a.amount);

  return { divisions, undistributed, totals, costBreakdownRows };
}

function formatCompactNote(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}Rp ${(abs / 1_000_000_000).toFixed(2).replace(".", ",")} M`;
  if (abs >= 1_000_000) return `${sign}Rp ${(abs / 1_000_000).toFixed(1).replace(".", ",")} jt`;
  return `${sign}Rp ${Math.round(abs).toLocaleString("id-ID")}`;
}

function evaluateRange(
  start: string,
  end: string,
  input: BuildExecutivePnlInput,
  statusMap: Map<string, PnlMonthStatusRow>,
  includeProvisional = true,
) {
  const acc = emptyAcc();
  const months = listMonthsBetween(start, end);
  for (const ym of months) {
    const mStart = `${ym}-01`;
    const mEnd = monthEndIso(ym);
    const sliceStart = start > mStart ? start : mStart;
    const sliceEnd = end < mEnd ? end : mEnd;
    if (sliceStart <= sliceEnd) {
      accumulateMonthSlice(acc, ym, sliceStart, sliceEnd, input, statusMap, includeProvisional);
    }
  }
  return { acc, ...summarizeAcc(acc) };
}

function buildMonthlySeries(
  sortedMonths: string[],
  input: BuildExecutivePnlInput,
  statusMap: Map<string, PnlMonthStatusRow>,
  latestDailyByMonth: Map<string, string>,
  includeProvisional: boolean,
): ExecutivePnlMonthlyPoint[] {
  return sortedMonths.map((ym) => {
    const mStart = `${ym}-01`;
    const mEnd = monthEndIso(ym);
    const ms = statusMap.get(ym);
    const evaluated = evaluateRange(mStart, mEnd, input, statusMap, includeProvisional);
    const byOutlet: Record<string, { revenue: number; cost: number; profit: number }> = {};
    const byDivision = {} as Record<ExecutiveDivisionId, { revenue: number; cost: number; profit: number }>;
    for (const d of evaluated.divisions) {
      byDivision[d.id] = { revenue: d.revenue, cost: d.totalCost, profit: d.profit };
      for (const o of d.outlets) {
        byOutlet[o.id] = { revenue: o.revenue, cost: o.directCost, profit: o.profit };
      }
    }
    const status = ms?.status ?? (evaluated.acc.usedClosedGl ? "closed_gl" : "live_provisional");
    const monthDailyMax = latestDailyByMonth.get(ym) ?? null;
    const lastDayInMonth =
      ms?.data_through && ms.data_through.startsWith(ym)
        ? ms.data_through
        : monthDailyMax ?? mEnd;
    const complete = status === "closed_gl" || lastDayInMonth >= mEnd;
    const isFinalGl = status === "closed_gl" || status === "gl_with_inv";
    return {
      month: ym,
      label: monthLabel(ym),
      status,
      complete,
      isFinalGl,
      dataThrough: lastDayInMonth,
      departmentalRevenue: evaluated.totals.departmentalRevenue,
      operatingRevenue: evaluated.totals.operatingRevenue,
      roomRevenue: byDivision.room.revenue,
      fnbRevenue: byDivision.fnb.revenue,
      othersRevenue: byDivision.others.revenue,
      cogs: evaluated.totals.cogs,
      unallocatedCogs: evaluated.totals.unallocatedCogs,
      grossProfit: evaluated.totals.grossProfit,
      deptOpex: evaluated.totals.deptOpex,
      totalDeptCost: evaluated.totals.totalDeptCost,
      departmentalProfit: evaluated.totals.departmentalProfit,
      undistributedCost: evaluated.totals.undistributedCost,
      gop: evaluated.totals.gop,
      otherIncome: evaluated.totals.otherIncome,
      nonOperatingCost: evaluated.totals.nonOperatingCost,
      netProfit: evaluated.totals.netProfit,
      byOutlet,
      byDivision,
    };
  });
}

function buildPreviousSummary(
  prevStart: string,
  prevEnd: string,
  prevEval: ReturnType<typeof evaluateRange>,
): ExecutivePnlViewSnapshot["previous"] {
  const hasPrev =
    Math.abs(prevEval.totals.operatingRevenue) > 0 ||
    Math.abs(prevEval.totals.totalOperatingCost) > 0 ||
    Math.abs(prevEval.totals.nonOperatingCost) > 0;
  if (!hasPrev) return null;
  return {
    start: prevStart,
    end: prevEnd,
    departmentalRevenue: prevEval.totals.departmentalRevenue,
    otherIncome: prevEval.totals.otherIncome,
    operatingRevenue: prevEval.totals.operatingRevenue,
    cogs: prevEval.totals.cogs,
    deptOpex: prevEval.totals.deptOpex,
    undistributedCost: prevEval.totals.undistributedCost,
    totalOperatingCost: prevEval.totals.totalOperatingCost,
    departmentalProfit: prevEval.totals.departmentalProfit,
    gop: prevEval.totals.gop,
    nonOperatingCost: prevEval.totals.nonOperatingCost,
    netProfit: prevEval.totals.netProfit,
    byDivision: Object.fromEntries(
      prevEval.divisions.map((d) => [d.id, { revenue: d.revenue, cost: d.totalCost, profit: d.profit }]),
    ) as Record<ExecutiveDivisionId, { revenue: number; cost: number; profit: number }>,
    byOutlet: Object.fromEntries(
      prevEval.divisions.flatMap((d) => d.outlets.map((o) => [o.id, { revenue: o.revenue, cost: o.directCost, profit: o.profit }])),
    ),
  };
}

function buildDailySeries(
  input: BuildExecutivePnlInput,
  statusMap: Map<string, PnlMonthStatusRow>,
  includeProvisional: boolean,
  provisionalFnbLivePurchase: number,
): ExecutivePnlDailyPoint[] {
  const dailyMap = new Map<string, ExecutivePnlDailyPoint>();
  const ensureDay = (dt: string) => {
    let cur = dailyMap.get(dt);
    if (!cur) {
      cur = {
        date: dt,
        revenue: 0,
        otherIncome: 0,
        operatingRevenue: 0,
        recordedCost: 0,
        fnbLivePurchase: 0,
        roomRevenue: 0,
        fnbRevenue: 0,
        othersRevenue: 0,
      };
      dailyMap.set(dt, cur);
    }
    return cur;
  };
  const glDailyAllRevEntries = input.pnlEntries.filter(
    (e) => e.source_kind === "gl_journal" && e.fs_type === 7 && e.entry_date >= input.start && e.entry_date <= input.end,
  );
  const glDailyRevEntries = glDailyAllRevEntries.filter((e) => DEPT_REV_NUMBERS.has(e.dept_no));
  const glDailyOtherIncEntries = glDailyAllRevEntries.filter((e) => !DEPT_REV_NUMBERS.has(e.dept_no));
  const glDailyIaDeptDates = new Set(
    glDailyRevEntries.filter((e) => e.jtype === 1).map((e) => e.entry_date),
  );
  const glDailyIaAllDates = new Set(
    glDailyAllRevEntries.filter((e) => e.jtype === 1).map((e) => e.entry_date),
  );
  for (const e of glDailyRevEntries) {
    const d = ensureDay(e.entry_date);
    d.revenue += e.amount;
    if (e.dept_no === 11) d.roomRevenue += e.amount;
    else if (e.dept_no === 21 || e.dept_no === 22 || e.dept_no === 23 || e.dept_no === 27 || e.dept_no === 28) {
      d.fnbRevenue += e.amount;
    } else {
      d.othersRevenue += e.amount;
    }
  }
  for (const e of glDailyOtherIncEntries) {
    ensureDay(e.entry_date).otherIncome += e.amount;
  }
  if (includeProvisional) {
    for (const r of input.dailyRevenue) {
      if (r.date < input.start || r.date > input.end) continue;
      if (r.outletId === "fo_other_income") {
        if (!glDailyIaAllDates.has(r.date)) {
          ensureDay(r.date).otherIncome += r.nettRevenue;
        }
        continue;
      }
      if (glDailyIaDeptDates.has(r.date)) continue;
      const d = ensureDay(r.date);
      d.revenue += r.nettRevenue;
      const spec = EXECUTIVE_OUTLET_SPECS.find((s) => s.id === r.outletId);
      if (spec?.division === "room") d.roomRevenue += r.nettRevenue;
      else if (spec?.division === "fnb") d.fnbRevenue += r.nettRevenue;
      else if (spec?.division === "others") d.othersRevenue += r.nettRevenue;
    }
  }
  for (const e of input.pnlEntries) {
    if (e.entry_date < input.start || e.entry_date > input.end || e.fs_type === 7 || e.fs_type === 10) continue;
    if (e.source_kind === "gl_journal") {
      ensureDay(e.entry_date).recordedCost += e.amount;
    } else if (includeProvisional && e.source_kind === "stock_out") {
      const ms = statusMap.get(e.period_month);
      if (ms?.has_out_to_gl || ms?.has_close_month) continue;
      ensureDay(e.entry_date).recordedCost += e.amount;
    }
  }
  if (includeProvisional) {
    const rawDailyFnbTotal = input.dailyFnbPurchases
      .filter((p) => {
        if (p.date < input.start || p.date > input.end) return false;
        const ms = statusMap.get(p.date.slice(0, 7));
        return !(ms?.has_jv_inv || ms?.has_close_month);
      })
      .reduce((s, p) => s + p.amount, 0);
    const dailyFnbScale =
      rawDailyFnbTotal > 0 && provisionalFnbLivePurchase >= 0 ? provisionalFnbLivePurchase / rawDailyFnbTotal : 0;
    for (const p of input.dailyFnbPurchases) {
      if (p.date < input.start || p.date > input.end) continue;
      const ms = statusMap.get(p.date.slice(0, 7));
      if (ms?.has_jv_inv || ms?.has_close_month) continue;
      ensureDay(p.date).fnbLivePurchase += p.amount * dailyFnbScale;
    }
  }
  return [...dailyMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      ...d,
      revenue: round2(d.revenue),
      otherIncome: round2(d.otherIncome),
      operatingRevenue: round2(d.revenue + d.otherIncome),
      recordedCost: round2(d.recordedCost),
      fnbLivePurchase: round2(d.fnbLivePurchase),
      roomRevenue: round2(d.roomRevenue),
      fnbRevenue: round2(d.fnbRevenue),
      othersRevenue: round2(d.othersRevenue),
    }));
}

export function buildExecutivePnl(input: BuildExecutivePnlInput): ExecutivePnlPayload {
  const statusMap = new Map<string, PnlMonthStatusRow>();
  for (const ms of input.monthStatuses) {
    statusMap.set(ms.period_month, ms);
  }

  const current = evaluateRange(input.start, input.end, input, statusMap, true);
  const prevEval = evaluateRange(input.prevStart, input.prevEnd, input, statusMap, true);
  const glCurrent = evaluateRange(input.start, input.end, input, statusMap, false);
  const glPrevEval = evaluateRange(input.prevStart, input.prevEnd, input, statusMap, false);

  // Bangun seri 12 bulan bergulir (rolling 12 months) sampai bulan aktif agar Januari tidak menyusut
  // menjadi 1 batang, sambil tetap menjaga angka periode/YTD `totals` murni di [input.start, input.end].
  const rolling = rolling12MonthWindow(input.end);
  const inRolling = (ym: string) => ym >= rolling.startMonth && ym <= rolling.endMonth;
  const seenMonths = new Set<string>();
  for (const ms of input.monthStatuses) {
    if (inRolling(ms.period_month)) seenMonths.add(ms.period_month);
  }
  for (const e of input.pnlEntries) {
    if (inRolling(e.period_month)) seenMonths.add(e.period_month);
  }
  for (const r of input.monthlyOutletRevenue) {
    const ym = r.date.slice(0, 7);
    if (inRolling(ym)) seenMonths.add(ym);
  }
  const latestDailyByMonth = new Map<string, string>();
  let latestDailyDate: string | null = null;
  for (const r of input.dailyRevenue) {
    const ym = r.date.slice(0, 7);
    if (inRolling(ym)) seenMonths.add(ym);
    const prevMax = latestDailyByMonth.get(ym);
    if (!prevMax || r.date > prevMax) latestDailyByMonth.set(ym, r.date);
    if (latestDailyDate === null || r.date > latestDailyDate) latestDailyDate = r.date;
  }
  seenMonths.add(rolling.endMonth);

  const sortedMonths = [...seenMonths].sort();

  const monthlySeries = buildMonthlySeries(sortedMonths, input, statusMap, latestDailyByMonth, true);

  // Hitung jembatan rekonsiliasi secara langsung dari selisih Live - GL agar seluruh identitas tie-out selalu tepat Rp 0.
  const provisionalPreGlRevenue = round2(current.totals.operatingRevenue - glCurrent.totals.operatingRevenue);
  const provisionalFnbLivePurchase = round2(current.acc.fnbLivePurchaseFood + current.acc.fnbLivePurchaseBev);
  const provisionalStockOutCogs = round2(current.totals.cogs - glCurrent.totals.cogs - provisionalFnbLivePurchase);
  const provisionalStockOutDeptOpex = round2(current.totals.deptOpex - glCurrent.totals.deptOpex);
  const provisionalStockOutUndist = round2(current.totals.undistributedCost - glCurrent.totals.undistributedCost);
  const provisionalStockOutNonOp = round2(current.totals.nonOperatingCost - glCurrent.totals.nonOperatingCost);
  const totalProvisionalCost = round2(
    provisionalStockOutCogs +
      provisionalStockOutDeptOpex +
      provisionalStockOutUndist +
      provisionalStockOutNonOp +
      provisionalFnbLivePurchase,
  );
  const hasProvisionalAdjustments =
    Math.abs(totalProvisionalCost) >= 0.005 || Math.abs(provisionalPreGlRevenue) >= 0.005;

  const reconciliationBridge: ExecutivePnlReconciliationBridge = {
    glDepartmentalRevenue: glCurrent.totals.departmentalRevenue,
    glOtherIncome: glCurrent.totals.otherIncome,
    glOperatingRevenue: glCurrent.totals.operatingRevenue,
    glCogs: glCurrent.totals.cogs,
    glGrossProfit: glCurrent.totals.grossProfit,
    glDeptOpex: glCurrent.totals.deptOpex,
    glUndistributedCost: glCurrent.totals.undistributedCost,
    glGop: glCurrent.totals.gop,
    glNonOperatingCost: glCurrent.totals.nonOperatingCost,
    glNetProfit: glCurrent.totals.netProfit,
    provisionalPreGlRevenue,
    provisionalStockOutCogs,
    provisionalStockOutDeptOpex,
    provisionalStockOutUndist,
    provisionalStockOutNonOp,
    provisionalFnbLivePurchase,
    totalProvisionalCost,
  };

  const dailySeries = buildDailySeries(input, statusMap, true, provisionalFnbLivePurchase);
  const anyUnclosedMonth = sortedMonths.some((ym) => !statusMap.get(ym)?.has_close_month);
  const glView: ExecutivePnlViewSnapshot | null =
    hasProvisionalAdjustments || anyUnclosedMonth
      ? {
          totals: glCurrent.totals,
          previous: buildPreviousSummary(input.prevStart, input.prevEnd, glPrevEval),
          divisions: glCurrent.divisions,
          undistributed: glCurrent.undistributed,
          monthlySeries: buildMonthlySeries(sortedMonths, input, statusMap, latestDailyByMonth, false),
          dailySeries: buildDailySeries(input, statusMap, false, 0),
          costBreakdownRows: glCurrent.costBreakdownRows,
        }
      : null;

  // Tentukan mode & label status periode aktif (tanpa peringatan RCV To GL yang mengganggu).
  const usedAnyGlWithInv = current.acc.usedGlWithInv || current.acc.usedPartialGlWithInv;
  const mode: PnlDataMode =
    current.acc.usedClosedGl &&
    (current.acc.usedLiveProvisional || usedAnyGlWithInv || current.acc.usedClosedProrated)
      ? "mixed"
      : current.acc.usedClosedGl
        ? "closed_gl"
        : usedAnyGlWithInv && !current.acc.usedLiveProvisional
          ? "gl_with_inv"
          : "live_provisional";
  let accountingCloseDate: string | null = null;
  let inventoryGlDate: string | null = null;
  for (const ms of input.monthStatuses) {
    if (ms.accounting_close_date && (!accountingCloseDate || ms.accounting_close_date > accountingCloseDate)) {
      accountingCloseDate = ms.accounting_close_date;
    }
    if (ms.status === "closed_gl" || ms.has_close_month) {
      const closedEnd = monthEndIso(ms.period_month);
      if (!accountingCloseDate || closedEnd > accountingCloseDate) {
        accountingCloseDate = closedEnd;
      }
    }
    if (ms.inventory_gl_date && (!inventoryGlDate || ms.inventory_gl_date > inventoryGlDate)) {
      inventoryGlDate = ms.inventory_gl_date;
    }
  }

  const statusLabel =
    mode === "closed_gl"
      ? "Final tutup buku GL VHP"
      : mode === "gl_with_inv"
        ? current.acc.usedPartialGlWithInv && !current.acc.usedGlWithInv
          ? "Jurnal GL harian (jurnal HPP & biaya akhir bulan belum masuk rentang)"
          : "Jurnal GL & HPP bulanan VHP (menunggu tutup buku akhir)"
        : mode === "mixed"
          ? current.acc.usedClosedProrated
            ? "Rentang parsial bulan tutup buku (biaya proporsional dari saldo tutup buku GL)"
            : usedAnyGlWithInv && !current.acc.usedLiveProvisional
              ? "Gabungan GL tutup buku dan jurnal GL & HPP bulan berjalan (menunggu tutup buku akhir)"
              : "Gabungan GL tutup buku dan data harian berjalan"
          : "Data harian berjalan (otomatis diperbarui saat jurnal bulanan VHP masuk)";

  const transparencyNotes: string[] = [];
  if (current.acc.usedClosedProrated) {
    transparencyNotes.push(
      "Untuk rentang parsial di dalam bulan yang sudah tutup buku GL, revenue mengikuti jurnal GL harian VHP (bila tersedia) atau transaksi POS harian tanpa artikel Other Income 190, sedangkan biaya dihitung proporsional dari saldo tutup buku GL bulan tersebut.",
    );
  }
  if (current.acc.usedGlWithInv) {
    transparencyNotes.push(
      "Seluruh angka Revenue (GL fs=7), HPP/COGS (GL fs=8 termasuk OUT To GL & JV- INV), dan biaya operasional (GL fs=9) bersumber 100% dari jurnal Buku Besar VHP Cloud terkini tanpa estimasi provisi, menunggu jurnal penyusutan akhir (jtype=7) dan tutup buku bulan.",
    );
  }
  if (current.acc.usedPartialGlWithInv) {
    transparencyNotes.push(
      "Rentang parsial sebelum akhir bulan hanya memuat jurnal GL harian pada tanggal terpilih; jurnal penutup bulanan (OUT To GL, JV- INV, dan akrual gaji) dibukukan pada tanggal akhir bulan sehingga pilih bulan penuh untuk melihat HPP dan biaya bulanan lengkap.",
    );
  }
  if (mode === "live_provisional" || (mode === "mixed" && current.acc.usedLiveProvisional)) {
    transparencyNotes.push(
      "Total Operating Revenue (GL fs=7) mencakup Revenue Departemen (Room, F&B, Others) ditambah Other Income (akun 46090099, termasuk artikel FO 190 Misc. Tax & Serv) sehingga cocok persis dengan laporan P&L VHP tanpa hitung ganda. Pada mode Operasional Live, biaya menambahkan provisi pra-jurnal (stock-out gudang & belanja F&B bersih); gunakan tombol 'Buku Besar VHP (GL)' untuk melihat angka jurnal GL murni.",
    );
  }
  transparencyNotes.push(
    "Revenue Dragon Beach Club dan d'Bar & Karaoke dipisahkan di luar VHP Cloud dari rincian bill POS, sedangkan Watersport dipisahkan dari item Souvenir Shop & SR dengan total anak tepat sama dengan departemen GL induknya. Untuk biaya dept 23 (Sunset Grill, DBC, d'Bar), biaya bertanda outlet diatribusikan langsung dan sisanya ditampilkan sebagai Biaya Bersama F&B agar total P&L selalu cocok 100% dengan GL VHP.",
  );
  if (!input.hasPnlTableData) {
    transparencyNotes.push(
      "Data GL P&L belum tersinkron ke basis data; tampilan saat ini hanya menampilkan revenue operasional dan belanja F&B live.",
    );
  }

  return {
    period: {
      start: input.start,
      end: input.end,
      days: daysBetween(input.start, input.end),
      mode,
      statusLabel,
      accountingCloseDate,
      inventoryGlDate,
      latestDataDate: latestDailyDate,
      hasPnlTableData: input.hasPnlTableData,
    },
    totals: current.totals,
    previous: buildPreviousSummary(input.prevStart, input.prevEnd, prevEval),
    divisions: current.divisions,
    undistributed: current.undistributed,
    monthlySeries,
    dailySeries,
    costBreakdownRows: current.costBreakdownRows,
    hasProvisionalAdjustments,
    reconciliationBridge,
    glView,
    transparencyNotes,
  };
}
