import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

vi.mock("server-only", () => ({}));

import {
  buildBodyFooterTemplate,
  extractRidPageMapFromPdf,
  renderMarkedVhpPdf,
} from "./build-pdf";
import { LLCHART_COLORS, svgBarChart, svgGroupedBarChart, svgPieChart } from "./charts";
import {
  cleanNiteHistToHtml,
  escHtml,
  extractNonEmptyCancelBlocks,
  fmtInt,
  fmtNum,
  fmtPct,
  parseAllRf24,
  parseAllRf25,
  parseAllRf54,
  parseAllRf56,
  parseAllRf58,
} from "./parsers";
import {
  buildMarkedVhpBodyHtml,
  buildMarkedVhpIndexHtml,
  formatPeriodShort,
  MARKED_RIDS,
} from "./render-html";
import type { MarkedVhpReportInput, VhpGlAccount, VhpGlMovement } from "./types";
import { VHP_LOGO_DATA_URI } from "./vhp-logo";

function makeBalancedAccounts(): VhpGlAccount[] {
  // Saldo actual[0..9] (Jan..Okt) selalu imbang sum(fs 1..6) === 0.00 per bulan.
  const mk = (vals: Record<number, number>): number[] => {
    const arr = Array.from({ length: 12 }, () => 0);
    for (const [k, v] of Object.entries(vals)) {
      arr[Number(k)] = v;
    }
    return arr;
  };
  return [
    { fibukonto: "11000010", accountName: "Cash On Hand", fsType: 1, deptNo: 0, actualMonths: mk({ 0: 100_000, 8: 250_000, 9: 300_000 }) },
    { fibukonto: "12000010", accountName: "A/R City Ledger", fsType: 1, deptNo: 0, actualMonths: mk({ 0: 50_000, 8: 100_000, 9: 150_000 }) },
    { fibukonto: "13000010", accountName: "Food Inventory", fsType: 1, deptNo: 0, actualMonths: mk({ 0: 40_000, 8: 60_000, 9: 50_000 }) },
    { fibukonto: "13800010", accountName: "Prepaid Insurance", fsType: 1, deptNo: 0, actualMonths: mk({ 0: 10_000, 8: 20_000, 9: 20_000 }) },
    { fibukonto: "15000010", accountName: "Building & Equipment", fsType: 2, deptNo: 0, actualMonths: mk({ 0: 800_000, 8: 770_000, 9: 780_000 }) },
    { fibukonto: "21000010", accountName: "Trade Accounts Payable", fsType: 4, deptNo: 0, actualMonths: mk({ 0: -400_000, 8: -450_000, 9: -500_000 }) },
    { fibukonto: "31000010", accountName: "Share Capital & Retained Earnings", fsType: 6, deptNo: 0, actualMonths: mk({ 0: -600_000, 8: -750_000, 9: -800_000 }) },
    { fibukonto: "41011001", accountName: "Room Revenue", fsType: 7, deptNo: 11, actualMonths: mk({ 0: -120_000, 8: -180_000, 9: -210_000 }) },
    { fibukonto: "41021001", accountName: "D'Bistro Food Revenue", fsType: 7, deptNo: 21, actualMonths: mk({ 0: -80_000, 8: -90_000, 9: -110_000 }) },
    { fibukonto: "51021001", accountName: "F&B Cost of Food", fsType: 8, deptNo: 21, actualMonths: mk({ 0: 30_000, 8: 35_000, 9: 40_000 }) },
    { fibukonto: "61011001", accountName: "FO Payroll & Expense", fsType: 9, deptNo: 11, actualMonths: mk({ 0: 45_000, 8: 55_000, 9: 60_000 }) },
    { fibukonto: "61065001", accountName: "A&G Expense", fsType: 9, deptNo: 65, actualMonths: mk({ 0: 25_000, 8: 30_000, 9: 35_000 }) },
    { fibukonto: "81000010", accountName: "Depreciation Expense", fsType: 10, deptNo: 0, actualMonths: mk({ 0: 10_000, 8: 10_000, 9: 10_000 }) },
  ];
}

function makeBalancedMovements(): VhpGlMovement[] {
  // Mutasi seimbang (debit === credit per tanggal):
  // - Nov 2026: Cash +180_000, A/P -40_000, Room Rev -200_000 (credit), F&B Cost +35_000, FO Exp +25_000 => Net Profit Nov = +140_000
  // - Dec 1-8 2026: Cash +70_000, A/R +20_000, Room Rev -120_000 (credit), A&G Exp +30_000 => Net Profit Dec 1-8 = +90_000
  return [
    { entryDate: "2026-11-10", periodMonth: "2026-11", jtype: 1, fibukonto: "11000010", debit: 200_000, credit: 0 },
    { entryDate: "2026-11-10", periodMonth: "2026-11", jtype: 1, fibukonto: "41011001", debit: 0, credit: 200_000 },
    { entryDate: "2026-11-20", periodMonth: "2026-11", jtype: 5, fibukonto: "51021001", debit: 35_000, credit: 0 },
    { entryDate: "2026-11-20", periodMonth: "2026-11", jtype: 5, fibukonto: "61011001", debit: 25_000, credit: 0 },
    { entryDate: "2026-11-20", periodMonth: "2026-11", jtype: 5, fibukonto: "11000010", debit: 0, credit: 20_000 },
    { entryDate: "2026-11-20", periodMonth: "2026-11", jtype: 5, fibukonto: "21000010", debit: 0, credit: 40_000 },
    // Dec 1-8 2026
    { entryDate: "2026-12-03", periodMonth: "2026-12", jtype: 1, fibukonto: "11000010", debit: 100_000, credit: 0 },
    { entryDate: "2026-12-03", periodMonth: "2026-12", jtype: 1, fibukonto: "12000010", debit: 20_000, credit: 0 },
    { entryDate: "2026-12-03", periodMonth: "2026-12", jtype: 1, fibukonto: "41011001", debit: 0, credit: 120_000 },
    { entryDate: "2026-12-06", periodMonth: "2026-12", jtype: 5, fibukonto: "61065001", debit: 30_000, credit: 0 },
    { entryDate: "2026-12-06", periodMonth: "2026-12", jtype: 5, fibukonto: "11000010", debit: 0, credit: 30_000 },
  ];
}

