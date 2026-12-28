import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  vhpIndicator: null as Record<string, unknown> | null,
  posAuditRows: [] as object[],
  inventoryAlerts: [] as object[],
  outgoingDiscrepancies: [] as object[],
  dmlSheets: [] as object[],
  dmlSheetModes: {} as Record<string, "sheet" | "web">,
  dmlLines: [] as object[],
  dmlVhpRows: [] as object[],
  engJobs: [] as object[],
  hkMonths: [] as Array<{ store: string; period_month: string }>,
  negativeStockRows: [] as Array<{
    store: string;
    period_month: string;
    item_code: string;
    item_name: string;
    unit: string | null;
    stock_akhir: number;
  }>,
  manualMovementRows: [] as object[],
  mrRows: [] as object[],
  guestReviews: [] as object[],
  itemQueries: [] as Array<{ periodMonths: readonly unknown[] | undefined; stores: readonly unknown[] | undefined }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    competitorReview: {
      findMany: async () => mockState.guestReviews,
    },
  },
}));
vi.mock("@/lib/vhp-cloud/status", () => ({
  getVhpCloudSyncIndicator: async () => mockState.vhpIndicator,
}));
vi.mock("@/lib/sheets/vhp-master-queries", () => ({
  getVhpPosDailyAuditSummary: async () => ({
    schemaReady: true,
    rows: mockState.posAuditRows,
    totals: {
      totalSales: 0,
      totalCogs: 0,
      costedCount: 0,
      missingRecipeCount: 0,
      packageHeaderCount: 0,
      openItemCount: 0,
    },
  }),
  getVhpInventoryAuditAlerts: async (_propId: string, params: { periodMonth: string }) => ({
    schemaReady: true,
    periodMonth: params.periodMonth,
    effectivePeriodMonth: params.periodMonth === "2027-01-01" ? "2026-12-01" : params.periodMonth,
    alerts: mockState.inventoryAlerts,
  }),
}));
vi.mock("@/lib/sheets/queries", () => ({
  getOutgoingDay1To8DiscrepanciesForProperty: async () => mockState.outgoingDiscrepancies,
  getDmlSheets: async () => mockState.dmlSheets,
  getDmlWebMeta: async () => ({
    schemaReady: true,
    sheetModes: mockState.dmlSheetModes,
    sheetUpdatedAt: {},
    lineVersions: {},
  }),
  getDmlLines: async () => mockState.dmlLines,
  getDmlVhpPurchasesForWindow: async (_propId: string, dateFrom: string, dateTo: string) => ({
    dateFrom,
    dateTo,
    rows: mockState.dmlVhpRows,
    vhpLastSyncedAt: null,
    vhpBusinessDate: null,
    vhpClosedMaxDate: null,
  }),
}));
vi.mock("@/lib/engineering/queries", () => ({
  listJobs: async () => mockState.engJobs,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const ins = new Map<string, readonly unknown[]>();
      const ltes = new Map<string, string>();
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: (col: string, vals: readonly unknown[]) => {
          ins.set(col, vals);
          return chain;
        },
        lt: () => chain,
        lte: (col: string, val: string) => {
          ltes.set(col, val);
          return chain;
        },
        gte: () => chain,
        or: () => chain,
        order: () => chain,
        limit: async (maxRows?: number) => {
          if (table === "sheet_hk_months") {
            const maxPm = ltes.get("period_month");
            const allowedStores = ins.get("store");
            const rows = mockState.hkMonths
              .filter((m) => (!maxPm ? true : m.period_month <= maxPm))
              .filter((m) => (!allowedStores ? true : allowedStores.includes(m.store)))
              .sort((a, b) => b.period_month.localeCompare(a.period_month));
            return { data: maxRows ? rows.slice(0, maxRows) : rows, error: null };
          }
          if (table === "sheet_hk_items") {
            const allowedMonths = ins.get("period_month");
            const allowedStores = ins.get("store");
            const maxPm = ltes.get("period_month");
            mockState.itemQueries.push({ periodMonths: allowedMonths, stores: allowedStores });
            const rows = mockState.negativeStockRows
              .filter((r) => {
                if (allowedMonths && !allowedMonths.includes(r.period_month)) return false;
                if (allowedStores && !allowedStores.includes(r.store)) return false;
                if (maxPm && r.period_month > maxPm) return false;
                return r.stock_akhir < 0;
              })
              .sort((a, b) => a.stock_akhir - b.stock_akhir);
            return { data: maxRows ? rows.slice(0, maxRows) : rows, error: null };
          }
          if (table === "sheet_hk_movements") {
            return { data: mockState.manualMovementRows, error: null };
          }
          if (table === "eng_material_requests") {
            return { data: mockState.mrRows, error: null };
          }
          return { data: [], error: null };
        },
      };
      return chain;
    },
  }),
}));

