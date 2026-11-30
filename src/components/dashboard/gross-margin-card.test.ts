import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hookRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookRuntime.cursor++;
      if (!(idx in hookRuntime.slots)) {
        hookRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookRuntime.slots[idx] as T;
        hookRuntime.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookRuntime.slots[idx] as T, setState] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useSyncExternalStore: <T,>(
      _subscribe: () => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) => (getServerSnapshot ? getServerSnapshot() : getSnapshot()),
  };
});

import { buildGrossMarginData, type GrossMarginData, type PurchaseDayRow } from "@/lib/dashboard/gross-margin";
import type { RevenueCharts } from "@/lib/dashboard/revenue-trend";
import {
  GrossMarginCard,
  computeMarginScale,
  formatMarginDetail,
  marginBarColor,
} from "./gross-margin-card";
import { SkeuoDashboard, type SkeuoDashboardProps } from "./skeuo-dashboard";

function resetHooks() {
  hookRuntime.slots = [];
  hookRuntime.cursor = 0;
}

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === "function") {
    return expandTree((el.type as (p: Record<string, unknown>) => ReactNode)(el.props));
  }
  const nextProps: Record<string, unknown> = { ...el.props };
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      nextProps[key] = expandTree(val as ReactNode);
    }
  }
  return { ...el, props: nextProps };
}

function renderExpanded<P>(Component: (props: P) => ReactNode, props: P): ReactNode {
  hookRuntime.cursor = 0;
  return expandTree(Component(props));
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  if (el.props.children !== undefined) findElements(el.props.children as ReactNode, predicate, out);
  return out;
}

