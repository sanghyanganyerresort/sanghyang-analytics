"use client";

import { type ReactNode, useMemo, useState } from "react";
import { chartPoints, type ChartPoint, direction, dotStep, gridLines, monthName } from "@/lib/dashboard/day-series";
import { sameOutlet } from "@/lib/dashboard/outlet-match";
import type { RevenueCharts } from "@/lib/dashboard/revenue-trend";
import { formatPct, formatRp, formatRpShort } from "@/lib/format-currency";
import { formatDateTimeWIB } from "@/lib/format-date";
import { FORECAST_HORIZON_MAX_DAYS, type ForecastDayPoint, type RevenueForecastPayload } from "@/lib/forecast/types";
import { cn } from "@/lib/utils";

const SHAPES = [
  { id: "batang", label: "Batang" },
  { id: "titik", label: "Titik" },
  { id: "outlet", label: "Outlet" },
] as const;
type Shape = (typeof SHAPES)[number]["id"];

const COLOR = { naik: "var(--color-naik)", turun: "var(--color-turun)", sama: "var(--color-netral)", tanpa: "var(--color-netral)" } as const;
const PROMO_OTHER_COLOR = "#8c96a3";
const PROMO_OTHER_GRADIENT = `linear-gradient(180deg, color-mix(in srgb, ${PROMO_OTHER_COLOR} 72%, white) 0%, ${PROMO_OTHER_COLOR} 100%)`;
const PROMO_OTHER_SIDE = `color-mix(in srgb, ${PROMO_OTHER_COLOR} 58%, white)`;
const PROMO_OTHER_TOP = `color-mix(in srgb, ${PROMO_OTHER_COLOR} 32%, white)`;
const FORECAST_COLOR = "#4F46E5";
const DOT = 9;
const PLOT_HEIGHT_PX = 256;

export interface DailyPromoSplitPoint {
  matchedSales: number;
  unmatchedSales: number;
  totalSales: number;
  matchedSharePct: number | null;
}

export interface DailyPromoSplit {
  byIndex: ReadonlyMap<number, DailyPromoSplitPoint>;
  matchedSalesTotal: number;
  unmatchedSalesTotal: number;
  overallSharePct: number | null;
}

