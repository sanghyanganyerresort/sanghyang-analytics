/**
 * Builder murni sinyal Pembelian VHP dan Stok Gudang Google Sheets tanpa nominal rupiah.
 *
 * Seluruh perhitungan nilai stok, pemakaian, dan pembelian dilakukan di memori lalu dikonversi
 * menjadi persentase, rasio, porsi, peringkat, dan hitungan item sebelum dikembalikan.
 */
import { hkLocationShares, NO_LOCATION } from "../dashboard/dashboard-calc";
import { budgetStatus, mergeBudgets } from "../dashboard/division-budgets";
import { hkLedger } from "../dashboard/hk-ledger";
import { INVENTORY_DEPARTMENTS } from "../dashboard/inventory-departments";
import { outletKey as normOutletKey } from "../dashboard/outlet-match";
import { articleGroup } from "../dashboard/purchase-groups";
import { OUTLET_KEYS, type OutletKey } from "../market/outlet-filters";
import type { HkItemRow, HkMovementRow } from "../sheets/queries";
import type { StockStore } from "../sheets/source";
import { NO_DESTINATION, storeDestinationShares } from "../sheets/store-sheets";
import type {
  InternalInventorySignal,
  InternalInventoryStoreKey,
  InternalInventoryStoreSignal,
  InternalPurchaseDivisionSignal,
  InternalPurchaseSignal,
} from "./internal-signals-types";

export interface PurchaseArticleBucketRow {
  bucket: string;
  art_no: string;
  total_amount: number;
}

export interface PurchaseSupplierAggRow {
  supplier_name: string;
  total_amount: number;
  line_count: number;
}

export interface PurchaseDivisionBudgetRow {
  division: string;
  monthly_budget: number;
  version: number;
}

