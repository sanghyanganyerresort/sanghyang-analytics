"use client";

import { useMemo, useState } from "react";
import { direction, gridLines } from "@/lib/dashboard/day-series";
import type { GrossMarginChartPoint, GrossMarginData } from "@/lib/dashboard/gross-margin";
import { formatPct, formatRp, formatRpShort } from "@/lib/format-currency";
import { rangeText } from "@/lib/format-date";
import { cn } from "@/lib/utils";
import { SkeuoCard } from "@/components/skeuo/ui";
import { ChartAxis, smoothSvgPath } from "./hero-chart";

const MODES = [
  { id: "batang", label: "Batang" },
  { id: "titik", label: "Titik" },
  { id: "margin", label: "Margin %" },
] as const;

type MarginChartMode = (typeof MODES)[number]["id"];

const COLOR = {
  naik: "var(--color-naik)",
  turun: "var(--color-turun)",
  sama: "var(--color-netral)",
  tanpa: "var(--color-netral)",
} as const;

const DOT_PX = 9;
const PLOT_HEIGHT_PX = 256;
const TOP_HEADROOM_PCT = 14;
const NEG_BOTTOM_PAD_PCT = 6;

function formatSignedRp(value: number): string {
  if (value < 0) return `-Rp ${Math.round(Math.abs(value)).toLocaleString("id-ID")}`;
  return formatRp(value);
}

function formatRpShortPrefixed(value: number): string {
  if (value < 0) return `-Rp ${formatRpShort(Math.abs(value))}`;
  return `Rp ${formatRpShort(value)}`;
}

/** Warna batang atau titik margin: nilai negatif selalu merah walaupun tanpa pembanding. */
export function marginBarColor(point: Pick<GrossMarginChartPoint, "grossMargin" | "changePct">): string {
  if (point.grossMargin === null) return COLOR.tanpa;
  if (point.grossMargin < 0) return COLOR.turun;
  return COLOR[direction(point.changePct)];
}

/** Teks detail satu titik untuk headline hover dan aria-label tanpa em dash. */
export function formatMarginDetail(point: GrossMarginChartPoint): string {
  if (point.grossMargin === null) return `${point.label}: belum ada data`;
  const pctPart = point.marginPct !== null ? ` (${formatPct(point.marginPct)})` : "";
  const rev = formatRpShort(point.revenue ?? 0);
  const pur = formatRpShort(point.purchase ?? 0);
  const breakdown = ` · Revenue ${rev} - Purchase ${pur}`;
  const d = direction(point.changePct);
  const change =
    point.changePct === null || !point.against
      ? ""
      : d === "sama"
        ? ` · sama dengan ${point.against}`
        : ` · ${d} ${formatPct(Math.abs(point.changePct))} dari ${point.against}`;
  return `${point.label}: ${formatSignedRp(point.grossMargin)}${pctPart}${breakdown}${change}`;
}

export interface MarginScale {
  maxPos: number;
  minNeg: number;
  hasNegative: boolean;
  /** Posisi garis baseline Rp 0 diukur dari bawah plot (0..100%). */
  zeroBottomPct: number;
  /** Tinggi batang absolut (% dari tinggi plot) pada skala linear proporsional. */
  barHeightPct: (value: number) => number;
  /** Posisi vertikal sebuah nilai diukur dari bawah plot (%). */
  bottomPctOf: (value: number) => number;
  /** Daftar nilai garis kisi Y yang tidak saling menumpuk. */
  gridTicks: number[];
}

