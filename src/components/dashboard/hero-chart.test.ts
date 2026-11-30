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
  };
});

import { chartPoints } from "@/lib/dashboard/day-series";
import type { RevenueCharts } from "@/lib/dashboard/revenue-trend";
import type { ForecastDayPoint, RevenueForecastPayload } from "@/lib/forecast/types";
import {
  DailyColumns,
  HeroChart,
  MiniBars,
  axisLabels,
  resolveSeriesForecast,
  smoothSvgPath,
} from "./hero-chart";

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

function makeCharts(daysCount = 29, start = "2026-11-01"): RevenueCharts {
  const days = Array.from({ length: daysCount }, (_, i) => {
    const date = addDays(start, i);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const base = isWeekend ? 32_000_000 : 18_000_000;
    return {
      date,
      outlets: {
        "Front Office": Math.round(base * 0.6),
        "d'Bistro": Math.round(base * 0.4),
      },
    };
  });
  return {
    months: [],
    days,
    categories: [],
    lastDay: days.at(-1)?.date ?? null,
  };
}

function makeForecastPayload(opts?: {
  dataUntil?: string;
  futurePredicted?: number;
  futureHigh?: number;
  includeOverflowDays?: boolean;
}): RevenueForecastPayload {
  const dataUntil = opts?.dataUntil ?? "2026-11-29";
  const futurePredicted = opts?.futurePredicted ?? 28_500_000;
  const futureHigh = opts?.futureHigh ?? 35_400_000;
  const totalByDay: Record<string, ForecastDayPoint> = {};
  const foByDay: Record<string, ForecastDayPoint> = {};
  const bistroByDay: Record<string, ForecastDayPoint> = {};

  // Historis 1..29 Nov
  for (let i = 0; i < 29; i += 1) {
    const d = addDays("2026-11-01", i);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    const pred = dow === 0 || dow === 6 ? 30_000_000 : 17_500_000;
    totalByDay[d] = { predicted: pred, low: Math.round(pred * 0.85), high: Math.round(pred * 1.15), isFuture: false, drivers: dow === 6 ? ["akhir pekan"] : [] };
    foByDay[d] = { predicted: Math.round(pred * 0.6), low: Math.round(pred * 0.5), high: Math.round(pred * 0.7), isFuture: false, drivers: [] };
    bistroByDay[d] = { predicted: pred - Math.round(pred * 0.6), low: Math.round(pred * 0.35), high: Math.round(pred * 0.45), isFuture: false, drivers: [] };
  }

  // Masa depan 1..14 hari (30 Nov .. 13 Des) dan opsional kebocoran hari +15..+18 untuk menguji hard cap UI
  const futureLimit = opts?.includeOverflowDays ? 18 : 14;
  for (let h = 1; h <= futureLimit; h += 1) {
    const d = addDays(dataUntil, h);
    const drivers =
      d === "2026-12-01"
        ? ["promo aktif", "risiko berita bencana"]
        : h % 7 === 6
          ? ["akhir pekan", "event terjadwal"]
          : ["pola musiman"];
    totalByDay[d] = {
      predicted: futurePredicted,
      low: Math.round(futurePredicted * 0.78),
      high: futureHigh,
      isFuture: true,
      drivers,
    };
    foByDay[d] = {
      predicted: Math.round(futurePredicted * 0.6),
      low: Math.round(futurePredicted * 0.48),
      high: Math.round(futureHigh * 0.6),
      isFuture: true,
      drivers,
    };
    bistroByDay[d] = {
      predicted: futurePredicted - Math.round(futurePredicted * 0.6),
      low: Math.round(futurePredicted * 0.3),
      high: futureHigh - Math.round(futureHigh * 0.6),
      isFuture: true,
      drivers: ["promo aktif"],
    };
  }

  return {
    version: 1,
    propertyId: "prop-1",
    dataUntil,
    horizonDays: 14,
    forecastFrom: addDays(dataUntil, 1),
    forecastTo: addDays(dataUntil, 14),
    trainedAt: "2026-11-29T18:05:00.000Z",
    winnerModelId: "huber_robust",
    winnerModel: "Regresi Robust Multi-Faktor",
    overallWapePct: 14.2,
    overallMae: 4_200_000,
    leaderboard: [
      { modelId: "huber_robust", model: "Regresi Robust Multi-Faktor", wapePct: 14.2, mae: 4_200_000, rmse: 5_100_000, smapePct: 15.1 },
    ],
    totalByDay,
    outletsByDay: {
      "Front Office": foByDay,
      "d'Bistro": bistroByDay,
    },
    outletMeta: {
      "Front Office": { winnerModelId: "huber_robust", winnerModel: "Regresi Robust Multi-Faktor", wapePct: 13.5, mae: 2_400_000, forecast14dTotal: 239_400_000 },
      "d'Bistro": { winnerModelId: "log_ridge", winnerModel: "Regresi Ridge Multi-Faktor", wapePct: 15.4, mae: 1_800_000, forecast14dTotal: 159_600_000 },
    },
  };
}