export interface BuildInventorySignalsInput {
  activeMonth: string;
  prevMonth: string;
  periodStart: string;
  periodEnd: string;
  prevStart: string;
  prevEnd: string;
  itemsByStore: Partial<Record<StockStore, HkItemRow[]>>;
  movementsByStore: Partial<Record<StockStore, HkMovementRow[]>>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildPurchaseSignal(input: {
  month: string;
  dataThrough: string | null;
  articleRows: PurchaseArticleBucketRow[];
  supplierRows: PurchaseSupplierAggRow[];
  budgetRows: PurchaseDivisionBudgetRow[];
}): InternalPurchaseSignal | null {
  if (!input.dataThrough || input.articleRows.length === 0) return null;

  const currDiv = new Map<string, number>();
  const prevDiv = new Map<string, number>();
  const currSubs = new Map<string, Map<string, number>>();
  let currTotal = 0;
  let prevTotal = 0;

  for (const r of input.articleRows) {
    const val = Number(r.total_amount) || 0;
    if (val === 0) continue;
    const { main, sub } = articleGroup(r.art_no);
    if (r.bucket === "curr") {
      currTotal += val;
      currDiv.set(main, (currDiv.get(main) ?? 0) + val);
      const subMap = currSubs.get(main) ?? new Map<string, number>();
      subMap.set(sub, (subMap.get(sub) ?? 0) + val);
      currSubs.set(main, subMap);
    } else {
      prevTotal += val;
      prevDiv.set(main, (prevDiv.get(main) ?? 0) + val);
    }
  }

  if (!(currTotal > 0)) return null;

  const budgets = new Map(mergeBudgets(input.budgetRows).map((b) => [b.division, b.monthlyBudget]));
  const divisions: InternalPurchaseDivisionSignal[] = [...currDiv.entries()]
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .map(([division, total]) => {
      const prevVal = prevDiv.get(division) ?? 0;
      const budget = budgets.get(division) ?? 0;
      const bStatus = budgetStatus(total, budget);
      const subMap = currSubs.get(division) ?? new Map<string, number>();
      const topSubGroups = [...subMap.entries()]
        .filter(([, subTotal]) => subTotal > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
        .slice(0, 2)
        .map(([name, subTotal]) => ({
          name,
          sharePct: round1((subTotal / total) * 100),
        }));
      return {
        division,
        sharePct: round1((total / currTotal) * 100),
        momChangePct: prevVal > 0 ? round1(((total - prevVal) / prevVal) * 100) : null,
        budgetUsedPct: bStatus ? round1(bStatus.usedPct) : null,
        overBudget: bStatus ? bStatus.over : null,
        topSubGroups,
      };
    });

  const topSuppliers = input.supplierRows
    .filter((s) => (Number(s.total_amount) || 0) > 0 && s.supplier_name.trim().length > 0)
    .sort((a, b) => b.total_amount - a.total_amount || b.line_count - a.line_count || a.supplier_name.localeCompare(b.supplier_name, "id"))
    .slice(0, 5)
    .map((s) => ({
      name: s.supplier_name.trim(),
      sharePct: round1((s.total_amount / currTotal) * 100),
      lineCount: s.line_count,
    }));

  return {
    month: input.month,
    dataThrough: input.dataThrough,
    momChangePct: prevTotal > 0 ? round1(((currTotal - prevTotal) / prevTotal) * 100) : null,
    divisions,
    topSuppliers,
  };
}

function mapLocationToOutletKey(location: string): OutletKey | null {
  const norm = normOutletKey(location);
  if (norm === "sunset grill" || norm === "sg") return "sunset-grill";
  if (norm === "bistro" || norm === "room service" || norm === "banquet") return "dbistro";
  if (norm === "dbc") return "dragon-beach-club";
  if (norm === "bar") return "dbar";
  if (norm === "spa") return "dspa";
  if (norm === "front office" || norm === "fo" || norm === "room" || norm === "public area" || norm === "lobby") {
    return "resort";
  }
  return null;
}

interface StoreConsumptionBreakdown {
  transferredCost: number;
  usageLocations: Map<string, { label: string; cost: number; items: Set<string> }>;
}

function computeStoreConsumptionBreakdown(
  monthItems: HkItemRow[],
  movementsInPeriod: HkMovementRow[],
  sharesFn: (raw: string | null) => { key: string; label: string; share: number }[],
  movedIntoHkCodes?: Set<string>,
): StoreConsumptionBreakdown {
  const priceMap = new Map(monthItems.map((i) => [i.item_code, i.average_price]));
  const usageLocations = new Map<string, { label: string; cost: number; items: Set<string> }>();
  let transferredCost = 0;

  for (const m of movementsInPeriod) {
    if (!m.qty_out || m.qty_out <= 0 || m.movement_kind === "transfer_out") continue;
    const price = priceMap.get(m.item_code);
    if (price === null || price === undefined || price < 0) continue;
    for (const { key, label, share } of sharesFn(m.location)) {
      const cost = m.qty_out * price * share;
      if (movedIntoHkCodes && label === "HK" && movedIntoHkCodes.has(m.item_code)) {
        transferredCost += cost;
        continue;
      }
      const cur = usageLocations.get(key) ?? { label, cost: 0, items: new Set<string>() };
      cur.cost += cost;
      cur.items.add(m.item_code);
      usageLocations.set(key, cur);
    }
  }

  return { transferredCost, usageLocations };
}

interface InternalStoreComputed {
  storeKey: InternalInventoryStoreKey;
  storeName: string;
  connected: boolean;
  dataThrough: string | null;
  itemCount: number;
  closingValue: number | null;
  usageValue: number;
  rawOutValue: number;
  transferredToHkSharePct: number | null;
  usageMomChangePct: number | null;
  unlocatedOutCount: number;
  usageLocations: Map<string, { label: string; cost: number; items: Set<string> }>;
}

const INVENTORY_STORE_KEY: Record<string, InternalInventoryStoreKey> = {
  hk: "hk",
  main: "main",
  liquor: "bev",
  eng: "eng",
  food: "food",
};

export function buildInventorySignalsByOutlet(
  input: BuildInventorySignalsInput,
): Record<OutletKey, InternalInventorySignal | null> {
  const emptyOut = Object.fromEntries(OUTLET_KEYS.map((k) => [k, null])) as Record<OutletKey, InternalInventorySignal | null>;

  const hkAllItems = input.itemsByStore.hk ?? [];
  const hkCurrCodes = new Set(hkAllItems.filter((i) => i.period_month.slice(0, 7) === input.activeMonth).map((i) => i.item_code));
  const hkPrevCodes = new Set(hkAllItems.filter((i) => i.period_month.slice(0, 7) === input.prevMonth).map((i) => i.item_code));

  const computedStores: InternalStoreComputed[] = [];

  for (const dept of INVENTORY_DEPARTMENTS) {
    const mappedKey = INVENTORY_STORE_KEY[dept.key] ?? "food";
    if (!dept.store) {
      computedStores.push({
        storeKey: mappedKey,
        storeName: dept.name,
        connected: false,
        dataThrough: null,
        itemCount: 0,
        closingValue: null,
        usageValue: 0,
        rawOutValue: 0,
        transferredToHkSharePct: null,
        usageMomChangePct: null,
        unlocatedOutCount: 0,
        usageLocations: new Map(),
      });
      continue;
    }

    const allItems = input.itemsByStore[dept.store] ?? [];
    const allMoves = input.movementsByStore[dept.store] ?? [];
    const activeItems = allItems.filter((i) => i.period_month.slice(0, 7) === input.activeMonth);

    if (activeItems.length === 0) {
      computedStores.push({
        storeKey: dept.store,
        storeName: dept.name,
        connected: false,
        dataThrough: null,
        itemCount: 0,
        closingValue: null,
        usageValue: 0,
        rawOutValue: 0,
        transferredToHkSharePct: null,
        usageMomChangePct: null,
        unlocatedOutCount: 0,
        usageLocations: new Map(),
      });
      continue;
    }

    const sharesFn = dept.store === "hk" ? hkLocationShares : storeDestinationShares;
    const currMoves = allMoves.filter((m) => m.movement_date >= input.periodStart && m.movement_date <= input.periodEnd);
    const ledger = hkLedger(allItems, allMoves, input.periodStart, input.periodEnd);
    const breakdown = computeStoreConsumptionBreakdown(
      activeItems,
      currMoves,
      sharesFn,
      dept.store === "main" ? hkCurrCodes : undefined,
    );

    const usageValue = Math.max(0, ledger.outValue - breakdown.transferredCost);
    const transferredToHkSharePct =
      dept.store === "main" && ledger.outValue > 0 && breakdown.transferredCost > 0
        ? round1((breakdown.transferredCost / ledger.outValue) * 100)
        : null;

    let usageMomChangePct: number | null = null;
    const prevItems = allItems.filter((i) => i.period_month.slice(0, 7) === input.prevMonth);
    if (prevItems.length > 0) {
      const prevMoves = allMoves.filter((m) => m.movement_date >= input.prevStart && m.movement_date <= input.prevEnd);
      const prevLedger = hkLedger(allItems, allMoves, input.prevStart, input.prevEnd);
      const prevBreakdown = computeStoreConsumptionBreakdown(
        prevItems,
        prevMoves,
        sharesFn,
        dept.store === "main" ? hkPrevCodes : undefined,
      );
      const prevUsage = Math.max(0, prevLedger.outValue - prevBreakdown.transferredCost);
      if (prevUsage > 0) {
        usageMomChangePct = round1(((usageValue - prevUsage) / prevUsage) * 100);
      }
    }

    const storeThrough = currMoves.reduce<string | null>(
      (max, m) => (max === null || m.movement_date > max ? m.movement_date : max),
      null,
    );
    const unlocatedOutCount = currMoves.filter(
      (m) => (m.qty_out ?? 0) > 0 && m.movement_kind !== "transfer_out" && !(m.location ?? "").trim(),
    ).length;

    computedStores.push({
      storeKey: dept.store,
      storeName: dept.name,
      connected: true,
      dataThrough: storeThrough,
      itemCount: new Set(activeItems.map((i) => i.item_code)).size,
      closingValue: ledger.closingValue,
      usageValue,
      rawOutValue: ledger.outValue,
      transferredToHkSharePct,
      usageMomChangePct,
      unlocatedOutCount,
      usageLocations: breakdown.usageLocations,
    });
  }

  const connectedStores = computedStores.filter((s) => s.connected);
  if (connectedStores.length === 0) return emptyOut;

  const overallDataThrough = connectedStores.reduce<string | null>(
    (max, s) => (s.dataThrough && (max === null || s.dataThrough > max) ? s.dataThrough : max),
    null,
  );
  const notConnectedNames = computedStores.filter((s) => !s.connected).map((s) => s.storeName);

  const totalStockAll = connectedStores.reduce((sum, s) => sum + (s.closingValue !== null ? Math.max(0, s.closingValue) : 0), 0);
  const totalUsageAll = connectedStores.reduce((sum, s) => sum + Math.max(0, s.usageValue), 0);

  const overallLocMap = new Map<string, { label: string; cost: number; itemCount: number }>();
  const outletUsageMap = new Map<OutletKey, InternalInventorySignal["outletLocationUsage"]>();

  const stores: InternalInventoryStoreSignal[] = computedStores.map((s) => {
    const locTotal = [...s.usageLocations.values()].reduce((sum, g) => sum + Math.max(0, g.cost), 0);
    const topUsageLocations = [...s.usageLocations.values()]
      .filter((g) => g.cost > 0)
      .sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label, "id"))
      .slice(0, 5)
      .map((g) => ({
        location: g.label,
        sharePct: locTotal > 0 ? round1((g.cost / locTotal) * 100) : 0,
        itemCount: g.items.size,
      }));

    if (s.connected && s.storeKey !== "food") {
      const perOutletInStore = new Map<OutletKey, { cost: number; items: Set<string> }>();
      for (const g of s.usageLocations.values()) {
        if (!(g.cost > 0)) continue;
        if (g.label !== NO_LOCATION && g.label !== NO_DESTINATION) {
          const overallKey = normOutletKey(g.label);
          const curOverall = overallLocMap.get(overallKey) ?? { label: g.label, cost: 0, itemCount: 0 };
          curOverall.cost += g.cost;
          curOverall.itemCount += g.items.size;
          overallLocMap.set(overallKey, curOverall);
        }

        const outlet = mapLocationToOutletKey(g.label);
        if (!outlet) continue;
        const curOutlet = perOutletInStore.get(outlet) ?? { cost: 0, items: new Set<string>() };
        curOutlet.cost += g.cost;
        for (const itemCode of g.items) curOutlet.items.add(itemCode);
        perOutletInStore.set(outlet, curOutlet);
      }

      if (locTotal > 0) {
        for (const [outlet, stats] of perOutletInStore) {
          const list = outletUsageMap.get(outlet) ?? [];
          list.push({
            storeKey: s.storeKey,
            storeName: s.storeName,
            sharePct: round1((stats.cost / locTotal) * 100),
            itemCount: stats.items.size,
          });
          outletUsageMap.set(outlet, list);
        }
      }
    }

    return {
      key: s.storeKey,
      name: s.storeName,
      connected: s.connected,
      dataThrough: s.dataThrough,
      itemCount: s.itemCount,
      usageToStockPct:
        s.connected && s.closingValue !== null && s.closingValue > 0 ? round1((s.usageValue / s.closingValue) * 100) : null,
      usageSharePct: s.connected && totalUsageAll > 0 ? round1((s.usageValue / totalUsageAll) * 100) : null,
      stockSharePct:
        s.connected && totalStockAll > 0 && s.closingValue !== null ? round1((Math.max(0, s.closingValue) / totalStockAll) * 100) : null,
      usageMomChangePct: s.usageMomChangePct,
      transferredToHkSharePct: s.transferredToHkSharePct,
      unlocatedOutCount: s.unlocatedOutCount,
      topUsageLocations,
    };
  });

