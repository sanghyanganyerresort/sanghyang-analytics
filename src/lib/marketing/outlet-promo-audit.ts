/**
 * Audit Promo Outlet: revenue harian tiap outlet dari kasir VHP, sama dengan grafik
 * "Revenue per hari" di dasbor, dengan penanda promo Sanghyang yang berjalan di periode terpilih
 * dan perhitungan efek berbasis menu terjual kasir VHP (weekly_sales_lines) selama periode aktif promo.
 * Modul murni: data dimuat outlet-promo-audit-data.ts, grafik digambar outlet-promo-audit.tsx.
 */
import { chartPoints, direction, type ChartPoint } from "@/lib/dashboard/day-series";
import { sameOutlet } from "@/lib/dashboard/outlet-match";
import type { RevenueCharts } from "@/lib/dashboard/revenue-trend";
import { formatPct, formatRp } from "@/lib/format-currency";
import { rangeText } from "@/lib/format-date";
import { parseDayRange, wibDay, wibDayStart, type DayRange } from "@/lib/market/date-range";
import { inclusiveRangeDays, previousPeriodMeta } from "@/lib/meeting-report/sections";
import { OUTLET_KEYS, OUTLET_LABELS, type OutletChoice, type OutletKey } from "./market-intelligence-types";
import {
  isRevenueCatalogItem,
  matchPromoMenus,
  reconcileOwnPromos,
  type OutletCatalogMenu,
  type PromoMenuMatch,
} from "./outlet-promo-parse";
import { portions } from "./social-promo";

/**
 * Outlet kasir VHP tiap outlet Marketing, sesudah penggabungan dasbor (Room Service dan Banquet masuk d'Bistro).
 * Sama dengan pemetaan sinyal internal Knowledge Graph (analytics/internal-signals.ts). Dragon Beach Club dan D'Bar
 * memakai satu kasir, jadi revenue keduanya tidak bisa dipisah per hari.
 */
export const REVENUE_OUTLET: Record<OutletKey, string> = {
  "sunset-grill": "Sunset Grill",
  "dragon-beach-club": "d'Bar Karaoke & DBC",
  resort: "Front Office",
  dbistro: "d'Bistro",
  dbar: "d'Bar Karaoke & DBC",
  dspa: "d'Spa",
};

/** Label ramah pembaca untuk setiap outlet kasir VHP mentah (termasuk sub-outlet Room Service dan Banquet). */
export const VHP_OUTLET_LABELS: Record<string, string> = {
  "d'Bar Karaoke & DBC": "Dragon Beach Club & D'Bar",
  "Sunset Grill": "Sunset Grill",
  "d'Bistro": "D'Bistro",
  "Room Service": "Room Service (D'Bistro)",
  Banquet: "Banquet (D'Bistro)",
  "d'Spa": "D'Spa & Hot Spring",
  "Front Office": "Kamar & Resort (Front Office)",
};

/** Postingan tanpa tanggal berakhir dinilai 7 hari sejak tayang, sama dengan audit menu dari postingan. */
export const POST_WINDOW_DAYS = 7;
const TITLE_CHARS = 100;

/**
 * Jenis penanda di Audit Promo Outlet: promo komersial (penawaran harga/menu/paket) atau event terjadwal (DJ, live music,
 * acara bertanggal). Daftar program internal tim marketing tidak lagi masuk Audit Promo Outlet.
 */
export type PromoEntryKind = "promo" | "event";

/**
 * Asal tanggal promo/event: postingan media sosial (Instagram/TikTok) atau kartu penawaran situs resmi.
 */
export type PromoOrigin = "postingan" | "situs";

export type PromoLifecycle = "aktif" | "berakhir" | "akan-datang";

export interface OwnPromoRow {
  id: string;
  outlet: OutletKey;
  /** Jenis penanda: "promo" (bawaan bila tidak diisi) atau "event". */
  entryKind?: PromoEntryKind;
  title: string;
  /** Teks lengkap takarir atau deskripsi promo/event untuk pencocokan menu kasir VHP dan deduplikasi. */
  body?: string;
  source: string;
  url: string | null;
  origin: PromoOrigin;
  /** Status catatan sumber (mis. "expired" bila sudah hilang dari situs resmi). */
  status?: string;
  /** Kategori jenis promosi dari CompetitorPromotion (selaras promo-type.ts). */
  promotionType?: string | null;
  /** Kategori mentah dari CompetitorPromotion (mis. "Acara & Live Music", "F&B & Kuliner"). */
  rawCategory?: string | null;
  /** Tanggal WIB (YYYY-MM-DD): mulai, akhir tertulis, pertama tersimpan, dan terakhir terbaca di sumbernya. */
  start: string;
  end: string | null;
  firstSeen: string;
  lastSeen: string;
}

export interface OutletSalesLine {
  saleDate: string;
  /** Nama outlet kasir VHP sesudah penggabungan dasbor (Room Service & Banquet -> d'Bistro). */
  outletName: string;
  /** Nama outlet kasir VHP asli sebelum penggabungan (mis. "Room Service", "Banquet"). */
  rawOutletName?: string;
  description: string;
  category: string;
  qty: number;
  amount: number;
  source?: string;
}

export type SpanBasis = "tertulis" | "tayang" | "terlihat";
export interface PromoSpan {
  from: string;
  to: string;
  basis: SpanBasis;
}

export interface PeriodComparisonWindow {
  /** Tanggal awal periode pembanding WIB (YYYY-MM-DD), selaras dengan previousPeriodMeta PDF Insight Pasar. */
  from: string;
  /** Tanggal akhir periode pembanding WIB (YYYY-MM-DD), selaras dengan previousPeriodMeta PDF Insight Pasar. */
  to: string;
  /** Jumlah hari kalender inklusif dalam periode pembanding (mis. 29 untuk 3–31 Okt; 31 untuk 1–31 Okt). */
  days: number;
  /** Jumlah hari kalender inklusif pada periode filter terpilih. */
  activeDays: number;
  /** Judul periode pembanding dari previousPeriodMeta (mis. "Periode Sebelumnya (29 hari)", "Bulan Sebelumnya"). */
  title: string;
  /** Label ringkas seragam bebas em dash, mis. "3–31 Okt 2026 (29 hari)". */
  label: string;
}

export type EffectScope = "menu" | "kategori" | "outlet" | "event" | "tidak-cocok";
export type ComparisonBasis = "periode" | "hari-sama";
export type EffectState =
  | "dinilai"
  | "sementara"
  | "baru-terjual"
  | "belum-terjual"
  | "menunggu"
  | "tanpa-pembanding"
  | "menu-tidak-cocok";

export interface PromoEffect {
  state: EffectState;
  scope: EffectScope;
  scopeLabel: string | null;
  unitLabel: "porsi" | "malam";
  /** Basis pembanding: "periode" (periode pembanding seragam) atau "hari-sama" (hari pekan yang sama di dalam periode pembanding seragam). */
  comparisonBasis: ComparisonBasis;
  /** Daftar tanggal hari yang dipakai sebagai pembanding event (kronologis, berada di dalam [beforeFrom..beforeTo]). */
  comparedDays?: string[];
  /** Daftar nama menu kasir VHP yang dihitung (maksimal ditampilkan rapi di kartu). */
  matchedMenus: string[];
  /** true bila tanggal akhir promo lebih baru daripada data kasir terakhir. */
  isPartial: boolean;
  promoFrom: string;
  promoTo: string;
  /** Hari kalender dari mulai promo sampai akhirnya atau data kasir terakhir, mana yang lebih dulu. */
  promoDays: number;
  promoDataDays: number;
  promoQty: number | null;
  promoAmount: number | null;
  promoAvgQty: number | null;
  promoAvg: number | null;
  beforeFrom: string;
  beforeTo: string;
  beforeDataDays: number;
  beforeQty: number | null;
  beforeAmount: number | null;
  beforeAvgQty: number | null;
  beforeAvg: number | null;
  changePct: number | null;
}

/** Satu baris barang/menu kasir VHP terjual pada rentang promo atau event. */
export interface PromoSoldItem {
  /** Nama menu kasir VHP yang dirapikan ("(0.1 Ons)" -> "(Ons)"). */
  menuName: string;
  /** Nama outlet kasir VHP asli (mis. "d'Bar Karaoke & DBC", "Sunset Grill", "Room Service", "Banquet", "Front Office"). */
  vhpOutlet: string;
  /** Kategori kasir VHP bila tercatat. */
  category: string;
  /** Total jumlah terjual (porsi atau malam) selama jendela promo/event yang diaudit. */
  qty: number;
  /** Total nilai penjualan Rupiah selama jendela promo/event yang diaudit. */
  sales: number;
  /** Rata-rata terjual per hari berdata pada jendela promo/event (qty / windowDataDays; null bila windowDataDays === 0). */
  dailyAvgQty?: number | null;
  /** Total jumlah terjual pada periode pembanding (untuk event: rata-rata per hari sama/pembanding; null bila tanpa data pembanding). */
  beforeQty: number | null;
  /** Nilai penjualan Rupiah pada periode pembanding (untuk event: rata-rata per hari sama/pembanding; null bila tanpa data pembanding). */
  beforeSales: number | null;
  /** Rata-rata terjual per hari berdata pada periode pembanding untuk promo (null untuk event atau tanpa pembanding). */
  beforeDailyAvgQty?: number | null;
  /** true bila barang ini termasuk menu/kategori yang cocok dengan promo target (selalu false untuk event & outlet non-target). */
  matchedPromo: boolean;
  /** Kontribusi penjualan item (0-100, 1 desimal) terhadap total omset outlet terkait pada jendela ini (null bila total 0). */
  sharePct: number | null;
}

/** Rekap penjualan satu outlet kasir VHP pada jendela tanggal promo/event yang sama. */
export interface PromoOutletSalesGroup {
  vhpOutlet: string;
  label: string;
  /** true bila outlet kasir ini termasuk kasir utama promo/event target. */
  isTargetOutlet: boolean;
  unitLabel: "porsi" | "malam";
  totalQty: number;
  totalSales: number;
  matchedQty: number;
  matchedSales: number;
  itemCount: number;
  matchedItemCount: number;
  items: PromoSoldItem[];
}