describe("axisLabels: mencegah label tanggal sumbu X saling menumpuk pada transisi bulan", () => {
  it("menghapus label 30 Nov agar tidak menumpuk dengan 1 Des pada rentang 1 Nov s.d. 12 Des", () => {
    const c = makeCharts(29);
    const { points } = chartPoints(c, "2026-11-01", "2026-12-12", null);
    const labels = axisLabels(points, "hari");
    const nonEmpty = labels.map((text, idx) => ({ text, idx })).filter((x) => x.text !== "");

    expect(nonEmpty.some((x) => x.text === "1 Des")).toBe(true);
    expect(nonEmpty.some((x) => x.text === "30 Nov")).toBe(false);
    for (let k = 1; k < nonEmpty.length; k += 1) {
      expect(nonEmpty[k].idx - nonEmpty[k - 1].idx).toBeGreaterThanOrEqual(4);
    }
  });

  it("tetap menampilkan 30 Nov pada rentang 1 s.d. 30 Nov ketika tidak ada 1 Des sesudahnya", () => {
    const c = makeCharts(29);
    const { points } = chartPoints(c, "2026-11-01", "2026-11-29", null);
    const labels = axisLabels(points, "hari");
    expect(labels[0]).toBe("1 Nov");
    expect(labels[29]).toBe("30 Nov");
  });

  it("menjaga jarak minimal 6 kolom (dan 8 kolom di tepi kanan) pada rentang panjang 1 Nov s.d. 31 Des agar 25 Des tidak menabrak 30 Des", () => {
    const c = makeCharts(29);
    const { points } = chartPoints(c, "2026-11-01", "2026-12-31", null);
    const labels = axisLabels(points, "hari");
    const nonEmpty = labels.map((text, idx) => ({ text, idx })).filter((x) => x.text !== "");

    expect(nonEmpty.some((x) => x.text === "1 Nov")).toBe(true);
    expect(nonEmpty.some((x) => x.text === "1 Des")).toBe(true);
    expect(nonEmpty.some((x) => x.text === "30 Nov")).toBe(false);
    // 25 Des dan 30 Des tidak boleh muncul bersamaan karena 30 Des rata kanan (-translate-x-full)
    expect(nonEmpty.some((x) => x.text === "25 Des") && nonEmpty.some((x) => x.text === "30 Des")).toBe(false);
    for (let k = 1; k < nonEmpty.length; k += 1) {
      const gap = nonEmpty[k].idx - nonEmpty[k - 1].idx;
      const minRequired = nonEmpty[k].idx >= points.length - 2 ? 8 : 6;
      expect(gap).toBeGreaterThanOrEqual(minRequired);
    }
  });
});

