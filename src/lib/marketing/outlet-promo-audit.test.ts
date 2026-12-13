import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OutletPromoAudit } from "@/components/marketing/outlet-promo-audit";
import type { RevenueCharts } from "@/lib/dashboard/revenue-trend";
import {
  buildOutletPromoPanels,
  effectSentence,
  eventRevenueEffect,
  periodComparisonWindow,
  promoEffect,
  promoMenuEffect,
  promoSpan,
  summarizeOutletPromoSignals,
  type OutletSalesLine,
  type OwnPromoRow,
} from "./outlet-promo-audit";
import type { OutletCatalogMenu } from "./outlet-promo-parse";

const row = (over: Partial<OwnPromoRow>): OwnPromoRow => ({
  id: "p1",
  outlet: "dbistro",
  entryKind: "promo",
  title: "Nikmati Soft Buntut Sate Maranggi, Bebek Goreng Cabe Ijo, dan Sop Buntut dengan diskon 20%.",
  source: "Instagram (Meta)",
  url: "https://www.instagram.com/p/DgJzdhEy2FD/",
  origin: "postingan",
  start: "2026-11-01",
  end: "2026-11-30",
  firstSeen: "2026-11-03",
  lastSeen: "2026-11-27",
  ...over,
});

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Revenue per hari per outlet dari `from` sampai `to`; nilai dihitung dari tanggal supaya hasil uji bisa dihitung ulang. */
function charts(from: string, to: string, value: (date: string, outlet: string) => number, outlets: string[]): RevenueCharts {
  const days: RevenueCharts["days"] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, outlets: Object.fromEntries(outlets.map((o) => [o, value(d, o)])) });
  return { months: [], days, categories: [], lastDay: to };
}

describe("promoSpan", () => {
  it("periode tertulis dipakai apa adanya", () => {
    expect(promoSpan(row({}))).toEqual({ from: "2026-11-01", to: "2026-11-30", basis: "tertulis" });
  });

  it("postingan tanpa tanggal berakhir dinilai 7 hari sejak tayang", () => {
    expect(promoSpan(row({ origin: "postingan", start: "2026-11-16", end: null }))).toEqual({ from: "2026-11-16", to: "2026-11-22", basis: "tayang" });
  });

  it("postingan dengan periode tertulis (21–30 Nov) memakai rentang tertulisnya", () => {
    expect(promoSpan(row({ origin: "postingan", start: "2026-11-21", end: "2026-11-30" }))).toEqual({
      from: "2026-11-21",
      to: "2026-11-30",
      basis: "tertulis",
    });
  });

  it("penawaran situs tanpa tanggal memakai rentang saat terlihat di situs, sampai hilang dari situs bila sudah berakhir", () => {
    expect(promoSpan(row({ origin: "situs", start: "2026-11-27", end: null, firstSeen: "2026-11-03", lastSeen: "2026-11-27" }))).toEqual({
      from: "2026-11-03",
      to: "2026-11-27",
      basis: "terlihat",
    });
    expect(promoSpan(row({ origin: "situs", start: "2026-11-20", end: "2026-11-21", firstSeen: "2026-11-03", lastSeen: "2026-11-20" }))).toEqual({
      from: "2026-11-03",
      to: "2026-11-21",
      basis: "terlihat",
    });
  });
});

describe("periodComparisonWindow (aturan tunggal previousPeriodMeta seragam dengan PDF Insight Pasar)", () => {
  it("menyelaraskan 1–29 Nov -> 3–31 Okt (29 hari), 1–25 Nov -> 7–31 Okt (25 hari), dan bulan penuh -> bulan penuh sebelumnya", () => {
    expect(periodComparisonWindow("2026-11-01", "2026-11-29")).toMatchObject({
      from: "2026-10-03",
      to: "2026-10-31",
      days: 29,
      activeDays: 29,
      label: "03/10/2026 – 31/10/2026 (29 hari)",
    });
    expect(periodComparisonWindow("2026-11-01", "2026-11-25")).toMatchObject({
      from: "2026-10-07",
      to: "2026-10-31",
      days: 25,
      activeDays: 25,
      label: "07/10/2026 – 31/10/2026 (25 hari)",
    });
    expect(periodComparisonWindow("2026-10-01", "2026-10-31")).toMatchObject({
      from: "2026-09-01",
      to: "2026-09-30",
      days: 30,
      activeDays: 31,
      label: "01/09/2026 – 30/09/2026 (30 hari)",
    });
    expect(periodComparisonWindow("2026-11-01", "2026-11-30")).toMatchObject({
      from: "2026-10-01",
      to: "2026-10-31",
      days: 31,
      activeDays: 30,
      label: "01/10/2026 – 31/10/2026 (31 hari)",
    });
    expect(periodComparisonWindow("2026-09-01", "2026-11-29")).toMatchObject({
      from: "2026-06-03",
      to: "2026-08-31",
      days: 90,
      activeDays: 90,
    });
    expect(periodComparisonWindow("2026-11-04", "2026-11-06")).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-03",
      days: 3,
      activeDays: 3,
      label: "01/11/2026 – 03/11/2026 (3 hari)",
    });
  });
});