/** Komposisi penjualan kasir VHP satu tanggal kalender (menu dipromosikan vs non-promo) untuk lapisan batang grafik. */
export interface PromoDaySplit {
  /** Tanggal kalender WIB (YYYY-MM-DD). */
  day: string;
  /** Nilai penjualan (Rp) item yang cocok dengan promo target pada hari ini. */
  matchedSales: number;
  /** Nilai penjualan (Rp) item terjual di luar promo target pada hari ini. */
  unmatchedSales: number;
  /** Total nilai penjualan artikel kasir VHP outlet target pada hari ini (matchedSales + unmatchedSales). */
  totalSales: number;
  /** Porsi penjualan menu dipromosikan (0-100, 1 desimal; null bila totalSales === 0). */
  matchedSharePct: number | null;
}

/** Rincian penjualan kasir VHP pada jendela tanggal promo/event (outlet target + setiap outlet VHP). */
export interface PromoSalesDetail {
  windowFrom: string;
  windowTo: string;
  /** Jumlah hari berdata kasir VHP pada jendela promo/event. */
  windowDataDays: number;
  /** Rentang periode pembanding seragam (YYYY-MM-DD), null bila tanpa pembanding. */
  beforeFrom: string | null;
  beforeTo: string | null;
  /** Jumlah hari berdata kasir VHP yang menjadi penyebut periode pembanding. */
  beforeDataDays: number;
  /** false bila tanggal promo/event melewati data kasir terakhir atau baris penjualan artikel tidak tersedia. */
  hasData: boolean;
  /** Label ringkas jendela pembanding untuk tajuk kolom (tanpa em dash; null bila tanpa data pembanding). */
  comparisonLabel: string | null;
  unitLabel: "porsi" | "malam";
  totalQty: number;
  totalSales: number;
  matchedQty: number;
  matchedSales: number;
  /** Porsi omset barang terkait promo terhadap total penjualan outlet target (0-100, 1 desimal; null untuk event atau total 0). */
  matchedSharePct: number | null;
  unmatchedQty: number;
  unmatchedSales: number;
  itemCount: number;
  matchedItemCount: number;
  /** Barang terjual di outlet target (plus item promo cocok yg terjual 0 namun laku di pembanding). */
  items: PromoSoldItem[];
  /** Penjualan pada rentang promo/event yang sama untuk setiap outlet kasir VHP. */
  outletSales: PromoOutletSalesGroup[];
  /** Komposisi harian promo vs non-promo per tanggal dalam rentang grafik (hanya untuk promo yang cocok menu kasir VHP). */
  dailySplit?: PromoDaySplit[];
}

export interface PromoLane {
  id: string;
  entryKind: PromoEntryKind;
  title: string;
  outlet: OutletKey;
  outletLabel: string;
  source: string;
  url: string | null;
  origin: PromoOrigin;
  lifecycle: PromoLifecycle;
  span: PromoSpan;
  periodText: string;
  /** Indeks titik grafik pertama dan terakhir yang tertutup promo/event. */
  from: number;
  to: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  effect: PromoEffect;
  /** Rincian penjualan barang kasir VHP pada jendela promo/event (outlet target + seluruh outlet VHP). */
  salesDetail?: PromoSalesDetail;
}

export interface OutletPromoPanel {
  id: string;
  label: string;
  revenueOutlet: string;
  note: string | null;
  /** Jendela pembanding periode seragam lintas seluruh outlet (selaras dengan previousPeriodMeta PDF Insight Pasar). */
  comparison: PeriodComparisonWindow;
  unit: "hari" | "minggu";
  points: ChartPoint[];
  lastIndex: number;
  /** Revenue di periode terpilih; null bila belum ada data kasir. */
  total: number | null;
  /** Data kasir terakhir semua outlet (YYYY-MM-DD). */
  dataUntil: string | null;
  /** true bila tanggal hari ini berada di dalam atau sebelum akhir rentang terpilih (periode berjalan). */
  isCurrentPeriod: boolean;
  lanes: PromoLane[];
}

/**
 * Sinyal dampak promo dan event media sosial/situs resmi Sanghyang terhadap penjualan kasir VHP
 * untuk Knowledge Graph dan grounding AI (ADR-014: BEBAS RUPIAH 100%, hanya persentase, arah,
 * laju porsi/malam harian, dan daftar menu kasir VHP yang cocok).
 */
export interface OutletPromoGraphSignal {
  id: string;
  outletKey: OutletKey;
  outletLabel: string;
  revenueOutlet: string;
  entryKind: PromoEntryKind;
  title: string;
  source: string;
  origin: PromoOrigin;
  url: string | null;
  periodFrom: string;
  periodTo: string;
  periodText: string;
  lifecycle: PromoLifecycle;
  comparisonFrom: string;
  comparisonTo: string;
  comparisonLabel: string;
  effectState: EffectState;
  direction: "naik" | "turun" | "sama" | null;
  changePct: number | null;
  unitLabel: "porsi" | "malam" | null;
  activeDailyAvgQty: number | null;
  beforeDailyAvgQty: number | null;
  matchedSharePct: number | null;
  matchedMenus: string[];
  dataUntil: string | null;
  verdictSummary: string;
}

/** Isi bagian grafik di kartu Audit Promo Outlet, dimuat outlet-promo-audit-data.ts. */
export interface OutletPromoAuditData {
  panels: OutletPromoPanel[];
  dataUntil: string | null;
  problem: string | null;
}

const DAY_MS = 86_400_000;
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
const WEEKDAYS_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const weekdayIndex = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const weekdayName = (iso: string) => WEEKDAYS_ID[weekdayIndex(iso)];
const fmtQty = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 1 });
const fmtAvgQty = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: v > 0 && v < 1 ? 2 : 1 });
const displayMenuName = (desc: string) => desc.replace(/^\(0[.,]1\s*ons\)/i, "(Ons)");
const ID_COLLATOR = new Intl.Collator("id");
const MENU_MATCH_CACHE_MAX = 400;
const menuMatchCache = new Map<string, PromoMenuMatch>();

/**
 * Memoisasi murni dan terbatas untuk `matchPromoMenus`: pasangan `(outlet, title, body, katalog)` yang sama
 * selalu menghasilkan `PromoMenuMatch` identik sehingga build graf & render ulang tidak mengulang tokenisasi katalog.
 */
function matchPromoMenusCached(
  promo: { outlet: OutletKey; title: string; body?: string },
  catalog: readonly OutletCatalogMenu[],
  catalogKey: string,
): PromoMenuMatch {
  const key = `${promo.outlet}\u001e${promo.title}\u001e${promo.body ?? ""}\u001e${catalogKey}`;
  const hit = menuMatchCache.get(key);
  if (hit) return hit;
  const computed = matchPromoMenus(promo, catalog);
  if (menuMatchCache.size >= MENU_MATCH_CACHE_MAX) {
    const oldest = menuMatchCache.keys().next().value;
    if (oldest !== undefined) menuMatchCache.delete(oldest);
  }
  menuMatchCache.set(key, computed);
  return computed;
}

/**
 * Menghitung jendela pembanding periode seragam untuk seluruh outlet dengan memakai helper tunggal
 * `previousPeriodMeta` dari `src/lib/meeting-report/sections.ts` (sama persis dengan bagian ulasan PDF Insight Pasar).
 */
export function periodComparisonWindow(startDate: string, endDate: string): PeriodComparisonWindow {
  const parsed = parseDayRange(startDate, endDate);
  let activeRange: DayRange;
  if (parsed && parsed !== "invalid") {
    activeRange = parsed;
  } else {
    const fromDate = wibDayStart(startDate);
    const toStart = wibDayStart(endDate);
    if (!fromDate || !toStart || toStart < fromDate) {
      throw new RangeError(`Rentang tanggal tidak valid: ${startDate}..${endDate}`);
    }
    activeRange = { from: fromDate, to: new Date(toStart.getTime() + DAY_MS - 1) };
  }
  const meta = previousPeriodMeta(activeRange);
  const from = wibDay(meta.range.from);
  const to = wibDay(meta.range.to);
  const days = inclusiveRangeDays(meta.range);
  return {
    from,
    to,
    days,
    activeDays: meta.days,
    title: meta.title,
    label: `${rangeText(from, to)} (${days} hari)`,
  };
}

/** Status berlaku promo terhadap tanggal acuan hari ini (WIB). */
export function promoLifecycle(span: PromoSpan, referenceDay: string, opts?: { status?: string; origin?: PromoOrigin; hasExplicitEnd?: boolean }): PromoLifecycle {
  if (opts?.status === "expired") return "berakhir";
  // Kartu penawaran situs resmi tanpa tanggal berakhir dianggap masih aktif selama belum ditandai hilang (expired).
  if (opts?.origin === "situs" && !opts.hasExplicitEnd) return "aktif";
  if (span.to < referenceDay) return "berakhir";
  if (span.from > referenceDay) return "akan-datang";
  return "aktif";
}

/** Rentang yang ditandai dan dinilai untuk satu promo. */
export function promoSpan(p: OwnPromoRow): PromoSpan {
  if (p.origin === "situs") {
    if (p.end && p.end >= p.start && p.status !== "expired" && p.start !== p.lastSeen) {
      return { from: p.start, to: p.end, basis: "tertulis" };
    }
    // Kartu situs tidak menulis tanggal: rentangnya kapan kartu itu terlihat, sampai dicatat hilang (endsAt) bila sudah.
    const to = p.end ?? p.lastSeen;
    return { from: p.firstSeen, to: to < p.firstSeen ? p.firstSeen : to, basis: "terlihat" };
  }
  if (p.end && p.end >= p.start) return { from: p.start, to: p.end, basis: "tertulis" };
  return { from: p.start, to: addDays(p.start, POST_WINDOW_DAYS - 1), basis: "tayang" };
}

