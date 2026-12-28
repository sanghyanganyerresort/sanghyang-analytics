import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cache } from "react";
import { withPropertySupabaseCache, type AdminSupabaseClient } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { revenueOutletFor } from "@/lib/dashboard/outlet-match";
import { resolveJournalOutlet } from "@/lib/dashboard/range-report";
import { wibDay } from "@/lib/market/date-range";
import { OWN_OUTLETS } from "@/lib/market/outlet-ratings";
import { OWN_SITE_SOURCE, OWN_TEAM_SOURCE } from "@/lib/market/own-promos";
import {
  classifyPromoOrEvent,
  extractPromoPlainText,
  isArchivedPromoSource,
  OWN_SOCIAL_POST_CATEGORY,
} from "@/lib/market/promo-radar";
import { loadGoogleDaily } from "@/lib/marketing/google-ads-daily";
import { GoogleAdsClient, googleAdsSettingsFromEnv } from "@/lib/marketing/google-ads";
import { isOutletKey, type OutletKey } from "@/lib/marketing/market-intelligence-types";
import { promoSpan, REVENUE_OUTLET, type OwnPromoRow } from "@/lib/marketing/outlet-promo-audit";
import {
  extractPromoOffersFromCaption,
  isEventRecapOrGroupPost,
  parseEventDateRange,
  parsePromoDateRange,
  pickEventTitle,
  reconcileOwnPromos,
} from "@/lib/marketing/outlet-promo-parse";
import { createAdminClient, SOURCE_BUCKET } from "@/lib/supabase/admin";
import { addIsoDays, listIsoDays } from "./calendar-features";
import { buildDailyExogenousSeries, FEATURE_NAMES } from "./feature-builder";
import {
  buildExpandingCvCutoffs,
  compareModelMetrics,
  computeForecastMetrics,
  evaluateAndFitOutletModels,
  predictOutletHorizon,
  type OutletFittedModel,
} from "./models";
import {
  FORECAST_ARTIFACT_VERSION,
  FORECAST_HORIZON_MAX_DAYS,
  FORECAST_MODEL_LABELS,
  FORECAST_OUTLETS,
  type DailyAdsSignalInput,
  type DailyCompetitorSignalInput,
  type DailyNewsArticleInput,
  type DailyOccupancyInput,
  type DailyOutletRevenueInput,
  type DailyReviewSignalInput,
  type DailySocialSignalInput,
  type ForecastDatasetInput,
  type ForecastDayPoint,
  type ForecastLeaderboardEntry,
  type ForecastModelId,
  type ForecastOutletMeta,
  type ForecastOutletName,
  type ModelTuningAuditEntry,
  type MonthlyTpkInput,
  type PromoEventSignalInput,
  type RevenueForecastPayload,
  type TrainedForecastArtifact,
} from "./types";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PAGE_SIZE = 1000;
const LOCAL_CACHE_DIR = path.resolve(process.cwd(), "data", "forecast-cache");

function sanitizePropertyId(propertyId: string): string {
  return propertyId.trim().replace(/[^a-zA-Z0-9_-]/g, "");
}

export function forecastStoragePath(propertyId: string): string {
  return `forecasts/${sanitizePropertyId(propertyId)}/revenue-forecast-model.json`;
}

export function localForecastCachePath(propertyId: string): string {
  return path.join(LOCAL_CACHE_DIR, `${sanitizePropertyId(propertyId)}.json`);
}

/**
 * Guard keamanan persistensi artefak (selaras ADR-014 & `src/lib/db.ts`):
 * Menulis ke Supabase Storage produksi HANYA diizinkan pada runtime Vercel, CI terjadwal,
 * URL loopback lokal, atau bila `ALLOW_PRODUCTION_WRITE=1` diberikan eksplisit.
 * Saat berjalan di lingkungan pengembangan lokal, artefak selalu ditulis ke `data/forecast-cache/` (terabaikan git).
 */
export function isProductionStorageWriteAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.VERCEL === "1" || env.CI === "true" || env.ALLOW_PRODUCTION_WRITE === "1") {
    return true;
  }
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LOOPBACK_HOSTS.has(host);
  } catch {
    return false;
  }
}

const DRIVER_PRIORITY: readonly string[] = [
  "event terjadwal",
  "risiko berita bencana",
  "promo aktif",
  "musim Nataru",
  "long weekend",
  "akhir pekan",
  "libur sekolah",
  "efek gajian",
  "berita wisata positif",
];

function mergePropertyDrivers(outletPoints: readonly ForecastDayPoint[], isFuture: boolean): string[] {
  const unique = new Set<string>();
  for (const pt of outletPoints) {
    for (const d of pt.drivers) {
      if (d && d !== "pola hari kerja" && d !== "pola historis") {
        unique.add(d);
      }
    }
  }
  const ordered = [...unique].sort((a, b) => {
    const ia = DRIVER_PRIORITY.findIndex((p) => a.startsWith(p));
    const ib = DRIVER_PRIORITY.findIndex((p) => b.startsWith(p));
    const pa = ia === -1 ? (a.startsWith("libur ") ? 3 : 50) : ia;
    const pb = ib === -1 ? (b.startsWith("libur ") ? 3 : 50) : ib;
    return pa - pb || a.localeCompare(b);
  });
  if (ordered.length === 0) {
    return [isFuture ? "pola hari kerja" : "pola historis"];
  }
  return ordered.slice(0, 3);
}

/**
 * Melatih seluruh 6 kandidat model dengan expanding-window walk-forward CV (`h = 1..30`)
 * untuk keenam outlet kanonis, menegakkan guard base vs tuned per keluarga model, memilih
 * model WAPE terendah secara adaptif per outlet, melakukan prediksi rekursif masa depan
 * maks 30 hari (0% kebocoran data), lalu merekonsiliasi bottom-up agar `sum(outlet) === total`.
 */
