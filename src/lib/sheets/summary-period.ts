import { hkLocationShares } from "@/lib/dashboard/dashboard-calc";
import { outletDestinationShares } from "./outlet-sheets";
import { storeDestinationShares } from "./store-sheets";
import type { HkItemRow, HkMovementRow, StoreTransferRow } from "./queries";

const OUTLET_STORE_IDS = new Set(["kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro"]);

export interface SummaryLocationItemUsage {
  code: string;
  name: string;
  unit: string | null;
  qty: number;
  averagePrice: number | null;
  cost: number | null;
}

export interface SummaryLocationGroup {
  label: string;
  value: number;
  entries: number;
  unpriced: number;
  items: SummaryLocationItemUsage[];
}

export interface SummaryTopOutItem {
  item_code: string;
  item_name: string;
  unit: string | null;
  qty_out: number;
  cost: number | null;
}

export interface StorePeriodSummary {
  isFullMonth: boolean;
  dateFrom: string;
  dateTo: string;
  totals: Record<"awal" | "masuk" | "ingoing" | "keluar" | "outgoing" | "akhir", number>;
  usage: SummaryLocationGroup[];
  topItems: SummaryTopOutItem[];
}

// Stok atau harga negatif adalah kesalahan pencatatan/satuan, bukan nilai aset rupiah.
function positiveValue(q: number | null | undefined, p: number | null | undefined): number {
  if (q === null || q === undefined || p === null || p === undefined) return 0;
  return q > 0 && p >= 0 ? q * p : 0;
}

function locationSharesForStore(store: string): (raw: string | null) => { key: string; label: string; share: number }[] {
  if (store === "hk") return hkLocationShares;
  return OUTLET_STORE_IDS.has(store) ? outletDestinationShares : storeDestinationShares;
}

/**
 * Menghitung ringkasan nilai persediaan, pemakaian per lokasi, dan 5 barang keluar terbesar
 * untuk rentang tanggal `[dateFrom, dateTo]` di dalam bulan aktif `/data-sheets`.
 *
 * Jika `[dateFrom, dateTo]` mencakup seluruh bulan (tidak ada mutasi di luar rentang),
 * total kartu mengacu tepat pada saldo resmi `sheet_hk_items` bulan aktif agar 100% konsisten.
 */
