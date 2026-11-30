/**
 * Pure, client-safe Gross Operating Margin (Revenue - Purchase VHP) calculations and chart series.
 * Aligns bucketing (<= 62 days daily, > 62 days Monday–Sunday weekly) with HeroChart / day-series.ts
 * while preserving negative margins honestly without clamping to zero.
 */
import { rangeText } from "@/lib/format-date";
import { dayName } from "./day-series";
import { outletKey, revenueOutletFor } from "./outlet-match";
import { articleGroup, type PurchaseGroup } from "./purchase-groups";
import type { DateSpan } from "./range-report";
import { samePeriodLastMonth } from "./revenue-nett";
import { weekStart, type RevenueCharts } from "./revenue-trend";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
/** Same threshold as day-series.ts so both overview hero charts switch to weekly together. */
const MAX_DAYS = 62;
const DAY_MS = 86_400_000;

/** Canonical merged F&B outlets (Room Service and Banquet fold into d'Bistro via revenueOutletFor). */
const FNB_OUTLET_KEYS = new Set(["bar karaoke & dbc", "sunset grill", "bistro"]);

export interface PurchaseDayRow {
  date: string;
  amount: number;
  /** Food (1xx) + Beverage (2xx) receiving total on that date. */
  fnbAmount?: number;
}

export interface GrossMarginChartPoint {
  start: string;
  end: string;
  /** "Sabtu 14 Nov" or "9–15 Nov". */
  label: string;
  /** "14 Nov" / "9–15 Nov", for the X axis. */
  short: string;
  /** null when no data exists for this day/bucket. */
  revenue: number | null;
  /** null when no data exists; 0 when a covered day had revenue and no receiving receipts. */
  purchase: number | null;
  /** Honest revenue - purchase; may be negative, never clamped to 0. */
  grossMargin: number | null;
  /** Alias of grossMargin aligned with ChartPoint.value for shared axis/layout helpers. */
  value: number | null;
  /** revenue > 0 ? (grossMargin / revenue) * 100 : null. */
  marginPct: number | null;
  /** % change vs same weekday last week (hari) or previous full week (minggu); null when baseline <= 0. */
  changePct: number | null;
  /** Comparison day/week label; null when changePct is null. */
  against: string | null;
}

export interface GrossMarginExtreme {
  start: string;
  end: string;
  label: string;
  grossMargin: number;
  revenue: number;
  purchase: number;
  marginPct: number | null;
}

export interface FnbGrossMarginSummary {
  revenue: number;
  purchase: number;
  grossMargin: number;
  marginPct: number | null;
  purchaseRatioPct: number | null;
  outlets: string[];
}

export interface GrossMarginData {
  start: string;
  end: string;
  /** Exact totalRevenue - totalPurchase (Basis Belanja VHP); null when revenue data does not exist. */
  totalGrossMargin: number | null;
  /** totalRevenue > 0 ? (totalGrossMargin / totalRevenue) * 100 : null. */
  marginPct: number | null;
  totalRevenue: number | null;
  totalPurchase: number;
  /** totalRevenue > 0 ? (totalPurchase / totalRevenue) * 100 : null. */
  purchaseRatioPct: number | null;
  /** Comparison period (samePeriodLastMonth) gross margin; null without both revenue and purchase coverage. */
  previousGrossMargin: number | null;
  previousMarginPct: number | null;
  previousRevenue: number | null;
  previousPurchase: number | null;
  previousRange: { start: string; end: string } | null;
  previousRangeLabel: string | null;
  /** % change vs previousGrossMargin; null when previousGrossMargin is null or <= 0. */
  changePct: number | null;
  /** Average gross margin per observed day (up to dataUntil when range extends past actual data). */
  avgPerDay: number | null;
  activeDays: number;
  bestPoint: GrossMarginExtreme | null;
  lowestPoint: GrossMarginExtreme | null;
  /** True when daily purchase lines exist in range or purchase uploads cover the observed range. */
  purchaseCovered: boolean;
  /** Latest calendar date inside [start, end] with revenue or purchase data. */
  dataUntil: string | null;
  /** F&B outlets revenue minus Food & Beverage purchases; null when incomplete (Zero Mock Data). */
  fnbGrossMargin: FnbGrossMarginSummary | null;
  unit: "hari" | "minggu";
  points: GrossMarginChartPoint[];
  lastIndex: number;
  purchaseDays: PurchaseDayRow[];
}

