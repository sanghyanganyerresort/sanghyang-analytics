/** Pure helpers for purchase trend charts (monthly, Monday-Sunday weeks) and per-division suppliers. */
import { articleGroup } from "./purchase-groups";
import { weekStart } from "./revenue-trend";

export interface PurchaseDivisionSupplier {
  supplier_name: string;
  purchase_amount: number;
  line_count: number;
}

export interface PurchaseCharts {
  /** Purchase total per month (YYYY-MM, chronological) and VHP main division. */
  months: { month: string; divisions: Record<string, number> }[];
  /** Purchase total per day (YYYY-MM-DD, from 1 Jan of periodEnd year through last data day) and division. */
  days: { date: string; divisions: Record<string, number> }[];
  /** VHP main divisions ordered by largest annual total first; only divisions with total > 0. */
  divisions: string[];
  /** Suppliers per division within the selected period [periodStart, periodEnd], largest purchase_amount first. */
  suppliersByDivision: Record<string, PurchaseDivisionSupplier[]>;
  /** Last receive_date with data in the selected year, so partial months and weeks are marked incomplete. */
  lastDay: string | null;
}

export interface PurchaseLineInput {
  receive_date: string;
  art_no: string | null;
  supplier_name: string | null;
  amount: number;
}

export interface BuildPurchaseChartsInput {
  lines: PurchaseLineInput[];
  /** Optional 4-digit year ("2026") to scope months, days, divisions, and lastDay; defaults to all lines. */
  year?: string;
  /** Selected dashboard period [periodStart, periodEnd] for suppliersByDivision. */
  periodStart: string;
  periodEnd: string;
  /** Optional ISO date (YYYY-MM-DD) covered by synced VHP purchase data in the selected year (handles 0-delivery days). */
  coveredUntil?: string | null;
}

export interface PurchaseMonthPoint {
  month: string;
  purchase: number;
}

export interface PurchaseWeekPoint {
  start: string;
  end: string;
  purchase: number;
  complete: boolean;
  changePct: number | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const sum = (d: Record<string, number>, division: string | null): number =>
  division ? (d[division] ?? 0) : Object.values(d).reduce((s, v) => s + v, 0);

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Purchase total per month (YYYY-MM) for one division or all. */
export function purchaseMonthlySeries(charts: PurchaseCharts, division: string | null): PurchaseMonthPoint[] {
  return charts.months.map((m) => ({ month: m.month, purchase: sum(m.divisions, division) }));
}

/** Purchase total per Monday-Sunday week with the change against the week before; the last week can be incomplete. */
export function purchaseWeeklySeries(charts: PurchaseCharts, division: string | null): PurchaseWeekPoint[] {
  const weeks = new Map<string, number>();
  for (const d of charts.days) {
    const start = weekStart(d.date);
    weeks.set(start, (weeks.get(start) ?? 0) + sum(d.divisions, division));
  }
  const ordered = [...weeks].sort(([a], [b]) => a.localeCompare(b));
  return ordered.map(([start, purchase], i) => {
    const end = addDays(start, 6);
    const prev = i > 0 ? ordered[i - 1][1] : null;
    return {
      start,
      end,
      purchase,
      complete: charts.lastDay !== null && end <= charts.lastDay,
      changePct: prev !== null && prev !== 0 ? ((purchase - prev) / Math.abs(prev)) * 100 : null,
    };
  });
}

/** Aggregates weekly_purchase_lines into monthly/daily division trends and period-scoped suppliers per division. */
export function buildPurchaseCharts(input: BuildPurchaseChartsInput): PurchaseCharts {
  const months = new Map<string, Record<string, number>>();
  const days = new Map<string, Record<string, number>>();
  const divisionTotals = new Map<string, number>();
  const suppliers = new Map<string, Map<string, { purchase_amount: number; line_count: number }>>();
  const yearPrefix = input.year ? `${input.year}-` : null;

  for (const line of input.lines) {
    const date = line.receive_date?.trim().slice(0, 10) ?? "";
    if (!ISO_DATE_RE.test(date)) continue;
    const amount = line.amount;
    if (!Number.isFinite(amount)) continue;

    const division = articleGroup(line.art_no).main;
    const inYear = yearPrefix === null || date.startsWith(yearPrefix);

    if (inYear) {
      const month = date.slice(0, 7);
      const m = months.get(month) ?? {};
      m[division] = (m[division] ?? 0) + amount;
      months.set(month, m);

      const d = days.get(date) ?? {};
      d[division] = (d[division] ?? 0) + amount;
      days.set(date, d);

      divisionTotals.set(division, (divisionTotals.get(division) ?? 0) + amount);
    }

    if (date >= input.periodStart && date <= input.periodEnd) {
      const supplierName = (line.supplier_name ?? "").trim() || "(Tanpa supplier)";
      const bySup = suppliers.get(division) ?? new Map<string, { purchase_amount: number; line_count: number }>();
      const cur = bySup.get(supplierName) ?? { purchase_amount: 0, line_count: 0 };
      cur.purchase_amount += amount;
      cur.line_count += 1;
      bySup.set(supplierName, cur);
      suppliers.set(division, bySup);
    }
  }

  const dayList = [...days].sort(([a], [b]) => a.localeCompare(b));
  const divisions = [...divisionTotals]
    .filter(([, total]) => total > 0)
    .sort(([nameA, totalA], [nameB, totalB]) => totalB - totalA || nameA.localeCompare(nameB))
    .map(([name]) => name);

  const suppliersByDivision: Record<string, PurchaseDivisionSupplier[]> = {};
  for (const [division, bySup] of suppliers) {
    suppliersByDivision[division] = [...bySup]
      .map(([supplier_name, stat]) => ({ supplier_name, ...stat }))
      .sort((a, b) => b.purchase_amount - a.purchase_amount || a.supplier_name.localeCompare(b.supplier_name));
  }

  const lastLineDay = dayList.at(-1)?.[0] ?? null;
  const covered =
    input.coveredUntil &&
    ISO_DATE_RE.test(input.coveredUntil) &&
    (yearPrefix === null || input.coveredUntil.startsWith(yearPrefix))
      ? input.coveredUntil
      : null;
  const lastDay =
    lastLineDay && covered ? (covered > lastLineDay ? covered : lastLineDay) : (lastLineDay ?? covered);

  return {
    months: [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, divs]) => ({ month, divisions: divs })),
    days: dayList.map(([date, divs]) => ({ date, divisions: divs })),
    divisions,
    suppliersByDivision,
    lastDay,
  };
}