/**
 * Rata-rata revenue per hari selama promo dibanding rata-rata harian pada periode pembanding seragam
 * (`comparisonWindow`, dari `previousPeriodMeta`). Dipakai saat hanya tersedia total harian outlet.
 */
export function promoEffect(
  byDay: ReadonlyMap<string, number>,
  span: PromoSpan,
  dataUntil: string | null,
  comparisonWindow?: Pick<PeriodComparisonWindow, "from" | "to">,
): PromoEffect {
  const promoTo = dataUntil && dataUntil < span.to ? dataUntil : span.to;
  const promoDays = promoTo < span.from ? 0 : dayCount(span.from, promoTo);
  const isPartial = Boolean(dataUntil && span.to > dataUntil);
  const cmp = comparisonWindow ?? periodComparisonWindow(span.from, promoTo >= span.from ? promoTo : span.to);
  const beforeFrom = cmp.from;
  const beforeTo = cmp.to;
  const side = (from: string, to: string) => {
    let sum = 0;
    let days = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const v = byDay.get(d);
      if (v === undefined) continue;
      sum += v;
      days += 1;
    }
    return { days, avg: days > 0 ? sum / days : null, sum };
  };
  const base = {
    scope: "outlet" as const,
    scopeLabel: null,
    unitLabel: "porsi" as const,
    comparisonBasis: "periode" as ComparisonBasis,
    matchedMenus: [] as string[],
    isPartial,
    promoFrom: span.from,
    promoTo,
    promoDays,
    promoQty: null,
    promoAvgQty: null,
    beforeFrom,
    beforeTo,
    beforeQty: null,
    beforeAvgQty: null,
  };
  if (!dataUntil || span.from > dataUntil || promoDays <= 0) {
    return { ...base, state: "menunggu", promoDataDays: 0, promoAmount: null, promoAvg: null, beforeDataDays: 0, beforeAmount: null, beforeAvg: null, changePct: null };
  }
  const during = side(span.from, promoTo);
  if (during.avg === null) {
    return { ...base, state: "menunggu", promoDataDays: 0, promoAmount: null, promoAvg: null, beforeDataDays: 0, beforeAmount: null, beforeAvg: null, changePct: null };
  }

  const before = side(beforeFrom, beforeTo);
  const numbers = {
    promoDataDays: during.days,
    promoAmount: during.sum,
    promoAvg: during.avg,
    beforeDataDays: before.days,
    beforeAmount: before.days > 0 ? before.sum : null,
    beforeAvg: before.avg,
  };
  if (before.days === 0 || before.avg === null) return { ...base, ...numbers, state: "tanpa-pembanding", changePct: null };
  if (before.avg <= 0) {
    return { ...base, ...numbers, state: during.sum > 0 ? "baru-terjual" : "belum-terjual", changePct: null };
  }
  return {
    ...base,
    ...numbers,
    state: isPartial ? "sementara" : "dinilai",
    changePct: ((during.avg - before.avg) / before.avg) * 100,
  };
}

/**
 * Dampak penjualan EVENT terjadwal terhadap total revenue harian outlet (revenue_by_day) pada hari event
 * dibanding rata-rata hari pekan yang sama di dalam periode pembanding seragam `[beforeFrom..beforeTo]`.
 * Hanya bila rentang pembanding lebih pendek dari 7 hari sehingga tidak memuat hari pekan event pada kalender,
 * dipakai rata-rata harian seluruh hari berdata pada `[beforeFrom..beforeTo]` dengan basis `"periode"`.
 */
export function eventRevenueEffect(
  byDay: ReadonlyMap<string, number>,
  span: PromoSpan,
  dataUntil: string | null,
  comparisonWindow?: Pick<PeriodComparisonWindow, "from" | "to">,
): PromoEffect {
  const promoTo = dataUntil && dataUntil < span.to ? dataUntil : span.to;
  const promoDays = promoTo < span.from ? 0 : dayCount(span.from, promoTo);
  const isPartial = Boolean(dataUntil && span.to > dataUntil);
  const cmp = comparisonWindow ?? periodComparisonWindow(span.from, span.to);
  const beforeFrom = cmp.from;
  const beforeTo = cmp.to;
  const comparisonCalendarDays = dayCount(beforeFrom, beforeTo);

  const emptyBase: Omit<PromoEffect, "state" | "changePct"> = {
    scope: "event",
    scopeLabel: null,
    unitLabel: "porsi",
    comparisonBasis: "hari-sama",
    comparedDays: [],
    matchedMenus: [],
    isPartial,
    promoFrom: span.from,
    promoTo,
    promoDays,
    promoDataDays: 0,
    promoQty: null,
    promoAmount: null,
    promoAvgQty: null,
    promoAvg: null,
    beforeFrom,
    beforeTo,
    beforeDataDays: 0,
    beforeQty: null,
    beforeAmount: null,
    beforeAvgQty: null,
    beforeAvg: null,
  };

  if (!dataUntil || span.from > dataUntil || promoDays <= 0) {
    return { ...emptyBase, state: "menunggu", changePct: null };
  }

  let promoAmount = 0;
  let promoDataDays = 0;
  const eventWeekdays = new Set<number>();

  for (let d = span.from; d <= promoTo; d = addDays(d, 1)) {
    const v = byDay.get(d);
    if (v !== undefined) {
      promoAmount += v;
      promoDataDays += 1;
      eventWeekdays.add(weekdayIndex(d));
    }
  }

  if (promoDataDays === 0) {
    return { ...emptyBase, state: "menunggu", changePct: null };
  }

  const sameWeekdayDays: string[] = [];
  let sameWeekdayAmount = 0;
  let calendarHasSameWeekday = false;
  const allBeforeDays: string[] = [];
  let allBeforeAmount = 0;

  for (let d = beforeFrom; d <= beforeTo; d = addDays(d, 1)) {
    const matchesWeekday = eventWeekdays.has(weekdayIndex(d));
    if (matchesWeekday) calendarHasSameWeekday = true;
    const pv = byDay.get(d);
    if (pv === undefined) continue;
    allBeforeDays.push(d);
    allBeforeAmount += pv;
    if (matchesWeekday) {
      sameWeekdayDays.push(d);
      sameWeekdayAmount += pv;
    }
  }

  const promoAvg = promoAmount / promoDataDays;
  let comparisonBasis: ComparisonBasis = "hari-sama";
  let comparedDays: string[] = [];
  let beforeDataDays = 0;
  let beforeAmount = 0;

  if (sameWeekdayDays.length > 0) {
    comparisonBasis = "hari-sama";
    comparedDays = sameWeekdayDays;
    beforeDataDays = sameWeekdayDays.length;
    beforeAmount = sameWeekdayAmount;
  } else if (!calendarHasSameWeekday && comparisonCalendarDays < 7 && allBeforeDays.length > 0) {
    comparisonBasis = "periode";
    comparedDays = allBeforeDays;
    beforeDataDays = allBeforeDays.length;
    beforeAmount = allBeforeAmount;
  } else {
    comparisonBasis = calendarHasSameWeekday || comparisonCalendarDays >= 7 ? "hari-sama" : "periode";
  }

  if (beforeDataDays === 0) {
    return {
      ...emptyBase,
      comparisonBasis,
      comparedDays: [],
      promoDataDays,
      promoAmount,
      promoAvg,
      state: "tanpa-pembanding",
      changePct: null,
    };
  }

  const beforeAvg = beforeAmount / beforeDataDays;
  const withNumbers = {
    ...emptyBase,
    comparisonBasis,
    comparedDays,
    promoDataDays,
    promoAmount,
    promoAvg,
    beforeDataDays,
    beforeAmount,
    beforeAvg,
  };

  if (beforeAvg <= 0) {
    return { ...withNumbers, state: promoAmount > 0 ? "baru-terjual" : "belum-terjual", changePct: null };
  }

  return {
    ...withNumbers,
    state: isPartial ? "sementara" : "dinilai",
    changePct: ((promoAvg - beforeAvg) / beforeAvg) * 100,
  };
}

/**
 * Efek promo berbasis rata-rata harian penjualan menu terjual kasir VHP (weekly_sales_lines) selama rentang
 * aktif promo dibanding rata-rata harian pada periode pembanding seragam (`comparisonWindow`, dari `previousPeriodMeta`).
 * Membandingkan laju harian (`promoQty / promoDataDays` vs `beforeQty / beforeDataDays`) agar bebas duration fallacy.
 * Zero Fallback: bila tidak ada artikel/kategori kasir yang cocok, mengembalikan `"menu-tidak-cocok"`.
 */
