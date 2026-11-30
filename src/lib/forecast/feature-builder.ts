/**
 * Pembangun matriks fitur multi-faktor harian untuk prediksi revenue Sanghyang Analytics.
 *
 * Prinsip anti-kebocoran (Zero Leakage):
 * 1. Seluruh sumber teramati (VHP aktual, okupansi/ARR, Google Ads, media sosial, tarif kompetitor,
 *    ulasan tamu, TPK BPS, dan berita lokal) disaring ketat `<= dataUntil` sebelum agregasi.
 * 2. Pada tanggal `t`, seluruh fitur lag dan jendela bergulir sumber teramati hanya membaca `<= min(t - 1, dataUntil)`
 *    (untuk berita: `<= min(t, dataUntil)` dengan peluruhan eksponensial wajar ke depan).
 * 3. Untuk proyeksi masa depan (`t > dataUntil`), seluruh fitur lag revenue dihitung secara rekursif
 *    dari riwayat aktual (`<= dataUntil`) ditambah hasil prediksi (`(dataUntil, t - 1]`).
 * 4. Hanya jadwal masa depan yang sah (kalender Indonesia, promo aktif/terjadwal, event terjadwal)
 *    yang dievaluasi langsung pada tanggal `t`.
 */

import {
  addIsoDays,
  buildCalendarFeatures,
  dayOfWeekUtc,
  describeCalendarDrivers,
  diffIsoDays,
  listIsoDays,
  type CalendarFeatureSet,
} from "./calendar-features";
import {
  FORECAST_OUTLETS,
  type DailyNewsArticleInput,
  type ForecastDatasetInput,
  type ForecastOutletName,
  type PromoEventSignalInput,
} from "./types";

export const DEFAULT_TOTAL_ROOMS = 61;

