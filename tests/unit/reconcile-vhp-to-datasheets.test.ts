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

test("buildVhpToAppReconcilePlan menarik item hilang pakai opening VHP, mengecualikan 02 JKT, menjaga *W-*, dan menyeimbangkan item non-manual termasuk VHP=0", () => {
  const plan = buildVhpToAppReconcilePlan({
    snapshot: {
      business_date: "2026-12-10",
      period_month: "2026-12-01",
      balances: [
        { store_no: "01", item_code: "1100001", opening_qty: 20, in_qty: 0, out_qty: 5, actual_qty: 15 },
        { store_no: "01", item_code: "1100099", opening_qty: 8.5, in_qty: 0, out_qty: 0, actual_qty: 8.5 },
        { store_no: "02", item_code: "1100088", opening_qty: 10, in_qty: 0, out_qty: 0, actual_qty: 10 },
        { store_no: "29", item_code: "2200004", opening_qty: 3, in_qty: 2, out_qty: 1, actual_qty: 4 },
      ],
    },
    openWebStores: new Set(["main", "hk", "sg_bev"]),
    sheetItems: [
      { store: "main", item_code: "1100001", item_name: "Ayam", unit: "Kg", stock_awal: 10, stock_akhir: 12, opening_locked: true },
      { store: "main", item_code: "1100777", item_name: "Item NonManual Nol Di VHP", unit: "Kg", stock_awal: 5, stock_akhir: 5, opening_locked: true },
      { store: "hk", item_code: "HKW-SEPATU-BOOTS-1", item_name: "Boots", unit: "Psg", stock_awal: 1, stock_akhir: 1, opening_locked: true },
      { store: "sg_bev", item_code: "2200004", item_name: "Air", unit: "Gln", stock_awal: 3, stock_akhir: 4, opening_locked: false },
    ],
    deletedKeys: new Set(),
    masterByCode: new Map([
      ["1100099", { item_name: "Daging Sapi", unit: "Kg", content: 1, avgPrice: 120000, lastPrice: 125000 }],
    ]),
    vhpKnownCodes: new Set(["1100001", "1100099", "2200004"]),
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
  assert.equal(plan.adjustments.length, 2);
  assert.deepEqual(plan.adjustments[0], {
    store: "main",
    itemCode: "1100001",
    itemName: "Ayam",
    currentStockAkhir: 12,
    vhpActualQty: 15,
    deltaQty: 3,
    movementKind: "in_manual",
    qty: 3,
  });
  assert.deepEqual(plan.adjustments[1], {
    store: "main",
    itemCode: "1100777",
    itemName: "Item NonManual Nol Di VHP",
    currentStockAkhir: 5,
    vhpActualQty: 0,
    deltaQty: -5,
    movementKind: "out_usage",
    qty: 5,
  });
});