export function promoMenuEffect(input: {
  lines: readonly OutletSalesLine[];
  outletDataDays: ReadonlySet<string>;
  match: PromoMenuMatch;
  span: PromoSpan;
  comparisonWindow?: Pick<PeriodComparisonWindow, "from" | "to">;
  dataUntil: string | null;
}): PromoEffect {
  const { lines, outletDataDays, match, span, dataUntil } = input;
  const promoTo = dataUntil && dataUntil < span.to ? dataUntil : span.to;
  const promoDays = promoTo < span.from ? 0 : dayCount(span.from, promoTo);
  const isPartial = Boolean(dataUntil && span.to > dataUntil);
  const cmp = input.comparisonWindow ?? periodComparisonWindow(span.from, promoTo >= span.from ? promoTo : span.to);
  const beforeFrom = cmp.from;
  const beforeTo = cmp.to;

  const countDataDays = (from: string, to: string) => {
    let days = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (outletDataDays.has(d)) days += 1;
    return days;
  };
  const beforeDataDays = countDataDays(beforeFrom, beforeTo);

  const catalogDisplay = [...new Set(match.matchedDescriptions.map(displayMenuName))].sort((a, b) => ID_COLLATOR.compare(a, b));
  const emptyBase = {
    scope: match.scope,
    scopeLabel: match.scopeLabel,
    unitLabel: match.unitLabel,
    comparisonBasis: "periode" as ComparisonBasis,
    matchedMenus: catalogDisplay,
    isPartial,
    promoFrom: span.from,
    promoTo,
    promoDays,
    promoDataDays: 0,
    promoQty: null,
    promoAmount: null,
    promoAvgQty: null,
    promoAvg: null,
    beforeFrom,
    beforeTo,
    beforeDataDays,
    beforeQty: null,
    beforeAmount: null,
    beforeAvgQty: null,
    beforeAvg: null,
    changePct: null,
  };

  if (match.scope === "tidak-cocok" || match.matchedDescriptions.length === 0) {
    return { ...emptyBase, state: "menu-tidak-cocok", matchedMenus: [] };
  }
  if (!dataUntil || span.from > dataUntil || promoDays <= 0) {
    return { ...emptyBase, state: "menunggu" };
  }

  const promoDataDays = countDataDays(span.from, promoTo);
  if (promoDataDays === 0) {
    return { ...emptyBase, state: "menunggu" };
  }

  const matchedSet = new Set(match.matchedDescriptions);
  const aggregateRange = (from: string, to: string, soldMenus: Set<string>) => {
    let qty = 0;
    let amount = 0;
    for (const l of lines) {
      if (l.saleDate < from || l.saleDate > to) continue;
      if (!matchedSet.has(l.description)) continue;
      if (!isRevenueCatalogItem({ description: l.description, category: l.category })) continue;
      const q = portions(l.description, l.qty);
      qty += q;
      amount += l.amount;
      if (q !== 0 || l.amount !== 0) soldMenus.add(displayMenuName(l.description));
    }
    return { qty: Math.max(0, qty), amount: Math.max(0, amount) };
  };

  const soldMenus = new Set<string>();
  const promoAgg = aggregateRange(span.from, promoTo, soldMenus);
  const beforeAgg = beforeDataDays > 0 ? aggregateRange(beforeFrom, beforeTo, soldMenus) : { qty: 0, amount: 0 };

  const matchedMenus =
    soldMenus.size > 0
      ? [...soldMenus].sort((a, b) => ID_COLLATOR.compare(a, b))
      : catalogDisplay;

  const promoQty = promoAgg.qty;
  const promoAmount = promoAgg.amount;
  const promoAvgQty = promoQty / promoDataDays;
  const promoAvg = promoAmount / promoDataDays;

  if (beforeDataDays === 0) {
    return {
      ...emptyBase,
      matchedMenus,
      state: "tanpa-pembanding",
      promoDataDays,
      promoQty,
      promoAmount,
      promoAvgQty,
      promoAvg,
      beforeDataDays: 0,
    };
  }

  const beforeQty = beforeAgg.qty;
  const beforeAmount = beforeAgg.amount;
  const beforeAvgQty = beforeQty / beforeDataDays;
  const beforeAvg = beforeAmount / beforeDataDays;
  const withNumbers = {
    ...emptyBase,
    matchedMenus,
    promoDataDays,
    promoQty,
    promoAmount,
    promoAvgQty,
    promoAvg,
    beforeDataDays,
    beforeQty,
    beforeAmount,
    beforeAvgQty,
    beforeAvg,
  };

  if (promoQty <= 0 && beforeQty <= 0) {
    return { ...withNumbers, state: "belum-terjual", changePct: null };
  }
  if (promoQty > 0 && beforeQty <= 0) {
    return { ...withNumbers, state: "baru-terjual", changePct: null };
  }

  return {
    ...withNumbers,
    state: isPartial ? "sementara" : "dinilai",
    changePct: ((promoAvgQty - beforeAvgQty) / beforeAvgQty) * 100,
  };
}

/** Label pembanding seragam bebas em dash untuk header tabel rincian maupun sinyal Knowledge Graph. */
function comparisonLabelForEffect(
  entryKind: PromoEntryKind,
  effect: PromoEffect,
  windowFrom: string,
  windowTo: string,
  allowFallbackWhenNoData: boolean,
): string | null {
  const bRange = rangeText(effect.beforeFrom, effect.beforeTo);
  const calDays = Math.max(1, dayCount(effect.beforeFrom, effect.beforeTo));

  if (entryKind === "event") {
    if (effect.beforeDataDays <= 0) {
      return allowFallbackWhenNoData ? `${bRange} (${calDays} hari)` : null;
    }
    if (effect.comparisonBasis === "hari-sama") {
      if (windowFrom === windowTo) {
        return effect.beforeDataDays === 1
          ? `${bRange} (1 ${weekdayName(windowFrom)})`
          : `${bRange} (rata-rata ${effect.beforeDataDays} ${weekdayName(windowFrom)})`;
      }
      return `${bRange} (rata-rata ${effect.beforeDataDays} hari sama)`;
    }
    return effect.beforeDataDays === 1 ? `${bRange} (1 hari)` : `${bRange} (rata-rata ${effect.beforeDataDays} hari)`;
  }

  if (effect.beforeDataDays <= 0) {
    return allowFallbackWhenNoData ? `${bRange} (${calDays} hari)` : null;
  }
  return effect.beforeDataDays === calDays
    ? `${bRange} (${calDays} hari)`
    : `${bRange} (${effect.beforeDataDays} hari berdata)`;
}

/** Kalimat efek promo/event untuk staf, tanpa em dash. Menyebut porsi, laju harian, & rupiah untuk promo menu, dan revenue outlet untuk event. */
export function effectSentence(e: PromoEffect, dataUntil: string | null): string {
  const until = dataUntil ? ` Data kasir baru sampai ${rangeText(dataUntil, dataUntil)}.` : "";
  if (e.state === "menu-tidak-cocok") {
    return "Belum ada nama menu di kasir VHP yang cocok dengan promo ini, sehingga efek penjualan belum bisa dihitung.";
  }

  const compareRange = rangeText(e.beforeFrom, e.beforeTo);

  if (e.scope === "event") {
    const isSingleDay = e.promoFrom === e.promoTo || e.promoDays <= 1;
    const eventDayLabel = isSingleDay
      ? `${weekdayName(e.promoFrom)} ${rangeText(e.promoFrom, e.promoFrom)}`
      : rangeText(e.promoFrom, e.promoTo);
    const eventDateShort = rangeText(e.promoFrom, e.promoFrom);
    if (e.state === "menunggu" || e.promoAvg === null || e.promoAmount === null) {
      return `Belum ada data kasir pada hari event ${isSingleDay ? eventDateShort : rangeText(e.promoFrom, e.promoTo)}.${until}`;
    }
    const compareBasisText =
      e.comparisonBasis === "hari-sama"
        ? isSingleDay
          ? e.beforeDataDays === 1
            ? `1 ${weekdayName(e.promoFrom)} pada ${compareRange}`
            : `rata-rata ${e.beforeDataDays} ${weekdayName(e.promoFrom)} pada ${compareRange}`
          : `rata-rata ${e.beforeDataDays} hari yang sama pada ${compareRange}`
        : e.beforeDataDays === 1
          ? `1 hari berdata pada ${compareRange}`
          : `rata-rata ${e.beforeDataDays} hari pada ${compareRange}`;

    if (e.state === "tanpa-pembanding" || e.beforeAvg === null) {
      const duringText = isSingleDay
        ? `Revenue outlet pada ${eventDayLabel} sebesar ${formatRp(e.promoAmount)}`
        : `Rata-rata revenue outlet selama event ${eventDayLabel} sebesar ${formatRp(e.promoAvg)} per hari`;
      return e.comparisonBasis === "hari-sama"
        ? `${duringText}. Belum ada data kasir pada hari yang sama di periode pembanding ${compareRange}.`
        : `${duringText}. Belum ada data kasir pada periode pembanding ${compareRange}.`;
    }
    if (e.state === "belum-terjual") {
      return `Revenue outlet Rp 0 pada hari event ${eventDayLabel} maupun ${compareBasisText}.${e.isPartial ? until : ""}`;
    }
    if (e.state === "baru-terjual" || e.changePct === null) {
      return `Revenue outlet pada ${eventDayLabel} sebesar ${formatRp(e.promoAmount)}, dibanding Rp 0 pada ${compareBasisText}.${e.isPartial ? until : ""}`;
    }
    const d = direction(e.changePct);
    const change = d === "sama" ? "sama dengan" : `${d} ${formatPct(Math.abs(e.changePct))} dibanding`;
    if (isSingleDay) {
      return `Revenue outlet pada ${eventDayLabel} sebesar ${formatRp(e.promoAmount)}, ${change} ${compareBasisText} (${formatRp(e.beforeAvg)}).${e.isPartial ? until : ""}`;
    }
    return `Rata-rata revenue outlet selama event ${eventDayLabel} sebesar ${formatRp(e.promoAvg)} per hari, ${change} ${compareBasisText} (${formatRp(e.beforeAvg)} per hari).${e.isPartial ? until : ""}`;
  }

  if (e.state === "menunggu") return `Belum ada data kasir sejak promo mulai.${until}`;

  const pRange = rangeText(e.promoFrom, e.promoTo);
  const bDaysNote = `${e.beforeDataDays} hari`;

  if (e.scope === "menu" || e.scope === "kategori") {
    const subject = e.scopeLabel ?? "Menu promo terkait";
    const unit = e.unitLabel;
    if (e.state === "belum-terjual") {
      return `${subject}: 0 ${unit} terjual selama ${pRange} maupun pada periode pembanding ${compareRange} (${bDaysNote}).${e.isPartial ? until : ""}`;
    }
    if (e.state === "baru-terjual" && e.promoQty !== null && e.promoAmount !== null && e.promoAvgQty !== null) {
      return `${subject}: terjual ${fmtQty(e.promoQty)} ${unit} (${formatRp(e.promoAmount)}, rata-rata ${fmtAvgQty(e.promoAvgQty)} ${unit}/hari) selama ${pRange}; 0 ${unit} pada periode pembanding ${compareRange} (${bDaysNote}).${e.isPartial ? until : ""}`;
    }
    if (e.state === "tanpa-pembanding" && e.promoQty !== null && e.promoAmount !== null) {
      return `${subject}: terjual ${fmtQty(e.promoQty)} ${unit} (${formatRp(e.promoAmount)}) selama ${pRange}. Belum ada data kasir pada periode pembanding ${compareRange}.`;
    }
    if (
      e.promoQty !== null &&
      e.promoAmount !== null &&
      e.promoAvgQty !== null &&
      e.beforeQty !== null &&
      e.beforeAmount !== null &&
      e.beforeAvgQty !== null &&
      e.changePct !== null
    ) {
      const d = direction(e.changePct);
      const change = d === "sama" ? "sama dengan" : `${d} ${formatPct(Math.abs(e.changePct))} dibanding`;
      return `${subject}: terjual ${fmtQty(e.promoQty)} ${unit} (${formatRp(e.promoAmount)}, rata-rata ${fmtAvgQty(e.promoAvgQty)} ${unit}/hari) selama ${pRange}, ${change} periode pembanding ${compareRange} (${fmtQty(e.beforeQty)} ${unit}, ${formatRp(e.beforeAmount)}, rata-rata ${fmtAvgQty(e.beforeAvgQty)} ${unit}/hari selama ${bDaysNote}).${e.isPartial ? until : ""}`;
    }
  }

  if (e.promoAvg === null) return `Belum ada data kasir sejak promo mulai.${until}`;
  const during = `Rata-rata ${formatRp(e.promoAvg)} per hari selama ${pRange}`;
  if (e.state === "tanpa-pembanding" || e.beforeAvg === null) {
    return `${during}. Belum ada data kasir pada periode pembanding ${compareRange}.`;
  }
  if (e.state === "belum-terjual") {
    return `Revenue Rp 0 selama ${pRange} maupun pada periode pembanding ${compareRange}.${e.isPartial ? until : ""}`;
  }
  if (e.state === "baru-terjual" || e.changePct === null) {
    return `${during}, dibanding Rp 0 pada periode pembanding ${compareRange}.${e.isPartial ? until : ""}`;
  }
  const d = direction(e.changePct);
  const change = d === "sama" ? "sama dengan" : `${d} ${formatPct(Math.abs(e.changePct))} dari`;
  return `${during}, ${change} ${formatRp(e.beforeAvg)} per hari pada periode pembanding ${compareRange}.${e.isPartial ? until : ""}`;
}