/** Menghitung skala Y linear proporsional yang menampung nilai positif dan negatif secara jujur. */
export function computeMarginScale(points: GrossMarginChartPoint[]): MarginScale {
  let maxPos = 0;
  let minNeg = 0;
  for (const p of points) {
    if (p.grossMargin === null) continue;
    if (p.grossMargin > maxPos) maxPos = p.grossMargin;
    if (p.grossMargin < minNeg) minNeg = p.grossMargin;
  }

  const hasNegative = minNeg < 0;
  if (!hasNegative) {
    const usable = 100 - TOP_HEADROOM_PCT;
    const scalePerRp = maxPos > 0 ? usable / maxPos : 0;
    return {
      maxPos,
      minNeg: 0,
      hasNegative: false,
      zeroBottomPct: 0,
      barHeightPct: (v) => Math.abs(v) * scalePerRp,
      bottomPctOf: (v) => Math.max(0, v) * scalePerRp,
      gridTicks: gridLines(maxPos),
    };
  }

  const absNeg = Math.abs(minNeg);
  const totalSpan = maxPos + absNeg;
  const usable = 100 - TOP_HEADROOM_PCT - NEG_BOTTOM_PAD_PCT;
  const scalePerRp = totalSpan > 0 ? usable / totalSpan : 0;
  const zeroBottomPct = NEG_BOTTOM_PAD_PCT + absNeg * scalePerRp;
  const minTickSepPct = 11;

  const posTicks = gridLines(maxPos).filter((g) => g * scalePerRp >= minTickSepPct);
  const negTicks = gridLines(absNeg)
    .map((g) => -g)
    .filter((g) => Math.abs(g) * scalePerRp >= minTickSepPct);

  return {
    maxPos,
    minNeg,
    hasNegative: true,
    zeroBottomPct,
    barHeightPct: (v) => Math.abs(v) * scalePerRp,
    bottomPctOf: (v) => zeroBottomPct + v * scalePerRp,
    gridTicks: [...negTicks.reverse(), 0, ...posTicks],
  };
}

function bidirectionalDotStep(maxPos: number, absNeg: number, zeroBottomPct: number, hasNegative: boolean): number {
  const posPx = ((100 - TOP_HEADROOM_PCT - zeroBottomPct) / 100) * PLOT_HEIGHT_PX;
  const negPx = hasNegative ? ((zeroBottomPct - NEG_BOTTOM_PAD_PCT) / 100) * PLOT_HEIGHT_PX : PLOT_HEIGHT_PX;
  const maxPosDots = Math.max(1, Math.floor(posPx / DOT_PX));
  const maxNegDots = Math.max(1, Math.floor(negPx / DOT_PX));

  for (let unit = 100_000; ; unit *= 10) {
    for (const k of [1, 2, 5]) {
      const step = unit * k;
      const fitsPos = maxPos <= 0 || Math.round(maxPos / step) <= maxPosDots;
      const fitsNeg = !hasNegative || absNeg <= 0 || Math.round(absNeg / step) <= maxNegDots;
      if (fitsPos && fitsNeg) return step;
    }
  }
}

interface MarginPctScale {
  minPct: number;
  maxPct: number;
  hasNegative: boolean;
  yOf: (pct: number) => number;
  bottomPctOf: (pct: number) => number;
  ticks: number[];
}

function computePctScale(points: GrossMarginChartPoint[]): MarginPctScale {
  const vals = points.map((p) => p.marginPct).filter((v): v is number => v !== null && Number.isFinite(v));
  const rawMax = vals.length ? Math.max(100, ...vals) : 100;
  const rawMin = vals.length ? Math.min(0, ...vals) : 0;
  const hasNegative = rawMin < 0;

  const maxPct = Math.ceil(rawMax / 20) * 20;
  const minPct = hasNegative ? Math.floor(rawMin / 20) * 20 : 0;
  const span = Math.max(20, maxPct - minPct);
  const topPad = 12;
  const bottomPad = hasNegative ? 8 : 6;
  const usable = 100 - topPad - bottomPad;

  const bottomPctOf = (pct: number) => bottomPad + ((pct - minPct) / span) * usable;
  const yOf = (pct: number) => 100 - bottomPctOf(pct);

  const ticks: number[] = [];
  if (hasNegative) {
    const negTick = minPct;
    if (Math.abs(bottomPctOf(0) - bottomPctOf(negTick)) >= 11) ticks.push(negTick);
  }
  ticks.push(0);
  if (maxPct >= 50 && Math.abs(bottomPctOf(50) - bottomPctOf(0)) >= 11) ticks.push(50);
  if (Math.abs(bottomPctOf(maxPct) - bottomPctOf(ticks.at(-1) ?? 0)) >= 11) ticks.push(maxPct);

  return { minPct, maxPct, hasNegative, yOf, bottomPctOf, ticks };
}

function contiguousPctRuns(points: GrossMarginChartPoint[]): { index: number; pct: number }[][] {
  const runs: { index: number; pct: number }[][] = [];
  let cur: { index: number; pct: number }[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const pct = points[i].marginPct;
    if (pct !== null && Number.isFinite(pct)) {
      cur.push({ index: i, pct });
    } else if (cur.length > 0) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) runs.push(cur);
  return runs;
}