export interface DailyForecastMeta {
  dataUntil: string;
  horizonDays?: number;
  winnerModel?: string;
  wapePct?: number;
  trainedAt?: string;
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Sabtu 14 Nov: Rp 120.123.456 · naik 33,3% dari Sabtu 7 Nov". */
function detail(p: ChartPoint, what = ""): string {
  if (p.value === null) return `${what}${p.label}: belum ada data`;
  const d = direction(p.changePct);
  const change = p.changePct === null ? "" : d === "sama" ? ` · sama dengan ${p.against}` : ` · ${d} ${formatPct(Math.abs(p.changePct))} dari ${p.against}`;
  return `${what}${p.label}: ${formatRp(p.value)}${change}`;
}

/** Detail teks satu titik pada mode perbandingan batang 2 lapis (penjualan menu promo vs non-promo). */
function detailWithPromoSplit(p: ChartPoint, split: DailyPromoSplitPoint | null): string {
  if (p.value === null) return `${p.label}: belum ada data`;
  if (!split || split.totalSales <= 0) {
    return `${p.label}: ${formatRp(p.value)} · rincian menu kasir belum tersedia`;
  }
  const share = split.matchedSharePct ?? Math.round((split.matchedSales / split.totalSales) * 1000) / 10;
  const nonPromoShare = Math.max(0, Math.round((100 - share) * 10) / 10);
  return `${p.label}: ${formatRp(p.value)} · Promo ${formatRp(split.matchedSales)} (${formatPct(share)}) · Non-promo ${formatRp(split.unmatchedSales)} (${formatPct(nonPromoShare)})`;
}

/** Detail teks satu titik dengan tambahan nilai prediksi, rentang, dan faktor utama (tanpa em dash). */
function detailWithForecast(p: ChartPoint, fp: ForecastDayPoint | null, what = ""): string {
  if (p.value !== null) {
    const base = detail(p, what);
    return fp ? `${base} · prediksi ${formatRp(fp.predicted)}` : base;
  }
  if (fp && fp.isFuture) {
    const range = ` (rentang ${formatRp(fp.low)} s.d. ${formatRp(fp.high)})`;
    const drivers = fp.drivers.length > 0 ? ` · faktor: ${fp.drivers.slice(0, 3).join(", ")}` : "";
    return `${what}${p.label}: prediksi ${formatRp(fp.predicted)}${range}${drivers}`;
  }
  return detail(p, what);
}

export type AxisUnit = "hari" | "minggu" | "bulan";

export function forecastHorizonDays(horizonDays?: number | null): number {
  return typeof horizonDays === "number" && Number.isFinite(horizonDays) && horizonDays > 0
    ? Math.floor(horizonDays)
    : FORECAST_HORIZON_MAX_DAYS;
}

/** Label ringkas horizon prediksi (dinamis mengikuti payload/konstanta, tanpa angka statis). */
export function forecastHorizonLabel(horizonDays?: number | null): string {
  return `maks ${forecastHorizonDays(horizonDays)} hr`;
}

/**
 * Label sumbu X bebas tumpang tindih: memprioritaskan tanggal 1 tiap bulan (mis. 1 Des)
 * dan menyaring label kelipatan 5 (seperti 30 Nov) bila terlalu dekat dengan label lain.
 */
export function axisLabels(points: Pick<ChartPoint, "start" | "short">[], unit: AxisUnit): string[] {
  const n = points.length;
  const out = Array<string>(n).fill("");
  if (n === 0) return out;

  if (unit === "bulan") {
    if (n <= 12) return points.map((p) => p.short);
    const step = Math.ceil(n / 12);
    for (let i = 0; i < n; i += step) out[i] = points[i].short;
    return out;
  }

  if (unit === "minggu") {
    const minWeekGap = n > 60 ? Math.max(3, Math.ceil(n / 12)) : 2;
    let last = -99;
    for (let i = 0; i < n; i += 1) {
      const changed = i === 0 || points[i].start.slice(0, 7) !== points[i - 1].start.slice(0, 7);
      if (!changed) continue;
      const need = n > 40 && i >= n - 2 ? minWeekGap + 2 : minWeekGap;
      if (i - last < need) {
        // Awal rentang hanya potongan akhir bulan sebelumnya: pindahkan label ke bulan baru yang dominan.
        if (last === 0) out[0] = "";
        else continue;
      }
      out[i] = monthName(points[i].start);
      last = i;
    }
    return out;
  }

  if (n <= 10) return points.map((p) => p.short);

  const minGap = n <= 24 ? 3 : n <= 48 ? 4 : 6;
  const gapNeeded = (a: number, b: number) => (n > 40 && (a >= n - 2 || b >= n - 2) ? minGap + 2 : minGap);
  const chosen: number[] = [];

  // Prioritas 1: awal bulan (day === 1) selalu dipertahankan agar transisi bulan jelas.
  for (let i = 0; i < n; i += 1) {
    const day = Number(points[i].start.slice(8, 10));
    if (day === 1 && chosen.every((j) => Math.abs(i - j) >= gapNeeded(i, j))) {
      chosen.push(i);
    }
  }

  // Prioritas 2: hari pertama (bila cukup jauh dari tanggal 1) dan kelipatan 5 (< 31).
  const candidates: number[] = [];
  if (!chosen.includes(0)) candidates.push(0);
  for (let i = 0; i < n; i += 1) {
    const day = Number(points[i].start.slice(8, 10));
    if (day % 5 === 0 && day < 31 && !chosen.includes(i) && !candidates.includes(i)) {
      candidates.push(i);
    }
  }
  for (const i of candidates) {
    if (chosen.every((j) => Math.abs(i - j) >= gapNeeded(i, j))) {
      chosen.push(i);
    }
  }

  for (const i of chosen) out[i] = points[i].short;
  return out;
}

/**
 * Memilih indeks label sumbu X yang tetap tampil pada layar ponsel (390px) agar selalu berjarak aman
 * tanpa tumpang tindih pada rentang 1 bulan, 2 bulan, maupun 1 tahun penuh.
 */
export function mobileAxisKeep(
  points: Pick<ChartPoint, "start" | "short">[],
  labels: string[],
  unit: AxisUnit,
  sparse = false,
): Set<number> {
  const nonEmpty = labels.map((text, i) => ({ text, i })).filter((x) => x.text !== "");
  if (nonEmpty.length <= 5 && !sparse) return new Set(nonEmpty.map((x) => x.i));

  const n = points.length;
  const divisor = sparse ? 3 : 4;
  const minMobileGap = unit === "bulan" ? Math.max(2, Math.ceil(n / divisor)) : Math.max(6, Math.ceil(n / divisor));
  const kept: number[] = [];

  if (unit === "hari") {
    // Utamakan awal bulan di ponsel, lalu label pertama dan sisa yang cukup jauh.
    for (const item of nonEmpty) {
      const day = Number(points[item.i].start.slice(8, 10));
      if (day === 1 && kept.every((k) => Math.abs(item.i - k) >= minMobileGap)) kept.push(item.i);
    }
  }
  for (const item of nonEmpty) {
    if (!kept.includes(item.i) && kept.every((k) => Math.abs(item.i - k) >= minMobileGap)) kept.push(item.i);
  }
  return new Set(kept);
}

/**
 * Memetakan prediksi harian ke tiap kolom grafik (hari atau agregasi minggu) dengan batas keras
 * maksimal `horizonDays` (<= FORECAST_HORIZON_MAX_DAYS) sesudah `dataUntil` agar garis tidak melampaui batas.
 */
export function resolveSeriesForecast(
  points: ChartPoint[],
  unit: "hari" | "minggu",
  forecast: Record<string, ForecastDayPoint> | null | undefined,
  dataUntil?: string | null,
  horizonDays = FORECAST_HORIZON_MAX_DAYS,
): (ForecastDayPoint | null)[] {
  if (!forecast || points.length === 0) return points.map(() => null);
  const capDays = Math.max(0, Math.min(FORECAST_HORIZON_MAX_DAYS, Math.floor(horizonDays)));

  let anchor = dataUntil ?? null;
  if (!anchor) {
    const histDates = Object.entries(forecast)
      .filter(([, v]) => !v.isFuture)
      .map(([k]) => k)
      .sort();
    anchor = histDates.at(-1) ?? null;
  }
  const maxDate = anchor ? addDaysIso(anchor, capDays) : null;

  if (unit === "hari") {
    let futureSeen = 0;
    return points.map((p) => {
      if (maxDate && p.start > maxDate) return null;
      const raw = forecast[p.start];
      if (!raw || !Number.isFinite(raw.predicted)) return null;
      const isFuture = anchor ? p.start > anchor : raw.isFuture;
      if (isFuture) {
        futureSeen += 1;
        if (futureSeen > capDays) return null;
      }
      const predicted = Math.max(0, raw.predicted);
      const low = Math.max(0, Math.min(predicted, raw.low));
      const high = Math.max(predicted, raw.high);
      return {
        predicted,
        low,
        high,
        isFuture,
        drivers: Array.isArray(raw.drivers) ? raw.drivers : [],
      };
    });
  }

  return points.map((p) => {
    if (maxDate && p.start > maxDate) return null;
    const stop = maxDate && p.end > maxDate ? maxDate : p.end;
    let predicted = 0;
    let low = 0;
    let high = 0;
    let found = 0;
    let anyFuture = false;
    const driverSet = new Set<string>();

    for (let d = p.start; d <= stop; d = addDaysIso(d, 1)) {
      const raw = forecast[d];
      if (!raw || !Number.isFinite(raw.predicted)) continue;
      const pVal = Math.max(0, raw.predicted);
      predicted += pVal;
      low += Math.max(0, Math.min(pVal, raw.low));
      high += Math.max(pVal, raw.high);
      found += 1;
      if (anchor ? d > anchor : raw.isFuture) anyFuture = true;
      for (const drv of raw.drivers ?? []) {
        if (driverSet.size < 3) driverSet.add(drv);
      }
    }
    if (found === 0) return null;
    return {
      predicted: Math.round(predicted),
      low: Math.round(low),
      high: Math.round(high),
      isFuture: anyFuture,
      drivers: [...driverSet],
    };
  });
}

/**
 * Kurva SVG monotone cubic Bezier yang terklip ketat pada [minY, maxY]
 * sehingga tidak pernah overshoot di bawah nol atau di luar kanvas.
 */
export function smoothSvgPath(coords: { x: number; y: number }[], minY = 0, maxY = 100): string {
  const n = coords.length;
  if (n === 0) return "";
  const clamp = (v: number) => Math.max(minY, Math.min(maxY, v));
  const pts = coords.map((c) => ({ x: c.x, y: clamp(c.y) }));
  if (n === 1) return `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;

  const slopes = Array<number>(n).fill(0);
  const secants = Array<number>(n - 1).fill(0);
  for (let i = 0; i < n - 1; i += 1) {
    const dx = pts[i + 1].x - pts[i].x;
    secants[i] = dx !== 0 ? (pts[i + 1].y - pts[i].y) / dx : 0;
  }
  slopes[0] = secants[0];
  slopes[n - 1] = secants[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (secants[i - 1] * secants[i] <= 0) {
      slopes[i] = 0;
    } else {
      slopes[i] = (secants[i - 1] + secants[i]) / 2;
    }
  }

  let d = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const dx = p1.x - p0.x;
    const lo = Math.min(p0.y, p1.y);
    const hi = Math.max(p0.y, p1.y);
    const bound = (v: number) => clamp(Math.max(lo, Math.min(hi, v)));
    const cx1 = p0.x + dx / 3;
    const cy1 = bound(p0.y + (slopes[i] * dx) / 3);
    const cx2 = p1.x - dx / 3;
    const cy2 = bound(p1.y - (slopes[i + 1] * dx) / 3);
    d += ` C${cx1.toFixed(2)},${cy1.toFixed(2)} ${cx2.toFixed(2)},${cy2.toFixed(2)} ${p1.x.toFixed(2)},${p1.y.toFixed(2)}`;
  }
  return d;
}

/** Path tertutup pita ketidakpastian (kurva batas atas maju, lalu batas bawah mundur). */
function smoothBandPath(upper: { x: number; y: number }[], lower: { x: number; y: number }[], minY = 0, maxY = 100): string {
  if (upper.length < 2 || lower.length !== upper.length) return "";
  const topD = smoothSvgPath(upper, minY, maxY);
  const revLower = [...lower].reverse();
  const bottomD = smoothSvgPath(revLower, minY, maxY).replace(/^M/, "L");
  return `${topD} ${bottomD} Z`;
}

/** Memecah indeks menjadi segmen kontigu yang memiliki titik prediksi. */
function contiguousRuns<T>(items: (T | null)[]): { index: number; item: T }[][] {
  const runs: { index: number; item: T }[][] = [];
  let current: { index: number; item: T }[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item !== null) {
      current.push({ index: i, item });
    } else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

function formatTrainedLabel(trainedAt?: string): string | null {
  if (!trainedAt) return null;
  const parsed = Date.parse(trainedAt);
  if (Number.isNaN(parsed)) return null;
  return formatDateTimeWIB(trainedAt);
}

function Marker({ at, label, above = false }: { at: number; label: string; above?: boolean }) {
  const left = `${at}%`;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 z-10" style={{ left }}>
      <div className={cn("absolute left-0 w-px bg-navy-900", above ? "-top-1 bottom-0" : "inset-y-0")} />
      <span
        data-marker-pill={above ? "above" : "inline"}
        className={cn(
          "absolute flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full bg-navy-900 px-2.5 text-xs font-semibold text-white",
          above ? "-top-7" : "top-0",
          at > 55 ? "right-0 translate-x-px" : "-left-px",
        )}
      >
        <span className="h-2 w-2 rounded-full bg-lemon" />
        {label}
      </span>
      <span className="absolute -bottom-1.5 -left-1.5 h-3 w-3 rounded-full border-2 border-navy-900 bg-lemon" />
    </div>
  );
}

function Legend({
  unit,
  shape,
  step,
  hasForecast,
  forecastMeta,
  promoSplit,
}: {
  unit: "hari" | "minggu";
  shape: Shape;
  step: number;
  hasForecast?: boolean;
  forecastMeta?: DailyForecastMeta | null;
  promoSplit?: DailyPromoSplit | null;
}) {
  if (promoSplit && shape === "batang") {
    const hasShare = promoSplit.overallSharePct !== null && Number.isFinite(promoSplit.overallSharePct);
    const otherSharePct = hasShare ? Math.max(0, Math.round((100 - promoSplit.overallSharePct!) * 10) / 10) : null;
    const promoText = hasShare
      ? `penjualan menu dipromosikan (${formatPct(promoSplit.overallSharePct)} · ${formatRpShort(promoSplit.matchedSalesTotal)})`
      : "penjualan menu dipromosikan";
    const nonPromoText =
      otherSharePct !== null
        ? `menu terjual non-promo (${formatPct(otherSharePct)} · ${formatRpShort(promoSplit.unmatchedSalesTotal)})`
        : "menu terjual non-promo";
    return (
      <div className="mt-2 space-y-1">
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-600">
          <span className="inline-flex items-center gap-1.5 font-medium text-navy-900">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: COLOR.naik }} />
            {promoText}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: PROMO_OTHER_GRADIENT }} />
            {nonPromoText}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 border border-dashed border-navy-400" />
            belum ada data
          </span>
        </p>
      </div>
    );
  }

  const items = [
    { color: COLOR.naik, text: `naik dari ${unit === "hari" ? "hari yang sama pekan lalu" : "minggu sebelumnya"}` },
    { color: COLOR.turun, text: "turun" },
    { color: COLOR.tanpa, text: "tanpa pembanding" },
  ];
  const trainedText = formatTrainedLabel(forecastMeta?.trainedAt);
  const metaParts: string[] = [];
  if (forecastMeta?.winnerModel) metaParts.push(forecastMeta.winnerModel);
  if (typeof forecastMeta?.wapePct === "number" && Number.isFinite(forecastMeta.wapePct)) {
    metaParts.push(`WAPE ${formatPct(forecastMeta.wapePct)}`);
  }
  if (trainedText) metaParts.push(`diperbarui ${trainedText}`);

  return (
    <div className="mt-2 space-y-1">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-600">
        {items.map((i) => (
          <span key={i.text} className="inline-flex items-center gap-1.5">
            <span className={cn("h-2.5 w-2.5", shape === "titik" ? "rounded-full" : "rounded-sm")} style={{ background: i.color }} />
            {i.text}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("h-2.5 w-2.5 border border-navy-400", shape === "titik" ? "rounded-full" : "border-dashed")} />
          belum ada data
        </span>
        {hasForecast && (
          <span className="inline-flex items-center gap-1.5 font-medium text-indigo-800">
            <span className="inline-block h-0.5 w-4 rounded-full" style={{ background: FORECAST_COLOR }} />
            prediksi ({forecastHorizonLabel(forecastMeta?.horizonDays)})
          </span>
        )}
        {shape === "titik" && <span>1 titik = Rp {formatRpShort(step)}</span>}
      </p>
      {hasForecast && metaParts.length > 0 && (
        <p className="text-xs text-navy-600">{metaParts.join(" · ")}</p>
      )}
    </div>
  );
}

/** Columns covered by a span, e.g. the days a promo runs: shaded on the chart with a line at each edge. */
export interface ColumnShade {
  from: number;
  to: number;
}

/**
 * Columns of bars or dots; pointing at (or focusing) one writes its date and exact amount above the chart. The optional
 * parts are for Marketing's Audit Promo Outlet (shade, headline, dayNote, below) and Dashboard's multi-day revenue
 * forecast overlay (forecast, forecastMeta).
 */
export function DailyColumns({
  points,
  unit,
  lastIndex,
  shape,
  shade = null,
  headline = null,
  dayNote,
  below,
  label,
  forecast = null,
  forecastMeta = null,
  promoSplit = null,
}: {
  points: ChartPoint[];
  unit: "hari" | "minggu";
  lastIndex: number;
  shape: "batang" | "titik";
  shade?: ColumnShade | null;
  headline?: string | null;
  dayNote?: (index: number) => string | null;
  below?: ReactNode;
  label?: string;
  forecast?: Record<string, ForecastDayPoint> | null;
  forecastMeta?: DailyForecastMeta | null;
  promoSplit?: DailyPromoSplit | null;
}) {
  const [active, setActive] = useState<number | null>(null);
  const activePromoSplit = shape === "batang" ? promoSplit : null;
  const resolved = useMemo(
    () => resolveSeriesForecast(points, unit, forecast, forecastMeta?.dataUntil, forecastMeta?.horizonDays ?? FORECAST_HORIZON_MAX_DAYS),
    [points, unit, forecast, forecastMeta?.dataUntil, forecastMeta?.horizonDays],
  );
  const hasForecast = useMemo(() => resolved.some((r) => r !== null), [resolved]);

  const max = useMemo(() => {
    const actualMax = Math.max(0, ...points.map((p) => p.value ?? 0));
    if (!hasForecast) return actualMax;
    const forecastMax = Math.max(
      0,
      ...resolved.map((f) => (f ? Math.max(f.predicted, f.isFuture ? f.high : f.predicted) : 0)),
    );
    return Math.max(actualMax, forecastMax);
  }, [points, hasForecast, resolved]);

  const step = dotStep(max);
  const topMinGap = points.length > 35 ? 4 : 2;
  const top = useMemo(
    () =>
      new Set(
        points
          .map((p, i) => ({ i, v: p.value ?? 0 }))
          .sort((a, b) => b.v - a.v)
          .slice(0, 3)
          .filter((x, k, all) => x.v > 0 && all.slice(0, k).every((y) => Math.abs(y.i - x.i) >= topMinGap))
          .map((x) => x.i),
      ),
    [points, topMinGap],
  );
  const defaultShown = lastIndex >= 0 ? lastIndex : hasForecast ? resolved.findIndex((f) => f !== null) : -1;
  const shown = active ?? defaultShown;
  const open = lastIndex >= 0 && lastIndex < points.length - 1;
  // Bars use 86% of the height, so the amounts above the highest ones stay inside.
  const height = (v: number) => (max > 0 ? (Math.max(v, 0) / max) * 86 : 0);
  const plotPct = (v: number) =>
    shape === "titik"
      ? Math.min(94, (Math.max(v, 0) / step) * (DOT / PLOT_HEIGHT_PX) * 100)
      : height(v);

  const line = (i: number) => {
    const base = activePromoSplit
      ? detailWithPromoSplit(points[i], activePromoSplit.byIndex.get(i) ?? null)
      : detailWithForecast(points[i], resolved[i]);
    const note = dayNote?.(i);
    return note ? `${base} · ${note}` : base;
  };

  // Membangun geometri SVG untuk kurva historis (opacity 0.78), kurva masa depan tegas, dan pita ketidakpastian.
  const overlay = useMemo(() => {
    if (!hasForecast || points.length === 0 || max <= 0) return null;
    const n = points.length;
    const xOf = (i: number) => ((i + 0.5) / n) * 1000;
    const yOf = (v: number) => 100 - (shape === "titik" ? Math.min(94, (Math.max(v, 0) / step) * (DOT / PLOT_HEIGHT_PX) * 100) : (Math.max(v, 0) / max) * 86);

    const histRuns = contiguousRuns(resolved.map((f) => (f && !f.isFuture ? f : null)));
    const histPaths = histRuns
      .filter((run) => run.length >= 2)
      .map((run) => smoothSvgPath(run.map((r) => ({ x: xOf(r.index), y: yOf(r.item.predicted) })), 0, 100));

    const futureEntries = resolved
      .map((f, i) => (f && f.isFuture ? { index: i, item: f } : null))
      .filter((x): x is { index: number; item: ForecastDayPoint } => x !== null);

    let futurePath = "";
    let bandPath = "";
    if (futureEntries.length > 0) {
      const firstFutureIdx = futureEntries[0].index;
      // Sambungkan mulus dari titik historis tepat sebelum hari prediksi pertama bila tersedia.
      const prevIdx = firstFutureIdx - 1;
      const bridge = prevIdx >= 0 && resolved[prevIdx] && !resolved[prevIdx]!.isFuture
        ? [{ index: prevIdx, item: resolved[prevIdx]! }]
        : [];
      const joined = [...bridge, ...futureEntries];
      if (joined.length >= 2) {
        futurePath = smoothSvgPath(joined.map((r) => ({ x: xOf(r.index), y: yOf(r.item.predicted) })), 0, 100);
      }
      const bandSource = futureEntries.length >= 2 ? futureEntries : joined;
      if (bandSource.length >= 2) {
        const upper = bandSource.map((r) => ({ x: xOf(r.index), y: yOf(r.item.isFuture ? r.item.high : r.item.predicted) }));
        const lower = bandSource.map((r) => ({ x: xOf(r.index), y: yOf(r.item.isFuture ? r.item.low : r.item.predicted) }));
        bandPath = smoothBandPath(upper, lower, 0, 100);
      }
    }

    return { histPaths, futurePath, bandPath, futureEntries };
  }, [hasForecast, points.length, max, resolved, shape, step]);

  return (
    <figure aria-label={label ?? `Revenue per ${unit}`}>
      <p className="min-h-6 text-base font-semibold text-navy-900" aria-live="polite">
        {active === null && headline ? headline : !points[shown] ? "Belum ada data" : active === null ? detailWithForecast(points[shown], resolved[shown]) : line(shown)}
      </p>
      <div className={cn("flex", open ? "mt-8" : "mt-2")}>
        {shape === "batang" && (
          <div aria-hidden className="relative hidden h-64 w-16 shrink-0 sm:block">
            {gridLines(max).map((g) => (
              <span key={g} className="absolute left-0 translate-y-1/2 whitespace-nowrap text-xs tabular-nums text-navy-600" style={{ bottom: `${height(g)}%` }}>
                {formatRpShort(g)}
              </span>
            ))}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="relative h-64 border-b border-cream-400">
            {shape === "batang" && gridLines(max).map((g) => <span key={g} aria-hidden className="absolute inset-x-0 border-t border-cream-300" style={{ bottom: `${height(g)}%` }} />)}
            {open && <Marker at={((lastIndex + 1) / points.length) * 100} label={`Data s.d. ${points[lastIndex].short}`} above />}
            {shade && shade.to >= shade.from && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 border-x-2 border-dashed border-navy-900 bg-lemon/30"
                style={{ left: `${(shade.from / points.length) * 100}%`, width: `${((shade.to - shade.from + 1) / points.length) * 100}%` }}
              />
            )}
            <div className="relative flex h-full items-end">
              {points.map((p, i) => {
                const color = COLOR[direction(p.changePct)];
                const dots = p.value === null ? 0 : Math.max(1, Math.round(Math.max(p.value, 0) / step));
                const fp = resolved[i];
                const split = activePromoSplit ? (activePromoSplit.byIndex.get(i) ?? null) : null;
                const inPromoWindow = !shade || (i >= shade.from && i <= shade.to);
                const matchedPct =
                  split && split.totalSales > 0 ? Math.min(100, Math.max(0, (split.matchedSales / split.totalSales) * 100)) : 0;
                const showPromotedLayer = Boolean(activePromoSplit && matchedPct > 0.05);
                const showNonPromotedLayer = Boolean(activePromoSplit && matchedPct < 99.95);
                const ariaDetail = activePromoSplit ? detailWithPromoSplit(p, split) : detailWithForecast(p, fp);
                return (
                  <button
                    key={p.start}
                    type="button"
                    aria-label={ariaDetail}
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    className={cn("flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end", active === i && "bg-navy-900/5")}
                  >
                    {p.value === null ? (
                      <span
                        className={cn(
                          "mb-1 border",
                          fp?.isFuture ? "border-indigo-300" : "border-navy-300",
                          shape === "titik" ? "h-[7px] w-[7px] rounded-full" : "h-2.5 w-[46%] max-w-5 border-dashed",
                        )}
                      />
                    ) : shape === "titik" ? (
                      <span className="w-[9px] max-w-full" style={{ height: dots * DOT, background: `radial-gradient(circle at center, ${color} 3.4px, transparent 3.9px) bottom center / ${DOT}px ${DOT}px repeat-y` }} />
                    ) : activePromoSplit ? (
                      <>
                        {top.has(i) && <span className="relative z-[7] mb-2 hidden whitespace-nowrap rounded bg-cream-50/80 px-0.5 text-xs font-semibold tabular-nums text-navy-900 sm:block">{formatRpShort(p.value)}</span>}
                        <span
                          data-promo-bar="stacked"
                          className={cn("relative flex w-[46%] max-w-9 flex-col justify-end", !inPromoWindow && "opacity-55")}
                          style={{ height: `${height(p.value)}%`, minHeight: showPromotedLayer && showNonPromotedLayer ? 4 : 2 }}
                        >
                          {showNonPromotedLayer && (
                            <span
                              data-promo-layer="non-promoted"
                              className="relative w-full"
                              style={{
                                flex: showPromotedLayer ? `${100 - matchedPct} 1 0%` : "1 1 0%",
                                minHeight: 2,
                                background: PROMO_OTHER_GRADIENT,
                              }}
                            >
                              <span aria-hidden className="absolute left-full top-0 hidden h-full w-[5px] origin-top-left -skew-y-[45deg] md:block" style={{ background: PROMO_OTHER_SIDE }} />
                              <span aria-hidden className="absolute bottom-full left-0 hidden h-[5px] w-full origin-bottom-left -skew-x-[45deg] md:block" style={{ background: PROMO_OTHER_TOP }} />
                            </span>
                          )}
                          {showPromotedLayer && (
                            <span
                              data-promo-layer="promoted"
                              className={cn("relative w-full", showNonPromotedLayer && "border-t border-white/60")}
                              style={{
                                flex: showNonPromotedLayer ? `${matchedPct} 1 0%` : "1 1 0%",
                                minHeight: 2,
                                background: COLOR.naik,
                              }}
                            >
                              <span aria-hidden className="absolute left-full top-0 hidden h-full w-[5px] origin-top-left -skew-y-[45deg] md:block" style={{ background: `color-mix(in srgb, ${COLOR.naik} 62%, white)` }} />
                              {!showNonPromotedLayer && (
                                <span aria-hidden className="absolute bottom-full left-0 hidden h-[5px] w-full origin-bottom-left -skew-x-[45deg] md:block" style={{ background: `color-mix(in srgb, ${COLOR.naik} 34%, white)` }} />
                              )}
                            </span>
                          )}
                        </span>
                      </>
                    ) : (
                      <>
                        {top.has(i) && <span className="relative z-[7] mb-2 hidden whitespace-nowrap rounded bg-cream-50/80 px-0.5 text-xs font-semibold tabular-nums text-navy-900 sm:block">{formatRpShort(p.value)}</span>}
                        <span className="relative w-[46%] max-w-9" style={{ height: `${height(p.value)}%`, minHeight: 2, background: color }}>
                          <span aria-hidden className="absolute left-full top-0 hidden h-full w-[5px] origin-top-left -skew-y-[45deg] md:block" style={{ background: `color-mix(in srgb, ${color} 62%, white)` }} />
                          <span aria-hidden className="absolute bottom-full left-0 hidden h-[5px] w-full origin-bottom-left -skew-x-[45deg] md:block" style={{ background: `color-mix(in srgb, ${color} 34%, white)` }} />
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
            {overlay && (
              <>
                <svg
                  aria-hidden
                  viewBox="0 0 1000 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible"
                >
                  {overlay.bandPath && <path d={overlay.bandPath} fill={FORECAST_COLOR} fillOpacity={0.13} stroke="none" />}
                  {overlay.histPaths.map((d, idx) => (
                    <path
                      key={`hist-${idx}`}
                      d={d}
                      fill="none"
                      stroke={FORECAST_COLOR}
                      strokeWidth={2}
                      strokeOpacity={0.78}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {overlay.futurePath && (
                    <path
                      d={overlay.futurePath}
                      fill="none"
                      stroke={FORECAST_COLOR}
                      strokeWidth={2.5}
                      strokeOpacity={1}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
                {overlay.futureEntries.map(({ index, item }) => {
                  const isActive = active === index;
                  const compactDot = overlay.futureEntries.length > 16;
                  return (
                    <span
                      key={`dot-${points[index].start}`}
                      aria-hidden
                      data-forecast-dot="future"
                      className={cn(
                        "pointer-events-none absolute z-[6] -translate-x-1/2 translate-y-1/2 rounded-full border border-white",
                        isActive ? "h-3 w-3 border-2 shadow-sm" : compactDot ? "h-1.5 w-1.5" : "h-2 w-2",
                      )}
                      style={{
                        left: `${((index + 0.5) / points.length) * 100}%`,
                        bottom: `${plotPct(item.predicted)}%`,
                        background: FORECAST_COLOR,
                      }}
                    />
                  );
                })}
                {active !== null && resolved[active] && !resolved[active]!.isFuture && (
                  <span
                    aria-hidden
                    data-forecast-dot="active"
                    className="pointer-events-none absolute z-[6] h-2.5 w-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white shadow-sm"
                    style={{
                      left: `${((active + 0.5) / points.length) * 100}%`,
                      bottom: `${plotPct(resolved[active]!.predicted)}%`,
                      background: FORECAST_COLOR,
                    }}
                  />
                )}
              </>
            )}
          </div>
          <ChartAxis points={points} unit={unit} />
        </div>
      </div>
      <Legend unit={unit} shape={shape} step={step} hasForecast={hasForecast} forecastMeta={forecastMeta} promoSplit={activePromoSplit} />
      {below && (
        // Lined up with the columns: the space of the rupiah labels on the left stays empty.
        <div className="flex">
          {shape === "batang" && <div aria-hidden className="hidden w-16 shrink-0 sm:block" />}
          <div className="min-w-0 flex-1">{below}</div>
        </div>
      )}
    </figure>
  );
}

export function ChartAxis({
  points,
  unit,
  sparse,
}: {
  points: Pick<ChartPoint, "start" | "short">[];
  unit: AxisUnit;
  /** fewer names on a phone, where this chart is narrow */
  sparse?: boolean;
}) {
  const labels = useMemo(() => axisLabels(points, unit), [points, unit]);
  const mobileKeep = useMemo(() => mobileAxisKeep(points, labels, unit, sparse), [labels, points, unit, sparse]);

  return (
    <div aria-hidden className="mt-2 flex">
      {points.map((p, i) => {
        const text = labels[i];
        const align = i === 0 ? "translate-x-0" : i >= points.length - 2 ? "-translate-x-full" : "-translate-x-1/2";
        return (
          <span key={p.start} className="flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap text-xs text-navy-600">
            <span className="w-0">
              {text && (
                <span className={cn("block w-max", align, !mobileKeep.has(i) && "max-sm:hidden")}>
                  {text}
                </span>
              )}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function outletForecastSeries(
  payload: RevenueForecastPayload | null | undefined,
  outletName: string,
): Record<string, ForecastDayPoint> | null {
  if (!payload) return null;
  if (payload.outletsByDay[outletName]) return payload.outletsByDay[outletName];
  for (const [key, series] of Object.entries(payload.outletsByDay)) {
    if (sameOutlet(key, outletName)) return series;
  }
  return null;
}

/** One line per outlet on its own scale: when was this outlet busy. Never compared by height. */
function OutletLines({
  charts,
  start,
  end,
  outlets,
  forecast = null,
}: {
  charts: RevenueCharts;
  start: string;
  end: string;
  outlets: string[];
  forecast?: RevenueForecastPayload | null;
}) {
  const rows = useMemo(
    () =>
      outlets.map((name) => {
        const series = chartPoints(charts, start, end, name);
        const outletForecast = outletForecastSeries(forecast, name);
        const resolved = forecast
          ? resolveSeriesForecast(series.points, series.unit, outletForecast, forecast.dataUntil, forecast.horizonDays)
          : series.points.map(() => null);
        return { name, ...series, resolved };
      }),
    [charts, start, end, outlets, forecast],
  );
  const [active, setActive] = useState<{ row: number; i: number } | null>(null);
  const first = rows[0];
  if (!first) return <p className="py-6 text-center text-base text-navy-600">Belum ada data.</p>;
  const n = first.points.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const open = first.lastIndex >= 0 && first.lastIndex < n - 1;
  const hasForecast = Boolean(forecast && rows.some((r) => r.resolved.some((f) => f !== null)));
  const shown = active
    ? detailWithForecast(rows[active.row].points[active.i], rows[active.row].resolved[active.i], `${rows[active.row].name}, `)
    : "Sentuh garis untuk melihat tanggal dan angkanya.";

  return (
    <figure aria-label="Revenue tiap outlet">
      <p className="min-h-6 text-base font-semibold text-navy-900" aria-live="polite">
        {shown}
      </p>
      <div className="relative mt-2 pt-8">
        {open && (
          <div aria-hidden className="absolute bottom-6 left-[10.75rem] right-[6.75rem] top-0 hidden sm:block">
            <Marker at={((first.lastIndex + 1) / n) * 100} label={`Data s.d. ${first.points[first.lastIndex].short}`} />
          </div>
        )}
        {rows.map((r, k) => {
          const maxActual = Math.max(0, ...r.points.map((p) => p.value ?? 0));
          const maxForecast = hasForecast ? Math.max(0, ...r.resolved.map((f) => f?.predicted ?? 0)) : 0;
          const max = Math.max(maxActual, maxForecast);
          const y = (v: number) => (max > 0 ? 94 - (Math.max(v, 0) / max) * 84 : 94);
          const known = r.points.map((p, i) => ({ p, i })).filter((z): z is { p: ChartPoint & { value: number }; i: number } => z.p.value !== null);
          const line = r.points.reduce((d, p, i) => (p.value === null ? d : `${d}${i > 0 && r.points[i - 1].value !== null ? "L" : "M"}${x(i).toFixed(2)},${y(p.value).toFixed(2)}`), "");
          const peak = known.length && maxActual > 0 ? known.reduce((a, b) => (b.p.value > a.p.value ? b : a)) : null;
          const total = known.reduce((s, z) => s + z.p.value, 0);

          const histRuns = hasForecast ? contiguousRuns(r.resolved.map((f) => (f && !f.isFuture ? f : null))) : [];
          const futureEntries = hasForecast
            ? r.resolved
                .map((f, i) => (f && f.isFuture ? { index: i, item: f } : null))
                .filter((z): z is { index: number; item: ForecastDayPoint } => z !== null)
            : [];
          let futurePath = "";
          if (futureEntries.length > 0 && max > 0) {
            const firstFutureIdx = futureEntries[0].index;
            const prevIdx = firstFutureIdx - 1;
            const bridge = prevIdx >= 0 && r.resolved[prevIdx] && !r.resolved[prevIdx]!.isFuture
              ? [{ index: prevIdx, item: r.resolved[prevIdx]! }]
              : [];
            const joined = [...bridge, ...futureEntries];
            if (joined.length >= 2) {
              futurePath = smoothSvgPath(joined.map((z) => ({ x: x(z.index), y: y(z.item.predicted) })), 4, 96);
            }
          }

          const activeFp = active?.row === k ? r.resolved[active.i] : null;
          return (
            <div key={r.name} className="flex flex-wrap items-end gap-x-3 sm:flex-nowrap">
              <div className="w-full shrink-0 pb-1 sm:w-40">
                <p className="truncate text-sm font-semibold text-navy-900" title={r.name}>{r.name}</p>
                <p className="text-sm tabular-nums text-navy-600">{known.length ? formatRpShort(total) : "Belum ada data"}</p>
              </div>
              <div
                className="relative h-12 min-w-0 flex-1 border-b border-cream-400"
                onMouseMove={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setActive({ row: k, i: Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * n))) });
                }}
                onMouseLeave={() => setActive(null)}
              >
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-label={peak ? `${r.name}: tertinggi ${detail(peak.p)}` : `${r.name}: belum ada data`}>
                  {known.length > 1 && <path d={`${line}L${x(known[known.length - 1].i)},100L${x(known[0].i)},100Z`} fill="var(--color-navy-900)" fillOpacity={0.07} />}
                  <path d={line} fill="none" stroke="var(--color-navy-900)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  {histRuns
                    .filter((run) => run.length >= 2)
                    .map((run, idx) => (
                      <path
                        key={`ohist-${idx}`}
                        d={smoothSvgPath(run.map((z) => ({ x: x(z.index), y: y(z.item.predicted) })), 4, 96)}
                        fill="none"
                        stroke={FORECAST_COLOR}
                        strokeWidth={1.5}
                        strokeOpacity={0.55}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  {futurePath && (
                    <path
                      d={futurePath}
                      fill="none"
                      stroke={FORECAST_COLOR}
                      strokeWidth={2}
                      strokeDasharray="4 3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
                {peak && <span aria-hidden className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-navy-900 bg-lemon" style={{ left: `${x(peak.i)}%`, top: `${y(peak.p.value)}%` }} />}
                {active?.row === k && r.points[active.i].value !== null && (
                  <span aria-hidden className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-navy-900" style={{ left: `${x(active.i)}%`, top: `${y(r.points[active.i].value!)}%` }} />
                )}
                {active?.row === k && activeFp && (
                  <span aria-hidden className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white" style={{ left: `${x(active.i)}%`, top: `${y(activeFp.predicted)}%`, background: FORECAST_COLOR }} />
                )}
              </div>
              <div className="w-24 shrink-0 pb-1 text-right text-sm">
                {peak && (
                  <>
                    <p className="text-navy-600">{peak.p.short}</p>
                    <p className="font-semibold tabular-nums text-navy-900">{formatRpShort(peak.p.value)}</p>
                  </>
                )}
              </div>
            </div>
          );
        })}
        <div className="mr-[6.75rem] sm:ml-[10.75rem]">
          <ChartAxis points={first.points} unit={first.unit} sparse />
        </div>
      </div>
      <p className="mt-2 text-sm text-navy-600">
        Bulatan hijau = tertinggi (tanggal dan angkanya di kanan). Tinggi garis hanya untuk naik-turun outlet itu sendiri, jangan dibandingkan antar outlet.
        {hasForecast && ` Garis putus-putus ungu = prediksi maksimal ${forecastHorizonDays(forecast?.horizonDays)} hari tiap outlet.`}
      </p>
    </figure>
  );
}

/** The chart of the main card: the same revenue as bars, dots, or one line per outlet. */
export function HeroChart({
  charts,
  start,
  end,
  outlets,
  forecast = null,
  showForecast,
  onToggleForecast,
}: {
  charts: RevenueCharts;
  start: string;
  end: string;
  outlets: string[];
  forecast?: RevenueForecastPayload | null;
  showForecast?: boolean;
  onToggleForecast?: () => void;
}) {
  const [shape, setShape] = useState<Shape>("batang");
  const [internalForecastOn, setInternalForecastOn] = useState(true);
  const all = useMemo(() => chartPoints(charts, start, end, null), [charts, start, end]);
  const hasForecastData = Boolean(forecast && Object.keys(forecast.totalByDay).length > 0);
  const forecastOn = showForecast ?? internalForecastOn;
  const toggleForecast = onToggleForecast ?? (() => setInternalForecastOn((v) => !v));

  const activeForecastMeta: DailyForecastMeta | null =
    hasForecastData && forecastOn && forecast
      ? {
          dataUntil: forecast.dataUntil,
          horizonDays: forecast.horizonDays,
          winnerModel: forecast.winnerModel,
          wapePct: forecast.overallWapePct,
          trainedAt: forecast.trainedAt,
        }
      : null;

  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-navy-900">{shape === "outlet" ? `Revenue per ${all.unit}, tiap outlet` : `Revenue per ${all.unit}`}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {hasForecastData && (
            <button
              type="button"
              aria-pressed={forecastOn}
              onClick={toggleForecast}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 rounded-2xl border px-3.5 text-sm font-semibold",
                forecastOn
                  ? "border-indigo-300 bg-indigo-50 text-indigo-800 shadow-xs"
                  : "border-cream-400 bg-cream-100 text-navy-600 hover:text-navy-900",
              )}
            >
              <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", forecastOn ? "bg-[#4F46E5]" : "bg-navy-300")} />
              Prediksi
            </button>
          )}
          <div role="group" aria-label="Bentuk grafik" className="skeuo-inset flex gap-1 p-1">
            {SHAPES.map((s) => (
              <button key={s.id} type="button" aria-pressed={shape === s.id} onClick={() => setShape(s.id)} className={cn("min-h-9 rounded-xl px-3.5 text-sm font-semibold", shape === s.id ? "skeuo-pill-light" : "text-navy-600 hover:text-navy-900")}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {shape === "outlet" ? (
        <OutletLines charts={charts} start={start} end={end} outlets={outlets} forecast={forecastOn ? forecast : null} />
      ) : (
        <DailyColumns
          {...all}
          shape={shape}
          forecast={forecastOn && forecast ? forecast.totalByDay : null}
          forecastMeta={activeForecastMeta}
        />
      )}
    </div>
  );
}

/**
 * Mini bars of one outlet in the list, the same days as the main chart, coloured like it (dark green up, red
 * down against the same weekday a week earlier) with an optional purple forecast curve extending up to horizonDays.
 */
export function MiniBars({
  charts,
  start,
  end,
  outlet,
  forecast = null,
  dataUntil = null,
  horizonDays = FORECAST_HORIZON_MAX_DAYS,
  showForecast = true,
}: {
  charts: RevenueCharts;
  start: string;
  end: string;
  outlet: string;
  forecast?: Record<string, ForecastDayPoint> | null;
  dataUntil?: string | null;
  horizonDays?: number;
  showForecast?: boolean;
}) {
  const { points, unit } = useMemo(() => chartPoints(charts, start, end, outlet), [charts, start, end, outlet]);
  const [active, setActive] = useState<number | null>(null);
  const resolved = useMemo(
    () => (showForecast && forecast ? resolveSeriesForecast(points, unit, forecast, dataUntil, horizonDays) : points.map(() => null)),
    [points, unit, forecast, dataUntil, horizonDays, showForecast],
  );
  const slots = useMemo(
    () =>
      points
        .map((point, i) => ({ point, forecast: resolved[i] }))
        .filter((s) => s.point.value !== null || s.forecast !== null),
    [points, resolved],
  );
  const hasForecast = useMemo(() => slots.some((s) => s.forecast !== null), [slots]);
  const max = useMemo(
    () => Math.max(0, ...slots.map((s) => Math.max(s.point.value ?? 0, s.forecast?.predicted ?? 0))),
    [slots],
  );

  const curve = useMemo(() => {
    if (!hasForecast || slots.length === 0 || max <= 0) return null;
    const n = slots.length;
    const xOf = (i: number) => ((i + 0.5) / n) * 1000;
    const yOf = (v: number) => 96 - (Math.max(v, 0) / max) * 86;

    const histRuns = contiguousRuns(slots.map((s) => (s.forecast && !s.forecast.isFuture ? s.forecast : null)));
    const histPaths = histRuns
      .filter((run) => run.length >= 2)
      .map((run) => smoothSvgPath(run.map((r) => ({ x: xOf(r.index), y: yOf(r.item.predicted) })), 4, 96));

    const futureEntries = slots
      .map((s, i) => (s.forecast && s.forecast.isFuture ? { index: i, item: s.forecast } : null))
      .filter((x): x is { index: number; item: ForecastDayPoint } => x !== null);

    let futurePath = "";
    let futureAreaPath = "";
    if (futureEntries.length > 0) {
      const firstFutureIdx = futureEntries[0].index;
      const prevIdx = firstFutureIdx - 1;
      const bridge = prevIdx >= 0 && slots[prevIdx].forecast && !slots[prevIdx].forecast!.isFuture
        ? [{ index: prevIdx, item: slots[prevIdx].forecast! }]
        : [];
      const joined = [...bridge, ...futureEntries];
      if (joined.length >= 2) {
        futurePath = smoothSvgPath(joined.map((r) => ({ x: xOf(r.index), y: yOf(r.item.predicted) })), 4, 96);
        const firstX = xOf(joined[0].index).toFixed(2);
        const lastX = xOf(joined[joined.length - 1].index).toFixed(2);
        futureAreaPath = `${futurePath} L${lastX},100 L${firstX},100 Z`;
      }
    }

    return { histPaths, futurePath, futureAreaPath };
  }, [hasForecast, slots, max]);

  const tooltipText = (slot: { point: ChartPoint; forecast: ForecastDayPoint | null }) => {
    if (slot.point.value !== null) {
      return slot.forecast
        ? `${slot.point.label}: ${formatRp(slot.point.value)} · Prediksi: ${formatRp(slot.forecast.predicted)}`
        : detail(slot.point);
    }
    if (slot.forecast) {
      const factor = slot.forecast.drivers.length > 0 ? ` (${slot.forecast.drivers[0]})` : "";
      return `${slot.point.label} · Prediksi: ${formatRp(slot.forecast.predicted)}${factor}`;
    }
    return detail(slot.point);
  };

  const activeSlot = active !== null ? slots[active] : null;
  const alignRight = active !== null && slots.length > 0 && active > slots.length * 0.55;

  return (
    <span
      className={cn("relative flex h-9 w-full min-w-0 items-end", slots.length > 35 ? "gap-px" : "gap-[2px]")}
      style={slots.length > 0 ? { maxWidth: slots.length * 14 } : undefined}
      onMouseLeave={() => setActive(null)}
    >
      {slots.map((s, i) => {
        const isActual = s.point.value !== null;
        return (
          <span
            key={s.point.start}
            data-minibar-slot={s.point.start}
            title={tooltipText(s)}
            onMouseEnter={() => setActive(i)}
            className="flex h-full min-w-0 flex-1 items-end"
          >
            {isActual ? (
              <span
                className={cn("w-full rounded-t-sm", active !== null && active !== i && "opacity-40")}
                style={{
                  height: `${max > 0 ? (Math.max(s.point.value ?? 0, 0) / max) * 100 : 0}%`,
                  minHeight: 3,
                  background: COLOR[direction(s.point.changePct)],
                }}
              />
            ) : (
              <span
                aria-hidden
                className={cn("w-full rounded-t-sm bg-indigo-200/75", active !== null && active !== i && "opacity-40")}
                style={{ height: 3 }}
              />
            )}
          </span>
        );
      })}
      {curve && (
        <svg
          aria-hidden
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 z-[2] h-full w-full overflow-visible"
        >
          {curve.futureAreaPath && <path d={curve.futureAreaPath} fill={FORECAST_COLOR} fillOpacity={0.11} stroke="none" />}
          {curve.histPaths.map((d, idx) => (
            <path
              key={`mhist-${idx}`}
              d={d}
              fill="none"
              stroke={FORECAST_COLOR}
              strokeWidth={1.6}
              strokeOpacity={0.78}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {curve.futurePath && (
            <path
              d={curve.futurePath}
              fill="none"
              stroke={FORECAST_COLOR}
              strokeWidth={2}
              strokeOpacity={1}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      )}
      {active !== null && activeSlot?.forecast && max > 0 && (
        <span
          aria-hidden
          className="pointer-events-none absolute z-[3] h-2 w-2 -translate-x-1/2 translate-y-1/2 rounded-full border border-white"
          style={{
            left: `${((active + 0.5) / slots.length) * 100}%`,
            bottom: `${4 + (Math.max(activeSlot.forecast.predicted, 0) / max) * 86}%`,
            background: FORECAST_COLOR,
          }}
        />
      )}
      {activeSlot && (
        <span
          data-minibar-tooltip="true"
          className={cn(
            "pointer-events-none absolute -top-8 z-20 max-w-[min(22rem,80vw)] truncate whitespace-nowrap rounded-full bg-navy-900 px-2.5 py-0.5 text-xs font-semibold text-white shadow-sm",
            alignRight ? "right-0" : "left-0",
          )}
        >
          {tooltipText(activeSlot)}
        </span>
      )}
    </span>
  );
}
