import { describe, expect, it } from "vitest";
import {
  computeNightlyInventoryAuditAlerts,
  isFreshMarketDmlIngredient,
  normalizeMasterNameForAudit,
  type NightlyInventoryAuditInput,
} from "./inventory-audit";

function baseInput(overrides: Partial<NightlyInventoryAuditInput> = {}): NightlyInventoryAuditInput {
  return {
    auditDate: "2026-12-09",
    periodMonth: "2026-12-01",
    fullVhpSnapshot: true,
    vhpBalances: [],
    sheetItems: [],
    sheetOutVhpByStoreItem: new Map(),
    masterItems: [],
    posConsumption: [],
    ...overrides,
  };
}

describe("normalizeMasterNameForAudit", () => {
  it("mengabaikan perbedaan huruf besar/kecil dan spasi di sekitar tanda baca ringan", () => {
    expect(normalizeMasterNameForAudit("  Ayam   Fillet / Kg ")).toBe("ayam fillet/kg");
    expect(normalizeMasterNameForAudit("AYAM FILLET/KG")).toBe("ayam fillet/kg");
    expect(normalizeMasterNameForAudit("Gula Sachet - 250 Pcs")).toBe("gula sachet-250 pcs");
    expect(normalizeMasterNameForAudit("Gula Sachet-250 Pcs")).toBe("gula sachet-250 pcs");
  });
});

