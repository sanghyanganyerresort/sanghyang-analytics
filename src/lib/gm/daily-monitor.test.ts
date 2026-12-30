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
  negativeStockRows: [] as object[],
  manualMovementRows: [] as object[],
  mrRows: [] as object[],
  mrMissingDeptCol: false,
  guestReviews: [] as object[],
  guestReviewsThrow: false,
  userDepartments: {} as Record<string, string>,
  userDepartmentsThrow: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/user-departments", () => ({
  getPropertyUserDepartments: async () => {
    if (mockState.userDepartmentsThrow) {
      throw new Error("Daftar departemen user gagal dibaca: connection timeout");
    }
    return mockState.userDepartments;
  },
}));
vi.mock("@/lib/db", () => ({
  db: {
    competitorReview: {
      findMany: async () => {
        if (mockState.guestReviewsThrow) {
          throw new Error("Connection refused");
        }
        return mockState.guestReviews;
      },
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
  getVhpInventoryAuditAlerts: async () => ({
    schemaReady: true,
    periodMonth: "2026-12-01",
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
      let selectedCols = "";
      const chain = {
        select: (cols: string) => {
          selectedCols = cols;
          return chain;
        },
        eq: () => chain,
        in: () => chain,
        lt: () => chain,
        gte: () => chain,
        or: () => chain,
        order: () => chain,
        limit: async () => {
          if (table === "sheet_hk_items") {
            return { data: mockState.negativeStockRows, error: null };
          }
          if (table === "sheet_hk_movements") {
            return { data: mockState.manualMovementRows, error: null };
          }
          if (table === "eng_material_requests") {
            if (mockState.mrMissingDeptCol && selectedCols.includes("department")) {
              return {
                data: null,
                error: { code: "42703", message: "column eng_material_requests.department does not exist" },
              };
            }
            return { data: mockState.mrRows, error: null };
          }
          return { data: [], error: null };
        },
      };
      return chain;
    },
  }),
}));

import type { EngJob } from "@/lib/engineering/queries";
import { reconcileDmlWithVhpPurchases } from "@/lib/sheets/dml-vhp-compare";
import type { VhpInventoryAuditAlertRow, VhpPosDailyAuditRow } from "@/lib/sheets/vhp-master-queries";
import type { VhpCloudSyncIndicator } from "@/lib/vhp-cloud/status";
import {
  buildGmDmlSummary,
  classifyVhpSyncHealth,
  formatWaFollowUpDepartments,
  formatWaFollowUpPakTrian,
  formatWaFollowUpPurchasing,
  friendlyOwnOutletName,
  loadGmDailyMonitorData,
  mapOutgoingDiscrepancies,
  summarizeEngineeringWorkOrders,
  summarizeInventoryAuditAlerts,
  summarizeManualInputCompliance,
  summarizeMissingRecipeMenus,
  summarizeNegativeStocks,
  type GmDepartmentsSection,
  type GmPakTrianSection,
  type GmPurchasingSection,
} from "./daily-monitor";

const TODAY = "2026-12-16";

function makeAuditRow(overrides: Partial<VhpPosDailyAuditRow>): VhpPosDailyAuditRow {
  return {
    sale_date: TODAY,
    dept_no: 4,
    outlet_name: "Sunset Grill",
    art_no: 4101,
    item_name: "Ikan Bakar Kecap",
    subgroup_no: 11,
    subgroup_name: "Seafood",
    qty_sold: 5,
    qty_cancelled: 0,
    sales_amount: 1_250_000,
    is_complimentary_or_zero: false,
    is_package_header: false,
    is_open_item: false,
    recipe_no_snapshot: 0,
    unit_cost_snapshot: null,
    total_cogs: 450_000,
    cost_status: "missing_recipe",
    target_store: "sg_food",
    ...overrides,
  };
}

function makeAlert(overrides: Partial<VhpInventoryAuditAlertRow>): VhpInventoryAuditAlertRow {
  return {
    id: "alert-1",
    audit_date: TODAY,
    period_month: "2026-12-01",
    store: null,
    category: "obsolete_recipe_ingredient",
    severity: "warning",
    item_code: "1101001",
    item_name: "Bumbu Lama",
    sheet_qty: 4,
    vhp_qty: 0,
    delta_qty: -4,
    summary_text: "Ringkasan",
    details: {
      unit: "Kg",
      outlets: ["Sunset Grill"],
      total_cogs_preview: 987_654,
      menus: [{ artNo: 101, itemName: "Gurame Bakar", recipeNo: 55, qtySold: 3, qtyConsumed: 1.5, cogs: 210_000 }],
    },
    vhp_synced_at: `${TODAY}T01:00:00Z`,
    ...overrides,
  };
}

function makeJob(overrides: Partial<EngJob>): EngJob {
  return {
    id: "job-1",
    kind: "wo",
    number: "WO/2026/12/001",
    job_date: "2026-12-14",
    department: "HK",
    department_other: null,
    location: "Kamar 204",
    title: "AC tidak dingin",
    details: null,
    classification: "normal",
    requested_by: "Devita",
    drawing_code: null,
    dimension: null,
    status: "diterima",
    executor: "sendiri",
    due_date: "2026-12-18",
    completed_at: null,
    received_at: "2026-12-14T08:00:00Z",
    no_material_reason: null,
    bapp_completed_date: null,
    created_by: "devita",
    created_at: "2026-12-14T07:00:00Z",
    updated_at: "2026-12-14T08:00:00Z",
    version: 1,
    ...overrides,
  };
}

describe("classifyVhpSyncHealth & friendlyOwnOutletName", () => {
  it("menilai status tarik data VHP menjadi Aman, Terlambat, atau Gangguan tanpa angka rupiah", () => {
    const nowMs = Date.parse("2026-12-16T03:00:00Z"); // 10:00 WIB

    expect(classifyVhpSyncHealth(null, TODAY, nowMs)).toMatchObject({
      available: false,
      badgeTone: "error",
      badgeLabel: "Gangguan",
      occupancy: null,
    });

    const okIndicator: VhpCloudSyncIndicator = {
      status: "ok",
      lastSyncedAt: "2026-12-15T23:00:00Z", // 06:00 WIB (4 jam lalu)
      businessDate: "2026-12-16",
      latestAuditDate: "2026-12-15",
      receivingStatus: "ok",
      receivingLastSyncedAt: "2026-12-15T23:00:00Z",
      receivingInventoryRows: 24,
      receivingDateTo: "2026-12-15",
      version: 3,
      occupancySummary: {
        businessDate: "2026-12-16",
        totalRoomsRegistered: 61,
        sleepingRooms: 60,
        inHouse: 42,
        reservedFuture: 18,
        activeReservations: 60,
      },
    };
    const healthy = classifyVhpSyncHealth(okIndicator, TODAY, nowMs);
    expect(healthy.badgeTone).toBe("ok");
    expect(healthy.badgeLabel).toBe("Aman");
    expect(healthy.occupancy).toEqual({
      businessDate: "2026-12-16",
      inHouse: 42,
      sleepingRooms: 60,
      reservedFuture: 18,
      occupancyPct: 70,
    });

    const stale = classifyVhpSyncHealth(
      { ...okIndicator, lastSyncedAt: "2026-12-14T20:00:00Z" },
      TODAY,
      nowMs,
    );
    expect(stale.badgeTone).toBe("late");
    expect(stale.badgeLabel).toBe("Terlambat");

    const partial = classifyVhpSyncHealth({ ...okIndicator, status: "partial" }, TODAY, nowMs);
    expect(partial.badgeLabel).toBe("Terlambat");

    const errored = classifyVhpSyncHealth({ ...okIndicator, status: "error" }, TODAY, nowMs);
    expect(errored.badgeLabel).toBe("Gangguan");
  });

  it("memetakan seluruh 6 nama entitas Sanghyang ke label outlet sehari-hari", () => {
    expect(friendlyOwnOutletName("Sanghyang Indah Spa Resort")).toBe("Kamar & Resort");
    expect(friendlyOwnOutletName("Sunset Grill (Sanghyang)")).toBe("Sunset Grill");
    expect(friendlyOwnOutletName("Dragon Beach Club (Sanghyang)")).toBe("Dragon Beach Club");
    expect(friendlyOwnOutletName("D'Bistro (Sanghyang)")).toBe("D'Bistro");
    expect(friendlyOwnOutletName("D'Bar & Karaoke (Sanghyang)")).toBe("D'Bar & Karaoke");
    expect(friendlyOwnOutletName("D'Spa & Hot Spring Aquamedic (Sanghyang)")).toBe("D'Spa");
  });
});

describe("summarizeMissingRecipeMenus & summarizeInventoryAuditAlerts (Zero Rupiah Leak)", () => {
  it("menggabungkan menu lintas tanggal, mengecualikan Breakfast FIT/Banquet, dan membuang semua nilai rupiah", () => {
    const menus = summarizeMissingRecipeMenus([
      makeAuditRow({ sale_date: "2026-12-14", art_no: 4101, qty_sold: 3, sales_amount: 999_000 }),
      makeAuditRow({ sale_date: "2026-12-15", art_no: 4101, qty_sold: 4, sales_amount: 1_332_000 }),
      makeAuditRow({
        art_no: 4102,
        item_name: "Es Kelapa Muda",
        qty_sold: 12,
        cost_status: "zero_cost_recipe",
        sales_amount: 420_000,
      }),
      makeAuditRow({
        art_no: 4103,
        item_name: "Breakfast FIT Dewasa",
        qty_sold: 50,
        cost_status: "missing_recipe",
      }),
      makeAuditRow({
        art_no: 4104,
        item_name: "Menu Sudah Ada Resep",
        qty_sold: 20,
        cost_status: "costed",
      }),
    ]);

    expect(menus).toHaveLength(2);
    expect(menus[0]).toMatchObject({ artNo: 4101, qtySold: 7, reason: "missing_recipe", reasonLabel: "Belum ada resep" });
    expect(menus[1]).toMatchObject({ artNo: 4102, qtySold: 12, reason: "zero_cost_recipe", reasonLabel: "Komposisi resep kosong" });

    const serialized = JSON.stringify(menus);
    expect(serialized).not.toContain("sales_amount");
    expect(serialized).not.toContain("total_cogs");
    expect(serialized).not.toContain("999000");
    expect(serialized).not.toContain("Rp");
  });

  it("mengurutkan bahan kode lama (Minuman -> xxx -> lainnya), deduplikasi tanggal, dan membuang angka rupiah di details", () => {
    const result = summarizeInventoryAuditAlerts([
      makeAlert({ id: "old", audit_date: "2026-12-14", item_code: "1101001", item_name: "Bumbu Biasa", sheet_qty: 99 }),
      makeAlert({ id: "new", audit_date: "2026-12-16", item_code: "1101001", item_name: "Bumbu Biasa", sheet_qty: 5 }),
      makeAlert({ id: "xxx", item_code: "1102002", item_name: "Gula Pasir (xxx)", sheet_qty: 2 }),
      makeAlert({ id: "bev", item_code: "2205001", item_name: "Bir Bintang Kaleng", sheet_qty: 10 }),
      makeAlert({
        id: "tmp",
        store: "kitchen",
        category: "unmatched_code",
        item_code: "KTW-SAUS",
        item_name: "Saus Rahasia",
        sheet_qty: 3,
      }),
      makeAlert({
        id: "diff",
        store: "hk",
        category: "transfer_mismatch",
        severity: "error",
        item_code: "3304001",
        item_name: "Sabun Mandi",
        sheet_qty: 12,
        vhp_qty: 10,
        delta_qty: 2,
      }),
    ]);

    expect(result.obsoleteIngredients.map((i) => i.id)).toEqual(["bev", "xxx", "new"]);
    expect(result.obsoleteIngredients[0].priorityKind).toBe("minuman");
    expect(result.obsoleteIngredients[1].priorityKind).toBe("nonaktif_xxx");
    expect(result.obsoleteIngredients[2].qtyUsed).toBe(5);
    expect(result.tempCodeItems).toHaveLength(1);
    expect("vhpStockDifferences" in result).toBe(false);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("total_cogs_preview");
    expect(serialized).not.toContain("987654");
    expect(serialized).not.toContain("210000");
    expect(serialized).not.toContain("Sabun Mandi");
    expect(serialized).not.toContain("Rp");
  });
});

describe("buildGmDmlSummary (Zero Rupiah Leak)", () => {
  it("memproyeksikan progres DML & di luar DML tanpa menyimpan nominal harga atau total rupiah", () => {
    const rec = reconcileDmlWithVhpPurchases({
      listDate: "2026-12-13",
      dmlLines: [
        {
          row_no: 1,
          outlet: "Main Kitchen",
          item_code: "1101001",
          item_name: "Ayam Fillet",
          unit: "Kg",
          price: 55_000,
          soh: 2,
          qty_req: 10,
          total: 550_000,
          purchase_channel: "Pasar",
          note: null,
        },
        {
          row_no: 2,
          outlet: "Main Kitchen",
          item_code: "1101002",
          item_name: "Bawang Merah",
          unit: "Kg",
          price: 42_000,
          soh: 0,
          qty_req: 5,
          total: 210_000,
          purchase_channel: "Pasar",
          note: "Segera",
        },
        {
          row_no: 3,
          outlet: "Sunset Grill",
          item_code: "1101003",
          item_name: "Cumi Segar",
          unit: "Kg",
          price: 95_000,
          soh: 0,
          qty_req: 8,
          total: 760_000,
          purchase_channel: "Supplier Ikan",
          note: null,
        },
      ],
      vhpPurchases: [
        {
          receive_date: "2026-12-14",
          art_no: "1101001",
          description: "Ayam Fillet",
          unit: "Kg",
          qty: 10,
          amount: 550_000,
          supplier_name: "CV Segar",
          doc_no: null,
          source: "vhp_closed",
        },
        {
          receive_date: "2026-12-15",
          art_no: "2209001",
          description: "Sirup Grenadine",
          unit: "Btl",
          qty: 6,
          amount: 840_000,
          supplier_name: "PT Minuman",
          doc_no: null,
          source: "vhp_closed",
        },
      ],
    });

    const summary = buildGmDmlSummary({ sheet_name: "13 DESEMBER 2026", list_date: "2026-12-13" }, rec);
    expect(summary.hasActiveSheet).toBe(true);
    expect(summary.unpurchasedCount).toBe(2);
    expect(summary.outsideDmlCount).toBe(1);
    expect(summary.fulfillmentRatePct).toBe(33.3);
    expect(summary.unpurchasedItems.map((i) => i.itemName)).toEqual(["Cumi Segar", "Bawang Merah"]);
    expect(summary.outsideItems[0]).toMatchObject({ artNo: "2209001", description: "Sirup Grenadine", vhpQty: 6 });

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("550000");
    expect(serialized).not.toContain("760000");
    expect(serialized).not.toContain("840000");
    expect(serialized).not.toContain("dmlTotalAmount");
    expect(serialized).not.toContain("vhpClosedAmount");
    expect(serialized).not.toContain("Rp");
  });

  it("menangani kondisi tanpa lembar DML aktif dengan bersih", () => {
    const empty = buildGmDmlSummary(null, null);
    expect(empty.hasActiveSheet).toBe(false);
    expect(empty.unpurchasedCount).toBe(0);
    expect(empty.fulfillmentRatePct).toBeNull();
    expect(empty.outlets).toEqual([]);
  });
});

describe("summarizeNegativeStocks, summarizeManualInputCompliance, & summarizeEngineeringWorkOrders", () => {
  it("mengelompokkan stok minus lintas departemen aktif dan membuang gudang bev atau stok >= 0", () => {
    const result = summarizeNegativeStocks([
      { store: "kitchen", item_code: "1", item_name: "Minyak Goreng", unit: "Ltr", stock_akhir: -5 },
      { store: "kitchen", item_code: "2", item_name: "Tepung", unit: "Kg", stock_akhir: -1.5 },
      { store: "bar", item_code: "3", item_name: "Vodka", unit: "Btl", stock_akhir: -2 },
      { store: "bev", item_code: "4", item_name: "Tersembunyi", unit: "Btl", stock_akhir: -10 },
      { store: "hk", item_code: "5", item_name: "Aman", unit: "Pcs", stock_akhir: 0 },
    ]);

    expect(result.totalNegativeItems).toBe(3);
    expect(result.affectedDepartmentCount).toBe(2);
    expect(result.departments[0]).toMatchObject({
      store: "kitchen",
      href: "/data-sheets?tab=kitchen",
      itemCount: 2,
      worstStock: -5,
    });
    expect(result.departments[1]).toMatchObject({ store: "bar", href: "/data-sheets?tab=bar", itemCount: 1 });
  });

  it("mengevaluasi 4 departemen input manual dan mengabaikan transaksi otomatis VHP", () => {
    const compliance = summarizeManualInputCompliance(
      [
        { store: "hk", movement_date: "2026-12-16", qty_in: 0, qty_out: 4, movement_kind: "out_usage" },
        { store: "eng", movement_date: "2026-12-15", qty_in: 0, qty_out: 2, movement_kind: "out_usage" },
        { store: "kitchen", movement_date: "2026-12-16", qty_in: 0, qty_out: 9, movement_kind: "out_vhp" },
        { store: "kitchen", movement_date: "2026-12-12", qty_in: 0, qty_out: 3, movement_kind: "out_usage" },
      ],
      TODAY,
    );

    expect(compliance.rows).toHaveLength(4);
    expect(compliance.staleCount).toBe(2);
    expect(compliance.rows[0].status).toBe("stale");
    expect(compliance.rows[1].status).toBe("stale");
    expect(compliance.rows.find((r) => r.store === "spa")).toMatchObject({
      status: "stale",
      lastInputDate: null,
      statusLabel: "Belum ada input 2+ hari",
    });
    expect(compliance.rows.find((r) => r.store === "kitchen")).toMatchObject({
      status: "stale",
      lastInputDate: "2026-12-12",
      daysSinceLastInput: 4,
      statusLabel: "Belum ada input 4 hari",
    });
    expect(compliance.rows.find((r) => r.store === "hk")).toMatchObject({
      status: "ok",
      statusLabel: "Sudah input hari ini",
    });
    expect(compliance.rows.find((r) => r.store === "eng")).toMatchObject({
      status: "ok",
      statusLabel: "Sudah input kemarin",
    });
  });

  it("mengurutkan WO prioritas (terlambat+urgent -> terlambat -> urgent -> belum diterima) tanpa menghitung ganda", () => {
    const summary = summarizeEngineeringWorkOrders(
      [
        makeJob({ id: "done", status: "selesai", due_date: "2026-12-10", classification: "urgent" }),
        makeJob({ id: "normal-ok", status: "dikerjakan", due_date: "2026-12-20", classification: "normal" }),
        makeJob({ id: "unreceived", number: "WO/4", status: "masuk", due_date: "2026-12-19", classification: "normal" }),
        makeJob({ id: "urgent-only", number: "WO/3", status: "diterima", due_date: "2026-12-16", classification: "urgent" }),
        makeJob({ id: "late-only", number: "WO/2", status: "dikerjakan", due_date: "2026-12-14", classification: "normal" }),
        makeJob({ id: "both", number: "WO/1", status: "dikerjakan", due_date: "2026-12-15", classification: "urgent" }),
      ],
      TODAY,
    );

    expect(summary.openTotalCount).toBe(5);
    expect(summary.attentionCount).toBe(4);
    expect(summary.overdueCount).toBe(2);
    expect(summary.urgentCount).toBe(2);
    expect(summary.unreceivedCount).toBe(1);
    expect(summary.items.map((i) => i.id)).toEqual(["both", "late-only", "urgent-only", "unreceived"]);
  });
});

describe("Formatter teks WhatsApp (Pak Trian, Pembelian, Departemen)", () => {
  it("formatWaFollowUpPakTrian memuat daftar rapi tanpa nominal rupiah dan menangani kondisi aman", () => {
    const emptySection: GmPakTrianSection = {
      missingRecipeCount: 0,
      obsoleteIngredientCount: 0,
      tempCodeCount: 0,
      totalCogsIssues: 0,
      vhpDiffCount: 0,
      missingMenus: [],
      obsoleteIngredients: [],
      tempCodeItems: [],
      outgoingDiscrepancies: [],
    };
    const emptyMsg = formatWaFollowUpPakTrian(emptySection, TODAY);
    expect(emptyMsg).toContain("aman");
    expect(emptyMsg).not.toContain("Selisih Audit Stok");
    expect(emptyMsg).not.toMatch(/\bRp\b/i);

    const populated: GmPakTrianSection = {
      missingRecipeCount: 1,
      obsoleteIngredientCount: 1,
      tempCodeCount: 1,
      totalCogsIssues: 3,
      vhpDiffCount: 1,
      missingMenus: summarizeMissingRecipeMenus([makeAuditRow({})]),
      obsoleteIngredients: summarizeInventoryAuditAlerts([makeAlert({ item_code: "2205001", item_name: "Bir Bintang" })])
        .obsoleteIngredients,
      tempCodeItems: [
        { id: "t1", store: "kitchen", storeLabel: "Kitchen", itemCode: "KTW-01", itemName: "Saus Baru", sheetQty: 2 },
      ],
      outgoingDiscrepancies: mapOutgoingDiscrepancies([
        {
          key: "k1",
          transferDate: "2026-12-05",
          fromStore: "main",
          toStore: "kitchen",
          itemCode: "1101001",
          itemName: "Minyak Goreng",
          unit: "Ltr",
          manualQty: 10,
          vhpQty: 8,
          diffQty: 2,
          kind: "qty_mismatch",
          docNos: [],
        },
      ]),
    };

    const msg = formatWaFollowUpPakTrian(populated, TODAY);
    expect(msg).toContain("Halo Pak Trian");
    expect(msg).toContain("Ikan Bakar Kecap");
    expect(msg).toContain("Bir Bintang");
    expect(msg).toContain("KTW-01");
    expect(msg).toContain("Outgoing Manual Belum Masuk VHP (1 temuan)");
    expect(msg).toContain("Main Store -> Kitchen");
    expect(msg).not.toContain("Selisih Audit Stok");
    expect(msg).not.toMatch(/Rp\.?\s?\d/i);
    expect(msg).not.toContain("Rp");
  });

  it("formatWaFollowUpPurchasing mendukung filter outlet, kondisi kosong, dan nol rupiah", () => {
    const emptyPurchasing = buildGmDmlSummary(null, null);
    const emptyMsg = formatWaFollowUpPurchasing(emptyPurchasing, TODAY);
    expect(emptyMsg).toContain("Belum ada lembar DML aktif");
    expect(emptyMsg).not.toContain("Rp");

    const purchasing: GmPurchasingSection = {
      hasActiveSheet: true,
      sheetName: "15 DESEMBER 2026",
      listDate: "2026-12-15",
      windowStart: "2026-12-16",
      windowEnd: "2026-12-20",
      totalUniqueItems: 10,
      purchasedItemCount: 8,
      unpurchasedCount: 2,
      partialCount: 1,
      overCount: 0,
      fulfillmentRatePct: 80,
      outsideDmlCount: 1,
      vhpLatestPurchaseDate: "2026-12-16",
      outlets: [
        { outlet: "Main Kitchen", requestedCount: 6, purchasedCount: 5, unpurchasedCount: 1, fulfillmentPct: 83.3 },
        { outlet: "Sunset Grill", requestedCount: 4, purchasedCount: 3, unpurchasedCount: 1, fulfillmentPct: 75 },
      ],
      unpurchasedItems: [
        {
          key: "code:1",
          itemCode: "1",
          itemName: "Bawang Putih",
          unit: "Kg",
          qtyRequested: 4,
          outlets: ["Main Kitchen"],
          outletBreakdown: [{ outlet: "Main Kitchen", qtyReq: 4 }],
          channels: ["Pasar"],
          notes: [],
        },
        {
          key: "code:2",
          itemCode: "2",
          itemName: "Udang Windu",
          unit: "Kg",
          qtyRequested: 6,
          outlets: ["Sunset Grill"],
          outletBreakdown: [{ outlet: "Sunset Grill", qtyReq: 6 }],
          channels: ["Supplier"],
          notes: [],
        },
      ],
      outsideItems: [
        {
          artNo: "2201",
          description: "Air Mineral Galon",
          unit: "Galon",
          vhpQty: 15,
          dates: ["2026-12-16"],
          suppliers: ["Agen Air"],
          receiptCount: 1,
        },
      ],
    };

    const fullMsg = formatWaFollowUpPurchasing(purchasing, TODAY);
    expect(fullMsg).toContain("Bawang Putih");
    expect(fullMsg).toContain("Udang Windu");
    expect(fullMsg).toContain("Air Mineral Galon");
    expect(fullMsg).not.toContain("Rp");

    const filteredMsg = formatWaFollowUpPurchasing(purchasing, TODAY, "Sunset Grill");
    expect(filteredMsg).toContain("Fokus outlet: Sunset Grill");
    expect(filteredMsg).toContain("Udang Windu");
    expect(filteredMsg).not.toContain("Bawang Putih");
    expect(filteredMsg).not.toContain("Rp");
  });

  it("formatWaFollowUpDepartments menyusun stok minus, kepatuhan input, WO, dan MR tanpa rupiah", () => {
    const emptyDept: GmDepartmentsSection = {
      totalNegativeItems: 0,
      affectedDepartmentCount: 0,
      negativeStockDepartments: [],
      staleManualInputCount: 0,
      manualInputCompliance: [
        {
          store: "hk",
          storeLabel: "HK Housekeeping",
          href: "/data-sheets?tab=hk",
          lastInputDate: TODAY,
          daysSinceLastInput: 0,
          entryCount7d: 5,
          status: "ok",
          statusLabel: "Sudah input hari ini",
        },
      ],
      woAttentionCount: 0,
      woOverdueCount: 0,
      woUrgentCount: 0,
      woUnreceivedCount: 0,
      woOpenTotalCount: 0,
      attentionWorkOrders: [],
      recentMrCount: 0,
      recentMaterialRequests: [],
    };
    const emptyMsg = formatWaFollowUpDepartments(emptyDept, TODAY);
    expect(emptyMsg).toContain("aman");
    expect(emptyMsg).not.toContain("Rp");

    const populated: GmDepartmentsSection = {
      totalNegativeItems: 2,
      affectedDepartmentCount: 1,
      negativeStockDepartments: [
        {
          store: "kitchen",
          storeLabel: "Kitchen",
          href: "/data-sheets?tab=kitchen",
          itemCount: 2,
          worstStock: -3,
          items: [{ itemCode: "1101", itemName: "Minyak Goreng", unit: "Ltr", stockAkhir: -3 }],
        },
      ],
      staleManualInputCount: 1,
      manualInputCompliance: [
        {
          store: "spa",
          storeLabel: "Spa",
          href: "/data-sheets?tab=spa",
          lastInputDate: null,
          daysSinceLastInput: null,
          entryCount7d: 0,
          status: "stale",
          statusLabel: "Belum ada input 2+ hari",
        },
      ],
      woAttentionCount: 1,
      woOverdueCount: 1,
      woUrgentCount: 1,
      woUnreceivedCount: 0,
      woOpenTotalCount: 1,
      attentionWorkOrders: summarizeEngineeringWorkOrders(
        [makeJob({ id: "w1", number: "WO/2026/12/010", status: "dikerjakan", due_date: "2026-12-14", classification: "urgent" })],
        TODAY,
      ).items,
      recentMrCount: 1,
      recentMaterialRequests: [
        {
          id: "mr-1",
          jobId: null,
          number: "MR/2026/12/0003",
          mrDate: TODAY,
          requestedBy: "Devita",
          departmentLabel: "Housekeeping (HK)",
          status: "menunggu_acc",
          statusLabel: "Menunggu ACC",
          isStandalone: true,
          createdBy: "devita",
          createdAt: `${TODAY}T01:00:00Z`,
          href: "/engineering/mr",
        },
      ],
    };

    const msg = formatWaFollowUpDepartments(populated, TODAY);
    expect(msg).toContain("Kitchen: 2 barang minus");
    expect(msg).toContain("Spa: Belum ada input 2+ hari");
    expect(msg).toContain("WO/2026/12/010");
    expect(msg).toContain("URGENT");
    expect(msg).toContain("Terlambat");
    expect(msg).toContain("MR/2026/12/0003");
    expect(msg).not.toMatch(/Rp\.?\s?\d/i);
    expect(msg).not.toContain("Rp");
  });
});

describe("loadGmDailyMonitorData (end-to-end agregasi paralel, fallback 42703, & nol rupiah/AI)", () => {
  beforeEach(() => {
    mockState.vhpIndicator = {
      status: "ok",
      lastSyncedAt: `${TODAY}T00:30:00Z`,
      businessDate: TODAY,
      latestAuditDate: "2026-12-15",
      receivingStatus: "ok",
      receivingLastSyncedAt: `${TODAY}T00:30:00Z`,
      receivingInventoryRows: 12,
      receivingDateTo: "2026-12-15",
      version: 1,
      occupancySummary: {
        businessDate: TODAY,
        totalRoomsRegistered: 61,
        sleepingRooms: 60,
        inHouse: 36,
        reservedFuture: 10,
        activeReservations: 46,
      },
    };
    mockState.posAuditRows = [makeAuditRow({ sales_amount: 4_567_890, total_cogs: 1_234_567 })];
    mockState.inventoryAlerts = [
      makeAlert({}),
      makeAlert({
        id: "hk-drift",
        store: "hk",
        category: "balance_drift",
        severity: "error",
        item_code: "3304001",
        item_name: "Sabun HK Pemakaian Harian",
        sheet_qty: 2,
        vhp_qty: 20,
        delta_qty: -18,
      }),
      makeAlert({
        id: "spa-transfer",
        store: "spa",
        category: "transfer_mismatch",
        severity: "warning",
        item_code: "3305001",
        item_name: "Minyak Pijat Spa",
        sheet_qty: 5,
        vhp_qty: 3,
        delta_qty: 2,
      }),
    ];
    mockState.outgoingDiscrepancies = [];
    mockState.dmlSheets = [
      { sheet_name: "14-12-26", list_date: "2026-12-14", total_request: 9_876_543, sheet_grand_total: 9_876_543, line_count: 1, outlets: [], warnings: [] },
    ];
    mockState.dmlSheetModes = { "14-12-26": "sheet" };
    mockState.dmlLines = [
      { row_no: 1, outlet: "Sunset Grill", item_code: "1109", item_name: "Udang Segar", unit: "Kg", price: 125_000, soh: 0, qty_req: 4, total: 500_000, purchase_channel: "Pasar", note: null },
    ];
    mockState.dmlVhpRows = [];
    mockState.engJobs = [makeJob({ id: "wo-late", status: "masuk", due_date: "2026-12-14", classification: "urgent" })];
    mockState.negativeStockRows = [{ store: "bar", item_code: "2201", item_name: "Air Soda", unit: "Klg", stock_akhir: -4 }];
    mockState.manualMovementRows = [{ store: "hk", movement_date: TODAY, qty_in: 0, qty_out: 2, movement_kind: "out_usage" }];
    mockState.mrRows = [
      { id: "mr-old", job_id: "wo-late", number: "MR/2026/12/0001", mr_date: TODAY, requested_by: "Farhan", status: "menunggu_acc", created_by: "farhan", created_at: `${TODAY}T01:00:00Z` },
    ];
    mockState.mrMissingDeptCol = true;
    mockState.guestReviews = [
      {
        id: "rev-1",
        source: "Google Maps",
        sourceUrl: "https://maps.google.com/example",
        rating: 2,
        reviewDate: new Date(`${TODAY}T02:00:00Z`),
        title: "AC kurang dingin",
        text: "Kamar nyaman tetapi AC lama dinginnya.",
        themes: ["AC", "sunset-grill", "outlet-dibaca-gemini"],
        competitor: { name: "Sanghyang Indah Spa Resort" },
      },
    ];
    mockState.guestReviewsThrow = false;
  });

  it("memuat seluruh blok paralel, menangani fallback 42703 MR, menyaring penanda AI, dan bebas rupiah total", async () => {
    const data = await loadGmDailyMonitorData("prop-1", TODAY);

    expect(data.vhpSync.occupancy?.inHouse).toBe(36);
    expect(data.pakTrian.missingRecipeCount).toBe(1);
    expect(data.pakTrian.vhpDiffCount).toBe(0); // Selisih Audit Stok & Transfer (HK/Spa/Eng) tidak ikut dihitung
    expect("vhpStockDifferences" in data.pakTrian).toBe(false);
    expect(data.waTexts.pakTrian).not.toContain("Sabun HK Pemakaian Harian");
    expect(data.waTexts.pakTrian).not.toContain("Minyak Pijat Spa");
    expect(data.waTexts.pakTrian).not.toContain("Selisih Audit Stok");
    expect(data.purchasing.unpurchasedCount).toBe(1);
    expect(data.departments.totalNegativeItems).toBe(1);
    expect(data.departments.recentMaterialRequests[0]).toMatchObject({
      number: "MR/2026/12/0001",
      departmentLabel: "Housekeeping (HK)", // diwarisi dari job terkait saat kolom 0132 belum ada
    });
    expect(data.guestComplaints.available).toBe(true);
    expect(data.guestComplaints.items[0]).toMatchObject({
      outletName: "Kamar & Resort",
      rating: 2,
      themes: ["AC"], // outlet slug & penanda gemini dibuang
    });
    expect(data.waTexts.purchasingByOutlet["Sunset Grill"]).toContain("Udang Segar");

    const fullPayload = JSON.stringify(data);
    expect(fullPayload).not.toContain("4567890");
    expect(fullPayload).not.toContain("1234567");
    expect(fullPayload).not.toContain("9876543");
    expect(fullPayload).not.toContain("987654");
    expect(fullPayload).not.toMatch(/gemini/i);
    expect(fullPayload).not.toMatch(/\bRp\b/i);
  });

  it("melaporkan status unavailable secara jujur saat koneksi basis data ulasan tamu terputus", async () => {
    mockState.guestReviewsThrow = true;
    const data = await loadGmDailyMonitorData("prop-1", TODAY);
    expect(data.guestComplaints.available).toBe(false);
    expect(data.guestComplaints.errorMessage).toContain("belum tersambung");
  });

  it("membuang seluruh 148 alarm Selisih Audit Stok & Transfer (HK/Spa/Eng) dari angka peringatan dan teks WA sambil mempertahankan 4 komponen wajib", async () => {
    const categories = ["opening_mismatch", "balance_drift", "receiving_mismatch", "transfer_mismatch"] as const;
    const stores = ["hk", "spa", "eng"] as const;
    const noisy148 = Array.from({ length: 148 }, (_, i) => ({
      id: `noise-${i + 1}`,
      audit_date: TODAY,
      period_month: "2026-12-01",
      store: stores[i % stores.length],
      category: categories[i % categories.length],
      severity: i % 5 === 0 ? "error" : "warning",
      item_code: `330${String(1000 + i)}`,
      item_name: `Pemakaian Harian Palsu ${i + 1}`,
      sheet_qty: 2,
      vhp_qty: 10,
      delta_qty: -8,
      summary_text: "Alarm palsu harian",
      details: {},
      vhp_synced_at: `${TODAY}T01:00:00Z`,
    }));

    mockState.inventoryAlerts = [
      ...noisy148,
      {
        id: "obs-keep",
        audit_date: TODAY,
        period_month: "2026-12-01",
        store: null,
        category: "obsolete_recipe_ingredient",
        severity: "warning",
        item_code: "2201010",
        item_name: "Chivas Regal 12 YO",
        sheet_qty: 2,
        vhp_qty: 0,
        delta_qty: -2,
        summary_text: "Bahan kode lama",
        details: { outlets: ["DBC"], unit: "Btl", subgroup_no: 201, is_fresh_dml: false },
        vhp_synced_at: `${TODAY}T01:00:00Z`,
      },
      {
        id: "tmp-keep",
        audit_date: TODAY,
        period_month: "2026-12-01",
        store: "kitchen",
        category: "unmatched_code",
        severity: "warning",
        item_code: "KTW-SAUS-1",
        item_name: "Saus Sementara",
        sheet_qty: 1,
        vhp_qty: null,
        delta_qty: null,
        summary_text: "Kode sementara",
        details: {},
        vhp_synced_at: `${TODAY}T01:00:00Z`,
      },
    ];
    mockState.outgoingDiscrepancies = [
      {
        key: "out-1",
        transferDate: "2026-12-15",
        fromStore: "dbc",
        toStore: "bar",
        itemCode: "2201126",
        itemName: "Tequilla Jose Cuervo",
        unit: "Btl",
        manualQty: 1,
        vhpQty: 0,
        diffQty: 1,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["fadli"],
      },
    ];

    const data = await loadGmDailyMonitorData("prop-1", TODAY);

    // Hanya 1 Outgoing manual yang dihitung, BUKAN 1 + 148 = 149
    expect(data.pakTrian.vhpDiffCount).toBe(1);
    expect(data.pakTrian.missingRecipeCount).toBe(1);
    expect(data.pakTrian.obsoleteIngredientCount).toBe(1);
    expect(data.pakTrian.tempCodeCount).toBe(1);
    expect(data.pakTrian.totalCogsIssues).toBe(3);

    expect(data.waTexts.pakTrian).toContain("Menu Terjual Belum Ada Resep (1 menu)");
    expect(data.waTexts.pakTrian).toContain("Bahan Resep Kode Lama / Belum Ada Stok (1 bahan)");
    expect(data.waTexts.pakTrian).toContain("Barang Berkode Sementara (1 barang)");
    expect(data.waTexts.pakTrian).toContain("Outgoing Manual Belum Masuk VHP (1 temuan)");
    expect(data.waTexts.pakTrian).not.toContain("Selisih Audit Stok");
    expect(data.waTexts.pakTrian).not.toContain("Pemakaian Harian Palsu");
  });

  it("mapOutgoingDiscrepancies menghapus only_vhp, menyertakan nama penginput, dan summarizeInventoryAuditAlerts mengecualikan DML segar non-stok (ADR-015)", () => {
    const mapped = mapOutgoingDiscrepancies([
      {
        key: "k-vhp",
        transferDate: "2026-12-04",
        fromStore: "eng",
        toStore: "main",
        itemCode: "1100001",
        itemName: "Sayap Ayam",
        unit: "Kg",
        manualQty: 0,
        vhpQty: 5,
        diffQty: -5,
        kind: "only_vhp",
        docNos: ["T001"],
      },
      {
        key: "k-man",
        transferDate: "2026-12-15",
        fromStore: "dbc",
        toStore: "bar",
        itemCode: "2201126",
        itemName: "Tequilla Jose Cuervo",
        unit: "Btl",
        manualQty: 1,
        vhpQty: 0,
        diffQty: 1,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["fadli"],
      },
      {
        key: "k-amy",
        transferDate: "2026-12-16",
        fromStore: "main",
        toStore: "kitchen",
        itemCode: "1103018",
        itemName: "Jeruk Lemon",
        unit: "Kg",
        manualQty: 2,
        vhpQty: 0,
        diffQty: 2,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["amy"],
      },
      {
        key: "k-new-db",
        transferDate: "2026-12-17",
        fromStore: "bar",
        toStore: "dbc",
        itemCode: "2201001",
        itemName: "Beer Bintang",
        unit: "Can",
        manualQty: 5,
        vhpQty: 0,
        diffQty: 5,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["staf_baru"],
      },
    ], { staf_baru: "Cost Control Shift 2" });
    expect(mapped).toHaveLength(3);
    expect(mapped[0].actorLabel).toBe("Fadli");
    expect(mapped[0].departmentLabel).toBe("DBC");
    expect(mapped[0].summarySentence).toContain("Fadli melakukan Outgoing manual DBC -> Bar");
    expect(mapped[0].summarySentence).toContain("belum diinput di VHP");
    expect(mapped[1].actorLabel).toBe("Amy");
    expect(mapped[1].departmentLabel).toBe("Cost Control");
    expect(mapped[2].departmentLabel).toBe("Cost Control Shift 2");

    const auditSummary = summarizeInventoryAuditAlerts([
      makeAlert({ id: "a-stock", item_code: "2201010", item_name: "Chivas 12", details: { outlets: ["DBC"], is_fresh_dml: false } }),
      makeAlert({ id: "a-dml", item_code: "1104070", item_name: "Kelapa Muda", details: { outlets: ["Sunset Grill"], is_fresh_dml: true } }),
      // Alert dengan metadata subgroup_no=104 (tanpa is_fresh_dml eksplisit) tetap dikecualikan agar selaras CHECK COGS
      makeAlert({ id: "a-dml-sub", item_code: "1104059", item_name: "Bayam", details: { outlets: ["D'Bistro"], subgroup_no: 104 } }),
      // Kode nonaktif xxx meskipun bertanda is_fresh_dml/subgroup_no 104 wajib tetap tampil sebagai tugas perbaikan VHP
      makeAlert({ id: "a-xxx", item_code: "1104099", item_name: "xxx Sayur Lama", details: { outlets: ["D'Bistro"], subgroup_no: 104, is_fresh_dml: true } }),
    ]);
    expect(auditSummary.obsoleteIngredients.map((i) => i.itemCode)).toEqual(["2201010", "1104099"]);
  });

  it("loadGmDailyMonitorData memakai departemen DB dari getPropertyUserDepartments dan tetap berjalan aman dengan peringatan bila RPC gagal sementara", async () => {
    mockState.outgoingDiscrepancies = [
      {
        key: "k-custom",
        transferDate: "2026-12-20",
        fromStore: "bar",
        toStore: "dbc",
        itemCode: "2201001",
        itemName: "Beer Bintang",
        unit: "Can",
        manualQty: 5,
        vhpQty: 0,
        diffQty: 5,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["staf_baru"],
      },
      {
        key: "k-amy",
        transferDate: "2026-12-20",
        fromStore: "main",
        toStore: "kitchen",
        itemCode: "1103018",
        itemName: "Jeruk Lemon",
        unit: "Kg",
        manualQty: 1,
        vhpQty: 0,
        diffQty: 1,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["amy"],
      },
    ];
    mockState.userDepartments = { staf_baru: "Purchasing Shift 1" };
    mockState.userDepartmentsThrow = false;

    const okData = await loadGmDailyMonitorData("prop-1", "2026-12-30");
    expect(okData.pakTrian.outgoingDiscrepancies[0].departmentLabel).toBe("Purchasing Shift 1");
    expect(okData.pakTrian.outgoingDiscrepancies[1].departmentLabel).toBe("Cost Control");
    expect(okData.warnings).not.toContain("Daftar departemen user belum berhasil dimuat.");

    // Saat RPC departemen gagal sementara -> halaman tetap jalan dengan cadangan STAFF_ACCESS + peringatan terbuka
    mockState.userDepartmentsThrow = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const degradedData = await loadGmDailyMonitorData("prop-1", "2026-12-30");
      expect(degradedData.pakTrian.outgoingDiscrepancies[0].departmentLabel).toBe("-");
      expect(degradedData.pakTrian.outgoingDiscrepancies[1].departmentLabel).toBe("Cost Control");
      expect(degradedData.warnings).toContain("Daftar departemen user belum berhasil dimuat.");
    } finally {
      errSpy.mockRestore();
      mockState.userDepartmentsThrow = false;
      mockState.userDepartments = {};
    }
  });
});