describe("resolveSeriesForecast & smoothSvgPath: batas keras 14 hari dan klip >= 0", () => {
  it("memotong ketat prediksi tepat di dataUntil + 14 hari walau input punya tanggal lebih jauh", () => {
    const c = makeCharts(29);
    const payload = makeForecastPayload({ includeOverflowDays: true });
    const { points } = chartPoints(c, "2026-11-01", "2026-12-31", null);
    const resolved = resolveSeriesForecast(points, "hari", payload.totalByDay, payload.dataUntil, payload.horizonDays);

    const idxDec13 = points.findIndex((p) => p.start === "2026-12-13");
    const idxDec14 = points.findIndex((p) => p.start === "2026-12-14");
    const idxDec16 = points.findIndex((p) => p.start === "2026-12-16");

    expect(resolved[idxDec13]?.isFuture).toBe(true);
    expect(resolved[idxDec14]).toBeNull();
    expect(resolved[idxDec16]).toBeNull();
    expect(resolved.filter((r) => r?.isFuture).length).toBe(14);
  });

  it("menghasilkan kurva cubic Bezier halus dengan seluruh koordinat Y terklip di [0, 100]", () => {
    const coords = [
      { x: 0, y: 98 },
      { x: 100, y: 12 },
      { x: 200, y: 99 },
      { x: 300, y: 15 },
      { x: 400, y: 100 },
    ];
    const d = smoothSvgPath(coords, 0, 100);
    expect(d.startsWith("M")).toBe(true);
    expect(d.includes("C")).toBe(true);

    // Setiap pasangan x,y pada perintah M dan C harus memiliki y dalam [0, 100]
    const pairs = [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)];
    expect(pairs.length).toBeGreaterThanOrEqual(coords.length);
    for (const m of pairs) {
      const y = Number(m[2]);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
  });
});

describe("DailyColumns: backward compatibility OutletPromoAudit dan overlay prediksi", () => {
  beforeEach(resetHooks);

  it("tanpa prop forecast (seperti OutletPromoAudit), tidak menampilkan kurva atau legenda prediksi", () => {
    const c = makeCharts(14);
    const series = chartPoints(c, "2026-11-01", "2026-11-14", null);
    const tree = renderExpanded(DailyColumns, { ...series, shape: "batang" });
    const svgs = findElements(tree, (el) => el.type === "svg");
    const txt = textContent(tree);

    expect(svgs).toHaveLength(0);
    expect(txt).not.toContain("prediksi (maks 14 hr)");
  });

  it("menaikkan skala sumbu Y agar titik prediksi tinggi tidak terpotong dan merender tepat batas 14 hari", () => {
    const c = makeCharts(29);
    const payload = makeForecastPayload({ futurePredicted: 85_000_000, futureHigh: 100_000_000, includeOverflowDays: true });
    const series = chartPoints(c, "2026-11-01", "2026-12-31", null);
    const tree = renderExpanded(DailyColumns, {
      ...series,
      shape: "batang",
      forecast: payload.totalByDay,
      forecastMeta: {
        dataUntil: payload.dataUntil,
        horizonDays: payload.horizonDays,
        winnerModel: payload.winnerModel,
        wapePct: payload.overallWapePct,
        trainedAt: payload.trainedAt,
      },
    });

    // Batang aktual tertinggi adalah 32 jt, tetapi max skala Y harus >= 100 jt -> tinggi batang 32 jt <= 30% (bukan 86%)
    const barButtons = findElements(tree, (el) => el.type === "button" && typeof el.props["aria-label"] === "string");
    const satBtn = barButtons[6]; // Sabtu 7 Nov = 32 jt
    const coloredBar = findElements(satBtn, (el) => el.type === "span" && typeof (el.props.style as { height?: string } | undefined)?.height === "string")[0];
    const barHeightPct = parseFloat((coloredBar.props.style as { height: string }).height);
    expect(barHeightPct).toBeLessThan(35);

    // Titik prediksi masa depan berhenti tepat di 14 titik (30 Nov .. 13 Des)
    const futureDots = findElements(tree, (el) => el.props["data-forecast-dot"] === "future");
    expect(futureDots).toHaveLength(14);

    // SVG mengandung path kurva historis, kurva masa depan #4F46E5, dan pita ketidakpastian
    const paths = findElements(tree, (el) => el.type === "path");
    expect(paths.some((p) => p.props.stroke === "#4F46E5" && p.props.strokeOpacity === 0.78)).toBe(true);
    expect(paths.some((p) => p.props.stroke === "#4F46E5" && p.props.strokeOpacity === 1)).toBe(true);
    expect(paths.some((p) => p.props.fill === "#4F46E5")).toBe(true);

    // Legenda dan ringkasan model bebas em dash dan bebas nama mesin AI
    const txt = textContent(tree);
    expect(txt).toContain("prediksi (maks 14 hr)");
    expect(txt).toContain("Regresi Robust Multi-Faktor");
    expect(txt).toContain("WAPE 14,2%");
    expect(txt).not.toContain("—");
    expect(txt).not.toMatch(/\b(gemini|chatgpt|openai|claude|gpt-4|llm)\b/i);
  });

  it("menampilkan aktual + prediksi pada hover hari aktual, serta rentang + faktor (termasuk berita) pada hari masa depan", () => {
    const c = makeCharts(29);
    const payload = makeForecastPayload();
    const series = chartPoints(c, "2026-11-01", "2026-12-12", null);
    const props = {
      ...series,
      shape: "batang" as const,
      forecast: payload.totalByDay,
      forecastMeta: {
        dataUntil: payload.dataUntil,
        horizonDays: payload.horizonDays,
        winnerModel: payload.winnerModel,
        wapePct: payload.overallWapePct,
        trainedAt: payload.trainedAt,
      },
    };

    let tree = renderExpanded(DailyColumns, props);
    const buttons = findElements(tree, (el) => el.type === "button" && typeof el.props.onMouseEnter === "function");

    // Hover hari aktual: 14 Nov (indeks 13)
    (buttons[13].props.onMouseEnter as () => void)();
    tree = renderExpanded(DailyColumns, props);
    const headlineActual = textContent(findElements(tree, (el) => el.props["aria-live"] === "polite")[0]);
    expect(headlineActual).toContain("Sabtu 14 Nov:");
    expect(headlineActual).toContain("prediksi Rp 30.000.000");

    // Hover hari masa depan dalam 14 hari: Selasa 1 Des (indeks 30)
    (buttons[30].props.onMouseEnter as () => void)();
    tree = renderExpanded(DailyColumns, props);
    const headlineFuture = textContent(findElements(tree, (el) => el.props["aria-live"] === "polite")[0]);
    expect(headlineFuture).toContain("Selasa 1 Des: prediksi Rp 28.500.000");
    expect(headlineFuture).toContain("rentang Rp 22.230.000 s.d. Rp 35.400.000");
    expect(headlineFuture).toContain("promo aktif");
    expect(headlineFuture).toContain("risiko berita bencana");
    expect(headlineFuture).not.toContain("—");
  });
});