function periodText(p: OwnPromoRow, span: PromoSpan): string {
  if (span.basis === "tertulis") return rangeText(span.from, span.to);
  if (span.basis === "terlihat") return `tanpa tanggal tertulis, terlihat di situs ${rangeText(span.from, span.to)}`;
  return `tayang ${rangeText(span.from, span.from)}, tanpa tanggal berakhir`;
}

/** Emoji, pengubah warna kulit, dan penyambungnya; label penanda tetap memuat teks takarirnya. */
const PICTOGRAPH = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu;

/** Judul pendek tanpa awalan jenis postingan seperti "[REELS]", tanpa emoji, dan tanpa titik akhir agar tidak menjadi titik ganda. */
function shortTitle(title: string): string {
  const clean = title
    .replace(/^\s*\[[A-Z_]+\]\s*/, "")
    .replace(/\*\*/g, "")
    .replace(PICTOGRAPH, "")
    .replace(/\s+/g, " ")
    .replace(/\.+$/, "")
    .trim();
  if (clean.length <= TITLE_CHARS) return clean;
  const cut = clean.slice(0, TITLE_CHARS);
  const clipped = cut
    .slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : TITLE_CHARS)
    .replace(/[.,;:]+$/, "")
    .trimEnd();
  return `${clipped}…`;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const roundRp = (v: number) => Math.round(v);

function vhpOutletLabel(rawOutlet: string): string {
  for (const [k, label] of Object.entries(VHP_OUTLET_LABELS)) {
    if (sameOutlet(k, rawOutlet)) return label;
  }
  return rawOutlet;
}

function isEligibleSalesLine(line: OutletSalesLine): boolean {
  const rawOutlet = line.rawOutletName ?? line.outletName;
  const isFo = sameOutlet(rawOutlet, "Front Office") || sameOutlet(line.outletName, "Front Office");
  if (isFo ? line.source !== "fo" : line.source === "fo") return false;
  return isRevenueCatalogItem({ description: line.description, category: line.category });
}

function sortSoldItems(items: PromoSoldItem[]): PromoSoldItem[] {
  return items.sort(
    (a, b) =>
      Number(b.matchedPromo) - Number(a.matchedPromo) ||
      b.sales - a.sales ||
      b.qty - a.qty ||
      (b.beforeSales ?? 0) - (a.beforeSales ?? 0) ||
      ID_COLLATOR.compare(a.menuName, b.menuName),
  );
}

/**
 * Menyusun rincian barang terjual kasir VHP pada jendela promo/event yang diaudit:
 * mencakup outlet target (termasuk item cocok promo yg terjual 0 namun terjual di pembanding)
 * serta setiap outlet kasir VHP lain pada rentang tanggal yang sama.
 */
