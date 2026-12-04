import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { HkItemRow, HkMovementRow } from "../sheets/queries";
import { assembleGraph, type GraphInput } from "../knowledge-graph/assemble";
import { formatKnowledgeGraphGrounding } from "../knowledge-graph/ai-grounding";
import { buildOutletKnowledgeContext } from "../knowledge-graph/context";
import { buildDeterministicAnalysis } from "../ai/market-analyst";
import { buildInternalOperationalActionItems } from "../market/outlet-action-plan";
import type { InternalOutletSignalsMap } from "./internal-signals-types";
import { buildInventorySignalsByOutlet, buildPurchaseSignal } from "./purchase-inventory-signals";

const FORBIDDEN_VALUE_KEYS = new Set([
  "amount",
  "totalAmount",
  "total_amount",
  "total",
  "budget",
  "monthlyBudget",
  "monthly_budget",
  "stock",
  "usage",
  "transferred",
  "stockValue",
  "stock_value",
  "closingValue",
  "outValue",
  "totalCost",
  "spent",
  "revenue",
  "price",
  "average_price",
]);

function findForbiddenKeys(value: unknown, path = "$", acc: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((v, idx) => findForbiddenKeys(v, `${path}[${idx}]`, acc));
    return acc;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const next = `${path}.${k}`;
      if (FORBIDDEN_VALUE_KEYS.has(k)) acc.push(next);
      findForbiddenKeys(v, next, acc);
    }
  }
  return acc;
}

const hkItem = (
  periodMonth: string,
  code: string,
  name: string,
  price: number | null,
  awal: number | null,
  akhir: number | null,
): HkItemRow => ({
  period_month: periodMonth,
  item_code: code,
  item_name: name,
  unit: "Pcs",
  stock_awal: awal,
  total_in: 0,
  total_out: awal !== null && akhir !== null ? awal - akhir : 0,
  stock_akhir: akhir,
  average_price: price,
  stock_value: price !== null && akhir !== null ? price * akhir : null,
});

const hkMove = (
  periodMonth: string,
  date: string,
  code: string,
  qtyOut: number | null,
  location: string | null,
  qtyIn: number | null = null,
): HkMovementRow => ({
  period_month: periodMonth,
  movement_date: date,
  item_code: code,
  day: Number(date.slice(8, 10)),
  qty_in: qtyIn,
  qty_out: qtyOut,
  location,
});

describe("buildPurchaseSignal (Zero Rupiah Leak)", () => {
  it("mengembalikan null saat data pembelian periode aktif kosong (Zero Mock)", () => {
    const res = buildPurchaseSignal({
      month: "2026-11",
      dataThrough: "2026-11-24",
      articleRows: [],
      supplierRows: [],
      budgetRows: [{ division: "Food", monthly_budget: 100_000_000, version: 1 }],
    });
    expect(res).toBeNull();
  });

  it("menghitung porsi divisi, pertumbuhan MoM, realisasi budget % dan pemasok tanpa satu pun angka rupiah", () => {
    const res = buildPurchaseSignal({
      month: "2026-11",
      dataThrough: "2026-11-24",
      articleRows: [
        { bucket: "curr", art_no: "1100005", total_amount: 45_123_456 },
        { bucket: "curr", art_no: "1101002", total_amount: 15_000_000 },
        { bucket: "curr", art_no: "5501029", total_amount: 25_000_000 },
        { bucket: "curr", art_no: "002200004", total_amount: 15_000_000 },
        { bucket: "prev", art_no: "1100005", total_amount: 40_000_000 },
        { bucket: "prev", art_no: "4456010", total_amount: 20_000_000 },
      ],
      supplierRows: [
        { supplier_name: "PT PANGAN SEGAR", total_amount: 45_123_456, line_count: 14 },
        { supplier_name: "CV TEKNIK MANDIRI", total_amount: 25_000_000, line_count: 8 },
      ],
      budgetRows: [
        { division: "Food", monthly_budget: 50_000_000, version: 1 },
        { division: "Engineering", monthly_budget: 100_000_000, version: 1 },
      ],
    });

    expect(res).not.toBeNull();
    expect(res!.month).toBe("2026-11");
    expect(res!.dataThrough).toBe("2026-11-24");
    expect(res!.momChangePct).toBeCloseTo(66.9, 1);

    const food = res!.divisions.find((d) => d.division === "Food")!;
    const eng = res!.divisions.find((d) => d.division === "Engineering")!;
    const bev = res!.divisions.find((d) => d.division === "Beverage")!;
    expect(food.sharePct).toBeCloseTo(60.0, 1);
    expect(food.budgetUsedPct).toBeCloseTo(120.2, 1);
    expect(food.overBudget).toBe(true);
    expect(food.momChangePct).toBeCloseTo(50.3, 1);
    expect(food.topSubGroups[0].name).toBe("Poultry Product");

    expect(eng.sharePct).toBeCloseTo(25.0, 1);
    expect(eng.budgetUsedPct).toBe(25);
    expect(eng.overBudget).toBe(false);

    expect(bev.sharePct).toBeCloseTo(15.0, 1);
    expect(bev.budgetUsedPct).toBeNull();
    expect(bev.overBudget).toBeNull();
    expect(bev.momChangePct).toBeNull();

    expect(res!.topSuppliers[0].name).toBe("PT PANGAN SEGAR");
    expect(res!.topSuppliers[0].sharePct).toBeCloseTo(45.1, 1);
    expect(res!.topSuppliers[0].lineCount).toBe(14);

    expect(findForbiddenKeys(res)).toEqual([]);
    const json = JSON.stringify(res);
    expect(json).not.toMatch(/\bRp\.?\s*[\d.,]+/i);
    expect(json).not.toContain("45123456");
    expect(json).not.toContain("50000000");
  });
});

