import { getUserCapabilities } from "@/lib/auth/capabilities";
import { isWebStockStore, storeDisplayName, type WebStockStore } from "./hk-web-input";
import type { VhpInventoryAuditAlertCategory, VhpInventoryAuditAlertRow } from "./vhp-master-queries";

/**
 * Kategori selisih stok antara VHP dan `/data-sheets` yang ditampilkan pada lonceng "Peringatan".
 * Masalah resep/COGS kasir (`obsolete_recipe_ingredient`) dan kode sementara (`unmatched_code`)
 * dikelola khusus di tab `CHECK COGS` agar lonceng Peringatan fokus pada selisih barang VHP.
 */
const STOCK_DISCREPANCY_CATEGORY_ORDER: readonly VhpInventoryAuditAlertCategory[] = [
  "opening_mismatch",
  "balance_drift",
  "receiving_mismatch",
  "transfer_mismatch",
];

const STOCK_DISCREPANCY_CATEGORY_SET: ReadonlySet<VhpInventoryAuditAlertCategory> = new Set(
  STOCK_DISCREPANCY_CATEGORY_ORDER,
);

function formatExamples(names: readonly string[], totalCount: number): string {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (unique.length === 0) return "";
  const shown = unique.slice(0, 2);
  const remaining = Math.max(0, totalCount - shown.length);
  if (remaining === 0) return ` (${shown.join(", ")})`;
  return ` (${shown.join(", ")} +${remaining} lainnya)`;
}

function buildGroupLine(
  category: VhpInventoryAuditAlertCategory,
  store: WebStockStore,
  count: number,
  sampleNames: readonly string[],
): string {
  const storeLabel = storeDisplayName(store);
  const examples = formatExamples(sampleNames, count);
  switch (category) {
    case "opening_mismatch":
      return `${storeLabel}: ${count} barang stok awal berbeda dengan VHP${examples}`;
    case "balance_drift":
      return `${storeLabel}: ${count} barang sisa stok selisih dengan VHP${examples}`;
    case "receiving_mismatch":
      return `${storeLabel}: ${count} barang masuk berbeda dengan penerimaan VHP${examples}`;
    case "transfer_mismatch":
      return `${storeLabel}: ${count} barang mutasi transfer berbeda dengan VHP${examples}`;
    default:
      return `${storeLabel}: ${count} barang selisih dengan VHP${examples}`;
  }
}

/**
 * Menyaring peringatan selisih barang antara VHP dan `/data-sheets` sesuai RBAC akun aktif
 * dan merangkumnya per kategori selisih stok & departemen untuk lonceng "Peringatan".
 * - Hanya mencakup 4 kategori selisih barang: stok awal, sisa stok, barang masuk, dan transfer.
 * - Akun terbatas seperti `devita` hanya melihat departemen yang diizinkan (`hk` & `eng`).
 */
export function filterAndFormatInventoryAuditWarnings(
  alerts: readonly VhpInventoryAuditAlertRow[],
  username: string | null | undefined,
): string[] {
  if (!alerts.length || !username?.trim()) return [];
  const caps = getUserCapabilities(username);
  const allowedStores = new Set<WebStockStore>(
    caps.allowedDataSheetTabs.filter((t): t is WebStockStore => isWebStockStore(t)),
  );

  const grouped = new Map<
    string,
    {
      category: VhpInventoryAuditAlertCategory;
      store: WebStockStore;
      count: number;
      names: string[];
      hasError: boolean;
    }
  >();

  for (const alert of alerts) {
    if (!STOCK_DISCREPANCY_CATEGORY_SET.has(alert.category)) continue;
    if (alert.store === null || !allowedStores.has(alert.store)) continue;

    const key = `${alert.category}|${alert.store}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = {
        category: alert.category,
        store: alert.store,
        count: 0,
        names: [],
        hasError: false,
      };
      grouped.set(key, bucket);
    }
    bucket.count += 1;
    if (alert.severity === "error") bucket.hasError = true;
    const label = alert.item_name?.trim() || alert.item_code?.trim() || "";
    if (label && bucket.names.length < 10) {
      bucket.names.push(label);
    }
  }

  return [...grouped.values()]
    .sort((a, b) => {
      if (a.hasError !== b.hasError) return a.hasError ? -1 : 1;
      const catDiff =
        STOCK_DISCREPANCY_CATEGORY_ORDER.indexOf(a.category) -
        STOCK_DISCREPANCY_CATEGORY_ORDER.indexOf(b.category);
      if (catDiff !== 0) return catDiff;
      return storeDisplayName(a.store).localeCompare(storeDisplayName(b.store), "id");
    })
    .map((g) => buildGroupLine(g.category, g.store, g.count, g.names));
}