describe("promoEffect (total harian outlet dengan jendela pembanding seragam)", () => {
  const byDay = (from: string, to: string, f: (d: string) => number) => {
    const m = new Map<string, number>();
    for (let d = from; d <= to; d = addDays(d, 1)) m.set(d, f(d));
    return m;
  };
  const nov29Compare = { from: "2026-10-03", to: "2026-10-31" };

  it("membandingkan rata-rata harian selama promo terhadap rata-rata harian periode pembanding seragam (bebas duration fallacy)", () => {
    const days = byDay("2026-10-01", "2026-11-25", (d) => (d >= "2026-11-21" ? 1_200_000 : 1_000_000));
    const e = promoEffect(days, { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" }, "2026-11-25", nov29Compare);
    expect(e.state).toBe("sementara");
    expect(e.comparisonBasis).toBe("periode");
    expect([e.promoFrom, e.promoTo, e.promoDays, e.promoDataDays]).toEqual(["2026-11-21", "2026-11-25", 5, 5]);
    expect([e.beforeFrom, e.beforeTo, e.beforeDataDays]).toEqual(["2026-10-03", "2026-10-31", 29]);
    expect(e.promoAvg).toBeCloseTo(1_200_000, 6);
    expect(e.beforeAvg).toBeCloseTo(1_000_000, 6);
    // 5 hari @ 1,2 jt/hari vs 29 hari @ 1,0 jt/hari -> +20% (bukan raw total 6 jt vs 29 jt!).
    expect(e.changePct).toBeCloseTo(20, 6);
  });

  it("postingan 7 hari yang sudah lengkap dinilai terhadap rata-rata harian periode pembanding seragam", () => {
    const days = byDay("2026-10-01", "2026-11-24", (d) => (d >= "2026-11-16" ? 900_000 : 1_000_000));
    const e = promoEffect(days, { from: "2026-11-16", to: "2026-11-22", basis: "tayang" }, "2026-11-24", nov29Compare);
    expect(e.state).toBe("dinilai");
    expect([e.beforeFrom, e.beforeTo, e.beforeDataDays]).toEqual(["2026-10-03", "2026-10-31", 29]);
    expect(e.changePct).toBeCloseTo(-10, 6);
  });

  it("promo yang mulai sesudah data kasir terakhir menunggu data, tanpa angka", () => {
    const e = promoEffect(byDay("2026-10-01", "2026-11-24", () => 1), { from: "2026-11-26", to: "2026-11-30", basis: "tertulis" }, "2026-11-24", nov29Compare);
    expect(e.state).toBe("menunggu");
    expect([e.promoAvg, e.beforeAvg, e.changePct]).toEqual([null, null, null]);
  });

  it("tanpa data kasir pada periode pembanding mengembalikan tanpa-pembanding tanpa persentase", () => {
    const e = promoEffect(byDay("2026-11-16", "2026-11-24", () => 1_000_000), { from: "2026-11-16", to: "2026-11-22", basis: "tayang" }, "2026-11-24", nov29Compare);
    expect(e.state).toBe("tanpa-pembanding");
    expect(e.promoAvg).toBe(1_000_000);
    expect(e.beforeDataDays).toBe(0);
    expect(e.changePct).toBeNull();
  });
});

describe("promoMenuEffect (berbasis menu terjual kasir VHP + pembanding periode seragam)", () => {
  const outletDays = new Set<string>();
  for (let d = "2026-10-01"; d <= "2026-11-25"; d = addDays(d, 1)) outletDays.add(d);
  const nov29Compare = { from: "2026-10-03", to: "2026-10-31" };

  it("menghitung perubahan laju harian (bukan raw total lintas durasi berbeda) terhadap periode pembanding seragam 3–31 Okt 2026", () => {
    // 5 hari promo (21-25 Nov) laku 5 porsi = 1,0 porsi/hari; 29 hari pembanding (3-31 Okt) laku 29 porsi = 1,0 porsi/hari -> changePct = 0%!
    const lines: OutletSalesLine[] = [
      { saleDate: "2026-10-10", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 15, amount: 48_000_000, source: "pos" },
      { saleDate: "2026-10-25", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 14, amount: 44_800_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 5, amount: 16_000_000, source: "pos" },
      // Item di luar periode pembanding (1 Okt & 15 Nov) atau menu lain tidak boleh ikut terhitung.
      { saleDate: "2026-10-01", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 20, amount: 64_000_000, source: "pos" },
      { saleDate: "2026-11-15", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 10, amount: 32_000_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 90, amount: 2_250_000, source: "pos" },
    ];
    const e = promoMenuEffect({
      lines,
      outletDataDays: outletDays,
      match: { scope: "menu", scopeLabel: null, matchedDescriptions: ["DBC MARTEL VSOP BOTTLE"], unitLabel: "porsi" },
      span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-25",
    });
    expect(e.state).toBe("sementara");
    expect(e.comparisonBasis).toBe("periode");
    expect(e.isPartial).toBe(true);
    expect([e.promoFrom, e.promoTo, e.promoDataDays]).toEqual(["2026-11-21", "2026-11-25", 5]);
    expect([e.beforeFrom, e.beforeTo, e.beforeDataDays]).toEqual(["2026-10-03", "2026-10-31", 29]);
    expect(e.promoQty).toBe(5);
    expect(e.beforeQty).toBe(29);
    expect(e.promoAvgQty).toBeCloseTo(1, 6);
    expect(e.beforeAvgQty).toBeCloseTo(1, 6);
    expect(e.changePct).toBeCloseTo(0, 6);
    expect(e.matchedMenus).toEqual(["DBC MARTEL VSOP BOTTLE"]);
  });

  it("menghitung persentase kenaikan dari laju harian (2 porsi/4 hari = 0,5/hari vs 7 porsi/29 hari = 0,2414/hari -> +107,1%)", () => {
    const lines: OutletSalesLine[] = [
      { saleDate: "2026-10-05", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 3, amount: 6_588_000, source: "pos" },
      { saleDate: "2026-10-18", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 3, amount: 6_588_000, source: "pos" },
      { saleDate: "2026-10-31", outletName: "d'Bar Karaoke & DBC", description: "DBC VSOP PACKAGE MAX", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 3_276_000, source: "pos" },
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
    ];
    const e = promoMenuEffect({
      lines,
      outletDataDays: outletDays,
      match: {
        scope: "menu",
        scopeLabel: null,
        matchedDescriptions: ["CR 12 PACKAGE", "DBC VSOP PACKAGE MAX"],
        unitLabel: "porsi",
      },
      span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-24",
    });
    expect(e.state).toBe("sementara");
    expect(e.comparisonBasis).toBe("periode");
    expect([e.beforeFrom, e.beforeTo, e.beforeDataDays]).toEqual(["2026-10-03", "2026-10-31", 29]);
    expect(e.promoQty).toBe(2);
    expect(e.beforeQty).toBe(7);
    expect(e.changePct).toBeCloseTo(((2 / 4 - 7 / 29) / (7 / 29)) * 100, 6);
    const sentence = effectSentence(e, "2026-11-24");
    expect(sentence).toContain("periode pembanding 03/10/2026 – 31/10/2026");
    expect(sentence).toContain("0,24 porsi/hari");
    expect(sentence).not.toContain("4 pekan sebelum promo");
    expect(sentence).not.toContain("—");
  });

  it("melaporkan baru-terjual (bukan tanpa-pembanding) saat 0 porsi pada periode pembanding sementara kasir punya data", () => {
    const lines: OutletSalesLine[] = [
      { saleDate: "2026-11-25", outletName: "d'Bar Karaoke & DBC", description: "DBC CR18 PACKAGE MAX", category: "Beverage Alcoholic d'Bar", qty: 3, amount: 11_988_000, source: "pos" },
    ];
    const e = promoMenuEffect({
      lines,
      outletDataDays: outletDays,
      match: { scope: "menu", scopeLabel: null, matchedDescriptions: ["DBC CR18 PACKAGE MAX"], unitLabel: "porsi" },
      span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-25",
    });
    expect(e.state).toBe("baru-terjual");
    expect(e.comparisonBasis).toBe("periode");
    expect(e.promoQty).toBe(3);
    expect(e.beforeQty).toBe(0);
    expect(e.beforeDataDays).toBe(29);
    expect(e.changePct).toBeNull();
    const sentence = effectSentence(e, "2026-11-25");
    expect(sentence).toContain("terjual 3 porsi");
    expect(sentence).toContain("0 porsi pada periode pembanding 03/10/2026 – 31/10/2026");
    expect(sentence).not.toContain("Tanpa pembanding");
    expect(sentence).not.toContain("—");
  });

  it("hanya melaporkan tanpa-pembanding ketika benar-benar belum ada data kasir pada periode pembanding (beforeDataDays === 0)", () => {
    const onlyPromoDays = new Set<string>(["2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"]);
    const lines: OutletSalesLine[] = [
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 2_196_000, source: "pos" },
    ];
    const e = promoMenuEffect({
      lines,
      outletDataDays: onlyPromoDays,
      match: { scope: "menu", scopeLabel: null, matchedDescriptions: ["CR 12 PACKAGE"], unitLabel: "porsi" },
      span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-24",
    });
    expect(e.state).toBe("tanpa-pembanding");
    expect(e.beforeDataDays).toBe(0);
    expect(e.beforeQty).toBeNull();
  });

  it("melaporkan menu-tidak-cocok tanpa fallback ke revenue outlet saat tidak ada menu kasir yang cocok", () => {
    const e = promoMenuEffect({
      lines: [],
      outletDataDays: outletDays,
      match: { scope: "tidak-cocok", scopeLabel: null, matchedDescriptions: [], unitLabel: "porsi" },
      span: { from: "2026-11-01", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-25",
    });
    expect(e.state).toBe("menu-tidak-cocok");
    expect(e.beforeFrom).toBe("2026-10-03");
    expect(e.beforeTo).toBe("2026-10-31");
    expect(e.beforeDataDays).toBe(29);
    expect(e.changePct).toBeNull();
    expect(effectSentence(e, "2026-11-25")).toContain("Belum ada nama menu di kasir VHP yang cocok");
  });

  it("memperhitungkan transaksi void (qty dan amount negatif) sebagai pengurang penjualan menu promo", () => {
    const lines: OutletSalesLine[] = [
      { saleDate: "2026-10-15", outletName: "d'Bar Karaoke & DBC", description: "TP CHIVAS REGAL 12 YO", category: "Beverage Alcoholic d'Bar", qty: 29, amount: 102_080_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "TP CHIVAS REGAL 12 YO", category: "Beverage Alcoholic d'Bar", qty: 6, amount: 21_120_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "TP CHIVAS REGAL 12 YO", category: "Beverage Alcoholic d'Bar", qty: -1, amount: -3_520_000, source: "pos" },
    ];
    const e = promoMenuEffect({
      lines,
      outletDataDays: outletDays,
      match: { scope: "menu", scopeLabel: null, matchedDescriptions: ["TP CHIVAS REGAL 12 YO"], unitLabel: "porsi" },
      span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
      comparisonWindow: nov29Compare,
      dataUntil: "2026-11-25",
    });
    expect(e.promoQty).toBe(5);
    expect(e.promoAmount).toBe(17_600_000);
    // 5/5 = 1,0/hari vs 29/29 = 1,0/hari -> 0%
    expect(e.changePct).toBeCloseTo(0, 6);
  });
});

describe("eventRevenueEffect (dampak event terhadap rata-rata hari yang sama dalam periode pembanding seragam)", () => {
  const nov29Compare = { from: "2026-10-03", to: "2026-10-31" };

  it("membandingkan revenue hari event DJ MIRELLA (Jumat 6 Nov) terhadap rata-rata 4 Jumat di 3–31 Okt 2026", () => {
    const byDay = new Map<string, number>([
      ["2026-10-02", 99_000_000], // Jumat di luar jendela 3-31 Okt -> tidak boleh ikut!
      ["2026-10-09", 19_721_000],
      ["2026-10-16", 13_588_000],
      ["2026-10-23", 15_953_000],
      ["2026-10-30", 10_106_000],
      ["2026-11-06", 14_907_000],
    ]);
    const e = eventRevenueEffect(byDay, { from: "2026-11-06", to: "2026-11-06", basis: "tertulis" }, "2026-11-24", nov29Compare);
    expect(e.scope).toBe("event");
    expect(e.comparisonBasis).toBe("hari-sama");
    expect(e.state).toBe("dinilai");
    expect(e.promoAmount).toBe(14_907_000);
    expect(e.beforeFrom).toBe("2026-10-03");
    expect(e.beforeTo).toBe("2026-10-31");
    expect(e.beforeAvg).toBe(14_842_000);
    expect(e.beforeDataDays).toBe(4);
    expect(e.comparedDays).toEqual(["2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30"]);
    expect(e.changePct).toBeCloseTo(((14_907_000 - 14_842_000) / 14_842_000) * 100, 6);

    const sentence = effectSentence(e, "2026-11-24");
    expect(sentence).toContain("Jumat 06/11/2026");
    expect(sentence).toContain("Rp 14.907.000");
    expect(sentence).toContain("rata-rata 4 Jumat pada 03/10/2026 – 31/10/2026");
    expect(sentence).toContain("Rp 14.842.000");
    expect(sentence).not.toContain("—");
  });

  it("event Jumat kedua (13 Nov) tetap memakai 4 Jumat di 3–31 Okt 2026 (tidak tercemar event 6 Nov)", () => {
    const byDay = new Map<string, number>([
      ["2026-10-09", 10_000_000],
      ["2026-10-16", 10_000_000],
      ["2026-10-23", 10_000_000],
      ["2026-10-30", 10_000_000],
      ["2026-11-06", 50_000_000], // Event sebelumnya di periode aktif tidak boleh mencemari pembanding.
      ["2026-11-13", 12_000_000],
    ]);
    const e = eventRevenueEffect(byDay, { from: "2026-11-13", to: "2026-11-13", basis: "tertulis" }, "2026-11-24", nov29Compare);
    expect(e.comparedDays).toEqual(["2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30"]);
    expect(e.beforeAvg).toBe(10_000_000);
    expect(e.changePct).toBeCloseTo(20, 6);
  });

  it("hanya memakai rata-rata harian seluruh hari berdata ketika jendela pembanding < 7 hari dan tidak memuat hari pekan event", () => {
    // Filter 4-6 Nov (3 hari) -> pembanding 1-3 Nov (Minggu, Senin, Selasa): tidak memuat Jumat!
    const byDay = new Map<string, number>([
      ["2026-11-01", 8_000_000],
      ["2026-11-02", 10_000_000],
      ["2026-11-03", 12_000_000],
      ["2026-11-06", 15_000_000],
    ]);
    const e = eventRevenueEffect(byDay, { from: "2026-11-06", to: "2026-11-06", basis: "tertulis" }, "2026-11-24", {
      from: "2026-11-01",
      to: "2026-11-03",
    });
    expect(e.state).toBe("dinilai");
    expect(e.comparisonBasis).toBe("periode");
    expect(e.beforeDataDays).toBe(3);
    expect(e.beforeAvg).toBe(10_000_000);
    expect(e.changePct).toBeCloseTo(50, 6);
    expect(effectSentence(e, "2026-11-24")).toContain("rata-rata 3 hari pada 01/11/2026 – 03/11/2026");
  });

  it("tetap melaporkan tanpa-pembanding jika jendela >= 7 hari memuat hari Jumat di kalender tetapi kasir tidak punya data Jumat", () => {
    const byDay = new Map<string, number>([
      ["2026-10-10", 12_000_000], // Sabtu, bukan Jumat
      ["2026-11-06", 15_000_000],
    ]);
    const e = eventRevenueEffect(byDay, { from: "2026-11-06", to: "2026-11-06", basis: "tertulis" }, "2026-11-24", nov29Compare);
    expect(e.state).toBe("tanpa-pembanding");
    expect(e.comparisonBasis).toBe("hari-sama");
    expect(e.beforeDataDays).toBe(0);
    expect(e.changePct).toBeNull();
  });

  it("melaporkan menunggu bila tanggal event melewati data kasir terakhir (Rainy party 27 Nov vs data 24 Nov)", () => {
    const byDay = new Map<string, number>([["2026-10-30", 15_367_000]]);
    const e = eventRevenueEffect(byDay, { from: "2026-11-27", to: "2026-11-27", basis: "tertulis" }, "2026-11-24", nov29Compare);
    expect(e.scope).toBe("event");
    expect(e.state).toBe("menunggu");
    expect(e.changePct).toBeNull();
    expect(effectSentence(e, "2026-11-24")).toContain("Belum ada data kasir pada hari event 27/11/2026");
  });
});

describe("effectSentence", () => {
  it("menyebut rata-rata per hari, arah, dan periode pembanding seragam tanpa em dash", () => {
    const text = effectSentence(
      {
        state: "dinilai",
        scope: "outlet",
        scopeLabel: null,
        unitLabel: "porsi",
        comparisonBasis: "periode",
        matchedMenus: [],
        isPartial: false,
        promoFrom: "2026-11-16",
        promoTo: "2026-11-22",
        promoDays: 7,
        promoDataDays: 7,
        promoQty: null,
        promoAmount: 7_700_000,
        promoAvgQty: null,
        promoAvg: 1_100_000,
        beforeFrom: "2026-10-03",
        beforeTo: "2026-10-31",
        beforeDataDays: 29,
        beforeQty: null,
        beforeAmount: 29_000_000,
        beforeAvgQty: null,
        beforeAvg: 1_000_000,
        changePct: 10,
      },
      "2026-11-24",
    );
    expect(text).toBe("Rata-rata Rp 1.100.000 per hari selama 16/11/2026 – 22/11/2026, naik 10,0% dari Rp 1.000.000 per hari pada periode pembanding 03/10/2026 – 31/10/2026.");
    expect(text).not.toContain("—");
  });

  it("menyebut data yang belum lengkap dan promo yang belum punya data", () => {
    const base = {
      scope: "outlet" as const,
      scopeLabel: null,
      unitLabel: "porsi" as const,
      comparisonBasis: "periode" as const,
      matchedMenus: [],
      isPartial: true,
      promoFrom: "2026-11-01",
      promoTo: "2026-11-24",
      promoDays: 24,
      promoDataDays: 24,
      promoQty: null,
      promoAmount: null,
      promoAvgQty: null,
      beforeFrom: "2026-10-03",
      beforeTo: "2026-10-31",
      beforeDataDays: 29,
      beforeQty: null,
      beforeAmount: null,
      beforeAvgQty: null,
    };
    expect(effectSentence({ ...base, state: "sementara", promoAvg: 900_000, beforeAvg: 1_000_000, changePct: -10 }, "2026-11-24")).toBe(
      "Rata-rata Rp 900.000 per hari selama 01/11/2026 – 24/11/2026, turun 10,0% dari Rp 1.000.000 per hari pada periode pembanding 03/10/2026 – 31/10/2026. Data kasir baru sampai 24/11/2026.",
    );
    expect(effectSentence({ ...base, state: "menunggu", promoAvg: null, beforeAvg: null, changePct: null }, "2026-11-24")).toBe(
      "Belum ada data kasir sejak promo mulai. Data kasir baru sampai 24/11/2026.",
    );
  });
});

describe("buildOutletPromoPanels", () => {
  const outlets = ["Front Office", "Sunset Grill", "d'Bistro", "d'Bar Karaoke & DBC", "d'Spa", "Souvenir Shop & SR"];
  const data = charts("2026-10-01", "2026-11-25", (_d, o) => (o === "d'Bistro" ? 1_000_000 : 2_000_000), outlets);

  it("Semua Outlet: satu panel per outlet kasir, Dragon Beach Club dan D'Bar digabung karena satu outlet VHP", () => {
    const panels = buildOutletPromoPanels({ charts: data, promos: [], startDate: "2026-11-01", endDate: "2026-11-25", outlet: "all" });
    expect(panels.map((p) => [p.label, p.revenueOutlet])).toEqual([
      ["Sunset Grill", "Sunset Grill"],
      ["Dragon Beach Club dan D'Bar & Karaoke", "d'Bar Karaoke & DBC"],
      ["Kamar & Resort", "Front Office"],
      ["D'Bistro", "d'Bistro"],
      ["D'Spa & Hot Spring", "d'Spa"],
    ]);
    expect(panels[1].note).toMatch(/satu outlet kasir VHP \(d'Bar Karaoke & DBC\)/);
    expect(panels[0].note).toBeNull();
    expect(panels.some((p) => /souvenir/i.test(p.revenueOutlet))).toBe(false);
  });

  it("Dragon Beach Club dan Sunset Grill memakai satu periode pembanding seragam 3–31 Okt 2026 pada filter 1–29 Nov 2026", () => {
    const dbcData = charts(
      "2026-10-01",
      "2026-11-24",
      (d, o) => {
        if (o !== "d'Bar Karaoke & DBC") return 1_000_000;
        if (d === "2026-11-06") return 14_907_000;
        if (d === "2026-10-30") return 10_106_000;
        if (d === "2026-10-23") return 15_953_000;
        if (d === "2026-10-16") return 13_588_000;
        if (d === "2026-10-09") return 19_721_000;
        return 5_000_000;
      },
      outlets,
    );
    const catalog = new Map<string, OutletCatalogMenu[]>([
      [
        "d'Bar Karaoke & DBC",
        [
          { description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" },
          { description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar" },
        ],
      ],
      [
        "Sunset Grill",
        [{ description: "(Ons) KEPITING JUMBO", category: "Food Sunset Grill" }],
      ],
    ]);
    const salesLines: OutletSalesLine[] = [
      { saleDate: "2026-10-15", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 4, amount: 8_784_000, source: "pos" },
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
      { saleDate: "2026-10-20", outletName: "Sunset Grill", description: "(Ons) KEPITING JUMBO", category: "Food Sunset Grill", qty: 7, amount: 1_050_000, source: "pos" },
      { saleDate: "2026-11-23", outletName: "Sunset Grill", description: "(Ons) KEPITING JUMBO", category: "Food Sunset Grill", qty: 3, amount: 450_000, source: "pos" },
    ];
    const promos: OwnPromoRow[] = [
      row({
        id: "ig-member-20",
        outlet: "dragon-beach-club",
        entryKind: "promo",
        origin: "postingan",
        source: "Instagram (Meta)",
        title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
        body: "Valid for members\nPeriode 21–30 November 2026\n#DragonBeachClub #MemberPromo",
        start: "2026-11-21",
        end: "2026-11-30",
        url: "https://www.instagram.com/p/DgKgACjEmV5/",
      }),
      row({
        id: "sg-seafood-20",
        outlet: "sunset-grill",
        entryKind: "promo",
        origin: "postingan",
        source: "Instagram (Meta)",
        title: "Promo Kepiting Jumbo Disc 20%",
        body: "Periode 21–30 November 2026",
        start: "2026-11-21",
        end: "2026-11-30",
      }),
      row({
        id: "evt-mirella",
        outlet: "dragon-beach-club",
        entryKind: "event",
        origin: "postingan",
        source: "Instagram",
        title: "Penampilan spesial DJ MIRELLA",
        body: "Bersiaplah untuk bergoyang bersama penampilan spesial dari DJ MIRELLA\n📅 Jumat, 6 November 2026",
        start: "2026-11-06",
        end: "2026-11-06",
        url: "https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/",
      }),
      row({
        id: "evt-rainy-db",
        outlet: "dragon-beach-club",
        entryKind: "event",
        origin: "postingan",
        source: "Instagram",
        title: "Rainy party with @dj_bebyjulia0",
        body: "Rainy party with @dj_bebyjulia0\nFriday, 27 November 2026",
        start: "2026-11-27",
        end: "2026-11-27",
        url: "https://www.instagram.com/sanghyangresort/reel/DgAA8cYSZib/",
      }),
      row({
        id: "evt-rainy-meta",
        outlet: "dragon-beach-club",
        entryKind: "event",
        origin: "postingan",
        source: "Instagram (Meta)",
        title: "Rainy party at dragon beach club",
        body: "Rainy party at dragon beach club\nFriday, 27 November 2026",
        start: "2026-11-27",
        end: "2026-11-27",
        url: "https://www.instagram.com/reel/DgLGcU0yKuQ/",
      }),
    ];

    const panels = buildOutletPromoPanels({
      charts: dbcData,
      promos,
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "all",
      salesLines,
      catalogByOutlet: catalog,
      today: "2026-11-29",
    });

    const dbcPanel = panels.find((p) => p.revenueOutlet === "d'Bar Karaoke & DBC")!;
    const sgPanel = panels.find((p) => p.revenueOutlet === "Sunset Grill")!;
    expect(dbcPanel.comparison).toMatchObject({ from: "2026-10-03", to: "2026-10-31", days: 29, label: "03/10/2026 – 31/10/2026 (29 hari)" });
    expect(sgPanel.comparison).toEqual(dbcPanel.comparison);

    expect(dbcPanel.points).toHaveLength(29);
    expect(dbcPanel.lanes.map((l) => [l.id, l.entryKind, l.from, l.to])).toEqual([
      ["ig-member-20", "promo", 20, 28],
      ["evt-rainy-db", "event", 26, 26],
      ["evt-mirella", "event", 5, 5],
    ]);

    const ig = dbcPanel.lanes[0];
    const sgPromo = sgPanel.lanes[0];
    expect(ig.title).toBe("All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan");
    expect(ig.continuesAfter).toBe(true);
    expect(ig.effect.state).toBe("sementara");
    expect(ig.effect.comparisonBasis).toBe("periode");
    expect([ig.effect.beforeFrom, ig.effect.beforeTo]).toEqual(["2026-10-03", "2026-10-31"]);
    expect([sgPromo.effect.beforeFrom, sgPromo.effect.beforeTo]).toEqual(["2026-10-03", "2026-10-31"]);
    expect(ig.salesDetail?.comparisonLabel).toBe("03/10/2026 – 31/10/2026 (29 hari)");
    expect(sgPromo.salesDetail?.comparisonLabel).toBe("03/10/2026 – 31/10/2026 (29 hari)");
    expect(ig.effect.promoQty).toBe(2);
    expect(ig.effect.beforeQty).toBe(4);
    expect(sgPromo.salesDetail?.items[0]).toMatchObject({
      menuName: "(Ons) KEPITING JUMBO",
      qty: 3,
      dailyAvgQty: 0.75,
      beforeQty: 7,
      beforeDailyAvgQty: 0.24,
    });

    const rainy = dbcPanel.lanes[1];
    expect(rainy.title).toBe("Rainy party with @dj_bebyjulia0");
    expect(rainy.periodText).toBe("27/11/2026");
    expect(rainy.effect.scope).toBe("event");
    expect(rainy.effect.state).toBe("menunggu");

    const mirella = dbcPanel.lanes[2];
    expect(mirella.periodText).toBe("06/11/2026");
    expect(mirella.effect.scope).toBe("event");
    expect(mirella.effect.state).toBe("dinilai");
    expect(mirella.effect.promoAmount).toBe(14_907_000);
    expect(mirella.effect.beforeAvg).toBe(14_842_000);
    expect(mirella.salesDetail?.comparisonLabel).toBe("03/10/2026 – 31/10/2026 (rata-rata 4 Jumat)");
  });

  it("adaptif lintas bulan: seluruh promo November hilang otomatis ketika periode bergeser ke Desember 2026", () => {
    const decData = charts("2026-11-01", "2026-12-10", () => 1_000_000, outlets);
    const promos: OwnPromoRow[] = [
      row({ id: "nov-old", outlet: "dragon-beach-club", origin: "postingan", title: "Promo member Nov", start: "2026-11-21", end: "2026-11-30" }),
      row({ id: "dec-new", outlet: "dragon-beach-club", origin: "postingan", title: "Promo Desember 20%", start: "2026-12-01", end: "2026-12-15" }),
    ];
    const [panel] = buildOutletPromoPanels({
      charts: decData,
      promos,
      startDate: "2026-12-01",
      endDate: "2026-12-10",
      outlet: "dragon-beach-club",
      today: "2026-12-10",
    });
    expect(panel.lanes.map((l) => l.id)).toEqual(["dec-new"]);
  });

  it("menandai promo yang sudah lewat tanggal berakhirnya sebagai berakhir pada periode berjalan", () => {
    const promos = [
      row({ id: "ended", outlet: "dspa", origin: "postingan", title: "BUY 5 GET 1 FREE", start: "2026-11-06", end: null }),
      row({ id: "active", outlet: "dspa", origin: "postingan", title: "30% Aquamedic", start: "2026-11-21", end: "2026-11-30" }),
    ];
    const [panel] = buildOutletPromoPanels({
      charts: data,
      promos,
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dspa",
      today: "2026-11-29",
    });
    expect(panel.isCurrentPeriod).toBe(true);
    expect(panel.lanes.map((l) => [l.id, l.lifecycle])).toEqual([
      ["active", "aktif"],
      ["ended", "berakhir"],
    ]);
  });

  it("penawaran situs tanpa tanggal tertulis (basis terlihat) tidak dimasukkan ke panel audit maupun sinyal VHP, sedangkan promo situs bertanggal tertulis tetap tampil", () => {
    const undatedSite = (id: string, firstSeen: string, lastSeen: string) =>
      row({ id, origin: "situs", source: "Situs resmi Sanghyang (penawaran)", title: "Meeting & Outing Package", start: lastSeen, end: null, firstSeen, lastSeen });
    const datedSite = row({
      id: "dated-site",
      origin: "situs",
      source: "Situs resmi Sanghyang (penawaran)",
      title: "Paket Liburan Sekolah",
      start: "2026-11-10",
      end: "2026-11-24",
      firstSeen: "2026-11-10",
      lastSeen: "2026-11-25",
    });
    const [panel] = buildOutletPromoPanels({
      charts: data,
      promos: [
        undatedSite("a", "2026-11-14", "2026-11-20"),
        undatedSite("b", "2026-11-19", "2026-11-22"),
        undatedSite("c", "2026-11-19", "2026-11-25"),
        datedSite,
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      outlet: "dbistro",
    });
    expect(panel.lanes).toHaveLength(1);
    expect(panel.lanes[0]).toMatchObject({ id: "dated-site", title: "Paket Liburan Sekolah", from: 9, to: 23 });
  });

  it("emoji di judul postingan dibuang dari label penanda", () => {
    const [panel] = buildOutletPromoPanels({
      charts: data,
      promos: [row({ origin: "postingan", source: "Instagram", start: "2026-11-21", end: null, title: "🌅 MATPILATES, SEA & SUNSET 🧘🏻‍♀️ Menikmati gerakan ✨" })],
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      outlet: "dbistro",
    });
    expect(panel.lanes[0].title).toBe("MATPILATES, SEA & SUNSET Menikmati gerakan");
  });

  it("menjepit effectiveDataUntil pada salesLoadedUntil dan menghitung hari kasir properti untuk outlet bervolume 0", () => {
    const zeroSpa = charts("2026-10-01", "2026-11-25", (_d, o) => (o === "d'Spa" ? 0 : 1_000_000), outlets);
    const catalog = new Map<string, OutletCatalogMenu[]>([["d'Spa", [{ description: "Aquamedic Single (45m)", category: "Hot Spring Aquamedic" }]]]);
    const [panel] = buildOutletPromoPanels({
      charts: zeroSpa,
      promos: [row({ id: "aq", outlet: "dspa", origin: "postingan", title: "30% OFF Aquamedic", start: "2026-11-15", end: "2026-11-25" })],
      startDate: "2026-11-01",
      endDate: "2026-11-20",
      outlet: "dspa",
      salesLines: [],
      catalogByOutlet: catalog,
      today: "2026-11-29",
      salesLoadedUntil: "2026-11-20",
    });
    expect(panel.lanes[0].effect.promoTo).toBe("2026-11-20");
    expect(panel.lanes[0].effect.beforeFrom).toBe("2026-10-12");
    expect(panel.lanes[0].effect.beforeTo).toBe("2026-10-31");
    expect(panel.lanes[0].effect.state).toBe("belum-terjual");
  });

  it("periode kustom 1-25 Nov 2026 berhenti tepat di 25 Nov (25 batang) dan menyusun salesDetail outlet target serta lintas seluruh outlet VHP", () => {
    const novData = charts("2026-10-01", "2026-11-24", () => 5_000_000, outlets);
    const catalog = new Map<string, OutletCatalogMenu[]>([
      [
        "d'Bar Karaoke & DBC",
        [
          { description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" },
          { description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar" },
          { description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar" },
        ],
      ],
    ]);
    const salesLines: OutletSalesLine[] = [
      // Pembanding seragam 7-31 Okt (25 hari): Martell terjual 1, CR 12 terjual 2, Mineral Water terjual 10.
      { saleDate: "2026-10-11", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 3_200_000, source: "pos" },
      { saleDate: "2026-10-16", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
      { saleDate: "2026-10-16", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 10, amount: 250_000, source: "pos" },
      // Hari event 6 Nov (di periode aktif, BUKAN pembanding).
      { saleDate: "2026-11-06", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
      { saleDate: "2026-11-06", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 10, amount: 250_000, source: "pos" },
      // Periode promo 21-24 Nov (clamped dataUntil): CR 12 laku 2, Martell 0 (harus tetap muncul krn matched & laku di pembanding), Mineral Water laku 4 (unmatched), DISC harus tersaring.
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "CR 12 PACKAGE", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 4, amount: 108_000, source: "pos" },
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DISC 20% MEMBER", category: "Discount", qty: 1, amount: -800_000, source: "pos" },
      // Outlet lain pada jendela promo yang sama (21-24 Nov), termasuk satuan timbangan (0.1 Ons) + (Ons) dan pemisahan Room Service & Banquet.
      { saleDate: "2026-11-22", outletName: "Sunset Grill", rawOutletName: "Sunset Grill", description: "(Ons) KEPITING JUMBO", category: "Food Sunset Grill", qty: 5, amount: 750_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "Sunset Grill", rawOutletName: "Sunset Grill", description: "(0.1 Ons) KEPITING JUMBO", category: "Food Sunset Grill", qty: 5, amount: 75_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "Sunset Grill", rawOutletName: "Sunset Grill", description: "Beverage Non-Alcoholic Sunset Grill", category: "Beverage", qty: 1, amount: 1_000_000, source: "fo" },
      { saleDate: "2026-11-23", outletName: "d'Bistro", rawOutletName: "Room Service", description: "NASI GORENG KAMPUNG", category: "Food d'Bistro", qty: 3, amount: 240_000, source: "pos" },
      { saleDate: "2026-11-23", outletName: "d'Bistro", rawOutletName: "Banquet", description: "BUFFET LUNCH PACKAGE", category: "Food Banquet", qty: 20, amount: 5_000_000, source: "pos" },
      { saleDate: "2026-11-23", outletName: "Front Office", rawOutletName: "Front Office", description: "Lodging (Room Revenue)", category: "Lodging (Room Revenue)", qty: 6, amount: 12_000_000, source: "fo" },
      { saleDate: "2026-11-23", outletName: "Front Office", rawOutletName: "Front Office", description: "KUNCI VILLA 307", category: "Other Income", qty: 1, amount: 250_000, source: "fo" },
    ];

    const promos: OwnPromoRow[] = [
      row({
        id: "ig-martell",
        outlet: "dragon-beach-club",
        entryKind: "promo",
        origin: "postingan",
        title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
        start: "2026-11-21",
        end: "2026-11-30",
      }),
      row({
        id: "evt-mirella",
        outlet: "dragon-beach-club",
        entryKind: "event",
        origin: "postingan",
        title: "Penampilan spesial DJ MIRELLA",
        start: "2026-11-06",
        end: "2026-11-06",
      }),
      row({
        id: "evt-future",
        outlet: "dragon-beach-club",
        entryKind: "event",
        origin: "postingan",
        title: "Rainy party with @dj_bebyjulia0",
        start: "2026-11-27",
        end: "2026-11-27",
      }),
    ];

    const [panel] = buildOutletPromoPanels({
      charts: novData,
      promos,
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      outlet: "dragon-beach-club",
      salesLines,
      catalogByOutlet: catalog,
      today: "2026-11-29",
    });

    // Sumbu grafik presisi 1-25 Nov (25 titik) dan event 27 Nov gugur dari periode 1-25 Nov.
    expect(panel.points).toHaveLength(25);
    expect(panel.points.at(-1)?.end).toBe("2026-11-25");
    expect(panel.lanes.map((l) => l.id)).toEqual(["ig-martell", "evt-mirella"]);

    const promoLane = panel.lanes[0];
    expect(promoLane.from).toBe(20);
    expect(promoLane.to).toBe(24);
    expect(promoLane.continuesAfter).toBe(true);
    expect(promoLane.title).toBe("All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan");

    const detail = promoLane.salesDetail!;
    expect(detail.hasData).toBe(true);
    expect(detail.windowFrom).toBe("2026-11-21");
    expect(detail.windowTo).toBe("2026-11-24");
    expect(detail.totalQty).toBe(6);
    expect(detail.totalSales).toBe(4_500_000);
    expect(detail.matchedQty).toBe(2);
    expect(detail.matchedSales).toBe(4_392_000);
    expect(detail.matchedSharePct).toBe(97.6);
    expect(detail.unmatchedQty).toBe(4);
    expect(detail.unmatchedSales).toBe(108_000);
    expect(detail.itemCount).toBe(2);
    expect(detail.matchedItemCount).toBe(1);
    expect(detail.comparisonLabel).toBe("07/10/2026 – 31/10/2026 (25 hari)");
    expect(detail.comparisonLabel).not.toContain("—");

    // Matched items muncul duluan (termasuk Martell qty 0 yg terjual di pembanding), diikuti non-promo.
    expect(detail.items.map((i) => [i.menuName, i.matchedPromo, i.qty, i.beforeQty])).toEqual([
      ["CR 12 PACKAGE", true, 2, 2],
      ["DBC MARTEL VSOP BOTTLE", true, 0, 1],
      ["DBC MINERAL WATER", false, 4, 10],
    ]);
    expect(detail.items[0].sharePct).toBe(97.6);
    expect(detail.items[2].sharePct).toBe(2.4);

    // Lintas outlet: target DBC pertama, lalu Front Office, Banquet, Sunset Grill, Room Service (semua terpisah).
    expect(detail.outletSales.map((g) => [g.vhpOutlet, g.isTargetOutlet, g.totalSales])).toEqual([
      ["d'Bar Karaoke & DBC", true, 4_500_000],
      ["Front Office", false, 12_000_000],
      ["Banquet", false, 5_000_000],
      ["Sunset Grill", false, 825_000],
      ["Room Service", false, 240_000],
    ]);
    // Sunset Grill menggabungkan (Ons) + (0.1 Ons) menjadi 5.5 porsi & membuang baris source='fo'.
    const sg = detail.outletSales.find((g) => g.vhpOutlet === "Sunset Grill")!;
    expect(sg.items).toHaveLength(1);
    expect(sg.items[0]).toMatchObject({ menuName: "(Ons) KEPITING JUMBO", qty: 5.5, sales: 825_000, matchedPromo: false, sharePct: 100 });
    // Front Office hanya memuat source='fo' revenue (Lodging), menolak KUNCI VILLA 307.
    const fo = detail.outletSales.find((g) => g.vhpOutlet === "Front Office")!;
    expect(fo.unitLabel).toBe("malam");
    expect(fo.items.map((i) => i.menuName)).toEqual(["Lodging (Room Revenue)"]);

    // Event DJ MIRELLA (6 Nov) punya rincian barang terjual hari-H.
    const eventDetail = panel.lanes[1].salesDetail!;
    expect(eventDetail.hasData).toBe(true);
    expect(eventDetail.windowFrom).toBe("2026-11-06");
    expect(eventDetail.windowTo).toBe("2026-11-06");
    expect(eventDetail.matchedSharePct).toBeNull();
    expect(eventDetail.totalSales).toBe(4_642_000);
    expect(eventDetail.items.every((i) => !i.matchedPromo)).toBe(true);
    expect(eventDetail.items.map((i) => i.menuName)).toEqual(["CR 12 PACKAGE", "DBC MINERAL WATER"]);
  });

  it("promo dengan menu-tidak-cocok dan event menunggu data mengisi salesDetail secara jujur tanpa fallback palsu", () => {
    const novData = charts("2026-10-01", "2026-11-24", () => 2_000_000, outlets);
    const salesLines: OutletSalesLine[] = [
      { saleDate: "2026-10-15", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 2, amount: 50_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", rawOutletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 5, amount: 125_000, source: "pos" },
    ];
    const [panel] = buildOutletPromoPanels({
      charts: novData,
      promos: [
        row({ id: "unmatched", outlet: "dragon-beach-club", entryKind: "promo", title: "Promo family room 750K", start: "2026-11-21", end: "2026-11-30" }),
        row({ id: "waiting-evt", outlet: "dragon-beach-club", entryKind: "event", title: "Rainy party with @dj_bebyjulia0", start: "2026-11-27", end: "2026-11-27" }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dragon-beach-club",
      salesLines,
      catalogByOutlet: new Map([["d'Bar Karaoke & DBC", [{ description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar" }]]]),
      today: "2026-11-29",
    });

    const unmatched = panel.lanes.find((l) => l.id === "unmatched")!;
    expect(unmatched.effect.state).toBe("menu-tidak-cocok");
    expect(unmatched.salesDetail?.hasData).toBe(true);
    expect(unmatched.salesDetail?.comparisonLabel).toBe("03/10/2026 – 31/10/2026 (29 hari)");
    expect(unmatched.salesDetail?.totalSales).toBe(125_000);
    expect(unmatched.salesDetail?.matchedItemCount).toBe(0);
    expect(unmatched.salesDetail?.matchedSharePct).toBeNull();
    expect(unmatched.salesDetail?.items[0]).toMatchObject({ menuName: "DBC MINERAL WATER", qty: 5, beforeQty: 2, matchedPromo: false });

    const waiting = panel.lanes.find((l) => l.id === "waiting-evt")!;
    expect(waiting.effect.state).toBe("menunggu");
    expect(waiting.salesDetail?.hasData).toBe(false);
    expect(waiting.salesDetail?.matchedSharePct).toBeNull();
    expect(waiting.salesDetail?.items).toEqual([]);
    expect(waiting.salesDetail?.outletSales).toEqual([]);

    const signals = summarizeOutletPromoSignals([panel]);
    const unmatchedSig = signals.find((s) => s.id === "unmatched")!;
    expect(unmatchedSig.effectState).toBe("menu-tidak-cocok");
    expect(unmatchedSig.matchedSharePct).toBeNull();
    const waitingSig = signals.find((s) => s.id === "waiting-evt")!;
    expect(waitingSig.effectState).toBe("menunggu");
    expect(waitingSig.matchedSharePct).toBeNull();
  });

  it("matchedSharePct tetap 0 untuk promo belum-terjual (menu cocok di katalog tetapi 0 transaksi sementara outlet punya omset lain) dan null untuk menu-tidak-cocok serta menunggu", () => {
    const novData = charts("2026-10-01", "2026-11-24", () => 2_000_000, outlets);
    const salesLines: OutletSalesLine[] = [
      { saleDate: "2026-11-22", outletName: "d'Spa", rawOutletName: "d'Spa", description: "HOT SPRING PASS", category: "Spa", qty: 4, amount: 800_000, source: "pos" },
    ];
    const [panel] = buildOutletPromoPanels({
      charts: novData,
      promos: [
        row({ id: "spa-zero-sold", outlet: "dspa", entryKind: "promo", title: "30% OFF Aquamedic", start: "2026-11-21", end: "2026-11-30" }),
        row({ id: "spa-unmatched", outlet: "dspa", entryKind: "promo", title: "MATPILATES, SEA & SUNSET", start: "2026-11-21", end: "2026-11-30" }),
        row({ id: "spa-waiting", outlet: "dspa", entryKind: "promo", title: "30% OFF Aquamedic Akhir Bulan", start: "2026-11-27", end: "2026-11-30" }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dspa",
      salesLines,
      catalogByOutlet: new Map([
        [
          "d'Spa",
          [
            { description: "Aquamedic Single (45m)", category: "Hot Spring Aquamedic" },
            { description: "HOT SPRING PASS", category: "Spa" },
          ],
        ],
      ]),
      today: "2026-11-29",
    });

    const zeroSold = panel.lanes.find((l) => l.id === "spa-zero-sold")!;
    expect(zeroSold.effect.state).toBe("belum-terjual");
    expect(zeroSold.salesDetail?.matchedSharePct).toBe(0);

    const unmatched = panel.lanes.find((l) => l.id === "spa-unmatched")!;
    expect(unmatched.effect.state).toBe("menu-tidak-cocok");
    expect(unmatched.salesDetail?.matchedSharePct).toBeNull();

    const waiting = panel.lanes.find((l) => l.id === "spa-waiting")!;
    expect(waiting.effect.state).toBe("menunggu");
    expect(waiting.salesDetail?.matchedSharePct).toBeNull();

    const signals = summarizeOutletPromoSignals([panel]);
    expect(signals.find((s) => s.id === "spa-zero-sold")?.matchedSharePct).toBe(0);
    expect(signals.find((s) => s.id === "spa-unmatched")?.matchedSharePct).toBeNull();
    expect(signals.find((s) => s.id === "spa-waiting")?.matchedSharePct).toBeNull();
  });

  it("OutletPromoAudit merender seluruh promo aktif maupun berakhir secara langsung tanpa tombol sembunyi, bebas daftar tim, dan bebas em dash", () => {
    const catalog = new Map<string, OutletCatalogMenu[]>([
      ["d'Bar Karaoke & DBC", [{ description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" }]],
    ]);
    const salesLines: OutletSalesLine[] = [
      { saleDate: "2026-11-23", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 4, amount: 12_800_000, source: "pos" },
    ];
    const panels = buildOutletPromoPanels({
      charts: data,
      promos: [
        row({
          id: "ig-active",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "All item Disc 20% untuk Martell",
          start: "2026-11-21",
          end: "2026-11-30",
          url: "https://www.instagram.com/p/DgKgACjEmV5/",
        }),
        row({
          id: "ig-ended",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "Promo lama Martell",
          start: "2026-11-05",
          end: "2026-11-11",
        }),
        row({
          id: "ig-unmatched",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "Promo family room 750K",
          start: "2026-11-21",
          end: "2026-11-30",
        }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dragon-beach-club",
      salesLines,
      catalogByOutlet: catalog,
      today: "2026-11-29",
    });

    const html = renderToStaticMarkup(createElement(OutletPromoAudit, { panels, problem: null, range: "01/11/2026 – 29/11/2026" }));
    expect(html).toContain("Terjual 4 porsi, sementara");
    expect(html).toContain("21/11/2026 – 30/11/2026");
    expect(html).toContain("Menu belum cocok");
    expect(html).toContain("Promo lama Martell");
    expect(html).toContain("Aktif");
    expect(html).toContain("Berakhir");
    expect(html).not.toContain("Lihat 1 promo berakhir");
    expect(html).not.toContain("daftar tim marketing");
    expect(html).not.toContain("—");
  });
});

describe("summarizeOutletPromoSignals (ekspor sinyal Knowledge Graph & AI BEBAS RUPIAH 100%)", () => {
  const outlets = ["Front Office", "Sunset Grill", "d'Bistro", "d'Bar Karaoke & DBC", "d'Spa"];

  it("mengekspor sinyal promo & event terstruktur bebas nominal rupiah, bebas string Rp, bebas em dash, dan bebas nama mesin AI", () => {
    const data = charts(
      "2026-10-01",
      "2026-11-25",
      (d, o) => {
        if (o === "d'Bar Karaoke & DBC" && d === "2026-11-06") return 18_000_000;
        if (o === "d'Bar Karaoke & DBC" && ["2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30"].includes(d)) return 12_000_000;
        return 5_000_000;
      },
      outlets,
    );
    const catalog = new Map<string, OutletCatalogMenu[]>([
      [
        "d'Bar Karaoke & DBC",
        [
          { description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" },
          { description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar" },
        ],
      ],
    ]);
    const salesLines: OutletSalesLine[] = [
      { saleDate: "2026-10-10", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 7, amount: 22_400_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 4, amount: 12_800_000, source: "pos" },
      { saleDate: "2026-11-22", outletName: "d'Bar Karaoke & DBC", description: "DBC MINERAL WATER", category: "Beverage Non-Alcoholic d'Bar", qty: 10, amount: 250_000, source: "pos" },
    ];
    const panels = buildOutletPromoPanels({
      charts: data,
      promos: [
        row({
          id: "ig-martell-promo",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "Paket Martell hemat Rp 250.000 — versi Gemini",
          start: "2026-11-21",
          end: "2026-11-30",
        }),
        row({
          id: "evt-mirella-kg",
          outlet: "dragon-beach-club",
          entryKind: "event",
          origin: "postingan",
          title: "Penampilan spesial DJ MIRELLA",
          start: "2026-11-06",
          end: "2026-11-06",
        }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "all",
      salesLines,
      catalogByOutlet: catalog,
      today: "2026-11-29",
    });

    const signals = summarizeOutletPromoSignals(panels);
    expect(signals).toHaveLength(2);

    // Mode ringkas (`includeSalesBreakdown: false`, jalur cepat Knowledge Graph) wajib menghasilkan sinyal 100% identik.
    const lightPanels = buildOutletPromoPanels({
      charts: data,
      promos: [
        row({
          id: "ig-martell-promo",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "Paket Martell hemat Rp 250.000 — versi Gemini",
          start: "2026-11-21",
          end: "2026-11-30",
        }),
        row({
          id: "evt-mirella-kg",
          outlet: "dragon-beach-club",
          entryKind: "event",
          origin: "postingan",
          title: "Penampilan spesial DJ MIRELLA",
          start: "2026-11-06",
          end: "2026-11-06",
        }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "all",
      salesLines,
      catalogByOutlet: catalog,
      today: "2026-11-29",
      includeSalesBreakdown: false,
    });
    expect(summarizeOutletPromoSignals(lightPanels)).toEqual(signals);

    const promoSig = signals.find((s) => s.entryKind === "promo")!;
    expect(promoSig).toMatchObject({
      id: "ig-martell-promo",
      outletKey: "dragon-beach-club",
      outletLabel: "Dragon Beach Club",
      revenueOutlet: "d'Bar Karaoke & DBC",
      entryKind: "promo",
      origin: "postingan",
      periodFrom: "2026-11-21",
      periodTo: "2026-11-30",
      lifecycle: "aktif",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "03/10/2026 – 31/10/2026 (29 hari)",
      effectState: "sementara",
      direction: "naik",
      unitLabel: "porsi",
      activeDailyAvgQty: 0.8,
      beforeDailyAvgQty: 0.24,
      matchedMenus: ["DBC MARTEL VSOP BOTTLE"],
      dataUntil: "2026-11-25",
    });
    expect(promoSig.changePct).toBeCloseTo(231.4, 1);
    expect(promoSig.matchedSharePct).toBeCloseTo(98.1, 1);

    const eventSig = signals.find((s) => s.entryKind === "event")!;
    expect(eventSig).toMatchObject({
      id: "evt-mirella-kg",
      outletKey: "dragon-beach-club",
      entryKind: "event",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "03/10/2026 – 31/10/2026 (rata-rata 4 Jumat)",
      effectState: "dinilai",
      direction: "naik",
      changePct: 50,
      unitLabel: null,
      activeDailyAvgQty: null,
      beforeDailyAvgQty: null,
      matchedSharePct: null,
      matchedMenus: [],
    });

    // Zero Rupiah Leak + Zero Em Dash + Zero AI Name di seluruh payload JSON.
    const serialized = JSON.stringify(signals);
    expect(serialized).not.toMatch(/\bRp\.?/i);
    expect(serialized).not.toContain("22400000");
    expect(serialized).not.toContain("12800000");
    expect(serialized).not.toContain("18000000");
    expect(serialized).not.toContain("12000000");
    expect(serialized).not.toContain("—");
    expect(serialized).not.toMatch(/\b(gemini|chatgpt|openai|claude)\b/i);
    for (const sig of signals) {
      expect("sales" in sig).toBe(false);
      expect("amount" in sig).toBe(false);
      expect("promoAmount" in sig).toBe(false);
      expect("beforeAmount" in sig).toBe(false);
    }
  });

  it("verdictSummary untuk event/promo menunggu data tidak pernah menampilkan rentang tanggal terbalik saat span > dataUntil", () => {
    const data = charts("2026-10-01", "2026-11-24", () => 5_000_000, outlets);
    const panels = buildOutletPromoPanels({
      charts: data,
      promos: [
        row({
          id: "evt-rainy-future",
          outlet: "dragon-beach-club",
          entryKind: "event",
          origin: "postingan",
          title: "Rainy party with @dj_bebyjulia0",
          start: "2026-11-27",
          end: "2026-11-27",
        }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dragon-beach-club",
      today: "2026-11-29",
    });

    const signals = summarizeOutletPromoSignals(panels);
    expect(signals).toHaveLength(1);
    expect(signals[0].effectState).toBe("menunggu");
    expect(signals[0].verdictSummary).toBe("Menunggu data kasir VHP pada hari event 27/11/2026.");
    expect(signals[0].verdictSummary).not.toContain("27–24");
  });

  it("menghitung dailySplit per tanggal (promo vs non-promo) sepanjang periode grafik untuk promo cocok menu, dan mengosongkannya untuk event serta bebas Rupiah di sinyal KG", () => {
    const data = charts("2026-10-01", "2026-11-29", () => 10_000_000, outlets);
    const salesLines = [
      // Hari sebelum promo (11 Nov): campuran Martell (3,2 jt) + non-promo (6,8 jt) -> 32%
      { saleDate: "2026-11-11", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 3_200_000, source: "pos" },
      { saleDate: "2026-11-11", outletName: "d'Bar Karaoke & DBC", description: "DBC BINTANG TOWER", category: "Beverage Alcoholic d'Bar", qty: 12, amount: 6_800_000, source: "pos" },
      // Hari dalam jendela promo (21 Nov): 100% non-promo -> 0%
      { saleDate: "2026-11-21", outletName: "d'Bar Karaoke & DBC", description: "DBC BINTANG TOWER", category: "Beverage Alcoholic d'Bar", qty: 10, amount: 5_700_000, source: "pos" },
      // Hari dalam jendela promo (24 Nov): campuran Chivas (4,392 jt) + non-promo (4,1 jt) -> 51,7%
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", description: "DBC CR PACKAGE MAX", category: "Beverage Alcoholic d'Bar", qty: 2, amount: 4_392_000, source: "pos" },
      { saleDate: "2026-11-24", outletName: "d'Bar Karaoke & DBC", description: "DBC BINTANG TOWER", category: "Beverage Alcoholic d'Bar", qty: 7, amount: 4_100_000, source: "pos" },
      // Hari dalam jendela promo (25 Nov): 100% promo -> 100%
      { saleDate: "2026-11-25", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 3_200_000, source: "pos" },
      // Baris pembanding Oktober agar promo berstatus dinilai/sementara
      { saleDate: "2026-10-15", outletName: "d'Bar Karaoke & DBC", description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar", qty: 1, amount: 3_200_000, source: "pos" },
    ];
    const catalogByOutlet = new Map([
      [
        "d'Bar Karaoke & DBC",
        [
          { description: "DBC MARTEL VSOP BOTTLE", category: "Beverage Alcoholic d'Bar" },
          { description: "DBC CR PACKAGE MAX", category: "Beverage Alcoholic d'Bar" },
          { description: "DBC BINTANG TOWER", category: "Beverage Alcoholic d'Bar" },
        ],
      ],
    ]);

    const panels = buildOutletPromoPanels({
      charts: data,
      promos: [
        row({
          id: "promo-martell-chivas",
          outlet: "dragon-beach-club",
          entryKind: "promo",
          origin: "postingan",
          title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan",
          start: "2026-11-21",
          end: "2026-11-30",
        }),
        row({
          id: "evt-rainy",
          outlet: "dragon-beach-club",
          entryKind: "event",
          origin: "postingan",
          title: "Rainy party at dragon beach club",
          start: "2026-11-27",
          end: "2026-11-27",
        }),
      ],
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      outlet: "dragon-beach-club",
      salesLines,
      catalogByOutlet,
      today: "2026-11-29",
    });

    expect(panels).toHaveLength(1);
    const promoLane = panels[0].lanes.find((l) => l.id === "promo-martell-chivas");
    const eventLane = panels[0].lanes.find((l) => l.id === "evt-rainy");
    expect(promoLane?.salesDetail?.dailySplit).toEqual([
      { day: "2026-11-11", matchedSales: 3_200_000, unmatchedSales: 6_800_000, totalSales: 10_000_000, matchedSharePct: 32 },
      { day: "2026-11-21", matchedSales: 0, unmatchedSales: 5_700_000, totalSales: 5_700_000, matchedSharePct: 0 },
      { day: "2026-11-24", matchedSales: 4_392_000, unmatchedSales: 4_100_000, totalSales: 8_492_000, matchedSharePct: 51.7 },
      { day: "2026-11-25", matchedSales: 3_200_000, unmatchedSales: 0, totalSales: 3_200_000, matchedSharePct: 100 },
    ]);
    expect(eventLane?.salesDetail?.dailySplit ?? []).toEqual([]);

    // Sinyal KG tetap 100% bebas Rupiah dan tidak memuat dailySplit.
    const signals = summarizeOutletPromoSignals(panels);
    const serialized = JSON.stringify(signals);
    expect(serialized).not.toMatch(/\bRp\.?/i);
    expect(serialized).not.toContain("4392000");
    expect(serialized).not.toContain("dailySplit");
  });
});
