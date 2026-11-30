import { describe, expect, it } from "vitest";
import {
  aggregatePurchaseDays,
  buildGrossMarginData,
  grossMarginChartPoints,
  isFnbOutlet,
  type PurchaseDayRow,
} from "./gross-margin";
import type { RevenueCharts } from "./revenue-trend";

const iso = (offset: number, start = "2026-11-01"): string => {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

const revDay = (date: string, total: number): RevenueCharts["days"][number] => ({
  date,
  outlets: { "Front Office": total },
});

describe("aggregatePurchaseDays: mengelompokkan baris pembelian harian dan porsi Food & Beverage", () => {
  it("menjumlahkan beberapa baris pada tanggal yang sama dan memisahkan kode Food (1xx) serta Beverage (2xx)", () => {
    const result = aggregatePurchaseDays([
      { receive_date: "2026-11-04", amount: "1200000", art_no: "001100005" },
      { receive_date: "2026-11-03", amount: 5_000_000, art_no: "002200004" },
      { receive_date: "2026-11-03", amount: "3500000", art_no: "004451001" },
      { receive_date: "2026-11-04", amount: 800_000, art_no: "3010001" },
      { receive_date: "2026-11-04", amount: 500_000, art_no: null },
    ]);

    expect(result).toEqual([
      { date: "2026-11-03", amount: 8_500_000, fnbAmount: 5_000_000 },
      { date: "2026-11-04", amount: 2_500_000, fnbAmount: 1_200_000 },
    ]);
  });
});

describe("grossMarginChartPoints: titik harian dan mingguan dengan dukungan margin negatif jujur", () => {
  it("mempertahankan margin negatif tanpa menjepit ke nol dan membandingkan terhadap hari pekan yang sama minggu lalu", () => {
    const revenueDays = [
      revDay("2026-11-01", 20_000_000),
      revDay("2026-11-02", 15_000_000),
      revDay("2026-11-03", 10_000_000),
      revDay("2026-11-08", 30_000_000),
      revDay("2026-11-09", 12_000_000),
      revDay("2026-11-10", 14_000_000),
    ];
    const purchaseDays: PurchaseDayRow[] = [
      { date: "2026-11-01", amount: 10_000_000 }, // margin +10 jt
      { date: "2026-11-02", amount: 25_000_000 }, // margin -10 jt (negatif!)
      { date: "2026-11-03", amount: 10_000_000 }, // margin 0
      // 2026-11-08: 0 purchase receipts -> margin +30 jt vs +10 jt (+200%)
      { date: "2026-11-09", amount: 2_000_000 }, // margin +10 jt vs baseline -10 jt -> changePct null (baseline <= 0)
      { date: "2026-11-10", amount: 19_000_000 }, // margin -5 jt vs baseline 0 -> changePct null
    ];

    const res = grossMarginChartPoints({
      revenueDays,
      purchaseDays,
      start: "2026-11-01",
      end: "2026-11-10",
      extendRunningMonth: false,
    });

    expect(res.unit).toBe("hari");
    expect(res.points).toHaveLength(10);

    // 2 Nov: negative margin preserved without clamping
    expect(res.points[1]).toMatchObject({
      start: "2026-11-02",
      revenue: 15_000_000,
      purchase: 25_000_000,
      grossMargin: -10_000_000,
      value: -10_000_000,
    });
    expect(res.points[1].marginPct).toBeCloseTo(-66.6667, 3);

    // 8 Nov: 0 purchase on day with revenue -> margin +30 jt vs 1 Nov (+10 jt) = +200%
    expect(res.points[7]).toMatchObject({
      start: "2026-11-08",
      revenue: 30_000_000,
      purchase: 0,
      grossMargin: 30_000_000,
      against: "Minggu 1 Nov",
    });
    expect(res.points[7].marginPct).toBeCloseTo(100, 6);
    expect(res.points[7].changePct).toBeCloseTo(200, 6);

    // 9 Nov: previous weekday margin was negative (-10 jt), so changePct must stay null (no sign flip)
    expect(res.points[8].grossMargin).toBe(10_000_000);
    expect(res.points[8].changePct).toBeNull();
    expect(res.points[8].against).toBeNull();

    // 10 Nov: negative margin (-5 jt) vs previous weekday 0 -> changePct null
    expect(res.points[9].grossMargin).toBe(-5_000_000);
    expect(res.points[9].changePct).toBeNull();
  });

  it("memperpanjang bulan berjalan hingga akhir bulan dengan titik kosong null seperti HeroChart Total revenue", () => {
    const revenueDays = Array.from({ length: 29 }, (_, i) => revDay(iso(i, "2026-11-01"), 30_000_000));
    const purchaseDays = Array.from({ length: 29 }, (_, i) => ({ date: iso(i, "2026-11-01"), amount: 8_000_000 }));

    const res = grossMarginChartPoints({
      revenueDays,
      purchaseDays,
      start: "2026-11-01",
      end: "2026-11-29",
      lastDay: "2026-11-29",
    });

    expect(res.unit).toBe("hari");
    expect(res.points).toHaveLength(30);
    expect(res.lastIndex).toBe(28);
    expect(res.points[28].grossMargin).toBe(22_000_000);
    expect(res.points[29]).toMatchObject({
      start: "2026-11-30",
      revenue: null,
      purchase: null,
      grossMargin: null,
      value: null,
      marginPct: null,
      changePct: null,
    });
  });

  it("mengelompokkan rentang > 62 hari (1 Jan s.d. 31 Des) menjadi bucket mingguan dan tidak membandingkan pekan terpotong", () => {
    // 333 days (1 Jan - 29 Nov 2026), with week 2 (5-11 Jan) negative to prove negative buckets survive aggregation
    const revenueDays = Array.from({ length: 333 }, (_, i) => {
      const date = iso(i, "2026-01-01");
      const inWeek2 = date >= "2026-01-05" && date <= "2026-01-11";
      return revDay(date, inWeek2 ? 10_000_000 : 40_000_000);
    });
    const purchaseDays = Array.from({ length: 333 }, (_, i) => {
      const date = iso(i, "2026-01-01");
      const inWeek2 = date >= "2026-01-05" && date <= "2026-01-11";
      return { date, amount: inWeek2 ? 15_000_000 : 10_000_000 };
    });

    const res = grossMarginChartPoints({
      revenueDays,
      purchaseDays,
      start: "2026-01-01",
      end: "2026-12-31",
      lastDay: "2026-11-29",
    });

    expect(res.unit).toBe("minggu");
    // 2026 has 53 Monday-Sunday buckets (1-4 Jan through 28-31 Des)
    expect(res.points).toHaveLength(53);
    // First bucket is cut (Thu 1 Jan - Sun 4 Jan = 4 days) -> no changePct
    expect(res.points[0]).toMatchObject({
      start: "2026-01-01",
      end: "2026-01-04",
      grossMargin: 120_000_000,
      changePct: null,
    });
    // Second bucket (5-11 Jan) is negative (-35 jt) and previous week was cut -> changePct null
    expect(res.points[1]).toMatchObject({
      start: "2026-01-05",
      end: "2026-01-11",
      revenue: 70_000_000,
      purchase: 105_000_000,
      grossMargin: -35_000_000,
      value: -35_000_000,
      changePct: null,
    });
    // Third bucket (12-18 Jan): previous full week was negative (-35 jt), so changePct stays null
    expect(res.points[2].grossMargin).toBe(210_000_000);
    expect(res.points[2].changePct).toBeNull();
    // Fourth bucket (19-25 Jan): previous full week was +210 jt -> 0% change
    expect(res.points[3].changePct).toBeCloseTo(0, 6);
    expect(res.points[3].against).toBe("12–18 Jan");
    // December buckets (index 48..52) have null values
    expect(res.lastIndex).toBe(47);
    expect(res.points[48].grossMargin).toBeNull();
    // Total of all buckets equals exact sum of (revenue - purchase)
    const sumBuckets = res.points.reduce((s, p) => s + (p.grossMargin ?? 0), 0);
    const expectedTotal = (333 - 7) * 30_000_000 + 7 * -5_000_000;
    expect(sumBuckets).toBe(expectedTotal);
  });
});

describe("buildGrossMarginData: rekonsiliasi angka utama, pembanding MoM, F&B Gross Margin, dan kasus kosong", () => {
  it("menghitung Gross Operating Margin persis Revenue - Purchase beserta MoM, rata-rata, tertinggi, terendah, dan F&B Gross Margin", () => {
    // 1-29 Okt (pembanding) + 1-29 Nov (rentang terpilih)
    const octRevDays = Array.from({ length: 29 }, (_, i) => revDay(iso(i, "2026-10-01"), 20_000_000)); // 580 jt
    const novRevDays = Array.from({ length: 29 }, (_, i) => {
      const date = iso(i, "2026-11-01");
      if (date === "2026-11-03") return revDay(date, 10_000_000);
      if (date === "2026-11-28") return revDay(date, 120_000_000);
      return revDay(date, 30_000_000);
    });
    const octPurDays: PurchaseDayRow[] = Array.from({ length: 29 }, (_, i) => ({
      date: iso(i, "2026-10-01"),
      amount: 10_000_000, // 290 jt -> Oct margin = 290 jt (50%)
    }));
    const novPurDays: PurchaseDayRow[] = Array.from({ length: 29 }, (_, i) => {
      const date = iso(i, "2026-11-01");
      if (date === "2026-11-03") return { date, amount: 28_000_000 }; // -18 jt
      if (date === "2026-11-28") return { date, amount: 2_000_000 }; // +118 jt
      return { date, amount: 8_000_000 };
    });

    const totalRevenue = 1_001_561_520;
    const totalPurchase = 266_758_880;
    const data = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-11-29",
      totalRevenue,
      totalPurchase,
      revenueDays: [...octRevDays, ...novRevDays],
      revenueLastDay: "2026-11-29",
      purchaseDays: [...octPurDays, ...novPurDays],
      purchaseCoverage: [{ start: "2026-10-01", end: "2026-11-29" }],
      previousRevenue: { start: "2026-10-01", end: "2026-10-29", outlets: { "Front Office": 580_000_000 } },
      outlets: [
        { outlet_name: "d'Bar Karaoke & DBC", revenue_amount: 347_637_000, revenue_available: true },
        { outlet_name: "Front Office", revenue_amount: 328_547_960, revenue_available: true },
        { outlet_name: "Sunset Grill", revenue_amount: 148_899_360, revenue_available: true },
        { outlet_name: "d'Bistro", revenue_amount: 129_810_800, revenue_available: true },
        { outlet_name: "d'Spa", revenue_amount: 29_176_400, revenue_available: true },
        { outlet_name: "Souvenir Shop & SR", revenue_amount: 17_490_000, revenue_available: true },
      ],
      purchaseGroups: [
        { main: "Engineering", total: 86_827_707 },
        { main: "Food", total: 84_275_924 },
        { main: "Beverage", total: 64_190_324 },
        { main: "Operating Supplies", total: 31_464_925 },
      ],
    });

    expect(data.totalGrossMargin).toBe(734_802_640);
    expect(data.marginPct).toBeCloseTo(73.3657, 3);
    expect(data.purchaseRatioPct).toBeCloseTo(26.6343, 3);
    expect(data.previousRevenue).toBe(580_000_000);
    expect(data.previousPurchase).toBe(290_000_000);
    expect(data.previousGrossMargin).toBe(290_000_000);
    expect(data.previousMarginPct).toBeCloseTo(50, 6);
    expect(data.previousRangeLabel).toBe("1–29 Okt 2026");
    expect(data.changePct).toBeCloseTo(((734_802_640 - 290_000_000) / 290_000_000) * 100, 4);
    expect(data.activeDays).toBe(29);
    expect(data.avgPerDay).toBeCloseTo(734_802_640 / 29, 2);
    expect(data.purchaseCovered).toBe(true);
    expect(data.dataUntil).toBe("2026-11-29");
    expect(data.bestPoint).toMatchObject({ start: "2026-11-28", grossMargin: 118_000_000 });
    expect(data.lowestPoint).toMatchObject({ start: "2026-11-03", grossMargin: -18_000_000 });
    expect(data.fnbGrossMargin).not.toBeNull();
    expect(data.fnbGrossMargin!.revenue).toBe(626_347_160);
    expect(data.fnbGrossMargin!.purchase).toBe(148_466_248);
    expect(data.fnbGrossMargin!.grossMargin).toBe(477_880_912);
    expect(data.fnbGrossMargin!.marginPct).toBeCloseTo(76.2965, 3);
    expect(data.fnbGrossMargin!.purchaseRatioPct).toBeCloseTo(23.7035, 3);
  });

  it("menolak perbandingan MoM bila periode sebelumnya belum tercakup pembelian harian (Zero Mock Data)", () => {
    const data = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-11-10",
      totalRevenue: 200_000_000,
      totalPurchase: 50_000_000,
      revenueDays: [
        ...Array.from({ length: 10 }, (_, i) => revDay(iso(i, "2026-10-01"), 18_000_000)),
        ...Array.from({ length: 10 }, (_, i) => revDay(iso(i, "2026-11-01"), 20_000_000)),
      ],
      purchaseDays: Array.from({ length: 10 }, (_, i) => ({ date: iso(i, "2026-11-01"), amount: 5_000_000 })),
      purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-10" }],
      previousRevenue: { start: "2026-10-01", end: "2026-10-10", outlets: { "Front Office": 180_000_000 } },
    });

    expect(data.previousGrossMargin).toBeNull();
    expect(data.previousMarginPct).toBeNull();
    expect(data.previousRangeLabel).toBeNull();
    expect(data.changePct).toBeNull();
  });

  it("menangani revenue = 0, revenue = null, dan purchase kosong secara jujur tanpa NaN atau angka tiruan", () => {
    // Case 1: revenue = 0, purchase > 0
    const zeroRev = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-11-02",
      totalRevenue: 0,
      totalPurchase: 12_000_000,
      revenueDays: [revDay("2026-11-01", 0), revDay("2026-11-02", 0)],
      purchaseDays: [{ date: "2026-11-01", amount: 12_000_000 }],
      purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-02" }],
    });
    expect(zeroRev.totalGrossMargin).toBe(-12_000_000);
    expect(zeroRev.marginPct).toBeNull();
    expect(zeroRev.purchaseRatioPct).toBeNull();
    expect(zeroRev.purchaseCovered).toBe(true);
    expect(zeroRev.fnbGrossMargin).toBeNull();

    // Case 2: revenue = null (no revenue source) & purchase kosong
    const empty = buildGrossMarginData({
      start: "2026-12-01",
      end: "2026-12-31",
      totalRevenue: null,
      totalPurchase: 0,
      revenueDays: [],
      purchaseDays: [],
      purchaseCoverage: [],
    });
    expect(empty.totalGrossMargin).toBeNull();
    expect(empty.marginPct).toBeNull();
    expect(empty.purchaseRatioPct).toBeNull();
    expect(empty.avgPerDay).toBeNull();
    expect(empty.activeDays).toBe(0);
    expect(empty.purchaseCovered).toBe(false);
    expect(empty.dataUntil).toBeNull();
    expect(empty.bestPoint).toBeNull();
    expect(empty.lowestPoint).toBeNull();
    expect(empty.fnbGrossMargin).toBeNull();

    // Case 3: revenue = null even if purchaseDays exist -> chart points & extremes stay null (Zero Mock Data)
    const purOnlyNoRev = buildGrossMarginData({
      start: "2026-12-01",
      end: "2026-12-03",
      totalRevenue: null,
      totalPurchase: 9_000_000,
      revenueDays: [],
      purchaseDays: [{ date: "2026-12-01", amount: 9_000_000 }],
      purchaseCoverage: [{ start: "2026-12-01", end: "2026-12-03" }],
    });
    expect(purOnlyNoRev.totalGrossMargin).toBeNull();
    expect(purOnlyNoRev.bestPoint).toBeNull();
    expect(purOnlyNoRev.lowestPoint).toBeNull();
    expect(purOnlyNoRev.points.every((p) => p.grossMargin === null)).toBe(true);

    // Case 4: quiet single day inside purchaseCoverage with 0 receipts -> purchaseCovered true, purchase 0
    const quietSunday = buildGrossMarginData({
      start: "2026-11-08",
      end: "2026-11-08",
      totalRevenue: 28_357_875,
      totalPurchase: 0,
      revenueDays: [revDay("2026-11-08", 28_357_875)],
      purchaseDays: [
        { date: "2026-11-07", amount: 2_334_000 },
        { date: "2026-11-09", amount: 5_000_000 },
      ],
      purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-29" }],
    });
    expect(quietSunday.purchaseCovered).toBe(true);
    expect(quietSunday.totalGrossMargin).toBe(28_357_875);
    expect(quietSunday.marginPct).toBeCloseTo(100, 6);
    expect(quietSunday.points[0]).toMatchObject({ revenue: 28_357_875, purchase: 0, grossMargin: 28_357_875 });

    // Case 5: revenue present, purchase belum pernah diunggah -> purchaseCovered false, fnbGrossMargin null
    const noPurchase = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-11-05",
      totalRevenue: 100_000_000,
      totalPurchase: 0,
      revenueDays: Array.from({ length: 5 }, (_, i) => revDay(iso(i, "2026-11-01"), 20_000_000)),
      purchaseDays: [],
      purchaseCoverage: [],
      outlets: [{ outlet_name: "d'Bistro", revenue_amount: 40_000_000, revenue_available: true }],
      purchaseGroups: [],
    });
    expect(noPurchase.totalGrossMargin).toBe(100_000_000);
    expect(noPurchase.purchaseCovered).toBe(false);
    expect(noPurchase.fnbGrossMargin).toBeNull();
  });

  it("mengembalikan fnbGrossMargin = null bila salah satu outlet F&B tidak tersedia pada rentang terpilih", () => {
    const partial = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-11-05",
      totalRevenue: 100_000_000,
      totalPurchase: 30_000_000,
      revenueDays: Array.from({ length: 5 }, (_, i) => revDay(iso(i, "2026-11-01"), 20_000_000)),
      purchaseDays: Array.from({ length: 5 }, (_, i) => ({ date: iso(i, "2026-11-01"), amount: 6_000_000 })),
      purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-05" }],
      outlets: [
        { outlet_name: "d'Bistro", revenue_amount: 30_000_000, revenue_available: true },
        { outlet_name: "Sunset Grill", revenue_amount: 0, revenue_available: false },
      ],
      purchaseGroups: [
        { main: "Food", total: 10_000_000 },
        { main: "Beverage", total: 5_000_000 },
      ],
    });
    expect(partial.fnbGrossMargin).toBeNull();
    expect(isFnbOutlet("Room Service")).toBe(true);
    expect(isFnbOutlet("Banquet")).toBe(true);
    expect(isFnbOutlet("d'Bar Karaoke & DBC")).toBe(true);
    expect(isFnbOutlet("Front Office")).toBe(false);
    expect(isFnbOutlet("d'Spa")).toBe(false);
  });

  it("menghitung avgPerDay berdasarkan hari berdata (dataUntil) saat rentang melampaui data aktual (1 Nov - 31 Des)", () => {
    const novRev = Array.from({ length: 29 }, (_, i) => revDay(iso(i, "2026-11-01"), 30_000_000));
    const novPur = Array.from({ length: 29 }, (_, i) => ({ date: iso(i, "2026-11-01"), amount: 10_000_000 }));
    const data = buildGrossMarginData({
      start: "2026-11-01",
      end: "2026-12-31",
      totalRevenue: 870_000_000,
      totalPurchase: 290_000_000,
      revenueDays: novRev,
      revenueLastDay: "2026-11-29",
      purchaseDays: novPur,
      purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-29" }],
    });

    expect(data.unit).toBe("hari");
    expect(data.points).toHaveLength(61);
    expect(data.dataUntil).toBe("2026-11-29");
    expect(data.activeDays).toBe(29);
    expect(data.avgPerDay).toBeCloseTo(580_000_000 / 29, 2);
    expect(data.purchaseCovered).toBe(true);
  });
});
