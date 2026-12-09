import { getUserCapabilities } from "@/lib/auth/capabilities";
import { isWebStockStore, storeDisplayName, type WebStockStore } from "./hk-web-input";
import type { VhpInventoryAuditAlertCategory, VhpInventoryAuditAlertRow } from "./vhp-master-queries";

const CATEGORY_ORDER: readonly VhpInventoryAuditAlertCategory[] = [
  "opening_mismatch",
  "balance_drift",
  "receiving_mismatch",
  "transfer_mismatch",
  "unmatched_code",
  "master_name_mismatch",
  "obsolete_recipe_ingredient",
];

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
  store: WebStockStore | null,
  count: number,
  sampleNames: readonly string[],
): string {
  const storeLabel = store ? storeDisplayName(store) : "Resep Kasir";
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
    case "unmatched_code":
      return `${storeLabel}: ${count} barang belum cocok dengan Master Barang VHP${examples}`;
    case "master_name_mismatch":
      return `${storeLabel}: ${count} barang namanya berbeda dengan Master Barang VHP${examples}`;
    case "obsolete_recipe_ingredient":
      return `Resep Kasir: ${count} bahan memakai kode lama dengan stok 0 di VHP${examples}`;
  }
}

/**
 * Menyaring peringatan Audit Malam Stok vs VHP sesuai RBAC akun aktif dan merangkumnya
 * dalam bahasa sehari-hari per kategori dan departemen untuk ditampilkan pada lonceng "Peringatan".
 * - Akun terbatas seperti `devita` hanya melihat departemen yang diizinkan (`hk` & `eng`) dan
 *   tidak pernah menerima peringatan global/resep (`store === null` atau `obsolete_recipe_ingredient`).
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
  const allowGlobal = !caps.dataSheetsOnly;

  const grouped = new Map<
    string,
    {
      category: VhpInventoryAuditAlertCategory;
      store: WebStockStore | null;
      count: number;
      names: string[];
      hasError: boolean;
    }
  >();

  for (const alert of alerts) {
    if (alert.category === "obsolete_recipe_ingredient" && !allowGlobal) continue;
    if (alert.store === null) {
      if (!allowGlobal) continue;
    } else if (!allowedStores.has(alert.store)) {
      continue;
    }

    const key = `${alert.category}|${alert.store ?? "_global"}`;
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
      const catDiff = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
      if (catDiff !== 0) return catDiff;
      const aStore = a.store ? storeDisplayName(a.store) : "";
      const bStore = b.store ? storeDisplayName(b.store) : "";
      return aStore.localeCompare(bStore, "id");
    })
    .map((g) => buildGroupLine(g.category, g.store, g.count, g.names));
}
