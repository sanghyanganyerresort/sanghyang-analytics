import { describe, expect, it } from "vitest";
import { listVhpStockDifferences, STOCK_DIFFERENCE_LABEL } from "./inventory-audit-warnings";
import type { VhpInventoryAuditAlertRow } from "./vhp-master-queries";

function makeAlert(overrides: Partial<VhpInventoryAuditAlertRow>): VhpInventoryAuditAlertRow {
  return {
    id: "a-1",
    audit_date: "2026-12-09",
    period_month: "2026-12-01",
    store: "hk",
    category: "balance_drift",
    severity: "warning",
    item_code: "3304051",
    item_name: "Sabun Cair",
    sheet_qty: 10,
    vhp_qty: 12,
    delta_qty: -2,
    summary_text: "Ringkasan audit",
    details: {},
    vhp_synced_at: "2026-12-09T02:00:00Z",
    ...overrides,
  };
}

describe("listVhpStockDifferences (sub-tab Selisih dengan VHP di CHECK COGS)", () => {
  it("hanya mengambil 4 kategori selisih stok, satu baris per barang, dengan label bahasa sehari-hari", () => {
    const rows = listVhpStockDifferences([
      makeAlert({ id: "1", store: "hk", category: "opening_mismatch", item_code: "A1", item_name: "Bath Mat", sheet_qty: 5, vhp_qty: 3, delta_qty: 2 }),
      makeAlert({ id: "2", store: "eng", category: "balance_drift", item_code: "E1", item_name: "Baterai A2" }),
      makeAlert({ id: "3", store: "main", category: "receiving_mismatch", item_code: "M1", item_name: "Ayam Fillet" }),
      makeAlert({ id: "4", store: "sg_food", category: "transfer_mismatch", item_code: "S1", item_name: "Gas LPG 50 Kg" }),
      makeAlert({ id: "5", store: "kitchen", category: "unmatched_code", item_name: "Saus Manual" }),
      makeAlert({ id: "6", store: "bistro", category: "master_name_mismatch", item_name: "Kopi Arabika" }),
      makeAlert({ id: "7", store: null, category: "obsolete_recipe_ingredient", item_name: "Bumbu Kode Lama" }),
    ]);

    expect(rows.map((r) => [r.storeLabel, r.itemCode, r.categoryLabel])).toEqual([
      ["Engineering", "E1", "Sisa stok berbeda"],
      ["HK Housekeeping", "A1", "Stok awal berbeda"],
      ["Main Store", "M1", "Barang masuk berbeda"],
      ["SG Food", "S1", "Transfer berbeda"],
    ]);
    const hk = rows.find((r) => r.itemCode === "A1")!;
    expect([hk.appQty, hk.vhpQty, hk.deltaQty]).toEqual([5, 3, 2]);
    expect(Object.values(STOCK_DIFFERENCE_LABEL).join(" ")).not.toMatch(/_mismatch|drift/);
  });

  it("membuang baris tanpa gudang karena selisih stok selalu milik satu gudang", () => {
    expect(listVhpStockDifferences([makeAlert({ store: null, category: "balance_drift" })])).toEqual([]);
  });

  it("memakai audit terbaru bila barang yang sama muncul lebih dari sekali, dan menaruh selisih besar paling atas", () => {
    const rows = listVhpStockDifferences([
      makeAlert({ id: "old", store: "main", item_code: "X", audit_date: "2026-12-08", delta_qty: -9 }),
      makeAlert({ id: "new", store: "main", item_code: "X", audit_date: "2026-12-09", delta_qty: -1 }),
      makeAlert({ id: "big", store: "spa", item_code: "Z", severity: "error", delta_qty: 7 }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["big", "new"]);
  });

  it("mengembalikan daftar kosong untuk masukan kosong", () => {
    expect(listVhpStockDifferences([])).toEqual([]);
  });
});
