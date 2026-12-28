import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  getPresentationData: vi.fn(),
  getStoreMonths: vi.fn(),
  getHkItems: vi.fn(),
  getHkMovements: vi.fn(),
  getDmlSheets: vi.fn(),
  getSyncStates: vi.fn(),
  getDmlMrLines: vi.fn(),
  getVhpCloudSyncIndicator: vi.fn(),
  loadDashboardRevenueForecast: vi.fn(),
  getOutletTargets: vi.fn(),
  getDivisionBudgets: vi.fn(),
  getNights: vi.fn(),
  getRoomRevenue: vi.fn(),
  getRoomSettings: vi.fn(),
  getDbarSplit: vi.fn(),
  getMenuRules: vi.fn(),
  computeRange: vi.fn(),
  withPropertySupabaseCache: vi.fn(),
  pushed: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  };
});
vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));
vi.mock("@/lib/actions/weekly-meeting", () => ({
  getPresentationData: mocks.getPresentationData,
}));
vi.mock("@/lib/sheets/queries", () => ({
  getStoreMonths: mocks.getStoreMonths,
  getHkItems: mocks.getHkItems,
  getHkMovements: mocks.getHkMovements,
  getDmlSheets: mocks.getDmlSheets,
  getSyncStates: mocks.getSyncStates,
  getDmlMrLines: mocks.getDmlMrLines,
}));
vi.mock("@/lib/vhp-cloud/status", () => ({
  getVhpCloudSyncIndicator: mocks.getVhpCloudSyncIndicator,
}));
vi.mock("@/lib/forecast/pipeline", () => ({
  loadDashboardRevenueForecast: mocks.loadDashboardRevenueForecast,
}));
vi.mock("./outlet-targets-query", () => ({
  getOutletTargets: mocks.getOutletTargets,
}));
vi.mock("./settings-query", () => ({
  getDbarSplit: mocks.getDbarSplit,
  getDivisionBudgets: mocks.getDivisionBudgets,
  getMenuRules: mocks.getMenuRules,
  getRoomRevenue: mocks.getRoomRevenue,
  getRoomSettings: mocks.getRoomSettings,
}));
vi.mock("./occupancy-query", () => ({
  getNights: mocks.getNights,
}));
vi.mock("./range-data", () => ({
  computeRange: mocks.computeRange,
}));
vi.mock("@/lib/cache/cached", () => ({
  withPropertySupabaseCache: mocks.withPropertySupabaseCache,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => {
      mocks.pushed.push(href);
    },
  }),
}));

import { getUnifiedDashboardData, previousRevenueFrom, selectDashboardStoreMonths } from "./dashboard-data";
import { DashboardFilterBar } from "@/components/dashboard-filter-bar";
import { chartPoints } from "./day-series";
import {
  buildExecutivePnl,
  previousPnlPeriod,
  rolling12MonthWindow,
  type PnlEntryRow,
  type PnlMonthStatusRow,
} from "./executive-pnl";
import {
  buildPurchaseCharts,
  purchaseMonthlySeries,
  purchaseWeeklySeries,
  rollingPurchaseWindow,
  type PurchaseLineInput,
} from "./purchase-trend";
import {
  buildRevenueCharts,
  meetingHasRevenueEvidence,
  mergeRevenueDayRows,
  requiredRevenueChartWindow,
  resolveDefaultDashboardMonth,
  weeklySeries,
  type MeetingMonthCandidate,
} from "./revenue-trend";
import { RevenueTrend } from "@/components/dashboard/revenue-charts";

function isoRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let cur = start; cur <= end; ) {
    out.push(cur);
    const d = new Date(`${cur}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    cur = d.toISOString().slice(0, 10);
  }
  return out;
}

describe("Year rollover S1: default landing `/` & Reset pada 1 Jan 2027 (semua akun)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.getVhpCloudSyncIndicator.mockResolvedValue(null);
    mocks.getStoreMonths.mockResolvedValue([]);
    mocks.getHkItems.mockResolvedValue([]);
    mocks.getHkMovements.mockResolvedValue([]);
    mocks.getDmlSheets.mockResolvedValue([]);
    mocks.getSyncStates.mockResolvedValue([]);
    mocks.getDmlMrLines.mockResolvedValue([]);
    mocks.getOutletTargets.mockResolvedValue([]);
    mocks.getDivisionBudgets.mockResolvedValue([]);
    mocks.getNights.mockResolvedValue([]);
    mocks.getRoomRevenue.mockResolvedValue([]);
    mocks.getRoomSettings.mockResolvedValue([]);
    mocks.getDbarSplit.mockResolvedValue(null);
    mocks.getMenuRules.mockResolvedValue({ deadDays: 90, slowDays: 30, slowBelow: 5 });
    mocks.loadDashboardRevenueForecast.mockResolvedValue(null);
    mocks.computeRange.mockResolvedValue({
      revenue: { source: "fo", foMeetingIds: [], outlets: [], total: 980_000_000, missingOutlets: [], notes: [] },
      items: [],
      purchase: { total: 0, covered: true, suppliers: [], items: [], notes: [] },
      salesCoverage: [],
      purchaseCoverage: [],
    });
    mocks.withPropertySupabaseCache.mockImplementation(async ({ keyParts }: { keyParts: string[] }) => {
      if (keyParts[0] === "purchase-charts-v2") {
        return { months: [], days: [], divisions: [], suppliersByDivision: {}, lastDay: null };
      }
      if (keyParts[0] === "menu-activity") {
        return { rows: [], lastDay: "2026-12-31", rules: { deadDays: 90, slowDays: 30, slowBelow: 5 } };
      }
      return [];
    });
    mocks.pushed = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolveDefaultDashboardMonth mundur ke 2026-12 pada pagi 1 Jan 2027 dan maju ke 2027-01 pasca Night Audit 2 Jan", () => {
    const decOnly: MeetingMonthCandidate[] = [
      { period_start: "2026-12-01", period_end: "2026-12-31", revenue_source: "fo", total_revenue: 920_000_000 },
      { period_start: "2026-11-01", period_end: "2026-11-30", revenue_source: "fo", total_revenue: 850_000_000 },
    ];
    // 2026-12-31: bulan berjalan punya data -> tetap 2026-12
    expect(resolveDefaultDashboardMonth(decOnly, "2026-12")).toBe("2026-12");
    // 2027-01-01 sebelum Night Audit: belum ada baris 2027-01 -> jatuh balik ke 2026-12
    expect(resolveDefaultDashboardMonth(decOnly, "2027-01")).toBe("2026-12");

    // Jika ada baris purchase-only / open-day Rp 0 pada 1 Jan, tetap diabaikan dan mundur ke 2026-12
    const withEmptyJan: MeetingMonthCandidate[] = [
      { period_start: "2027-01-01", period_end: "2027-01-01", revenue_source: null, journal_filename: null, total_revenue: 0 },
      { period_start: "2027-01-01", period_end: "2027-01-01", revenue_source: "fo", revenue_open_day: true, total_revenue: 0 },
      ...decOnly,
    ];
    expect(meetingHasRevenueEvidence(withEmptyJan[0])).toBe(false);
    expect(meetingHasRevenueEvidence(withEmptyJan[1])).toBe(false);
    expect(resolveDefaultDashboardMonth(withEmptyJan, "2027-01")).toBe("2026-12");

    // 2027-01-02 setelah Night Audit memasukkan data revenue 1 Jan -> otomatis pindah ke 2027-01
    const afterNightAudit: MeetingMonthCandidate[] = [
      { period_start: "2027-01-01", period_end: "2027-01-01", revenue_source: "fo", total_revenue: 68_000_000 },
      ...decOnly,
    ];
    expect(resolveDefaultDashboardMonth(afterNightAudit, "2027-01")).toBe("2027-01");
  });

  it("getUnifiedDashboardData otomatis fallback ke 2026-12 pada 1 Jan 2027 (noFilter / Reset) untuk akun Direksi maupun akun Dashboard standar", async () => {
    // 1 Jan 2027 pukul 08:00 WIB (01:00 UTC) sebelum Night Audit
    vi.setSystemTime(new Date("2027-01-01T01:00:00Z"));

    const decMeeting = {
      id: "m-dec",
      meeting_date: "2026-12-31",
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      revenue_source: "fo",
      total_revenue: 980_000_000,
      total_purchase: 310_000_000,
      total_inventory: 0,
      inventory_filename: "(Belum diunggah)",
    };

    const makePresentationMock = () =>
      mocks.getPresentationData.mockImplementation(async (p: { month?: string }) => {
        if (p.month === "2027-01") {
          return {
            allMeetings: [decMeeting],
            data: null,
            matchedCount: 0,
            mode: "month",
            selectedMeetingId: "m-dec",
            startDate: "2027-01-01",
            endDate: "2027-01-31",
            month: "2027-01",
          };
        }
        return {
          allMeetings: [decMeeting],
          data: {
            meeting: decMeeting,
            outlets: [
              { outlet_name: "Front Office", revenue_amount: 600_000_000, revenue_available: true },
              { outlet_name: "d'Bistro", revenue_amount: 380_000_000, revenue_available: true },
            ],
            suppliers: [],
            purchaseGroups: [],
            outletItems: [],
            previous: null,
            range: {
              revenueSource: "fo",
              revenueNotes: [],
              missingOutlets: [],
              purchaseNotes: [],
              salesCoverage: [{ start: "2026-12-01", end: "2026-12-31" }],
              purchaseCoverage: [{ start: "2026-12-01", end: "2026-12-31" }],
              journalFilename: null,
            },
          },
          matchedCount: 1,
          mode: "month",
          selectedMeetingId: "m-dec",
          startDate: "2026-12-01",
          endDate: "2026-12-31",
          month: "2026-12",
        };
      });

    // 1) Akun Direksi (Executive P&L)
    makePresentationMock();
    mocks.currentUser.mockResolvedValue({
      id: "u-direksi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "direksi",
    });
    const direksiRes = await getUnifiedDashboardData({});
    expect(mocks.getPresentationData).toHaveBeenNthCalledWith(1, {
      mode: "month",
      month: "2027-01",
      fallbackToLatestDataMonth: true,
      compare: false,
    });
    expect(direksiRes.query.month).toBe("2026-12");
    expect(direksiRes.query.startDate).toBe("2026-12-01");
    expect(direksiRes.query.endDate).toBe("2026-12-31");
    expect(direksiRes.query.data?.meeting.total_revenue).toBe(980_000_000);

    // 2) Seluruh akun Dashboard standar (awi, gm, farras, demon, trian, hera, fadil) juga jatuh balik ke 2026-12
    for (const username of ["awi", "gm", "farras", "demon", "trian", "hera", "fadil"]) {
      vi.clearAllMocks();
      makePresentationMock();
      mocks.currentUser.mockResolvedValue({
        id: `u-${username}`,
        role: username === "demon" ? "admin" : "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      });
      const stdRes = await getUnifiedDashboardData({});
      expect(stdRes.query.month, username).toBe("2026-12");
      expect(stdRes.query.startDate, username).toBe("2026-12-01");
      expect(stdRes.query.endDate, username).toBe("2026-12-31");
      expect(stdRes.query.data?.meeting.total_revenue, username).toBe(980_000_000);
    }

    // 3) Filter eksplisit tetap dihormati (tidak dialihkan paksa)
    vi.clearAllMocks();
    makePresentationMock();
    mocks.currentUser.mockResolvedValue({
      id: "u-direksi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "direksi",
    });
    const explicitRes = await getUnifiedDashboardData({ mode: "month", month: "2027-01" });
    expect(explicitRes.query.month).toBe("2027-01");
    expect(explicitRes.query.data).toBeNull();

    // 4) DashboardFilterBar menampilkan tombol Reset saat showReset=true (mis. ?mode=month&month=2027-01) dan saat mode=range
    const resetHtml = renderToStaticMarkup(
      createElement(DashboardFilterBar, {
        activeMode: "month",
        activeStartDate: "2027-01-01",
        activeEndDate: "2027-01-31",
        showReset: true,
      }),
    );
    expect(resetHtml).toContain("Reset");
  });

  it("getUnifiedDashboardData otomatis pindah ke 2027-01 pada 2 Jan 2027 begitu Night Audit 1 Jan masuk", async () => {
    vi.setSystemTime(new Date("2027-01-02T01:00:00Z")); // 08:00 WIB 2 Jan 2027 pasca Night Audit 03:07
    const janMeeting = {
      id: "m-jan",
      meeting_date: "2027-01-01",
      period_start: "2027-01-01",
      period_end: "2027-01-01",
      revenue_source: "fo",
      total_revenue: 75_000_000,
      total_purchase: 12_000_000,
      total_inventory: 0,
      inventory_filename: "(Belum diunggah)",
    };
    const decMeeting = {
      id: "m-dec",
      meeting_date: "2026-12-31",
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      revenue_source: "fo",
      total_revenue: 980_000_000,
      total_purchase: 310_000_000,
      total_inventory: 0,
      inventory_filename: "(Belum diunggah)",
    };
    mocks.currentUser.mockResolvedValue({
      id: "u-direksi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "direksi",
    });
    mocks.getPresentationData.mockResolvedValueOnce({
      allMeetings: [janMeeting, decMeeting],
      data: {
        meeting: janMeeting,
        outlets: [{ outlet_name: "Front Office", revenue_amount: 50_000_000, revenue_available: true }],
        suppliers: [],
        purchaseGroups: [],
        outletItems: [],
        previous: null,
        range: {
          revenueSource: "fo",
          revenueNotes: [],
          missingOutlets: [],
          purchaseNotes: [],
          salesCoverage: [{ start: "2027-01-01", end: "2027-01-01" }],
          purchaseCoverage: [{ start: "2027-01-01", end: "2027-01-01" }],
          journalFilename: null,
        },
      },
      matchedCount: 1,
      mode: "month",
      selectedMeetingId: "m-jan",
      startDate: "2027-01-01",
      endDate: "2027-01-01",
      month: "2027-01",
    });

    const res = await getUnifiedDashboardData({});
    expect(mocks.getPresentationData).toHaveBeenCalledTimes(1);
    expect(res.query.month).toBe("2027-01");
    expect(res.query.startDate).toBe("2027-01-01");
    expect(res.query.endDate).toBe("2027-01-01");
  });
});

describe("Year rollover S2: MoM previousRevenue, warna -7 hari, dan rentang kustom lintas tahun (25 Des 2026 – 5 Jan 2027)", () => {
  it("requiredRevenueChartWindow memuat tahun 2026 dan 2027 untuk Januari 2027 maupun rentang 25 Des – 5 Jan", () => {
    const jan5 = requiredRevenueChartWindow("2027-01-01", "2027-01-05");
    expect(jan5.years).toEqual(["2026", "2027"]);
    expect(jan5.minDate <= "2026-10-05").toBe(true);
    expect(jan5.maxDate >= "2027-01-05").toBe(true);

    const crossRange = requiredRevenueChartWindow("2026-12-25", "2027-01-05");
    expect(crossRange.years).toEqual(["2026", "2027"]);
    expect(crossRange.minDate <= "2026-11-25").toBe(true);

    const janFull = requiredRevenueChartWindow("2027-01-01", "2027-01-31");
    expect(janFull.years).toEqual(["2026", "2027"]);
    expect(janFull.minDate <= "2026-12-01").toBe(true);
  });

  it("mergeRevenueDayRows menggabungkan multi-tahun kronologis tanpa duplikasi tanggal", () => {
    const batch2026 = [
      { sale_date: "2026-12-31", outlet_name: "Front Office", revenue: 40_000_000 },
      { sale_date: "2026-12-25", outlet_name: "Front Office", revenue: 35_000_000 },
    ];
    const batch2027 = [
      { sale_date: "2026-12-31", outlet_name: "Front Office", revenue: 40_000_000 }, // duplikat defensif
      { sale_date: "2027-01-01", outlet_name: "Front Office", revenue: 50_000_000 },
      { sale_date: "2027-01-05", outlet_name: "Front Office", revenue: 28_000_000 },
    ];
    const merged = mergeRevenueDayRows([batch2026, batch2027], "2026-12-01", "2027-12-31");
    expect(merged.map((r) => r.sale_date)).toEqual(["2026-12-25", "2026-12-31", "2027-01-01", "2027-01-05"]);
  });

  it("menghitung previousRevenue MoM non-null di seluruh Januari 2027 dan warna -7 hari untuk 1–7 Jan serta rentang 25 Des – 5 Jan", () => {
    const allDates = isoRange("2026-11-20", "2027-01-10");
    const dayRows = allDates.flatMap((date) => [
      { sale_date: date, outlet_name: "Front Office", revenue: date.startsWith("2027-") ? 30_000_000 : 20_000_000 },
      { sale_date: date, outlet_name: "d'Bistro", revenue: 10_000_000 },
    ]);
    const charts = buildRevenueCharts({
      months: [],
      days: dayRows,
      categories: [],
      outletFor: (n) => n,
    });

    // 1) MoM 1–5 Jan 2027 vs 1–5 Des 2026
    const prevJan5 = previousRevenueFrom(charts, "2027-01-01", "2027-01-05");
    expect(prevJan5).toEqual({
      start: "2026-12-01",
      end: "2026-12-05",
      outlets: { "Front Office": 100_000_000, "d'Bistro": 50_000_000 },
    });

    // 2) Warna -7 hari pada 1–7 Jan 2027 membandingkan dengan 25–31 Des 2026
    const janSeries = chartPoints(charts, "2027-01-01", "2027-01-07", null, { extendRunningMonth: false });
    expect(janSeries.unit).toBe("hari");
    expect(janSeries.points).toHaveLength(7);
    for (const pt of janSeries.points) {
      // 40 jt vs 30 jt -> +33.33%
      expect(pt.changePct, pt.start).toBeCloseTo(33.3333, 2);
      expect(pt.against, pt.start).toContain("Des");
    }

    // 3) Rentang kustom lintas tahun 25 Des 2026 – 5 Jan 2027 memuat seluruh 12 hari tanpa kehilangan Des 2026
    const crossSeries = chartPoints(charts, "2026-12-25", "2027-01-05", null);
    expect(crossSeries.unit).toBe("hari");
    expect(crossSeries.points).toHaveLength(12);
    expect(crossSeries.points[0].start).toBe("2026-12-25");
    expect(crossSeries.points[0].value).toBe(30_000_000);
    expect(crossSeries.points[0].changePct).toBe(0); // vs 18 Des 2026
    expect(crossSeries.points[6].start).toBe("2026-12-31");
    expect(crossSeries.points[6].value).toBe(30_000_000);
    expect(crossSeries.points[7].start).toBe("2027-01-01");
    expect(crossSeries.points[7].value).toBe(40_000_000);
    expect(crossSeries.points[7].against).toBe("Jumat 25 Des");
    expect(crossSeries.points[11].start).toBe("2027-01-05");

    const prevCross = previousRevenueFrom(charts, "2026-12-25", "2027-01-05");
    expect(prevCross).toEqual({
      start: "2026-11-25",
      end: "2026-12-05",
      outlets: { "Front Office": 220_000_000, "d'Bistro": 110_000_000 },
    });

    // 4) Rentang > 62 hari lintas tahun memberi label tahun ganda pada pekan 28 Des 2026 – 3 Jan 2027
    const longDays = isoRange("2026-10-01", "2027-01-10").map((sale_date) => ({
      sale_date,
      outlet_name: "Front Office",
      revenue: 10_000_000,
    }));
    const longCharts = buildRevenueCharts({ months: [], days: longDays, categories: [], outletFor: (n) => n });
    const longSeries = chartPoints(longCharts, "2026-10-01", "2027-01-10", null);
    expect(longSeries.unit).toBe("minggu");
    const crossWeekPoint = longSeries.points.find((p) => p.start === "2026-12-28");
    expect(crossWeekPoint).toMatchObject({
      start: "2026-12-28",
      end: "2027-01-03",
      label: "28 Des 2026–3 Jan 2027",
      short: "28 Des–3 Jan",
      value: 70_000_000,
      changePct: 0,
    });
  });
});

describe("Year rollover S3: pekan lintas tahun (28 Des 2026 – 3 Jan 2027) di RevenueTrend & PurchaseTrend", () => {
  it("weeklySeries menolak menandai pekan terpotong 28 Des–3 Jan sebagai complete dan mencegah lonjakan palsu +133% pada pekan berikutnya", () => {
    // Hanya memuat 1–10 Jan 2027 (simulasi data awal belum menyertakan Des 2026)
    const truncatedDays = isoRange("2027-01-01", "2027-01-10").map((sale_date) => ({
      sale_date,
      outlet_name: "Front Office",
      revenue: 10_000_000,
    }));
    const truncatedCharts = buildRevenueCharts({
      months: [],
      days: truncatedDays,
      categories: [],
      outletFor: (n) => n,
    });
    const weeks = weeklySeries(truncatedCharts, null);
    expect(weeks).toEqual([
      { start: "2026-12-28", end: "2027-01-03", revenue: 30_000_000, complete: false, changePct: null },
      { start: "2027-01-04", end: "2027-01-10", revenue: 70_000_000, complete: true, changePct: null },
    ]);

    // Komponen RevenueTrend juga harus melaporkan "baru 3 dari 7 hari", bukan "baru 7 dari 7 hari"
    const html = renderToStaticMarkup(createElement(RevenueTrend, { charts: truncatedCharts, outlets: ["Front Office"] }));
    expect(html).toContain("28 Des 2026–3 Jan 2027");
    expect(html).toContain("baru 3 dari 7 hari");
    expect(html).not.toContain("baru 7 dari 7 hari");
  });

  it("weeklySeries menandai pekan lintas tahun 28 Des–3 Jan complete=true saat 7 hari lintas tahun termuat penuh", () => {
    const fullDays = isoRange("2026-12-21", "2027-01-10").map((sale_date) => ({
      sale_date,
      outlet_name: "Front Office",
      revenue: 10_000_000,
    }));
    const fullCharts = buildRevenueCharts({
      months: [],
      days: fullDays,
      categories: [],
      outletFor: (n) => n,
    });
    const weeks = weeklySeries(fullCharts, null);
    expect(weeks).toEqual([
      { start: "2026-12-21", end: "2026-12-27", revenue: 70_000_000, complete: true, changePct: null },
      { start: "2026-12-28", end: "2027-01-03", revenue: 70_000_000, complete: true, changePct: 0 },
      { start: "2027-01-04", end: "2027-01-10", revenue: 70_000_000, complete: true, changePct: 0 },
    ]);
  });

  it("PurchaseTrend memakai jendela 12 bulan bergulir (tidak menyusut 1 batang di Jan 2027) dan pekan 28 Des–3 Jan akurat", () => {
    const win = rollingPurchaseWindow("2027-01-01", "2027-01-05");
    expect(win.monthsFrom).toBe("2026-02");
    expect(win.monthsTo).toBe("2027-01");
    expect(win.daysFrom).toBe("2026-01-26"); // Senin pekan 1 Feb 2026

    const monthsList = [
      "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01",
    ];
    const lines: PurchaseLineInput[] = [
      ...monthsList.map((ym) => ({
        receive_date: `${ym}-02`,
        art_no: "001100005",
        supplier_name: "CV Bahan Utama",
        amount: 5_000_000,
      })),
      // Pekan lintas tahun 28 Des 2026 – 3 Jan 2027 (penuh 7 hari)
      { receive_date: "2026-12-28", art_no: "001100005", supplier_name: "CV Bahan Utama", amount: 3_000_000 },
      { receive_date: "2026-12-30", art_no: "001100005", supplier_name: "CV Bahan Utama", amount: 2_000_000 },
      { receive_date: "2027-01-05", art_no: "001100005", supplier_name: "CV Bahan Utama", amount: 1_500_000 },
    ];

    const charts = buildPurchaseCharts({
      lines,
      monthsFrom: win.monthsFrom,
      monthsTo: win.monthsTo,
      daysFrom: win.daysFrom,
      daysTo: win.daysTo,
      periodStart: "2026-12-25",
      periodEnd: "2027-01-05",
      coveredFrom: "2026-01-26",
      coveredUntil: "2027-01-05",
    });

    const monthly = purchaseMonthlySeries(charts, null);
    expect(monthly).toHaveLength(12);
    expect(monthly[0].month).toBe("2026-02");
    expect(monthly.at(-1)?.month).toBe("2027-01");

    const weekly = purchaseWeeklySeries(charts, null);
    const crossWeek = weekly.find((w) => w.start === "2026-12-28");
    expect(crossWeek).toMatchObject({
      start: "2026-12-28",
      end: "2027-01-03",
      purchase: 10_000_000, // 3 jt (28 Des) + 2 jt (30 Des) + 5 jt (2 Jan)
      complete: true,
    });
    const openJanWeek = weekly.find((w) => w.start === "2027-01-04");
    expect(openJanWeek).toMatchObject({
      start: "2027-01-04",
      end: "2027-01-10",
      complete: false,
    });

    // Suppliers tetap tepat pada rentang lintas tahun 25 Des 2026 – 5 Jan 2027
    expect(charts.suppliersByDivision["Food"]).toEqual([
      { supplier_name: "CV Bahan Utama", purchase_amount: 11_500_000, line_count: 4 },
    ]);

    // Jika data Purchase terpotong pada 1–10 Jan 2027 saja, pekan 28 Des–3 Jan tidak boleh complete=true
    const truncatedPurchase = buildPurchaseCharts({
      lines: [
        { receive_date: "2027-01-02", art_no: "001100005", supplier_name: "A", amount: 2_000_000 },
        { receive_date: "2027-01-05", art_no: "001100005", supplier_name: "A", amount: 7_000_000 },
        { receive_date: "2027-01-10", art_no: "001100005", supplier_name: "A", amount: 1_000_000 },
      ],
      year: "2027",
      periodStart: "2027-01-01",
      periodEnd: "2027-01-10",
    });
    const truncWeeks = purchaseWeeklySeries(truncatedPurchase, null);
    expect(truncWeeks[0]).toMatchObject({ start: "2026-12-28", end: "2027-01-03", complete: false, changePct: null });
    expect(truncWeeks[1]).toMatchObject({ start: "2027-01-04", end: "2027-01-10", complete: true, changePct: null });
  });
});

describe("Year rollover S3: Grafik Direksi 12 bulan bergulir tanpa mencampur YTD 2026 ke 2027", () => {
  it("rolling12MonthWindow menghitung 12 bulan bergulir lintas tahun secara tepat", () => {
    expect(rolling12MonthWindow("2027-01-05")).toEqual({
      startMonth: "2026-02",
      endMonth: "2027-01",
      startDate: "2026-02-01",
      endDate: "2027-01-31",
    });
    expect(rolling12MonthWindow("2026-12-31")).toEqual({
      startMonth: "2026-01",
      endMonth: "2026-12",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    expect(rolling12MonthWindow("2027-06-15")).toEqual({
      startMonth: "2026-07",
      endMonth: "2027-06",
      startDate: "2026-07-01",
      endDate: "2027-06-30",
    });
  });

  it("buildExecutivePnl menampilkan 12 batang rolling (2026-02..2027-01) pada Jan 2027 sambil menjaga totals murni 2027", () => {
    const months2026 = [
      "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    ];
    const monthStatuses: PnlMonthStatusRow[] = [
      ...months2026.map((period_month): PnlMonthStatusRow => ({
        period_month,
        status: "closed_gl",
        has_close_month: true,
        has_out_to_gl: true,
        has_jv_inv: true,
        has_rcv_to_gl: true,
        has_payroll: true,
        accounting_close_date: `${period_month}-28`,
        inventory_gl_date: `${period_month}-28`,
        rcv_gl_date: `${period_month}-28`,
        data_through: `${period_month}-28`,
      })),
      {
        period_month: "2027-01",
        status: "live_provisional",
        has_close_month: false,
        has_out_to_gl: false,
        has_jv_inv: false,
        has_rcv_to_gl: false,
        has_payroll: false,
        accounting_close_date: "2026-12-31",
        inventory_gl_date: "2026-12-31",
        rcv_gl_date: "2026-12-31",
        data_through: "2027-01-05",
      },
    ];
    const pnlEntries: PnlEntryRow[] = months2026.flatMap((period_month): PnlEntryRow[] => [
      {
        period_month,
        entry_date: `${period_month}-28`,
        source_kind: "closed_gl",
        jtype: -1,
        dept_no: 11,
        dept_name: "FRONT OFFICE",
        fs_type: 7,
        fibukonto: "40011001",
        account_name: "Room Revenue",
        outlet_hint: null,
        amount: 300_000_000,
      },
      {
        period_month,
        entry_date: `${period_month}-28`,
        source_kind: "closed_gl",
        jtype: -1,
        dept_no: 40,
        dept_name: "HOUSEKEEPING",
        fs_type: 9,
        fibukonto: "61140001",
        account_name: "HK Salaries",
        outlet_hint: null,
        amount: 100_000_000,
      },
    ]);

    const prev = previousPnlPeriod("2027-01-01", "2027-01-05");
    expect(prev).toEqual({ start: "2026-12-01", end: "2026-12-05" });

    const pnl = buildExecutivePnl({
      start: "2027-01-01",
      end: "2027-01-05",
      prevStart: prev.start,
      prevEnd: prev.end,
      pnlEntries,
      monthStatuses,
      dailyRevenue: [
        { date: "2026-12-01", outletId: "room", nettRevenue: 45_000_000, grossRevenue: 54_450_000 },
        { date: "2027-01-01", outletId: "room", nettRevenue: 25_000_000, grossRevenue: 30_250_000 },
        { date: "2027-01-05", outletId: "room", nettRevenue: 25_000_000, grossRevenue: 30_250_000 },
      ],
      monthlyOutletRevenue: months2026.map((date) => ({
        date,
        outletId: "room",
        nettRevenue: 300_000_000,
        grossRevenue: 363_000_000,
      })),
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Grafik tren bulanan wajib berisi 12 bulan bergulir 2026-02..2027-01 (2026-01 tidak ikut)
    expect(pnl.monthlySeries.map((m) => m.month)).toEqual([
      "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07",
      "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01",
    ]);
    expect(pnl.glView?.monthlySeries.map((m) => m.month)).toEqual(pnl.monthlySeries.map((m) => m.month));

    // Totals (YTD 2027) wajib HANYA menghitung 2027-01 (50 jt), TIDAK mencampur angka 2026 (300 jt/bln)!
    expect(pnl.totals.operatingRevenue).toBe(50_000_000);
    expect(pnl.totals.totalOperatingCost).toBe(0);
    // Pembanding periode lalu tetap terbaca dari 2026-12
    expect(pnl.previous?.operatingRevenue).toBe(45_000_000);
    expect(pnl.period.accountingCloseDate).toBe("2026-12-31");
  });
});

describe("Iterasi 2 — Regresi RevenueTrend lintas tahun & Cache O(1) per periodMonth di dashboard-data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.getVhpCloudSyncIndicator.mockResolvedValue(null);
    mocks.getStoreMonths.mockResolvedValue([]);
    mocks.getHkItems.mockResolvedValue([]);
    mocks.getHkMovements.mockResolvedValue([]);
    mocks.getDmlSheets.mockResolvedValue([]);
    mocks.getSyncStates.mockResolvedValue([]);
    mocks.getDmlMrLines.mockResolvedValue([]);
    mocks.getOutletTargets.mockResolvedValue([]);
    mocks.getDivisionBudgets.mockResolvedValue([]);
    mocks.getNights.mockResolvedValue([]);
    mocks.getRoomRevenue.mockResolvedValue([]);
    mocks.getRoomSettings.mockResolvedValue([]);
    mocks.getDbarSplit.mockResolvedValue(null);
    mocks.getMenuRules.mockResolvedValue({ deadDays: 90, slowDays: 30, slowBelow: 5 });
    mocks.loadDashboardRevenueForecast.mockResolvedValue(null);
    mocks.computeRange.mockResolvedValue({
      revenue: { source: "fo", foMeetingIds: [], outlets: [], total: 980_000_000, missingOutlets: [], notes: [] },
      items: [],
      purchase: { total: 0, covered: true, suppliers: [], items: [], notes: [] },
      salesCoverage: [],
      purchaseCoverage: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("RevenueTrend saat memfilter 2026-12 pada 5 Jan 2027 menyaring Jan 27 di loadRevenueCharts maupun komponen agar tidak muncul sebagai batang merah penurunan penuh", async () => {
    vi.setSystemTime(new Date("2027-01-05T02:00:00Z")); // 5 Jan 2027 WIB

    // 1) Pertahanan langsung pada komponen RevenueTrend bila charts.months berisi 2027-01 sementara lastDay = 2026-12-31
    const decFilteredCharts = buildRevenueCharts({
      months: [
        { month: "2026-11", outlet_name: "Front Office", revenue: 900_000_000 },
        { month: "2026-12", outlet_name: "Front Office", revenue: 980_000_000 },
        { month: "2027-01", outlet_name: "Front Office", revenue: 140_000_000 }, // baru 5 hari di Jan 2027
      ],
      days: isoRange("2026-12-01", "2026-12-31").map((sale_date) => ({
        sale_date,
        outlet_name: "Front Office",
        revenue: 31_600_000,
      })),
      categories: [],
      outletFor: (n) => n,
    });
    expect(decFilteredCharts.lastDay).toBe("2026-12-31");
    const directHtml = renderToStaticMarkup(
      createElement(RevenueTrend, { charts: decFilteredCharts, outlets: ["Front Office"] }),
    );
    expect(directHtml).toContain("Des 26");
    expect(directHtml).not.toContain("Jan 27");

    // 2) End-to-end melalui getUnifiedDashboardData({ mode: "month", month: "2026-12" })
    const decMeeting = {
      id: "m-dec",
      meeting_date: "2026-12-31",
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      revenue_source: "fo",
      total_revenue: 980_000_000,
      total_purchase: 310_000_000,
      total_inventory: 0,
      inventory_filename: "(Belum diunggah)",
    };
    mocks.currentUser.mockResolvedValue({
      id: "u-awi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "awi",
    });
    mocks.getPresentationData.mockResolvedValueOnce({
      allMeetings: [decMeeting],
      data: {
        meeting: decMeeting,
        outlets: [{ outlet_name: "Front Office", revenue_amount: 980_000_000, revenue_available: true }],
        suppliers: [],
        purchaseGroups: [],
        outletItems: [],
        previous: null,
        range: {
          revenueSource: "fo",
          revenueNotes: [],
          missingOutlets: [],
          purchaseNotes: [],
          salesCoverage: [{ start: "2026-12-01", end: "2026-12-31" }],
          purchaseCoverage: [{ start: "2026-12-01", end: "2026-12-31" }],
          journalFilename: null,
        },
      },
      matchedCount: 1,
      mode: "month",
      selectedMeetingId: "m-dec",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      month: "2026-12",
    });
    mocks.withPropertySupabaseCache.mockImplementation(async ({ keyParts }: { keyParts: string[] }) => {
      if (keyParts[0] === "revenue-by-month") {
        return [
          { month: "2026-11", outlet_name: "Front Office", revenue: 900_000_000 },
          { month: "2026-12", outlet_name: "Front Office", revenue: 980_000_000 },
          { month: "2027-01", outlet_name: "Front Office", revenue: 140_000_000 },
        ];
      }
      if (keyParts[0] === "revenue-by-day" && keyParts[1] === "2026") {
        return isoRange("2026-12-01", "2026-12-31").map((sale_date) => ({
          sale_date,
          outlet_name: "Front Office",
          revenue: 31_600_000,
        }));
      }
      if (keyParts[0] === "purchase-charts-v2") {
        return { months: [], days: [], divisions: [], suppliersByDivision: {}, lastDay: null };
      }
      if (keyParts[0] === "menu-activity") {
        return { rows: [], lastDay: "2026-12-31", rules: { deadDays: 90, slowDays: 30, slowBelow: 5 } };
      }
      return [];
    });

    const dash = await getUnifiedDashboardData({ mode: "month", month: "2026-12" });
    expect(dash.revenueCharts?.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
    expect(dash.revenueCharts?.lastDay).toBe("2026-12-31");
    const html = renderToStaticMarkup(
      createElement(RevenueTrend, { charts: dash.revenueCharts!, outlets: ["Front Office"] }),
    );
    expect(html).toContain("Des 26");
    expect(html).not.toContain("Jan 27");
  });

  it("getUnifiedDashboardData memuat getHkItems & getHkMovements secara O(1) per periodMonth lewat getStoreMonths tanpa pemindaian lintas tahun", async () => {
    vi.setSystemTime(new Date("2027-01-05T02:00:00Z"));
    const janMeeting = {
      id: "m-jan",
      meeting_date: "2027-01-05",
      period_start: "2027-01-01",
      period_end: "2027-01-05",
      revenue_source: "fo",
      total_revenue: 150_000_000,
      total_purchase: 40_000_000,
      total_inventory: 0,
      inventory_filename: "(Belum diunggah)",
    };
    mocks.currentUser.mockResolvedValue({
      id: "u-awi",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "awi",
    });
    mocks.getPresentationData.mockResolvedValueOnce({
      allMeetings: [janMeeting],
      data: {
        meeting: janMeeting,
        outlets: [{ outlet_name: "Front Office", revenue_amount: 150_000_000, revenue_available: true }],
        suppliers: [],
        purchaseGroups: [],
        outletItems: [],
        previous: null,
        range: {
          revenueSource: "fo",
          revenueNotes: [],
          missingOutlets: [],
          purchaseNotes: [],
          salesCoverage: [{ start: "2027-01-01", end: "2027-01-05" }],
          purchaseCoverage: [{ start: "2027-01-01", end: "2027-01-05" }],
          journalFilename: null,
        },
      },
      matchedCount: 1,
      mode: "month",
      selectedMeetingId: "m-jan",
      startDate: "2027-01-01",
      endDate: "2027-01-05",
      month: "2027-01",
    });
    mocks.withPropertySupabaseCache.mockImplementation(async ({ keyParts }: { keyParts: string[] }) => {
      if (keyParts[0] === "purchase-charts-v2") {
        return { months: [], days: [], divisions: [], suppliersByDivision: {}, lastDay: null };
      }
      if (keyParts[0] === "menu-activity") {
        return { rows: [], lastDay: "2027-01-05", rules: { deadDays: 90, slowDays: 30, slowBelow: 5 } };
      }
      return [];
    });

    const multiYearMonths = [
      "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01",
      "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01",
      "2027-01-01",
    ];
    mocks.getStoreMonths.mockResolvedValue(multiYearMonths);
    mocks.getHkItems.mockImplementation(async (_prop: string, store: string, month?: string) => {
      if (store === "hk" && month === "2027-01-01") {
        return [
          {
            period_month: "2027-01-01",
            item_code: "3301001",
            item_name: "Sabun Mandi",
            unit: "Pcs",
            stock_awal: 100,
            total_in: 0,
            total_out: 10,
            stock_akhir: 90,
            average_price: 5_000,
            stock_value: 450_000,
          },
        ];
      }
      return [];
    });
    mocks.getHkMovements.mockImplementation(async (_prop: string, store: string, month?: string) => {
      if (store === "hk" && month === "2027-01-01") {
        return [
          {
            period_month: "2027-01-01",
            movement_date: "2027-01-04",
            item_code: "3301001",
            day: 4,
            qty_in: 0,
            qty_out: 10,
            location: "Kamar",
          },
        ];
      }
      return [];
    });

    const dash = await getUnifiedDashboardData({ mode: "month", month: "2027-01" });

    // Setiap pemanggilan getHkItems & getHkMovements wajib menyertakan periodMonth spesifik ("2027-01-01"), bukan undefined
    expect(mocks.getStoreMonths).toHaveBeenCalledWith("prop-1", "hk");
    expect(mocks.getHkItems).toHaveBeenCalled();
    expect(mocks.getHkMovements).toHaveBeenCalled();
    for (const call of mocks.getHkItems.mock.calls) {
      expect(call[2]).toBe("2027-01-01");
    }
    for (const call of mocks.getHkMovements.mock.calls) {
      expect(call[2]).toBe("2027-01-01");
    }
    expect(dash.hkLinked).toBe(true);
    expect(dash.hkTotalStockValue).toBe(450_000);
    expect(dash.hkTotalUsageCost).toBe(50_000);

    // Uji helper murni selectDashboardStoreMonths untuk lintas tahun, bulan belum dibuka, dan kosong
    expect(
      selectDashboardStoreMonths(multiYearMonths, "2026-12-25", "2027-01-05"),
    ).toEqual(["2026-12-01", "2027-01-01"]);
    expect(
      selectDashboardStoreMonths(["2026-11-01", "2026-12-01"], "2027-01-01", "2027-01-05"),
    ).toEqual(["2026-12-01"]);
    expect(
      selectDashboardStoreMonths(["2026-11-01", "2026-12-01", "2027-01-01"], "2026-11-01", "2026-11-30", {
        extraMonths: ["2027-01-01"],
      }),
    ).toEqual(["2026-11-01", "2027-01-01"]);
    expect(selectDashboardStoreMonths([], "2027-01-01", "2027-01-05")).toEqual([]);
  });
});