export function trainRevenueForecast(dataset: ForecastDatasetInput): TrainedForecastArtifact {
  const t0 = performance.now();
  const dataUntil = dataset.dataUntil;
  const horizonDays = Math.min(
    FORECAST_HORIZON_MAX_DAYS,
    Math.max(1, dataset.horizonDays ?? FORECAST_HORIZON_MAX_DAYS),
  );
  const forecastFrom = addIsoDays(dataUntil, 1);
  const forecastTo = addIsoDays(dataUntil, horizonDays);

  // Saring tanggal mulai hanya dari baris aktual <= dataUntil.
  let startDate = dataUntil;
  let actualDaysCount = 0;
  for (const row of dataset.dailyRevenue) {
    if (row.date > dataUntil) continue;
    actualDaysCount++;
    if (row.date < startDate) startDate = row.date;
  }

  // Pra-hitung eksogen penuh & eksogen per fold CV SEKALI saja untuk seluruh 6 outlet (~5x lebih cepat!).
  const safeDataset: ForecastDatasetInput = { ...dataset, dataUntil, horizonDays };
  const fullExogenous = buildDailyExogenousSeries(safeDataset, startDate, forecastTo);
  const cutoffs = buildExpandingCvCutoffs(startDate, dataUntil, horizonDays);
  const foldExogenous = new Map<string, ReturnType<typeof buildDailyExogenousSeries>>();
  for (const cutoff of cutoffs) {
    foldExogenous.set(
      cutoff,
      buildDailyExogenousSeries({ ...safeDataset, dataUntil: cutoff }, startDate, addIsoDays(cutoff, horizonDays)),
    );
  }

  const fittedByOutlet = {} as Record<ForecastOutletName, OutletFittedModel>;
  const outletsByDay: Record<string, Record<string, ForecastDayPoint>> = {};
  const outletMeta: Record<string, ForecastOutletMeta> = {};
  const tuningAudit: Record<string, Record<string, ModelTuningAuditEntry>> = {};

  for (const outlet of FORECAST_OUTLETS) {
    const fitted = evaluateAndFitOutletModels({
      outlet,
      dataset: safeDataset,
      horizonDays,
      precomputedFullExogenous: fullExogenous,
      precomputedFoldExogenous: foldExogenous,
    });
    fittedByOutlet[outlet] = fitted;
    tuningAudit[outlet] = fitted.tuningAudit;

    const futurePts = predictOutletHorizon(fitted, safeDataset, horizonDays, fullExogenous);
    const mergedOutletDays: Record<string, ForecastDayPoint> = {
      ...fitted.historicalFitted,
      ...futurePts,
    };
    outletsByDay[outlet] = mergedOutletDays;

    const sortedFuture = Object.entries(futurePts).sort(([a], [b]) => a.localeCompare(b));
    const forecast14dTotal = sortedFuture.slice(0, 14).reduce((s, [, p]) => s + p.predicted, 0);
    const forecastHorizonTotal = sortedFuture.reduce((s, [, p]) => s + p.predicted, 0);
    outletMeta[outlet] = {
      winnerModelId: fitted.winnerModelId,
      winnerModel: FORECAST_MODEL_LABELS[fitted.winnerModelId],
      wapePct: fitted.winnerMetrics.wapePct,
      mae: Math.round(fitted.winnerMetrics.mae),
      forecast14dTotal,
      forecastHorizonTotal,
    };
  }

  // Rekonsiliasi bottom-up: total properti pada setiap tanggal = jumlah persis keenam outlet!
  const allTimelineDates = listIsoDays(startDate, forecastTo);
  const totalByDay: Record<string, ForecastDayPoint> = {};
  const CROSS_OUTLET_CORR = 0.55;

  for (const d of allTimelineDates) {
    const isFuture = d > dataUntil;
    const pts: ForecastDayPoint[] = [];
    let sumPred = 0;
    let sumLowDelta = 0;
    let sumLowDeltaSq = 0;
    let sumHighDelta = 0;
    let sumHighDeltaSq = 0;

    for (const outlet of FORECAST_OUTLETS) {
      const pt = outletsByDay[outlet][d];
      if (!pt) continue;
      pts.push(pt);
      sumPred += pt.predicted;
      const dLow = Math.max(0, pt.predicted - pt.low);
      const dHigh = Math.max(0, pt.high - pt.predicted);
      sumLowDelta += dLow;
      sumLowDeltaSq += dLow * dLow;
      sumHighDelta += dHigh;
      sumHighDeltaSq += dHigh * dHigh;
    }

    const combLow = Math.sqrt(
      (1 - CROSS_OUTLET_CORR) * sumLowDeltaSq + CROSS_OUTLET_CORR * sumLowDelta * sumLowDelta,
    );
    const combHigh = Math.sqrt(
      (1 - CROSS_OUTLET_CORR) * sumHighDeltaSq + CROSS_OUTLET_CORR * sumHighDelta * sumHighDelta,
    );

    const predicted = Math.max(0, Math.round(sumPred));
    const low = Math.max(0, Math.round(predicted - combLow));
    const high = Math.max(predicted, Math.round(predicted + combHigh));

    totalByDay[d] = {
      predicted,
      low: Math.min(predicted, low),
      high,
      isFuture,
      drivers: mergePropertyDrivers(pts, isFuture),
    };
  }

  // Evaluasi leaderboard out-of-sample CV tingkat properti (bottom-up sum across 6 outlets per model!).
  const modelIds: ForecastModelId[] = [
    "seasonal_naive",
    "damped_ets",
    "log_ridge",
    "huber_robust",
    "gbdt",
    "stacking_ensemble",
  ];
  const refLen = fittedByOutlet[FORECAST_OUTLETS[0]].oofActuals.length;
  const totalOofActuals = new Array<number>(refLen).fill(0);
  const totalOofSelected = new Array<number>(refLen).fill(0);
  const totalOofByModel: Record<ForecastModelId, number[]> = {
    seasonal_naive: new Array<number>(refLen).fill(0),
    damped_ets: new Array<number>(refLen).fill(0),
    log_ridge: new Array<number>(refLen).fill(0),
    huber_robust: new Array<number>(refLen).fill(0),
    gbdt: new Array<number>(refLen).fill(0),
    stacking_ensemble: new Array<number>(refLen).fill(0),
  };

  for (const outlet of FORECAST_OUTLETS) {
    const f = fittedByOutlet[outlet];
    for (let i = 0; i < refLen; i++) {
      totalOofActuals[i] += f.oofActuals[i] ?? 0;
      totalOofSelected[i] += f.oofByModel[f.winnerModelId]?.[i] ?? 0;
      for (const m of modelIds) {
        totalOofByModel[m][i] += f.oofByModel[m]?.[i] ?? 0;
      }
    }
  }

  const leaderboard: ForecastLeaderboardEntry[] = modelIds
    .map((modelId) => {
      const m = computeForecastMetrics(totalOofActuals, totalOofByModel[modelId]);
      return {
        modelId,
        model: FORECAST_MODEL_LABELS[modelId],
        wapePct: m.wapePct,
        mae: Math.round(m.mae),
        rmse: Math.round(m.rmse),
        smapePct: m.smapePct,
      };
    })
    .sort(compareModelMetrics);

  const selectedTotalMetrics = computeForecastMetrics(totalOofActuals, totalOofSelected);
  // Pemenang tingkat properti diturunkan langsung dari peringkat #1 leaderboard CV bottom-up (tanpa hardcode).
  const winnerModelId: ForecastModelId =
    leaderboard[0]?.modelId ?? fittedByOutlet[FORECAST_OUTLETS[0]].winnerModelId;
  // Laporkan metrik CV out-of-sample jujur milik rekonsiliasi bottom-up yang benar-benar dipakai.
  const overallWapePct = selectedTotalMetrics.wapePct;
  const overallMae = Math.round(selectedTotalMetrics.mae);

  const trainedAt = new Date().toISOString();
  const payload: RevenueForecastPayload = {
    version: FORECAST_ARTIFACT_VERSION,
    propertyId: dataset.propertyId,
    dataUntil,
    horizonDays,
    forecastFrom,
    forecastTo,
    trainedAt,
    winnerModelId,
    winnerModel: FORECAST_MODEL_LABELS[winnerModelId],
    overallWapePct,
    overallMae,
    leaderboard,
    totalByDay,
    outletsByDay,
    outletMeta,
  };

  return {
    version: FORECAST_ARTIFACT_VERSION,
    propertyId: dataset.propertyId,
    dataUntil,
    trainedAt,
    featureNames: [...FEATURE_NAMES],
    payload,
    diagnostics: {
      sampleDays: actualDaysCount,
      cvFolds: cutoffs.length,
      trainingDurationMs: Math.round(performance.now() - t0),
      featureCount: FEATURE_NAMES.length,
      ...fullExogenous.coverage,
      tuningAudit,
    },
  };
}