  const overallLocTotal = [...overallLocMap.values()].reduce((sum, g) => sum + g.cost, 0);
  const topLocationsOverall = [...overallLocMap.values()]
    .sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label, "id"))
    .slice(0, 6)
    .map((g) => ({
      location: g.label,
      sharePct: overallLocTotal > 0 ? round1((g.cost / overallLocTotal) * 100) : 0,
      itemCount: g.itemCount,
    }));

  for (const list of outletUsageMap.values()) {
    list.sort((a, b) => b.sharePct - a.sharePct || a.storeName.localeCompare(b.storeName, "id"));
  }

  const out = {} as Record<OutletKey, InternalInventorySignal | null>;
  for (const key of OUTLET_KEYS) {
    const outletLocs = outletUsageMap.get(key) ?? [];
    if (key === "resort") {
      out[key] = {
        dataThrough: overallDataThrough,
        connectedCount: connectedStores.length,
        notConnectedNames,
        stores,
        topLocationsOverall,
        outletLocationUsage: outletLocs,
      };
    } else if (outletLocs.length > 0) {
      out[key] = {
        dataThrough: overallDataThrough,
        connectedCount: connectedStores.length,
        notConnectedNames,
        stores: [],
        topLocationsOverall: [],
        outletLocationUsage: outletLocs,
      };
    } else {
      out[key] = null;
    }
  }
  return out;
}