function textContent(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isValidElement(node)) return textContent((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function makeNovGrossMargin(end = "2026-11-29"): GrossMarginData {
  const revenueDays: RevenueCharts["days"] = [];
  const purchaseDays: PurchaseDayRow[] = [];

  // Oktober 1..29 (pembanding)
  for (let i = 0; i < 29; i += 1) {
    const date = addDays("2026-10-01", i);
    revenueDays.push({ date, outlets: { "Front Office": 17_000_000, "d'Bistro": 11_500_000 } });
    purchaseDays.push({ date, amount: 10_861_466, fnbAmount: 6_000_000 });
  }

  // November 1..29 dengan hari defisit pada Selasa 3 Nov dan puncak pada Sabtu 28 Nov
  for (let i = 0; i < 29; i += 1) {
    const date = addDays("2026-11-01", i);
    if (date === "2026-11-03") {
      revenueDays.push({ date, outlets: { "Front Office": 6_057_814, "d'Bistro": 5_000_000 } });
      purchaseDays.push({ date, amount: 27_757_603, fnbAmount: 15_000_000 });
    } else if (date === "2026-11-28") {
      revenueDays.push({ date, outlets: { "Front Office": 79_082_036, "d'Bistro": 40_000_000 } });
      purchaseDays.push({ date, amount: 1_200_000, fnbAmount: 600_000 });
    } else {
      revenueDays.push({ date, outlets: { "Front Office": 18_500_000, "d'Bistro": 13_800_000 } });
      purchaseDays.push({ date, amount: 8_800_000, fnbAmount: 4_900_000 });
    }
  }

  return buildGrossMarginData({
    start: "2026-11-01",
    end,
    totalRevenue: 1_001_561_520,
    totalPurchase: 266_758_880,
    revenueDays,
    revenueLastDay: "2026-11-29",
    purchaseDays,
    previousRevenue: {
      start: "2026-10-01",
      end: "2026-10-29",
      outlets: { "Front Office": 493_000_000, "d'Bistro": 333_500_000 },
    },
    outlets: [
      { outlet_name: "Front Office", revenue_amount: 375_214_360, revenue_available: true },
      { outlet_name: "d'Bistro", revenue_amount: 326_347_160, revenue_available: true },
      { outlet_name: "Sunset Grill", revenue_amount: 300_000_000, revenue_available: true },
    ],
    purchaseGroups: [
      { main: "Food", total: 108_466_248 },
      { main: "Beverage", total: 40_000_000 },
      { main: "Operational", total: 118_292_632 },
    ],
  });
}

function makeYearGrossMargin(): GrossMarginData {
  const revenueDays: RevenueCharts["days"] = [];
  const purchaseDays: PurchaseDayRow[] = [];
  for (let i = 0; i < 333; i += 1) {
    const date = addDays("2026-01-01", i);
    revenueDays.push({ date, outlets: { "Front Office": 22_000_000, "d'Bistro": 15_700_000 } });
    purchaseDays.push({ date, amount: 9_520_000, fnbAmount: 6_024_000 });
  }
  return buildGrossMarginData({
    start: "2026-01-01",
    end: "2026-12-31",
    totalRevenue: 12_555_666_832,
    totalPurchase: 3_170_197_426,
    revenueDays,
    revenueLastDay: "2026-11-29",
    purchaseDays,
    previousRevenue: null,
    outlets: [
      { outlet_name: "Front Office", revenue_amount: 5_251_430_181, revenue_available: true },
      { outlet_name: "d'Bistro", revenue_amount: 7_304_236_651, revenue_available: true },
    ],
    purchaseGroups: [
      { main: "Food", total: 1_400_000_000 },
      { main: "Beverage", total: 606_188_054 },
      { main: "Operational", total: 1_164_009_372 },
    ],
  });
}

describe("GrossMarginCard: statistik, grafik negatif, mode, dan aturan gaya", () => {
  beforeEach(resetHooks);

  it("menampilkan angka utama Gross Operating Margin, rasio, pembanding, F&B, dan catatan transparan secara akurat", () => {
    const data = makeNovGrossMargin("2026-11-29");
    const tree = renderExpanded(GrossMarginCard, { data });
    const txt = textContent(tree);

    expect(txt).toContain("Gross Operating Margin");
    expect(txt).toContain("734,8 jt");
    expect(txt).toContain("Rp 734.802.640");
    expect(txt).toContain("Margin 73,4%");
    expect(txt).toContain("Margin operasional");
    expect(txt).toContain("73,4%");
    expect(txt).toContain("Rata-rata per hari");
    expect(txt).toContain("25,3 jt");
    expect(txt).toContain("Tertinggi");
    expect(txt).toContain("Sabtu 28 Nov");
    expect(txt).toContain("Rp 117.882.036");
    expect(txt).toContain("Rasio belanja VHP 26,6%");
    expect(txt).toContain("F&B Gross Margin: 76,3%");
    expect(txt).toContain("Dihitung dari Revenue dikurangi Purchase VHP (basis kas masuk); belum mencakup gaji, utilitas, dan pemakaian gudang Food.");
    expect(txt).not.toMatch(/\b(gemini|chatgpt|openai|claude|gpt-4|llm)\b/i);
  });

  it("menangani hari negatif secara jujur dengan baseline Rp 0, warna merah tanpa pembanding, dan hover interaktif", () => {
    const data = makeNovGrossMargin("2026-11-29");
    const negPoint = data.points.find((p) => p.start === "2026-11-03")!;
    expect(negPoint.grossMargin).toBe(-16_699_789);
    expect(marginBarColor(negPoint)).toBe("var(--color-turun)");
    // Tetap merah walaupun tidak punya pembanding pekan sebelumnya
    expect(marginBarColor({ grossMargin: -16_699_789, changePct: null })).toBe("var(--color-turun)");

    const scale = computeMarginScale(data.points);
    expect(scale.hasNegative).toBe(true);
    expect(scale.zeroBottomPct).toBeGreaterThan(6);
    expect(scale.zeroBottomPct).toBeLessThan(86);

    let tree = renderExpanded(GrossMarginCard, { data });
    // Garis baseline Rp 0 tampil eksplisit saat ada hari negatif
    const baseline = findElements(tree, (el) => el.props["data-margin-baseline"] === "zero");
    expect(baseline).toHaveLength(1);
    const negBars = findElements(tree, (el) => el.props["data-margin-bar"] === "negative");
    expect(negBars.length).toBeGreaterThanOrEqual(1);

    // Hover Selasa 3 Nov (indeks 2) memperbarui headline dengan nominal negatif dan rincian Revenue - Purchase
    const colButtons = findElements(tree, (el) => el.type === "button" && typeof el.props["data-margin-col"] === "string");
    const negBtn = colButtons.find((b) => b.props["data-margin-col"] === "2026-11-03")!;
    (negBtn.props.onMouseEnter as () => void)();
    tree = renderExpanded(GrossMarginCard, { data });
    const headline = textContent(findElements(tree, (el) => el.props["aria-live"] === "polite")[0]);
    expect(headline).toContain("Selasa 3 Nov: -Rp 16.699.789");
    expect(headline).toContain("-151,0%");
    expect(headline).toContain("Revenue 11,1 jt - Purchase 27,8 jt");
    expect(headline).not.toContain("—");
    expect(formatMarginDetail(negPoint)).toBe(headline);
  });

  it("mendukung pergantian mode Batang, Titik, dan Margin % serta marker Data s.d. pada rentang melampaui data", () => {
    const data = makeNovGrossMargin("2026-12-31");
    let tree = renderExpanded(GrossMarginCard, { data });

    expect(textContent(tree)).toContain("Data s.d. 29 Nov");
    // Pill Data s.d. ditempatkan di atas area plot (-top-7) dengan ruang mt-8 agar tidak menimpa label puncak 117,9 jt
    const markerPill = findElements(tree, (el) => el.props["data-marker-pill"] === "above")[0];
    expect(markerPill).toBeDefined();
    expect(String(markerPill.props.className)).toContain("-top-7");
    const plotRow = findElements(tree, (el) => el.type === "div" && String(el.props.className ?? "").includes("mt-8"))[0];
    expect(plotRow).toBeDefined();

    // Pindah ke mode Titik
    const titikBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Titik")[0];
    (titikBtn.props.onClick as () => void)();
    tree = renderExpanded(GrossMarginCard, { data });
    expect(textContent(tree)).toContain("1 titik = Rp");

    // Pindah ke mode Margin %
    const pctBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Margin %")[0];
    (pctBtn.props.onClick as () => void)();
    tree = renderExpanded(GrossMarginCard, { data });
    const svgs = findElements(tree, (el) => el.type === "svg");
    expect(svgs.length).toBeGreaterThanOrEqual(1);
    const pctDots = findElements(tree, (el) => el.props["data-margin-pct-dot"] !== undefined);
    expect(pctDots.length).toBe(29);
    expect(pctDots.some((d) => d.props["data-margin-pct-dot"] === "negative")).toBe(true);
  });

  it("merender rentang 1 tahun (unit minggu) secara bersih dengan 12 bulan tanpa pembanding", () => {
    const data = makeYearGrossMargin();
    expect(data.unit).toBe("minggu");
    const tree = renderExpanded(GrossMarginCard, { data });
    const txt = textContent(tree);

    expect(txt).toContain("Gross Operating Margin per minggu");
    expect(txt).toContain("9,4 M");
    expect(txt).toContain("Rp 9.385.469.406");
    expect(txt).toContain("Margin 74,8%");
    expect(txt).toContain("tanpa pembanding");
    expect(txt).toContain("Jan");
    expect(txt).toContain("Des");
    expect(findElements(tree, (el) => el.props["data-margin-baseline"] === "zero")).toHaveLength(0);
  });

  it("menampilkan status kosong jujur tanpa data tiruan ketika totalGrossMargin null", () => {
    const empty = buildGrossMarginData({
      start: "2026-12-01",
      end: "2026-12-15",
      totalRevenue: null,
      totalPurchase: 0,
      revenueDays: [],
      purchaseDays: [],
    });
    const tree = renderExpanded(GrossMarginCard, { data: empty });
    const txt = textContent(tree);
    expect(txt).toContain("Gross Operating Margin");
    expect(txt).toContain("Belum ada data");
    expect(txt).not.toContain("Rasio belanja VHP");
  });

  it("menempatkan GrossMarginCard tepat di antara 4 kartu angka operasional dan Target bulanan, HANYA pada tab Ringkasan", () => {
    const grossMargin = makeNovGrossMargin("2026-11-29");
    const props: SkeuoDashboardProps = {
      data: {
        meeting: {
          id: "m1",
          meeting_date: "2026-11-29",
          period_start: "2026-11-01",
          period_end: "2026-11-29",
          title: "Meeting 29 Nov 2026",
          notes: null,
          revenue_filename: "turnover-nov.xlsx",
          purchase_filename: "purchase-nov.xlsx",
          inventory_filename: "(Belum diunggah)",
          total_revenue: 1_001_561_520,
          total_purchase: 266_758_880,
          total_inventory: 0,
          purchase_to_revenue_pct: 26.6,
          inventory_to_revenue_ratio: 0,
          has_outlet_inventory: false,
          version: 1,
          created_at: "2026-11-29T18:00:00.000Z",
        },
        outlets: [
          {
            outlet_name: "Front Office",
            revenue_amount: 375_214_360,
            revenue_qty: 120,
            revenue_share_pct: 37.5,
            inventory_amount: null,
            prev_revenue_amount: null,
            revenue_available: true,
          },
          {
            outlet_name: "d'Bistro",
            revenue_amount: 326_347_160,
            revenue_qty: 420,
            revenue_share_pct: 32.6,
            inventory_amount: null,
            prev_revenue_amount: null,
            revenue_available: true,
          },
        ],
        suppliers: [],
        purchaseItems: [],
        inventoryItems: [],
        purchaseGroups: [],
        outletItems: [],
        previous: null,
      },
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: {
        month: "2026-11",
        through: "2026-11-29",
        meetingCount: 1,
        source: "fo",
        missingOutlets: [],
        outlets: [{ outlet_name: "Front Office", revenue: 375_214_360 }],
        purchases: [],
      },
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      revenueCharts: { months: [], days: [], categories: [], lastDay: "2026-11-29" },
      revenueForecast: {
        version: 2,
        propertyId: "prop-1",
        dataUntil: "2026-11-29",
        horizonDays: 30,
        forecastFrom: "2026-11-30",
        forecastTo: "2026-12-29",
        trainedAt: "2026-11-29T18:05:00.000Z",
        winnerModelId: "log_ridge",
        winnerModel: "Regresi Ridge Multi-Faktor",
        overallWapePct: 35.4,
        overallMae: 13_600_000,
        leaderboard: [],
        totalByDay: {},
        outletsByDay: {},
        outletMeta: {},
      },
      grossMargin,
      subtitle: "Periode 1–29 Nov 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    let tree = renderExpanded(SkeuoDashboard, props);
    const overviewText = textContent(tree);
    expect(overviewText).toContain("garis ungu = prediksi (maks 30 hr)");
    expect(overviewText).not.toContain("maks 14 hr");
    const idxOps = overviewText.indexOf("Pemakaian inventory");
    const idxGom = overviewText.indexOf("Gross Operating Margin");
    const idxTargets = overviewText.indexOf("Target bulanan");
    expect(idxOps).toBeGreaterThan(-1);
    expect(idxGom).toBeGreaterThan(idxOps);
    expect(idxTargets).toBeGreaterThan(idxGom);

    // Pindah ke tab Revenue, Purchase, dan Inventory: kartu Gross Operating Margin TIDAK boleh tampil
    for (const tabLabel of ["Revenue", "Purchase", "Inventory"]) {
      const tabBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === tabLabel)[0];
      expect(tabBtn).toBeDefined();
      (tabBtn.props.onClick as () => void)();
      tree = renderExpanded(SkeuoDashboard, props);
      expect(textContent(tree)).not.toContain("Gross Operating Margin");
    }
  });
});