export const FEATURE_NAMES = [
  // Grup A: Kalender & Musiman (23)
  "dow_mon",
  "dow_tue",
  "dow_wed",
  "dow_thu",
  "dow_fri",
  "dow_sat",
  "is_sat_sun",
  "is_fri_sat",
  "is_national_holiday",
  "is_cuti_bersama",
  "is_holiday_eve",
  "is_long_weekend",
  "is_school_holiday",
  "is_ramadan",
  "is_nataru",
  "is_payday_window",
  "fourier_yr_sin1",
  "fourier_yr_cos1",
  "fourier_yr_sin2",
  "fourier_yr_cos2",
  "fourier_mo_sin1",
  "fourier_mo_cos1",
  "time_trend",
  // Grup B: Lag Revenue VHP Rekursif (12)
  "log_lag_1",
  "log_lag_7",
  "log_lag_14",
  "log_lag_21",
  "log_lag_28",
  "log_roll_mean_7",
  "log_roll_mean_14",
  "log_roll_mean_28",
  "log_ewma_7",
  "log_same_dow_median_4w",
  "log_total_lag_7",
  "log_total_roll_14",
  // Grup C: Okupansi & ARR Kamar (3)
  "occ_rate_lag_7",
  "occ_rate_roll_14",
  "arr_log_roll_14",
  // Grup D: Promo & Event Sanghyang Aktif/Terjadwal (5)
  "has_active_promo",
  "active_promo_count",
  "max_discount_pct",
  "has_scheduled_event",
  "property_has_event",
  // Grup E: Google Ads & Media Sosial (5)
  "ads_spend_7d_log",
  "ads_clicks_7d_log",
  "ads_contacts_7d_log",
  "social_posts_7d",
  "social_engagement_7d_log",
  // Grup F: Kompetitor, Ulasan Tamu, & TPK BPS (6)
  "competitor_promo_pressure",
  "competitor_rate_log",
  "own_review_volume_30d_log",
  "own_review_rating_30d",
  "own_review_positive_share_30d",
  "bps_tpk_pct",
  // Grup G: Berita Lokal Anyer-Banten & Shock Bencana Krakatau (4)
  "news_disaster_risk_7d",
  "news_disaster_risk_14d",
  "news_tourism_positive_7d",
  "news_relevant_volume_7d",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

export const FEATURE_INDEX: Record<FeatureName, number> = Object.fromEntries(
  FEATURE_NAMES.map((name, idx) => [name, idx]),
) as Record<FeatureName, number>;

// Wilayah lokal sasaran Anyer-Banten & Selat Sunda.
const LOCAL_REGION_RE =
  /\b(anyer|anyer\s*lor|cinangka|carita|cilegon|banten|pandeglang|selat\s*sunda|anak\s*krakatau|merak|labuan|tanjung\s*lesung|karang\s*bolong|cikoneng|serang)\b/i;

// Wilayah luar yang sering memicu kecocokan palsu (mis. "Pantai Serang Blitar", "Kalimalang Bekasi").
const OUTSIDE_REGION_RE =
  /\b(blitar|jawa\s*timur|jatim|jawa\s*tengah|jateng|surakarta|solo|bekasi|kalimalang|bali|lombok|aceh|sumatera\s*utara|sumatera\s*barat|kalimantan|sulawesi|papua|maluku|ambon|garut|surabaya|medan|makassar|yogyakarta|jogja|banyuwangi|malang|semarang)\b/i;

// Entitas industri Cilegon yang memuat kata "Krakatau" tetapi BUKAN gunung berapi (67+ artikel bisnis baja di Nov).
const KRAKATAU_INDUSTRY_RE =
  /\b(krakatau\s*(steel|posco|industrial|tirta|bandar|medika|daya|engineering|nippon|wajatama|sarana|jovo|pipe|it|niaga|jaya|logistik)|pt\s*krakatau|kies)\b/i;

const VOLCANO_KRAKATAU_RE = /\b(gunung\s*anak\s*krakatau|anak\s*krakatau)\b/i;

const VOLCANO_CRISIS_RE =
  /\b(erupsi|meletus|abu\s*vulkanik|gempa|tsunami|status\s*(siaga|awas|waspada)|kolom\s*abu|lontaran|mitigasi\s*dampak\s*erupsi|terancam|anjlok|masker)\b/i;

const VOLCANO_RECOVERY_RE =
  /\b(turun\s*(?:ke\s*level|status)|tidak\s*picu\s*tsunami|wisata\s*mulai\s*dibuka|aman\s*dikunjungi|kondusif|normal\s*kembali|pulih\s*kembali)\b/i;

const DISASTER_HAZARD_RE =
  /\b(bencana|gempa|tsunami|gelombang\s*tinggi|ombak\s*besar|cuaca\s*ekstrem|badai|angin\s*kencang|banjir|longsor|abrasi|tutup\s*akses|akses\s*wisata\s*terputus|macet\s*parah|kemacetan|pengendara\s*diminta\s*waspada|kunjungan\s*.*anjlok|wisata\s*.*terancam|insiden)\b/i;

const TOURISM_POSITIVE_RE =
  /\b(festival|event|konser|pagelaran|wisata\s*bahari|pesona\s*pantai|staycation|liburan|promosi\s*wisata|ramai\s*dikunjungi|media\s*drive|calender\s*of\s*event|calendar\s*of\s*event|nataru|tahun\s*baru|natal|destinasi\s*wisata|wisatawan\s*kunjungi|kuliner\s*anyer)\b/i;

// Pra-hitung bobot peluruhan eksponensial berita (setengah-umur 3,5 hari jangka pendek dan 7 hari meluruh halus hingga 30 hari).
const DECAY_7 = Float64Array.from({ length: 8 }, (_, age) => Math.exp((-Math.LN2 * age) / 3.5));
const DECAY_30 = Float64Array.from({ length: 31 }, (_, age) => Math.exp((-Math.LN2 * age) / 7.0));

export interface ClassifiedNewsArticle {
  publishedDate: string;
  isLocalRelevant: boolean;
  disasterSeverity: number;
  tourismPositive: number;
}

/**
 * Mengklasifikasikan satu berita ke skor risiko bencana Anyer-Banten (termasuk Gunung Anak Krakatau)
 * dan skor pariwisata positif secara deterministik, sambil menyaring derau luar daerah & industri.
 */
export function classifyNewsArticle(article: DailyNewsArticleInput): ClassifiedNewsArticle {
  const publishedDate = article.publishedDate.slice(0, 10);
  const text = `${article.title ?? ""} ${article.description ?? ""}`.trim();
  if (!text) {
    return { publishedDate, isLocalRelevant: false, disasterSeverity: 0, tourismPositive: 0 };
  }

  if (article.readStatus === "di_luar_radius") {
    return { publishedDate, isLocalRelevant: false, disasterSeverity: 0, tourismPositive: 0 };
  }
  const hasAnyerCore = /\b(anyer|cinangka|carita|selat\s*sunda|anak\s*krakatau|banten|cilegon|pandeglang)\b/i.test(text);
  if (OUTSIDE_REGION_RE.test(text) && !hasAnyerCore) {
    return { publishedDate, isLocalRelevant: false, disasterSeverity: 0, tourismPositive: 0 };
  }

  const isLocalRelevant =
    article.readStatus === "relevan" ||
    (article.distanceKm !== undefined && article.distanceKm !== null && article.distanceKm <= 35) ||
    LOCAL_REGION_RE.test(text);

  if (!isLocalRelevant) {
    return { publishedDate, isLocalRelevant: false, disasterSeverity: 0, tourismPositive: 0 };
  }

  let disasterSeverity = 0;
  let recoveryPositive = false;
  const isIndustryKrakatau = KRAKATAU_INDUSTRY_RE.test(text) && !VOLCANO_KRAKATAU_RE.test(text);

  if (!isIndustryKrakatau && VOLCANO_KRAKATAU_RE.test(text)) {
    if (VOLCANO_RECOVERY_RE.test(text)) {
      // Berita penurunan status / pemulihan dipisahkan ke sinyal positif (rekomendasi riset #112).
      disasterSeverity = 0;
      recoveryPositive = true;
    } else if (VOLCANO_CRISIS_RE.test(text)) {
      disasterSeverity = /abu\s*vulkanik|anjlok|terancam|tsunami|status\s*(siaga|awas)/i.test(text) ? 2.0 : 1.5;
    } else {
      disasterSeverity = 0.6;
    }
  } else if (!isIndustryKrakatau && DISASTER_HAZARD_RE.test(text)) {
    if (VOLCANO_RECOVERY_RE.test(text)) {
      disasterSeverity = 0;
      recoveryPositive = true;
    } else {
      disasterSeverity = /\b(gempa|tsunami|gelombang\s*tinggi|banjir|longsor|badai|cuaca\s*ekstrem|tutup\s*akses)\b/i.test(text)
        ? 1.2
        : 0.8;
    }
  }

  const hasTourismPos =
    !isIndustryKrakatau && (recoveryPositive || (disasterSeverity === 0 && TOURISM_POSITIVE_RE.test(text)));
  const tourismPositive = hasTourismPos ? 1.0 : 0;

  return {
    publishedDate,
    isLocalRelevant: !isIndustryKrakatau,
    disasterSeverity,
    tourismPositive,
  };
}

export interface DailyOutletPromoFeature {
  hasActivePromo: number;
  activePromoCount: number;
  maxDiscountPct: number;
  hasScheduledEvent: number;
  promoTitles: string[];
  eventTitles: string[];
}

export interface DailyExogenousDay {
  date: string;
  calendar: CalendarFeatureSet;
  calendarDrivers: string[];
  occRateLag7: number;
  occRateRoll14: number;
  arrLogRoll14: number;
  adsSpend7dLog: number;
  adsClicks7dLog: number;
  adsContacts7dLog: number;
  competitorPromoPressure: number;
  competitorRateLog: number;
  ownReviewVolume30dLog: number;
  ownReviewRating30d: number;
  ownReviewPositiveShare30d: number;
  bpsTpkPct: number;
  newsDisasterRisk7d: number;
  newsDisasterRisk14d: number;
  newsTourismPositive7d: number;
  newsRelevantVolume7d: number;
  propertyHasEvent: number;
  byOutletPromo: Record<ForecastOutletName, DailyOutletPromoFeature>;
  byOutletSocial: Record<ForecastOutletName, { posts7d: number; engagement7dLog: number }>;
}

export interface DailyExogenousSeries {
  dataUntil: string;
  byDate: Map<string, DailyExogenousDay>;
  coverage: {
    hasNewsData: boolean;
    hasPromoData: boolean;
    hasAdsData: boolean;
    hasOccupancyData: boolean;
    hasCompetitorData: boolean;
    hasReviewData: boolean;
    hasTpkData: boolean;
  };
}

function emptyPromoFeature(): DailyOutletPromoFeature {
  return {
    hasActivePromo: 0,
    activePromoCount: 0,
    maxDiscountPct: 0,
    hasScheduledEvent: 0,
    promoTitles: [],
    eventTitles: [],
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median cepat tanpa alokasi array untuk 0..4 sampel lag hari pekan yang sama. */
function medianUpTo4(
  a: number | undefined,
  b: number | undefined,
  c: number | undefined,
  d: number | undefined,
  fallback: number,
): number {
  let n = 0;
  let v0 = 0;
  let v1 = 0;
  let v2 = 0;
  let v3 = 0;
  if (a !== undefined && Number.isFinite(a)) {
    v0 = a;
    n = 1;
  }
  if (b !== undefined && Number.isFinite(b)) {
    if (n === 0) v0 = b;
    else v1 = b;
    n++;
  }
  if (c !== undefined && Number.isFinite(c)) {
    if (n === 0) v0 = c;
    else if (n === 1) v1 = c;
    else v2 = c;
    n++;
  }
  if (d !== undefined && Number.isFinite(d)) {
    if (n === 0) v0 = d;
    else if (n === 1) v1 = d;
    else if (n === 2) v2 = d;
    else v3 = d;
    n++;
  }
  if (n === 0) return fallback;
  if (n === 1) return v0;
  if (n === 2) return (v0 + v1) * 0.5;
  if (n === 3) {
    if (v0 > v1) { const t = v0; v0 = v1; v1 = t; }
    if (v1 > v2) { const t = v1; v1 = v2; v2 = t; }
    if (v0 > v1) { const t = v0; v0 = v1; v1 = t; }
    return v1;
  }
  // Sorting network 4 elemen (5 perbandingan).
  if (v0 > v1) { const t = v0; v0 = v1; v1 = t; }
  if (v2 > v3) { const t = v2; v2 = v3; v3 = t; }
  if (v0 > v2) { const t = v0; v0 = v2; v2 = t; }
  if (v1 > v3) { const t = v1; v1 = v3; v3 = t; }
  return (v1 + v2) * 0.5;
}

function buildPrefixSum(arr: Float64Array): Float64Array {
  const pre = new Float64Array(arr.length + 1);
  for (let i = 0; i < arr.length; i++) pre[i + 1] = pre[i] + arr[i];
  return pre;
}

function rangeSum(pre: Float64Array, lo: number, hi: number): number {
  const a = Math.max(0, lo);
  const b = Math.min(pre.length - 2, hi);
  if (b < a) return 0;
  return pre[b + 1] - pre[a];
}

/**
 * Membangun seluruh sinyal eksogen harian dari `startDate` s.d. `endDate` dengan batas ketat `<= dataUntil`
 * untuk seluruh data teramati (nol kebocoran data masa depan!), dioptimasi dengan array indeks & prefix sum O(1).
 */
export function buildDailyExogenousSeries(
  dataset: ForecastDatasetInput,
  startDate: string,
  endDate: string,
): DailyExogenousSeries {
  const dataUntil = dataset.dataUntil;
  const totalRooms = Math.max(1, dataset.totalRooms ?? DEFAULT_TOTAL_ROOMS);

  // Buffer 35 hari sebelum startDate agar seluruh jendela 7/14/30 hari bisa dihitung dengan indeks O(1).
  const bufStart = addIsoDays(startDate, -35);
  const timeline = listIsoDays(bufStart, endDate);
  const N = timeline.length;
  const idxOf = (iso: string) => diffIsoDays(bufStart, iso);
  const dataUntilIdx = Math.min(N - 1, idxOf(dataUntil));

  // Array harian terindeks (diisi STRICTLY <= dataUntil!).
  const occRate = new Float64Array(N);
  const occPresent = new Float64Array(N);
  const arrVal = new Float64Array(N);
  const arrPresent = new Float64Array(N);
  let occCount = 0;
  for (const row of dataset.occupancy) {
    if (row.date > dataUntil) continue;
    const i = idxOf(row.date);
    if (i < 0 || i >= N) continue;
    occCount++;
    occRate[i] = Math.min(1, Math.max(0, row.rooms / totalRooms));
    occPresent[i] = 1;
    if (row.rooms > 0) {
      arrVal[i] = Math.max(0, (row.lodging + row.pkg) / row.rooms);
      arrPresent[i] = 1;
    }
  }

  const adsCost = new Float64Array(N);
  const adsClicks = new Float64Array(N);
  const adsContacts = new Float64Array(N);
  let adsCount = 0;
  for (const row of dataset.adsDaily) {
    if (row.date > dataUntil) continue;
    const i = idxOf(row.date);
    if (i < 0 || i >= N) continue;
    adsCount++;
    adsCost[i] += Math.max(0, row.cost);
    adsClicks[i] += Math.max(0, row.clicks);
    adsContacts[i] += Math.max(0, row.contacts);
  }

  const socialPostsByOutlet: Record<ForecastOutletName, Float64Array> = Object.fromEntries(
    FORECAST_OUTLETS.map((o) => [o, new Float64Array(N)]),
  ) as Record<ForecastOutletName, Float64Array>;
  const socialEngByOutlet: Record<ForecastOutletName, Float64Array> = Object.fromEntries(
    FORECAST_OUTLETS.map((o) => [o, new Float64Array(N)]),
  ) as Record<ForecastOutletName, Float64Array>;
  for (const row of dataset.socialDaily) {
    if (row.date > dataUntil) continue;
    const i = idxOf(row.date);
    if (i < 0 || i >= N) continue;
    socialPostsByOutlet[row.outlet][i] += Math.max(0, row.postCount);
    socialEngByOutlet[row.outlet][i] += Math.max(0, row.engagement);
  }

  // Seluruh sinyal kompetitor (promo aktif & tarif kamar) disaring ketat <= dataUntil dan dipakai carry-forward <= obsCapIdx.
  const compPromoObserved: Array<{ idx: number; count: number }> = [];
  const compRateObserved: Array<{ idx: number; avgRate: number }> = [];
  for (const row of dataset.competitorDaily) {
    if (row.date > dataUntil) continue;
    const i = idxOf(row.date);
    if (i < 0 || i >= N) continue;
    compPromoObserved.push({ idx: i, count: Math.max(0, row.activePromoCount) });
    if (row.avgRate !== null && Number.isFinite(row.avgRate) && row.avgRate > 0) {
      compRateObserved.push({ idx: i, avgRate: row.avgRate });
    }
  }
  compPromoObserved.sort((a, b) => a.idx - b.idx);
  compRateObserved.sort((a, b) => a.idx - b.idx);

  const revCnt = new Float64Array(N);
  const revRatingSum = new Float64Array(N);
  const revRatingW = new Float64Array(N);
  const revPosSum = new Float64Array(N);
  let revTotal = 0;
  for (const row of dataset.reviewsDaily) {
    if (row.date > dataUntil) continue;
    const i = idxOf(row.date);
    if (i < 0 || i >= N) continue;
    const cnt = Math.max(0, row.ownReviewCount);
    revTotal += cnt;
    revCnt[i] += cnt;
    if (row.ownAvgRating !== null && cnt > 0) {
      revRatingSum[i] += row.ownAvgRating * cnt;
      revRatingW[i] += cnt;
    }
    revPosSum[i] += (row.ownPositiveShare ?? 0) * cnt;
  }

  const newsDis = new Float64Array(N);
  const newsPos = new Float64Array(N);
  const newsVol = new Float64Array(N);
  let relevantNewsCount = 0;
  for (const raw of dataset.newsArticles) {
    const pubDate = raw.publishedDate.slice(0, 10);
    if (pubDate > dataUntil) continue;
    const i = idxOf(pubDate);
    if (i < 0 || i >= N) continue;
    const cls = classifyNewsArticle(raw);
    if (!cls.isLocalRelevant && cls.disasterSeverity === 0 && cls.tourismPositive === 0) continue;
    relevantNewsCount++;
    newsDis[i] += cls.disasterSeverity;
    newsPos[i] += cls.tourismPositive;
    // Jangan campurkan berita bencana ke volume berita pariwisata umum agar tidak terjadi kolinearitas (#112).
    if (cls.disasterSeverity === 0) {
      newsVol[i] += 1;
    }
  }

  // Prefix sums O(1) untuk seluruh jendela bergulir.
  const preOcc = buildPrefixSum(occRate);
  const preOccCnt = buildPrefixSum(occPresent);
  const preArr = buildPrefixSum(arrVal);
  const preArrCnt = buildPrefixSum(arrPresent);
  const preAdsCost = buildPrefixSum(adsCost);
  const preAdsClicks = buildPrefixSum(adsClicks);
  const preAdsContacts = buildPrefixSum(adsContacts);
  const preRevCnt = buildPrefixSum(revCnt);
  const preRevRatSum = buildPrefixSum(revRatingSum);
  const preRevRatW = buildPrefixSum(revRatingW);
  const preRevPos = buildPrefixSum(revPosSum);
  const preSocialPosts = Object.fromEntries(
    FORECAST_OUTLETS.map((o) => [o, buildPrefixSum(socialPostsByOutlet[o])]),
  ) as Record<ForecastOutletName, Float64Array>;
  const preSocialEng = Object.fromEntries(
    FORECAST_OUTLETS.map((o) => [o, buildPrefixSum(socialEngByOutlet[o])]),
  ) as Record<ForecastOutletName, Float64Array>;

  // Median okupansi per hari pekan (28 hari terakhir <= dataUntil) untuk fallback lag-7 saat h=8..30.
  const recentDowOcc: number[][] = Array.from({ length: 7 }, () => []);
  for (let k = 0; k < 28; k++) {
    const idx = dataUntilIdx - k;
    if (idx < 0 || idx >= N || occPresent[idx] === 0) continue;
    recentDowOcc[dayOfWeekUtc(timeline[idx])].push(occRate[idx]);
  }
  const dowOccFallback = recentDowOcc.map((vals) => median(vals));

  const tpkSorted = [...dataset.tpkMonthly]
    .filter((t) => t.period.slice(0, 10) <= dataUntil && Number.isFinite(t.valuePct) && t.valuePct > 0)
    .sort((a, b) => a.period.localeCompare(b.period));

  const promosByOutlet = new Map<ForecastOutletName, PromoEventSignalInput[]>();
  for (const o of FORECAST_OUTLETS) promosByOutlet.set(o, []);
  for (const p of dataset.promosAndEvents) {
    const list = promosByOutlet.get(p.outlet);
    if (list) list.push(p);
  }

  const byDate = new Map<string, DailyExogenousDay>();
  let compPromoPtr = -1;
  let latestCompPromo = 0;
  let compRatePtr = -1;
  let latestCompRate = 0;

  const startIdx = Math.max(0, idxOf(startDate));
  for (let i = startIdx; i < N; i++) {
    const d = timeline[i];
    const obsCapIdx = i <= dataUntilIdx ? i - 1 : dataUntilIdx;
    const newsCapIdx = i <= dataUntilIdx ? i : dataUntilIdx;

    // Okupansi lag 7 hari (0 kebocoran saat lag7 > dataUntil).
    const lag7Idx = i - 7;
    const occRateLag7 =
      lag7Idx >= 0 && lag7Idx <= dataUntilIdx && occPresent[lag7Idx] > 0
        ? occRate[lag7Idx]
        : dowOccFallback[dayOfWeekUtc(d)];

    const occSum14 = rangeSum(preOcc, obsCapIdx - 13, obsCapIdx);
    const occCnt14 = rangeSum(preOccCnt, obsCapIdx - 13, obsCapIdx);
    const arrSum14 = rangeSum(preArr, obsCapIdx - 13, obsCapIdx);
    const arrCnt14 = rangeSum(preArrCnt, obsCapIdx - 13, obsCapIdx);
    const occRateRoll14 = occCnt14 > 0 ? occSum14 / occCnt14 : occRateLag7;
    const arrLogRoll14 = arrCnt14 > 0 ? Math.log1p(arrSum14 / arrCnt14) : 0;

    const adsCost7 = rangeSum(preAdsCost, obsCapIdx - 6, obsCapIdx);
    const adsClicks7 = rangeSum(preAdsClicks, obsCapIdx - 6, obsCapIdx);
    const adsContacts7 = rangeSum(preAdsContacts, obsCapIdx - 6, obsCapIdx);

    while (compPromoPtr + 1 < compPromoObserved.length && compPromoObserved[compPromoPtr + 1].idx <= obsCapIdx) {
      compPromoPtr++;
      latestCompPromo = compPromoObserved[compPromoPtr].count;
    }
    while (compRatePtr + 1 < compRateObserved.length && compRateObserved[compRatePtr + 1].idx <= obsCapIdx) {
      compRatePtr++;
      latestCompRate = compRateObserved[compRatePtr].avgRate;
    }
    const compPromoVal = latestCompPromo;

    const revCnt30 = rangeSum(preRevCnt, obsCapIdx - 29, obsCapIdx);
    const revRatSum30 = rangeSum(preRevRatSum, obsCapIdx - 29, obsCapIdx);
    const revRatW30 = rangeSum(preRevRatW, obsCapIdx - 29, obsCapIdx);
    const revPos30 = rangeSum(preRevPos, obsCapIdx - 29, obsCapIdx);

    const newsCapIso = newsCapIdx >= 0 && newsCapIdx < N ? timeline[newsCapIdx] : dataUntil;
    let bpsTpkPct = 0;
    for (let t = tpkSorted.length - 1; t >= 0; t--) {
      if (tpkSorted[t].period.slice(0, 10) <= newsCapIso) {
        bpsTpkPct = tpkSorted[t].valuePct / 100;
        break;
      }
    }
    if (bpsTpkPct === 0 && tpkSorted.length > 0) bpsTpkPct = tpkSorted[0].valuePct / 100;

    // Berita lokal Anyer-Banten (peluruhan eksponensial mulus hingga 30 hari, 100% hanya terbit <= newsCapIdx!).
    let disaster7 = 0;
    let disaster14 = 0;
    let positive7 = 0;
    let volume7 = 0;
    for (let age = 0; age <= 30; age++) {
      const pIdx = i - age;
      if (pIdx < 0 || pIdx > newsCapIdx) continue;
      if (newsDis[pIdx] > 0) {
        disaster14 += newsDis[pIdx] * DECAY_30[age];
        if (age <= 7) disaster7 += newsDis[pIdx] * DECAY_7[age];
      }
      if (age <= 7) {
        if (newsPos[pIdx] > 0) positive7 += newsPos[pIdx] * DECAY_7[age];
        volume7 += newsVol[pIdx];
      }
    }

    const byOutletPromo = {} as Record<ForecastOutletName, DailyOutletPromoFeature>;
    const byOutletSocial = {} as Record<ForecastOutletName, { posts7d: number; engagement7dLog: number }>;
    let propertyHasEvent = 0;

    for (const outlet of FORECAST_OUTLETS) {
      const pf = emptyPromoFeature();
      const items = promosByOutlet.get(outlet) ?? [];
      for (let k = 0; k < items.length; k++) {
        const item = items[k];
        if (d >= item.start && d <= item.end) {
          if (item.entryKind === "event") {
            pf.hasScheduledEvent = 1;
            propertyHasEvent = 1;
            if (pf.eventTitles.length < 2) pf.eventTitles.push(item.title);
          } else {
            pf.hasActivePromo = 1;
            pf.activePromoCount += 1;
            if (item.discountPct !== null && Number.isFinite(item.discountPct)) {
              pf.maxDiscountPct = Math.max(pf.maxDiscountPct, Math.min(1, Math.max(0, item.discountPct / 100)));
            }
            if (pf.promoTitles.length < 2) pf.promoTitles.push(item.title);
          }
        }
      }
      byOutletPromo[outlet] = pf;
      byOutletSocial[outlet] = {
        posts7d: Math.log1p(rangeSum(preSocialPosts[outlet], obsCapIdx - 6, obsCapIdx)),
        engagement7dLog: Math.log1p(rangeSum(preSocialEng[outlet], obsCapIdx - 6, obsCapIdx)),
      };
    }

    byDate.set(d, {
      date: d,
      calendar: buildCalendarFeatures(d),
      calendarDrivers: describeCalendarDrivers(d),
      occRateLag7,
      occRateRoll14,
      arrLogRoll14,
      adsSpend7dLog: Math.log1p(adsCost7),
      adsClicks7dLog: Math.log1p(adsClicks7),
      adsContacts7dLog: Math.log1p(adsContacts7),
      competitorPromoPressure: Math.log1p(compPromoVal),
      competitorRateLog: latestCompRate > 0 ? Math.log1p(latestCompRate) : 0,
      ownReviewVolume30dLog: Math.log1p(revCnt30),
      ownReviewRating30d: revRatW30 > 0 ? revRatSum30 / revRatW30 : 0,
      ownReviewPositiveShare30d: revCnt30 > 0 ? revPos30 / revCnt30 : 0,
      bpsTpkPct,
      newsDisasterRisk7d: Math.log1p(disaster7),
      newsDisasterRisk14d: Math.log1p(disaster14),
      newsTourismPositive7d: Math.log1p(positive7),
      newsRelevantVolume7d: Math.log1p(volume7),
      propertyHasEvent,
      byOutletPromo,
      byOutletSocial,
    });
  }

  return {
    dataUntil,
    byDate,
    coverage: {
      hasNewsData: relevantNewsCount > 0,
      hasPromoData: dataset.promosAndEvents.length > 0,
      hasAdsData: adsCount > 0,
      hasOccupancyData: occCount > 0,
      hasCompetitorData: compRateObserved.length > 0 || compPromoObserved.length > 0,
      hasReviewData: revTotal > 0,
      hasTpkData: tpkSorted.length > 0,
    },
  };
}

/** Deret terindeks cepat untuk menghitung fitur lag rekursif dalam O(1) tanpa alokasi tanggal string. */
export interface IndexedRevenueHistory {
  startDate: string;
  values: Float64Array;
  present: Uint8Array;
}

export function createIndexedHistory(startDate: string, length: number, source: Map<string, number>, maxDate: string): IndexedRevenueHistory {
  const values = new Float64Array(length);
  const present = new Uint8Array(length);
  for (const [d, v] of source) {
    if (d > maxDate) continue;
    const idx = diffIsoDays(startDate, d);
    if (idx >= 0 && idx < length && Number.isFinite(v)) {
      values[idx] = Math.max(0, v);
      present[idx] = 1;
    }
  }
  return { startDate, values, present };
}

export interface FeatureVectorResult {
  values: number[];
  drivers: string[];
}

function rollingMeanLogIndexed(hist: IndexedRevenueHistory, idx: number, windowDays: number, fallbackVal: number): number {
  let sum = 0;
  let count = 0;
  const lo = Math.max(0, idx - windowDays);
  for (let i = lo; i < idx; i++) {
    if (hist.present[i]) {
      sum += hist.values[i];
      count++;
    }
  }
  return Math.log1p(count > 0 ? sum / count : Math.max(0, fallbackVal));
}

function ewmaLogIndexed(hist: IndexedRevenueHistory, idx: number, windowDays: number, alpha: number, fallbackVal: number): number {
  let ewma: number | null = null;
  const lo = Math.max(0, idx - windowDays);
  for (let i = lo; i < idx; i++) {
    if (!hist.present[i]) continue;
    const clean = hist.values[i];
    ewma = ewma === null ? clean : alpha * clean + (1 - alpha) * ewma;
  }
  return Math.log1p(ewma ?? Math.max(0, fallbackVal));
}

function rollingMeanLogMap(series: Map<string, number>, date: string, windowDays: number, fallbackVal: number): number {
  let sum = 0;
  let count = 0;
  for (let k = 1; k <= windowDays; k++) {
    const v = series.get(addIsoDays(date, -k));
    if (v !== undefined && Number.isFinite(v)) {
      sum += Math.max(0, v);
      count++;
    }
  }
  return Math.log1p(count > 0 ? sum / count : Math.max(0, fallbackVal));
}

function ewmaLogMap(series: Map<string, number>, date: string, windowDays: number, alpha: number, fallbackVal: number): number {
  let ewma: number | null = null;
  for (let k = windowDays; k >= 1; k--) {
    const v = series.get(addIsoDays(date, -k));
    if (v === undefined || !Number.isFinite(v)) continue;
    const clean = Math.max(0, v);
    ewma = ewma === null ? clean : alpha * clean + (1 - alpha) * ewma;
  }
  return Math.log1p(ewma ?? Math.max(0, fallbackVal));
}

/**
 * Membangun vektor 58 fitur untuk satu `(outlet, date)` menggunakan riwayat lag STRICTLY `< date`.
 * Mendukung jalur cepat terindeks (`outletIndexed`, `totalIndexed`, `dayIndex`) sekaligus peta biasa.
 */
export function buildFeatureVectorForDate(params: {
  outlet: ForecastOutletName;
  date: string;
  dataUntil: string;
  outletSeries?: Map<string, number>;
  totalSeries?: Map<string, number>;
  outletIndexed?: IndexedRevenueHistory;
  totalIndexed?: IndexedRevenueHistory;
  dayIndex?: number;
  exogenous: DailyExogenousSeries;
  outletFallbackMean?: number;
  totalFallbackMean?: number;
  skipDrivers?: boolean;
}): FeatureVectorResult {
  const { outlet, date, exogenous } = params;
  const exo = exogenous.byDate.get(date);
  const cal = exo?.calendar ?? buildCalendarFeatures(date);
  const fallback = params.outletFallbackMean ?? 0;
  const totalFallback = params.totalFallbackMean ?? 0;

  let lag1: number | undefined;
  let lag7: number | undefined;
  let lag14: number | undefined;
  let lag21: number | undefined;
  let lag28: number | undefined;
  let sameDowMed: number;
  let logRoll7: number;
  let logRoll14: number;
  let logRoll28: number;
  let logEwma7: number;
  let totalLag7: number;
  let logTotalRoll14: number;

  if (params.outletIndexed && params.totalIndexed && params.dayIndex !== undefined) {
    const oH = params.outletIndexed;
    const tH = params.totalIndexed;
    const idx = params.dayIndex;
    const readLag = (h: IndexedRevenueHistory, offset: number): number | undefined => {
      const k = idx - offset;
      return k >= 0 && k < idx && h.present[k] ? h.values[k] : undefined;
    };
    lag1 = readLag(oH, 1);
    lag7 = readLag(oH, 7);
    lag14 = readLag(oH, 14);
    lag21 = readLag(oH, 21);
    lag28 = readLag(oH, 28);
    sameDowMed = medianUpTo4(lag7, lag14, lag21, lag28, fallback);
    logRoll7 = rollingMeanLogIndexed(oH, idx, 7, sameDowMed);
    logRoll14 = rollingMeanLogIndexed(oH, idx, 14, sameDowMed);
    logRoll28 = rollingMeanLogIndexed(oH, idx, 28, sameDowMed);
    logEwma7 = ewmaLogIndexed(oH, idx, 14, 0.28, sameDowMed);
    totalLag7 = readLag(tH, 7) ?? totalFallback;
    logTotalRoll14 = rollingMeanLogIndexed(tH, idx, 14, totalFallback);
  } else {
    const oMap = params.outletSeries ?? new Map<string, number>();
    const tMap = params.totalSeries ?? new Map<string, number>();
    lag1 = oMap.get(addIsoDays(date, -1));
    lag7 = oMap.get(addIsoDays(date, -7));
    lag14 = oMap.get(addIsoDays(date, -14));
    lag21 = oMap.get(addIsoDays(date, -21));
    lag28 = oMap.get(addIsoDays(date, -28));
    sameDowMed = medianUpTo4(lag7, lag14, lag21, lag28, fallback);
    logRoll7 = rollingMeanLogMap(oMap, date, 7, sameDowMed);
    logRoll14 = rollingMeanLogMap(oMap, date, 14, sameDowMed);
    logRoll28 = rollingMeanLogMap(oMap, date, 28, sameDowMed);
    logEwma7 = ewmaLogMap(oMap, date, 14, 0.28, sameDowMed);
    totalLag7 = tMap.get(addIsoDays(date, -7)) ?? totalFallback;
    logTotalRoll14 = rollingMeanLogMap(tMap, date, 14, totalFallback);
  }

  const logLag1 = Math.log1p(Math.max(0, lag1 ?? sameDowMed));
  const logLag7 = Math.log1p(Math.max(0, lag7 ?? sameDowMed));
  const logLag14 = Math.log1p(Math.max(0, lag14 ?? lag7 ?? sameDowMed));
  const logLag21 = Math.log1p(Math.max(0, lag21 ?? lag14 ?? sameDowMed));
  const logLag28 = Math.log1p(Math.max(0, lag28 ?? lag21 ?? sameDowMed));
  const logSameDowMed = Math.log1p(Math.max(0, sameDowMed));
  const logTotalLag7 = Math.log1p(Math.max(0, totalLag7));

  const promo = exo?.byOutletPromo[outlet] ?? emptyPromoFeature();
  const social = exo?.byOutletSocial[outlet] ?? { posts7d: 0, engagement7dLog: 0 };

  const values: number[] = [
    cal.dowMon,
    cal.dowTue,
    cal.dowWed,
    cal.dowThu,
    cal.dowFri,
    cal.dowSat,
    cal.isSatSun,
    cal.isFriSat,
    cal.isNationalHoliday,
    cal.isCutiBersama,
    cal.isHolidayEve,
    cal.isLongWeekend,
    cal.isSchoolHoliday,
    cal.isRamadan,
    cal.isNataru,
    cal.isPaydayWindow,
    cal.fourierYrSin1,
    cal.fourierYrCos1,
    cal.fourierYrSin2,
    cal.fourierYrCos2,
    cal.fourierMoSin1,
    cal.fourierMoCos1,
    cal.timeTrend,
    logLag1,
    logLag7,
    logLag14,
    logLag21,
    logLag28,
    logRoll7,
    logRoll14,
    logRoll28,
    logEwma7,
    logSameDowMed,
    logTotalLag7,
    logTotalRoll14,
    exo?.occRateLag7 ?? 0,
    exo?.occRateRoll14 ?? 0,
    exo?.arrLogRoll14 ?? 0,
    promo.hasActivePromo,
    Math.log1p(promo.activePromoCount),
    promo.maxDiscountPct,
    promo.hasScheduledEvent,
    exo?.propertyHasEvent ?? 0,
    exo?.adsSpend7dLog ?? 0,
    exo?.adsClicks7dLog ?? 0,
    exo?.adsContacts7dLog ?? 0,
    social.posts7d,
    social.engagement7dLog,
    exo?.competitorPromoPressure ?? 0,
    exo?.competitorRateLog ?? 0,
    exo?.ownReviewVolume30dLog ?? 0,
    exo?.ownReviewRating30d ?? 0,
    exo?.ownReviewPositiveShare30d ?? 0,
    exo?.bpsTpkPct ?? 0,
    exo?.newsDisasterRisk7d ?? 0,
    exo?.newsDisasterRisk14d ?? 0,
    exo?.newsTourismPositive7d ?? 0,
    exo?.newsRelevantVolume7d ?? 0,
  ];

  if (params.skipDrivers) {
    return { values, drivers: [] };
  }

  const drivers: string[] = [];
  if (promo.hasScheduledEvent > 0) {
    drivers.push("event terjadwal");
  }
  if (promo.hasActivePromo > 0) {
    drivers.push("promo aktif");
  }
  const daysPastDataUntil = date > params.dataUntil ? diffIsoDays(params.dataUntil, date) : 0;
  if (
    (exo?.newsDisasterRisk7d ?? 0) >= 0.35 ||
    ((exo?.newsDisasterRisk14d ?? 0) >= 0.45 && daysPastDataUntil <= 14)
  ) {
    drivers.push("risiko berita bencana");
  } else if ((exo?.newsTourismPositive7d ?? 0) >= 0.5) {
    drivers.push("berita wisata positif");
  }
  for (const cd of exo?.calendarDrivers ?? describeCalendarDrivers(date)) {
    if (!drivers.includes(cd)) drivers.push(cd);
  }
  if (drivers.length === 0) {
    drivers.push(date > params.dataUntil ? "pola hari kerja" : "pola historis");
  }

  return { values, drivers: drivers.slice(0, 3) };
}