/* ----------------------------- Live Data Loaders (Supabase Read-Only) ----------------------------- */

async function fetchPaginatedRpc<T>(
  supabase: AdminSupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.rpc(fn, args).range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`RPC ${fn}: ${error.message}`);
    const batch = (data ?? []) as T[];
    out.push(...batch);
    if (batch.length < PAGE_SIZE) return out;
  }
}

function parseDiscountPct(discountField: unknown, text: string): number | null {
  const num = Number(discountField);
  if (Number.isFinite(num) && num > 0 && num <= 90) return num;
  const m = text.match(/\b(\d{1,2})\s*%/);
  if (m) {
    const pct = Number(m[1]);
    if (pct >= 5 && pct <= 80) return pct;
  }
  return null;
}

function parseSocialEngagement(description: string | null): number {
  if (!description || !description.trim().startsWith("{")) return 1;
  try {
    const parsed = JSON.parse(description) as { likes?: unknown; comments?: unknown; shares?: unknown; views?: unknown };
    const likes = Number(parsed.likes ?? 0) || 0;
    const comments = Number(parsed.comments ?? 0) || 0;
    const shares = Number(parsed.shares ?? 0) || 0;
    const total = likes + comments * 3 + shares * 4;
    return total > 0 ? total : 1;
  } catch {
    return 1;
  }
}

function toForecastOutletName(outletKey: OutletKey): ForecastOutletName {
  return REVENUE_OUTLET[outletKey] as ForecastOutletName;
}

