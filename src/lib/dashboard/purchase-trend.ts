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
  /** Purchase total per day (YYYY-MM-DD, across the loaded trend window) and division. */
  days: { date: string; divisions: Record<string, number> }[];
  /** VHP main divisions ordered by largest total first; only divisions with total > 0. */
  divisions: string[];
  /** Suppliers per division within the selected period [periodStart, periodEnd], largest purchase_amount first. */
  suppliersByDivision: Record<string, PurchaseDivisionSupplier[]>;
  /** First receive_date or coverage boundary of the loaded window (optional for backwards compatibility). */
  firstDay?: string | null;
  /** Last receive_date with data in the selected window, so partial months and weeks are marked incomplete. */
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
  /** Optional 4-digit year ("2026") to scope months, days, divisions, and lastDay; defaults to all lines (or rolling window bounds). */
  year?: string;
  /** Optional inclusive start month (YYYY-MM) for monthly bars when running a rolling cross-year window. */
  monthsFrom?: string | null;
  /** Optional inclusive end month (YYYY-MM) for monthly bars when running a rolling cross-year window. */
  monthsTo?: string | null;
  /** Optional inclusive start date (YYYY-MM-DD) for daily/weekly trend rows when `year` is omitted. */
  daysFrom?: string | null;
  /** Optional inclusive end date (YYYY-MM-DD) for daily/weekly trend rows when `year` is omitted. */
  daysTo?: string | null;
  /** Selected dashboard period [periodStart, periodEnd] for suppliersByDivision. */
  periodStart: string;
  periodEnd: string;
  /** Optional ISO date (YYYY-MM-DD) from which synced VHP purchase data is covered in the loaded window. */
  coveredFrom?: string | null;
  /** Optional ISO date (YYYY-MM-DD) covered by synced VHP purchase data in the selected window (handles 0-delivery days). */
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
const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const sum = (d: Record<string, number>, division: string | null): number =>
  division ? (d[division] ?? 0) : Object.values(d).reduce((s, v) => s + v, 0);

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function monthEndIso(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(d).padStart(2, "0")}`;
}

/**
 * Rolling 12-month window ending at `periodEnd`'s month (e.g. `2026-02`..`2027-01` for Jan 2027),
 * with daily query padded back to Monday of the rolling start / selected period so cross-year weeks
 * (e.g. `28 Des 2026–3 Jan 2027`) are complete and January never shrinks to 1 bar.
 */
export function rollingPurchaseWindow(periodStart: string, periodEnd: string): {
  monthsFrom: string;
  monthsTo: string;
  daysFrom: string;
  daysTo: string;
  queryFrom: string;
  queryTo: string;
} {
  const start = periodStart <= periodEnd ? periodStart : periodEnd;
  const end = periodStart <= periodEnd ? periodEnd : periodStart;
  const monthsTo = end.slice(0, 7);
  const y = Number(monthsTo.slice(0, 4));
  const m = Number(monthsTo.slice(5, 7));
  const startDt = new Date(Date.UTC(y, m - 1 - 11, 1));
  const monthsFrom = `${startDt.getUTCFullYear()}-${String(startDt.getUTCMonth() + 1).padStart(2, "0")}`;
  const daysTo = monthEndIso(monthsTo);
  const daysFrom = [weekStart(`${monthsFrom}-01`), weekStart(start), addDays(start, -7)].sort()[0];
  const queryFrom = start < daysFrom ? start : daysFrom;
  const queryTo = end > daysTo ? end : daysTo;
  return { monthsFrom, monthsTo, daysFrom, daysTo, queryFrom, queryTo };
}

/** Purchase total per month (YYYY-MM) for one division or all. */
export function purchaseMonthlySeries(charts: PurchaseCharts, division: string | null): PurchaseMonthPoint[] {
  return charts.months.map((m) => ({ month: m.month, purchase: sum(m.divisions, division) }));
}

/** Purchase total per Monday-Sunday week with the change against the week before; complete only when all 7 days fall inside the loaded window. */
export function purchaseWeeklySeries(charts: PurchaseCharts, division: string | null): PurchaseWeekPoint[] {
  const weeks = new Map<string, number>();
  for (const d of charts.days) {
    const start = weekStart(d.date);
    weeks.set(start, (weeks.get(start) ?? 0) + sum(d.divisions, division));
  }
  const ordered = [...weeks].sort(([a], [b]) => a.localeCompare(b));
  const effectiveFirstDay = charts.firstDay ?? charts.days[0]?.date ?? null;
  const withComplete = ordered.map(([start, purchase]) => {
    const end = addDays(start, 6);
    const complete =
      effectiveFirstDay !== null &&
      charts.lastDay !== null &&
      start >= effectiveFirstDay &&
      end <= charts.lastDay;
    return { start, end, purchase, complete };
  });
  return withComplete.map((w, i) => {
    const prev = i > 0 ? withComplete[i - 1] : null;
    return {
      start: w.start,
      end: w.end,
      purchase: w.purchase,
      complete: w.complete,
      changePct: prev && prev.complete && prev.purchase !== 0 ? ((w.purchase - prev.purchase) / Math.abs(prev.purchase)) * 100 : null,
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
  const monthsFrom = input.monthsFrom && ISO_MONTH_RE.test(input.monthsFrom) ? input.monthsFrom : null;
  const monthsTo = input.monthsTo && ISO_MONTH_RE.test(input.monthsTo) ? input.monthsTo : null;
  const daysFrom = input.daysFrom && ISO_DATE_RE.test(input.daysFrom) ? input.daysFrom : null;
  const daysTo = input.daysTo && ISO_DATE_RE.test(input.daysTo) ? input.daysTo : null;

  for (const line of input.lines) {
    const date = line.receive_date?.trim().slice(0, 10) ?? "";
    if (!ISO_DATE_RE.test(date)) continue;
    const amount = line.amount;
    if (!Number.isFinite(amount)) continue;

    const division = articleGroup(line.art_no).main;
    const inDayScope =
      yearPrefix !== null
        ? date.startsWith(yearPrefix)
        : (daysFrom === null || date >= daysFrom) && (daysTo === null || date <= daysTo);
    const month = date.slice(0, 7);
    const inMonthScope =
      yearPrefix !== null
        ? date.startsWith(yearPrefix)
        : (monthsFrom === null || month >= monthsFrom) && (monthsTo === null || month <= monthsTo);

    if (inMonthScope) {
      const m = months.get(month) ?? {};
      m[division] = (m[division] ?? 0) + amount;
      months.set(month, m);
      divisionTotals.set(division, (divisionTotals.get(division) ?? 0) + amount);
    }

    if (inDayScope) {
      const d = days.get(date) ?? {};
      d[division] = (d[division] ?? 0) + amount;
      days.set(date, d);
      if (!inMonthScope) {
        divisionTotals.set(division, (divisionTotals.get(division) ?? 0) + amount);
      }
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

  const firstLineDay = dayList[0]?.[0] ?? null;
  const lastLineDay = dayList.at(-1)?.[0] ?? null;
  const inScopeDate = (iso: string) =>
    yearPrefix !== null
      ? iso.startsWith(yearPrefix)
      : (daysFrom === null || iso >= daysFrom) && (daysTo === null || iso <= daysTo);
  const coveredFrom =
    input.coveredFrom && ISO_DATE_RE.test(input.coveredFrom) && inScopeDate(input.coveredFrom)
      ? input.coveredFrom
      : null;
  const coveredUntil =
    input.coveredUntil && ISO_DATE_RE.test(input.coveredUntil) && inScopeDate(input.coveredUntil)
      ? input.coveredUntil
      : null;
  const firstDay =
    firstLineDay && coveredFrom ? (coveredFrom < firstLineDay ? coveredFrom : firstLineDay) : (firstLineDay ?? coveredFrom);
  const lastDay =
    lastLineDay && coveredUntil ? (coveredUntil > lastLineDay ? coveredUntil : lastLineDay) : (lastLineDay ?? coveredUntil);

  return {
    months: [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, divs]) => ({ month, divisions: divs })),
    days: dayList.map(([date, divs]) => ({ date, divisions: divs })),
    divisions,
    suppliersByDivision,
    ...(coveredFrom && firstDay ? { firstDay } : {}),
    lastDay,
  };
}