export interface BuildGrossMarginInput {
  start: string;
  end: string;
  /** Authoritative total revenue for the range (meeting.total_revenue), or null when revenueSource === "none". */
  totalRevenue: number | null;
  /** Authoritative total purchase for the range (meeting.total_purchase). */
  totalPurchase: number;
  revenueDays: RevenueCharts["days"];
  revenueLastDay?: string | null;
  purchaseDays: PurchaseDayRow[];
  purchaseCoverage?: DateSpan[];
  previousRevenue?: { start: string; end: string; outlets: Record<string, number> } | null;
  outlets?: { outlet_name: string; revenue_amount: number; revenue_available?: boolean }[];
  missingOutlets?: string[];
  purchaseGroups?: Pick<PurchaseGroup, "main" | "total">[];
  extendRunningMonth?: boolean;
}

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const calendarDays = (start: string, end: string): number =>
  Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1;

const dayMonth = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

const spanName = (a: string, b: string): string =>
  a === b
    ? dayMonth(a)
    : a.slice(0, 7) === b.slice(0, 7)
      ? `${Number(a.slice(8, 10))}–${dayMonth(b)}`
      : `${dayMonth(a)}–${dayMonth(b)}`;

const monthEnd = (iso: string): string => addDays(`${addDays(`${iso.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);

/** Baseline <= 0 returns null so negative-to-positive swings do not invert the sign of changePct. */
const pct = (now: number, before: number): number | null => (before > 0 ? ((now - before) / before) * 100 : null);

function isSpanCovered(from: string, to: string, spans: DateSpan[]): boolean {
  if (spans.length === 0 || to < from) return false;
  let day = from;
  const sorted = [...spans].sort((a, b) => a.start.localeCompare(b.start));
  for (const s of sorted) {
    if (s.start > day) return false;
    if (s.end >= day) day = addDays(s.end, 1);
    if (day > to) return true;
  }
  return day > to;
}

export function isFnbOutlet(outletName: string): boolean {
  return FNB_OUTLET_KEYS.has(outletKey(revenueOutletFor(outletName)));
}

/** Aggregates raw weekly_purchase_lines rows into sorted daily totals plus Food & Beverage subtotal. */
export function aggregatePurchaseDays(
  lines: { receive_date: string; amount: unknown; art_no?: string | null }[],
): PurchaseDayRow[] {
  const byDate = new Map<string, { amount: number; fnbAmount: number }>();
  for (const line of lines) {
    const date = line.receive_date;
    if (!date) continue;
    const amt = Number(line.amount ?? 0);
    if (!Number.isFinite(amt)) continue;
    const cur = byDate.get(date) ?? { amount: 0, fnbAmount: 0 };
    cur.amount += amt;
    const group = articleGroup(line.art_no ?? null).main;
    if (group === "Food" || group === "Beverage") {
      cur.fnbAmount += amt;
    }
    byDate.set(date, cur);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, totals]) => ({ date, amount: totals.amount, fnbAmount: totals.fnbAmount }));
}

/**
 * Daily (<= 62 days) or Monday–Sunday weekly (> 62 days) Gross Operating Margin chart series.
 * Mirrors chartPoints in day-series.ts so column positions and "Data s.d." markers line up with Total revenue.
 */