async function fetchGoogleAdsRange(since: string, until: string): Promise<DailyAdsSignalInput[]> {
  if (!process.env.GOOGLE_ADS_REFRESH_TOKEN?.trim() || !process.env.GOOGLE_ADS_CUSTOMER_ID?.trim()) {
    return [];
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const boundedFetch: typeof fetch = (input, init) =>
      fetch(input, { ...init, signal: controller.signal });
    try {
      const ads = new GoogleAdsClient(googleAdsSettingsFromEnv(process.env), boundedFetch);
      const daily = await loadGoogleDaily(ads, process.env, since, until, boundedFetch);
      const rows: DailyAdsSignalInput[] = [];
      for (const [date, campaigns] of Object.entries(daily.days)) {
        let cost = 0;
        let clicks = 0;
        let contacts = daily.web[date] ?? 0;
        for (const c of Object.values(campaigns)) {
          cost += c.cost;
          clicks += c.clicks;
          contacts += c.chats + c.calls;
        }
        rows.push({ date, cost, clicks, contacts });
      }
      return rows;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // ZERO-FALLBACK: kegagalan Google Ads tidak menghentikan pelatihan VHP; dicatat di log agar terlihat.
    console.warn("[forecast] Google Ads tidak terbaca saat training:", error instanceof Error ? error.message : String(error));
    return [];
  }
}

/**
 * Menentukan daftar tahun data VHP yang selalu dimuat untuk pelatihan model prediksi.
 * Selalu memuat `[currentYear - 1, currentYear]` (minimal 12–24 bulan musiman lintas tahun)
 * agar transisi bulan/tahun (termasuk 1 April) tidak pernah membuang riwayat tahun sebelumnya.
 */
export function resolveForecastLoadYears(todayIso: string): string[] {
  const parsed = Number(todayIso.slice(0, 4));
  const currentYear = Number.isFinite(parsed) && parsed >= 2000 ? parsed : new Date().getUTCFullYear();
  return [String(currentYear - 1), String(currentYear)];
}

/**
 * Memuat seluruh bundel data nyata (VHP harian, okupansi/ARR, promo & event aktif/terjadwal,
 * sosmed, kompetitor, ulasan tamu, berita lokal Anyer-Banten, TPK BPS, dan Google Ads) dari Supabase
 * untuk satu properti.
 */
export async function loadForecastDatasetForProperty(
  propertyId: string,
  supabase: AdminSupabaseClient = createAdminClient(),
  todayOverride?: string,
): Promise<ForecastDatasetInput> {
  const today = todayOverride ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const years = resolveForecastLoadYears(today);

  // 1. Muat revenue harian VHP & daftar nama outlet F/O (sama persis dengan loadRevenueCharts).
  const [foMetricsRes, ...yearDays] = await Promise.all([
    supabase
      .from("weekly_outlet_metrics")
      .select("outlet_name, weekly_meetings!inner(property_id)")
      .eq("weekly_meetings.property_id", propertyId)
      .limit(5000),
    ...years.map((y) =>
      fetchPaginatedRpc<{ sale_date: string; outlet_name: string; revenue: unknown }>(
        supabase,
        "revenue_by_day",
        { p_property: propertyId, p_from: `${y}-01-01`, p_to: `${y}-12-31` },
      ),
    ),
  ]);

  if (foMetricsRes.error) {
    throw new Error(`weekly_outlet_metrics: ${foMetricsRes.error.message}`);
  }
  const foNames = [...new Set(((foMetricsRes.data ?? []) as { outlet_name: string }[]).map((r) => r.outlet_name))];

  const revByDate = new Map<string, Record<string, number>>();
  for (const row of yearDays.flat()) {
    const d = row.sale_date.slice(0, 10);
    const mergedOutlet = revenueOutletFor(resolveJournalOutlet(row.outlet_name, foNames));
    if (!FORECAST_OUTLETS.includes(mergedOutlet as ForecastOutletName)) continue;
    const bucket = revByDate.get(d) ?? {};
    bucket[mergedOutlet] = (bucket[mergedOutlet] ?? 0) + Math.max(0, Number(row.revenue ?? 0));
    revByDate.set(d, bucket);
  }

  const sortedRevDates = [...revByDate.keys()].sort();
  if (sortedRevDates.length === 0) {
    throw new Error("Belum ada data revenue harian VHP untuk melatih model prediksi.");
  }
  const startDate = sortedRevDates[0];
  const dataUntil = sortedRevDates[sortedRevDates.length - 1];
  const forecastTo = addIsoDays(dataUntil, FORECAST_HORIZON_MAX_DAYS);
  const dailyRevenue: DailyOutletRevenueInput[] = sortedRevDates.map((date) => ({
    date,
    outlets: revByDate.get(date)!,
  }));

  // 2. Muat seluruh sinyal eksogen secara paralel!
  const ownByName = new Map<string, OutletKey>();
  for (const o of OWN_OUTLETS) {
    if (isOutletKey(o.outletKey)) ownByName.set(o.competitorName, o.outletKey);
  }
  const ownNames = [...ownByName.keys()];
  const newsKeywordOrFilter = [
    "title.ilike.%anyer%",
    "title.ilike.%krakatau%",
    "title.ilike.%banten%",
    "title.ilike.%carita%",
    "title.ilike.%cinangka%",
    "title.ilike.%cilegon%",
    "title.ilike.%pandeglang%",
    "title.ilike.%selat sunda%",
    "title.ilike.%erupsi%",
    "title.ilike.%tsunami%",
    "title.ilike.%gelombang tinggi%",
    "title.ilike.%serang%",
  ].join(",");

  const [occRows, compsRes, macroRes, adsDaily, newsArticles] = await Promise.all([
    fetchPaginatedRpc<{ night: string; rooms: unknown; lodging: unknown; package: unknown }>(
      supabase,
      "occupancy_by_night",
      { p_property: propertyId, p_from: startDate, p_to: dataUntil },
    ).catch((err) => {
      console.warn("[forecast] occupancy_by_night tidak terbaca:", err instanceof Error ? err.message : String(err));
      return [] as { night: string; rooms: unknown; lodging: unknown; package: unknown }[];
    }),
    supabase.from("Competitor").select("id, name, active"),
    supabase
      .from("MarketMacroStat")
      .select("period, value")
      .eq("key", "tpk_hotel_bintang_banten")
      .order("period", { ascending: true }),
    fetchGoogleAdsRange(addIsoDays(dataUntil, -180) > startDate ? addIsoDays(dataUntil, -180) : startDate, dataUntil),
    (async (): Promise<DailyNewsArticleInput[]> => {
      // Paginasi penuh bebas potong dengan batas WIB konsisten <= dataUntil (memuat 100% berita s.d. akhir Nov!).
      const fromIso = `${startDate}T00:00:00+07:00`;
      const toIso = `${dataUntil}T23:59:59+07:00`;
      const { count, error: countErr } = await supabase
        .from("Article")
        .select("id", { count: "exact", head: true })
        .gte("publishedAt", fromIso)
        .lte("publishedAt", toIso)
        .or(newsKeywordOrFilter);
      if (countErr) {
        console.warn("[forecast] Hitung Article tidak terbaca:", countErr.message);
        return [];
      }
      const total = count ?? 0;
      if (total === 0) return [];

      const totalPages = Math.ceil(total / PAGE_SIZE);
      const out: DailyNewsArticleInput[] = [];
      const CONCURRENCY = 4;
      for (let startPage = 0; startPage < totalPages; startPage += CONCURRENCY) {
        const pages = Array.from(
          { length: Math.min(CONCURRENCY, totalPages - startPage) },
          (_, k) => startPage + k,
        );
        const batchResults = await Promise.all(
          pages.map(async (page) => {
            const from = page * PAGE_SIZE;
            const { data, error } = await supabase
              .from("Article")
              .select("publishedAt, title")
              .gte("publishedAt", fromIso)
              .lte("publishedAt", toIso)
              .or(newsKeywordOrFilter)
              .order("publishedAt", { ascending: true })
              .order("id", { ascending: true })
              .range(from, from + PAGE_SIZE - 1);
            if (error) {
              console.warn(`[forecast] Article halaman ${page} tidak terbaca:`, error.message);
              return [] as { publishedAt: string | null; title: string }[];
            }
            return (data ?? []) as { publishedAt: string | null; title: string }[];
          }),
        );
        for (const batch of batchResults) {
          for (const a of batch) {
            if (!a.publishedAt) continue;
            const pubDay = wibDay(new Date(a.publishedAt));
            if (pubDay > dataUntil) continue;
            out.push({ publishedDate: pubDay, title: a.title });
          }
        }
      }
      return out;
    })(),
  ]);

  const occupancy: DailyOccupancyInput[] = occRows.map((r) => ({
    date: r.night.slice(0, 10),
    rooms: Number(r.rooms ?? 0),
    lodging: Number(r.lodging ?? 0),
    pkg: Number(r.package ?? 0),
  }));

  const tpkMonthly: MonthlyTpkInput[] = ((macroRes.data ?? []) as { period: string; value: unknown }[])
    .map((r) => ({ period: r.period.slice(0, 10), valuePct: Number(r.value ?? 0) }))
    .filter((r) => Number.isFinite(r.valuePct) && r.valuePct > 0);

  const compRows = (compsRes.data ?? []) as { id: string; name: string; active: boolean }[];
  const ownCompIdToOutlet = new Map<string, OutletKey>();
  const rivalCompIds: string[] = [];
  for (const c of compRows) {
    const ok = ownByName.get(c.name);
    if (ok) ownCompIdToOutlet.set(c.id, ok);
    else if (c.active) rivalCompIds.push(c.id);
  }
  const ownCompIds = [...ownCompIdToOutlet.keys()];

  const promoLookback = addIsoDays(startDate, -90);
  const [ownPromoRows, rivalPromoRows, rivalPricesRes, ownReviewsRes] = await Promise.all([
    ownCompIds.length > 0
      ? (async () => {
          const rows: Array<{
            id: string;
            competitorId: string;
            title: string;
            category: string;
            description: string | null;
            kind: string | null;
            status: string;
            source: string;
            sourceUrl: string | null;
            discount: unknown;
            startsAt: string;
            endsAt: string | null;
            capturedAt: string;
            createdAt: string;
          }> = [];
          for (let from = 0; ; from += PAGE_SIZE) {
            const { data, error } = await supabase
              .from("CompetitorPromotion")
              .select("id, competitorId, title, category, description, kind, status, source, sourceUrl, discount, startsAt, endsAt, capturedAt, createdAt")
              .in("competitorId", ownCompIds)
              .gte("startsAt", `${promoLookback}T00:00:00+07:00`)
              .lte("startsAt", `${forecastTo}T23:59:59+07:00`)
              .order("startsAt", { ascending: true })
              .order("id", { ascending: true })
              .range(from, from + PAGE_SIZE - 1);
            if (error) {
              console.warn("[forecast] CompetitorPromotion own tidak terbaca:", error.message);
              break;
            }
            const batch = (data ?? []) as typeof rows;
            rows.push(...batch);
            if (batch.length < PAGE_SIZE) break;
          }
          return rows;
        })()
      : Promise.resolve([]),
    rivalCompIds.length > 0
      ? (async () => {
          const rows: Array<{ startsAt: string; endsAt: string | null; source: string; capturedAt: string }> = [];
          for (let from = 0; ; from += PAGE_SIZE) {
            const { data, error } = await supabase
              .from("CompetitorPromotion")
              .select("startsAt, endsAt, source, capturedAt")
              .in("competitorId", rivalCompIds)
              .gte("startsAt", `${promoLookback}T00:00:00+07:00`)
              .lte("capturedAt", `${dataUntil}T23:59:59+07:00`)
              .order("startsAt", { ascending: true })
              .order("id", { ascending: true })
              .range(from, from + PAGE_SIZE - 1);
            if (error) break;
            const batch = (data ?? []) as typeof rows;
            rows.push(...batch);
            if (batch.length < PAGE_SIZE) break;
          }
          return rows;
        })()
      : Promise.resolve([]),
    (async () => {
      const rows: Array<{ observedAt: string; price: unknown }> = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("CompetitorPriceSnapshot")
          .select("observedAt, price")
          .gte("observedAt", `${startDate}T00:00:00+07:00`)
          .lte("observedAt", `${dataUntil}T23:59:59+07:00`)
          .order("observedAt", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) break;
        const batch = (data ?? []) as typeof rows;
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows };
    })(),
    ownCompIds.length > 0
      ? (async () => {
          const rows: Array<{ reviewDate: string; rating: unknown; sentiment: string }> = [];
          for (let from = 0; ; from += PAGE_SIZE) {
            const { data, error } = await supabase
              .from("CompetitorReview")
              .select("reviewDate, rating, sentiment")
              .in("competitorId", ownCompIds)
              .is("archivedAt", null)
              .gte("reviewDate", `${addIsoDays(startDate, -35)}T00:00:00+07:00`)
              .lte("reviewDate", `${dataUntil}T23:59:59+07:00`)
              .order("reviewDate", { ascending: true })
              .order("id", { ascending: true })
              .range(from, from + PAGE_SIZE - 1);
            if (error) break;
            const batch = (data ?? []) as typeof rows;
            rows.push(...batch);
            if (batch.length < PAGE_SIZE) break;
          }
          return { data: rows };
        })()
      : Promise.resolve({ data: [] }),
  ]);

  // Ekstrak promo, event terjadwal, dan aktivitas media sosial Sanghyang.
  const rawOwnPromos: OwnPromoRow[] = [];
  const discountById = new Map<string, number | null>();
  const socialAgg = new Map<string, { date: string; outlet: ForecastOutletName; postCount: number; engagement: number }>();
  const SOCIAL_SOURCE = /instagram|tiktok|facebook/i;

  for (const r of ownPromoRows) {
    if (r.source === OWN_TEAM_SOURCE || isArchivedPromoSource(r.source)) continue;
    const outletKey = ownCompIdToOutlet.get(r.competitorId);
    if (!outletKey) continue;
    const postedDay = wibDay(new Date(r.startsAt));
    const isSocial = SOCIAL_SOURCE.test(r.source) || r.category === OWN_SOCIAL_POST_CATEGORY;
    const isOfficialSite = r.source === OWN_SITE_SOURCE;

    if (isSocial && postedDay <= dataUntil) {
      const outletName = toForecastOutletName(outletKey);
      const key = `${outletName}|${postedDay}`;
      const cur = socialAgg.get(key) ?? { date: postedDay, outlet: outletName, postCount: 0, engagement: 0 };
      cur.postCount += 1;
      cur.engagement += parseSocialEngagement(r.description);
      socialAgg.set(key, cur);
    }

    if (!isOfficialSite && !isSocial) continue;
    const cls = classifyPromoOrEvent({
      title: r.title,
      category: r.category,
      description: r.description,
      kind: r.kind === "promo" || r.kind === "event" ? r.kind : null,
      source: r.source,
    });
    if (cls !== "promo" && cls !== "event") continue;

    const { title, body } = extractPromoPlainText({
      title: r.title,
      description: r.description,
    });
    const caption = body || title || r.title;
    const explicitEnd = r.endsAt ? wibDay(new Date(r.endsAt)) : null;

    if (cls === "event") {
      if (!isSocial || isEventRecapOrGroupPost(caption)) continue;
      const evSpan = parseEventDateRange(caption, postedDay, explicitEnd);
      if (!evSpan) continue;
      rawOwnPromos.push({
        id: r.id,
        outlet: outletKey,
        entryKind: "event",
        title: pickEventTitle(caption),
        body: caption,
        source: r.source,
        url: r.sourceUrl,
        origin: "postingan",
        status: r.status,
        start: evSpan.from,
        end: evSpan.to,
        firstSeen: wibDay(new Date(r.createdAt)),
        lastSeen: wibDay(new Date(r.capturedAt)),
      });
      discountById.set(r.id, null);
      continue;
    }

    if (isSocial) {
      const offers = extractPromoOffersFromCaption(caption, "", postedDay, outletKey);
      if (offers.length > 0) {
        for (let i = 0; i < offers.length; i++) {
          const offer = offers[i];
          const id = offers.length === 1 ? r.id : `${r.id}:${i}`;
          rawOwnPromos.push({
            id,
            outlet: offer.outlet,
            entryKind: "promo",
            title: offer.title,
            body: offer.body,
            source: r.source,
            url: r.sourceUrl,
            origin: "postingan",
            status: r.status,
            start: offer.start,
            end: offer.end ?? explicitEnd,
            firstSeen: wibDay(new Date(r.createdAt)),
            lastSeen: wibDay(new Date(r.capturedAt)),
          });
          discountById.set(id, parseDiscountPct(r.discount, `${offer.title} ${offer.body}`));
        }
        continue;
      }
    }

    const parsed = !explicitEnd ? parsePromoDateRange(`${title}\n${body}`, postedDay) : null;
    rawOwnPromos.push({
      id: r.id,
      outlet: outletKey,
      entryKind: "promo",
      title: title || r.title,
      body,
      source: r.source,
      url: r.sourceUrl,
      origin: isOfficialSite ? "situs" : "postingan",
      status: r.status,
      start: parsed ? parsed.from : postedDay,
      end: explicitEnd ?? parsed?.to ?? null,
      firstSeen: wibDay(new Date(r.createdAt)),
      lastSeen: wibDay(new Date(r.capturedAt)),
    });
    discountById.set(r.id, parseDiscountPct(r.discount, `${title} ${body}`));
  }

  const reconciledPromos = reconcileOwnPromos(rawOwnPromos);
  const promosAndEvents: PromoEventSignalInput[] = reconciledPromos.map((p) => {
    const span = promoSpan(p);
    return {
      id: p.id,
      outlet: toForecastOutletName(p.outlet),
      entryKind: p.entryKind === "event" ? "event" : "promo",
      title: p.title,
      start: span.from,
      end: span.to,
      discountPct: discountById.get(p.id) ?? parseDiscountPct(null, `${p.title} ${p.body ?? ""}`),
    };
  });

  const socialDaily: DailySocialSignalInput[] = [...socialAgg.values()];

  // Agregasi promo aktif kompetitor & rata-rata tarif harian kompetitor STRICTLY <= dataUntil (0 kebocoran masa depan!).
  const compPromoCountByDate = new Map<string, number>();
  const allDatesForComp = listIsoDays(startDate, dataUntil);
  const rivalIntervals = rivalPromoRows
    .filter((r) => !isArchivedPromoSource(r.source))
    .map((r) => {
      const from = wibDay(new Date(r.startsAt));
      const to = r.endsAt ? wibDay(new Date(r.endsAt)) : addIsoDays(from, 7);
      return { from, to };
    });
  for (const d of allDatesForComp) {
    let active = 0;
    for (let i = 0; i < rivalIntervals.length; i++) {
      if (d >= rivalIntervals[i].from && d <= rivalIntervals[i].to) active++;
    }
    if (active > 0) compPromoCountByDate.set(d, active);
  }

  const compPriceAgg = new Map<string, { sum: number; count: number }>();
  for (const row of (rivalPricesRes.data ?? []) as { observedAt: string; price: unknown }[]) {
    const d = wibDay(new Date(row.observedAt));
    if (d > dataUntil) continue;
    const price = Number(row.price ?? 0);
    if (!Number.isFinite(price) || price <= 0) continue;
    const cur = compPriceAgg.get(d) ?? { sum: 0, count: 0 };
    cur.sum += price;
    cur.count += 1;
    compPriceAgg.set(d, cur);
  }

  const compDates = new Set([...compPromoCountByDate.keys(), ...compPriceAgg.keys()]);
  const competitorDaily: DailyCompetitorSignalInput[] = [...compDates].sort().map((date) => {
    const pr = compPriceAgg.get(date);
    return {
      date,
      activePromoCount: compPromoCountByDate.get(date) ?? 0,
      avgRate: pr && pr.count > 0 ? pr.sum / pr.count : null,
    };
  });

  // Agregasi ulasan tamu Sanghyang per tanggal.
  const reviewAgg = new Map<string, { count: number; ratingSum: number; posCount: number }>();
  for (const row of (ownReviewsRes.data ?? []) as { reviewDate: string; rating: unknown; sentiment: string }[]) {
    const d = wibDay(new Date(row.reviewDate));
    if (d > dataUntil) continue;
    const rating = Number(row.rating ?? 0);
    const cur = reviewAgg.get(d) ?? { count: 0, ratingSum: 0, posCount: 0 };
    cur.count += 1;
    if (Number.isFinite(rating) && rating > 0) cur.ratingSum += rating;
    if (row.sentiment === "positive") cur.posCount += 1;
    reviewAgg.set(d, cur);
  }
  const reviewsDaily: DailyReviewSignalInput[] = [...reviewAgg.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, agg]) => ({
      date,
      ownReviewCount: agg.count,
      ownAvgRating: agg.count > 0 ? agg.ratingSum / agg.count : null,
      ownPositiveShare: agg.count > 0 ? agg.posCount / agg.count : null,
    }));

  // Pastikan `ownNames` digunakan bila perlu pelacakan debug.
  void ownNames;

  return {
    propertyId,
    dataUntil,
    horizonDays: FORECAST_HORIZON_MAX_DAYS,
    dailyRevenue,
    occupancy,
    promosAndEvents,
    adsDaily,
    socialDaily,
    competitorDaily,
    reviewsDaily,
    newsArticles,
    tpkMonthly,
  };
}