export function computeStorePeriodSummary(params: {
  store: string;
  items: readonly HkItemRow[];
  movements: readonly HkMovementRow[];
  transfers: readonly StoreTransferRow[];
  dateFrom: string;
  dateTo: string;
  monthStart: string;
  monthEnd: string;
}): StorePeriodSummary {
  const { store, items, movements, transfers, monthStart, monthEnd } = params;
  const dateFrom = params.dateFrom || monthStart;
  const dateTo = params.dateTo || monthEnd;
  const activeMovements = movements.filter((m) => !m.reconciled_by_movement_id);
  const activeTransfers = transfers.filter((t) => t.status === "posted" && !t.reconciled_by_transfer_id);

  const hasAfter =
    dateTo < monthEnd &&
    (activeMovements.some((m) => m.movement_date > dateTo) ||
      activeTransfers.some((t) => t.transfer_date > dateTo));
  // Hanya dianggap akumulasi penuh bulan bila dimulai sejak awal bulan dan tidak ada mutasi sesudah dateTo.
  const isFullMonth = dateFrom <= monthStart && !hasAfter;

  const itemByCode = new Map(items.map((i) => [i.item_code, i]));

  // Kumpulkan pemakaian per lokasi & barang keluar khusus dalam [dateFrom, dateTo]
  const sharesFn = locationSharesForStore(store);
  const locMap = new Map<
    string,
    {
      label: string;
      value: number;
      entries: number;
      unpriced: number;
      itemMap: Map<string, SummaryLocationItemUsage>;
    }
  >();
  const outByItem = new Map<string, number>();

  // Akumulator mutasi per item untuk perhitungan sub-periode
  const deltaBefore = new Map<string, number>();
  const inRange = new Map<string, number>();
  const trInRange = new Map<string, number>();
  const outRange = new Map<string, number>();
  const trOutRange = new Map<string, number>();

  const seenTransferIds = new Set<string>();
  for (const m of activeMovements) {
    if (m.transfer_id) seenTransferIds.add(m.transfer_id);
    const dt = m.movement_date;
    const isTrIn = m.movement_kind === "transfer_in";
    const isTrOut = m.movement_kind === "transfer_out";
    const qIn = m.qty_in ?? 0;
    const qOut = m.qty_out ?? 0;

    if (dt < dateFrom) {
      const net = qIn - qOut;
      if (net !== 0) deltaBefore.set(m.item_code, (deltaBefore.get(m.item_code) ?? 0) + net);
      continue;
    }
    if (dt > dateTo) continue;

    if (qIn > 0) {
      if (isTrIn) trInRange.set(m.item_code, (trInRange.get(m.item_code) ?? 0) + qIn);
      else inRange.set(m.item_code, (inRange.get(m.item_code) ?? 0) + qIn);
    }
    if (qOut > 0) {
      if (isTrOut) {
        trOutRange.set(m.item_code, (trOutRange.get(m.item_code) ?? 0) + qOut);
      } else {
        outRange.set(m.item_code, (outRange.get(m.item_code) ?? 0) + qOut);
        outByItem.set(m.item_code, (outByItem.get(m.item_code) ?? 0) + qOut);

        const item = itemByCode.get(m.item_code);
        const rawPrice = item?.average_price ?? null;
        const price = rawPrice !== null && rawPrice >= 0 ? rawPrice : null;
        for (const { key, label, share } of sharesFn(m.location)) {
          let g = locMap.get(key);
          if (!g) {
            g = { label, value: 0, entries: 0, unpriced: 0, itemMap: new Map() };
            locMap.set(key, g);
          }
          const q = qOut * share;
          if (price === null) g.unpriced += 1;
          else g.value += q * price;
          g.entries += 1;
          let entry = g.itemMap.get(m.item_code);
          if (!entry) {
            entry = {
              code: m.item_code,
              name: item?.item_name ?? m.item_code,
              unit: item?.unit ?? null,
              qty: 0,
              averagePrice: price,
              cost: null,
            };
            g.itemMap.set(m.item_code, entry);
          }
          entry.qty += q;
          if (price !== null) entry.cost = (entry.cost ?? 0) + q * price;
        }
      }
    }
  }

  // Fallback untuk transfer posted yang belum tercermin pada sheet_hk_movements (jaga tidak hitung ganda via seenTransferIds)
  for (const tr of activeTransfers) {
    if (seenTransferIds.has(tr.id)) continue;
    const isFrom = tr.from_store === store;
    const isTo = tr.to_store === store;
    if (!isFrom && !isTo) continue;
    const dt = tr.transfer_date;
    if (dt < dateFrom) {
      const net = (isTo ? tr.qty : 0) - (isFrom ? tr.qty : 0);
      if (net !== 0) deltaBefore.set(tr.item_code, (deltaBefore.get(tr.item_code) ?? 0) + net);
      continue;
    }
    if (dt > dateTo) continue;
    if (isTo) trInRange.set(tr.item_code, (trInRange.get(tr.item_code) ?? 0) + tr.qty);
    if (isFrom) trOutRange.set(tr.item_code, (trOutRange.get(tr.item_code) ?? 0) + tr.qty);
  }

  const totals: StorePeriodSummary["totals"] = isFullMonth
    ? {
        awal: items.reduce((s, i) => s + positiveValue(i.stock_awal, i.average_price), 0),
        masuk: items.reduce((s, i) => s + positiveValue(i.total_in, i.average_price), 0),
        ingoing: items.reduce((s, i) => s + positiveValue(i.total_transfer_in ?? 0, i.average_price), 0),
        keluar: items.reduce((s, i) => s + positiveValue(i.total_out, i.average_price), 0),
        outgoing: items.reduce((s, i) => s + positiveValue(i.total_transfer_out ?? 0, i.average_price), 0),
        akhir: items.reduce((s, i) => s + (i.stock_value !== null && i.stock_value > 0 ? i.stock_value : 0), 0),
      }
    : items.reduce<StorePeriodSummary["totals"]>(
        (acc, i) => {
          const p = i.average_price;
          const openAtFrom = (i.stock_awal ?? 0) + (deltaBefore.get(i.item_code) ?? 0);
          const qIn = inRange.get(i.item_code) ?? 0;
          const qTrIn = trInRange.get(i.item_code) ?? 0;
          const qOut = outRange.get(i.item_code) ?? 0;
          const qTrOut = trOutRange.get(i.item_code) ?? 0;
          const closeAtTo = openAtFrom + qIn + qTrIn - qOut - qTrOut;
          acc.awal += positiveValue(openAtFrom, p);
          acc.masuk += positiveValue(qIn, p);
          acc.ingoing += positiveValue(qTrIn, p);
          acc.keluar += positiveValue(qOut, p);
          acc.outgoing += positiveValue(qTrOut, p);
          acc.akhir += positiveValue(closeAtTo, p);
          return acc;
        },
        { awal: 0, masuk: 0, ingoing: 0, keluar: 0, outgoing: 0, akhir: 0 },
      );

  const usage: SummaryLocationGroup[] = [...locMap.values()]
    .map((g) => ({
      label: g.label,
      value: g.value,
      entries: g.entries,
      unpriced: g.unpriced,
      items: [...g.itemMap.values()].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0)),
    }))
    .sort((a, b) => b.value - a.value);

  const topItems: SummaryTopOutItem[] = (isFullMonth
    ? items
        .filter((i) => (i.total_out ?? 0) > 0)
        .map((i) => ({
          item_code: i.item_code,
          item_name: i.item_name,
          unit: i.unit,
          qty_out: i.total_out ?? 0,
          cost:
            i.average_price !== null && i.average_price >= 0
              ? (i.total_out ?? 0) * i.average_price
              : null,
        }))
    : [...outByItem.entries()].map(([code, q]) => {
        const item = itemByCode.get(code);
        const price = item?.average_price ?? null;
        return {
          item_code: code,
          item_name: item?.item_name ?? code,
          unit: item?.unit ?? null,
          qty_out: q,
          cost: price !== null && price >= 0 ? q * price : null,
        };
      })
  )
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.qty_out - a.qty_out)
    .slice(0, 5);

  return {
    isFullMonth,
    dateFrom,
    dateTo,
    totals,
    usage,
    topItems,
  };
}
