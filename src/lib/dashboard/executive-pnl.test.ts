import { describe, expect, it } from "vitest";
import { formatRp, formatRpShort } from "@/lib/format-currency";
import { clampIsoDate } from "./filter-range";
import {
  buildExecutivePnl,
  canonicalPnlOutletId,
  isWatersportItem,
  previousPnlPeriod,
  type BuildExecutivePnlInput,
  type PnlEntryRow,
  type PnlMonthStatusRow,
} from "./executive-pnl";

describe("canonicalPnlOutletId & isWatersportItem", () => {
  it("memetakan seluruh outlet VHP termasuk outlet tambahan di luar papan tulis dan Watersport", () => {
    expect(canonicalPnlOutletId("Front Office")).toBe("room");
    expect(canonicalPnlOutletId("d'Bistro")).toBe("dbistro");
    expect(canonicalPnlOutletId("Dragon Beach Club")).toBe("dragon_beach_club");
    expect(canonicalPnlOutletId("Sunset Grill")).toBe("sunset_grill");
    expect(canonicalPnlOutletId("d'Bar & Karaoke")).toBe("dbar_karaoke");
    expect(canonicalPnlOutletId("Banquet")).toBe("banquet");
    expect(canonicalPnlOutletId("Room Service")).toBe("room_service");
    expect(canonicalPnlOutletId("d'Spa")).toBe("spa");
    expect(canonicalPnlOutletId("Laundry")).toBe("laundry");
    expect(canonicalPnlOutletId("Souvenir Shop & SR", "Boat Moring Revenue")).toBe("watersport");
    expect(canonicalPnlOutletId("Souvenir Shop & SR", "Banana Boat (10min)")).toBe("watersport");
    expect(canonicalPnlOutletId("Souvenir Shop & SR", "FUN GAMES")).toBe("sport_recreation");
    expect(isWatersportItem("WATERSPORT")).toBe(true);
    expect(isWatersportItem("Tennis Court Day Use (hour)")).toBe(false);
  });
});