/* ----------------------------- Safe Artifact Persistence (Local vs Private Storage) ----------------------------- */

function isValidArtifact(raw: unknown, propertyId: string): raw is TrainedForecastArtifact {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Partial<TrainedForecastArtifact>;
  const horizonDays = obj.payload?.horizonDays ?? 0;
  return (
    obj.version === FORECAST_ARTIFACT_VERSION &&
    obj.propertyId === propertyId &&
    typeof obj.dataUntil === "string" &&
    typeof obj.trainedAt === "string" &&
    Boolean(obj.payload?.totalByDay) &&
    Boolean(obj.payload?.outletsByDay) &&
    horizonDays >= 1 &&
    horizonDays <= FORECAST_HORIZON_MAX_DAYS
  );
}

/**
 * Menyimpan artefak model secara aman:
 * - Pengembangan lokal: ke berkas lokal terabaikan git `data/forecast-cache/<propertyId>.json` (0 sentuhan ke Storage produksi).
 * - Produksi Vercel / CI: ke bucket privat `SOURCE_BUCKET` di path `forecasts/<propertyId>/revenue-forecast-model.json`.
 */
export async function persistForecastArtifact(
  artifact: TrainedForecastArtifact,
  supabase?: AdminSupabaseClient,
): Promise<{ target: "local-file" | "supabase-storage"; location: string }> {
  const serialized = JSON.stringify(artifact);
  if (isProductionStorageWriteAllowed()) {
    const client = supabase ?? createAdminClient();
    const storagePath = forecastStoragePath(artifact.propertyId);
    const { error } = await client.storage.from(SOURCE_BUCKET).upload(storagePath, serialized, {
      contentType: "application/json",
      upsert: true,
    });
    if (error) {
      throw new Error(`Gagal menyimpan model prediksi ke Supabase Storage (${storagePath}): ${error.message}`);
    }
    return { target: "supabase-storage", location: `${SOURCE_BUCKET}/${storagePath}` };
  }

  mkdirSync(LOCAL_CACHE_DIR, { recursive: true });
  const filePath = localForecastCachePath(artifact.propertyId);
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, serialized, "utf8");
  renameSync(tmpPath, filePath);
  return { target: "local-file", location: filePath };
}

