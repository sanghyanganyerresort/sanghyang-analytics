/**
 * Kontrak tipe bersama untuk mesin prediksi revenue multi-faktor Sanghyang Analytics.
 * Bebas import `server-only` agar komponen klien (HeroChart, MiniBars, SkeuoDashboard)
 * dapat mengimpor tipe dan konstanta ini secara aman.
 */

export const FORECAST_ARTIFACT_VERSION = 2;

/** Batas keras horizon prediksi ke depan: maksimal 30 hari (1 bulan) sejak `dataUntil`. */
export const FORECAST_HORIZON_MAX_DAYS = 30;

/** Enam outlet kanonis dasbor setelah penggabungan Room Service dan Banquet ke d'Bistro. */
export const FORECAST_OUTLETS = [
  "d'Bar Karaoke & DBC",
  "Front Office",
  "Sunset Grill",
  "d'Bistro",
  "d'Spa",
  "Souvenir Shop & SR",
] as const;

export type ForecastOutletName = (typeof FORECAST_OUTLETS)[number];

export type ForecastModelId =
  | "seasonal_naive"
  | "damped_ets"
  | "log_ridge"
  | "huber_robust"
  | "gbdt"
  | "stacking_ensemble";

/** Keluarga model yang memiliki hyperparameter dan wajib melalui guard anti-degradasi base vs tuned. */
export type TunableModelId =
  | "damped_ets"
  | "log_ridge"
  | "huber_robust"
  | "gbdt"
  | "hybrid_ets_huber";

/** Jejak audit CV out-of-sample untuk perbandingan varian base vs tuned pada satu model. */
export interface ModelTuningAuditEntry {
  modelId: TunableModelId;
  baseWapePct: number;
  tunedWapePct: number;
  baseMae: number;
  tunedMae: number;
  baseRmse: number;
  tunedRmse: number;
  selectedVariant: "base" | "tuned";
  chosenParams: Record<string, number>;
}

/** Label Bahasa Indonesia baku untuk tampilan UI tanpa menyebut nama mesin AI. */
export const FORECAST_MODEL_LABELS: Record<ForecastModelId, string> = {
  seasonal_naive: "Baseline Hari Pekan",
  damped_ets: "Pola Musiman Teredam",
  log_ridge: "Regresi Ridge Multi-Faktor",
  huber_robust: "Regresi Robust Multi-Faktor",
  gbdt: "Pohon Keputusan Bertingkat",
  stacking_ensemble: "Kombinasi Multi-Faktor",
};

/** Titik prediksi satu hari untuk total properti atau satu outlet. */
export interface ForecastDayPoint {
  /** Nilai prediksi dalam Rupiah (selalu >= 0, bilangan bulat). */
  predicted: number;
  /** Batas bawah pita ketidakpastian (Rupiah, >= 0, <= predicted). */
  low: number;
  /** Batas atas pita ketidakpastian (Rupiah, >= predicted). */
  high: number;
  /** true untuk tanggal setelah `dataUntil` (maks 30 hari), false untuk kurva historis fitted. */
  isFuture: boolean;
  /** Faktor pendorong utama yang aktif pada tanggal tersebut (bahasa awam, tanpa em dash). */
  drivers: string[];
}

export interface ForecastLeaderboardEntry {
  modelId: ForecastModelId;
  model: string;
  wapePct: number;
  mae: number;
  rmse: number;
  smapePct: number;
}

export interface ForecastOutletMeta {
  winnerModelId: ForecastModelId;
  winnerModel: string;
  wapePct: number;
  mae: number;
  /** Proyeksi kumulatif 14 hari pertama (dipertahankan demi kompatibilitas komponen eksisting). */
  forecast14dTotal: number;
  /** Proyeksi kumulatif seluruh horizon aktif (mis. 30 hari / 1 bulan). */
  forecastHorizonTotal?: number;
}

/**
 * Payload prediksi revenue yang dibaca Dasbor `/` (`UnifiedDashboardData.revenueForecast`)
 * dan dirender di `HeroChart` serta `MiniBars`.
 */
export interface RevenueForecastPayload {
  version: number;
  propertyId: string;
  /** Tanggal terakhir data kasir VHP aktual (YYYY-MM-DD, WIB). */
  dataUntil: string;
  /** Jumlah hari prediksi masa depan yang dihasilkan (1..30, selalu <= FORECAST_HORIZON_MAX_DAYS). */
  horizonDays: number;
  /** Tanggal awal prediksi masa depan (`addDays(dataUntil, 1)`). */
  forecastFrom: string;
  /** Tanggal akhir prediksi masa depan (maks `addDays(dataUntil, 30)`). */
  forecastTo: string;
  /** Waktu pelatihan terakhir dalam format ISO-8601 UTC. */
  trainedAt: string;
  /** ID algoritma pemenang tingkat properti (diturunkan adaptif dari leaderboard CV). */
  winnerModelId: ForecastModelId;
  /** Label manusiawi pemenang tingkat properti (Bahasa Indonesia baku). */
  winnerModel: string;
  /** Error out-of-sample CV WAPE (%) tingkat total properti. */
  overallWapePct: number;
  /** Error out-of-sample CV MAE (Rupiah) tingkat total properti. */
  overallMae: number;
  /** Peringkat seluruh kandidat model pada cross-validation expanding-window. */
  leaderboard: ForecastLeaderboardEntry[];
  /** Prediksi harian tingkat total properti (Jan..dataUntil fitted + dataUntil+1..+30 future). */
  totalByDay: Record<string, ForecastDayPoint>;
  /** Prediksi harian per outlet kanonis, ter-rekonsiliasi sehingga sum(outlet) === total. */
  outletsByDay: Record<string, Record<string, ForecastDayPoint>>;
  /** Ringkasan model pemenang, akurasi CV, dan total proyeksi per outlet. */
  outletMeta: Record<string, ForecastOutletMeta>;
}