function buildPromoSalesDetail(input: {
  entryKind: PromoEntryKind;
  revenueOutlet: string;
  span: PromoSpan;
  effect: PromoEffect;
  matchedDescriptions: readonly string[];
  allSalesLines: readonly OutletSalesLine[] | undefined;
  /** Baris penjualan yang sudah disaring `isEligibleSalesLine` sekali per panggilan panel. */
  preFilteredEligibleLines?: readonly OutletSalesLine[];
  /** Bila false (mode ringkas Knowledge Graph), hanya menghitung `matchedSharePct` & `comparisonLabel` tanpa tabel lintas outlet. */
  includeBreakdown?: boolean;
  /** Rentang tanggal grafik (YYYY-MM-DD) agar lapisan batang harian mencakup seluruh kolom grafik. */
  chartFrom?: string;
  chartTo?: string;
  propertyDataDays: ReadonlySet<string>;
  outletDataDays: ReadonlySet<string>;
  dataUntil: string | null;
}): PromoSalesDetail {
  const {
    entryKind,
    revenueOutlet,
    span,
    effect,
    matchedDescriptions,
    allSalesLines,
    preFilteredEligibleLines,
    includeBreakdown = true,
    chartFrom,
    chartTo,
    propertyDataDays,
    outletDataDays,
    dataUntil,
  } = input;
  const unitLabel: "porsi" | "malam" = sameOutlet(revenueOutlet, "Front Office") ? "malam" : "porsi";
  const windowFrom = span.from;
  const windowTo = dataUntil && dataUntil < span.to ? dataUntil : span.to;

  const emptyDetail = (hasData: boolean, from: string, to: string): PromoSalesDetail => ({
    windowFrom: from,
    windowTo: to,
    windowDataDays: 0,
    beforeFrom: null,
    beforeTo: null,
    beforeDataDays: 0,
    hasData,
    comparisonLabel: null,
    unitLabel,
    totalQty: 0,
    totalSales: 0,
    matchedQty: 0,
    matchedSales: 0,
    matchedSharePct: null,
    unmatchedQty: 0,
    unmatchedSales: 0,
    itemCount: 0,
    matchedItemCount: 0,
    items: [],
    outletSales: [],
    dailySplit: [],
  });

  if (!dataUntil || span.from > dataUntil || (allSalesLines === undefined && preFilteredEligibleLines === undefined)) {
    return emptyDetail(false, span.from, span.to);
  }

  let windowDataDays = 0;
  for (let d = windowFrom; d <= windowTo; d = addDays(d, 1)) {
    if (outletDataDays.has(d) || propertyDataDays.has(d)) windowDataDays += 1;
  }
  const eligibleLines = preFilteredEligibleLines ?? (allSalesLines ?? []).filter(isEligibleSalesLine);
  const hasLineInWindow = eligibleLines.some((l) => l.saleDate >= windowFrom && l.saleDate <= windowTo);
  if (windowDataDays === 0 && !hasLineInWindow) {
    return emptyDetail(false, windowFrom, windowTo);
  }
  const effectiveWindowDataDays = effect.promoDataDays > 0 ? effect.promoDataDays : windowDataDays;

  // Jendela pembanding seragam berasal langsung dari `effect` (previousPeriodMeta).
  const beforeFrom = effect.beforeFrom;
  const beforeTo = effect.beforeTo;
  let beforeDataDays = effect.beforeDataDays;
  if (entryKind === "promo" && beforeDataDays === 0) {
    for (let d = beforeFrom; d <= beforeTo; d = addDays(d, 1)) {
      if (outletDataDays.has(d) || propertyDataDays.has(d)) beforeDataDays += 1;
    }
  }
  let hasComparison = false;
  let comparedDaySet: Set<string> | null = null;
  let beforeDivisor = 1;

  if (entryKind === "event") {
    const comparedDays = effect.comparedDays ?? [];
    if (comparedDays.length > 0) {
      hasComparison = true;
      comparedDaySet = new Set(comparedDays);
      beforeDataDays = comparedDays.length;
      beforeDivisor = comparedDays.length / Math.max(1, effectiveWindowDataDays || 1);
    }
  } else if (beforeDataDays > 0) {
    hasComparison = true;
  }

  const comparisonLabel = hasComparison
    ? comparisonLabelForEffect(entryKind, { ...effect, beforeDataDays }, windowFrom, windowTo, false)
    : null;

  const matchedDisplayNames = entryKind === "promo" ? new Set(matchedDescriptions.map(displayMenuName)) : new Set<string>();

  // Jalur ringkas untuk Knowledge Graph: hitung matchedSharePct persis sama tanpa menyusun tabel 7 outlet.
  if (!includeBreakdown) {
    let matchedSharePct: number | null = null;
    if (entryKind === "promo" && effect.state !== "menu-tidak-cocok" && effect.state !== "menunggu") {
      const perItem = new Map<string, { sales: number; matched: boolean }>();
      for (const line of eligibleLines) {
        if (line.saleDate < windowFrom || line.saleDate > windowTo) continue;
        if (!sameOutlet(line.outletName, revenueOutlet)) continue;
        const rawOutlet = line.rawOutletName ?? line.outletName;
        const menuName = displayMenuName(line.description);
        const key = `${rawOutlet}|${menuName}`;
        const cur = perItem.get(key);
        if (cur) {
          cur.sales += line.amount;
        } else {
          perItem.set(key, { sales: line.amount, matched: matchedDisplayNames.has(menuName) });
        }
      }
      let targetTotalSales = 0;
      let targetMatchedSales = 0;
      for (const acc of perItem.values()) {
        const s = roundRp(Math.max(0, acc.sales));
        targetTotalSales += s;
        if (acc.matched) targetMatchedSales += s;
      }
      matchedSharePct = targetTotalSales > 0 ? round1((targetMatchedSales / targetTotalSales) * 100) : null;
    }
    return {
      ...emptyDetail(true, windowFrom, windowTo),
      windowDataDays: effectiveWindowDataDays,
      beforeFrom: hasComparison ? beforeFrom : null,
      beforeTo: hasComparison ? beforeTo : null,
      beforeDataDays: hasComparison ? beforeDataDays : 0,
      comparisonLabel,
      matchedSharePct,
    };
  }

  type ItemAccum = {
    menuName: string;
    vhpOutlet: string;
    category: string;
    qty: number;
    sales: number;
    beforeQty: number;
    beforeSales: number;
    matchedPromo: boolean;
  };
  type OutletBucket = {
    vhpOutlet: string;
    isTarget: boolean;
    items: Map<string, ItemAccum>;
  };

  const canSplitDaily =
    entryKind === "promo" &&
    effect.state !== "menu-tidak-cocok" &&
    effect.state !== "menunggu" &&
    matchedDisplayNames.size > 0;
  const splitFrom = chartFrom && chartFrom < windowFrom ? chartFrom : windowFrom;
  const rawSplitTo = chartTo && chartTo > windowTo ? chartTo : windowTo;
  const splitTo = dataUntil && dataUntil < rawSplitTo ? dataUntil : rawSplitTo;
  const dailyItemMap = new Map<string, Map<string, { sales: number; matched: boolean }>>();

  const buckets = new Map<string, OutletBucket>();
  for (const line of eligibleLines) {
    const inWindow = line.saleDate >= windowFrom && line.saleDate <= windowTo;
    const inBefore =
      hasComparison &&
      (comparedDaySet ? comparedDaySet.has(line.saleDate) : line.saleDate >= beforeFrom && line.saleDate <= beforeTo);
    const isTarget = sameOutlet(line.outletName, revenueOutlet);
    const inDailySplit =
      canSplitDaily && isTarget && line.saleDate >= splitFrom && line.saleDate <= splitTo;

    if (!inWindow && !inBefore && !inDailySplit) continue;

    const rawOutlet = line.rawOutletName ?? line.outletName;
    const menuName = displayMenuName(line.description);

    if (inDailySplit) {
      let dayItems = dailyItemMap.get(line.saleDate);
      if (!dayItems) {
        dayItems = new Map();
        dailyItemMap.set(line.saleDate, dayItems);
      }
      const itemKey = `${rawOutlet}|${menuName}`;
      const existing = dayItems.get(itemKey);
      if (existing) {
        existing.sales += line.amount;
      } else {
        dayItems.set(itemKey, { sales: line.amount, matched: matchedDisplayNames.has(menuName) });
      }
    }

    if (!inWindow && !inBefore) continue;

    let bucket = buckets.get(rawOutlet);
    if (!bucket) {
      bucket = { vhpOutlet: rawOutlet, isTarget, items: new Map() };
      buckets.set(rawOutlet, bucket);
    }

    let acc = bucket.items.get(menuName);
    if (!acc) {
      acc = {
        menuName,
        vhpOutlet: rawOutlet,
        category: line.category,
        qty: 0,
        sales: 0,
        beforeQty: 0,
        beforeSales: 0,
        matchedPromo: isTarget && matchedDisplayNames.has(menuName),
      };
      bucket.items.set(menuName, acc);
    } else if (!acc.category && line.category) {
      acc.category = line.category;
    }

    const q = portions(line.description, line.qty);
    if (inWindow) {
      acc.qty += q;
      acc.sales += line.amount;
    }
    if (inBefore) {
      acc.beforeQty += q;
      acc.beforeSales += line.amount;
    }
  }

  const dailySplit: PromoDaySplit[] = [];
  if (canSplitDaily && dailyItemMap.size > 0) {
    const sortedDays = [...dailyItemMap.keys()].sort((a, b) => a.localeCompare(b));
    for (const day of sortedDays) {
      let dayMatched = 0;
      let dayUnmatched = 0;
      for (const acc of dailyItemMap.get(day)!.values()) {
        const s = roundRp(Math.max(0, acc.sales));
        if (acc.matched) dayMatched += s;
        else dayUnmatched += s;
      }
      const dayTotal = dayMatched + dayUnmatched;
      if (dayTotal <= 0) continue;
      dailySplit.push({
        day,
        matchedSales: dayMatched,
        unmatchedSales: dayUnmatched,
        totalSales: dayTotal,
        matchedSharePct: round1((dayMatched / dayTotal) * 100),
      });
    }
  }

  const outletSales: PromoOutletSalesGroup[] = [];
  for (const bucket of buckets.values()) {
    const rawItems: PromoSoldItem[] = [];
    for (const acc of bucket.items.values()) {
      const qty = round2(Math.max(0, acc.qty));
      const sales = roundRp(Math.max(0, acc.sales));
      const beforeQty = hasComparison ? round2(Math.max(0, acc.beforeQty / beforeDivisor)) : null;
      const beforeSales = hasComparison ? roundRp(Math.max(0, acc.beforeSales / beforeDivisor)) : null;
      const dailyAvgQty = effectiveWindowDataDays > 0 ? round2(qty / effectiveWindowDataDays) : null;
      const beforeDailyAvgQty =
        entryKind === "promo" && hasComparison && beforeDataDays > 0 && beforeQty !== null
          ? round2(beforeQty / beforeDataDays)
          : null;
      const soldNow = qty > 0 || sales > 0;
      const soldBeforeMatched = acc.matchedPromo && ((beforeQty ?? 0) > 0 || (beforeSales ?? 0) > 0);
      if (!soldNow && !soldBeforeMatched) continue;
      rawItems.push({
        menuName: acc.menuName,
        vhpOutlet: acc.vhpOutlet,
        category: acc.category,
        qty,
        sales,
        dailyAvgQty,
        beforeQty,
        beforeSales,
        beforeDailyAvgQty,
        matchedPromo: acc.matchedPromo,
        sharePct: null,
      });
    }
    if (rawItems.length === 0) continue;

    const totalQty = round2(rawItems.reduce((s, i) => s + i.qty, 0));
    const totalSales = roundRp(rawItems.reduce((s, i) => s + i.sales, 0));
    const matchedQty = round2(rawItems.filter((i) => i.matchedPromo).reduce((s, i) => s + i.qty, 0));
    const matchedSales = roundRp(rawItems.filter((i) => i.matchedPromo).reduce((s, i) => s + i.sales, 0));
    const itemCount = rawItems.filter((i) => i.qty > 0 || i.sales > 0).length;
    const matchedItemCount = rawItems.filter((i) => i.matchedPromo && (i.qty > 0 || i.sales > 0)).length;
    for (const item of rawItems) {
      item.sharePct = totalSales > 0 ? round1((item.sales / totalSales) * 100) : null;
    }
    sortSoldItems(rawItems);

    outletSales.push({
      vhpOutlet: bucket.vhpOutlet,
      label: vhpOutletLabel(bucket.vhpOutlet),
      isTargetOutlet: bucket.isTarget,
      unitLabel: sameOutlet(bucket.vhpOutlet, "Front Office") ? "malam" : "porsi",
      totalQty,
      totalSales,
      matchedQty,
      matchedSales,
      itemCount,
      matchedItemCount,
      items: rawItems,
    });
  }

  outletSales.sort(
    (a, b) =>
      Number(b.isTargetOutlet) - Number(a.isTargetOutlet) ||
      Number(sameOutlet(b.vhpOutlet, revenueOutlet)) - Number(sameOutlet(a.vhpOutlet, revenueOutlet)) ||
      b.totalSales - a.totalSales ||
      ID_COLLATOR.compare(a.label, b.label),
  );

  // Gabungkan semua sub-outlet target (mis. d'Bistro + Room Service + Banquet) untuk ringkasan tab outlet target.
  const targetGroups = outletSales.filter((g) => g.isTargetOutlet);
  const targetTotalQty = round2(targetGroups.reduce((s, g) => s + g.totalQty, 0));
  const targetTotalSales = roundRp(targetGroups.reduce((s, g) => s + g.totalSales, 0));
  const targetMatchedQty = round2(targetGroups.reduce((s, g) => s + g.matchedQty, 0));
  const targetMatchedSales = roundRp(targetGroups.reduce((s, g) => s + g.matchedSales, 0));
  const targetUnmatchedQty = round2(Math.max(0, targetTotalQty - targetMatchedQty));
  const targetUnmatchedSales = roundRp(Math.max(0, targetTotalSales - targetMatchedSales));
  const targetItemCount = targetGroups.reduce((s, g) => s + g.itemCount, 0);
  const targetMatchedItemCount = targetGroups.reduce((s, g) => s + g.matchedItemCount, 0);
  const targetItems: PromoSoldItem[] = sortSoldItems(
    targetGroups.flatMap((g) =>
      g.items.map((item) => ({
        ...item,
        sharePct: targetTotalSales > 0 ? round1((item.sales / targetTotalSales) * 100) : null,
      })),
    ),
  );

  return {
    windowFrom,
    windowTo,
    windowDataDays: effectiveWindowDataDays,
    beforeFrom: hasComparison ? beforeFrom : null,
    beforeTo: hasComparison ? beforeTo : null,
    beforeDataDays: hasComparison ? beforeDataDays : 0,
    hasData: true,
    comparisonLabel,
    unitLabel,
    totalQty: targetTotalQty,
    totalSales: targetTotalSales,
    matchedQty: targetMatchedQty,
    matchedSales: targetMatchedSales,
    matchedSharePct:
      entryKind === "promo" &&
      effect.state !== "menu-tidak-cocok" &&
      effect.state !== "menunggu" &&
      targetTotalSales > 0
        ? round1((targetMatchedSales / targetTotalSales) * 100)
        : null,
    unmatchedQty: targetUnmatchedQty,
    unmatchedSales: targetUnmatchedSales,
    itemCount: targetItemCount,
    matchedItemCount: targetMatchedItemCount,
    items: targetItems,
    outletSales,
    dailySplit,
  };
}

const titleKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Rentang promo yang sama (outlet, asal, dan judul sama) yang bersinggungan atau bersambung dijadikan satu: kartu situs
 * resmi yang tersimpan ulang di setiap pembacaan, atau satu program yang tercatat dua kali.
 */
function mergedPromos(rows: OwnPromoRow[]): { row: OwnPromoRow; span: PromoSpan }[] {
  const groups = new Map<string, { row: OwnPromoRow; span: PromoSpan }[]>();
  for (const row of rows) {
    const kind: PromoEntryKind = row.entryKind ?? "promo";
    const key = `${row.outlet}|${kind}|${row.origin}|${titleKey(shortTitle(row.title))}`;
    groups.set(key, [...(groups.get(key) ?? []), { row: { ...row, entryKind: kind }, span: promoSpan(row) }]);
  }
  const merged: { row: OwnPromoRow; span: PromoSpan }[] = [];
  for (const items of groups.values()) {
    items.sort((a, b) => a.span.from.localeCompare(b.span.from) || a.span.to.localeCompare(b.span.to) || a.row.id.localeCompare(b.row.id));
    let current = items[0];
    for (const next of items.slice(1)) {
      if (next.span.from <= addDays(current.span.to, 1)) {
        const pickRow =
          (next.row.body?.length ?? 0) > (current.row.body?.length ?? 0) || (!current.row.url && Boolean(next.row.url))
            ? next.row
            : current.row;
        current = {
          row: { ...pickRow, id: current.row.id },
          span: {
            ...current.span,
            basis: current.span.basis === "tertulis" || next.span.basis === "tertulis" ? "tertulis" : current.span.basis,
            to: next.span.to > current.span.to ? next.span.to : current.span.to,
          },
        };
      } else {
        merged.push(current);
        current = next;
      }
    }
    merged.push(current);
  }
  return merged;
}

const ORIGIN_RANK: Record<PromoOrigin, number> = { postingan: 0, situs: 1 };
/** Urutan tampilan: aktif -> akan-datang -> event dalam periode (selalu tampil) -> promo berakhir. */
function laneVisibilityRank(lane: Pick<PromoLane, "lifecycle" | "entryKind">): number {
  if (lane.lifecycle === "aktif") return 0;
  if (lane.lifecycle === "akan-datang") return 1;
  return lane.entryKind === "event" ? 2 : 3;
}

/** Outlet Marketing yang berbagi satu kasir VHP dikelompokkan, berurutan seperti tab outlet. */
function panelGroups(outlet: OutletChoice): OutletKey[][] {
  if (outlet !== "all") return [[outlet]];
  const groups = new Map<string, OutletKey[]>();
  for (const key of OUTLET_KEYS) {
    const name = REVENUE_OUTLET[key];
    groups.set(name, [...(groups.get(name) ?? []), key]);
  }
  return [...groups.values()];
}

/** Panel per outlet untuk periode terpilih: titik grafik, total, dan penanda promo beserta efeknya. */
export function buildOutletPromoPanels(input: {
  charts: RevenueCharts;
  promos: OwnPromoRow[];
  startDate: string;
  endDate: string;
  outlet: OutletChoice;
  /** Baris penjualan per artikel VHP; bila diberikan, efek promo dihitung dari menu yang cocok, bukan total outlet. */
  salesLines?: readonly OutletSalesLine[];
  /** Katalog menu 12 bulan terakhir per nama outlet kasir VHP (untuk membedakan 0 terjual vs menu belum cocok). */
  catalogByOutlet?: ReadonlyMap<string, readonly OutletCatalogMenu[]>;
  /** Tanggal hari ini (WIB, YYYY-MM-DD) untuk menentukan status aktif/berakhir promo secara adaptif. */
  today?: string;
  /** Batas akhir tanggal penjualan artikel yang dimuat (mencegah effectiveDataUntil melampaui batas query salesLines). */
  salesLoadedUntil?: string;
  /** Bila false (mode ringkas Knowledge Graph), melewati perakitan tabel rincian lintas outlet untuk mempercepat eksekusi. */
  includeSalesBreakdown?: boolean;
}): OutletPromoPanel[] {
  const { charts, startDate, endDate, outlet, salesLines, catalogByOutlet, salesLoadedUntil, includeSalesBreakdown = true } = input;
  const referenceDay = input.today ?? endDate;
  const isCurrentPeriod = referenceDay >= startDate && referenceDay <= endDate;
  const comparison = periodComparisonWindow(startDate, endDate);
  const reconciled = reconcileOwnPromos(input.promos).filter((p) => !(p.status === "expired" && !p.end));
  const useMenuAudit = salesLines !== undefined || catalogByOutlet !== undefined;
  const eligibleAllLines = salesLines ? salesLines.filter(isEligibleSalesLine) : undefined;
  // Semua hari kalender yang sudah memiliki unggahan kasir VHP pada properti ini (termasuk hari dengan 0 transaksi di outlet kecil).
  const propertyDataDays = new Set<string>(charts.days.map((d) => d.date));

  return panelGroups(outlet).map((keys) => {
    const revenueOutlet = REVENUE_OUTLET[keys[0]];
    const id = keys.join("+");
    const sharing = OUTLET_KEYS.filter((k) => REVENUE_OUTLET[k] === revenueOutlet);
    const days = charts.days.map((d) => ({
      date: d.date,
      outlets: { [id]: Object.entries(d.outlets).reduce((s, [name, v]) => (sameOutlet(name, revenueOutlet) ? s + v : s), 0) },
    }));
    const { unit, points, lastIndex } = chartPoints({ ...charts, days }, startDate, endDate, id, { extendRunningMonth: false });
    const byDay = new Map(days.map((d) => [d.date, d.outlets[id]]));
    const known = points.filter((p) => p.value !== null);
    const first = points[0]?.start ?? startDate;
    const last = points.at(-1)?.end ?? endDate;

    const outletLines = useMenuAudit
      ? (salesLines ?? []).filter((l) => {
          if (!sameOutlet(l.outletName, revenueOutlet)) return false;
          if (sameOutlet(revenueOutlet, "Front Office")) return l.source === "fo";
          return l.source !== "fo";
        })
      : [];

    const outletDataDays = new Set<string>(propertyDataDays);
    for (const l of outletLines) outletDataDays.add(l.saleDate);

    // Katalog gabungan: 12 bulan terakhir (menu_names) + seluruh artikel yang terbaca pada rentang penjualan.
    const catalogMap = new Map<string, OutletCatalogMenu>();
    if (catalogByOutlet) {
      for (const [name, list] of catalogByOutlet.entries()) {
        if (!sameOutlet(name, revenueOutlet)) continue;
        for (const item of list) catalogMap.set(item.description, item);
      }
    }
    for (const l of outletLines) {
      const existing = catalogMap.get(l.description);
      if (!existing || (!existing.category && l.category)) {
        catalogMap.set(l.description, { description: l.description, category: l.category });
      }
    }
    const outletCatalog = [...catalogMap.values()];
    const outletCatalogKey = useMenuAudit
      ? outletCatalog.map((c) => `${c.description}\u001f${c.category}`).join("\u001e")
      : "";

    const maxSalesDay = outletLines.reduce<string | null>((max, l) => (!max || l.saleDate > max ? l.saleDate : max), null);
    const rawUntil = charts.lastDay ?? maxSalesDay;
    const effectiveDataUntil =
      rawUntil && salesLoadedUntil && salesLoadedUntil < rawUntil ? salesLoadedUntil : rawUntil;

    const lanes: PromoLane[] = [];
    for (const { row: p, span } of mergedPromos(reconciled.filter((p) => keys.includes(p.outlet)))) {
      // Penawaran permanen situs resmi tanpa tanggal tertulis (basis "terlihat") tetap di DB,
      // tetapi tidak dinilai sebagai kampanye bertanggal di grafik Strategy maupun sinyal VHP.
      if (p.origin === "situs" && span.basis === "terlihat") continue;
      // Ditandai bila berjalan di periode terpilih; promo lama yang berakhir sebelum periode otomatis gugur.
      if (span.to < startDate || span.from > endDate) continue;
      const from = points.findIndex((pt) => pt.end >= (span.from > first ? span.from : first));
      const to = points.findLastIndex((pt) => pt.start <= (span.to < last ? span.to : last));
      if (from < 0 || to < from) continue;

      const entryKind: PromoEntryKind = p.entryKind ?? "promo";
      const match =
        entryKind === "promo" && useMenuAudit
          ? matchPromoMenusCached({ outlet: p.outlet, title: p.title, body: p.body }, outletCatalog, outletCatalogKey)
          : null;
      const effect =
        entryKind === "event"
          ? eventRevenueEffect(byDay, span, effectiveDataUntil, comparison)
          : match
            ? promoMenuEffect({
                lines: outletLines,
                outletDataDays,
                match,
                span,
                comparisonWindow: comparison,
                dataUntil: effectiveDataUntil,
              })
            : promoEffect(byDay, span, effectiveDataUntil, comparison);

      const salesDetail = buildPromoSalesDetail({
        entryKind,
        revenueOutlet,
        span,
        effect,
        matchedDescriptions: match?.matchedDescriptions ?? [],
        allSalesLines: salesLines,
        preFilteredEligibleLines: eligibleAllLines,
        includeBreakdown: includeSalesBreakdown,
        chartFrom: first,
        chartTo: last,
        propertyDataDays,
        outletDataDays,
        dataUntil: effectiveDataUntil,
      });

      lanes.push({
        id: p.id,
        entryKind,
        title: shortTitle(p.title),
        outlet: p.outlet,
        outletLabel: OUTLET_LABELS[p.outlet] ?? p.outlet,
        source: p.source,
        url: p.url,
        origin: p.origin,
        lifecycle: promoLifecycle(span, referenceDay, { status: p.status, origin: p.origin, hasExplicitEnd: Boolean(p.end) }),
        span,
        periodText: periodText(p, span),
        from,
        to,
        continuesBefore: span.from < first,
        continuesAfter: span.to > last,
        effect,
        salesDetail,
      });
    }

    lanes.sort(
      (a, b) =>
        laneVisibilityRank(a) - laneVisibilityRank(b) ||
        ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] ||
        b.span.from.localeCompare(a.span.from) ||
        ID_COLLATOR.compare(a.title, b.title),
    );

    return {
      id,
      label: keys.map((k) => OUTLET_LABELS[k] ?? k).join(" dan "),
      revenueOutlet,
      note:
        sharing.length > 1
          ? `Revenue ${sharing.map((k) => OUTLET_LABELS[k] ?? k).join(" dan ")} tercatat sebagai satu outlet kasir VHP (${revenueOutlet}), jadi grafiknya gabungan keduanya.`
          : null,
      comparison,
      unit,
      points,
      lastIndex,
      total: known.length ? known.reduce((s, p) => s + (p.value ?? 0), 0) : null,
      dataUntil: charts.lastDay,
      isCurrentPeriod,
      lanes,
    };
  });
}

