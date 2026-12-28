import { describe, expect, it, vi } from "vitest";

const queryRawMock = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: (...args: unknown[]) => queryRawMock(...args),
  },
}));

import {
  computeGlAccountFiscalYears,
  computeGlMovementQueryStart,
  loadMarkedVhpReportInput,
  resolveLatestAccountingCloseDate,
} from "./data-loader";
import { buildMarkedVhpBodyHtml } from "./render-html";
import type { MarkedVhpReportInput, VhpGlAccount, VhpGlMovement } from "./types";

function mkMonths(vals: Record<number, number>): number[] {
  const arr = Array.from({ length: 12 }, () => 0);
  for (const [k, v] of Object.entries(vals)) {
    arr[Number(k)] = v;
  }
  return arr;
}

function makeRolloverInput(overrides: Partial<MarkedVhpReportInput> = {}): MarkedVhpReportInput {
  return {
    startDate: "2027-01-01",
    endDate: "2027-01-05",
    comparisonStartDate: "2026-12-01",
    comparisonEndDate: "2026-12-05",
    comparisonLabel: "01/12/26 - 05/12/26",
    printedAtWib: "06/01/27 08:00 WIB",
    businessDate: "2027-01-06",
    accountingCloseDate: "2026-11-30",
    hotelInfo: { htlName: "SANGHYANG INDAH SPA RESORT", htlCity: "Serang" },
    htparams: { "597": { fdate: "2026-11-30" } },
    glDepartments: [
      { nr: 0, bezeich: "General" },
      { nr: 11, bezeich: "Front Office" },
    ],
    glFsTypes: [
      { nr: 1, bezeich: "Current Assets" },
      { nr: 2, bezeich: "Fixed Assets" },
      { nr: 4, bezeich: "Current Liabilities" },
      { nr: 6, bezeich: "Capital" },
      { nr: 7, bezeich: "Revenue" },
      { nr: 9, bezeich: "Expenses" },
    ],
    glAccounts: [],
    glMovements: [],
    glVouchers: [],
    pnlCurrentRows: [],
    pnlComparisonRows: [],
    pnlYtdRows: [],
    pnlMonthStatuses: [],
    dailyArchives: [],
    foOutlets: [],
    posByDept: [],
    posDaily: [],
    posComp: [],
    posSummary: { totalRows: 0, totalQty: 0, salesAmount: 0, cancellationRows: 0 },
    receivingBySupplier: [],
    receivingByGroup: [],
    receivingItems: [],
    receivingFixedAssets: [],
    receivingTotalDebit: 0,
    receivingLineCount: 0,
    stores: [],
    suppliers: [],
    openBills: [],
    resplan12m: [],
    hRezeptCount: 0,
    inventoryArticlesCount: 0,
    segmentSummary: [],
    banquetByGroup: [],
    ...overrides,
  };
}