export function grossMarginChartPoints(input: {
  revenueDays: RevenueCharts["days"];
  purchaseDays: PurchaseDayRow[];
  start: string;
  end: string;
  lastDay?: string | null;
  extendRunningMonth?: boolean;
}): { unit: "hari" | "minggu"; points: GrossMarginChartPoint[]; lastIndex: number } {
  const { start, end } = input;
  const revByDay = new Map<string, number>();
  for (const d of input.revenueDays) {
    const total = Object.values(d.outlets).reduce((s, v) => s + v, 0);
    revByDay.set(d.date, (revByDay.get(d.date) ?? 0) + total);
  }
  const purByDay = new Map<string, number>();
  for (const p of input.purchaseDays) {
    purByDay.set(p.date, (purByDay.get(p.date) ?? 0) + p.amount);
  }

  let effectiveLastDay: string | null = input.lastDay ?? null;
  for (const d of revByDay.keys()) {
    if (effectiveLastDay === null || d > effectiveLastDay) effectiveLastDay = d;
  }
  for (const d of purByDay.keys()) {
    if (effectiveLastDay === null || d > effectiveLastDay) effectiveLastDay = d;
  }

  const length = calendarDays(start, end);
  const points: GrossMarginChartPoint[] = [];
  let unit: "hari" | "minggu" = "hari";

  if (length <= MAX_DAYS) {
    const allowExtend = input.extendRunningMonth ?? true;
    const running =
      allowExtend &&
      start.endsWith("-01") &&
      start.slice(0, 7) === end.slice(0, 7) &&
      (effectiveLastDay === null || end >= effectiveLastDay);
    const last = running ? monthEnd(end) : end;

    for (let d = start; d <= last; d = addDays(d, 1)) {
      const hasData = d <= end && (revByDay.has(d) || purByDay.has(d));
      if (!hasData) {
        points.push({
          start: d,
          end: d,
          label: dayName(d),
          short: dayMonth(d),
          revenue: null,
          purchase: null,
          grossMargin: null,
          value: null,
          marginPct: null,
          changePct: null,
          against: null,
        });
        continue;
      }
      const revenue = revByDay.get(d) ?? 0;
      const purchase = purByDay.get(d) ?? 0;
      const grossMargin = revenue - purchase;
      const marginPct = revenue > 0 ? (grossMargin / revenue) * 100 : null;
      const beforeDay = addDays(d, -7);
      const hasBefore = revByDay.has(beforeDay) || purByDay.has(beforeDay);
      const beforeMargin = hasBefore ? (revByDay.get(beforeDay) ?? 0) - (purByDay.get(beforeDay) ?? 0) : null;
      const changePct = beforeMargin === null ? null : pct(grossMargin, beforeMargin);
      points.push({
        start: d,
        end: d,
        label: dayName(d),
        short: dayMonth(d),
        revenue,
        purchase,
        grossMargin,
        value: grossMargin,
        marginPct,
        changePct,
        against: changePct === null ? null : dayName(beforeDay),
      });
    }
  } else {
    unit = "minggu";
    let prev: { grossMargin: number; full: boolean; label: string } | null = null;
    for (let from = start; from <= end; ) {
      const sunday = addDays(weekStart(from), 6);
      const to = sunday < end ? sunday : end;
      let rev = 0;
      let pur = 0;
      let found = 0;
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (revByDay.has(d) || purByDay.has(d)) {
          rev += revByDay.get(d) ?? 0;
          pur += purByDay.get(d) ?? 0;
          found += 1;
        }
      }
      const label = spanName(from, to);
      if (found === 0) {
        points.push({
          start: from,
          end: to,
          label,
          short: label,
          revenue: null,
          purchase: null,
          grossMargin: null,
          value: null,
          marginPct: null,
          changePct: null,
          against: null,
        });
        prev = { grossMargin: 0, full: false, label };
      } else {
        const grossMargin = rev - pur;
        const marginPct = rev > 0 ? (grossMargin / rev) * 100 : null;
        const full = found === 7;
        const changePct = full && prev?.full ? pct(grossMargin, prev.grossMargin) : null;
        points.push({
          start: from,
          end: to,
          label,
          short: label,
          revenue: rev,
          purchase: pur,
          grossMargin,
          value: grossMargin,
          marginPct,
          changePct,
          against: changePct === null ? null : prev!.label,
        });
        prev = { grossMargin, full, label };
      }
      from = addDays(to, 1);
    }
  }

  return { unit, points, lastIndex: points.findLastIndex((p) => p.grossMargin !== null) };
}