const RUPIAH_TOKEN_RE = /\bRp\.?\s*[\d.,]+(?:\s*(?:rb|ribu|k|jt|juta|m|miliar))?\b/gi;
const STANDALONE_RP_RE = /\bRp\.?(?=\s|$|[.,;:)!?])/gi;
const AI_MODEL_RE = /\b(?:versi\s+)?(?:gemini|chatgpt|openai|claude)\b/gi;

/** Menghapus token rupiah, em dash, dan nama mesin AI dari teks bebas agar payload KG/AI 100% patuh ADR-014. */
function sanitizeSignalText(text: string): string {
  return text
    .replace(RUPIAH_TOKEN_RE, "")
    .replace(STANDALONE_RP_RE, "")
    .replace(AI_MODEL_RE, "")
    .replace(/\(\s*(?:\/\s*(?:person|orang|pax|malam|night|paket|net|nett))?\s*\)/gi, "")
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*(?=[.,;:]|$)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/[,;:\s-]+$/g, "")
    .trim();
}

function buildRupiahFreeVerdictSummary(input: {
  entryKind: PromoEntryKind;
  effect: PromoEffect;
  periodRange: string;
  comparisonLabel: string;
  changePct: number | null;
  activeDailyAvgQty: number | null;
  beforeDailyAvgQty: number | null;
  matchedSharePct: number | null;
}): string {
  const { entryKind, effect, periodRange, comparisonLabel, changePct, activeDailyAvgQty, beforeDailyAvgQty, matchedSharePct } = input;
  const pRange = effect.promoFrom <= effect.promoTo ? rangeText(effect.promoFrom, effect.promoTo) : periodRange;
  const partialNote = effect.isPartial ? " (sementara)" : "";
  const unit = effect.unitLabel;
  const shareNote =
    entryKind === "promo" && matchedSharePct !== null ? `, porsi ${formatPct(matchedSharePct)} dari omset outlet` : "";

  if (effect.state === "menu-tidak-cocok") {
    return "Belum ada menu kasir VHP yang cocok untuk menilai dampak promo ini.";
  }
  if (effect.state === "menunggu") {
    return entryKind === "event"
      ? `Menunggu data kasir VHP pada hari event ${pRange}.`
      : `Menunggu data kasir VHP sejak promo mulai (${pRange}).`;
  }
  if (effect.state === "tanpa-pembanding") {
    if (entryKind === "event") {
      return `Tercatat aktivitas penjualan pada hari event ${pRange}, tetapi belum ada data kasir pembanding pada ${comparisonLabel}.`;
    }
    if (activeDailyAvgQty !== null) {
      return `Rata-rata ${fmtAvgQty(activeDailyAvgQty)} ${unit}/hari selama ${pRange}; belum ada data kasir pembanding pada ${comparisonLabel}.`;
    }
    return `Tercatat aktivitas penjualan selama ${pRange}, tetapi belum ada data kasir pembanding pada ${comparisonLabel}.`;
  }
  if (effect.state === "belum-terjual") {
    return entryKind === "event"
      ? `Belum ada transaksi penjualan tercatat pada hari event ${pRange} maupun pembanding ${comparisonLabel}.`
      : `0 ${unit} terjual selama ${pRange} maupun pada pembanding ${comparisonLabel}${partialNote}.`;
  }
  if (effect.state === "baru-terjual") {
    if (entryKind === "event") {
      return `Tercatat transaksi pada hari event ${pRange} dari posisi nihil pada pembanding ${comparisonLabel}${partialNote}.`;
    }
    if (activeDailyAvgQty !== null) {
      return `Baru terjual rata-rata ${fmtAvgQty(activeDailyAvgQty)} ${unit}/hari selama ${pRange} (0 ${unit}/hari pada pembanding ${comparisonLabel})${shareNote}${partialNote}.`;
    }
    return `Tercatat penjualan baru selama ${pRange} dibanding posisi nihil pada pembanding ${comparisonLabel}${partialNote}.`;
  }

  if (changePct !== null) {
    const d = direction(changePct);
    const changeText = d === "sama" ? "sama dengan" : `${d} ${formatPct(Math.abs(changePct))} dibanding`;
    if (entryKind === "event") {
      return `Penjualan harian outlet pada event ${pRange} ${changeText} pembanding ${comparisonLabel}${partialNote}.`;
    }
    if (activeDailyAvgQty !== null && beforeDailyAvgQty !== null) {
      return `Penjualan menu promo selama ${pRange} ${changeText} pembanding ${comparisonLabel} (${fmtAvgQty(activeDailyAvgQty)} vs ${fmtAvgQty(beforeDailyAvgQty)} ${unit}/hari)${shareNote}${partialNote}.`;
    }
    return `Penjualan harian outlet selama promo ${pRange} ${changeText} pembanding ${comparisonLabel}${partialNote}.`;
  }

  return `Pemantauan ${entryKind === "event" ? "event" : "promo"} selama ${pRange} terhadap pembanding ${comparisonLabel}${partialNote}.`;
}

/**
 * Mengekspor sinyal dampak promo dan event media sosial/situs resmi dari panel Audit Promo Outlet
 * dalam format terstruktur 100% BEBAS RUPIAH untuk Knowledge Graph dan grounding AI (ADR-014).
 */
export function summarizeOutletPromoSignals(panels: readonly OutletPromoPanel[]): OutletPromoGraphSignal[] {
  const seenIds = new Set<string>();
  const signals: OutletPromoGraphSignal[] = [];

  for (const panel of panels) {
    for (const lane of panel.lanes) {
      if (seenIds.has(lane.id)) continue;
      seenIds.add(lane.id);

      const isEvent = lane.entryKind === "event";
      const e = lane.effect;
      const changePct = e.changePct !== null && Number.isFinite(e.changePct) ? round1(e.changePct) : null;
      const rawDir = changePct !== null ? direction(changePct) : null;
      const dir: "naik" | "turun" | "sama" | null = rawDir && rawDir !== "tanpa" ? rawDir : null;
      const activeDailyAvgQty =
        !isEvent && e.promoAvgQty !== null && Number.isFinite(e.promoAvgQty) ? round2(e.promoAvgQty) : null;
      const beforeDailyAvgQty =
        !isEvent && e.beforeAvgQty !== null && Number.isFinite(e.beforeAvgQty) ? round2(e.beforeAvgQty) : null;
      const matchedSharePct =
        !isEvent &&
        e.state !== "menu-tidak-cocok" &&
        e.state !== "menunggu" &&
        lane.salesDetail?.matchedSharePct !== undefined &&
        lane.salesDetail.matchedSharePct !== null
          ? round1(lane.salesDetail.matchedSharePct)
          : null;
      const windowFrom = lane.salesDetail?.windowFrom ?? e.promoFrom;
      const windowTo = lane.salesDetail?.windowTo ?? e.promoTo;
      const comparisonLabel =
        lane.salesDetail?.comparisonLabel ??
        comparisonLabelForEffect(lane.entryKind, e, windowFrom, windowTo, true) ??
        panel.comparison.label;
      const matchedMenus = isEvent ? [] : e.matchedMenus.map(sanitizeSignalText).filter(Boolean);
      const cleanTitle = sanitizeSignalText(lane.title) || lane.outletLabel;
      const verdictSummary = sanitizeSignalText(
        buildRupiahFreeVerdictSummary({
          entryKind: lane.entryKind,
          effect: e,
          periodRange: rangeText(lane.span.from, lane.span.to),
          comparisonLabel,
          changePct,
          activeDailyAvgQty,
          beforeDailyAvgQty,
          matchedSharePct,
        }),
      );

      signals.push({
        id: lane.id,
        outletKey: lane.outlet,
        outletLabel: lane.outletLabel,
        revenueOutlet: panel.revenueOutlet,
        entryKind: lane.entryKind,
        title: cleanTitle,
        source: sanitizeSignalText(lane.source),
        origin: lane.origin,
        url: lane.url,
        periodFrom: lane.span.from,
        periodTo: lane.span.to,
        periodText: sanitizeSignalText(lane.periodText),
        lifecycle: lane.lifecycle,
        comparisonFrom: e.beforeFrom,
        comparisonTo: e.beforeTo,
        comparisonLabel: sanitizeSignalText(comparisonLabel),
        effectState: e.state,
        direction: dir,
        changePct,
        unitLabel: isEvent ? null : e.unitLabel,
        activeDailyAvgQty,
        beforeDailyAvgQty,
        matchedSharePct,
        matchedMenus,
        dataUntil: panel.dataUntil,
        verdictSummary,
      });
    }
  }

  return signals;
}