export async function readPersistedForecastArtifact(
  propertyId: string,
  supabase?: AdminSupabaseClient,
): Promise<TrainedForecastArtifact | null> {
  // Di lokal, baca dari berkas `data/forecast-cache/` terlebih dahulu agar hasil latihan lokal langsung tampil.
  if (!isProductionStorageWriteAllowed()) {
    const filePath = localForecastCachePath(propertyId);
    if (existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
        if (isValidArtifact(parsed, propertyId)) return parsed;
      } catch {
        // Berkas cache rusak akan dilatih ulang bersih di bawah.
      }
    }
    return null;
  }

  try {
    const client = supabase ?? createAdminClient();
    const storagePath = forecastStoragePath(propertyId);
    const { data, error } = await client.storage.from(SOURCE_BUCKET).download(storagePath);
    if (error || !data) return null;
    const text = await data.text();
    const parsed = JSON.parse(text) as unknown;
    return isValidArtifact(parsed, propertyId) ? parsed : null;
  } catch {
    return null;
  }
}

const FORECAST_RELEVANT_VHP_STREAMS = ["fo-turnover", "pos-journal", "fo-journal", "occupancy"] as const;

/**
 * Menentukan apakah pelatihan cadangan `--if-stale` aman dilewati atau tetap harus berjalan.
 * Walau artefak dilatih kurang dari `staleThresholdMs` (mis. Vercel Cron 01:00 WIB), pelatihan tetap
 * wajib berjalan jika data revenue VHP lebih baru sudah masuk (`latestRevenueDate > existing.dataUntil`)
 * atau ada perubahan VHP pasca-pelatihan terakhir (`latestVhpChangedAt > existing.trainedAt`).
 */