import { TRANSFER_DESTINATION_STORES } from "@/lib/sheets/hk-web-input";
import { loadGmDailyMonitorData, summarizeNegativeStocks } from "./daily-monitor";

describe("Rollover Pantauan Harian GM 2026-12-31 s.d. 2027-01-09", () => {
  beforeEach(() => {
    mockState.vhpIndicator = {
      status: "ok",
      lastSyncedAt: "2027-01-01T00:10:00Z",
      businessDate: "2027-01-01",
      latestAuditDate: "2026-12-31",
      receivingStatus: "ok",
      receivingLastSyncedAt: "2027-01-01T00:10:00Z",
      receivingInventoryRows: 10,
      receivingDateTo: "2026-12-31",
      version: 1,
      occupancySummary: {
        businessDate: "2027-01-01",
        totalRoomsRegistered: 61,
        sleepingRooms: 60,
        inHouse: 52,
        reservedFuture: 8,
        activeReservations: 60,
      },
    };
    mockState.posAuditRows = [];
    mockState.inventoryAlerts = [];
    mockState.outgoingDiscrepancies = [];
    mockState.dmlSheets = [];
    mockState.dmlSheetModes = {};
    mockState.dmlLines = [];
    mockState.dmlVhpRows = [];
    mockState.engJobs = [];
    mockState.hkMonths = [];
    mockState.negativeStockRows = [];
    mockState.manualMovementRows = [];
    mockState.mrRows = [];
    mockState.guestReviews = [];
    mockState.itemQueries = [];
  });

  it("pada 2027-01-01 pagi sebelum departemen membuka bulan baru, tidak menghasilkan '0 barang minus · Aman' palsu dan memisahkan departemen yang sudah vs belum membuka Jan 2027", async () => {
    // HK sudah membuka 2027-01-01 (dan sudah rapi, 0 minus di Jan 2027); Bar & Kitchen masih di 2026-12-01 dengan stok minus
    mockState.hkMonths = [
      { store: "hk", period_month: "2026-12-01" },
      { store: "hk", period_month: "2027-01-01" },
      { store: "bar", period_month: "2026-12-01" },
      { store: "kitchen", period_month: "2026-12-01" },
    ];
    mockState.negativeStockRows = [
      // Baris minus lama HK di Des 2026 TIDAK boleh bocor karena HK sudah punya 2027-01-01
      { store: "hk", period_month: "2026-12-01", item_code: "3301001", item_name: "Sabun Lama HK", unit: "Pcs", stock_akhir: -5 },
      // Bar & Kitchen belum membuka 2027-01-01 -> wajib terbaca dari 2026-12-01
      { store: "bar", period_month: "2026-12-01", item_code: "2201001", item_name: "Tonic Water", unit: "Klg", stock_akhir: -6 },
      { store: "kitchen", period_month: "2026-12-01", item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg", stock_akhir: -2.5 },
    ];

    const data = await loadGmDailyMonitorData("prop-1", "2027-01-01");
    expect(data.periodMonth).toBe("2027-01-01");
    expect(data.departments.totalNegativeItems).toBe(2);
    expect(data.departments.affectedDepartmentCount).toBe(2);
    expect(data.departments.negativeStockDepartments.map((d) => d.store)).toEqual(["bar", "kitchen"]);

    for (const dept of data.departments.negativeStockDepartments) {
      expect(dept.sourcePeriodMonth).toBe("2026-12-01");
      expect(dept.isPreviousMonth).toBe(true);
    }

    expect(data.departments.negativeStockPreviousMonthStores).toEqual([
      { store: "bar", storeLabel: "Bar", periodMonth: "2026-12-01" },
      { store: "kitchen", storeLabel: "Kitchen", periodMonth: "2026-12-01" },
    ]);

    expect(data.waTexts.departments).toContain("Bar [data Des 2026]");
    expect(data.waTexts.departments).toContain("Kitchen [data Des 2026]");
    expect(data.waTexts.departments).not.toContain("Sabun Lama HK");
    // Invarian ZERO RUPIAH LEAK
    expect(JSON.stringify(data)).not.toMatch(/\bRp\b/i);
  });

  it("tetap akurat melintasi 2026-12-31, 2027-01-04, 2027-01-08, dan beralih penuh ke 2027-01-01 pada 2027-01-09 setelah semua departemen terbuka", async () => {
    mockState.hkMonths = [
      { store: "bar", period_month: "2026-12-01" },
      { store: "bar", period_month: "2027-01-01" },
    ];
    mockState.negativeStockRows = [
      { store: "bar", period_month: "2026-12-01", item_code: "2201001", item_name: "Tonic Water", unit: "Klg", stock_akhir: -6 },
      { store: "bar", period_month: "2027-01-01", item_code: "2201002", item_name: "Soda Water", unit: "Klg", stock_akhir: -1 },
    ];

    // 2026-12-31 -> membaca 2026-12-01 saja (tidak melihat 2027-01-01 masa depan)
    const dec31 = await loadGmDailyMonitorData("prop-1", "2026-12-31");
    expect(dec31.departments.negativeStockDepartments[0]?.items.map((i) => i.itemCode)).toEqual(["2201001"]);
    expect(dec31.departments.negativeStockPreviousMonthStores).toBeUndefined();

    // 2027-01-04, 2027-01-08, 2027-01-09 -> membaca 2027-01-01 saja (tidak mencampur Des 2026)
    for (const day of ["2027-01-04", "2027-01-08", "2027-01-09"]) {
      const jan = await loadGmDailyMonitorData("prop-1", day);
      expect(jan.departments.totalNegativeItems, day).toBe(1);
      expect(jan.departments.negativeStockDepartments[0]?.items.map((i) => i.itemCode), day).toEqual(["2201002"]);
      expect(jan.departments.negativeStockDepartments[0]?.isPreviousMonth, day).toBeUndefined();
      expect(jan.departments.negativeStockPreviousMonthStores, day).toBeUndefined();
    }
  });

  it("summarizeNegativeStocks memilih bulan terbaru <= requestedPeriodMonth per store secara murni dan mengabaikan bulan masa depan", () => {
    const res = summarizeNegativeStocks(
      [
        { store: "main", period_month: "2026-11-01", item_code: "A", item_name: "Item Nov", unit: "Pcs", stock_akhir: -10 },
        { store: "main", period_month: "2026-12-01", item_code: "B", item_name: "Item Des", unit: "Pcs", stock_akhir: -2 },
        { store: "main", period_month: "2027-02-01", item_code: "C", item_name: "Item Masa Depan", unit: "Pcs", stock_akhir: -99 },
      ],
      "2027-01-01",
    );
    expect(res.totalNegativeItems).toBe(1);
    expect(res.departments[0]?.items.map((i) => i.itemCode)).toEqual(["B"]);
    expect(res.departments[0]?.sourcePeriodMonth).toBe("2026-12-01");
    expect(res.departments[0]?.isPreviousMonth).toBe(true);
  });

  it("queryNegativeStockRows memecah query sheet_hk_items per kelompok bulan saat 1 gudang sudah 2027-01 dan 18 gudang masih 2026-12 agar baris lama tidak memakan kuota limit", async () => {
    const advancedStore = "hk";
    const laggingStores = TRANSFER_DESTINATION_STORES.filter((s) => s !== advancedStore);
    expect(laggingStores).toHaveLength(18);

    mockState.hkMonths = [
      { store: advancedStore, period_month: "2026-12-01" },
      { store: advancedStore, period_month: "2027-01-01" },
      ...laggingStores.map((store) => ({ store, period_month: "2026-12-01" })),
    ];

    // 1.100 baris minus lama milik HK pada 2026-12-01 (stock_akhir -5000, sangat berat bila ikut ke query gabungan!)
    const staleHkDecRows = Array.from({ length: 1100 }, (_, i) => ({
      store: advancedStore,
      period_month: "2026-12-01",
      item_code: `330${String(i).padStart(4, "0")}`,
      item_name: `Stok Lama HK ${i}`,
      unit: "Pcs",
      stock_akhir: -5000 - i,
    }));

    // 18 gudang lain masih pada 2026-12-01, masing-masing punya 1 item minus kecil (-1)
    const laggingRows = laggingStores.map((store, i) => ({
      store,
      period_month: "2026-12-01",
      item_code: `990${String(i).padStart(4, "0")}`,
      item_name: `Barang Minus ${store}`,
      unit: "Pcs",
      stock_akhir: -1,
    }));

    mockState.negativeStockRows = [...staleHkDecRows, ...laggingRows];

    const data = await loadGmDailyMonitorData("prop-1", "2027-01-01");

    // Query sheet_hk_items harus dipecah menjadi 2 batch terpisah: 2027-01-01 ([hk]) dan 2026-12-01 (18 store tanpa hk)
    expect(mockState.itemQueries).toHaveLength(2);
    const janQuery = mockState.itemQueries.find((q) => q.periodMonths?.includes("2027-01-01"));
    const decQuery = mockState.itemQueries.find((q) => q.periodMonths?.includes("2026-12-01"));
    expect(janQuery?.periodMonths).toEqual(["2027-01-01"]);
    expect(janQuery?.stores).toEqual([advancedStore]);
    expect(decQuery?.periodMonths).toEqual(["2026-12-01"]);
    expect(decQuery?.stores).toHaveLength(18);
    expect(decQuery?.stores).not.toContain(advancedStore);

    // Seluruh 18 gudang 2026-12-01 terbaca utuh tanpa terpotong oleh 1.100 baris lama HK
    expect(data.departments.totalNegativeItems).toBe(18);
    expect(data.departments.affectedDepartmentCount).toBe(18);
    expect(data.departments.negativeStockDepartments.map((d) => d.store).sort()).toEqual([...laggingStores].sort());
  });
});
