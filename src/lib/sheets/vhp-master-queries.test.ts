import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const supabaseMock = vi.hoisted(() => ({
  client: null as unknown,
}));

vi.mock("@/lib/cache/cached", () => ({
  withPropertySupabaseCache: async <T,>(opts: { query: (supabase: unknown) => Promise<T> }) =>
    opts.query(supabaseMock.client),
}));

import {
  getReceivingHistorySummary,
  getVhpInventoryAuditAlerts,
  getVhpMasterGroups,
  getVhpPosDailyAuditSummary,
  getVhpPosDailyConsumption,
} from "./vhp-master-queries";

function createPagedTableClient(opts: {
  tableRows?: Record<string, unknown[]>;
  tableError?: Record<string, { code?: string; message?: string }>;
}) {
  const rangesRequested: Array<{ table: string; from: number; to: number }> = [];
  const ordersRequested: Array<{ table: string; column: string; ascending: boolean }> = [];

  const client = {
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        gte: () => builder,
        lte: () => builder,
        in: () => builder,
        gt: () => builder,
        is: () => builder,
        order: (column: string, cfg?: { ascending?: boolean }) => {
          ordersRequested.push({ table, column, ascending: cfg?.ascending ?? true });
          return builder;
        },
        range: async (from: number, to: number) => {
          rangesRequested.push({ table, from, to });
          const err = opts.tableError?.[table] ?? null;
          if (err) return { data: null, count: null, error: err };
          const all = opts.tableRows?.[table] ?? [];
          return {
            data: all.slice(from, to + 1),
            count: all.length,
            error: null,
          };
        },
      };
      return builder;
    },
  };

  return { client, rangesRequested, ordersRequested };
}