describe("computeNightlyInventoryAuditAlerts", () => {
  it("menghasilkan 0 peringatan saat stok awal, penerimaan, transfer, saldo, dan master cocok persis", () => {
    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        masterItems: [
          { item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg" },
          { item_code: "2200004", item_name: "Air Mineral 19 Ltr", unit: "Gln" },
        ],
        vhpBalances: [
          {
            store_no: "01",
            item_code: "1100001",
            opening_qty: 10,
            in_qty: 20,
            out_qty: 5,
            actual_qty: 25,
            receiving_in_qty: 20,
            transfer_in_qty: 0,
            transfer_out_qty: 5,
          },
          {
            store_no: "29",
            item_code: "1100001",
            opening_qty: 2,
            in_qty: 5,
            out_qty: 0,
            actual_qty: 7,
            receiving_in_qty: 0,
            transfer_in_qty: 5,
            transfer_out_qty: 0,
          },
          {
            store_no: "29",
            item_code: "2200004",
            opening_qty: 4,
            in_qty: 0,
            out_qty: 0,
            actual_qty: 4,
            receiving_in_qty: 0,
            transfer_in_qty: 0,
            transfer_out_qty: 0,
          },
        ],
        sheetItems: [
          {
            store: "main",
            item_code: "1100001",
            item_name: "AYAM   FILLET", // hanya beda huruf besar & spasi -> tidak boleh jadi mismatch
            unit: "Kg",
            stock_awal: 10,
            total_in: 20,
            total_transfer_in: 0,
            total_out: 0,
            total_transfer_out: 5,
            stock_akhir: 25,
          },
          {
            store: "sg_food",
            item_code: "1100001",
            item_name: "Ayam Fillet",
            unit: "Kg",
            stock_awal: 2,
            total_in: 0,
            total_transfer_in: 5,
            total_out: 0,
            total_transfer_out: 0,
            stock_akhir: 7,
          },
          {
            store: "sg_bev",
            item_code: "2200004",
            item_name: "Air Mineral 19 Ltr",
            unit: "Gln",
            stock_awal: 4,
            total_in: 0,
            total_transfer_in: 0,
            total_out: 0,
            total_transfer_out: 0,
            stock_akhir: 4,
          },
        ],
      }),
    );

    expect(alerts).toEqual([]);
  });

  it("mengecualikan potongan out_vhp dari perbandingan saldo akhir agar Mode Auto-Post tidak memicu alarm palsu terhadap tutup-bulan VHP", () => {
    const common = {
      masterItems: [{ item_code: "1100013", item_name: "Dada Ayam Fillet", unit: "Kg" }],
      vhpBalances: [
        {
          store_no: "29",
          item_code: "1100013",
          opening_qty: 10,
          in_qty: 5,
          out_qty: 0,
          actual_qty: 15,
          receiving_in_qty: 0,
          transfer_in_qty: 5,
          transfer_out_qty: 0,
        },
      ],
    };

    // 1. Mode Pratinjau (out_vhp = 0, stock_akhir = 15) -> 0 alarm
    const previewAlerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        ...common,
        sheetItems: [
          {
            store: "sg_food",
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            unit: "Kg",
            stock_awal: 10,
            total_in: 0,
            total_transfer_in: 5,
            total_out: 0,
            total_transfer_out: 0,
            stock_akhir: 15,
          },
        ],
      }),
    );
    expect(previewAlerts).toEqual([]);

    // 2. Mode Auto-Post (out_vhp = 3.5 -> stock_akhir = 11.5, sementara VHP actual_qty tetap 15 sebelum tutup bulan) -> 0 alarm!
    const autoPostAlerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        ...common,
        sheetItems: [
          {
            store: "sg_food",
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            unit: "Kg",
            stock_awal: 10,
            total_in: 0,
            total_transfer_in: 5,
            total_out: 3.5,
            total_transfer_out: 0,
            stock_akhir: 11.5,
          },
        ],
        sheetOutVhpByStoreItem: new Map([["sg_food|1100013", 3.5]]),
      }),
    );
    expect(autoPostAlerts).toEqual([]);

    // 3. Jika ada selisih nyata 2 Kg di luar out_vhp (stock_akhir = 9.5, out_vhp = 3.5 -> efektif 13 vs VHP 15 -> delta -2), balance_drift WAJIB terdeteksi
    const driftAlerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        ...common,
        sheetItems: [
          {
            store: "sg_food",
            item_code: "1100013",
            item_name: "Dada Ayam Fillet",
            unit: "Kg",
            stock_awal: 10,
            total_in: 0,
            total_transfer_in: 5,
            total_out: 5.5,
            total_transfer_out: 0,
            stock_akhir: 9.5,
          },
        ],
        sheetOutVhpByStoreItem: new Map([["sg_food|1100013", 3.5]]),
      }),
    );
    expect(driftAlerts).toHaveLength(1);
    expect(driftAlerts[0]).toMatchObject({
      category: "balance_drift",
      store: "sg_food",
      itemCode: "1100013",
      sheetQty: 13,
      vhpQty: 15,
      deltaQty: -2,
      severity: "warning",
    });
    expect(driftAlerts[0].details).toMatchObject({
      raw_sheet_stock_akhir: 9.5,
      out_vhp_excluded: 3.5,
    });
  });

  it("mendeteksi ketujuh kategori penyimpangan secara presisi (opening, receiving, transfer, balance, unmatched_code, master_name_mismatch, obsolete_recipe_ingredient)", () => {
    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        masterItems: [
          { item_code: "1100001", item_name: "Ayam Broiler Utuh", unit: "Kg" },
          { item_code: "3304084", item_name: "Gas LPG 50 Kg", unit: "Tabung" },
          { item_code: "1199999", item_name: "Bumbu Kode Lama", unit: "Kg" },
          { item_code: "1188888", item_name: "Garam Gudang Khusus", unit: "Kg" },
        ],
        vhpBalances: [
          // Main Store: opening beda (-6 -> error), receiving beda (+3), transfer_out beda (-2), balance beda (-5 -> error)
          {
            store_no: "01",
            item_code: "1100001",
            opening_qty: 20,
            in_qty: 10,
            out_qty: 4,
            actual_qty: 26,
            receiving_in_qty: 10,
            transfer_in_qty: 0,
            transfer_out_qty: 4,
          },
          // Gudang 29 material 3304084 harus dipetakan ke sg_food (bukan hilang/null)
          {
            store_no: "29",
            item_code: "3304084",
            opening_qty: 2,
            in_qty: 1,
            out_qty: 0,
            actual_qty: 3,
            receiving_in_qty: 0,
            transfer_in_qty: 1,
            transfer_out_qty: 0,
          },
          // Gudang tidak dipetakan (99) masih memiliki stok 1188888 -> TIDAK boleh ditandai obsolete_recipe_ingredient
          {
            store_no: "99",
            item_code: "1188888",
            opening_qty: 5,
            in_qty: 0,
            out_qty: 0,
            actual_qty: 5,
          },
        ],
        sheetItems: [
          {
            store: "main",
            item_code: "1100001",
            item_name: "Ayam Fillet Lama", // nama berbeda nyata dari "Ayam Broiler Utuh"
            unit: "Kg",
            stock_awal: 14,
            total_in: 13,
            total_transfer_in: 0,
            total_out: 0,
            total_transfer_out: 2,
            stock_akhir: 25,
          },
          {
            store: "hk",
            item_code: "HKW-MANUAL-01", // tidak ada di Master Barang VHP
            item_name: "Pewangi Manual",
            unit: "Pcs",
            stock_awal: 0,
            total_in: 0,
            total_transfer_in: 0,
            total_out: 0,
            total_transfer_out: 0,
            stock_akhir: 0,
          },
        ],
        posConsumption: [
          {
            item_code: "1199999",
            item_name: "Bumbu Kode Lama",
            unit: "Kg",
            qty_consumed: 1.25,
            total_cogs: 125_000,
            target_store: "kitchen",
            outlet_name: "d'Bistro",
          },
          {
            item_code: "1188888",
            item_name: "Garam Gudang Khusus",
            unit: "Kg",
            qty_consumed: 0.5,
            total_cogs: 5_000,
            target_store: "kitchen",
            outlet_name: "d'Bistro",
          },
        ],
      }),
    );

    const byCategory = (cat: string) => alerts.filter((a) => a.category === cat);

    expect(byCategory("unmatched_code")).toHaveLength(1);
    expect(byCategory("unmatched_code")[0]).toMatchObject({
      store: "hk",
      itemCode: "HKW-MANUAL-01",
      severity: "warning",
    });

    expect(byCategory("master_name_mismatch")).toHaveLength(1);
    expect(byCategory("master_name_mismatch")[0]).toMatchObject({
      store: "main",
      itemCode: "1100001",
      severity: "warning",
    });

    const opening = byCategory("opening_mismatch");
    expect(opening.some((a) => a.store === "main" && a.itemCode === "1100001" && a.deltaQty === -6 && a.severity === "error")).toBe(true);
    // Gudang 29 kode 3304084 dipetakan ke sg_food (hilang di sheet)
    expect(opening.some((a) => a.store === "sg_food" && a.itemCode === "3304084" && a.vhpQty === 2)).toBe(true);

    expect(byCategory("receiving_mismatch")).toHaveLength(1);
    expect(byCategory("receiving_mismatch")[0]).toMatchObject({
      store: "main",
      itemCode: "1100001",
      sheetQty: 13,
      vhpQty: 10,
      deltaQty: 3,
    });

    const transfers = byCategory("transfer_mismatch");
    expect(transfers.some((a) => a.store === "main" && a.itemCode === "1100001")).toBe(true);
    expect(transfers.some((a) => a.store === "sg_food" && a.itemCode === "3304084")).toBe(true);

    const balances = byCategory("balance_drift");
    expect(balances.some((a) => a.store === "main" && a.itemCode === "1100001" && a.deltaQty === -1)).toBe(true);
    expect(balances.some((a) => a.store === "sg_food" && a.itemCode === "3304084" && a.deltaQty === -3)).toBe(true);

    // Hanya 1199999 yang obsolete (stok 0 di seluruh gudang VHP), 1188888 punya stok di gudang 99
    const obsolete = byCategory("obsolete_recipe_ingredient");
    expect(obsolete).toHaveLength(1);
    expect(obsolete[0]).toMatchObject({
      store: null,
      itemCode: "1199999",
      sheetQty: 1.25,
      vhpQty: 0,
      deltaQty: -1.25,
    });
    expect(obsolete[0].details).toMatchObject({
      outlets: ["d'Bistro"],
      target_stores: ["kitchen"],
      total_cogs_preview: 125_000,
    });
  });

  it("tidak mengeluarkan obsolete_recipe_ingredient saat fullVhpSnapshot=false", () => {
    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        fullVhpSnapshot: false,
        posConsumption: [
          {
            item_code: "1199999",
            item_name: "Bumbu Kode Lama",
            unit: "Kg",
            qty_consumed: 2,
            total_cogs: 50_000,
            target_store: "sg_food",
            outlet_name: "Sunset Grill",
          },
        ],
      }),
    );

    expect(alerts.filter((a) => a.category === "obsolete_recipe_ingredient")).toHaveLength(0);
  });

  it("menggabungkan menu_breakdown ke details.menus pada obsolete_recipe_ingredient terurut menurut COGS", () => {
    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        posConsumption: [
          {
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            unit: "Btl",
            qty_consumed: 1.5,
            total_cogs: 600_000,
            target_store: "bar",
            outlet_name: "d'Bar Karaoke & DBC",
            menu_breakdown: [
              { artNo: 3100, itemName: "Tequila Shot", recipeNo: 201001, qtySold: 4, qtyConsumed: 0.5, cogs: 200_000 },
              { artNo: 3105, itemName: "Margarita", recipeNo: 201005, qtySold: 2, qtyConsumed: 0.25, cogs: 100_000 },
            ],
          },
          {
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            unit: "Btl",
            qty_consumed: 1.0,
            total_cogs: 400_000,
            target_store: "dbc",
            outlet_name: "d'Bar Karaoke & DBC",
            menu_breakdown: [
              { artNo: 3100, itemName: "Tequila Shot", recipeNo: 201001, qtySold: 8, qtyConsumed: 1.0, cogs: 400_000 },
            ],
          },
        ],
      }),
    );
    const obs = alerts.filter((a) => a.category === "obsolete_recipe_ingredient");
    expect(obs).toHaveLength(1);
    expect(obs[0].details.menus).toEqual([
      { artNo: 3100, itemName: "Tequila Shot", recipeNo: 201001, qtySold: 12, qtyConsumed: 1.5, cogs: 600_000 },
      { artNo: 3105, itemName: "Margarita", recipeNo: 201005, qtySold: 2, qtyConsumed: 0.25, cogs: 100_000 },
    ]);
  });

  it("melaporkan receiving_mismatch dan balance_drift secara jujur bila input manual IN melebihi penerimaan VHP (tanpa pengecualian vhp_adj)", () => {
    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        masterItems: [{ item_code: "1100001", item_name: "Ayam Fillet", unit: "Kg" }],
        vhpBalances: [
          {
            store_no: "01",
            item_code: "1100001",
            opening_qty: 10,
            in_qty: 5,
            out_qty: 0,
            actual_qty: 15,
            receiving_in_qty: 5,
            transfer_in_qty: 0,
            transfer_out_qty: 0,
          },
        ],
        sheetItems: [
          {
            store: "main",
            item_code: "1100001",
            item_name: "Ayam Fillet",
            unit: "Kg",
            stock_awal: 10,
            total_in: 8, // 5 in_vhp + 3 in_manual yang belum ada di VHP
            total_transfer_in: 0,
            total_out: 0,
            total_transfer_out: 0,
            stock_akhir: 18,
          },
        ],
      }),
    );

    const rcvAlerts = alerts.filter((a) => a.category === "receiving_mismatch");
    expect(rcvAlerts).toHaveLength(1);
    expect(rcvAlerts[0].deltaQty).toBe(3);

    const driftAlerts = alerts.filter((a) => a.category === "balance_drift");
    expect(driftAlerts).toHaveLength(1);
    expect(driftAlerts[0].deltaQty).toBe(3);
  });

  it("menandai bahan segar belanja pasar (DML zwkum 100/101/103/104) pada obsolete_recipe_ingredient tanpa salah mengelompokkan kode xxx atau minuman (ADR-015)", () => {
    expect(isFreshMarketDmlIngredient({ itemCode: "1104070", itemName: "Kelapa Muda", subgroupNo: 104 })).toBe(true);
    expect(isFreshMarketDmlIngredient({ itemCode: "1101063", itemName: "Ikan Raja Gantang", subgroupNo: 101 })).toBe(true);
    expect(isFreshMarketDmlIngredient({ itemCode: "1103010", itemName: "Pisang Kepok" })).toBe(true);
    expect(isFreshMarketDmlIngredient({ itemCode: "1104999", itemName: "xxx Sayur Nonaktif", subgroupNo: 104 })).toBe(false);
    expect(isFreshMarketDmlIngredient({ itemCode: "2201010", itemName: "Chivas Regal 12 YO", subgroupNo: 201 })).toBe(false);
    expect(isFreshMarketDmlIngredient({ itemCode: "1107839", itemName: "Tomato Paste", subgroupNo: 107 })).toBe(false);

    const alerts = computeNightlyInventoryAuditAlerts(
      baseInput({
        masterItems: [
          { item_code: "1104070", item_name: "Kelapa Muda", unit: "Btr", subgroup_no: 104 },
          { item_code: "2201010", item_name: "Chivas Regal 12 YO", unit: "Btl", subgroup_no: 201 },
        ],
        posConsumption: [
          { item_code: "1104070", item_name: "Kelapa Muda", unit: "Btr", qty_consumed: 10, total_cogs: 100_000, target_store: "sg_food", outlet_name: "Sunset Grill" },
          { item_code: "2201010", item_name: "Chivas Regal 12 YO", unit: "Btl", qty_consumed: 2, total_cogs: 800_000, target_store: "dbc", outlet_name: "DBC" },
        ],
      }),
    );
    const obs = alerts.filter((a) => a.category === "obsolete_recipe_ingredient");
    const kelapa = obs.find((a) => a.itemCode === "1104070");
    const chivas = obs.find((a) => a.itemCode === "2201010");
    expect(kelapa?.details).toMatchObject({ subgroup_no: 104, is_fresh_dml: true });
    expect(chivas?.details).toMatchObject({ subgroup_no: 201, is_fresh_dml: false });
  });
});