function makeBaseInput(overrides: Partial<MarkedVhpReportInput> = {}): MarkedVhpReportInput {
  return {
    startDate: "2026-12-01",
    endDate: "2026-12-08",
    comparisonStartDate: "2026-11-01",
    comparisonEndDate: "2026-11-08",
    comparisonLabel: "01/11/26 - 08/11/26",
    printedAtWib: "09/12/26 10:51 WIB",
    businessDate: "2026-12-09",
    accountingCloseDate: "2026-10-31",
    hotelInfo: {
      htlName: "SANGHYANG INDAH SPA RESORT",
      htlCity: "Serang",
      htlAdr: "Jl. Raya Sirih Km. 128 Anyer",
      htlTel: "+62254600888",
      licNr: "1316",
    },
    htparams: {
      "221": { fdate: "2026-11-30" },
      "224": { fdate: "2026-11-30" },
      "597": { fdate: "2026-10-31" },
    },
    glDepartments: [
      { nr: 0, bezeich: "General / Non-Op" },
      { nr: 11, bezeich: "Front Office" },
      { nr: 21, bezeich: "D'Bistro" },
      { nr: 40, bezeich: "Housekeeping" },
      { nr: 65, bezeich: "Administration & General" },
    ],
    glFsTypes: [
      { nr: 1, bezeich: "Current Assets" },
      { nr: 2, bezeich: "Fixed Assets" },
      { nr: 4, bezeich: "Current Liabilities" },
      { nr: 6, bezeich: "Capital" },
      { nr: 7, bezeich: "Revenue" },
      { nr: 8, bezeich: "Cost" },
      { nr: 9, bezeich: "Expenses" },
      { nr: 10, bezeich: "Non Operating Exp / Income" },
    ],
    glAccounts: makeBalancedAccounts(),
    glMovements: makeBalancedMovements(),
    glVouchers: [
      { jnr: 9001, entryDate: "2026-12-06", jtype: 5, refno: "GC-001", description: "Petty Cash Expense", debit: 30_000, credit: 30_000 },
    ],
    pnlCurrentRows: [
      { fibukonto: "41011001", accountName: "Room Revenue", deptNo: 11, fsType: 7, amount: 120_000 },
      { fibukonto: "61065001", accountName: "A&G Expense", deptNo: 65, fsType: 9, amount: 30_000 },
    ],
    pnlComparisonRows: [
      { fibukonto: "41011001", accountName: "Room Revenue", deptNo: 11, fsType: 7, amount: 95_000 },
      { fibukonto: "61065001", accountName: "A&G Expense", deptNo: 65, fsType: 9, amount: 28_000 },
    ],
    pnlYtdRows: [
      { fibukonto: "41011001", accountName: "Room Revenue", deptNo: 11, fsType: 7, amount: 1_500_000 },
      { fibukonto: "51021001", accountName: "F&B Cost of Food", deptNo: 21, fsType: 8, amount: 250_000 },
      { fibukonto: "61065001", accountName: "A&G Expense", deptNo: 65, fsType: 9, amount: 400_000 },
    ],
    pnlMonthStatuses: [
      { periodMonth: "2026-10", status: "closed_gl", hasCloseMonth: true },
      { periodMonth: "2026-11", status: "gl_with_inv", hasOutToGl: true, hasJvInv: true },
      { periodMonth: "2026-12", status: "live_provisional" },
    ],
    dailyArchives: [
      {
        reportDate: "2026-12-08",
        nitehistReports: {
          "20": ["80,56", "##header", "Bill Outstanding 08/12/26 Page ##page", "##end-header", "101  79,001  Tamu A  100,000.00", "##end-of-file"],
          "24": [
            "83,59",
            "##header",
            "ROOM RECAPITULATION - 08/12/26",
            "##end-header",
            "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
            " ",
            "SANGHYANG DELUXE        40        10                 1                27      2",
            "SANGHYANG SUITE         21         5                                  15      1",
            "-----------------------------------------------------------------------------------",
            "T O T A L               61        15                 1                42      3",
            "% Percentage        100.00     24.59     0.00     1.64    0.00     68.85   4.92",
            "Occupied                15     24.59 %     30          Walk In           3 Rooms",
            "Day Use                                                Reserved         12 Rooms",
            "Compliment               1      1.64 %      1          No SHow           0 Rooms",
            "##end-of-file",
          ],
          "25": [
            "121,56",
            "##header",
            "Room Revenue Breakdown 08/12/26",
            "##end-header",
            "BUDI SANTOSO              AGODA                     101  2 07/12/26 09/12/26 INA FIT-TA       1,200,000.00 1,200,000 IDR 79001 1",
            "MANAGEMENT COMP           SANGHYANG                 102  1 08/12/26 09/12/26 INA COMPLIMENT           0.00         0 IDR 79002 1",
            "##end-of-file",
          ],
          "52": ["80,56", "##header", "Cashier Cancel", "##end-header", "***** No Bookings found *****", "##end-of-file"],
          "53": ["80,56", "##header", "Payment Journal", "##end-header", "CASH   1,200,000.00", "##end-of-file"],
          "54": [
            "80,56",
            "##header",
            "Journal of Posted Calls",
            "##end-header",
            "118    78,972   120    1 Local Call - 88000000008        700.00 14:00 **",
            "118    78,972   120   -1 Local Call/CORRECTION          -700.00 14:05 26",
            "##end-of-file",
          ],
          "56": [
            "80,56",
            "##header",
            "Cash Report by System User",
            "##end-header",
            "##en+KASIR 01##en-",
            " 0  101  79,001  900   1  CASH / IDR                   -1,200,000.00 09:30 12",
            "##end-of-file",
          ],
          "58": [
            "80,56",
            "##header",
            "Transferred Deposits",
            "##end-header",
            "Total Opened Paid Hotel Guest Deposit: 15,000,000.00",
            "101  79,001  BUDI SANTOSO             BUDI SANTOSO           -500,000.00",
            "##end-of-file",
          ],
          "70": ["80,56", "##header", "Debitor Balances", "##end-header", "Resident Guests 1,200,000.00", "##end-of-file"],
          "74": ["80,56", "##header", "Over Credit Limit", "##end-header", "***** No Bookings found *****", "##end-of-file"],
          "85": ["80,56", "##header", "FO Turnover", "##end-header", "Rooms  120,000.00", "##end-of-file"],
          "11": ["80,56", "##header", "POS Cancel", "##end-header", "***** No Bookings found *****", "##end-of-file"],
        },
        outOfOrder: [{ zinr: "205", gespstart: "2026-12-01", gespende: "2026-12-10", gespgrund: "AC Service", betriebsnr: 0 }],
      },
    ],
    foOutlets: [
      { deptNo: 0, name: "Front Office Rooms", currentGross: 120_000, comparisonGross: 95_000 },
      { deptNo: 21, name: "D'Bistro", currentGross: 45_000, comparisonGross: 40_000 },
    ],
    posByDept: [
      { deptNo: 21, department: "D'Bistro", rows: 50, qty: 80, sales: 45_000 },
      { deptNo: 11, department: "Banquet", rows: 5, qty: 20, sales: 15_000 },
    ],
    posDaily: [{ txDate: "2026-12-08", rows: 55, qty: 100, sales: 60_000 }],
    posComp: [{ txDate: "2026-12-08", department: "D'Bistro", billNo: "1001", description: "Welcome Drink", qty: 2, amount: 0 }],
    posSummary: { totalRows: 55, totalQty: 100, salesAmount: 60_000, cancellationRows: 0 },
    receivingBySupplier: [{ supplierName: "CV Sumber Segar", rows: 3, totalValue: 25_000 }],
    receivingByGroup: [{ mainGroup: "FOOD", rows: 3, totalValue: 25_000 }],
    receivingItems: [
      {
        receiveDate: "2026-12-02",
        storeNo: "01",
        artNo: "110001",
        description: "Ikan Kakap Segar",
        qty: 5,
        unitPrice: 2_000,
        qtyIsPhysical: true,
        value: 10_000,
        docNo: "RCV-01",
        supplierName: "CV Sumber Segar",
        operatorId: "INV",
      },
      {
        receiveDate: "2026-12-05",
        storeNo: "01",
        artNo: "110001",
        description: "Ikan Kakap Segar",
        qty: 5,
        unitPrice: 3_000,
        qtyIsPhysical: true,
        value: 15_000,
        docNo: "RCV-02",
        supplierName: "CV Sumber Segar",
        operatorId: "INV",
      },
    ],
    receivingFixedAssets: [],
    receivingTotalDebit: 25_000,
    receivingLineCount: 2,
    stores: [{ storeNo: 1, name: "Main Food Store" }],
    suppliers: [{ supplierNo: 10, name: "CV Sumber Segar", address: "Anyer", phone: "0254-111" }],
    openBills: [{ rechnr: 79001, zinr: "101", name: "BUDI SANTOSO", datum: "2026-12-08", saldo: 1_200_000, resnr: 501 }],
    resplan12m: [
      { datum: "2027-01-01", anzzim: [12, 3] },
      { datum: "2027-01-02", anzzim: 10 },
      { datum: "2027-02-01", anzzim: 8 },
    ],
    hRezeptCount: 2267,
    inventoryArticlesCount: 1540,
    segmentSummary: [
      { segmentCode: 1, segmentName: "FIT-TA", periodRooms: 10, periodPax: 20, periodLodging: 120_000, ytdRooms: 120, ytdPax: 240, ytdLodging: 1_500_000 },
    ],
    ...overrides,
  };
}