describe("Marked VHP Report rollover lintas tahun (S1, S2 pra-Close Year, S3 pasca-Close Year)", () => {
  it("resolveLatestAccountingCloseDate memilih tanggal tutup buku TERBARU bukan baris ASC tertua", () => {
    const latest = resolveLatestAccountingCloseDate(null, [
      { periodMonth: "2026-01", status: "closed_gl", hasCloseMonth: true, accountingCloseDate: "2026-10-31" },
      { periodMonth: "2026-11", status: "closed_gl", hasCloseMonth: true, accountingCloseDate: "2026-11-30" },
      { periodMonth: "2026-12", status: "closed_gl", hasCloseMonth: true, accountingCloseDate: "2026-12-31" },
    ]);
    expect(latest).toBe("2026-12-31");

    // Bila master_snapshot lebih tertinggal daripada pnlMonthStatuses, tetap ambil tanggal terbaru
    expect(
      resolveLatestAccountingCloseDate("2026-10-31", [
        { periodMonth: "2026-11", status: "closed_gl", hasCloseMonth: true, accountingCloseDate: "2026-11-30" },
      ]),
    ).toBe("2026-11-30");
  });

  it("computeGlAccountFiscalYears & computeGlMovementQueryStart mencakup tahun lalu dan mundur sampai accounting_close_date + 1 hari pada Feb 2027 pra-tutup Des 2026", () => {
    // User memilih Feb 2027 sebelum Des 2026 tutup buku (accounting_close_date = 2026-11-30)
    expect(computeGlAccountFiscalYears("2027-02-01", "2027-02-05", "2027-01-01", "2026-11-30")).toEqual([2026, 2027]);
    expect(computeGlMovementQueryStart("2027-02-01", "2027-01-01", "2026-11-30")).toBe("2026-12-01");

    // S1: 2027-01-01 sebelum tutup Des 2026 (accounting_close_date = 2026-10-31) -> mundur ke 2026-11-01
    expect(computeGlAccountFiscalYears("2027-01-01", "2027-01-01", "2026-12-01", "2026-10-31")).toEqual([2026, 2027]);
    expect(computeGlMovementQueryStart("2027-01-01", "2026-12-01", "2026-10-31")).toBe("2026-11-01");

    // Belum pernah tutup buku (accountingCloseDate = null) -> mundur minimal ke awal tahun sebelumnya
    expect(computeGlMovementQueryStart("2027-02-01", "2027-01-01", null)).toBe("2026-01-01");
  });

  it("loadMarkedVhpReportInput: memuat COA 2026 saat 2027 belum ada, memakai accountingCloseDate terbaru, dan movQueryStart = closeDate + 1 hari", async () => {
    queryRawMock.mockReset();
    let capturedFiscalYears: number[] | null = null;
    let capturedMovStart: string | null = null;

    queryRawMock.mockImplementation(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
      const sql = strings.join(" ? ");
      if (sql.includes("FROM public.vhp_report_master_snapshot")) {
        return [{ business_date: "2027-02-05", accounting_close_date: null, hotel_info: {}, htparams: {}, gl_departments: [], gl_fstypes: [], stores: [], suppliers: [], fixed_assets: [], open_bills: [], resplan_12m: [], h_rezept_count: 0, inventory_articles_count: 0 }];
      }
      if (sql.includes("FROM public.vhp_pnl_month_status")) {
        return [
          { period_month: "2026-10", status: "closed_gl", has_close_month: true, has_out_to_gl: true, has_jv_inv: true, has_rcv_to_gl: true, has_payroll: true, accounting_close_date: "2026-10-31", inventory_gl_date: null, rcv_gl_date: null, data_through: "2026-10-31" },
          { period_month: "2026-11", status: "closed_gl", has_close_month: true, has_out_to_gl: true, has_jv_inv: true, has_rcv_to_gl: true, has_payroll: true, accounting_close_date: "2026-11-30", inventory_gl_date: null, rcv_gl_date: null, data_through: "2026-11-30" },
        ];
      }
      if (sql.includes("FROM public.vhp_report_gl_bs_accounts") && sql.includes("fiscal_year = ANY")) {
        capturedFiscalYears = vals[1] as number[];
        return [
          { fiscal_year: 2026, fibukonto: "11000010", account_name: "Cash On Hand", fs_type: 1, dept_no: 0, dept_name: "General", opening_balance: "100000", actual_months: mkMonths({ 10: 300_000 }) },
          { fiscal_year: 2026, fibukonto: "31000010", account_name: "Retained Earnings", fs_type: 6, dept_no: 0, dept_name: "General", opening_balance: "-100000", actual_months: mkMonths({ 10: -300_000 }) },
        ];
      }
      if (sql.includes("FROM public.vhp_report_gl_bs_movements")) {
        capturedMovStart = String(vals[1] ?? "");
        return [];
      }
      return [];
    });

    const loaded = await loadMarkedVhpReportInput(
      "11111111-2222-4333-8444-555555555555",
      "2027-02-01",
      "2027-02-05",
    );

    expect(loaded.accountingCloseDate).toBe("2026-11-30");
    expect(capturedFiscalYears).toEqual([2026, 2027]);
    expect(capturedMovStart).toBe("2026-12-01");
    expect(loaded.glAccounts).toHaveLength(2);
    expect(loaded.glAccounts[0].fsType).toBe(1);
  });

  it("render-html S1 & S2 (Jan 2027 pra-Close Year): memakai COA 2026 tanpa jatuh ke fsType=9 dan Neraca R183 imbang Rp 0,00", () => {
    const coa2026Only: VhpGlAccount[] = [
      { fiscalYear: 2026, fibukonto: "11000010", accountName: "Cash On Hand", fsType: 1, deptNo: 0, openingBalance: 100_000, actualMonths: mkMonths({ 10: 300_000, 11: 420_000 }) },
      { fiscalYear: 2026, fibukonto: "21000010", accountName: "Trade Payable", fsType: 4, deptNo: 0, openingBalance: -40_000, actualMonths: mkMonths({ 10: -100_000, 11: -120_000 }) },
      { fiscalYear: 2026, fibukonto: "31000010", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -60_000, actualMonths: mkMonths({ 10: -200_000, 11: -300_000 }) },
      { fiscalYear: 2026, fibukonto: "41011001", accountName: "Room Revenue", fsType: 7, deptNo: 11, openingBalance: 0, actualMonths: mkMonths({ 10: -100_000, 11: -120_000 }) },
    ];

    // S1: 2027-01-01 dengan accountingCloseDate = 2026-11-30, mutasi Des 2026 + 1 Jan 2027
    const movsS1: VhpGlMovement[] = [
      { entryDate: "2026-12-15", periodMonth: "2026-12", jtype: 1, fibukonto: "11000010", debit: 120_000, credit: 0 },
      { entryDate: "2026-12-15", periodMonth: "2026-12", jtype: 1, fibukonto: "41011001", debit: 0, credit: 120_000 },
      { entryDate: "2027-01-01", periodMonth: "2027-01", jtype: 1, fibukonto: "11000010", debit: 50_000, credit: 0 },
      { entryDate: "2027-01-01", periodMonth: "2027-01", jtype: 1, fibukonto: "41011001", debit: 0, credit: 50_000 },
    ];
    const resS1 = buildMarkedVhpBodyHtml(
      makeRolloverInput({
        startDate: "2027-01-01",
        endDate: "2027-01-01",
        accountingCloseDate: "2026-11-30",
        glAccounts: coa2026Only,
        glMovements: movsS1,
      }),
    );
    // Cash On Hand tampil sebagai Current Assets (fsType=1), total aset: open 300k+120k=420k, end +50k=470k, imbang 0.00
    expect(resS1.bodyHtml).toContain("Cash On Hand");
    expect(resS1.stats.periodMode).toBe("open");
    expect(resS1.stats.totAssetsOpen).toBe(420_000);
    expect(resS1.stats.totAssetsEnd).toBe(470_000);
    expect(resS1.stats.bsOpenDiff).toBe(0);
    expect(resS1.stats.bsMovDiff).toBe(0);
    expect(resS1.stats.bsEndDiff).toBe(0);
    expect(resS1.stats.tbOpenDiff).toBe(0);
    expect(resS1.stats.tbEndDiff).toBe(0);
    expect(resS1.bodyHtml).toContain("BALANCED (Rp 0.00)");

    // S2: 2027-01-05 sebelum Close Year, namun Des 2026 sudah Close Month (accountingCloseDate = 2026-12-31)
    const movsS2: VhpGlMovement[] = [
      { entryDate: "2027-01-03", periodMonth: "2027-01", jtype: 1, fibukonto: "11000010", debit: 80_000, credit: 0 },
      { entryDate: "2027-01-03", periodMonth: "2027-01", jtype: 1, fibukonto: "41011001", debit: 0, credit: 80_000 },
    ];
    const resS2 = buildMarkedVhpBodyHtml(
      makeRolloverInput({
        startDate: "2027-01-01",
        endDate: "2027-01-05",
        accountingCloseDate: "2026-12-31",
        glAccounts: coa2026Only,
        glMovements: movsS2,
      }),
    );
    // Opening Jan 2027 = 2026.actualMonths[11] (420k) + Jan mov (80k) = 500,000.00, seimbang 0.00
    expect(resS2.stats.totAssetsOpen).toBe(420_000);
    expect(resS2.stats.totAssetsEnd).toBe(500_000);
    expect(resS2.stats.bsOpenDiff).toBe(0);
    expect(resS2.stats.bsMovDiff).toBe(0);
    expect(resS2.stats.bsEndDiff).toBe(0);
    expect(resS2.stats.tbEndDiff).toBe(0);
    expect(resS2.bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("render-html S3 (pasca Close Year): fallback konsisten 2026.actualMonths[11] <-> 2027.openingBalance menjaga Neraca R183 imbang Rp 0,00 walau 2026 belum memuat Des", () => {
    // Simulasi: baris 2026 masih versi pra-tutup Des (actualMonths[11] = 0), sementara 2027 pasca Close Year
    // sudah memiliki openingBalance (last-yr[11]) yang imbang sempurna.
    const coaS3: VhpGlAccount[] = [
      { fiscalYear: 2026, fibukonto: "11000010", accountName: "Cash On Hand", fsType: 1, deptNo: 0, openingBalance: 100_000, actualMonths: mkMonths({ 10: 300_000 }) },
      { fiscalYear: 2026, fibukonto: "21000010", accountName: "Trade Payable", fsType: 4, deptNo: 0, openingBalance: -40_000, actualMonths: mkMonths({ 10: -100_000 }) },
      { fiscalYear: 2026, fibukonto: "31000010", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -60_000, actualMonths: mkMonths({ 10: -200_000 }) },
      { fiscalYear: 2027, fibukonto: "11000010", accountName: "Cash On Hand", fsType: 1, deptNo: 0, openingBalance: 450_000, actualMonths: mkMonths({}) },
      { fiscalYear: 2027, fibukonto: "21000010", accountName: "Trade Payable", fsType: 4, deptNo: 0, openingBalance: -150_000, actualMonths: mkMonths({}) },
      { fiscalYear: 2027, fibukonto: "31000010", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -300_000, actualMonths: mkMonths({}) },
      { fiscalYear: 2027, fibukonto: "41011001", accountName: "Room Revenue", fsType: 7, deptNo: 11, openingBalance: 0, actualMonths: mkMonths({}) },
    ];
    const movsS3: VhpGlMovement[] = [
      { entryDate: "2027-01-08", periodMonth: "2027-01", jtype: 1, fibukonto: "11000010", debit: 60_000, credit: 0 },
      { entryDate: "2027-01-08", periodMonth: "2027-01", jtype: 1, fibukonto: "41011001", debit: 0, credit: 60_000 },
    ];

    const resS3 = buildMarkedVhpBodyHtml(
      makeRolloverInput({
        startDate: "2027-01-01",
        endDate: "2027-01-10",
        businessDate: "2027-01-10",
        accountingCloseDate: "2026-12-31",
        glAccounts: coaS3,
        glMovements: movsS3,
      }),
    );

    // Total Aset = 2027.openingBalance (450k) + mutasi Jan (60k) = 510,000.00, Neraca imbang Rp 0,00!
    expect(resS3.stats.totAssetsOpen).toBe(450_000);
    expect(resS3.stats.totAssetsEnd).toBe(510_000);
    expect(resS3.stats.bsOpenDiff).toBe(0);
    expect(resS3.stats.bsMovDiff).toBe(0);
    expect(resS3.stats.bsEndDiff).toBe(0);
    expect(resS3.stats.tbOpenDiff).toBe(0);
    expect(resS3.stats.tbEndDiff).toBe(0);
    expect(resS3.bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("render-html R183 isPartialClosedWithDailyMov (sub-bulan pada bulan tutup buku): mencetak baris Opening Unclosed P&L dan label Period Net Profit sehingga seluruh baris R183 imbang 100%", () => {
    const coa: VhpGlAccount[] = [
      { fiscalYear: 2026, fibukonto: "11000010", accountName: "Cash On Hand", fsType: 1, deptNo: 0, openingBalance: 100_000, actualMonths: mkMonths({ 10: 300_000, 11: 500_000 }) },
      { fiscalYear: 2026, fibukonto: "21000010", accountName: "Trade Payable", fsType: 4, deptNo: 0, openingBalance: -40_000, actualMonths: mkMonths({ 10: -100_000, 11: -100_000 }) },
      { fiscalYear: 2026, fibukonto: "31000010", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -60_000, actualMonths: mkMonths({ 10: -200_000, 11: -400_000 }) },
      { fiscalYear: 2026, fibukonto: "41011001", accountName: "Room Revenue", fsType: 7, deptNo: 11, openingBalance: 0, actualMonths: mkMonths({ 10: -100_000, 11: -200_000 }) },
    ];
    // Mutasi harian Des 2026: tgl 5 (pra-periode) = +75.000, tgl 12 (dalam periode 10..20 Des) = +125.000
    const movs: VhpGlMovement[] = [
      { entryDate: "2026-12-05", periodMonth: "2026-12", jtype: 1, fibukonto: "11000010", debit: 75_000, credit: 0 },
      { entryDate: "2026-12-05", periodMonth: "2026-12", jtype: 1, fibukonto: "41011001", debit: 0, credit: 75_000 },
      { entryDate: "2026-12-12", periodMonth: "2026-12", jtype: 1, fibukonto: "11000010", debit: 125_000, credit: 0 },
      { entryDate: "2026-12-12", periodMonth: "2026-12", jtype: 1, fibukonto: "41011001", debit: 0, credit: 125_000 },
    ];

    const res = buildMarkedVhpBodyHtml(
      makeRolloverInput({
        startDate: "2026-12-10",
        endDate: "2026-12-20",
        comparisonStartDate: "2026-11-10",
        comparisonEndDate: "2026-11-20",
        comparisonLabel: "10/11/26 - 20/11/26",
        businessDate: "2027-01-05",
        accountingCloseDate: "2026-12-31",
        glAccounts: coa,
        glMovements: movs,
      }),
    );

    expect(res.stats.periodMode).toBe("closed");
    expect(res.stats.totAssetsOpen).toBe(375_000);
    expect(res.stats.totAssetsEnd).toBe(500_000);
    expect(res.stats.bsOpenDiff).toBe(0);
    expect(res.stats.bsMovDiff).toBe(0);
    expect(res.stats.bsEndDiff).toBe(0);
    expect(res.bodyHtml).toContain("Opening Unclosed P&amp;L (After 30/11/26 Before 10/12/26)");
    expect(res.bodyHtml).toContain("75,000.00");
    expect(res.bodyHtml).toContain("Period Net Profit / (Loss) (10/12/26 - 20/12/26)");
    expect(res.bodyHtml).not.toContain("Rolled into Closed Equity");
    expect(res.bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("loadMarkedVhpReportInput R025 lintas tahun (2026-12-28..2027-01-03): fallback YTD hanya menghitung baris rf=25 >= yearStart tanpa mencemari YTD 2027 dengan Des 2026", async () => {
    queryRawMock.mockReset();

    queryRawMock.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ? ");
      if (sql.includes("FROM public.vhp_report_master_snapshot")) {
        return [{ business_date: "2027-01-04", accounting_close_date: "2026-11-30", hotel_info: {}, htparams: {}, gl_departments: [], gl_fstypes: [], stores: [], suppliers: [], fixed_assets: [], open_bills: [], resplan_12m: [], h_rezept_count: 0, inventory_articles_count: 0 }];
      }
      if (sql.includes("FROM public.vhp_report_daily_archive")) {
        return [
          {
            report_date: "2026-12-30",
            nitehist_reports: {
              "25": [
                "##end-header",
                "TAMU DESEMBER             AGODA                     101  2 29/12/26 31/12/26 INA FIT-TA       1,200,000.00 1,200,000 IDR 79001 1",
                "TAMU KHUSUS DES           WALKIN                    102  3 29/12/26 31/12/26 INA WALK-IN      2,000,000.00 2,000,000 IDR 79002 1",
              ],
            },
            out_of_order: [],
            resplan_rows: [],
          },
          {
            report_date: "2027-01-02",
            nitehist_reports: {
              "25": [
                "##end-header",
                "TAMU JANUARI              AGODA                     103  4 01/01/27 03/01/27 INA FIT-TA       1,500,000.00 1,500,000 IDR 80001 1",
              ],
            },
            out_of_order: [],
            resplan_rows: [],
          },
        ];
      }
      return [];
    });

    const loaded = await loadMarkedVhpReportInput(
      "11111111-2222-4333-8444-555555555555",
      "2026-12-28",
      "2027-01-03",
    );

    const fitTa = loaded.segmentSummary.find((s) => s.segmentName === "FIT-TA");
    const walkIn = loaded.segmentSummary.find((s) => s.segmentName === "WALK-IN");
    expect(fitTa).toEqual({
      segmentName: "FIT-TA",
      periodRooms: 2,
      periodPax: 6,
      periodLodging: 2_700_000,
      ytdRooms: 1,
      ytdPax: 4,
      ytdLodging: 1_500_000,
    });
    // WALK-IN hanya muncul di Des 2026 -> kolom YTD 2027 WAJIB 0 (tidak menyalin periodRooms/periodLodging Des 2026!)
    expect(walkIn).toEqual({
      segmentName: "WALK-IN",
      periodRooms: 1,
      periodPax: 3,
      periodLodging: 2_000_000,
      ytdRooms: 0,
      ytdPax: 0,
      ytdLodging: 0,
    });
  });
});