function MarginChangeChip({ pct }: { pct: number | null }) {
  const d = direction(pct);
  if (pct === null) {
    return (
      <span className="whitespace-nowrap rounded-full bg-cream-200 px-3 py-0.5 text-sm font-semibold text-navy-600">
        tanpa pembanding
      </span>
    );
  }
  const tone = d === "naik" ? "bg-naik text-white" : d === "turun" ? "bg-turun text-white" : "bg-cream-200 text-navy-700";
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-0.5 text-sm font-semibold tabular-nums", tone)}>
      {d === "naik" ? "▲ " : d === "turun" ? "▼ " : ""}
      {pct >= 500
        ? `jadi ${(1 + pct / 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })} kali`
        : d === "sama"
          ? d
          : `${d} ${formatPct(Math.abs(pct))}`}
    </span>
  );
}

function DataUntilMarker({ at, label }: { at: number; label: string }) {
  const left = `${at}%`;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 z-10" style={{ left }}>
      <div className="absolute -top-1 bottom-0 left-0 w-px bg-navy-900" />
      <span
        data-marker-pill="above"
        className={cn(
          "absolute -top-7 flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full bg-navy-900 px-2.5 text-xs font-semibold text-white",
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

/**
 * Kartu Gross Operating Margin di tab Ringkasan dengan ukuran, tipografi, dan tata letak sejajar Total revenue.
 * Mendukung nilai negatif secara jujur pada baseline Rp 0 serta tiga tampilan: Batang, Titik, dan Margin %.
 */
export function GrossMarginCard({ data }: { data: GrossMarginData | null }) {
  const [mode, setMode] = useState<MarginChartMode>("batang");
  const [active, setActive] = useState<number | null>(null);

  const points = useMemo(() => data?.points ?? [], [data?.points]);
  const unit = data?.unit ?? "hari";
  const lastIndex = data?.lastIndex ?? -1;

  const scale = useMemo(() => computeMarginScale(points), [points]);
  const pctScale = useMemo(() => computePctScale(points), [points]);
  const dotStepVal = useMemo(
    () => bidirectionalDotStep(scale.maxPos, Math.abs(scale.minNeg), scale.zeroBottomPct, scale.hasNegative),
    [scale.maxPos, scale.minNeg, scale.zeroBottomPct, scale.hasNegative],
  );

  const topMinGap = points.length > 35 ? 4 : 2;
  const topPositive = useMemo(
    () =>
      new Set(
        points
          .map((p, i) => ({ i, v: p.grossMargin ?? 0 }))
          .sort((a, b) => b.v - a.v)
          .slice(0, 3)
          .filter((x, k, all) => x.v > 0 && all.slice(0, k).every((y) => Math.abs(y.i - x.i) >= topMinGap))
          .map((x) => x.i),
      ),
    [points, topMinGap],
  );

  const pctPaths = useMemo(() => {
    if (mode !== "margin" || points.length === 0) return [];
    const n = points.length;
    const xOf = (i: number) => ((i + 0.5) / n) * 1000;
    return contiguousPctRuns(points)
      .filter((run) => run.length >= 2)
      .map((run) => smoothSvgPath(run.map((r) => ({ x: xOf(r.index), y: pctScale.yOf(r.pct) })), 0, 100));
  }, [mode, points, pctScale]);

  if (!data) {
    return (
      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Gross Operating Margin</h2>
        <p className="mt-2 text-base text-navy-600">Belum ada data.</p>
      </SkeuoCard>
    );
  }

  const shown = active ?? lastIndex;
  const open = lastIndex >= 0 && lastIndex < points.length - 1;
  const totalMargin = data.totalGrossMargin;
  const isNegativeTotal = totalMargin !== null && totalMargin < 0;

  return (
    <SkeuoCard className="p-5">
      <div className="grid gap-6 xl:grid-cols-[14rem_minmax(0,1fr)]">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-navy-900">Gross Operating Margin</h2>
          <p className="text-sm text-navy-600">{rangeText(data.start, data.end)}</p>
          <p
            className={cn(
              "mt-2 whitespace-nowrap text-5xl font-light tabular-nums tracking-tight",
              isNegativeTotal ? "text-turun" : "text-navy-900",
            )}
          >
            {totalMargin === null ? "—" : formatRpShort(totalMargin)}
          </p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-sm text-navy-600">
            {totalMargin === null ? (
              "Belum ada data"
            ) : (
              <>
                <span className="tabular-nums">{formatSignedRp(totalMargin)}</span>
                {data.marginPct !== null && <span className="tabular-nums">· Margin {formatPct(data.marginPct)}</span>}
              </>
            )}
          </p>
          {totalMargin !== null && (
            <div className="mt-3">
              <MarginChangeChip pct={data.changePct} />
              {data.previousRangeLabel && data.previousGrossMargin !== null && (
                <p className="mt-1.5 text-sm text-navy-600">
                  dari {formatRpShort(data.previousGrossMargin)}
                  <br />
                  {data.previousRangeLabel}
                </p>
              )}
            </div>
          )}
          <dl className="mt-4 text-sm">
            <div className="flex justify-between gap-3 border-t border-cream-300 py-2">
              <dt className="text-navy-600">Margin operasional</dt>
              <dd className="font-semibold tabular-nums text-navy-900">
                {data.marginPct === null ? "—" : formatPct(data.marginPct)}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-t border-cream-300 py-2">
              <dt className="text-navy-600">Rata-rata per hari</dt>
              <dd className="font-semibold tabular-nums text-navy-900">
                {data.avgPerDay === null ? "—" : formatRpShort(data.avgPerDay)}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-t border-cream-300 py-2">
              <dt className="text-navy-600">Tertinggi</dt>
              <dd className="text-right font-semibold tabular-nums text-navy-900">
                {data.bestPoint ? data.bestPoint.label : "—"}
                {data.bestPoint && (
                  <span className="block font-normal text-navy-700">{formatSignedRp(data.bestPoint.grossMargin)}</span>
                )}
              </dd>
            </div>
          </dl>
        </div>

        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-semibold text-navy-900">Gross Operating Margin per {unit}</h3>
            <div role="group" aria-label="Bentuk grafik Gross Operating Margin" className="skeuo-inset flex gap-1 p-1">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={cn(
                    "min-h-9 rounded-xl px-3.5 text-sm font-semibold",
                    mode === m.id ? "skeuo-pill-light" : "text-navy-600 hover:text-navy-900",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <figure aria-label={`Gross Operating Margin per ${unit}`}>
            <p className="min-h-6 text-base font-semibold text-navy-900" aria-live="polite">
              {points[shown] ? formatMarginDetail(points[shown]) : "Belum ada data"}
            </p>

            <div className={cn("flex", open ? "mt-8" : "mt-2")}>
              {mode === "batang" && (
                <div aria-hidden className="relative hidden h-64 w-16 shrink-0 sm:block">
                  {scale.gridTicks.map((g) => (
                    <span
                      key={g}
                      className={cn(
                        "absolute left-0 translate-y-1/2 whitespace-nowrap text-xs tabular-nums",
                        g === 0 ? "font-semibold text-navy-800" : "text-navy-600",
                      )}
                      style={{ bottom: `${scale.bottomPctOf(g)}%` }}
                    >
                      {g === 0 ? "Rp 0" : formatRpShort(g)}
                    </span>
                  ))}
                </div>
              )}

              {mode === "margin" && (
                <div aria-hidden className="relative hidden h-64 w-16 shrink-0 sm:block">
                  {pctScale.ticks.map((t) => (
                    <span
                      key={t}
                      className={cn(
                        "absolute left-0 translate-y-1/2 whitespace-nowrap text-xs tabular-nums",
                        t === 0 ? "font-semibold text-navy-800" : "text-navy-600",
                      )}
                      style={{ bottom: `${pctScale.bottomPctOf(t)}%` }}
                    >
                      {t}%
                    </span>
                  ))}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="relative h-64 border-b border-cream-400">
                  {mode === "batang" &&
                    scale.gridTicks.map((g) =>
                      g === 0 ? null : (
                        <span
                          key={g}
                          aria-hidden
                          className="absolute inset-x-0 border-t border-cream-300"
                          style={{ bottom: `${scale.bottomPctOf(g)}%` }}
                        />
                      ),
                    )}

                  {mode !== "margin" && scale.hasNegative && (
                    <span
                      aria-hidden
                      data-margin-baseline="zero"
                      className="pointer-events-none absolute inset-x-0 z-[2] h-px bg-navy-400"
                      style={{ bottom: `${scale.zeroBottomPct}%` }}
                    />
                  )}

                  {mode === "margin" &&
                    pctScale.ticks.map((t) => (
                      <span
                        key={t}
                        aria-hidden
                        data-margin-baseline={t === 0 ? "zero" : undefined}
                        className={cn(
                          "pointer-events-none absolute inset-x-0",
                          t === 0 ? "z-[2] h-px bg-navy-400" : "border-t border-cream-300",
                        )}
                        style={{ bottom: `${pctScale.bottomPctOf(t)}%` }}
                      />
                    ))}

                  {open && (
                    <DataUntilMarker
                      at={((lastIndex + 1) / points.length) * 100}
                      label={`Data s.d. ${points[lastIndex].short}`}
                    />
                  )}

                  {mode === "margin" && pctPaths.length > 0 && (
                    <svg
                      aria-hidden
                      viewBox="0 0 1000 100"
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-0 z-[4] h-full w-full overflow-visible"
                    >
                      {pctPaths.map((d, idx) => (
                        <path
                          key={`pct-${idx}`}
                          d={d}
                          fill="none"
                          stroke="var(--color-navy-900)"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      ))}
                    </svg>
                  )}

                  <div className="relative z-[3] flex h-full">
                    {points.map((p, i) => {
                      const color = marginBarColor(p);
                      const isActive = active === i;
                      const gm = p.grossMargin;

                      return (
                        <button
                          key={p.start}
                          type="button"
                          data-margin-col={p.start}
                          aria-label={formatMarginDetail(p)}
                          onMouseEnter={() => setActive(i)}
                          onMouseLeave={() => setActive(null)}
                          onFocus={() => setActive(i)}
                          onBlur={() => setActive(null)}
                          className={cn(
                            "relative flex h-full min-w-0 flex-1 cursor-default justify-center",
                            isActive && "bg-navy-900/5",
                          )}
                        >
                          {gm === null ? (
                            <span
                              className={cn(
                                "absolute border border-navy-300",
                                mode === "batang" ? "h-2.5 w-[46%] max-w-5 border-dashed" : "h-[7px] w-[7px] rounded-full",
                              )}
                              style={{ bottom: `calc(${mode === "margin" ? pctScale.bottomPctOf(0) : scale.zeroBottomPct}% + 4px)` }}
                            />
                          ) : mode === "batang" ? (
                            gm >= 0 ? (
                              <>
                                {topPositive.has(i) && (
                                  <span
                                    className="pointer-events-none absolute z-[7] mb-2 hidden whitespace-nowrap rounded bg-cream-50/85 px-0.5 text-xs font-semibold tabular-nums text-navy-900 sm:block"
                                    style={{ bottom: `${scale.zeroBottomPct + scale.barHeightPct(gm)}%` }}
                                  >
                                    {formatRpShort(gm)}
                                  </span>
                                )}
                                <span
                                  data-margin-bar="positive"
                                  className="absolute w-[46%] max-w-9"
                                  style={{
                                    bottom: `${scale.zeroBottomPct}%`,
                                    height: `${scale.barHeightPct(gm)}%`,
                                    minHeight: gm > 0 ? 2 : 0,
                                    background: color,
                                  }}
                                >
                                  <span
                                    aria-hidden
                                    className="absolute left-full top-0 hidden h-full w-[5px] origin-top-left -skew-y-[45deg] md:block"
                                    style={{ background: `color-mix(in srgb, ${color} 62%, white)` }}
                                  />
                                  <span
                                    aria-hidden
                                    className="absolute bottom-full left-0 hidden h-[5px] w-full origin-bottom-left -skew-x-[45deg] md:block"
                                    style={{ background: `color-mix(in srgb, ${color} 34%, white)` }}
                                  />
                                </span>
                              </>
                            ) : (
                              <span
                                data-margin-bar="negative"
                                className="absolute w-[46%] max-w-9 rounded-b-[2px]"
                                style={{
                                  top: `${100 - scale.zeroBottomPct}%`,
                                  height: `${scale.barHeightPct(gm)}%`,
                                  minHeight: 3,
                                  background: COLOR.turun,
                                }}
                              />
                            )
                          ) : mode === "titik" ? (
                            gm >= 0 ? (
                              <span
                                data-margin-bar="positive"
                                className="absolute w-[9px] max-w-full"
                                style={{
                                  bottom: `${scale.zeroBottomPct}%`,
                                  height: Math.max(1, Math.round(gm / dotStepVal)) * DOT_PX,
                                  background: `radial-gradient(circle at center, ${color} 3.4px, transparent 3.9px) bottom center / ${DOT_PX}px ${DOT_PX}px repeat-y`,
                                }}
                              />
                            ) : (
                              <span
                                data-margin-bar="negative"
                                className="absolute w-[9px] max-w-full"
                                style={{
                                  top: `${100 - scale.zeroBottomPct}%`,
                                  height: Math.max(1, Math.round(Math.abs(gm) / dotStepVal)) * DOT_PX,
                                  background: `radial-gradient(circle at center, ${COLOR.turun} 3.4px, transparent 3.9px) top center / ${DOT_PX}px ${DOT_PX}px repeat-y`,
                                }}
                              />
                            )
                          ) : p.marginPct !== null ? (
                            <span
                              aria-hidden
                              data-margin-pct-dot={p.marginPct < 0 ? "negative" : "positive"}
                              className={cn(
                                "pointer-events-none absolute z-[6] translate-y-1/2 rounded-full border border-white",
                                isActive ? "h-3 w-3 border-2 shadow-sm" : points.length > 35 ? "h-1.5 w-1.5" : "h-2 w-2",
                              )}
                              style={{
                                bottom: `${pctScale.bottomPctOf(p.marginPct)}%`,
                                background: p.marginPct < 0 ? COLOR.turun : COLOR.naik,
                              }}
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <ChartAxis points={points} unit={unit} />
              </div>
            </div>

            <div className="mt-2 space-y-1">
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-600">
                {mode === "margin" ? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: COLOR.naik }} />
                      margin positif (&gt;= 0%)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: COLOR.turun }} />
                      margin negatif (&lt; 0%)
                    </span>
                  </>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn("h-2.5 w-2.5", mode === "titik" ? "rounded-full" : "rounded-sm")} style={{ background: COLOR.naik }} />
                      naik dari {unit === "hari" ? "hari yang sama pekan lalu" : "minggu sebelumnya"}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn("h-2.5 w-2.5", mode === "titik" ? "rounded-full" : "rounded-sm")} style={{ background: COLOR.turun }} />
                      turun atau negatif
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn("h-2.5 w-2.5", mode === "titik" ? "rounded-full" : "rounded-sm")} style={{ background: COLOR.tanpa }} />
                      tanpa pembanding
                    </span>
                  </>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("h-2.5 w-2.5 border border-navy-400", mode === "batang" ? "border-dashed" : "rounded-full")} />
                  belum ada data
                </span>
                {mode === "titik" && <span>1 titik = Rp {formatRpShort(dotStepVal)}</span>}
              </p>
              <p className="text-xs text-navy-600">
                Dihitung dari Revenue dikurangi Purchase VHP (basis kas masuk); belum mencakup gaji, utilitas, dan pemakaian gudang Food.
              </p>
            </div>
          </figure>
        </div>
      </div>

      {data.totalRevenue !== null && data.purchaseRatioPct !== null && (
        <div className="mt-4 space-y-2 border-t border-cream-300 pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <span
              aria-hidden
              className={cn("h-2.5 w-2.5 shrink-0 rounded-full", isNegativeTotal ? "bg-turun" : "bg-naik")}
            />
            <p className="min-w-0 flex-1 basis-52 text-base text-navy-800">
              <span className="font-semibold text-navy-900">
                Rasio belanja VHP {formatPct(data.purchaseRatioPct)}
              </span>{" "}
              dari total revenue ({formatRpShortPrefixed(data.totalPurchase)} dari {formatRpShortPrefixed(data.totalRevenue)}).
            </p>
          </div>
          {data.fnbGrossMargin && (
            <p className="pl-5 text-sm text-navy-700">
              <span className="font-semibold text-navy-900">
                F&amp;B Gross Margin: {formatPct(data.fnbGrossMargin.marginPct)}
              </span>{" "}
              ({formatRpShortPrefixed(data.fnbGrossMargin.grossMargin)} dari revenue F&amp;B{" "}
              {formatRpShortPrefixed(data.fnbGrossMargin.revenue)}, rasio belanja{" "}
              {formatPct(data.fnbGrossMargin.purchaseRatioPct)}).
            </p>
          )}
        </div>
      )}
    </SkeuoCard>
  );
}
