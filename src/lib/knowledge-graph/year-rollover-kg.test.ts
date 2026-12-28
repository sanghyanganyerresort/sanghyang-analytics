import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { PrismaClient } from "@prisma/client";
import {
  loadPnlSummaryForGraph,
  resolveRollingPnlPeriod,
  rolling12MonthWindow,
} from "./build";
import { selectCompleteFiscalYear } from "./vhp-deep-loader";

const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

function createMockPnlPrisma(params: {
  salesMaxDay: string | null;
  latestPnlMonth: string | null;
  statusesByRange?: (fromYm: string, toYm: string) => Array<{
    period_month: string;
    status: string;
    has_close_month: boolean;
    has_out_to_gl: boolean;
    has_jv_inv: boolean;
    has_rcv_to_gl: boolean;
    has_payroll: boolean;
    accounting_close_date: string | null;
    inventory_gl_date: string | null;
    rcv_gl_date: string | null;
    data_through: string | null;
  }>;
  histByRange?: (fromYm: string, beforeYm: string) => Array<{ period_month: string; op_rev: string; op_cost: string }>;
  entriesForMonth?: (ym: string) => Array<{
    period_month: string;
    entry_date: string;
    source_kind: string;
    jtype: number;
    dept_no: number;
    dept_name: string;
    fs_type: number;
    fibukonto: string;
    account_name: string;
    outlet_hint: string | null;
    amount: string;
  }>;
  dailySales?: Array<{ sale_date: string; outlet_name: string; sub_part: string | null; gross_amount: string }>;
}) {
  const capturedQueries: Array<{ sql: string; values: unknown[] }> = [];

  const client = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      capturedQueries.push({ sql, values });

      if (sql.includes("FROM public.properties")) {
        return [{ id: PROP_ID }];
      }
      if (sql.includes("max(sale_date)::text AS max_day")) {
        return [{ max_day: params.salesMaxDay }];
      }
      if (sql.includes("AS latest_month")) {
        return [{ latest_month: params.latestPnlMonth }];
      }
      if (sql.includes("FROM public.vhp_pnl_entries") && sql.includes("ORDER BY entry_date ASC")) {
        const activeMonth = String(values[1]);
        return params.entriesForMonth ? params.entriesForMonth(activeMonth) : [];
      }
      if (sql.includes("FROM public.vhp_pnl_month_status") && sql.includes("ORDER BY period_month ASC")) {
        const fromYm = String(values[1]);
        const toYm = String(values[2]);
        return params.statusesByRange ? params.statusesByRange(fromYm, toYm) : [];
      }
      if (sql.includes("AS op_rev") && sql.includes("AS op_cost")) {
        const fromYm = String(values[1]);
        const beforeYm = String(values[2]);
        return params.histByRange ? params.histByRange(fromYm, beforeYm) : [];
      }
      if (sql.includes("WITH sales_filtered")) {
        return params.dailySales ?? [];
      }
      if (sql.includes("FROM public.weekly_purchase_lines")) {
        return [];
      }
      if (sql.includes("FROM public.weekly_outlet_metrics")) {
        return [];
      }
      return [];
    }),
  } as unknown as PrismaClient;

  return { client, capturedQueries };
}

function makeMonthsRange(months: string[]) {
  return months.map((ym) => ({
    period_month: ym,
    status: "closed_gl",
    has_close_month: true,
    has_out_to_gl: true,
    has_jv_inv: true,
    has_rcv_to_gl: true,
    has_payroll: true,
    accounting_close_date: `${ym}-28`,
    inventory_gl_date: `${ym}-28`,
    rcv_gl_date: `${ym}-28`,
    data_through: `${ym}-28`,
  }));
}