describe("buildInventorySignalsByOutlet (Zero Rupiah Leak)", () => {
  it("mengembalikan null untuk seluruh outlet bila tidak ada tab bulan aktif di sheet", () => {
    const out = buildInventorySignalsByOutlet({
      activeMonth: "2026-10",
      prevMonth: "2026-09",
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      prevStart: "2026-09-01",
      prevEnd: "2026-09-30",
      itemsByStore: {
        hk: [hkItem("2026-11-01", "3304004", "Shower Cap", 500, 100, 80)],
      },
      movementsByStore: {},
    });
    expect(out.resort).toBeNull();
    expect(out["sunset-grill"]).toBeNull();
  });

  it("menghitung rasio gudang, anti-dobel kirim Main Store -> HK, lokasi kosong, dan pemetaan ke outlet tanpa rupiah", () => {
    const out = buildInventorySignalsByOutlet({
      activeMonth: "2026-11",
      prevMonth: "2026-10",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-24",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-24",
      itemsByStore: {
        hk: [
          hkItem("2026-10-01", "3304004", "Shower Cap", 500, 300, 200),
          hkItem("2026-11-01", "3304004", "Shower Cap", 500, 200, 140),
          hkItem("2026-11-01", "3303001", "Sabun", 2_000, 100, 50),
        ],
        main: [
          hkItem("2026-11-01", "3304004", "Shower Cap", 500, 600, 0),
          hkItem("2026-11-01", "1107782", "Beras", 15_000, 50, 25),
        ],
        bev: [hkItem("2026-11-01", "2200001", "Soda", 10_000, 100, 60)],
        eng: [],
      },
      movementsByStore: {
        hk: [
          hkMove("2026-10-01", "2026-10-10", "3304004", 100, "Room"),
          hkMove("2026-11-01", "2026-11-05", "3304004", 60, "Room"),
          hkMove("2026-11-01", "2026-11-06", "3303001", 50, ""),
        ],
        main: [
          hkMove("2026-11-01", "2026-11-05", "3304004", 500, "hk"),
          hkMove("2026-11-01", "2026-11-06", "3304004", 100, "spa"),
          hkMove("2026-11-01", "2026-11-05", "1107782", 25, "kicen5,sg1"),
        ],
        bev: [
          hkMove("2026-11-01", "2026-11-08", "2200001", 30, "SG"),
          hkMove("2026-11-01", "2026-11-08", "2200001", 10, "DBC"),
        ],
        eng: [],
      },
    });

    const resort = out.resort!;
    expect(resort).not.toBeNull();
    expect(resort.connectedCount).toBe(3);
    expect(resort.notConnectedNames).toEqual(["Inventory Engineering", "Inventory Food"]);

    const hkStore = resort.stores.find((s) => s.key === "hk")!;
    const mainStore = resort.stores.find((s) => s.key === "main")!;
    const bevStore = resort.stores.find((s) => s.key === "bev")!;

    expect(hkStore.unlocatedOutCount).toBe(1);
    expect(hkStore.usageMomChangePct).toBeCloseTo(160, 1);

    // Main Store mengirim 500 * 500 = 250.000 ke HK (dari total keluar 250.000 + 50.000 + 375.000 = 675.000) -> ~37%
    expect(mainStore.transferredToHkSharePct).toBeCloseTo(37.0, 1);
    // Lokasi konsumsi Main Store tidak lagi memasukkan kiriman HK yang sudah ditransfer ke gudang HK
    expect(mainStore.topUsageLocations.some((l) => l.location === "HK")).toBe(false);
    expect(mainStore.usageMomChangePct).toBeNull();

    expect(bevStore.topUsageLocations.map((l) => l.location)).toEqual(["Sunset Grill", "DBC"]);
    expect(out["sunset-grill"]?.outletLocationUsage.map((u) => u.storeKey).sort()).toEqual(["bev", "main"]);
    expect(out.dspa?.outletLocationUsage.map((u) => u.storeKey)).toEqual(["main"]);
    expect(out["dragon-beach-club"]?.outletLocationUsage[0].sharePct).toBe(25);

    expect(findForbiddenKeys(out)).toEqual([]);
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/\bRp\.?\s*[\d.,]+/i);
    expect(json).not.toContain("375000");
    expect(json).not.toContain("250000");
  });

  it("mengabaikan average_price negatif pada pemakaian lokasi agar tidak mengurangi biaya lokasi yang sah", () => {
    const out = buildInventorySignalsByOutlet({
      activeMonth: "2026-11",
      prevMonth: "2026-10",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-24",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-24",
      itemsByStore: {
        hk: [
          hkItem("2026-11-01", "3304004", "Shower Cap", 1_000, 100, 90),
          hkItem("2026-11-01", "3304099", "Salah Harga", -50_000, 100, 90),
        ],
      },
      movementsByStore: {
        hk: [
          hkMove("2026-11-01", "2026-11-05", "3304004", 10, "Room"),
          hkMove("2026-11-01", "2026-11-05", "3304099", 10, "Room"),
        ],
      },
    });
    const hkStore = out.resort?.stores.find((s) => s.key === "hk");
    expect(hkStore?.topUsageLocations).toEqual([{ location: "Room", sharePct: 100, itemCount: 1 }]);
  });
});