export function shouldSkipStaleForecastRetrain(params: {
  existing: Pick<TrainedForecastArtifact, "trainedAt" | "dataUntil"> | null;
  latestRevenueDate: string | null;
  latestVhpChangedAt?: string | null;
  nowMs?: number;
  staleThresholdMs?: number;
}): { skip: boolean; reason: string } {
  const {
    existing,
    latestRevenueDate,
    latestVhpChangedAt = null,
    nowMs = Date.now(),
    staleThresholdMs = 12 * 60 * 60 * 1000,
  } = params;
  if (!existing) {
    return { skip: false, reason: "belum ada artefak model prediksi" };
  }
  const trainedMs = Date.parse(existing.trainedAt);
  if (!Number.isFinite(trainedMs) || nowMs - trainedMs >= staleThresholdMs) {
    return { skip: false, reason: "artefak model sudah melewati ambang kesegaran" };
  }
  if (latestRevenueDate && latestRevenueDate > existing.dataUntil) {
    return {
      skip: false,
      reason: `data revenue VHP lebih baru tersedia (${latestRevenueDate} > ${existing.dataUntil})`,
    };
  }
  if (latestVhpChangedAt) {
    const changedMs = Date.parse(latestVhpChangedAt);
    if (Number.isFinite(changedMs) && changedMs > trainedMs) {
      return {
        skip: false,
        reason: `ada pembaruan data VHP pasca-pelatihan terakhir (${latestVhpChangedAt} > ${existing.trainedAt})`,
      };
    }
  }
  return { skip: true, reason: `artefak masih segar s.d. ${existing.dataUntil}` };
}

