import { describe, expect, it } from "vitest";
import { filterAndFormatInventoryAuditWarnings } from "./inventory-audit-warnings";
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

describe("filterAndFormatInventoryAuditWarnings (RBAC WarningsBell)", () => {
  const mixedAlerts: VhpInventoryAuditAlertRow[] = [
    makeAlert({ id: "1", store: "hk", category: "opening_mismatch", severity: "error", item_name: "Bath Mat" }),
    makeAlert({ id: "2", store: "hk", category: "opening_mismatch", severity: "warning", item_name: "Hand Towel" }),
    makeAlert({ id: "3", store: "hk", category: "opening_mismatch", severity: "warning", item_name: "Pillow Case" }),
    makeAlert({ id: "4", store: "eng", category: "balance_drift", severity: "warning", item_name: "Baterai A2" }),
    makeAlert({ id: "5", store: "main", category: "receiving_mismatch", severity: "warning", item_name: "Ayam Fillet" }),
    makeAlert({ id: "6", store: "sg_food", category: "transfer_mismatch", severity: "warning", item_name: "Gas LPG 50 Kg" }),
    makeAlert({ id: "7", store: "kitchen", category: "unmatched_code", severity: "warning", item_name: "Saus Manual" }),
    makeAlert({ id: "8", store: "bistro", category: "master_name_mismatch", severity: "warning", item_name: "Kopi Arabika" }),
    makeAlert({
      id: "9",
      store: null,
      category: "obsolete_recipe_ingredient",
      severity: "warning",
      item_code: "1199999",
      item_name: "Bumbu Kode Lama",
      details: { total_cogs_preview: 10_460_000 },
    }),
  ];

  it("membatasi devita secara ketat hanya ke HK & Engineering dan menyembunyikan gudang lain serta resep kode lama", () => {
    const lines = filterAndFormatInventoryAuditWarnings(mixedAlerts, "devita");
    expect(lines).toEqual([
      "HK Housekeeping: 3 barang stok awal berbeda dengan VHP (Bath Mat, Hand Towel +1 lainnya)",
      "Engineering: 1 barang sisa stok selisih dengan VHP (Baterai A2)",
    ]);
    const joined = lines.join(" | ");
    expect(joined).not.toContain("Main Store");
    expect(joined).not.toContain("SG Food");
    expect(joined).not.toContain("Kitchen");
    expect(joined).not.toContain("Bistro");
    expect(joined).not.toContain("Resep Kasir");
    expect(joined).not.toContain("Bumbu Kode Lama");
    expect(joined).not.toContain("Rp");
    expect(joined).not.toContain("—");
  });

  it("memberikan seluruh kategori departemen dan resep kode lama untuk gm, owner, direksi, trian, demon, dan farras tanpa membocorkan rupiah atau istilah kode", () => {
    for (const username of ["gm", "owner", "direksi", "trian", "demon", "farras"]) {
      const lines = filterAndFormatInventoryAuditWarnings(mixedAlerts, username);
      expect(lines, username).toHaveLength(7);
      // Severity error (HK Housekeeping opening_mismatch) wajib tampil paling atas
      expect(lines[0], username).toContain("HK Housekeeping: 3 barang stok awal berbeda dengan VHP");
      expect(lines.some((l) => l.includes("Main Store: 1 barang masuk berbeda dengan penerimaan VHP")), username).toBe(true);
      expect(lines.some((l) => l.includes("SG Food: 1 barang mutasi transfer berbeda dengan VHP")), username).toBe(true);
      expect(lines.some((l) => l.includes("Kitchen: 1 barang belum cocok dengan Master Barang VHP")), username).toBe(true);
      expect(lines.some((l) => l.includes("Bistro: 1 barang namanya berbeda dengan Master Barang VHP")), username).toBe(true);
      expect(
        lines.some((l) => l.includes("Resep Kasir: 1 bahan memakai kode lama dengan stok 0 di VHP (Bumbu Kode Lama)")),
        username,
      ).toBe(true);

      const joined = lines.join("\n");
      expect(joined, username).not.toContain("Rp");
      expect(joined, username).not.toContain("10.460.000");
      expect(joined, username).not.toContain("opening_mismatch");
      expect(joined, username).not.toContain("obsolete_recipe_ingredient");
      expect(joined, username).not.toContain("—");
    }
  });

  it("menghitung jumlah '+N lainnya' secara tepat dari total item (bukan terpotong batas sampel 10 item)", () => {
    const ninetyOneObsolete = Array.from({ length: 91 }, (_, i) =>
      makeAlert({
        id: `obs-${i + 1}`,
        store: null,
        category: "obsolete_recipe_ingredient",
        severity: "warning",
        item_code: String(1190000 + i),
        item_name: `Bahan Lama ${i + 1}`,
      }),
    );
    const lines = filterAndFormatInventoryAuditWarnings(ninetyOneObsolete, "gm");
    expect(lines).toEqual([
      "Resep Kasir: 91 bahan memakai kode lama dengan stok 0 di VHP (Bahan Lama 1, Bahan Lama 2 +89 lainnya)",
    ]);
  });

  it("fail-closed saat username kosong atau daftar peringatan kosong", () => {
    expect(filterAndFormatInventoryAuditWarnings(mixedAlerts, "")).toEqual([]);
    expect(filterAndFormatInventoryAuditWarnings(mixedAlerts, null)).toEqual([]);
    expect(filterAndFormatInventoryAuditWarnings([], "farras")).toEqual([]);
  });
});
