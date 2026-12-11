import { storeDisplayName, type WebStockStore } from "./hk-web-input";
import type { VhpInventoryAuditAlertCategory, VhpInventoryAuditAlertRow } from "./vhp-master-queries";

/**
 * Kategori selisih stok antara VHP dan `/data-sheets` yang tampil di sub-tab "Selisih dengan VHP" pada CHECK COGS.
 * Kode sementara (`unmatched_code`) dan bahan resep kode lama (`obsolete_recipe_ingredient`) punya sub-tab sendiri.
 */
export const STOCK_DIFFERENCE_CATEGORIES = [
  "opening_mismatch",
  "balance_drift",
  "receiving_mismatch",
  "transfer_mismatch",
] as const satisfies readonly VhpInventoryAuditAlertCategory[];

export type StockDifferenceCategory = (typeof STOCK_DIFFERENCE_CATEGORIES)[number];

export const STOCK_DIFFERENCE_LABEL: Record<StockDifferenceCategory, string> = {
  opening_mismatch: "Stok awal berbeda",
  balance_drift: "Sisa stok berbeda",
  receiving_mismatch: "Barang masuk berbeda",
  transfer_mismatch: "Transfer berbeda",
};

function isStockDifferenceCategory(category: VhpInventoryAuditAlertCategory): category is StockDifferenceCategory {
  return (STOCK_DIFFERENCE_CATEGORIES as readonly string[]).includes(category);
}

export interface VhpStockDifferenceRow {
  id: string;
  store: WebStockStore;
  storeLabel: string;
  itemCode: string | null;
  itemName: string | null;
  category: StockDifferenceCategory;
  categoryLabel: string;
  severity: "warning" | "error";
  /** Jumlah menurut Daily Inventory. Audit malam menyimpan selisih sebagai aplikasi dikurangi VHP. */
  appQty: number | null;
  vhpQty: number | null;
  deltaQty: number | null;
}

/**
 * Satu baris per barang untuk sub-tab "Selisih dengan VHP".
 * Penyaringan gudang menurut hak akses terjadi di server (`getVhpInventoryAuditAlertsAction`); di sini hanya
 * kategori selisih stok yang diambil, baris tanpa gudang dibuang, dan audit terbaru per barang yang dipakai.
 */
export function listVhpStockDifferences(alerts: readonly VhpInventoryAuditAlertRow[]): VhpStockDifferenceRow[] {
  const latest = new Map<string, VhpInventoryAuditAlertRow & { store: WebStockStore; category: StockDifferenceCategory }>();
  for (const alert of alerts) {
    if (!isStockDifferenceCategory(alert.category)) continue;
    const store = alert.store;
    if (store === null) continue;
    const key = `${alert.category}|${store}|${alert.item_code ?? alert.id}`;
    const prev = latest.get(key);
    if (!prev || alert.audit_date > prev.audit_date) {
      latest.set(key, { ...alert, store, category: alert.category });
    }
  }

  return [...latest.values()]
    .map((a) => ({
      id: a.id,
      store: a.store,
      storeLabel: storeDisplayName(a.store),
      itemCode: a.item_code,
      itemName: a.item_name,
      category: a.category,
      categoryLabel: STOCK_DIFFERENCE_LABEL[a.category],
      severity: a.severity,
      appQty: a.sheet_qty,
      vhpQty: a.vhp_qty,
      deltaQty: a.delta_qty,
    }))
    .sort((a, b) => {
      // Selisih besar (severity error) di atas supaya yang paling perlu dicek terlihat dulu.
      if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
      return (
        a.storeLabel.localeCompare(b.storeLabel, "id") ||
        STOCK_DIFFERENCE_CATEGORIES.indexOf(a.category) - STOCK_DIFFERENCE_CATEGORIES.indexOf(b.category) ||
        (a.itemCode ?? "").localeCompare(b.itemCode ?? "", "id")
      );
    });
}
