/** Pure helpers for the revenue charts (monthly trend, weeks, categories); tested on their own. */
import { revenueCategory, REVENUE_CATEGORIES, type RevenueCategory } from "./revenue-category";
import { samePeriodLastMonth } from "./revenue-nett";
import { NO_FILE } from "./range-report";

export interface RevenueCharts {
  /** Revenue per month and outlet (outlets already merged the dashboard way). */
  months: { month: string; outlets: Record<string, number> }[];
  /** Revenue per day and outlet across the loaded multi-year window. */
  days: { date: string; outlets: Record<string, number> }[];
  /** Gross sales per outlet and category in the selected period, complimentary as its own category. */
  categories: { outlet: string; category: RevenueCategory; sales: number; qty: number }[];
  /** First day present in the loaded daily window (optional for backwards compatibility). */
  firstDay?: string | null;
  /** Last day with sales lines, so a month in progress is labelled "s.d. <day>". */
  lastDay: string | null;
}

const sum = (o: Record<string, number>, outlet: string | null) =>
  outlet ? (o[outlet] ?? 0) : Object.values(o).reduce((s, v) => s + v, 0);

export function monthlySeries(charts: RevenueCharts, outlet: string | null) {
  return charts.months.map((m) => ({ month: m.month, revenue: sum(m.outlets, outlet) }));
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Monday of the week a date falls in (weeks run Monday–Sunday, as in the auditor's file). */
export function weekStart(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((day + 6) % 7));
}

export interface MeetingMonthCandidate {
  period_start: string;
  period_end: string;
  revenue_source?: string | null;
  journal_filename?: string | null;
  fo_journal_filename?: string | null;
  revenue_open_day?: boolean | null;
  total_revenue?: number;
}

/** True when a weekly_meetings row carries actual revenue/sales evidence (not purchase-only or unclosed Rp 0). */
export function meetingHasRevenueEvidence(m: MeetingMonthCandidate): boolean {
  if (m.revenue_open_day && typeof m.total_revenue === "number" && m.total_revenue <= 0) return false;
  if (m.revenue_source === "fo" || m.revenue_source === "journal") return true;
  if (m.journal_filename && m.journal_filename !== NO_FILE) return true;
  if (m.fo_journal_filename && m.fo_journal_filename !== NO_FILE) return true;
  return typeof m.total_revenue === "number" && m.total_revenue > 0;
}

/**
 * Resolves the default landing month on `/` when no explicit filter is passed:
 * keeps `targetMonth` when it has revenue evidence; otherwise falls back to the latest month <= `targetMonth`
 * with actual revenue evidence (e.g. `2026-12` on the morning of 1 Jan 2027 before Night Audit).
 */
export function resolveDefaultDashboardMonth(
  meetings: MeetingMonthCandidate[],
  targetMonth: string,
  opts?: { strictBefore?: string },
): string {
  if (meetings.length === 0) return targetMonth;
  const revMeetings = meetings.filter(meetingHasRevenueEvidence);
  const pool = revMeetings.length > 0 ? revMeetings : meetings;
  const upperBound = opts?.strictBefore;

  if (!upperBound) {
    const coversTarget = pool.some(
      (m) => m.period_start.slice(0, 7) <= targetMonth && m.period_end.slice(0, 7) >= targetMonth,
    );
    if (coversTarget) return targetMonth;
  }

  let bestBefore: string | null = null;
  let bestOverall: string | null = null;
  for (const m of pool) {
    const endYm = m.period_end.slice(0, 7);
    const startYm = m.period_start.slice(0, 7);
    if (bestOverall === null || endYm > bestOverall) bestOverall = endYm;
    if (upperBound) {
      if (endYm < upperBound && (bestBefore === null || endYm > bestBefore)) bestBefore = endYm;
      else if (startYm < upperBound && endYm >= upperBound) {
        const y = Number(upperBound.slice(0, 4));
        const mo = Number(upperBound.slice(5, 7));
        const prevYm = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
        if (prevYm >= startYm && (bestBefore === null || prevYm > bestBefore)) bestBefore = prevYm;
      }
    } else if (endYm <= targetMonth && (bestBefore === null || endYm > bestBefore)) {
      bestBefore = endYm;
    }
  }
  return bestBefore ?? bestOverall ?? targetMonth;
}

/**
 * Computes the dynamic multi-year window needed for daily revenue charts, MoM `previousRevenue`,
 * `-7 hari` weekday coloring, cross-year custom ranges, and 13+ complete Monday–Sunday weeks.
 */
export function requiredRevenueChartWindow(
  periodStart: string,
  periodEnd: string,
): { minDate: string; maxDate: string; years: string[] } {
  const start = periodStart <= periodEnd ? periodStart : periodEnd;
  const end = periodStart <= periodEnd ? periodEnd : periodStart;
  const prev = samePeriodLastMonth(start, end);
  const minus7 = addDays(start, -7);
  const weekOfStart = weekStart(start);
  const weekOfYearStart = weekStart(`${end.slice(0, 4)}-01-01`);
  const thirteenWeeksBack = weekStart(addDays(end, -91));

  const rawMin = [start, prev.start, minus7, weekOfStart, weekOfYearStart, thirteenWeeksBack].sort()[0];
  const minDate = weekStart(rawMin);
  const endYearLast = `${end.slice(0, 4)}-12-31`;
  const maxDate = [end, prev.end, endYearLast].sort().at(-1)!;
  const minYear = Number(minDate.slice(0, 4));
  const maxYear = Number(maxDate.slice(0, 4));
  const years: string[] = [];
  for (let y = minYear; y <= maxYear; y++) years.push(String(y));
  return { minDate, maxDate, years };
}

/**
 * Merges multi-year daily revenue rows into a chronological list within [minDate, maxDate],
 * eliminating duplicate (sale_date, outlet_name) rows if overlapping year batches are passed.
 */
export function mergeRevenueDayRows<T extends { sale_date: string; outlet_name: string }>(
  batches: readonly (readonly T[])[],
  minDate: string,
  maxDate: string,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const rows of batches) {
    for (const r of rows) {
      if (r.sale_date < minDate || r.sale_date > maxDate) continue;
      const key = `${r.sale_date}|${r.outlet_name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
  }
  out.sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.outlet_name.localeCompare(b.outlet_name));
  return out;
}

/** Revenue per week with the change against the week before; a week is complete only when all 7 days fall inside the loaded window. */
export function weeklySeries(charts: RevenueCharts, outlet: string | null) {
  const weeks = new Map<string, number>();
  for (const d of charts.days) weeks.set(weekStart(d.date), (weeks.get(weekStart(d.date)) ?? 0) + sum(d.outlets, outlet));
  const ordered = [...weeks].sort(([a], [b]) => a.localeCompare(b));
  const effectiveFirstDay = charts.firstDay ?? charts.days[0]?.date ?? null;
  const withComplete = ordered.map(([start, revenue]) => {
    const end = addDays(start, 6);
    const complete =
      effectiveFirstDay !== null &&
      charts.lastDay !== null &&
      start >= effectiveFirstDay &&
      end <= charts.lastDay;
    return { start, end, revenue, complete };
  });
  return withComplete.map((w, i) => {
    const prev = i > 0 ? withComplete[i - 1] : null;
    return {
      start: w.start,
      end: w.end,
      revenue: w.revenue,
      complete: w.complete,
      changePct: prev && prev.complete && prev.revenue !== 0 ? ((w.revenue - prev.revenue) / Math.abs(prev.revenue)) * 100 : null,
    };
  });
}

/** Category totals for one outlet (or all), in the fixed category order, empty ones left out. */
export function categorySeries(charts: RevenueCharts, outlet: string | null) {
  const by = new Map<RevenueCategory, { sales: number; qty: number }>();
  for (const c of charts.categories) {
    if (outlet && c.outlet !== outlet) continue;
    const cur = by.get(c.category) ?? { sales: 0, qty: 0 };
    by.set(c.category, { sales: cur.sales + c.sales, qty: cur.qty + c.qty });
  }
  return REVENUE_CATEGORIES.filter((c) => (by.get(c)?.sales ?? 0) !== 0).map((c) => ({ category: c, ...by.get(c)! }));
}

/** Rows from the database roll-ups, folded per merged outlet and grouped category. */
export function buildRevenueCharts(input: {
  months: { month: string; outlet_name: string; revenue: number }[];
  days: { sale_date: string; outlet_name: string; revenue: number }[];
  categories: { outlet_name: string; category: string; sales: number; qty: number }[];
  outletFor: (raw: string) => string;
}): RevenueCharts {
  const months = new Map<string, Record<string, number>>();
  for (const r of input.months) {
    const o = (months.get(r.month) ?? {}) as Record<string, number>;
    const name = input.outletFor(r.outlet_name);
    o[name] = (o[name] ?? 0) + r.revenue;
    months.set(r.month, o);
  }
  const days = new Map<string, Record<string, number>>();
  for (const r of input.days) {
    const o = (days.get(r.sale_date) ?? {}) as Record<string, number>;
    const name = input.outletFor(r.outlet_name);
    o[name] = (o[name] ?? 0) + r.revenue;
    days.set(r.sale_date, o);
  }
  const cats = new Map<string, RevenueCharts["categories"][number]>();
  for (const r of input.categories) {
    const outlet = input.outletFor(r.outlet_name);
    const category = revenueCategory(r.category);
    const k = `${outlet}|${category}`;
    const cur = cats.get(k) ?? { outlet, category, sales: 0, qty: 0 };
    cats.set(k, { ...cur, sales: cur.sales + r.sales, qty: cur.qty + r.qty });
  }
  const dayList = [...days].sort(([a], [b]) => a.localeCompare(b));
  return {
    months: [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, outlets]) => ({ month, outlets })),
    days: dayList.map(([date, outlets]) => ({ date, outlets })),
    categories: [...cats.values()],
    firstDay: dayList[0]?.[0] ?? null,
    lastDay: dayList.at(-1)?.[0] ?? null,
  };
}