describe("Integrasi Knowledge Graph, AI Grounding & Rekomendasi (Pembelian & Stok Gudang)", () => {
  it("membangun simpul operasional:pembelian:* dan operasional:gudang:*, memperbarui digestHash, dan bebas rupiah", () => {
    const purchase = buildPurchaseSignal({
      month: "2026-11",
      dataThrough: "2026-11-24",
      articleRows: [
        { bucket: "curr", art_no: "1100005", total_amount: 60_000_000 },
        { bucket: "curr", art_no: "4456010", total_amount: 40_000_000 },
        { bucket: "prev", art_no: "1100005", total_amount: 50_000_000 },
      ],
      supplierRows: [{ supplier_name: "PT PANGAN SEGAR", total_amount: 60_000_000, line_count: 10 }],
      budgetRows: [{ division: "Food", monthly_budget: 50_000_000, version: 1 }],
    })!;

    const invMap = buildInventorySignalsByOutlet({
      activeMonth: "2026-11",
      prevMonth: "2026-10",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-24",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-24",
      itemsByStore: {
        hk: [hkItem("2026-11-01", "3304004", "Shower Cap", 500, 200, 140)],
        bev: [hkItem("2026-11-01", "2200001", "Soda", 10_000, 100, 60)],
      },
      movementsByStore: {
        hk: [hkMove("2026-11-01", "2026-11-05", "3304004", 60, "")],
        bev: [hkMove("2026-11-01", "2026-11-08", "2200001", 40, "SG")],
      },
    });

    const baseSignals: InternalOutletSignalsMap = {
      resort: {
        outletKey: "resort",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
      "sunset-grill": {
        outletKey: "sunset-grill",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
      "dragon-beach-club": {
        outletKey: "dragon-beach-club",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
      dbistro: {
        outletKey: "dbistro",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
      dbar: {
        outletKey: "dbar",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
      dspa: {
        outletKey: "dspa",
        source: "vhp",
        dataThrough: "2026-11-24",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        acquisition: null,
        purchase: null,
        inventory: null,
      },
    };

    const withSignals: InternalOutletSignalsMap = {
      ...baseSignals,
      resort: { ...baseSignals.resort, purchase, inventory: invMap.resort },
      "sunset-grill": { ...baseSignals["sunset-grill"], inventory: invMap["sunset-grill"] },
    };

    const commonInput: Omit<GraphInput, "internalSignals"> = {
      now: new Date("2026-11-27T05:00:00Z"),
      range: { from: "2026-11-01", to: "2026-11-24", label: "1 Nov 2026 – 24 Nov 2026" },
      ownOutlets: [
        { outletKey: "resort", competitorName: "Sanghyang Resort", label: "Kamar & Resort" },
        { outletKey: "sunset-grill", competitorName: "Sunset Grill", label: "Sunset Grill" },
      ],
      competitors: [],
      promos: [],
      reviews: [],
      articles: [],
      tpk: null,
      marketSize: {
        daysPerMonth: 30,
        tpk: null,
        marketCapMonthly: null,
        sanghyang: { actual: null, estimatedShare: null },
        rows: [],
      } as unknown as GraphInput["marketSize"],
      ratesCapturedAt: "2026-11-27",
      rates: [],
    };

    const emptyGraph = assembleGraph({ ...commonInput, internalSignals: baseSignals });
    const enrichedGraph = assembleGraph({ ...commonInput, internalSignals: withSignals });

    expect(enrichedGraph.nodes.some((n) => n.id === "operasional:pembelian:resort")).toBe(true);
    expect(enrichedGraph.nodes.some((n) => n.id === "operasional:gudang:resort")).toBe(true);
    expect(
      enrichedGraph.links.some(
        (l) => l.source === "operasional:pembelian:resort" && l.target === "operasional:gudang:resort",
      ),
    ).toBe(true);

    const ctxWithout = buildOutletKnowledgeContext(emptyGraph, "resort", "1 Nov 2026 - 24 Nov 2026");
    const ctxWith = buildOutletKnowledgeContext(enrichedGraph, "resort", "1 Nov 2026 - 24 Nov 2026");
    expect(ctxWith.digestHash).not.toBe(ctxWithout.digestHash);

    const sgCtx = buildOutletKnowledgeContext(enrichedGraph, "sunset-grill", "1 Nov 2026 - 24 Nov 2026");
    const grounding = formatKnowledgeGraphGrounding([ctxWith, sgCtx], "30 November 2026 10.00");
    expect(grounding).toMatch(/pembelian VHP/i);
    expect(grounding).toMatch(/stok gudang/i);
    expect(grounding).toMatch(/pemakaian gudang/i);
    expect(grounding).not.toMatch(/\bRp\.?\s*[\d.,]+/i);
    expect(grounding).not.toMatch(/—/);

    const det = buildDeterministicAnalysis(ctxWith, "fp-test");
    const detText = det.headToHeadNarrative.teramati.join(" ");
    expect(detText).toMatch(/Belanja VHP/i);
    expect(detText).toMatch(/gudang/i);
    expect(detText).not.toMatch(/\bRp\.?\s*[\d.,]+/i);

    const items = buildInternalOperationalActionItems(withSignals.resort, "Kamar & Resort");
    expect(items.some((it) => /belanja|pembelian/i.test(it.finding))).toBe(true);
    expect(items.some((it) => /gudang|lembar/i.test(it.finding))).toBe(true);
    for (const it of items) {
      expect(`${it.finding} ${it.action}`).not.toMatch(/\bRp\.?\s*[\d.,]+|pesaing|registri|gemini|flash-lite/i);
      for (const m of it.finding.matchAll(/(\d+)%/g)) {
        expect(Number(m[1])).toBeLessThanOrEqual(100);
      }
    }
  });
});