/** Input mentah harian kasir VHP per outlet untuk feature builder dan training. */
export interface DailyOutletRevenueInput {
  date: string;
  outlets: Record<string, number>;
}

/** Input okupansi & ARR kamar per malam (Front Office). */
export interface DailyOccupancyInput {
  date: string;
  rooms: number;
  lodging: number;
  pkg: number;
}

/** Input promo atau event Sanghyang per outlet (aktif & terjadwal masa depan). */
export interface PromoEventSignalInput {
  id: string;
  outlet: ForecastOutletName;
  entryKind: "promo" | "event";
  title: string;
  start: string;
  end: string;
  discountPct: number | null;
}

/** Input harian performa Google Ads (biaya, klik, kontak) bila tersedia. */
export interface DailyAdsSignalInput {
  date: string;
  cost: number;
  clicks: number;
  contacts: number;
}

/** Input harian aktivitas postingan media sosial Sanghyang per outlet. */
export interface DailySocialSignalInput {
  date: string;
  outlet: ForecastOutletName;
  postCount: number;
  engagement: number;
}

/** Input harian aktivitas kompetitor (promo aktif & indeks harga kamar/menu). */
export interface DailyCompetitorSignalInput {
  date: string;
  activePromoCount: number;
  avgRate: number | null;
}

/** Input harian ulasan tamu Sanghyang & kompetitor. */
export interface DailyReviewSignalInput {
  date: string;
  ownReviewCount: number;
  ownAvgRating: number | null;
  ownPositiveShare: number | null;
}

/** Input berita lokal Anyer-Banten (risiko bencana & pariwisata positif). */
export interface DailyNewsArticleInput {
  publishedDate: string;
  title: string;
  description?: string | null;
  readStatus?: string | null;
  distanceKm?: number | null;
}

/** Input TPK hotel bintang Banten dari BPS (`MarketMacroStat`). */
export interface MonthlyTpkInput {
  period: string;
  valuePct: number;
}

/** Bundel lengkap sumber data historis & terjadwal untuk melatih dan menjalankan prediksi. */
export interface ForecastDatasetInput {
  propertyId: string;
  /** Tanggal batas data aktual terakhir (YYYY-MM-DD). Tidak ada aktual > dataUntil yang boleh dibaca! */
  dataUntil: string;
  horizonDays?: number;
  dailyRevenue: DailyOutletRevenueInput[];
  occupancy: DailyOccupancyInput[];
  promosAndEvents: PromoEventSignalInput[];
  adsDaily: DailyAdsSignalInput[];
  socialDaily: DailySocialSignalInput[];
  competitorDaily: DailyCompetitorSignalInput[];
  reviewsDaily: DailyReviewSignalInput[];
  newsArticles: DailyNewsArticleInput[];
  tpkMonthly: MonthlyTpkInput[];
  /** Jumlah kamar aktif resort (bawaan 61 kamar sesuai data internal Sanghyang). */
  totalRooms?: number;
}

/** Hasil evaluasi out-of-sample satu model pada seluruh fold walk-forward CV. */
export interface ModelCvMetrics {
  modelId: ForecastModelId;
  wapePct: number;
  mae: number;
  rmse: number;
  smapePct: number;
  /** Residual absolut relatif per horizon h=1..30 untuk kalibrasi pita ketidakpastian (low..high). */
  horizonRelResiduals: number[];
}

/** Model yang sudah terlatih & tervalidasi siap disimpan sebagai artefak JSON ringan. */
export interface TrainedForecastArtifact {
  version: number;
  propertyId: string;
  dataUntil: string;
  trainedAt: string;
  featureNames: string[];
  payload: RevenueForecastPayload;
  /** Ringkasan metrik sinyal terakhir & audit guard base vs tuned untuk diagnostik transparan. */
  diagnostics: {
    sampleDays: number;
    cvFolds: number;
    trainingDurationMs: number;
    featureCount: number;
    hasNewsData: boolean;
    hasPromoData: boolean;
    hasAdsData: boolean;
    hasOccupancyData: boolean;
    hasCompetitorData: boolean;
    hasReviewData: boolean;
    hasTpkData: boolean;
    /** Jejak jujur hasil evaluasi CV base vs tuned per outlet dan per keluarga model tunable. */
    tuningAudit: Record<string, Record<string, ModelTuningAuditEntry>>;
  };
}