describe("HeroChart: toggle Prediksi bawaan aktif dan garis putus-putus ungu di mode Outlet", () => {
  beforeEach(resetHooks);

  it("menyediakan toggle Prediksi bawaan aktif yang menyembunyikan kurva saat dimatikan, dan mendukung mode Outlet", () => {
    const c = makeCharts(29);
    const payload = makeForecastPayload();
    const props = {
      charts: c,
      start: "2026-11-01",
      end: "2026-12-12",
      outlets: ["Front Office", "d'Bistro"],
      forecast: payload,
    };

    let tree = renderExpanded(HeroChart, props);
    const toggleBtn = findElements(tree, (el) => el.type === "button" && textContent(el).includes("Prediksi"))[0];
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn.props["aria-pressed"]).toBe(true);
    expect(findElements(tree, (el) => el.type === "path" && el.props.stroke === "#4F46E5").length).toBeGreaterThan(0);

    // Matikan toggle Prediksi
    (toggleBtn.props.onClick as () => void)();
    tree = renderExpanded(HeroChart, props);
    const toggleOff = findElements(tree, (el) => el.type === "button" && textContent(el).includes("Prediksi"))[0];
    expect(toggleOff.props["aria-pressed"]).toBe(false);
    expect(findElements(tree, (el) => el.type === "path" && el.props.stroke === "#4F46E5")).toHaveLength(0);

    // Nyalakan lagi dan pindah ke mode Outlet
    (toggleOff.props.onClick as () => void)();
    tree = renderExpanded(HeroChart, props);
    const outletBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Outlet")[0];
    (outletBtn.props.onClick as () => void)();
    tree = renderExpanded(HeroChart, props);

    const dashedForecastPaths = findElements(
      tree,
      (el) => el.type === "path" && el.props.stroke === "#4F46E5" && typeof el.props.strokeDasharray === "string",
    );
    expect(dashedForecastPaths.length).toBe(2);
  });
});

