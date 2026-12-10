import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVhpToAppReconcilePlan, isManualWebItemCode } from "../../scripts/ops/reconcile-vhp-to-datasheets";

test("isManualWebItemCode membedakan kode manual (*W-* & non-numerik luar VHP) dari kode numerik VHP", () => {
  const known = new Set(["1100001", "3304051"]);
  assert.equal(isManualWebItemCode("HKW-SEPATU-BOOTS-1", known), true);
  assert.equal(isManualWebItemCode("BRW-GILBEYS-GIN", known), true);
  assert.equal(isManualWebItemCode("SFW-TUNA-CAN", known), true);
  assert.equal(isManualWebItemCode("CUSTOM-NON-VHP", known), true);
  assert.equal(isManualWebItemCode("1100001", known), false);
  assert.equal(isManualWebItemCode("3304051", known), false);
  assert.equal(isManualWebItemCode("9999999", known), false);
});

test("buildVhpToAppReconcilePlan menarik item hilang pakai opening VHP, mengecualikan 02 JKT, menjaga *W-*, mengubah Stok 30 Nov (bukan penyesuaian IN/OUT), dan melaporkan selisih berjalan sebagai warning", () => {
  const plan = buildVhpToAppReconcilePlan({
    snapshot: {
      business_date: "2026-12-10",
      period_month: "2026-12-01",
      balances: [
        // Item 1100001: VHP opening=20, actual=15. Di app opening=10, stock_akhir=5 (berarti mutasi berjalan -5 cocok!).
        { store_no: "01", item_code: "1100001", opening_qty: 20, in_qty: 0, out_qty: 5, actual_qty: 15 },
        // Item 1100099: baru di VHP -> wajib ditarik dengan opening 8.5.
        { store_no: "01", item_code: "1100099", opening_qty: 8.5, in_qty: 0, out_qty: 0, actual_qty: 8.5 },
        // Store 02 (JKT) -> wajib dikecualikan.
        { store_no: "02", item_code: "1100088", opening_qty: 10, in_qty: 0, out_qty: 0, actual_qty: 10 },
        // Item 2200004: opening sudah cocok (3), tapi saldo berjalan app (4) != VHP (6) -> HANYA jadi warning, tidak boleh diubah!
        { store_no: "29", item_code: "2200004", opening_qty: 3, in_qty: 4, out_qty: 1, actual_qty: 6 },
        // Item 1100002: opening cocok (5), di app ada out_vhp 1.5 sehingga stock_akhir=3.5 -> cocok dengan VHP actual=5!
        { store_no: "01", item_code: "1100002", opening_qty: 5, in_qty: 0, out_qty: 0, actual_qty: 5 },
      ],
    },
    openWebStores: new Set(["main", "hk", "sg_bev"]),
    sheetItems: [
      { store: "main", item_code: "1100001", item_name: "Ayam", unit: "Kg", stock_awal: 10, stock_akhir: 5, opening_locked: true },
      { store: "main", item_code: "1100002", item_name: "Daging", unit: "Kg", stock_awal: 5, stock_akhir: 3.5, opening_locked: true },
      { store: "main", item_code: "1100777", item_name: "Item NonManual Nol Di VHP", unit: "Kg", stock_awal: 5, stock_akhir: 5, opening_locked: true },
      { store: "hk", item_code: "HKW-SEPATU-BOOTS-1", item_name: "Boots", unit: "Psg", stock_awal: 1, stock_akhir: 1, opening_locked: true },
      { store: "sg_bev", item_code: "2200004", item_name: "Air", unit: "Gln", stock_awal: 3, stock_akhir: 4, opening_locked: false },
    ],
    deletedKeys: new Set(),
    masterByCode: new Map([
      ["1100099", { item_name: "Daging Sapi", unit: "Kg", content: 1, avgPrice: 120000, lastPrice: 125000 }],
    ]),
    vhpKnownCodes: new Set(["1100001", "1100002", "1100099", "2200004"]),
    outVhpByStoreItem: new Map([["main|1100002", 1.5]]),
  });

  assert.equal(plan.excludedUnmappedCount, 1);
  assert.equal(plan.newItemsToInsert.length, 1);
  assert.deepEqual(plan.newItemsToInsert[0], {
    store: "main",
    itemCode: "1100099",
    itemName: "Daging Sapi",
    unit: "Kg",
    content: 1,
    openingQty: 8.5,
    avgPrice: 120000,
    lastPrice: 125000,
  });

  assert.deepEqual(plan.preservedManualCodes, [{ store: "hk", itemCode: "HKW-SEPATU-BOOTS-1", stockAkhir: 1 }]);

  // Hanya update Stok 30 Nov (stock_awal), tanpa mutasi penyesuaian IN/OUT sama sekali!
  assert.equal(plan.openingUpdates.length, 2);
  assert.deepEqual(plan.openingUpdates[0], {
    store: "main",
    itemCode: "1100001",
    itemName: "Ayam",
    currentStockAwal: 10,
    vhpOpeningQty: 20,
    deltaQty: 10,
  });
  assert.deepEqual(plan.openingUpdates[1], {
    store: "main",
    itemCode: "1100777",
    itemName: "Item NonManual Nol Di VHP",
    currentStockAwal: 5,
    vhpOpeningQty: 0,
    deltaQty: -5,
  });

  // 1100001 seimbang setelah opening update (5 + 10 = 15 === VHP 15), 1100002 seimbang dengan out_vhp (3.5 + 1.5 = 5 === VHP 5),
  // sedangkan 2200004 memiliki selisih mutasi berjalan (4 vs VHP 6) -> muncul sebagai warning tanpa ditimpa!
  assert.deepEqual(plan.runningPeriodWarnings, [
    {
      store: "sg_bev",
      itemCode: "2200004",
      itemName: "Air",
      effectiveSheetBalance: 4,
      vhpActualQty: 6,
      deltaQty: -2,
    },
  ]);
});