describe("buildExecutivePnl", () => {
  const closedOctStatus: PnlMonthStatusRow = {
    period_month: "2026-10",
    status: "closed_gl",
    has_close_month: true,
    has_out_to_gl: true,
    has_jv_inv: true,
    has_rcv_to_gl: true,
    has_payroll: true,
    accounting_close_date: "2026-10-31",
    inventory_gl_date: "2026-10-31",
    rcv_gl_date: "2026-11-30",
    data_through: "2026-10-31",
  };

  const openNovStatus: PnlMonthStatusRow = {
    period_month: "2026-11",
    status: "live_provisional",
    has_close_month: false,
    has_out_to_gl: false,
    has_jv_inv: false,
    has_rcv_to_gl: true,
    has_payroll: true,
    accounting_close_date: "2026-10-31",
    inventory_gl_date: "2026-10-31",
    rcv_gl_date: "2026-11-30",
    data_through: "2026-11-30",
  };

  it("merekonsiliasi bulan tutup buku GL secara presisi (Rp 0 diff) dan memecah dept 23 tanpa mengarang biaya", () => {
    const entries: PnlEntryRow[] = [
      // Closed GL Oct 2026
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FRONT OFFICE", fs_type: 7, fibukonto: "40011001", account_name: "Room Revenue", outlet_hint: null, amount: 250_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FRONT OFFICE", fs_type: 9, fibukonto: "60111001", account_name: "FO Salaries", outlet_hint: null, amount: 50_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 40, dept_name: "HOUSEKEEPING", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 100_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 21, dept_name: "D'BISTRO", fs_type: 7, fibukonto: "41021001", account_name: "FL Food", outlet_hint: null, amount: 50_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 21, dept_name: "D'BISTRO", fs_type: 8, fibukonto: "51021001", account_name: "FL Food COGS", outlet_hint: null, amount: 20_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 7, fibukonto: "41223102", account_name: "BAR Bev", outlet_hint: null, amount: 400_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 130_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 9, fibukonto: "62323001", account_name: "BAR Salaries", outlet_hint: null, amount: 120_000_000 },
      // GL Journal attribution inside Oct for dept 23 (Sunset Grill 25M, DBC 30M -> remainder 65M stays in Shared dept 23!)
      { period_month: "2026-10", entry_date: "2026-10-20", source_kind: "gl_journal", jtype: 5, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 9, fibukonto: "62323001", account_name: "BAR Salaries", outlet_hint: "sunset_grill", amount: 25_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-20", source_kind: "gl_journal", jtype: 5, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 9, fibukonto: "62423022", account_name: "BAR Music", outlet_hint: "dragon_beach_club", amount: 30_000_000 },
      // Kitchen + Service + Spa + Watersport + Undistributed + Other Income + Depr
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 30, dept_name: "F&B KITCHEN", fs_type: 9, fibukonto: "62130001", account_name: "Kitchen", outlet_hint: null, amount: 30_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 26, dept_name: "SPA", fs_type: 7, fibukonto: "41726502", account_name: "Spa Treatment", outlet_hint: null, amount: 20_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 26, dept_name: "SPA", fs_type: 9, fibukonto: "65126001", account_name: "Spa Salaries", outlet_hint: null, amount: 10_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 24, dept_name: "S&R", fs_type: 7, fibukonto: "41324533", account_name: "SR Boat Moring", outlet_hint: "watersport", amount: 10_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G", outlet_hint: null, amount: 150_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 100_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 0, dept_name: "NONE", fs_type: 10, fibukonto: "80180001", account_name: "Depr Building", outlet_hint: null, amount: 80_000_000 },
    ];

    const input: BuildExecutivePnlInput = {
      start: "2026-10-01",
      end: "2026-10-31",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-30",
      pnlEntries: entries,
      monthStatuses: [closedOctStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [
        { date: "2026-10", outletId: "sunset_grill", nettRevenue: 100_000_000, grossRevenue: 121_000_000 },
        { date: "2026-10", outletId: "dragon_beach_club", nettRevenue: 200_000_000, grossRevenue: 242_000_000 },
        { date: "2026-10", outletId: "dbar_karaoke", nettRevenue: 100_000_000, grossRevenue: 121_000_000 },
      ],
      dailyFnbPurchases: [
        // MUST BE IGNORED for closed Oct (zero double-counting!)
        { date: "2026-10-15", division: "Food", amount: 99_999_999 },
      ],
      hasPnlTableData: true,
    };

    const pnl = buildExecutivePnl(input);
    expect(pnl.period.mode).toBe("closed_gl");
    // Sesuai VHP P&L Page 163: Total Operating Revenue (fs=7) = Departmental Revenue (730M) + Other Income (100M) = 830M
    expect(pnl.totals.departmentalRevenue).toBe(730_000_000);
    expect(pnl.totals.otherIncome).toBe(100_000_000);
    expect(pnl.totals.operatingRevenue).toBe(830_000_000);
    // Dept Cost: Room (150M) + d'Bistro (20M) + dept23 (130M+120M=250M) + Kitchen (30M) + Spa (10M) = 460M
    expect(pnl.totals.totalDeptCost).toBe(460_000_000);
    expect(pnl.totals.departmentalProfit).toBe(270_000_000);
    expect(pnl.totals.totalDepartmentalProfitUsali).toBe(370_000_000); // 830M - 460M = 270M + 100M
    expect(pnl.totals.totalDepartmentalProfitUsali - pnl.totals.undistributedCost).toBe(pnl.totals.gop);
    expect(pnl.totals.otherIncomeSharePct).toBeCloseTo((100_000_000 / 830_000_000) * 100, 2);
    expect(pnl.totals.netMarginPct).toBeCloseTo((140_000_000 / 830_000_000) * 100, 2);
    expect(pnl.totals.grossProfit).toBe(830_000_000 - 150_000_000);
    expect(pnl.totals.undistributedCost).toBe(150_000_000);
    expect(pnl.totals.gop).toBe(220_000_000); // 830M - 460M - 150M = 220M (identik dengan formula VHP GL P&L Page 163)
    expect(pnl.totals.nonOperatingCost).toBe(80_000_000);
    expect(pnl.totals.netProfit).toBe(140_000_000);
    expect(pnl.hasProvisionalAdjustments).toBe(false);

    // Porsi terhadap Operating Revenue vs Revenue Departemen
    const roomDivOct = pnl.divisions.find((d) => d.id === "room")!;
    const fnbDivOct = pnl.divisions.find((d) => d.id === "fnb")!;
    const othersDivOct = pnl.divisions.find((d) => d.id === "others")!;
    expect(roomDivOct.revenueSharePct).toBeCloseTo((250_000_000 / 730_000_000) * 100, 2);
    expect(roomDivOct.operatingRevenueSharePct).toBeCloseTo((250_000_000 / 830_000_000) * 100, 2);
    expect(
      roomDivOct.operatingRevenueSharePct +
        fnbDivOct.operatingRevenueSharePct +
        othersDivOct.operatingRevenueSharePct +
        (pnl.totals.otherIncomeSharePct ?? 0),
    ).toBeCloseTo(100, 1);
    expect(fnbDivOct.outlets.find((o) => o.id === "dragon_beach_club")!.operatingRevenueSharePct).toBeCloseTo(
      (200_000_000 / 830_000_000) * 100,
      2,
    );

    // Check dept 23 revenue split exact & direct vs shared cost exact
    const fnb = pnl.divisions.find((d) => d.id === "fnb")!;
    expect(fnb.revenue).toBe(450_000_000);
    expect(fnb.totalCost).toBe(300_000_000); // 20M d'Bistro + 250M dept23 + 30M Kitchen (NO double-count of Oct purchases!)
    const sg = fnb.outlets.find((o) => o.id === "sunset_grill")!;
    const dbc = fnb.outlets.find((o) => o.id === "dragon_beach_club")!;
    const dbar = fnb.outlets.find((o) => o.id === "dbar_karaoke")!;
    expect(sg.revenue).toBe(100_000_000);
    expect(dbc.revenue).toBe(200_000_000);
    expect(dbar.revenue).toBe(100_000_000);
    expect(sg.directCost).toBe(25_000_000);
    expect(dbc.directCost).toBe(30_000_000);
    expect(dbar.directCost).toBe(0);
    expect(fnb.sharedCostItems.find((s) => s.id === "dept23_shared_cogs")?.amount).toBe(130_000_000);
    expect(fnb.sharedCostItems.find((s) => s.id === "dept23_shared_opex")?.amount).toBe(65_000_000);
    expect(fnb.sharedCostItems.find((s) => s.id === "fnb_live_purchase")).toBeUndefined();
  });

  it("menggabungkan live GL + stock-out + belanja F&B sebelum jurnal bulanan dan otomatis menghentikannya saat OUT To GL & JV-INV masuk", () => {
    const baseEntries: PnlEntryRow[] = [
      { period_month: "2026-11", entry_date: "2026-11-10", source_kind: "gl_journal", jtype: 5, dept_no: 23, dept_name: "BAR", fs_type: 9, fibukonto: "62423022", account_name: "BAR Music", outlet_hint: "dragon_beach_club", amount: 12_000_000 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "stock_out", jtype: -1, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "BAR Tobacco", outlet_hint: null, amount: 12_500_000 },
    ];
    const baseInput: BuildExecutivePnlInput = {
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: baseEntries,
      monthStatuses: [openNovStatus],
      dailyRevenue: [
        { date: "2026-11-10", outletId: "dragon_beach_club", nettRevenue: 100_000_000, grossRevenue: 121_000_000 },
        { date: "2026-11-10", outletId: "dbar_karaoke", nettRevenue: 40_000_000, grossRevenue: 48_400_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [
        { date: "2026-11-05", division: "Food", amount: 30_000_000 },
        { date: "2026-11-12", division: "Beverage", amount: 45_000_000 },
      ],
      hasPnlTableData: true,
    };

    // 1. Sebelum OUT To GL & JV- INV masuk: stock-out (12.5M) & belanja F&B live (75M) ikut dihitung
    const beforePost = buildExecutivePnl(baseInput);
    expect(beforePost.period.mode).toBe("live_provisional");
    expect(beforePost.totals.operatingRevenue).toBe(140_000_000);
    expect(beforePost.totals.totalDeptCost).toBe(12_000_000 + 12_500_000 + 75_000_000);
    const fnbBefore = beforePost.divisions.find((d) => d.id === "fnb")!;
    expect(fnbBefore.sharedCostItems.find((s) => s.id === "fnb_live_purchase")?.amount).toBe(75_000_000);

    // 2. Setelah Akunting memposting OUT To GL (jtype=3) & JV- INV (jtype=0): stock-out & belanja F&B live otomatis HILANG (nol hitungan ganda!)
    const reconciled = buildExecutivePnl({
      ...baseInput,
      monthStatuses: [{ ...openNovStatus, status: "gl_with_inv", has_out_to_gl: true, has_jv_inv: true }],
      pnlEntries: [
        ...baseEntries,
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 3, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "BAR Tobacco", outlet_hint: null, amount: 12_500_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 68_000_000 },
      ],
    });
    expect(reconciled.totals.totalDeptCost).toBe(12_000_000 + 12_500_000 + 68_000_000);
    const fnbAfter = reconciled.divisions.find((d) => d.id === "fnb")!;
    expect(fnbAfter.sharedCostItems.find((s) => s.id === "fnb_live_purchase")).toBeUndefined();
  });

  it("menghindari Cost = Rp 0 pada rentang parsial bulan tutup buku dan menduplikasi-nol COGS F&B stock-out vs belanja live", () => {
    const pnlPartialClosed = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-10-07",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-07",
      pnlEntries: [
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 310_000_000 },
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 155_000_000 },
      ],
      monthStatuses: [closedOctStatus],
      dailyRevenue: [
        { date: "2026-10-03", outletId: "room", nettRevenue: 70_000_000, grossRevenue: 84_700_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(pnlPartialClosed.period.mode).toBe("mixed");
    // 7/31 * 155.000.000 = 35.000.000 (bukan Rp 0!)
    expect(pnlPartialClosed.totals.totalDeptCost).toBe(35_000_000);
    expect(pnlPartialClosed.totals.departmentalProfit).toBe(35_000_000);

    // Deduplikasi Food/Beverage stock-out (51021011 = 12M) terhadap belanja F&B live (50M) -> net live = 38M -> total COGS = 50M (bukan 62M!)
    const pnlDedup = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "stock_out", jtype: -1, dept_no: 21, dept_name: "D'BISTRO", fs_type: 8, fibukonto: "51021011", account_name: "Cost Food to Beverage", outlet_hint: null, amount: 12_000_000 },
      ],
      monthStatuses: [openNovStatus],
      dailyRevenue: [{ date: "2026-11-10", outletId: "dbistro", nettRevenue: 100_000_000, grossRevenue: 121_000_000 }],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [{ date: "2026-11-10", division: "Food", amount: 50_000_000 }],
      hasPnlTableData: true,
    });
    expect(pnlDedup.totals.cogs).toBe(50_000_000);
  });

  it("tie-out Rp 0 ke GL VHP Nov 2026: memakai GL fs=7 (nol hitung ganda Art 190 & nol drift rasio), memisahkan dept 23/24 presisi, dan menyediakan glView murni", () => {
    // Reproduksi persis data Nov 2026 dari VHP Cloud & PDF P&L (termasuk Art 190 Rp 3.702.482 di 46090099 Other Income
    // dan drift rasio dailyRevenue Rp 835.418.906,32 vs GL Dept Rp 831.716.406,00).
    const novEntries: PnlEntryRow[] = [
      // GL fs=7 (jtype=1 Income Audit)
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FRONT OFFICE", fs_type: 7, fibukonto: "40011001", account_name: "Room Revenue", outlet_hint: null, amount: 270_653_720 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "D'BISTRO", fs_type: 7, fibukonto: "41021001", account_name: "FL Food", outlet_hint: null, amount: 43_028_257 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 22, dept_name: "ROOM SERVICE", fs_type: 7, fibukonto: "41122001", account_name: "RS Food", outlet_hint: null, amount: 2_085_620 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 7, fibukonto: "41223102", account_name: "BAR Bev", outlet_hint: null, amount: 413_869_139 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 27, dept_name: "BANQUET", fs_type: 7, fibukonto: "41827001", account_name: "BQ Food", outlet_hint: null, amount: 62_809_917 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 24, dept_name: "SPORT & REC", fs_type: 7, fibukonto: "41324901", account_name: "SR Other Income", outlet_hint: null, amount: 14_454_545 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 26, dept_name: "SPA", fs_type: 7, fibukonto: "41726502", account_name: "Spa Treatment", outlet_hint: null, amount: 24_815_208 },
      // Art 190 Misc. (Tax & Serv) Rp 3.702.482 + Other Income non-IA (SC/PB1/Giro/AR Karyawan JV ADJ 1126) Rp 119.152.870,49
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 3_702_482 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 119_152_870.49 },
      // GL Costs (fs=8, 9, 10)
      { period_month: "2026-11", entry_date: "2026-11-20", source_kind: "gl_journal", jtype: 5, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023001", account_name: "BAR Food COGS", outlet_hint: null, amount: 1_098_917 },
      { period_month: "2026-11", entry_date: "2026-11-20", source_kind: "gl_journal", jtype: 5, dept_no: 24, dept_name: "SR", fs_type: 8, fibukonto: "54024003", account_name: "SR Watersport COGS", outlet_hint: "watersport", amount: 2_940_000 },
      { period_month: "2026-11", entry_date: "2026-11-20", source_kind: "gl_journal", jtype: 5, dept_no: 27, dept_name: "BANQUET", fs_type: 8, fibukonto: "57027004", account_name: "BQ Other COGS", outlet_hint: null, amount: 2_817_500 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 278_157_770 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G Salaries", outlet_hint: null, amount: 305_778_281.62 },
      { period_month: "2026-11", entry_date: "2026-11-25", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 10, fibukonto: "80080005", account_name: "Loan Interest", outlet_hint: null, amount: 55_286_800.3 },
      // Provisional stock-out
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "stock_out", jtype: -1, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "BAR Tobacco", outlet_hint: null, amount: 12_522_106.07 },
      { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "stock_out", jtype: -1, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70265013", account_name: "A&G Printing", outlet_hint: null, amount: 9_097_692.15 },
    ];

    const pnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: novEntries,
      monthStatuses: [openNovStatus],
      // Simulasi dailyRevenue dari weekly_sales_lines dengan drift rasio + Art 190 terpisah (atau bahkan jika Room masih memuat drift)
      dailyRevenue: [
        { date: "2026-11-30", outletId: "room", nettRevenue: 274_356_204.36, grossRevenue: 331_971_003 },
        { date: "2026-11-30", outletId: "dbistro", nettRevenue: 43_028_264.11, grossRevenue: 52_064_200 },
        { date: "2026-11-30", outletId: "room_service", nettRevenue: 2_085_620.02, grossRevenue: 2_523_600 },
        { date: "2026-11-30", outletId: "sunset_grill", nettRevenue: 125_103_025, grossRevenue: 151_374_660 },
        { date: "2026-11-30", outletId: "dragon_beach_club", nettRevenue: 200_000_000, grossRevenue: 242_000_000 },
        { date: "2026-11-30", outletId: "dbar_karaoke", nettRevenue: 88_766_116, grossRevenue: 107_407_000 },
        { date: "2026-11-30", outletId: "banquet", nettRevenue: 62_809_917.2, grossRevenue: 76_000_000 },
        { date: "2026-11-30", outletId: "spa", nettRevenue: 24_815_207, grossRevenue: 30_026_400 },
        { date: "2026-11-30", outletId: "watersport", nettRevenue: 10_000_000, grossRevenue: 12_100_000 },
        { date: "2026-11-30", outletId: "sport_recreation", nettRevenue: 4_454_545, grossRevenue: 5_390_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [{ date: "2026-11-15", division: "Food", amount: 85_056_702 }],
      hasPnlTableData: true,
    });

    // 1. Revenue EXACT tie-out Rp 0 ke VHP GL (NOL hitung ganda Art 190, NOL drift rasio!)
    expect(pnl.totals.departmentalRevenue).toBe(831_716_406);
    expect(pnl.totals.otherIncome).toBe(122_855_352.49);
    expect(pnl.totals.operatingRevenue).toBe(954_571_758.49);
    const roomDiv = pnl.divisions.find((d) => d.id === "room")!;
    const fnbDiv = pnl.divisions.find((d) => d.id === "fnb")!;
    const othersDiv = pnl.divisions.find((d) => d.id === "others")!;
    expect(roomDiv.revenue).toBe(270_653_720);
    expect(fnbDiv.revenue).toBe(521_792_933);
    expect(othersDiv.revenue).toBe(39_269_753);

    // Dept 23 & Dept 24 split sum === exact GL parent (Rp 0 residual!)
    const d23Sum =
      fnbDiv.outlets.find((o) => o.id === "sunset_grill")!.revenue +
      fnbDiv.outlets.find((o) => o.id === "dragon_beach_club")!.revenue +
      fnbDiv.outlets.find((o) => o.id === "dbar_karaoke")!.revenue;
    expect(d23Sum).toBe(413_869_139);
    const ws = othersDiv.outlets.find((o) => o.id === "watersport")!.revenue;
    const sr = othersDiv.outlets.find((o) => o.id === "sport_recreation")!.revenue;
    expect(ws).toBeGreaterThan(0);
    expect(sr).toBeGreaterThan(0);
    expect(ws + sr).toBe(14_454_545);

    // 2. glView murni cocok Rp 0.00 dengan VHP GL P&L
    expect(pnl.hasProvisionalAdjustments).toBe(true);
    expect(pnl.glView).not.toBeNull();
    expect(pnl.glView!.totals.operatingRevenue).toBe(954_571_758.49);
    expect(pnl.glView!.totals.cogs).toBe(6_856_417);
    expect(pnl.glView!.totals.grossProfit).toBe(947_715_341.49);
    expect(pnl.glView!.totals.deptOpex + pnl.glView!.totals.undistributedCost).toBe(583_936_051.62);
    expect(pnl.glView!.totals.gop).toBe(363_779_289.87);
    expect(pnl.glView!.totals.nonOperatingCost).toBe(55_286_800.3);
    expect(pnl.glView!.totals.netProfit).toBe(308_492_489.57);

    // 3. Jembatan rekonsiliasi Live = GL + Provisi tepat Rp 0.00
    expect(pnl.reconciliationBridge.provisionalStockOutCogs).toBe(12_522_106.07);
    expect(pnl.reconciliationBridge.provisionalStockOutUndist).toBe(9_097_692.15);
    expect(pnl.reconciliationBridge.provisionalFnbLivePurchase).toBe(85_056_702 - 1_098_917);
    expect(pnl.totals.cogs).toBeCloseTo(
      pnl.glView!.totals.cogs +
        pnl.reconciliationBridge.provisionalStockOutCogs +
        pnl.reconciliationBridge.provisionalFnbLivePurchase,
      2,
    );

    // 4. dailySeries revenue juga mengikuti GL (nol inflasi Art 190!)
    expect(pnl.dailySeries.reduce((s, d) => s + d.revenue, 0)).toBe(831_716_406);
  });

  it("memecah dept 24 (Watersport vs Sport & Recreation) pada bulan tutup buku memakai bobot POS dan mengarahkan fo_other_income ke Other Income pada hari pra-GL", () => {
    // Closed month dept 24 tanpa outlet_hint tetap terpecah ke Watersport & Sport/Rec dengan total tepat Rp 0 diff
    const closedWithDept24 = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-10-31",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-30",
      pnlEntries: [
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 24, dept_name: "SR", fs_type: 7, fibukonto: "41324901", account_name: "SR Other Income", outlet_hint: null, amount: 15_000_000 },
      ],
      monthStatuses: [closedOctStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [
        { date: "2026-10", outletId: "watersport", nettRevenue: 12_000_000, grossRevenue: 14_520_000 },
        { date: "2026-10", outletId: "sport_recreation", nettRevenue: 3_000_000, grossRevenue: 3_630_000 },
      ],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    const others = closedWithDept24.divisions.find((d) => d.id === "others")!;
    expect(others.outlets.find((o) => o.id === "watersport")!.revenue).toBe(12_000_000);
    expect(others.outlets.find((o) => o.id === "sport_recreation")!.revenue).toBe(3_000_000);

    // Pre-GL day: fo_other_income (Art 190) masuk Other Income, BUKAN Room!
    const preGl = buildExecutivePnl({
      start: "2026-12-08",
      end: "2026-12-08",
      prevStart: "2026-11-08",
      prevEnd: "2026-11-08",
      pnlEntries: [],
      monthStatuses: [],
      dailyRevenue: [
        { date: "2026-12-08", outletId: "room", nettRevenue: 10_000_000, grossRevenue: 12_100_000 },
        { date: "2026-12-08", outletId: "fo_other_income", nettRevenue: 500_000, grossRevenue: 605_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(preGl.divisions.find((d) => d.id === "room")!.revenue).toBe(10_000_000);
    expect(preGl.totals.departmentalRevenue).toBe(10_000_000);
    expect(preGl.totals.otherIncome).toBe(500_000);
    expect(preGl.totals.operatingRevenue).toBe(10_500_000);
    // Pada glView (Buku Besar VHP murni), hari pra-GL tanpa jurnal GL harus Rp 0 (tidak mencampur estimasi POS)
    expect(preGl.glView?.totals.operatingRevenue).toBe(0);
    expect(preGl.glView?.dailySeries).toHaveLength(0);
    expect(preGl.reconciliationBridge.provisionalPreGlRevenue).toBe(10_500_000);
  });

  it("menangani seluruh temuan kasus batas adversarial (nol Rp -0, jurnal balik HPP, dept 28, prorata parsial tanpa harian, dan clampIsoDate)", () => {
    // 1. Nol artefak "Rp -0" dan "-0"
    expect(formatRp(-0)).toBe("Rp 0");
    expect(formatRp(-0.4)).toBe("Rp 0");
    expect(formatRpShort(-0)).toBe("0");
    expect(formatRpShort(-0.04)).toBe("0");
    expect(clampIsoDate("0000-02-31")).toBe("1900-02-28");
    expect(clampIsoDate("2024-02-31")).toBe("2024-02-29");

    // 2. Jurnal balik HPP (+10M lalu -10M) bernilai net 0 sehingga tidak memotong belanja F&B live + biaya dept 28 masuk d'Bar & Karaoke
    const revAndDept28 = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-10", source_kind: "gl_journal", jtype: 5, dept_no: 21, dept_name: "FL", fs_type: 8, fibukonto: "51021001", account_name: "FL Food COGS", outlet_hint: null, amount: 10_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-11", source_kind: "gl_journal", jtype: 5, dept_no: 21, dept_name: "FL", fs_type: 8, fibukonto: "51021001", account_name: "FL Food COGS Reversal", outlet_hint: null, amount: -10_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-12", source_kind: "gl_journal", jtype: 5, dept_no: 28, dept_name: "KARAOKE", fs_type: 9, fibukonto: "62828001", account_name: "Karaoke Opex", outlet_hint: null, amount: 5_000_000 },
      ],
      monthStatuses: [openNovStatus],
      dailyRevenue: [{ date: "2026-11-10", outletId: "dbistro", nettRevenue: 50_000_000, grossRevenue: 60_500_000 }],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [{ date: "2026-11-15", division: "Food", amount: 25_000_000 }],
      hasPnlTableData: true,
    });
    expect(revAndDept28.reconciliationBridge.provisionalFnbLivePurchase).toBe(25_000_000);
    expect(revAndDept28.divisions.find((d) => d.id === "fnb")!.outlets.find((o) => o.id === "dbar_karaoke")!.directOpex).toBe(5_000_000);
    expect(revAndDept28.totals.undistributedCost).toBe(0);

    // 3. Bulan tutup buku parsial tanpa dailyRevenue tetap memprorata revenue closed_gl (tidak menampilkan Rp 0 revenue)
    const partialOldClosed = buildExecutivePnl({
      start: "2026-01-01",
      end: "2026-01-10",
      prevStart: "2025-12-01",
      prevEnd: "2025-12-10",
      pnlEntries: [
        { period_month: "2026-01", entry_date: "2026-01-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 310_000_000 },
        { period_month: "2026-01", entry_date: "2026-01-31", source_kind: "closed_gl", jtype: -1, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK", outlet_hint: null, amount: 155_000_000 },
      ],
      monthStatuses: [{ ...closedOctStatus, period_month: "2026-01", data_through: "2026-01-31" }],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(partialOldClosed.totals.departmentalRevenue).toBe(100_000_000);
    expect(partialOldClosed.totals.totalDeptCost).toBe(50_000_000);
    expect(partialOldClosed.totals.departmentalProfit).toBe(50_000_000);
  });

  it("membandingkan bulan kalender penuh dengan bulan kalender penuh sebelumnya tanpa memotong tanggal 31 (previousPnlPeriod)", () => {
    // Bulan penuh 30 hari (Nov 2026) -> bandingkan ke Okt penuh 31 hari (1-31 Okt), bukan 1-30 Okt!
    expect(previousPnlPeriod("2026-11-01", "2026-11-30")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
    // Bulan penuh Feb -> Jan penuh (31 hari), termasuk tahun kabisat
    expect(previousPnlPeriod("2026-02-01", "2026-02-28")).toEqual({ start: "2026-01-01", end: "2026-01-31" });
    expect(previousPnlPeriod("2024-02-01", "2024-02-29")).toEqual({ start: "2024-01-01", end: "2024-01-31" });
    // Lintas tahun: Jan penuh -> Des tahun lalu penuh
    expect(previousPnlPeriod("2026-01-01", "2026-01-31")).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    // Bulan penuh 31 hari (Okt) -> Sep penuh (30 hari)
    expect(previousPnlPeriod("2026-10-01", "2026-10-31")).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    // Rentang parsial tetap mengikuti tanggal sama bulan lalu
    expect(previousPnlPeriod("2026-11-01", "2026-11-22")).toEqual({ start: "2026-10-01", end: "2026-10-22" });
    expect(previousPnlPeriod("2026-11-15", "2026-11-30")).toEqual({ start: "2026-10-15", end: "2026-10-30" });
    // Rentang multi-bulan tetap mundur sepanjang jumlah hari yang sama
    expect(previousPnlPeriod("2026-01-01", "2026-11-30")).toEqual({ start: "2025-02-01", end: "2025-12-31" });
  });

  it("tidak menekan revenue POS live ketika hanya ada jurnal penyesuaian non-IA (jtype=5) pada hari pra-Income-Audit", () => {
    const preIaAdjustment = buildExecutivePnl({
      start: "2026-12-08",
      end: "2026-12-08",
      prevStart: "2026-11-08",
      prevEnd: "2026-11-08",
      pnlEntries: [
        // Manual adjustment jtype=5 pada akun dept 27 SEBELUM Income Audit (jtype=1) 2026-12-08 diposting
        { period_month: "2026-12", entry_date: "2026-12-08", source_kind: "gl_journal", jtype: 5, dept_no: 27, dept_name: "BANQUET", fs_type: 7, fibukonto: "41827504", account_name: "BQ Entertainer", outlet_hint: null, amount: -500_000 },
      ],
      monthStatuses: [{ ...openNovStatus, period_month: "2026-12", data_through: "2026-12-08" }],
      dailyRevenue: [
        { date: "2026-12-08", outletId: "room", nettRevenue: 15_000_000, grossRevenue: 18_150_000 },
        { date: "2026-12-08", outletId: "dbistro", nettRevenue: 5_000_000, grossRevenue: 6_050_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Live mode: POS live (15M + 5M) tetap terhitung, dikoreksi jurnal manual (-0.5M) -> 19.5M
    expect(preIaAdjustment.divisions.find((d) => d.id === "room")!.revenue).toBe(15_000_000);
    expect(preIaAdjustment.totals.departmentalRevenue).toBe(19_500_000);
    expect(preIaAdjustment.dailySeries.reduce((s, d) => s + d.revenue, 0)).toBe(19_500_000);
    // GL mode murni: hanya jurnal GL (-0.5M) tanpa POS pra-GL
    expect(preIaAdjustment.glView?.totals.departmentalRevenue).toBe(-500_000);
  });

  it("mencatat status gl_with_inv murni tanpa provisi setelah OUT To GL & JV- INV Nov 2026 diposting (tie-out Rp 0)", () => {
    const novGlWithInvStatus: PnlMonthStatusRow = {
      ...openNovStatus,
      status: "gl_with_inv",
      has_out_to_gl: true,
      has_jv_inv: true,
      inventory_gl_date: "2026-11-30",
    };
    const pnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 831_716_406 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 122_855_352.49 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 181_247_966.07 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 3, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "BAR Tobacco", outlet_hint: null, amount: 25_155_583.88 },
        { period_month: "2026-11", entry_date: "2026-11-20", source_kind: "gl_journal", jtype: 5, dept_no: 27, dept_name: "BQ", fs_type: 8, fibukonto: "57027004", account_name: "BQ Other COGS", outlet_hint: null, amount: 6_856_417 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 323_149_083.53 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G Salaries", outlet_hint: null, amount: 424_973_275.52 },
        { period_month: "2026-11", entry_date: "2026-11-25", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 10, fibukonto: "80080005", account_name: "Loan Interest", outlet_hint: null, amount: 55_286_800.3 },
        // Sisa stock_out lama tidak boleh ikut dihitung saat has_out_to_gl=true
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "stock_out", jtype: -1, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "Stale StockOut", outlet_hint: null, amount: 25_190_907.51 },
      ],
      monthStatuses: [novGlWithInvStatus],
      dailyRevenue: [{ date: "2026-11-30", outletId: "room", nettRevenue: 831_716_406, grossRevenue: 1_006_376_863 }],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [{ date: "2026-11-15", division: "Food", amount: 179_077_675.7 }],
      hasPnlTableData: true,
    });

    expect(pnl.period.mode).toBe("gl_with_inv");
    expect(pnl.hasProvisionalAdjustments).toBe(false);
    expect(pnl.totals.operatingRevenue).toBe(954_571_758.49);
    expect(pnl.totals.cogs).toBe(213_259_966.95);
    expect(pnl.totals.grossProfit).toBe(741_311_791.54);
    expect(pnl.totals.deptOpex + pnl.totals.undistributedCost).toBe(748_122_359.05);
    expect(pnl.totals.gop).toBe(-6_810_567.51);
    expect(pnl.totals.netProfit).toBe(-62_097_367.81);
    expect(pnl.transparencyNotes.some((n) => n.includes("OUT To GL") && n.includes("JV- INV"))).toBe(true);

    // Rentang gabungan closed_gl (Okt) + gl_with_inv (Nov) tidak boleh dilabeli 'closed_gl' penuh
    const ytdMixed = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-11-30",
      prevStart: "2026-08-01",
      prevEnd: "2026-09-30",
      pnlEntries: [
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 250_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 270_000_000 },
      ],
      monthStatuses: [closedOctStatus, novGlWithInvStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(ytdMixed.period.mode).toBe("mixed");
    expect(ytdMixed.totals.operatingRevenue).toBe(520_000_000);
    expect(ytdMixed.transparencyNotes.some((n) => n.includes("OUT To GL") && n.includes("JV- INV"))).toBe(true);
  });

  it("memprorata revenue closed_gl pada glView rentang parsial bulan tutup buku tanpa jurnal harian (tidak menghasilkan Rp 0 revenue / rugi semu)", () => {
    // Reproduksi bug nyata 1–15 Sep 2026: bulan tutup buku (closed_gl) tanpa gl_journal harian,
    // namun memiliki dailyRevenue POS. Saat beralih ke glView (Buku Besar VHP murni),
    // revenue departemen wajib diprorata dari closed_gl (15/30 = 0.5), BUKAN Rp 0!
    const sepClosedStatus: PnlMonthStatusRow = {
      ...closedOctStatus,
      period_month: "2026-09",
      data_through: "2026-09-30",
    };
    const pnl = buildExecutivePnl({
      start: "2026-09-01",
      end: "2026-09-15",
      prevStart: "2026-08-01",
      prevEnd: "2026-08-15",
      pnlEntries: [
        { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 300_000_000 },
        { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 90_000_000 },
        { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 21, dept_name: "FL", fs_type: 8, fibukonto: "51021001", account_name: "Food COGS", outlet_hint: null, amount: 100_000_000 },
        { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 120_000_000 },
      ],
      monthStatuses: [sepClosedStatus, openNovStatus],
      dailyRevenue: [
        { date: "2026-09-05", outletId: "room", nettRevenue: 140_000_000, grossRevenue: 169_400_000 },
      ],
      monthlyOutletRevenue: [
        { date: "2026-09", outletId: "room", nettRevenue: 300_000_000, grossRevenue: 363_000_000 },
      ],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Live mode memakai POS aktual 140M + prorata Other Income 45M = 185M
    expect(pnl.totals.departmentalRevenue).toBe(140_000_000);
    expect(pnl.totals.operatingRevenue).toBe(185_000_000);
    // GL mode (glView) WAJIB memprorata closed_gl (15/30 * 300M = 150M), BUKAN 0!
    expect(pnl.glView).not.toBeNull();
    expect(pnl.glView!.totals.departmentalRevenue).toBe(150_000_000);
    expect(pnl.glView!.totals.otherIncome).toBe(45_000_000);
    expect(pnl.glView!.totals.operatingRevenue).toBe(195_000_000);
    expect(pnl.glView!.totals.cogs).toBe(50_000_000);
    expect(pnl.glView!.totals.deptOpex).toBe(60_000_000);
    expect(pnl.glView!.totals.gop).toBe(85_000_000);
    // Tidak boleh menggandakan grossOperatingRevenue saat dailySliceRev sudah ada
    expect(pnl.glView!.totals.grossOperatingRevenue).toBe(169_400_000);
  });

  it("menjaga akun COA fs=8 dept=80 (59990001 Other Cost Of Good Sales) di COGS dan fs=9 dept=80 di atas GOP (tidak bocor ke Non-Operasional)", () => {
    const pnl = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-10-31",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-30",
      pnlEntries: [
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 500_000_000 },
        // Akun nyata COA VHP: 59990001 (fs=8, dept=80) Other Cost Of Good Sales
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 8, fibukonto: "59990001", account_name: "Other Cost Of Good Sales", outlet_hint: null, amount: 12_000_000 },
        // Akun hipotetis fs=9 di dept=80 tetap beban operasional (di atas GOP), bukan non-op fs=10
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 9, fibukonto: "79980001", account_name: "Other OpEx", outlet_hint: null, amount: 8_000_000 },
        // Akun fs=10 murni Non-Operasional
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 10, fibukonto: "80080005", account_name: "Loan Interest", outlet_hint: null, amount: 30_000_000 },
      ],
      monthStatuses: [closedOctStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    expect(pnl.totals.cogs).toBe(12_000_000);
    expect(pnl.totals.grossProfit).toBe(488_000_000);
    expect(pnl.totals.undistributedCost).toBe(8_000_000);
    expect(pnl.totals.gop).toBe(480_000_000);
    expect(pnl.totals.nonOperatingCost).toBe(30_000_000);
    expect(pnl.totals.netProfit).toBe(450_000_000);
    expect(pnl.totals.operatingRevenue - pnl.totals.totalOperatingCost).toBe(pnl.totals.gop);
    expect(pnl.totals.gop - pnl.totals.nonOperatingCost).toBe(pnl.totals.netProfit);
    // Prinsip matching: HPP dept=80 (59990001) tidak boleh mengurangi margin divisi Others (Spa/Watersport/S&R/Laundry)
    const othersDiv = pnl.divisions.find((d) => d.id === "others")!;
    expect(othersDiv.totalCost).toBe(0);
    expect(othersDiv.profit).toBe(0);
    expect(othersDiv.marginPct).toBeNull();
    const otherCogsRow = pnl.costBreakdownRows.find((r) => r.id === "other_unallocated_cogs");
    expect(otherCogsRow).toBeDefined();
    expect(otherCogsRow?.division).toBe("Umum / Lainnya");
    expect(otherCogsRow?.category).toBe("COGS / HPP");
    expect(otherCogsRow?.amount).toBe(12_000_000);
    const opRowsSum = pnl.costBreakdownRows
      .filter((r) => r.divisionId !== "non_operating")
      .reduce((s, r) => s + r.amount, 0);
    expect(opRowsSum).toBe(pnl.totals.totalOperatingCost);
  });

  it("menghormati fs_type=8 pada dept 20, 30, 65, 70, 73, 74 agar tetap masuk COGS dan melengkapi metrik previous (MoM)", () => {
    const entries: PnlEntryRow[] = [
      // Periode lalu (Sep 2026) untuk verifikasi field previous baru
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 400_000_000 },
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 50_000_000 },
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 21, dept_name: "FL", fs_type: 8, fibukonto: "51021001", account_name: "Food COGS", outlet_hint: null, amount: 80_000_000 },
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "HK Salaries", outlet_hint: null, amount: 120_000_000 },
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G", outlet_hint: null, amount: 100_000_000 },
      { period_month: "2026-09", entry_date: "2026-09-30", source_kind: "closed_gl", jtype: -1, dept_no: 0, dept_name: "NONE", fs_type: 10, fibukonto: "80180001", account_name: "Depr", outlet_hint: null, amount: 40_000_000 },
      // Periode berjalan (Okt 2026) dengan fs=8 di dept 20, 30, 65, 70, 73, 74
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 21, dept_name: "FL", fs_type: 7, fibukonto: "41021001", account_name: "FL Food", outlet_hint: null, amount: 300_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 20, dept_name: "F&B SERVICE", fs_type: 8, fibukonto: "50020001", account_name: "Service COGS", outlet_hint: null, amount: 5_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 30, dept_name: "F&B KITCHEN", fs_type: 8, fibukonto: "50030001", account_name: "Kitchen COGS", outlet_hint: null, amount: 15_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 65, dept_name: "A&G", fs_type: 8, fibukonto: "50065001", account_name: "A&G COGS", outlet_hint: null, amount: 2_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 70, dept_name: "HRD", fs_type: 8, fibukonto: "50070001", account_name: "HRD COGS", outlet_hint: null, amount: 3_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 73, dept_name: "S&M", fs_type: 8, fibukonto: "50073001", account_name: "S&M COGS", outlet_hint: null, amount: 4_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 74, dept_name: "ENG", fs_type: 8, fibukonto: "50074001", account_name: "ENG COGS", outlet_hint: null, amount: 6_000_000 },
      // OpEx & Overhead normal (fs=9)
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 30, dept_name: "F&B KITCHEN", fs_type: 9, fibukonto: "62130001", account_name: "Kitchen Salaries", outlet_hint: null, amount: 25_000_000 },
      { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G Salaries", outlet_hint: null, amount: 40_000_000 },
    ];

    const sepClosedStatus: PnlMonthStatusRow = {
      ...closedOctStatus,
      period_month: "2026-09",
      data_through: "2026-09-30",
    };

    const pnl = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-10-31",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-30",
      pnlEntries: entries,
      monthStatuses: [sepClosedStatus, closedOctStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Semua fs=8 (5M + 15M + 2M + 3M + 4M + 6M = 35M) wajib masuk COGS, tidak bocor ke deptOpex/undistributed
    expect(pnl.totals.cogs).toBe(35_000_000);
    expect(pnl.totals.deptOpex).toBe(25_000_000);
    expect(pnl.totals.undistributedCost).toBe(40_000_000);
    expect(pnl.totals.totalOperatingCost).toBe(100_000_000);
    expect(pnl.totals.gop).toBe(200_000_000);
    expect(pnl.totals.totalDepartmentalProfitUsali).toBe(240_000_000);
    expect(pnl.totals.totalDepartmentalProfitUsali - pnl.totals.undistributedCost).toBe(pnl.totals.gop);
    expect(pnl.totals.operatingRevenue - pnl.totals.totalOperatingCost).toBe(pnl.totals.gop);

    // Dept 20 & 30 fs=8 masuk ke sharedCost divisi F&B (total F&B cost = 5M + 15M + 25M = 45M), Others tetap Rp 0
    const fnb = pnl.divisions.find((d) => d.id === "fnb")!;
    const others = pnl.divisions.find((d) => d.id === "others")!;
    expect(fnb.totalCost).toBe(45_000_000);
    expect(others.totalCost).toBe(0);

    // Cost breakdown rows per kategori tie-out 100% Rp 0
    const cogsRowsSum = pnl.costBreakdownRows.filter((r) => r.category === "COGS / HPP").reduce((s, r) => s + r.amount, 0);
    const opexRowsSum = pnl.costBreakdownRows.filter((r) => r.category === "Biaya Operasional").reduce((s, r) => s + r.amount, 0);
    const ohRowsSum = pnl.costBreakdownRows.filter((r) => r.category === "Overhead Resor").reduce((s, r) => s + r.amount, 0);
    expect(cogsRowsSum).toBe(pnl.totals.cogs);
    expect(opexRowsSum).toBe(pnl.totals.deptOpex);
    expect(ohRowsSum).toBe(pnl.totals.undistributedCost);

    // Previous summary (Sep 2026) memuat netProfit, otherIncome, nonOperatingCost, cogs, deptOpex, undistributedCost
    expect(pnl.previous).not.toBeNull();
    expect(pnl.previous!.otherIncome).toBe(50_000_000);
    expect(pnl.previous!.cogs).toBe(80_000_000);
    expect(pnl.previous!.deptOpex).toBe(120_000_000);
    expect(pnl.previous!.undistributedCost).toBe(100_000_000);
    expect(pnl.previous!.gop).toBe(150_000_000);
    expect(pnl.previous!.nonOperatingCost).toBe(40_000_000);
    expect(pnl.previous!.netProfit).toBe(110_000_000);
  });

  it("memberi catatan jujur untuk rentang parsial sebelum akhir bulan pada bulan berstatus gl_with_inv (tidak mengklaim OUT To GL & JV-INV tercakup)", () => {
    const novGlWithInvStatus: PnlMonthStatusRow = {
      ...openNovStatus,
      status: "gl_with_inv",
      has_out_to_gl: true,
      has_jv_inv: true,
      inventory_gl_date: "2026-11-30",
    };
    const partialNov = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-15",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-15",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-10", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 200_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 180_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 3, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023003", account_name: "BAR Tobacco", outlet_hint: null, amount: 25_000_000 },
      ],
      monthStatuses: [novGlWithInvStatus],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    expect(partialNov.totals.cogs).toBe(0);
    expect(partialNov.transparencyNotes.some((n) => n.includes("akhir bulan") && n.includes("OUT To GL"))).toBe(true);
    expect(partialNov.transparencyNotes.some((n) => n.includes("termasuk OUT To GL & JV- INV"))).toBe(false);
  });

  it("membatasi store_transfer pada rentang tanggal terpilih [sliceStart..sliceEnd] dan tidak membocorkan tanggal di luar rentang", () => {
    const pnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-10",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-10",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-05", source_kind: "store_transfer", jtype: -1, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023001", account_name: "Transfer DBC", outlet_hint: "dragon_beach_club", amount: 5_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-25", source_kind: "store_transfer", jtype: -1, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023001", account_name: "Transfer DBC Akhir Bulan", outlet_hint: "dragon_beach_club", amount: 12_000_000 },
      ],
      monthStatuses: [openNovStatus],
      dailyRevenue: [{ date: "2026-11-05", outletId: "dragon_beach_club", nettRevenue: 30_000_000, grossRevenue: 36_300_000 }],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    const fnb = pnl.divisions.find((d) => d.id === "fnb")!;
    const dbc = fnb.outlets.find((o) => o.id === "dragon_beach_club")!;
    expect(dbc.storeTransferAmount).toBe(5_000_000);
  });

  it("otomatis memajukan accountingCloseDate dari status closed_gl terbaru dan memastikan tie-out Rp 0 untuk unallocatedCogs serta daily otherIncome", () => {
    const pnl = buildExecutivePnl({
      start: "2026-12-01",
      end: "2026-12-05",
      prevStart: "2026-11-01",
      prevEnd: "2026-11-05",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 200_000_000 },
        { period_month: "2026-12", entry_date: "2026-12-03", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 50_000_000 },
        { period_month: "2026-12", entry_date: "2026-12-03", source_kind: "gl_journal", jtype: 1, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 4_500_000 },
        { period_month: "2026-12", entry_date: "2026-12-03", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 8, fibukonto: "59990001", account_name: "HPP Umum", outlet_hint: null, amount: 1_250_000 },
        { period_month: "2026-12", entry_date: "2026-12-03", source_kind: "gl_journal", jtype: 5, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "A&G", outlet_hint: null, amount: 10_000_000 },
      ],
      monthStatuses: [
        // Sengaja tidak urut dan baris terakhir memiliki accounting_close_date lama (2026-10-31)
        {
          period_month: "2026-11",
          status: "closed_gl",
          has_close_month: true,
          has_out_to_gl: true,
          has_jv_inv: true,
          has_rcv_to_gl: true,
          has_payroll: true,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-11-30",
        },
        {
          period_month: "2026-12",
          status: "live_provisional",
          has_close_month: false,
          has_out_to_gl: false,
          has_jv_inv: false,
          has_rcv_to_gl: false,
          has_payroll: false,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-10-31",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-12-05",
        },
      ],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Otomatis memajukan accountingCloseDate ke 2026-11-30 dari bulan closed_gl 2026-11
    expect(pnl.period.accountingCloseDate).toBe("2026-11-30");
    expect(pnl.period.inventoryGlDate).toBe("2026-11-30");
    // MECE Cost: Room + F&B + Others + Overhead + unallocatedCogs === totalOperatingCost (Rp 0)
    expect(pnl.totals.unallocatedCogs).toBe(1_250_000);
    const sumCost =
      pnl.divisions.reduce((s, d) => s + d.totalCost, 0) + pnl.totals.undistributedCost + pnl.totals.unallocatedCogs;
    expect(sumCost).toBe(pnl.totals.totalOperatingCost);
    // Daily Revenue MECE: room + fnb + others + otherIncome === operatingRevenue (Rp 0)
    expect(pnl.dailySeries).toHaveLength(1);
    expect(pnl.dailySeries[0].revenue).toBe(50_000_000);
    expect(pnl.dailySeries[0].otherIncome).toBe(4_500_000);
    expect(pnl.dailySeries[0].operatingRevenue).toBe(54_500_000);
  });
});