/**
 * Membaca tanggal revenue VHP terbaru (`weekly_sales_lines.sale_date`) dan waktu perubahan VHP terbaru
 * (`vhp_cloud_sync_state.last_changed_at`) untuk mengecek apakah model prediksi perlu dilatih ulang.
 */
export async function readLatestVhpFreshnessForForecast(
  propertyId: string,
  supabase: AdminSupabaseClient = createAdminClient(),
): Promise<{ latestRevenueDate: string | null; latestVhpChangedAt: string | null }> {
  const [salesRes, syncRes] = await Promise.all([
    supabase
      .from("weekly_sales_lines")
      .select("sale_date")
      .eq("property_id", propertyId)
      .order("sale_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("vhp_cloud_sync_state")
      .select("last_changed_at")
      .eq("property_id", propertyId)
      .in("stream", [...FORECAST_RELEVANT_VHP_STREAMS])
      .not("last_changed_at", "is", null)
      .order("last_changed_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (salesRes.error) {
    throw new Error(`weekly_sales_lines gagal dibaca saat cek kesegaran forecast: ${salesRes.error.message}`);
  }
  if (syncRes.error) {
    throw new Error(`vhp_cloud_sync_state gagal dibaca saat cek kesegaran forecast: ${syncRes.error.message}`);
  }
  const rawSaleDate = (salesRes.data as { sale_date?: unknown } | null)?.sale_date;
  const rawChangedAt = (syncRes.data as { last_changed_at?: unknown } | null)?.last_changed_at;
  return {
    latestRevenueDate: typeof rawSaleDate === "string" && rawSaleDate.length >= 10 ? rawSaleDate.slice(0, 10) : null,
    latestVhpChangedAt: typeof rawChangedAt === "string" && rawChangedAt.length > 0 ? rawChangedAt : null,
  };
}

/**
 * Menjalankan pelatihan penuh end-to-end dari data nyata properti dan menyimpannya ke lokasi aman.
 * Dipakai oleh endpoint cron Senin dini hari (`/api/cron/train-forecast`, `/api/cron/sync-sheets`)
 * serta skrip CLI (`scripts/ops/train-revenue-forecast.ts`).
 */
export async function trainAndPersistRevenueForecast(
  propertyId: string,
  opts?: { supabase?: AdminSupabaseClient },
): Promise<{
  artifact: TrainedForecastArtifact;
  persisted: { target: "local-file" | "supabase-storage"; location: string };
}> {
  const supabase = opts?.supabase ?? createAdminClient();
  const dataset = await loadForecastDatasetForProperty(propertyId, supabase);
  const artifact = trainRevenueForecast(dataset);
  const persisted = await persistForecastArtifact(artifact, supabase);
  return { artifact, persisted };
}

/**
 * Memuat `RevenueForecastPayload` untuk Dasbor `/` (`getUnifiedDashboardData`) dengan Next.js Data Cache
 * sehingga waktu baca di `/` selalu < 50 ms. Jika artefak belum ada atau `dataUntil` berubah setelah
 * unggahan VHP baru, otomatis melatih ulang sekali dan meng-cache hasilnya.
 */
export const loadDashboardRevenueForecast = cache(
  async (propertyId: string, currentDataUntil?: string | null): Promise<RevenueForecastPayload | null> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: [`revenue-forecast-v${FORECAST_ARTIFACT_VERSION}`, currentDataUntil ?? "latest"],
      tags: [CACHE_TAGS.revenueForecast(propertyId), CACHE_TAGS.vhpSales(propertyId)],
      revalidate: CACHE_TTL.revenueForecast,
      query: async (supabase) => {
        const cached = await readPersistedForecastArtifact(propertyId, supabase);
        if (cached && (!currentDataUntil || cached.dataUntil >= currentDataUntil)) {
          return cached.payload;
        }
        const { artifact } = await trainAndPersistRevenueForecast(propertyId, { supabase });
        return artifact.payload;
      },
    }),
);