function computeFnbGrossMargin(input: {
  start: string;
  end: string;
  totalRevenue: number | null;
  totalPurchase: number;
  purchaseCovered: boolean;
  outlets?: { outlet_name: string; revenue_amount: number; revenue_available?: boolean }[];
  missingOutlets?: string[];
  purchaseGroups?: Pick<PurchaseGroup, "main" | "total">[];
  purchaseDays: PurchaseDayRow[];
}): FnbGrossMarginSummary | null {
  if (input.totalRevenue === null || !input.purchaseCovered || !input.outlets || input.outlets.length === 0) {
    return null;
  }
  if (input.missingOutlets?.some((name) => isFnbOutlet(name))) {
    return null;
  }

  const matched = input.outlets.filter((o) => isFnbOutlet(o.outlet_name));
  if (matched.length === 0 || matched.some((o) => o.revenue_available === false)) {
    return null;
  }

  const revenue = matched.reduce((s, o) => s + o.revenue_amount, 0);
  if (revenue <= 0) return null;

  let purchase: number | null = null;
  const hasCompleteGroups =
    input.purchaseGroups !== undefined && (input.totalPurchase === 0 || input.purchaseGroups.length > 0);
  if (hasCompleteGroups) {
    purchase = input.purchaseGroups!
      .filter((g) => g.main === "Food" || g.main === "Beverage")
      .reduce((s, g) => s + g.total, 0);
  } else {
    const inRange = input.purchaseDays.filter((p) => p.date >= input.start && p.date <= input.end);
    if (inRange.length > 0 && inRange.every((p) => typeof p.fnbAmount === "number")) {
      purchase = inRange.reduce((s, p) => s + (p.fnbAmount ?? 0), 0);
    }
  }
  if (purchase === null) return null;

  const grossMargin = revenue - purchase;
  return {
    revenue,
    purchase,
    grossMargin,
    marginPct: (grossMargin / revenue) * 100,
    purchaseRatioPct: (purchase / revenue) * 100,
    outlets: [...new Set(matched.map((o) => revenueOutletFor(o.outlet_name)))],
  };
}