describe("Knowledge Graph year-rollover (rolling 12 bulan P&L & pemilihan fiscal_year COA lengkap)", () => {
  it("rolling12MonthWindow melintasi batas tahun untuk 2027-01, 2027-04, 2030-01, dan 2037-01", () => {
    expect(rolling12MonthWindow("2026-12")).toEqual({ windowStartMonth: "2026-01", windowEndMonth: "2026-12" });
    expect(rolling12MonthWindow("2027-01")).toEqual({ windowStartMonth: "2026-02", windowEndMonth: "2027-01" });
    expect(rolling12MonthWindow("2027-04")).toEqual({ windowStartMonth: "2026-05", windowEndMonth: "2027-04" });
    expect(rolling12MonthWindow("2030-01")).toEqual({ windowStartMonth: "2029-02", windowEndMonth: "2030-01" });
    expect(rolling12MonthWindow("2037-01")).toEqual({ windowStartMonth: "2036-02", windowEndMonth: "2037-01" });
  });

  it("resolveRollingPnlPeriod fallback ke bulan berdata terakhir bila bulan Januari baru belum punya baris P&L", () => {
    // 1 Jan 2027: ada penjualan 2027-01-01 tetapi tabel P&L baru sampai 2026-12
    expect(resolveRollingPnlPeriod("2027-01-01", "2026-12")).toEqual({
      activeFromMonth: "2026-12",
      start: "2026-12-01",
      end: "2026-12-31",
      windowStartMonth: "2026-01",
    });

    // 5 Jan 2027: tabel P&L sudah memuat 2027-01 -> jendela 12 bulan bergulir 2026-02..2027-01
    expect(resolveRollingPnlPeriod("2027-01-05", "2027-01")).toEqual({
      activeFromMonth: "2027-01",
      start: "2027-01-01",
      end: "2027-01-05",
      windowStartMonth: "2026-02",
    });

    // 1 Apr 2027 & 1 Jan 2030 & 1 Jan 2037
    expect(resolveRollingPnlPeriod("2027-04-01", "2027-03")).toEqual({
      activeFromMonth: "2027-03",
      start: "2027-03-01",
      end: "2027-03-31",
      windowStartMonth: "2026-04",
    });
    expect(resolveRollingPnlPeriod("2030-01-01", "2029-12")).toEqual({
      activeFromMonth: "2029-12",
      start: "2029-12-01",
      end: "2029-12-31",
      windowStartMonth: "2029-01",
    });
    expect(resolveRollingPnlPeriod("2037-01-01", "2036-12")).toEqual({
      activeFromMonth: "2036-12",
      start: "2036-12-01",
      end: "2036-12-31",
      windowStartMonth: "2036-01",
    });
    expect(resolveRollingPnlPeriod("2027-01-01", null)).toBeNull();
  });

  it("loadPnlSummaryForGraph pada 2027-01-01 tidak mengembalikan null saat 2027-01 masih 0 baris P&L", async () => {
    const all2026 = Array.from({ length: 12 }, (_, idx) => `2026-${String(idx + 1).padStart(2, "0")}`);
    const { client, capturedQueries } = createMockPnlPrisma({
      salesMaxDay: "2027-01-01",
      latestPnlMonth: "2026-12",
      statusesByRange: (fromYm, toYm) => makeMonthsRange(all2026.filter((m) => m >= fromYm && m <= toYm)),
      histByRange: (fromYm, beforeYm) =>
        all2026
          .filter((m) => m >= fromYm && m < beforeYm)
          .map((m) => ({ period_month: m, op_rev: "1000000000", op_cost: "620000000" })),
      entriesForMonth: (ym) =>
        ym === "2026-12"
          ? [
              {
                period_month: "2026-12",
                entry_date: "2026-12-31",
                source_kind: "closed_gl",
                jtype: 1,
                dept_no: 1,
                dept_name: "Front Office",
                fs_type: 7,
                fibukonto: "400100",
                account_name: "Room Revenue",
                outlet_hint: "front_office",
                amount: "1000000000",
              },
              {
                period_month: "2026-12",
                entry_date: "2026-12-31",
                source_kind: "closed_gl",
                jtype: 0,
                dept_no: 1,
                dept_name: "Front Office",
                fs_type: 8,
                fibukonto: "500100",
                account_name: "Room Cost",
                outlet_hint: "front_office",
                amount: "300000000",
              },
            ]
          : [],
    });

    const summary = await loadPnlSummaryForGraph(client, new Date("2027-01-01T02:00:00Z"));
    expect(summary).not.toBeNull();
    expect(summary!.latestMonth).toBe("2026-12");
    expect(summary!.totalMonthsCount).toBe(12);
    expect(summary!.monthlyStatuses.map((m) => m.month)).toEqual(all2026);
    expect(summary!.monthlyStatuses[0].gopMarginPct).toBe(38);
    expect(summary!.marginsPct.gopMarginPct).toBe(70);

    // Pastikan tidak pernah memotong ke 2027-01..2027-01
    const statusQuery = capturedQueries.find(
      (q) => q.sql.includes("FROM public.vhp_pnl_month_status") && q.sql.includes("ORDER BY period_month ASC"),
    );
    expect(statusQuery?.values.slice(1, 3)).toEqual(["2026-01", "2026-12"]);
  });

  it("loadPnlSummaryForGraph pada 2027-01-05 mempertahankan 11 bulan 2026 + 2027-01 dalam jendela 12 bulan bergulir", async () => {
    const rollingMonths = [
      "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07",
      "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01",
    ];
    const { client, capturedQueries } = createMockPnlPrisma({
      salesMaxDay: "2027-01-05",
      latestPnlMonth: "2027-01",
      statusesByRange: (fromYm, toYm) =>
        rollingMonths
          .filter((m) => m >= fromYm && m <= toYm)
          .map((m) => ({
            period_month: m,
            status: m === "2027-01" ? "live_provisional" : "closed_gl",
            has_close_month: m !== "2027-01",
            has_out_to_gl: m !== "2027-01",
            has_jv_inv: m !== "2027-01",
            has_rcv_to_gl: m !== "2027-01",
            has_payroll: m !== "2027-01",
            accounting_close_date: m === "2027-01" ? null : `${m}-28`,
            inventory_gl_date: m === "2027-01" ? null : `${m}-28`,
            rcv_gl_date: m === "2027-01" ? null : `${m}-28`,
            data_through: m === "2027-01" ? "2027-01-05" : `${m}-28`,
          })),
      histByRange: (fromYm, beforeYm) =>
        rollingMonths
          .filter((m) => m >= fromYm && m < beforeYm)
          .map((m) => ({ period_month: m, op_rev: "500000000", op_cost: "300000000" })),
      dailySales: [
        { sale_date: "2027-01-05", outlet_name: "Front Office", sub_part: null, gross_amount: "80000000" },
      ],
    });

    const summary = await loadPnlSummaryForGraph(client, new Date("2027-01-05T08:00:00Z"));
    expect(summary).not.toBeNull();
    expect(summary!.latestMonth).toBe("2027-01");
    expect(summary!.totalMonthsCount).toBe(12);
    expect(summary!.closedMonthsCount).toBe(11);
    expect(summary!.monthlyStatuses[0]).toEqual({ month: "2026-02", status: "closed_gl", gopMarginPct: 40 });
    expect(summary!.monthlyStatuses[10]).toEqual({ month: "2026-12", status: "closed_gl", gopMarginPct: 40 });
    expect(summary!.monthlyStatuses[11].month).toBe("2027-01");

    const histQuery = capturedQueries.find((q) => q.sql.includes("AS op_rev"));
    expect(histQuery?.values.slice(1, 3)).toEqual(["2026-02", "2027-01"]);
  });

  it("selectCompleteFiscalYear dan query vhp-deep-loader menghindari tahun fiskal baru yang COA-nya masih parsial/0", () => {
    // Tahun 2027 baru 5 akun (parsial < 50% dari 180 akun 2026) -> tetap pilih 2026
    expect(
      selectCompleteFiscalYear([
        { fiscalYear: 2026, accountCount: 180 },
        { fiscalYear: 2027, accountCount: 5 },
      ]),
    ).toBe(2026);

    // Tahun 2027 sudah lengkap (>= 50% dari 180) -> beralih ke 2027
    expect(
      selectCompleteFiscalYear([
        { fiscalYear: 2026, accountCount: 180 },
        { fiscalYear: 2027, accountCount: 90 },
      ]),
    ).toBe(2027);

    // Lintas dekade 2030 & 2037
    expect(
      selectCompleteFiscalYear([
        { fiscalYear: 2029, accountCount: 210 },
        { fiscalYear: 2030, accountCount: 0 },
      ]),
    ).toBe(2029);
    expect(
      selectCompleteFiscalYear([
        { fiscalYear: 2036, accountCount: 210 },
        { fiscalYear: 2037, accountCount: 212 },
      ]),
    ).toBe(2037);
    expect(selectCompleteFiscalYear([])).toBeNull();

    // Pastikan SQL CTE di vhp-deep-loader.ts tidak lagi memakai max(fiscal_year) buta
    const loaderSource = readFileSync(
      path.resolve(process.cwd(), "src/lib/knowledge-graph/vhp-deep-loader.ts"),
      "utf8",
    );
    expect(loaderSource).toContain("fc.total_cnt * 2 >= mc.peak_cnt");
    expect(loaderSource).not.toContain("WITH latest_fy AS");
  });
});