describe("vhp-master-queries pagination & missing-table resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("getVhpPosDailyAuditSummary melakukan paginasi penuh melampaui batas 1.000 baris PostgREST dan menghitung total akurat", async () => {
    const rows = Array.from({ length: 1250 }, (_, idx) => ({
      sale_date: "2026-12-08",
      dept_no: idx % 2 === 0 ? 4 : 1,
      outlet_name: idx % 2 === 0 ? "Sunset Grill" : "d'Bistro",
      art_no: 1000 + idx,
      item_name: `Menu ${idx + 1}`,
      subgroup_no: 35,
      subgroup_name: "FOOD",
      qty_sold: 1,
      qty_cancelled: 0,
      sales_amount: 10_000,
      is_complimentary_or_zero: false,
      is_package_header: false,
      is_open_item: false,
      recipe_no_snapshot: idx < 1200 ? 100 + idx : 0,
      unit_cost_snapshot: idx < 1200 ? 3_000 : null,
      total_cogs: idx < 1200 ? 3_000 : null,
      cost_status: idx < 1200 ? "costed" : "missing_recipe",
      target_store: "sg_food",
    }));

    const { client, rangesRequested } = createPagedTableClient({
      tableRows: { vhp_pos_daily_sales_audit: rows },
    });
    supabaseMock.client = client;

    const res = await getVhpPosDailyAuditSummary("prop-1", {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    });

    expect(res.schemaReady).toBe(true);
    expect(res.rows).toHaveLength(1250);
    expect(res.totals.totalSales).toBe(12_500_000);
    expect(res.totals.totalCogs).toBe(3_600_000);
    expect(res.totals.costedCount).toBe(1200);
    expect(res.totals.missingRecipeCount).toBe(50);
    expect(rangesRequested).toEqual([
      { table: "vhp_pos_daily_sales_audit", from: 0, to: 999 },
      { table: "vhp_pos_daily_sales_audit", from: 1000, to: 1999 },
    ]);
  });

  it("getVhpPosDailyConsumption melakukan paginasi penuh dengan tie-breaker dept_no deterministik dan mengembalikan schemaReady=false saat tabel belum ada", async () => {
    const rows = Array.from({ length: 1120 }, (_, idx) => ({
      id: `cons-${idx + 1}`,
      sale_date: "2026-12-08",
      period_month: "2026-12-01",
      dept_no: idx % 2 === 0 ? 1 : 2,
      outlet_name: idx % 2 === 0 ? "d'Bistro" : "Room Service",
      target_store: "kitchen",
      item_code: String(1100000 + idx),
      item_name: `Bahan ${idx + 1}`,
      unit: "Kg",
      content_snapshot: 1000,
      qty_consumed: 0.5,
      unit_cost_snapshot: 20_000,
      total_cogs: 10_000,
      menu_breakdown: [],
      posted_movement_id: null,
      posted_status: "preview",
    }));

    const { client, rangesRequested, ordersRequested } = createPagedTableClient({
      tableRows: { vhp_pos_daily_consumption: rows },
    });
    supabaseMock.client = client;

    const res = await getVhpPosDailyConsumption("prop-1", {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    });

    expect(res.schemaReady).toBe(true);
    expect(res.rows).toHaveLength(1120);
    expect(rangesRequested).toEqual([
      { table: "vhp_pos_daily_consumption", from: 0, to: 999 },
      { table: "vhp_pos_daily_consumption", from: 1000, to: 1999 },
    ]);
    // Pastikan dept_no ikut dalam kunci pengurutan agar lintas halaman tidak duplikat/lompat
    expect(ordersRequested.some((o) => o.column === "dept_no" && o.ascending)).toBe(true);

    // Simulasi migrasi 0114 belum diterapkan (PGRST205)
    const missing = createPagedTableClient({
      tableError: {
        vhp_pos_daily_consumption: { code: "PGRST205", message: "Could not find the table" },
        vhp_pos_daily_sales_audit: { code: "42P01", message: "relation does not exist" },
      },
    });
    supabaseMock.client = missing.client;

    const missingCons = await getVhpPosDailyConsumption("prop-1", {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    });
    expect(missingCons).toEqual({ schemaReady: false, rows: [] });

    const missingAudit = await getVhpPosDailyAuditSummary("prop-1", {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    });
    expect(missingAudit.schemaReady).toBe(false);
    expect(missingAudit.rows).toHaveLength(0);
  });

  it("getVhpMasterGroups memakai urutan deterministik item_code lintas halaman > 1.000 baris", async () => {
    const rows = Array.from({ length: 1050 }, (_, idx) => ({
      item_code: String(1100000 + idx),
      main_group_no: idx < 600 ? 1 : 2,
      main_group_name: idx < 600 ? "FOOD" : "BEVERAGE",
      subgroup_no: idx < 600 ? 10 : 20,
      subgroup_name: idx < 600 ? "MEAT" : "SPIRITS",
    }));
    const { client, rangesRequested, ordersRequested } = createPagedTableClient({
      tableRows: { vhp_master_items: rows },
    });
    supabaseMock.client = client;

    const res = await getVhpMasterGroups("prop-1");
    expect(res.schemaReady).toBe(true);
    expect(res.mainGroups).toEqual([
      { group_no: 1, group_name: "FOOD", count: 600 },
      { group_no: 2, group_name: "BEVERAGE", count: 450 },
    ]);
    expect(rangesRequested).toEqual([
      { table: "vhp_master_items", from: 0, to: 999 },
      { table: "vhp_master_items", from: 1000, to: 1999 },
    ]);
    expect(ordersRequested.filter((o) => o.table === "vhp_master_items" && o.column === "item_code")).toHaveLength(2);
  });

  it("getReceivingHistorySummary fallback aman pada galat PostgREST PGRST204 (kolom reconciled_by_transfer_id belum ada pra-0117)", async () => {
    let transferCalls = 0;
    const transferSelects: string[] = [];
    const client = {
      from: (table: string) => {
        let selectedCols = "";
        const builder = {
          select: (cols: string) => {
            selectedCols = cols;
            if (table === "sheet_stock_transfers") transferSelects.push(cols);
            return builder;
          },
          eq: () => builder,
          gte: () => builder,
          lte: () => builder,
          in: () => builder,
          gt: () => builder,
          is: () => builder,
          order: () => builder,
          range: async () => {
            if (table === "sheet_stock_transfers") {
              transferCalls += 1;
              if (selectedCols.includes("reconciled_by_transfer_id")) {
                return {
                  data: null,
                  count: null,
                  error: {
                    code: "PGRST204",
                    message:
                      "Could not find the 'reconciled_by_transfer_id' column of 'sheet_stock_transfers' in the schema cache",
                  },
                };
              }
              return {
                data: [
                  {
                    id: "tr-1",
                    transfer_date: "2026-12-09",
                    from_store: "main",
                    to_store: "sg_food",
                    item_code: "3304084",
                    item_name: "Gas LPG 50 Kg",
                    unit: "Tabung",
                    qty: 2,
                    doc_no: "T261209001",
                    note: null,
                    status: "posted",
                    source: "vhp_sync",
                  },
                ],
                count: 1,
                error: null,
              };
            }
            return { data: [], count: 0, error: null };
          },
        };
        return builder;
      },
    };
    supabaseMock.client = client;

    const res = await getReceivingHistorySummary("prop-1", {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      allowedStores: ["main", "sg_food"],
    });

    expect(res.schemaReady).toBe(true);
    expect(transferCalls).toBe(2);
    expect(transferSelects[0]).toContain("reconciled_by_transfer_id");
    expect(transferSelects[1]).not.toContain("reconciled_by_transfer_id");
    expect(res.transfers).toHaveLength(1);
    expect(res.transfers[0].source).toBe("vhp");
  });

  it("getVhpInventoryAuditAlerts mendorong filter RBAC store ke PostgREST (.in/.is/.or) agar tidak terpotong lintas gudang saat memakai admin client", async () => {
    const recordedFilters: Array<{ method: string; args: unknown[] }> = [];
    const client = {
      from: () => {
        const builder = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            recordedFilters.push({ method: "eq", args: [col, val] });
            return builder;
          },
          in: (col: string, vals: unknown) => {
            recordedFilters.push({ method: "in", args: [col, vals] });
            return builder;
          },
          is: (col: string, val: unknown) => {
            recordedFilters.push({ method: "is", args: [col, val] });
            return builder;
          },
          or: (expr: string) => {
            recordedFilters.push({ method: "or", args: [expr] });
            return builder;
          },
          order: () => builder,
          range: async () => ({
            data: [
              {
                id: "al-1",
                audit_date: "2026-12-09",
                period_month: "2026-12-01",
                store: "hk",
                category: "balance_drift",
                severity: "warning",
                item_code: "3304051",
                item_name: "Sabun",
                sheet_qty: 10,
                vhp_qty: 12,
                delta_qty: -2,
                summary_text: "Selisih",
                details: {},
                vhp_synced_at: "2026-12-09T02:00:00Z",
              },
              {
                id: "al-2",
                audit_date: "2026-12-09",
                period_month: "2026-12-01",
                store: null,
                category: "obsolete_recipe_ingredient",
                severity: "warning",
                item_code: "1199999",
                item_name: "Bumbu Lama",
                sheet_qty: 2,
                vhp_qty: 0,
                delta_qty: -2,
                summary_text: "Kode lama",
                details: {},
                vhp_synced_at: "2026-12-09T02:00:00Z",
              },
            ],
            count: 2,
            error: null,
          }),
        };
        return builder;
      },
    };
    supabaseMock.client = client;

    // 1. Akun terbatas (devita: includeGlobal=false, allowedStores=['hk','eng']) -> wajib .in('store', ['eng','hk'])
    const devitaRes = await getVhpInventoryAuditAlerts("prop-1", {
      periodMonth: "2026-12-01",
      allowedStores: ["hk", "eng"],
      includeGlobal: false,
    });
    expect(recordedFilters.some((f) => f.method === "in" && f.args[0] === "store")).toBe(true);
    expect(devitaRes.alerts.map((a) => a.id)).toEqual(["al-1"]);

    // 2. Kategori global obsolete_recipe_ingredient -> wajib .is('store', null)
    recordedFilters.length = 0;
    const obsRes = await getVhpInventoryAuditAlerts("prop-1", {
      periodMonth: "2026-12-01",
      allowedStores: ["main", "hk"],
      includeGlobal: true,
      category: "obsolete_recipe_ingredient",
    });
    expect(recordedFilters.some((f) => f.method === "is" && f.args[0] === "store" && f.args[1] === null)).toBe(true);
    expect(obsRes.alerts.map((a) => a.id)).toEqual(["al-2"]);

    // 3. Akun penuh/GM tanpa filter kategori -> wajib .or('store.is.null,store.in.(...)')
    recordedFilters.length = 0;
    const gmRes = await getVhpInventoryAuditAlerts("prop-1", {
      periodMonth: "2026-12-01",
      allowedStores: ["main", "hk"],
      includeGlobal: true,
    });
    expect(recordedFilters.some((f) => f.method === "or" && String(f.args[0]) === "store.is.null,store.in.(hk,main)")).toBe(true);
    expect(gmRes.alerts.map((a) => a.id)).toEqual(["al-1", "al-2"]);
  });
});