/** Builds the complete Gross Operating Margin payload for the dashboard Overview card. */
export function buildGrossMarginData(input: BuildGrossMarginInput): GrossMarginData {
  const { start, end, totalRevenue, totalPurchase } = input;
  const sortedPurchaseDays = [...input.purchaseDays].sort((a, b) => a.date.localeCompare(b.date));
  const sortedRevenueDays = [...input.revenueDays].sort((a, b) => a.date.localeCompare(b.date));

  const totalGrossMargin = totalRevenue === null ? null : totalRevenue - totalPurchase;
  const marginPct =
    totalRevenue !== null && totalRevenue > 0 && totalGrossMargin !== null ? (totalGrossMargin / totalRevenue) * 100 : null;
  const purchaseRatioPct = totalRevenue !== null && totalRevenue > 0 ? (totalPurchase / totalRevenue) * 100 : null;

  const series = grossMarginChartPoints({
    revenueDays: totalRevenue === null ? [] : sortedRevenueDays,
    purchaseDays: totalRevenue === null ? [] : sortedPurchaseDays,
    start,
    end,
    lastDay: input.revenueLastDay,
    extendRunningMonth: input.extendRunningMonth,
  });

  let dataUntil: string | null = null;
  for (const d of sortedRevenueDays) {
    if (d.date >= start && d.date <= end && (dataUntil === null || d.date > dataUntil)) dataUntil = d.date;
  }
  for (const p of sortedPurchaseDays) {
    if (p.date >= start && p.date <= end && (dataUntil === null || p.date > dataUntil)) dataUntil = p.date;
  }

  const observedEnd = dataUntil && dataUntil >= start && dataUntil < end ? dataUntil : end;
  const hasPurchaseInRange = sortedPurchaseDays.some((p) => p.date >= start && p.date <= end);
  const hasCoverageForObserved = Boolean(
    input.purchaseCoverage && input.purchaseCoverage.length > 0 && isSpanCovered(start, observedEnd, input.purchaseCoverage),
  );
  const purchaseCovered = hasPurchaseInRange || (totalRevenue !== null && hasCoverageForObserved);

  const activeDays = totalGrossMargin === null ? 0 : Math.max(1, calendarDays(start, observedEnd));
  const avgPerDay = totalGrossMargin === null ? null : totalGrossMargin / activeDays;

  const knownPoints = series.points.filter(
    (p): p is GrossMarginChartPoint & { grossMargin: number; revenue: number; purchase: number } =>
      p.grossMargin !== null && p.revenue !== null && p.purchase !== null,
  );
  const toExtreme = (p: GrossMarginChartPoint & { grossMargin: number; revenue: number; purchase: number }): GrossMarginExtreme => ({
    start: p.start,
    end: p.end,
    label: p.label,
    grossMargin: p.grossMargin,
    revenue: p.revenue,
    purchase: p.purchase,
    marginPct: p.marginPct,
  });
  const bestPoint = knownPoints.length
    ? toExtreme(knownPoints.reduce((a, b) => (b.grossMargin > a.grossMargin ? b : a)))
    : null;
  const lowestPoint = knownPoints.length
    ? toExtreme(knownPoints.reduce((a, b) => (b.grossMargin < a.grossMargin ? b : a)))
    : null;

  // Previous period comparison (same dates last month, or same length right before when > 31 days).
  let previousGrossMargin: number | null = null;
  let previousMarginPct: number | null = null;
  let previousRevenueVal: number | null = null;
  let previousPurchaseVal: number | null = null;
  let previousRange: { start: string; end: string } | null = null;
  let previousRangeLabel: string | null = null;
  let changePct: number | null = null;

  if (totalGrossMargin !== null) {
    const prevSpec = input.previousRevenue
      ? { start: input.previousRevenue.start, end: input.previousRevenue.end }
      : samePeriodLastMonth(start, end);

    let prevRev: number | null = null;
    if (input.previousRevenue !== undefined) {
      prevRev =
        input.previousRevenue === null
          ? null
          : Object.values(input.previousRevenue.outlets).reduce((s, v) => s + v, 0);
    } else {
      const firstRev = sortedRevenueDays[0]?.date;
      if (firstRev && prevSpec.start >= firstRev) {
        prevRev = sortedRevenueDays
          .filter((d) => d.date >= prevSpec.start && d.date <= prevSpec.end)
          .reduce((s, d) => s + Object.values(d.outlets).reduce((os, v) => os + v, 0), 0);
      }
    }

    const prevPurchaseCovered =
      input.purchaseCoverage !== undefined
        ? input.purchaseCoverage.length > 0 && isSpanCovered(prevSpec.start, prevSpec.end, input.purchaseCoverage)
        : sortedPurchaseDays.length > 0 &&
          ((sortedPurchaseDays[0].date <= prevSpec.start && sortedPurchaseDays.at(-1)!.date >= prevSpec.end) ||
            sortedPurchaseDays.some((p) => p.date >= prevSpec.start && p.date <= prevSpec.end));

    if (prevRev !== null && prevPurchaseCovered) {
      const prevPur = sortedPurchaseDays
        .filter((p) => p.date >= prevSpec.start && p.date <= prevSpec.end)
        .reduce((s, p) => s + p.amount, 0);
      previousRevenueVal = prevRev;
      previousPurchaseVal = prevPur;
      previousGrossMargin = prevRev - prevPur;
      previousMarginPct = prevRev > 0 ? (previousGrossMargin / prevRev) * 100 : null;
      previousRange = prevSpec;
      previousRangeLabel = rangeText(prevSpec.start, prevSpec.end);
      changePct = pct(totalGrossMargin, previousGrossMargin);
    }
  }

  const fnbGrossMargin = computeFnbGrossMargin({
    start,
    end,
    totalRevenue,
    totalPurchase,
    purchaseCovered,
    outlets: input.outlets,
    missingOutlets: input.missingOutlets,
    purchaseGroups: input.purchaseGroups,
    purchaseDays: sortedPurchaseDays,
  });

  return {
    start,
    end,
    totalGrossMargin,
    marginPct,
    totalRevenue,
    totalPurchase,
    purchaseRatioPct,
    previousGrossMargin,
    previousMarginPct,
    previousRevenue: previousRevenueVal,
    previousPurchase: previousPurchaseVal,
    previousRange,
    previousRangeLabel,
    changePct,
    avgPerDay,
    activeDays,
    bestPoint,
    lowestPoint,
    purchaseCovered,
    dataUntil,
    fnbGrossMargin,
    unit: series.unit,
    points: series.points,
    lastIndex: series.lastIndex,
    purchaseDays: sortedPurchaseDays,
  };
}