describe("vhp-logo & parsers", () => {
  it("embeds the authentic VHP logo as a non-empty JPEG data URI", () => {
    expect(VHP_LOGO_DATA_URI.startsWith("data:image/jpeg;base64,/9j/")).toBe(true);
    expect(VHP_LOGO_DATA_URI.length).toBeGreaterThan(2000);
  });

  it("never emits -0.00, -0, or NaN in fmtNum / fmtInt / fmtPct", () => {
    expect(fmtNum(-0.0001)).toBe("0.00");
    expect(fmtNum(-0.004, 2)).toBe("0.00");
    expect(fmtNum(-0.4, 0)).toBe("0");
    expect(fmtNum(-0)).toBe("0.00");
    expect(fmtNum(Number.NaN)).toBe("0.00");
    expect(fmtNum(Number.POSITIVE_INFINITY)).toBe("0.00");
    expect(fmtInt(-0.2)).toBe("0");
    expect(fmtInt("invalid")).toBe("0");
    expect(fmtPct(-0.001)).toBe("0.00%");
    expect(fmtPct(Number.NaN)).toBe("0.00%");
    expect(escHtml('<a href="x">&\'</a>')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  });

  it("cleans NiteHist printer control tokens and restores bold safely", () => {
    const html = cleanNiteHistToHtml([
      "121,56",
      "##header",
      "Page: ##page",
      "##end-header",
      "##en+<Total> & Net##en-",
      "##formfeed",
      "Page: ##page",
      "##end-of-file",
    ]);
    expect(html).not.toContain("121,56");
    expect(html).not.toContain("##header");
    expect(html).not.toContain("##end-header");
    expect(html).not.toContain("##end-of-file");
    expect(html).not.toContain("##page");
    expect(html).toContain("Page:    1");
    expect(html).toContain("Page:    2");
    expect(html).toContain("<strong>&lt;Total&gt; &amp; Net</strong>");
    expect(html).toContain("─".repeat(20));
  });

  it("parseAllRf24 stops parsing categories at T O T A L and extracts room totals", () => {
    const daily = parseAllRf24({
      "2026-12-08": [
        "83,59",
        "##header",
        "ROOM RECAPITULATION - 08/12/26",
        "##end-header",
        "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
        " ",
        "KRAKATAU VILLA           6                                             4      2",
        "SANGHYANG DELUXE        34        10        1        1                22       ",
        "-----------------------------------------------------------------------------------",
        "T O T A L               40        10        1        1                26      2",
        "% Percentage        100.00     25.00      2.50    2.50    0.00     65.00   5.00",
        "Occupied                10     25.00 %     18          Walk In           2 Rooms",
        "Day Use                  1      2.50 %      2          Reserved          8 Rooms",
        "Compliment               1      2.50 %      1          No SHow           1 Rooms",
        "Out-of-order             2      5.00 %",
        "##end-of-file",
      ],
    });
    expect(daily).toHaveLength(1);
    expect(daily[0].saleable).toBe(40);
    expect(daily[0].occupied).toBe(10);
    expect(daily[0].dayuse).toBe(1);
    expect(daily[0].compl).toBe(1);
    expect(daily[0].vacant).toBe(26);
    expect(daily[0].ooo).toBe(2);
    expect(daily[0].walkin).toBe(2);
    expect(daily[0].reserved).toBe(8);
    expect(daily[0].noshow).toBe(1);
    expect(Object.keys(daily[0].byCat)).toEqual(["KRAKATAU VILLA", "SANGHYANG DELUXE"]);
  });

  it("parses rf=25, rf=54, rf=56, rf=58, and non-empty cancel blocks", () => {
    const rf25 = parseAllRf25({
      "2026-12-08": [
        "##end-header",
        "BUDI SANTOSO              AGODA                     101  2 07/12/26 09/12/26 INA FIT-TA       1,200,000.00 1,200,000 IDR 79001 1",
      ],
    });
    expect(rf25).toHaveLength(1);
    expect(rf25[0].guest).toBe("BUDI SANTOSO");
    expect(rf25[0].rateLocal).toBe(1_200_000);
    expect(rf25[0].billNo).toBe(79001);

    const rf54 = parseAllRf54({
      "2026-12-02": [
        "##end-header",
        "118    78,972   120    1 Local Call - 88000000008        700.00 14:00 **",
        "118    78,972   120   -1 Local Call/CORRECTION        -1,400.00 07:57 26",
      ],
    });
    expect(rf54).toHaveLength(2);
    expect(rf54[0].amount).toBe(700);
    expect(rf54[1].amount).toBe(-1400);

    const rf56 = parseAllRf56({
      "2026-12-08": [
        "##end-header",
        "##en+KASIR 01##en-",
        " 0  101  79,001  900   1  CASH / IDR                   -1,200,000.00 09:30 12",
      ],
    });
    expect(rf56).toHaveLength(1);
    expect(rf56[0].user).toBe("KASIR 01");
    expect(rf56[0].amount).toBe(-1_200_000);

    const rf58 = parseAllRf58({
      "2026-12-08": [
        "##end-header",
        "Total Opened Paid Hotel Guest Deposit: 16,450,000.00",
        "101  79,001  BUDI SANTOSO             BUDI SANTOSO           -500,000.00",
      ],
    });
    expect(rf58.lastOpenDeposit).toBe(16_450_000);
    expect(rf58.rows).toHaveLength(1);
    expect(rf58.rows[0].amount).toBe(-500_000);

    const cancels = extractNonEmptyCancelBlocks({
      "2026-12-07": ["##end-header", "***** No Bookings found *****"],
      "2026-12-08": ["##end-header", "101  79,001  Cancel Item  -50,000.00"],
    });
    expect(cancels).toHaveLength(1);
    expect(cancels[0].date).toBe("2026-12-08");
  });

  it("renders Combit LLCHART SVGs cleanly without NaN", () => {
    expect(LLCHART_COLORS).toHaveLength(12);
    const bar = svgBarChart("Test Bar", [["A", 100], ["B", 200]], { unitLabel: "IDR" });
    const grp = svgGroupedBarChart("Test Group", ["Rev"], [{ name: "S1", values: [500], color: "#4D88FF" }]);
    const pie = svgPieChart("Test Pie", [["X", 60], ["Y", 40]]);
    for (const svg of [bar, grp, pie]) {
      expect(svg).toContain("#E0E0E0");
      expect(svg).not.toContain("NaN");
    }
    expect(svgBarChart("Empty", [])).toBe("");
    expect(svgPieChart("Zero", [["X", 0]])).toBe("");
  });
});

describe("Marked VHP HTML & Index renderer (99 RIDs, custom period, 3-case Balance Sheet)", () => {
  it("registers and renders all 99 MARKED_RIDS with outline h6 markers, dynamic headers, zero -0.00, zero NaN, and zero AI names", () => {
    expect(MARKED_RIDS).toHaveLength(99);
    expect(new Set(MARKED_RIDS).size).toBe(99);

    const input = makeBaseInput();
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.registeredRids).toBe(99);

    const fakePageMap: Record<string, number> = {};
    MARKED_RIDS.forEach((rid, idx) => {
      fakePageMap[rid] = idx + 1;
      expect(bodyHtml).toContain(`<h6 class="rid-h">[[${rid}]]</h6>`);
      expect(bodyHtml).toContain(`data-rid="${rid}"`);
    });

    const indexHtml = buildMarkedVhpIndexHtml(fakePageMap, 99, {
      startDate: input.startDate,
      endDate: input.endDate,
      comparisonLabel: input.comparisonLabel,
      printedAtWib: input.printedAtWib,
      hotelName: "SANGHYANG INDAH SPA RESORT",
      licNr: "1316",
    });

    for (const rid of MARKED_RIDS) {
      expect(indexHtml).toContain(`data-rid="${rid}"`);
    }
    expect(indexHtml).toContain("idx-roman\">I</div>");
    expect(indexHtml).toContain("idx-roman\">V</div>");

    // Tidak boleh ada -0.00, NaN, hardcoded Nov 2026 / 2025 Last Year, atau nama mesin AI
    for (const html of [bodyHtml, indexHtml]) {
      expect(html).not.toMatch(/-0\.00\b/);
      expect(html).not.toMatch(/\bNaN\b/);
      expect(html).not.toContain("Nov 2026");
      expect(html).not.toContain("November 2026");
      expect(html).not.toContain("01/11/26 - 30/11/26");
      expect(html).not.toContain("2025");
      expect(html).not.toMatch(/gemini|claude|openai|chatgpt|anthropic/i);
    }

    // Header P&L kustom tanpa kolom 2025 Last Year
    expect(bodyHtml).toContain("Periode Pilihan (01/12/26 - 08/12/26)");
    expect(bodyHtml).toContain("Pembanding (01/11/26 - 08/11/26)");
    expect(bodyHtml).toContain("Selisih (Rp)");
    expect(bodyHtml).toContain("YTD s.d. 08/12/26");
    expect(formatPeriodShort("2026-12-01", "2026-12-08")).toBe("01/12/26 - 08/12/26");
    expect(buildBodyFooterTemplate("SANGHYANG", "01/12/26 - 08/12/26")).toContain(
      "Marked VHP Pro Reports (Period: 01/12/26 - 08/12/26)",
    );
  });

  it("balances Balance Sheet (R183) and Trial Balance (R181) to exact 0.00 for a CLOSED month (Oct 2026)", () => {
    const input = makeBaseInput({
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      comparisonStartDate: "2026-09-01",
      comparisonEndDate: "2026-09-30",
      comparisonLabel: "01/09/26 - 30/09/26",
      accountingCloseDate: "2026-10-31",
    });
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.periodMode).toBe("closed");
    expect(stats.openingUnclosedPnl).toBe(0);
    expect(stats.periodUnclosedPnl).toBe(0);
    expect(stats.endingUnclosedPnl).toBe(0);
    expect(stats.totAssetsOpen).toBe(1_200_000);
    expect(stats.totAssetsEnd).toBe(1_300_000);
    expect(stats.bsOpenDiff).toBe(0);
    expect(stats.bsMovDiff).toBe(0);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbOpenDiff).toBe(0);
    expect(stats.tbMovDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
    expect(bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("balances Balance Sheet (R183) to exact 0.00 for a CLOSED January (opening = 0)", () => {
    const input = makeBaseInput({
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      comparisonStartDate: "2026-01-01",
      comparisonEndDate: "2026-01-31",
      comparisonLabel: "01/01/26 - 31/01/26",
      accountingCloseDate: "2026-10-31",
    });
    const { stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.periodMode).toBe("closed");
    expect(stats.totAssetsOpen).toBe(0);
    expect(stats.totAssetsEnd).toBe(1_000_000);
    expect(stats.bsOpenDiff).toBe(0);
    expect(stats.bsMovDiff).toBe(0);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
  });

  it("balances Balance Sheet (R183) to exact 0.00 for an OPEN full month (Nov 2026)", () => {
    const input = makeBaseInput({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      comparisonStartDate: "2026-10-01",
      comparisonEndDate: "2026-10-31",
      comparisonLabel: "01/10/26 - 31/10/26",
      accountingCloseDate: "2026-10-31",
    });
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.periodMode).toBe("open");
    expect(stats.openingUnclosedPnl).toBe(0);
    expect(stats.periodUnclosedPnl).toBe(140_000);
    expect(stats.endingUnclosedPnl).toBe(140_000);
    expect(stats.totAssetsOpen).toBe(1_300_000);
    expect(stats.totAssetsEnd).toBe(1_480_000);
    expect(stats.bsOpenDiff).toBe(0);
    expect(stats.bsMovDiff).toBe(0);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbOpenDiff).toBe(0);
    expect(stats.tbMovDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
    expect(bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("balances Balance Sheet (R183) to exact 0.00 for a PARTIAL second open period (Dec 1-8, 2026)", () => {
    const input = makeBaseInput({
      startDate: "2026-12-01",
      endDate: "2026-12-08",
      accountingCloseDate: "2026-10-31",
    });
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.periodMode).toBe("open");
    expect(stats.openingUnclosedPnl).toBe(140_000);
    expect(stats.periodUnclosedPnl).toBe(90_000);
    expect(stats.endingUnclosedPnl).toBe(230_000);
    expect(stats.totAssetsOpen).toBe(1_480_000);
    expect(stats.totAssetsEnd).toBe(1_570_000);
    expect(stats.bsOpenDiff).toBe(0);
    expect(stats.bsMovDiff).toBe(0);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbOpenDiff).toBe(0);
    expect(stats.tbMovDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
    expect(bodyHtml).toContain("Opening Unclosed P&amp;L");
    expect(bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("balances Balance Sheet (R183) to exact 0.00 for a CROSS-BOUNDARY YTD range (Jan 1 - Nov 30, 2026)", () => {
    const input = makeBaseInput({
      startDate: "2026-01-01",
      endDate: "2026-11-30",
      comparisonStartDate: "2026-01-01",
      comparisonEndDate: "2026-10-31",
      comparisonLabel: "01/01/26 - 31/10/26",
      accountingCloseDate: "2026-10-31",
    });
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.periodMode).toBe("cross_boundary");
    expect(stats.openingUnclosedPnl).toBe(0);
    expect(stats.periodUnclosedPnl).toBe(140_000);
    expect(stats.endingUnclosedPnl).toBe(140_000);
    expect(stats.totAssetsOpen).toBe(0);
    expect(stats.totAssetsEnd).toBe(1_480_000);
    expect(stats.bsOpenDiff).toBe(0);
    expect(stats.bsMovDiff).toBe(0);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbOpenDiff).toBe(0);
    expect(stats.tbMovDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
    expect(bodyHtml).toContain("BALANCED (Rp 0.00)");
  });

  it("handles completely empty optional sections gracefully with honest messages, 99 RIDs, and zero NaN", () => {
    const emptyInput = makeBaseInput({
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
      posSummary: {},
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
      segmentSummary: [],
    });
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(emptyInput);
    expect(stats.registeredRids).toBe(99);
    expect(stats.bsEndDiff).toBe(0);
    expect(stats.tbEndDiff).toBe(0);
    expect(bodyHtml).toContain("Belum ada data pada rentang periode 01/12/26 - 08/12/26");
    expect(bodyHtml).not.toMatch(/\bNaN\b/);
    expect(bodyHtml).not.toMatch(/-0\.00\b/);
  });

  it("deduplicates closed_gl vs gl_journal and gl_journal(jtype=3) vs stock_out in P&L rows", () => {
    const input = makeBaseInput({
      pnlCurrentRows: [
        // Bulan tertutup 2026-10: closed_gl harus menang atas gl_journal agar tidak double count
        { periodMonth: "2026-10", sourceKind: "closed_gl", fibukonto: "41011001", accountName: "Room Revenue", deptNo: 11, fsType: 7, amount: 210_000 },
        { periodMonth: "2026-10", sourceKind: "gl_journal", fibukonto: "41011001", accountName: "Room Revenue", deptNo: 11, fsType: 7, amount: 210_000 },
        // Bulan terbuka 2026-11 dengan OUT To GL (jtype=3): stock_out dan store_transfer diabaikan
        { periodMonth: "2026-11", sourceKind: "gl_journal", jtype: 3, fibukonto: "51021001", accountName: "F&B Cost", deptNo: 21, fsType: 8, amount: 35_000 },
        { periodMonth: "2026-11", sourceKind: "stock_out", fibukonto: "51021001", accountName: "F&B Cost", deptNo: 21, fsType: 8, amount: 35_000 },
        { periodMonth: "2026-11", sourceKind: "store_transfer", fibukonto: "51021001", accountName: "F&B Cost", deptNo: 21, fsType: 8, amount: 12_000 },
      ],
    });
    const { stats } = buildMarkedVhpBodyHtml(input);
    expect(stats.pnlCurrentRevenue).toBe(210_000);
    expect(stats.pnlCurrentCost).toBe(35_000);
  });
});

describe("extractRidPageMapFromPdf & 2-pass PDF pipeline", () => {
  it("extracts RID page numbers from PDF /Outlines (both explicit /Dest and /A /GoTo)", async () => {
    const doc = await PDFDocument.create();
    const p1 = doc.addPage([842, 595]);
    const p2 = doc.addPage([842, 595]);
    const ctx = doc.context;

    const item2Dict = ctx.obj({
      Title: PDFString.of("[[R183]]"),
      A: ctx.obj({
        S: PDFName.of("GoTo"),
        D: ctx.obj([p2.ref, PDFName.of("Fit")]),
      }),
    });
    const item2Ref = ctx.register(item2Dict);

    const item1Dict = ctx.obj({
      Title: PDFString.of("[[R008]]"),
      Dest: ctx.obj([p1.ref, PDFName.of("XYZ"), 0, 595, 0]),
      Next: item2Ref,
    });
    const item1Ref = ctx.register(item1Dict);

    const outlinesRef = ctx.register(
      ctx.obj({
        Type: PDFName.of("Outlines"),
        First: item1Ref,
        Last: item2Ref,
        Count: 2,
      }),
    );
    doc.catalog.set(PDFName.of("Outlines"), outlinesRef);

    const bytes = await doc.save();
    const { pageMap, totalPages } = await extractRidPageMapFromPdf(bytes);
    expect(totalPages).toBe(2);
    expect(pageMap).toEqual({ R008: 1, R183: 2 });
  });

  it("renders a full 2-pass Marked VHP PDF mapping all 99 MARKED_RIDS with Portrait Index + Landscape Body", async () => {
    process.env.PUPPETEER_NO_SANDBOX = "1";
    const input = makeBaseInput();
    const result = await renderMarkedVhpPdf(input);

    expect(result.pdf.byteLength).toBeGreaterThan(20_000);
    expect(Buffer.from(result.pdf.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(result.stats.registeredRids).toBe(99);
    expect(Object.keys(result.pageMap)).toHaveLength(99);
    for (const rid of MARKED_RIDS) {
      expect(result.pageMap[rid]).toBeGreaterThanOrEqual(1);
      expect(result.pageMap[rid]).toBeLessThanOrEqual(result.totalBodyPages);
    }

    const mergedDoc = await PDFDocument.load(result.pdf);
    expect(mergedDoc.getPageCount()).toBe(result.totalPages);
    expect(result.totalPages).toBeGreaterThan(result.totalBodyPages);

    const firstPageSize = mergedDoc.getPage(0).getSize();
    const lastPageSize = mergedDoc.getPage(mergedDoc.getPageCount() - 1).getSize();
    expect(firstPageSize.height).toBeGreaterThan(firstPageSize.width); // A4 Portrait Index
    expect(lastPageSize.width).toBeGreaterThan(lastPageSize.height); // A4 Landscape Body
  }, 30_000);

  it("handles Jan opening balance (last-yr[11]), open Jan next year, cross-year safety, partial closed daily BS, R130 zero-padded artNo, and R177 jtype=5 filter", () => {
    const base = makeBaseInput();

    // 1. Jan 2026 tutup buku memakai openingBalance (last-yr[11]) — tidak lagi memaksa saldo awal 0
    const janRes = buildMarkedVhpBodyHtml({
      ...base,
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      accountingCloseDate: "2026-10-31",
      glAccounts: [
        { fiscalYear: 2026, fibukonto: "11001001", accountName: "Cash", fsType: 1, deptNo: 0, openingBalance: 500_000_000, actualMonths: [550_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        { fiscalYear: 2026, fibukonto: "31001001", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -500_000_000, actualMonths: [-550_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
      ],
      glMovements: [],
    });
    expect(janRes.stats.totAssetsOpen).toBe(500_000_000);
    expect(janRes.stats.totAssetsEnd).toBe(550_000_000);
    expect(janRes.stats.bsOpenDiff).toBe(0);
    expect(janRes.stats.bsMovDiff).toBe(0);
    expect(janRes.stats.bsEndDiff).toBe(0);

    // 2. Awal tahun terbuka Jan 2027 setelah tutup buku Des 2026 mempertahankan saldo tutup buku Des 2026
    const jan2027Res = buildMarkedVhpBodyHtml({
      ...base,
      startDate: "2027-01-01",
      endDate: "2027-01-10",
      accountingCloseDate: "2026-12-31",
      glAccounts: [
        { fiscalYear: 2027, fibukonto: "11001001", accountName: "Cash", fsType: 1, deptNo: 0, openingBalance: 800_000_000, actualMonths: Array(12).fill(0) },
        { fiscalYear: 2027, fibukonto: "31001001", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -800_000_000, actualMonths: Array(12).fill(0) },
        { fiscalYear: 2027, fibukonto: "40011001", accountName: "Room Rev", fsType: 7, deptNo: 11, openingBalance: 0, actualMonths: Array(12).fill(0) },
      ],
      glMovements: [
        { entryDate: "2027-01-05", periodMonth: "2027-01", jtype: 1, fibukonto: "11001001", debit: 25_000_000, credit: 0 },
        { entryDate: "2027-01-05", periodMonth: "2027-01", jtype: 1, fibukonto: "40011001", debit: 0, credit: 25_000_000 },
      ],
    });
    expect(jan2027Res.stats.totAssetsOpen).toBe(800_000_000);
    expect(jan2027Res.stats.totAssetsEnd).toBe(825_000_000);
    expect(jan2027Res.stats.bsOpenDiff).toBe(0);
    expect(jan2027Res.stats.bsEndDiff).toBe(0);

    // 3. Lintas tahun (2025-12-20..2026-01-10) tidak pernah memakai actual[10] milik 2026 untuk Nov 2025
    const crossYr = buildMarkedVhpBodyHtml({
      ...base,
      startDate: "2025-12-20",
      endDate: "2026-01-10",
      accountingCloseDate: "2026-10-31",
      glAccounts: [
        { fiscalYear: 2026, fibukonto: "11001001", accountName: "Cash", fsType: 1, deptNo: 0, openingBalance: 500_000_000, actualMonths: [510_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 999_999_999, 0] },
        { fiscalYear: 2026, fibukonto: "31001001", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: -500_000_000, actualMonths: [-510_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, -999_999_999, 0] },
      ],
      glMovements: [],
    });
    expect(crossYr.stats.totAssetsOpen).toBe(0);
    expect(crossYr.stats.glStatusDetail).toContain("2025");

    // 4. Bulan tutup buku parsial dengan jurnal harian (2026-10-01..2026-10-15) menghasilkan Neraca harian imbang Rp 0
    const partialClosed = buildMarkedVhpBodyHtml({
      ...base,
      startDate: "2026-10-01",
      endDate: "2026-10-15",
      accountingCloseDate: "2026-10-31",
      glAccounts: [
        { fiscalYear: 2026, fibukonto: "11001001", accountName: "Cash", fsType: 1, deptNo: 0, openingBalance: 0, actualMonths: [0, 0, 0, 0, 0, 0, 0, 0, 400_000_000, 480_000_000, 0, 0] },
        { fiscalYear: 2026, fibukonto: "31001001", accountName: "Equity", fsType: 6, deptNo: 0, openingBalance: 0, actualMonths: [0, 0, 0, 0, 0, 0, 0, 0, -400_000_000, -480_000_000, 0, 0] },
        { fiscalYear: 2026, fibukonto: "40011001", accountName: "Room Rev", fsType: 7, deptNo: 11, openingBalance: 0, actualMonths: Array(12).fill(0) },
      ],
      glMovements: [
        { entryDate: "2026-10-10", periodMonth: "2026-10", jtype: 1, fibukonto: "11001001", debit: 30_000_000, credit: 0 },
        { entryDate: "2026-10-10", periodMonth: "2026-10", jtype: 1, fibukonto: "40011001", debit: 0, credit: 30_000_000 },
        { entryDate: "2026-10-25", periodMonth: "2026-10", jtype: 1, fibukonto: "11001001", debit: 50_000_000, credit: 0 },
        { entryDate: "2026-10-25", periodMonth: "2026-10", jtype: 1, fibukonto: "40011001", debit: 0, credit: 50_000_000 },
      ],
    });
    expect(partialClosed.stats.totAssetsOpen).toBe(400_000_000);
    expect(partialClosed.stats.totAssetsEnd).toBe(430_000_000);
    expect(partialClosed.stats.bsOpenDiff).toBe(0);
    expect(partialClosed.stats.bsEndDiff).toBe(0);

    // 5. R130 menerima kode artikel 0011* ber-padding nol, dan R177 menyaring hanya jtype=5
    const r130R177 = buildMarkedVhpBodyHtml({
      ...base,
      receivingItems: [
        { receiveDate: "2026-11-05", artNo: "001100025", description: "Ayam Segar Fillet", qty: 10, unitPrice: 45_000, qtyIsPhysical: true, value: 450_000, supplierName: "PT SEGAR", mainGroup: "Food" },
      ],
      glVouchers: [
        { jnr: 101, entryDate: "2026-11-05", jtype: 5, refno: "GC-101", description: "Voucher Kasir Umum", debit: 100_000, credit: 100_000 },
        { jnr: 102, entryDate: "2026-11-05", jtype: 1, refno: "FO-102", description: "Voucher FO Non-GC", debit: 999_000, credit: 999_000 },
      ],
    });
    expect(r130R177.bodyHtml).toContain("Ayam Segar Fillet");
    expect(r130R177.bodyHtml).toContain("GC-101");
    expect(r130R177.bodyHtml).not.toContain("FO-102");
  });
});

describe("Regresi audit /boost: tata letak PDF, grafik signed/horizontal, sanitasi VHP, forecast 12 bulan, R025, R026, R155", () => {
  it("1. CSS pagination mencegah orphan banner/footer dan tidak memasang break-inside:avoid pada .compact-section multi-halaman", () => {
    const { bodyHtml } = buildMarkedVhpBodyHtml(makeBaseInput());
    expect(bodyHtml).toMatch(/\.mod-banner\s*\{[^}]*break-after:\s*avoid/);
    expect(bodyHtml).toMatch(/\.lnl-footer\s*\{[^}]*break-before:\s*avoid/);
    expect(bodyHtml).toMatch(/\.lnl-header\s*\{[^}]*break-after:\s*avoid/);
    expect(bodyHtml).not.toMatch(/\.compact-section\s*\{[^}]*break-inside:\s*avoid/);
  });

  it("2. svgGroupedBarChart menggambar nilai negatif di bawah baseline nol dan R190 tidak memotong Net Profit negatif menjadi 0", () => {
    const svg = svgGroupedBarChart(
      "Laba Rugi Negatif",
      ["Revenue", "Net Profit"],
      [{ name: "Nov 2026", values: [954_571_758, -74_291_968], color: "#4D88FF" }],
      { unitLabel: "IDR", width: 475, height: 205 },
    );
    // Wajib memiliki label sumbu Y negatif, garis nol solid, dan batang negatif dengan height > 2
    expect(svg).toContain("-");
    expect(svg).toContain('stroke="#333333" stroke-width="0.9"');
    const barRects = [...svg.matchAll(/<rect x="[0-9.]+" y="([0-9.]+)" width="[0-9.]+" height="([0-9.]+)" fill="#4D88FF"/g)]
      .filter((m) => Number(m[1]) > 10)
      .map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
    expect(barRects.length).toBe(2);
    expect(barRects[1].h).toBeGreaterThan(2);
    // Batang negatif wajib dimulai lebih rendah (di bawah garis nol) dibanding batang positif
    expect(barRects[1].y).toBeGreaterThan(barRects[0].y + barRects[0].h - 1);

    // R190 dengan Net Profit negatif wajib mengirim nilai negatif ke grafik (bukan Math.max(np, 0) = 0)
    const lossInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      pnlCurrentRows: [
        { fibukonto: "40011001", accountName: "Room", deptNo: 11, deptName: "FO", fsType: 7, amount: 100_000_000 },
        { fibukonto: "70165001", accountName: "A&G", deptNo: 65, deptName: "A&G", fsType: 9, amount: 175_000_000 },
      ],
    };
    const { bodyHtml } = buildMarkedVhpBodyHtml(lossInput);
    const r190Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R190"'), bodyHtml.indexOf('data-rid="R191"'));
    // Batang Net Profit (-75M) wajib menggambar tinggi > 5px (tidak terpotong 0)
    const blueBarHeights = [...r190Slice.matchAll(/<rect x="[0-9.]+" y="([0-9.]+)" width="[0-9.]+" height="([0-9.]+)" fill="#4D88FF"/g)]
      .filter((m) => Number(m[1]) > 10)
      .map((m) => Number(m[2]));
    expect(blueBarHeights.length).toBe(5);
    expect(blueBarHeights[4]).toBeGreaterThan(5);
  });

  it("3. svgBarChart horizontal menyisakan ruang label internal agar teks angka tidak keluar melewati bingkai plot putih", () => {
    const svg = svgBarChart(
      "Receiving by Supplier",
      [
        ["CC CORPORATE", 77_918_161],
        ["CASH ANYER", 75_664_669],
      ],
      { unitLabel: "IDR", width: 500, height: 205, horizontal: true },
    );
    const boxMatch = /<rect x="(\d+)" y="\d+" width="(\d+)" height="\d+" fill="#FFFFFF"/.exec(svg);
    expect(boxMatch).not.toBeNull();
    const boxRight = Number(boxMatch![1]) + Number(boxMatch![2]);
    const labelMatch = /<text x="([0-9.]+)"[^>]*font-weight="bold"[^>]*>77\.92M<\/text>/.exec(svg);
    expect(labelMatch).not.toBeNull();
    // Posisi x awal label wajib cukup jauh di dalam kotak putih (>= 45px sebelum tepi kanan kotak)
    expect(boxRight - Number(labelMatch![1])).toBeGreaterThanOrEqual(45);
  });

  it("4. Normalisasi License No tanpa duplikasi 'LICENSE NO:', tanpa kurung ganda status GL, serta sanitasi sufiks VHP ($26 dan ;&&)", () => {
    const dirtyInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      hotelInfo: {
        "htl-name": "SANGHYANG INDAH SPA RESORT",
        "htl-city": "Serang",
        "htl-adr": "Jl. Raya Sirih Km. 128 Anyer",
        "htl-tel": "+62254600888",
        "lic-nr": "LICENSE NO: 1316",
      },
      pnlMonthStatuses: [
        {
          periodMonth: "2026-11",
          status: "gl_with_inv",
          hasCloseMonth: false,
          hasOutToGl: true,
          hasJvInv: true,
          hasRcvToGl: true,
          hasPayroll: true,
        },
      ],
      dailyArchives: [
        {
          reportDate: "2026-11-30",
          nitehistReports: {},
          outOfOrder: [
            { zinr: "508", gespstart: "2026-03-20", gespende: "2030-03-20", gespgrund: "NON SALEABLE ROOM$26", betriebsnr: 1 },
          ],
          resplanRows: [],
        },
      ],
      receivingFixedAssets: [
        {
          receiveDate: "2026-11-05",
          artNo: "15200006",
          description: "FA261105001 - CASH ANYER;&&9;2783;FA261105001;FA261105001;",
          value: 1_500_000,
          supplierName: "RCV To GL 051126",
        },
      ],
    };
    const { bodyHtml, stats } = buildMarkedVhpBodyHtml(dirtyInput);
    expect(bodyHtml).toContain("Lic. 1316");
    expect(bodyHtml).not.toContain("Lic. LICENSE NO:");
    expect(bodyHtml).not.toContain("(GL Posted w/ Inv (Pre-Close))");
    expect(bodyHtml).not.toContain("(GL Terbuka (");
    expect(stats.glStatusDetail).not.toContain("(Close terakhir:");
    expect(bodyHtml).toContain("NON SALEABLE ROOM");
    expect(bodyHtml).not.toContain("NON SALEABLE ROOM$26");
    expect(bodyHtml).toContain("FA261105001 - CASH ANYER");
    expect(bodyHtml).not.toContain(";&&9;2783");

    const indexHtml = buildMarkedVhpIndexHtml({ R008: 1 }, 50, {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      comparisonLabel: "01/10/26 - 31/10/26",
      printedAtWib: "09/12/26 12:00 WIB",
      hotelName: "SANGHYANG INDAH SPA RESORT",
      licNr: "LICENSE NO: 1316",
    });
    expect(indexHtml).toContain("License No :</strong> 1316");
    expect(indexHtml).not.toContain("LICENSE NO: 1316");
  });

  it("5. R019/R047/R048 membatasi Forecast tepat 12 bulan kalender berurutan tanpa anomali tahun 2042/2066", () => {
    const futureInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      businessDate: "2026-12-09",
      resplan12m: [
        { zikatnr: 1, datum: "2026-12-10", anzzim: [0, 10] },
        { zikatnr: 1, datum: "2027-01-15", anzzim: [0, 5] },
        { zikatnr: 1, datum: "2042-07-01", anzzim: [0, 4] },
        { zikatnr: 1, datum: "2066-01-29", anzzim: [0, 1] },
      ],
    };
    const { bodyHtml } = buildMarkedVhpBodyHtml(futureInput);
    expect(bodyHtml).toContain("Forecast Room Production Report (Des 2026 - Nov 2027)");
    expect(bodyHtml).toContain("TOTAL 12 MONTHS");
    expect(bodyHtml).not.toContain("2042-07");
    expect(bodyHtml).not.toContain("2066-01");
  });

  it("6. R025 menampilkan '-' jujur saat periodPax/ytdPax null (tidak menyalin pax 1 bulan sebagai YTD Pax)", () => {
    const segInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      segmentSummary: [
        {
          segmentName: "FIT-TA",
          periodRooms: 373,
          periodPax: 937,
          periodLodging: 203_393_135,
          ytdRooms: 5449,
          ytdPax: null,
          ytdLodging: 2_795_441_358,
        },
      ],
    };
    const { bodyHtml } = buildMarkedVhpBodyHtml(segInput);
    const r025Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R025"'), bodyHtml.indexOf('data-rid="R026"'));
    // Kolom YTD Pax harus '-', bukan mengulang 937 dua kali
    expect(r025Slice).toContain(">937<");
    expect(r025Slice).toContain(">-<");
    expect(r025Slice.match(/>937</g)?.length ?? 0).toBe(2); // 1 baris FIT-TA + 1 baris GRAND TOTAL (Periode Pax saja, bukan 4!)
  });

  it("7. R155 menjumlahkan Inventory + Fixed Assets dengan selisih Rp 0.00 dan R129/R151 memakai total supplier sebagai penyebut Share %", () => {
    const rcvInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      receivingBySupplier: [
        { supplierName: "PT A", rows: 5, totalValue: 60_000_000 },
        { supplierName: "PT B", rows: 3, totalValue: 40_000_000 },
      ],
      receivingItems: [
        { receiveDate: "2026-11-05", storeNo: "", artNo: "0011001", description: "Ayam", qty: 100, unitPrice: 600_000, qtyIsPhysical: true, value: 60_000_000, supplierName: "PT A" },
        { receiveDate: "2026-11-06", storeNo: "-", artNo: "0011002", description: "Ikan", qty: 100, unitPrice: 400_000, qtyIsPhysical: true, value: 40_000_000, supplierName: "PT B" },
      ],
      receivingFixedAssets: [
        { receiveDate: "2026-11-10", artNo: "15200001", description: "AC Split", value: 15_000_000, supplierName: "RCV To GL" },
      ],
      receivingTotalDebit: 115_000_000,
      receivingLineCount: 2,
    };
    const { bodyHtml } = buildMarkedVhpBodyHtml(rcvInput);
    const r129Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R129"'), bodyHtml.indexOf('data-rid="R130"'));
    expect(r129Slice).toContain("60.00%");
    expect(r129Slice).toContain("40.00%");
    expect(r129Slice).toContain("100,000,000.00");

    const r150Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R150"'), bodyHtml.indexOf('data-rid="R151"'));
    expect(r150Slice).not.toContain(">0-<");

    const r155Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R155"'), bodyHtml.indexOf('data-rid="R156"'));
    expect(r155Slice).toContain("RCV TO GL DIFF = Rp 0.00");
    expect(r155Slice).toContain("115,000,000.00");
  });

  it("8. R026 pada rentang custom tengah bulan (bukan mulai tgl 1) merender tabel periode custom, bukan cetakan MTD rf=85", () => {
    const midMonthInput: MarkedVhpReportInput = {
      ...makeBaseInput(),
      startDate: "2026-11-10",
      endDate: "2026-11-20",
      comparisonStartDate: "2026-10-10",
      comparisonEndDate: "2026-10-20",
      comparisonLabel: "10/10/26 - 20/10/26",
      dailyArchives: [
        {
          reportDate: "2026-11-20",
          nitehistReports: { "85": ["MONTH GROS 999,999,999 SHOULDN_T_BE_SHOWN_FOR_MIDMONTH"] },
          outOfOrder: [],
          resplanRows: [],
        },
      ],
      foOutlets: [{ deptNo: 1, name: "Front Office", currentGross: 120_000_000, comparisonGross: 100_000_000 }],
    };
    const { bodyHtml } = buildMarkedVhpBodyHtml(midMonthInput);
    const r026Slice = bodyHtml.slice(bodyHtml.indexOf('data-rid="R026"'), bodyHtml.indexOf('data-rid="R028"'));
    expect(r026Slice).toContain("TOTAL GROSS TURNOVER");
    expect(r026Slice).toContain("120,000,000.00");
    expect(r026Slice).not.toContain("SHOULDN_T_BE_SHOWN_FOR_MIDMONTH");
  });
});