describe("MiniBars: overlay garis prediksi ungu & perluasan sumbu proporsional per outlet", () => {
  beforeEach(resetHooks);

  it("memperpanjang sumbu secara proporsional maks 14 hari ke depan, menggambar garis ungu, tanpa button bersarang, dan menampilkan tooltip Prediksi", () => {
    const c = makeCharts(29);
    const payload = makeForecastPayload({ includeOverflowDays: true });
    const props = {
      charts: c,
      start: "2026-11-01",
      end: "2026-12-31",
      outlet: "Front Office",
      forecast: payload.outletsByDay["Front Office"],
      dataUntil: payload.dataUntil,
      horizonDays: payload.horizonDays,
    };

    let tree = renderExpanded(MiniBars, props);

    // Tidak boleh ada <button> bersarang di dalam MiniBars (dirender di dalam tombol baris outlet)
    expect(findElements(tree, (el) => el.type === "button")).toHaveLength(0);

    // 29 hari aktual + tepat 14 hari masa depan = 43 slot (berhenti ketat di 13 Des)
    const slots = findElements(tree, (el) => el.props["data-minibar-slot"] !== undefined);
    expect(slots).toHaveLength(43);

    // Overlay SVG ungu hadir
    const purplePaths = findElements(tree, (el) => el.type === "path" && el.props.stroke === "#4F46E5");
    expect(purplePaths.length).toBeGreaterThanOrEqual(2);

    // Hover slot masa depan 1 Des (indeks 30) menampilkan tooltip tanggal & Prediksi: Rp ...
    (slots[30].props.onMouseEnter as () => void)();
    tree = renderExpanded(MiniBars, props);
    const tooltip = findElements(tree, (el) => el.props["data-minibar-tooltip"] === "true")[0];
    expect(tooltip).toBeDefined();
    const tipText = textContent(tooltip);
    expect(tipText).toContain("1 Des");
    expect(tipText).toContain("Prediksi: Rp 17.100.000");
    expect(tipText).not.toContain("—");

    // Hover slot aktual 14 Nov (indeks 13) menampilkan aktual dan Prediksi: Rp ...
    (slots[13].props.onMouseEnter as () => void)();
    tree = renderExpanded(MiniBars, props);
    const tipActual = textContent(findElements(tree, (el) => el.props["data-minibar-tooltip"] === "true")[0]);
    expect(tipActual).toContain("Sabtu 14 Nov:");
    expect(tipActual).toContain("Rp 19.200.000");
    expect(tipActual).toContain("Prediksi: Rp 18.000.000");
  });

  it("tetap backward-compatible tanpa prop forecast dan tidak menampilkan overlay SVG ungu", () => {
    const c = makeCharts(14);
    const tree = renderExpanded(MiniBars, {
      charts: c,
      start: "2026-11-01",
      end: "2026-11-20",
      outlet: "Front Office",
    });

    const slots = findElements(tree, (el) => el.props["data-minibar-slot"] !== undefined);
    expect(slots).toHaveLength(14);
    expect(findElements(tree, (el) => el.type === "svg")).toHaveLength(0);
  });

  it("mengagregasi prediksi pada unit mingguan dan menghentikan prediksi setelah batas 14 hari", () => {
    const c = makeCharts(80, "2026-09-11");
    const payload = makeForecastPayload({ includeOverflowDays: true });
    const series = chartPoints(c, "2026-09-11", "2026-12-31", null);
    expect(series.unit).toBe("minggu");
    const resolved = resolveSeriesForecast(series.points, series.unit, payload.totalByDay, payload.dataUntil, payload.horizonDays);

    const weekAfterLimit = series.points.findIndex((p) => p.start >= "2026-12-14");
    expect(weekAfterLimit).toBeGreaterThan(-1);
    expect(resolved[weekAfterLimit]).toBeNull();
    const weekWithFuture = series.points.findIndex((p) => p.start === "2026-11-30");
    expect(weekWithFuture).toBeGreaterThan(-1);
    expect(resolved[weekWithFuture]?.isFuture).toBe(true);
    expect(resolved[weekWithFuture]?.predicted).toBeGreaterThan(0);
  });
});
