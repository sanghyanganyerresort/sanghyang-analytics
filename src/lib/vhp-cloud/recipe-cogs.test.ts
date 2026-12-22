import { describe, expect, it } from "vitest";
import { CACHE_TAGS, INVALIDATION_GROUPS } from "@/lib/cache/tags";
import {
  buildPosDailySalesAuditAndConsumption,
  computePosAuditAndConsumptionHash,
  computeRecipeBatchAndUnitCost,
  computeVhpPosOutSourceHash,
  explodeRecipe,
  isDept3PackageHeader,
  isManualBreakfastOrBanquetMenu,
  isPosPackageHeader,
  isVhpPosAutoPostOutEnabled,
  mapPosOutletToDailyStore,
  posArticleKey,
  recomputePosAuditAndConsumptionFromStoredAudit,
  resolveCostBasisFromParam1024,
  type VhpMasterItemEntry,
  type VhpPosArticleEntry,
  type VhpRecipeCatalogs,
  type VhpRecipeEntry,
  type VhpRecipeLineEntry,
} from "./recipe-cogs";
import {
  computeInventoryMasterHash,
  computePosRecipesHash,
  vhpCloudIngestPayloadSchema,
  type InventoryMasterStream,
  type PosRecipesStream,
} from "./schema";
import { mapVhpStoreToDailyInventoryStore } from "./transform";

function buildSampleCatalogs(overrides?: Partial<VhpRecipeCatalogs>): VhpRecipeCatalogs {
  const masterItems = new Map<string, VhpMasterItemEntry>([
    [
      "1100013",
      {
        itemCode: "1100013",
        itemName: "Dada Ayam Fillet (Boneless)",
        mainGroupNo: 1,
        subgroupNo: 100,
        unit: "Kg",
        content: 1000,
        vkPreis: 60000,
        ekAktuell: 58000,
      },
    ],
    [
      "1107009",
      {
        itemCode: "1107009",
        itemName: "Tepung Terigu Cakra @1Kg",
        mainGroupNo: 1,
        subgroupNo: 107,
        unit: "Kg",
        content: 1000,
        vkPreis: 12000,
        ekAktuell: 11500,
      },
    ],
    [
      "2200004",
      {
        itemCode: "2200004",
        itemName: "Air Mineral 19 Ltr",
        mainGroupNo: 2,
        subgroupNo: 200,
        unit: "Gln",
        content: 19000,
        vkPreis: 19000,
        ekAktuell: 19000,
      },
    ],
    [
      "2201135",
      {
        itemCode: "2201135",
        itemName: "Johnie Walker Red Label CK6 700ml",
        mainGroupNo: 2,
        subgroupNo: 201,
        unit: "Btl",
        content: 700,
        vkPreis: 310000,
        ekAktuell: 310000,
      },
    ],
    [
      "1107003",
      {
        itemCode: "1107003",
        itemName: "Gula Pasir",
        mainGroupNo: 1,
        subgroupNo: 107,
        unit: "Kg",
        content: 1000,
        vkPreis: 18000,
        ekAktuell: 17000,
      },
    ],
  ]);

  const recipes = new Map<number, VhpRecipeEntry>([
    [
      103066,
      {
        recipeNo: 103066,
        recipeName: "DOUGH PIZZA NEW",
        categoryNo: 103,
        portion: 3,
        rawPortion: 3,
        batchCostVhp: 3175,
        unitCostVhp: 1058.333333,
      },
    ],
    [
      103072,
      {
        recipeNo: 103072,
        recipeName: "BBQ CHICKEN PIZZA",
        categoryNo: 103,
        portion: 1,
        rawPortion: 1,
        batchCostVhp: 7058.333333,
        unitCostVhp: 7058.333333,
      },
    ],
    [
      804001,
      {
        recipeNo: 804001,
        recipeName: "PKG JW RED LABEL BTL",
        categoryNo: 804,
        portion: 1,
        rawPortion: 1,
        batchCostVhp: 310000,
        unitCostVhp: 310000,
      },
    ],
    [
      106757,
      {
        recipeNo: 106757,
        recipeName: "NASI AYAM TALIWANG (BATCH 4)",
        categoryNo: 106,
        portion: 4,
        rawPortion: 4,
        batchCostVhp: 48000,
        unitCostVhp: 12000,
      },
    ],
    [
      900099,
      {
        recipeNo: 900099,
        recipeName: "SYRUP GULA (LOSS 20%)",
        categoryNo: 900,
        portion: 1,
        rawPortion: 1,
        batchCostVhp: 2250,
        unitCostVhp: 2250,
      },
    ],
  ]);

  const recipeLines = new Map<number, VhpRecipeLineEntry[]>([
    [
      103066,
      [
        { recipeNo: 103066, componentCode: "1107009", qty: 250, isSubrecipe: false, lostPct: 0 },
        { recipeNo: 103066, componentCode: "2200004", qty: 175, isSubrecipe: false, lostPct: 0 },
      ],
    ],
    [
      103072,
      [
        { recipeNo: 103072, componentCode: "1100013", qty: 100, isSubrecipe: false, lostPct: 0 },
        { recipeNo: 103072, componentCode: "103066", qty: 1, isSubrecipe: true, lostPct: 0 },
      ],
    ],
    [
      804001,
      [{ recipeNo: 804001, componentCode: "2201135", qty: 700, isSubrecipe: false, lostPct: 0 }],
    ],
    [
      106757,
      [{ recipeNo: 106757, componentCode: "1100013", qty: 800, isSubrecipe: false, lostPct: 0 }],
    ],
    [
      900099,
      [{ recipeNo: 900099, componentCode: "1107003", qty: 100, isSubrecipe: false, lostPct: 20 }],
    ],
  ]);

  const posArticles = new Map<string, VhpPosArticleEntry>([
    [
      posArticleKey(4, 1430),
      {
        deptNo: 4,
        deptName: "Sunset Grill",
        artNo: 1430,
        itemName: "BBQ Chicken Pizza",
        subgroupNo: 35,
        subgroupName: "PASTA & PIZZA",
        mainGroupNo: 1,
        unitPrice: 80000,
        artType: 0,
        recipeNo: 103072,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
    [
      posArticleKey(3, 3952),
      {
        deptNo: 3,
        deptName: "d'Bar Karaoke & DBC",
        artNo: 3952,
        itemName: "DBC RL PACKAGE MAX",
        subgroupNo: 45,
        subgroupName: "DBC PACKAGE",
        mainGroupNo: 2,
        unitPrice: 1746000,
        artType: 0,
        recipeNo: 0,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
    [
      posArticleKey(3, 3970),
      {
        deptNo: 3,
        deptName: "d'Bar Karaoke & DBC",
        artNo: 3970,
        itemName: "PKG JW RED LABEL BTL",
        subgroupNo: 45,
        subgroupName: "DBC PACKAGE",
        mainGroupNo: 2,
        unitPrice: 0,
        artType: 0,
        recipeNo: 804001,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
    [
      posArticleKey(1, 2974),
      {
        deptNo: 1,
        deptName: "d'Bistro",
        artNo: 2974,
        itemName: "AYAM GEPREK & SOP AYAM",
        subgroupNo: 45,
        subgroupName: "OFFICER CHECK",
        mainGroupNo: 1,
        unitPrice: 38000,
        artType: 0,
        recipeNo: 0,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
    [
      posArticleKey(2, 7000),
      {
        deptNo: 2,
        deptName: "Room Service",
        artNo: 7000,
        itemName: "Misc Food",
        subgroupNo: 99,
        subgroupName: "Miscellaneous",
        mainGroupNo: 1,
        unitPrice: 0,
        artType: 0,
        recipeNo: 0,
        stockArtNo: 0,
        isOpenItem: true,
        isActive: true,
      },
    ],
    [
      posArticleKey(1, 8911),
      {
        deptNo: 1,
        deptName: "d'Bistro",
        artNo: 8911,
        itemName: "Discount",
        subgroupNo: 700,
        subgroupName: "Discount",
        mainGroupNo: 1,
        unitPrice: 0,
        artType: 0,
        recipeNo: 0,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
    [
      posArticleKey(14, 6811),
      {
        deptNo: 14,
        deptName: "d'Spa",
        artNo: 6811,
        itemName: "Traditional Massage (60m)",
        subgroupNo: 62,
        subgroupName: "Treatment Ala Carte",
        mainGroupNo: 3,
        unitPrice: 300000,
        artType: 0,
        recipeNo: 0,
        stockArtNo: 0,
        isOpenItem: false,
        isActive: true,
      },
    ],
  ]);

  return {
    masterItemsByCode: masterItems,
    posArticlesByKey: posArticles,
    recipesByNo: recipes,
    recipeLinesByNo: recipeLines,
    deptNameByNo: new Map([
      [1, "d'Bistro"],
      [2, "Room Service"],
      [3, "d'Bar Karaoke & DBC"],
      [4, "Sunset Grill"],
      [14, "d'Spa"],
    ]),
    costBasis: "vk_preis",
    ...overrides,
  };
}

describe("recipe-cogs: ledakan resep VHP 0-Rp delta, sub-resep, loss factor, dan cycle guard", () => {
  it("menghitung ledakan sub-resep bertingkat (BBQ Chicken Pizza -> Dough Pizza portion=3) persis 1:1 dengan VHP", () => {
    const catalogs = buildSampleCatalogs();
    const res = explodeRecipe(103072, 2, catalogs);
    expect(res.warnings).toEqual([]);
    expect(res.maxDepth).toBe(2);
    expect(res.hasZeroCostIngredient).toBe(false);

    // 2 porsi pizza:
    // - Dada Ayam: 2 * 100 / 1000 = 0.2 kg * 60,000 = 12,000
    // - Dough (portion=3): M_sub = 2 * 1 / 3 = 2/3
    //   - Tepung: (2/3 * 250) / 1000 = 0.166666... kg * 12,000 = 2,000
    //   - Air: (2/3 * 175) / 19000 = 0.00614035... Gln * 19,000 = 116.666667
    expect(res.totalCogs).toBeCloseTo(14116.666667, 4);
    const byCode = new Map(res.ingredients.map((i) => [i.itemCode, i]));
    expect(byCode.get("1100013")?.qtyStock).toBeCloseTo(0.2, 6);
    expect(byCode.get("1107009")?.qtyStock).toBeCloseTo(1 / 6, 6);
    expect(byCode.get("2200004")?.qtyStock).toBeCloseTo(350 / 3 / 19000, 6);
  });

  it("membagi batch cost dengan portion > 1 (Nasi Ayam Taliwang portion=4) dan menerapkan lostfact", () => {
    const catalogs = buildSampleCatalogs();
    const taliwang = computeRecipeBatchAndUnitCost(106757, catalogs);
    expect(taliwang.batchCost).toBeCloseTo(48000, 4);
    expect(taliwang.unitCost).toBeCloseTo(12000, 4);

    // 100g gula / 1000g / (1 - 0.20) = 0.125 kg * 18,000 = 2,250
    const syrup = explodeRecipe(900099, 1, catalogs);
    expect(syrup.ingredients[0].qtyStock).toBeCloseTo(0.125, 6);
    expect(syrup.totalCogs).toBeCloseTo(2250, 4);

    // htparam 1024 = 1 -> ek_aktuell (17,000) -> 0.125 * 17,000 = 2,125
    const ekCatalogs = buildSampleCatalogs({ costBasis: resolveCostBasisFromParam1024(1) });
    const syrupEk = explodeRecipe(900099, 1, ekCatalogs);
    expect(syrupEk.totalCogs).toBeCloseTo(2125, 4);
  });

  it("melindungi dari siklus sub-resep (A -> B -> A) tanpa rekursi tak hingga", () => {
    const catalogs = buildSampleCatalogs({
      recipesByNo: new Map([
        [1, { recipeNo: 1, recipeName: "A", categoryNo: 1, portion: 1, rawPortion: 1, batchCostVhp: 0, unitCostVhp: 0 }],
        [2, { recipeNo: 2, recipeName: "B", categoryNo: 1, portion: 1, rawPortion: 1, batchCostVhp: 0, unitCostVhp: 0 }],
      ]),
      recipeLinesByNo: new Map([
        [1, [{ recipeNo: 1, componentCode: "2", qty: 1, isSubrecipe: true, lostPct: 0 }]],
        [2, [{ recipeNo: 2, componentCode: "1", qty: 1, isSubrecipe: true, lostPct: 0 }]],
      ]),
    });
    const res = explodeRecipe(1, 1, catalogs);
    expect(res.warnings.some((w) => /siklis/i.test(w))).toBe(true);
    expect(res.ingredients).toEqual([]);
  });
});

describe("recipe-cogs: deteksi header paket Dept 3, pemetaan gudang, dan audit POS mentah (termasuk Rp 0)", () => {
  it("membedakan header paket Dept 3 (zknr 45/93) vs anak paket PKG/MC/MAJ/SP-/FREE secara presisi", () => {
    expect(
      isDept3PackageHeader({
        deptNo: 3,
        subgroupNo: 45,
        recipeNo: 0,
        unitPrice: 1746000,
        itemName: "DBC RL PACKAGE MAX",
      }),
    ).toBe(true);
    expect(
      isDept3PackageHeader({
        deptNo: 3,
        subgroupNo: 93,
        recipeNo: 0,
        unitPrice: 3632500,
        itemName: "MAJESTIC CHIVAS 18",
      }),
    ).toBe(true);
    expect(
      isDept3PackageHeader({
        deptNo: 3,
        subgroupNo: 45,
        recipeNo: 0,
        unitPrice: 1800000,
        itemName: "DBC WD PROMO 2 CAPTAIN MORGAN SG BOTTLE",
      }),
    ).toBe(true);
    // Anak paket dengan awalan PKG wajib FALSE meski zknr=93 & recipeNo=0 & price>0!
    expect(
      isDept3PackageHeader({
        deptNo: 3,
        subgroupNo: 93,
        recipeNo: 0,
        unitPrice: 46750,
        itemName: "PKG PIZZA",
      }),
    ).toBe(false);
    // Bukan Dept 3 -> FALSE
    expect(
      isDept3PackageHeader({
        deptNo: 1,
        subgroupNo: 45,
        recipeNo: 0,
        unitPrice: 38000,
        itemName: "AYAM GEPREK & SOP AYAM",
      }),
    ).toBe(false);
  });

  it("memetakan outlet POS + Gudang 10 Engineering secara akurat", () => {
    expect(mapVhpStoreToDailyInventoryStore("10", "4456001")).toBe("eng");
    expect(
      mapPosOutletToDailyStore({ deptNo: 4, menuMainGroupNo: 1, ingredientCode: "1100013", ingredientMainGroupNo: 1 }),
    ).toBe("sg_food");
    expect(
      mapPosOutletToDailyStore({ deptNo: 4, menuMainGroupNo: 1, ingredientCode: "2200004", ingredientMainGroupNo: 2 }),
    ).toBe("sg_bev");
    expect(
      mapPosOutletToDailyStore({ deptNo: 3, subgroupNo: 45, subgroupName: "DBC PACKAGE", ingredientCode: "2201135" }),
    ).toBe("dbc");
    expect(
      mapPosOutletToDailyStore({ deptNo: 3, subgroupNo: 14, subgroupName: "SNACK", menuMainGroupNo: 1, ingredientCode: "1100013", ingredientMainGroupNo: 1 }),
    ).toBe("kitchen");
    expect(
      mapPosOutletToDailyStore({ deptNo: 3, subgroupNo: 51, subgroupName: "SOFT DRINKS", menuMainGroupNo: 2, ingredientCode: "2200004", ingredientMainGroupNo: 2 }),
    ).toBe("bar");
    expect(mapPosOutletToDailyStore({ deptNo: 1, menuMainGroupNo: 2, ingredientCode: "1107003" })).toBe("bistro");
    expect(mapPosOutletToDailyStore({ deptNo: 1, menuMainGroupNo: 1, ingredientCode: "1100013" })).toBe("kitchen");
  });

  it("memproses baris Rp 0 anak paket, pembatalan, open item, diskon, non-F&B, dan menu tanpa resep secara utuh", () => {
    const catalogs = buildSampleCatalogs();
    const res = buildPosDailySalesAuditAndConsumption(
      {
        date_from: "2026-12-02",
        date_to: "2026-12-02",
        items: [
          // Transfer meja (art_no=0) & Pembayaran (art_no=9901) -> dilewati
          { tx_date: "2026-12-02", dept_no: 4, department: "Sunset Grill", room_no: "", table_no: "1", bill_no: "1", art_no: "0", qty: 1, description: "To Table 2", amount: 0 },
          { tx_date: "2026-12-02", dept_no: 4, department: "Sunset Grill", room_no: "", table_no: "1", bill_no: "1", art_no: "9901", qty: 1, description: "Cash", amount: -80000 },
          // BBQ Chicken Pizza 2 terjual, 1 dibatalkan -> net 1
          { tx_date: "2026-12-02", dept_no: 4, department: "Sunset Grill", room_no: "", table_no: "1", bill_no: "1", art_no: "1430", qty: 2, description: "BBQ Chicken Pizza", amount: 160000 },
          // Header paket DBC (excluded) + Anak paket Rp 0 (WAJIB dipotong 1 botol!)
          { tx_date: "2026-12-02", dept_no: 3, department: "d'Bar Karaoke & DBC", room_no: "", table_no: "10", bill_no: "2", art_no: "3952", qty: 1, description: "DBC RL PACKAGE MAX", amount: 1746000 },
          { tx_date: "2026-12-02", dept_no: 3, department: "d'Bar Karaoke & DBC", room_no: "", table_no: "10", bill_no: "2", art_no: "3970", qty: 1, description: "PKG JW RED LABEL BTL", amount: 0 },
          // Menu tanpa resep, Open Item, Diskon, Non-F&B Spa
          { tx_date: "2026-12-02", dept_no: 1, department: "d'Bistro", room_no: "", table_no: "5", bill_no: "3", art_no: "2974", qty: 1, description: "AYAM GEPREK & SOP AYAM", amount: 38000 },
          { tx_date: "2026-12-02", dept_no: 2, department: "Room Service", room_no: "", table_no: "101", bill_no: "4", art_no: "7000", qty: 1, description: "MUSHROOM PIZZA", amount: 88000 },
          { tx_date: "2026-12-02", dept_no: 1, department: "d'Bistro", room_no: "", table_no: "5", bill_no: "3", art_no: "8911", qty: 1, description: "Discount", amount: -10000 },
          { tx_date: "2026-12-02", dept_no: 14, department: "d'Spa", room_no: "", table_no: "1", bill_no: "5", art_no: "6811", qty: 1, description: "Traditional Massage (60m)", amount: 300000 },
        ],
        cancellations: [
          { tx_date: "2026-12-02", dept_no: 4, department: "Sunset Grill", room_no: "", table_no: "1", bill_no: "1", art_no: "1430", qty: -1, description: "BBQ Chicken Pizza", amount: -80000 },
        ],
      },
      "2026-12-02",
      "2026-12-02",
      catalogs,
    );

    expect(res.excludedTransferCount).toBe(1);
    expect(res.excludedPaymentCount).toBe(1);

    const byKey = new Map(res.auditRows.map((r) => [`${r.deptNo}:${r.artNo}`, r]));
    expect(byKey.get("4:1430")?.qtySold).toBe(1);
    expect(byKey.get("4:1430")?.qtyCancelled).toBe(1);
    expect(byKey.get("4:1430")?.costStatus).toBe("costed");
    expect(byKey.get("3:3952")?.costStatus).toBe("package_header_excluded");
    expect(byKey.get("3:3970")?.costStatus).toBe("costed");
    expect(byKey.get("3:3970")?.isComplimentaryOrZero).toBe(true);
    expect(byKey.get("3:3970")?.totalCogs).toBeCloseTo(310000, 2);
    expect(byKey.get("1:2974")?.costStatus).toBe("missing_recipe");
    expect(byKey.get("2:7000")?.costStatus).toBe("open_item_no_recipe");
    expect(byKey.get("1:8911")?.costStatus).toBe("discount_or_voucher");
    expect(byKey.get("14:6811")?.costStatus).toBe("non_fnb_excluded");

    // Verifikasi konsumsi bahan terpisah ke sg_food (1100013, 1107009), sg_bev (2200004), dan dbc (2201135 = 1 Btl dari baris Rp 0!)
    const consKey = new Map(res.consumptionRows.map((c) => [`${c.targetStore}:${c.itemCode}`, c]));
    expect(consKey.get("sg_food:1100013")?.qtyConsumed).toBeCloseTo(0.1, 6);
    expect(consKey.get("sg_bev:2200004")?.qtyConsumed).toBeCloseTo(175 / 3 / 19000, 6);
    expect(consKey.get("dbc:2201135")?.qtyConsumed).toBeCloseTo(1, 6);
    expect(consKey.get("dbc:2201135")?.sourceHash).toBe(
      computeVhpPosOutSourceHash({ saleDate: "2026-12-02", deptNo: 3, targetStore: "dbc", itemCode: "2201135" }),
    );
  });
});

describe("schema & cache tags: validasi inventory_master, pos_recipes, SHA-256 skip, dan invalidasi /data-sheets", () => {
  it("memvalidasi payload katalog baru dan menghasilkan SHA-256 deterministik lintas business_date", () => {
    const im: InventoryMasterStream = {
      business_date: "2026-12-08",
      cost_basis_param_1024: 0,
      stores: [{ store_no: "10", name: "ENGINEERING STORE" }],
      main_groups: [{ group_no: 1, name: "FOOD" }],
      subgroups: [{ subgroup_no: 100, name: "POULTRY" }],
      items: [
        {
          item_code: "1100001",
          name: "Ayam",
          main_group_no: 1,
          subgroup_no: 100,
          unit: "Kg",
          delivery_unit: "Kg",
          content: 1000,
          vk_preis: 34789.93,
          ek_aktuell: 34500,
          ek_letzter: 34000,
        },
      ],
    };
    const pr: PosRecipesStream = {
      business_date: "2026-12-08",
      cost_basis_param_1024: 0,
      departments: [{ dept_no: 4, name: "Sunset Grill" }],
      pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PASTA & PIZZA" }],
      pos_articles: [
        {
          dept_no: 4,
          art_no: 1446,
          name: "Pizza Ayam Geprek",
          subgroup_no: 35,
          main_group_no: 1,
          unit_price: 75000,
          art_type: 0,
          recipe_no: 103082,
          stock_art_no: 0,
          store_no: null,
          is_open_item: false,
          is_active: true,
        },
      ],
      recipes: [
        {
          recipe_no: 103082,
          name: "PIZZA AYAM GEPREK",
          category_no: 103,
          portion: 1,
          raw_portion: 1,
          batch_cost_vhp: 19258.83,
          unit_cost_vhp: 19258.83,
          created_date: null,
          modified_date: null,
        },
      ],
      recipe_lines: [[103082, "1100013", 100, false, 0]],
    };

    const parsedIm = vhpCloudIngestPayloadSchema.safeParse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      streams: { inventory_master: im },
    });
    expect(parsedIm.success).toBe(true);

    const parsedPr = vhpCloudIngestPayloadSchema.safeParse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      streams: { pos_recipes: { ...pr, recipe_lines: [[103082, "1100013", 100, 0, 0]] } },
    });
    expect(parsedPr.success).toBe(true);

    expect(computeInventoryMasterHash(im)).toBe(computeInventoryMasterHash({ ...im, business_date: "2026-12-09" }));
    expect(computePosRecipesHash(pr)).toBe(computePosRecipesHash({ ...pr, business_date: "2026-12-09" }));
  });

  it("menyertakan CACHE_TAGS.sheets pada forVhpMutation & forVhpDailyInventoryMutation", () => {
    const pid = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    expect(INVALIDATION_GROUPS.forVhpMutation(pid)).toContain(CACHE_TAGS.sheets(pid));
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(pid)).toContain(CACHE_TAGS.sheets(pid));
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(pid)).toContain(CACHE_TAGS.vhpSales(pid));
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(pid)).toContain(CACHE_TAGS.vhpSyncState(pid));
  });

  it("menjamin pembulatan ROUND_HALF_UP identik Python (1.005/35.855), invarian urutan recipe_lines duplikat, trim art_no, & hash audit POS", () => {
    const prA: PosRecipesStream = {
      cost_basis_param_1024: 0,
      departments: [{ dept_no: 4, name: "Sunset Grill" }],
      pos_subgroups: [{ dept_no: 4, subgroup_no: 35, name: "PASTA & PIZZA" }],
      pos_articles: [
        {
          dept_no: 4,
          art_no: 1446,
          name: "Pizza",
          subgroup_no: 35,
          main_group_no: 1,
          unit_price: 1.005,
          art_type: 0,
          recipe_no: 103082,
          stock_art_no: 0,
          store_no: null,
          is_open_item: false,
          is_active: true,
        },
        {
          dept_no: 4,
          art_no: 1447,
          name: "Midpoint",
          subgroup_no: 35,
          main_group_no: 1,
          unit_price: 35.855,
          art_type: 0,
          recipe_no: 103082,
          stock_art_no: 0,
          store_no: null,
          is_open_item: false,
          is_active: true,
        },
      ],
      recipes: [
        {
          recipe_no: 103082,
          name: "PIZZA",
          category_no: 103,
          portion: 1,
          raw_portion: 1,
          batch_cost_vhp: 19258.83,
          unit_cost_vhp: 19258.83,
          created_date: null,
          modified_date: null,
        },
      ],
      recipe_lines: [
        [103082, "1100001", 200, false, 5],
        [103082, "1100001", 100, false, 0],
      ],
    };
    const prReversed: PosRecipesStream = {
      ...prA,
      recipe_lines: [...prA.recipe_lines].reverse(),
    };
    // Urutan terbalik pada recipe_lines dengan komponen sama wajib menghasilkan hash identik
    expect(computePosRecipesHash(prA)).toBe(computePosRecipesHash(prReversed));
    // Midpoint 1.005 -> 1.01 & 35.855 -> 35.86 (ROUND_HALF_UP identik Decimal Python)
    const prRoundedExplicit: PosRecipesStream = {
      ...prA,
      pos_articles: [
        { ...prA.pos_articles[0], unit_price: 1.01 },
        { ...prA.pos_articles[1], unit_price: 35.86 },
      ],
    };
    expect(computePosRecipesHash(prA)).toBe(computePosRecipesHash(prRoundedExplicit));

    // Whitespace pada art_no tidak boleh terbuang sebagai transfer meja (art_no = 0)
    const catalogs = buildSampleCatalogs();
    const built = buildPosDailySalesAuditAndConsumption(
      {
        date_from: "2026-12-08",
        date_to: "2026-12-08",
        items: [
          {
            tx_date: "2026-12-08",
            dept_no: 4,
            department: "Sunset Grill",
            room_no: "",
            table_no: "1",
            bill_no: "1",
            art_no: " 01430 ",
            qty: 1,
            description: "BBQ Chicken Pizza",
            amount: 80000,
          },
        ],
        cancellations: [],
      },
      "2026-12-08",
      "2026-12-08",
      catalogs,
    );
    expect(built.excludedTransferCount).toBe(0);
    expect(built.auditRows).toHaveLength(1);
    expect(built.auditRows[0].artNo).toBe(1430);
    expect(computePosAuditAndConsumptionHash(built, false)).not.toBe(
      computePosAuditAndConsumptionHash(built, true),
    );
  });

  it("recomputePosAuditAndConsumptionFromStoredAudit mempertahankan qtyCancelled & isComplimentaryOrZero serta mengangkat missing_recipe jadi costed saat resep baru tersedia", () => {
    const catalogs = buildSampleCatalogs();
    // Beri resep baru 106757 untuk artikel 1:2974 (AYAM GEPREK & SOP AYAM) yang semula missing_recipe
    const updatedArticles = new Map(catalogs.posArticlesByKey);
    const oldArt = updatedArticles.get(posArticleKey(1, 2974))!;
    updatedArticles.set(posArticleKey(1, 2974), { ...oldArt, recipeNo: 106757 });

    const recomputed = recomputePosAuditAndConsumptionFromStoredAudit(
      [
        {
          saleDate: "2026-12-08",
          deptNo: 1,
          outletName: "d'Bistro",
          artNo: 2974,
          itemName: "AYAM GEPREK & SOP AYAM",
          qtySold: 2,
          qtyCancelled: 1,
          salesAmount: 76000,
          isComplimentaryOrZero: false,
        },
        {
          saleDate: "2026-12-08",
          deptNo: 3,
          outletName: "d'Bar Karaoke & DBC",
          artNo: 3970,
          itemName: "PKG JW RED LABEL BTL",
          qtySold: 1,
          qtyCancelled: 0,
          salesAmount: 0,
          isComplimentaryOrZero: true,
        },
      ],
      { ...catalogs, posArticlesByKey: updatedArticles },
    );

    const geprek = recomputed.auditRows.find((r) => r.deptNo === 1 && r.artNo === 2974);
    expect(geprek).toMatchObject({
      qtySold: 2,
      qtyCancelled: 1,
      costStatus: "costed",
      recipeNoSnapshot: 106757,
      unitCostSnapshot: 12000,
      totalCogs: 24000,
      targetStore: "kitchen",
    });

    const pkgChild = recomputed.auditRows.find((r) => r.deptNo === 3 && r.artNo === 3970);
    expect(pkgChild).toMatchObject({
      isComplimentaryOrZero: true,
      costStatus: "costed",
      totalCogs: 310000,
      targetStore: "dbc",
    });

    const chickenCons = recomputed.consumptionRows.find((c) => c.targetStore === "kitchen" && c.itemCode === "1100013");
    expect(chickenCons?.qtyConsumed).toBeCloseTo(0.4, 6);
    expect(chickenCons?.totalCogs).toBeCloseTo(24000, 2);
  });

  it("isVhpPosAutoPostOutEnabled aktif secara bawaan dan hanya mati jika dimatikan eksplisit (0/false/off)", () => {
    expect(isVhpPosAutoPostOutEnabled(undefined)).toBe(true);
    expect(isVhpPosAutoPostOutEnabled("")).toBe(true);
    expect(isVhpPosAutoPostOutEnabled("1")).toBe(true);
    expect(isVhpPosAutoPostOutEnabled("true")).toBe(true);
    expect(isVhpPosAutoPostOutEnabled("0")).toBe(false);
    expect(isVhpPosAutoPostOutEnabled(" 0 ")).toBe(false);
    expect(isVhpPosAutoPostOutEnabled("false")).toBe(false);
    expect(isVhpPosAutoPostOutEnabled("FALSE")).toBe(false);
    expect(isVhpPosAutoPostOutEnabled("off")).toBe(false);
    expect(isVhpPosAutoPostOutEnabled(" Off ")).toBe(false);
  });

  it("mendeteksi Dept 4 PAKET 6 SOJU sebagai package_header, merutekan rokok ke bistro/sg_bev, melindungi Breakfast FIT/Banquet, dan memotong WIP Dough Pizza", () => {
    expect(
      isPosPackageHeader({
        deptNo: 4,
        subgroupNo: 57,
        recipeNo: 0,
        unitPrice: 1_100_000,
        itemName: "PAKET 6 SOJU",
      }),
    ).toBe(true);
    expect(
      isPosPackageHeader({
        deptNo: 4,
        subgroupNo: 57,
        recipeNo: 0,
        unitPrice: 0,
        itemName: "PKG SOJU CHAM JOEN",
      }),
    ).toBe(false);

    expect(
      mapPosOutletToDailyStore({
        deptNo: 1,
        menuMainGroupNo: 3,
        subgroupName: "Cigarette",
        menuName: "SAMPOERNA MILD RED",
        ingredientCode: "3301001",
        ingredientMainGroupNo: 3,
      }),
    ).toBe("bistro");
    expect(
      mapPosOutletToDailyStore({
        deptNo: 4,
        menuMainGroupNo: 3,
        subgroupName: "Cigarette",
        menuName: "MARLBORO RED",
        ingredientCode: "3301002",
        ingredientMainGroupNo: 3,
      }),
    ).toBe("sg_bev");

    expect(isManualBreakfastOrBanquetMenu("Breakfast FIT")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Breakfast FIT WD")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Breakfast Package FIT")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Banquet - Breakfast Package")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Banquet - Lunch Package")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Banquet - Welcome Drink")).toBe(true);
    expect(isManualBreakfastOrBanquetMenu("Breakfast Kids Package")).toBe(false);

    // Scoped WIP per (store, periodMonth): kitchen|2026-12-01 memotong WIP-103066 dengan selisih COGS Rp 0,
    // sementara sg_food|2026-12-01 (yang tidak mendaftarkan WIP) & kitchen|2026-11-01 tetap memotong bahan mentah 1107009.
    const scopedWipCatalogs = buildSampleCatalogs({
      trackedWipByStoreMonth: new Map([["kitchen|2026-12-01", new Set([103066])]]),
    });
    const scopedResult = recomputePosAuditAndConsumptionFromStoredAudit(
      [
        {
          saleDate: "2026-12-10",
          deptNo: 1,
          outletName: "d'Bistro",
          artNo: 1430,
          itemName: "BBQ Chicken Pizza",
          qtySold: 2,
          qtyCancelled: 0,
          salesAmount: 160_000,
          isComplimentaryOrZero: false,
        },
        {
          saleDate: "2026-12-10",
          deptNo: 4,
          outletName: "Sunset Grill",
          artNo: 1430,
          itemName: "BBQ Chicken Pizza",
          qtySold: 2,
          qtyCancelled: 0,
          salesAmount: 160_000,
          isComplimentaryOrZero: false,
        },
        {
          saleDate: "2026-11-28",
          deptNo: 1,
          outletName: "d'Bistro",
          artNo: 1430,
          itemName: "BBQ Chicken Pizza",
          qtySold: 1,
          qtyCancelled: 0,
          salesAmount: 80_000,
          isComplimentaryOrZero: false,
        },
      ],
      {
        ...scopedWipCatalogs,
        posArticlesByKey: new Map([
          ...scopedWipCatalogs.posArticlesByKey,
          [
            posArticleKey(1, 1430),
            {
              ...scopedWipCatalogs.posArticlesByKey.get(posArticleKey(4, 1430))!,
              deptNo: 1,
              deptName: "d'Bistro",
            },
          ],
        ]),
      },
    );
    const kitchenDecCodes = scopedResult.consumptionRows
      .filter((c) => c.targetStore === "kitchen" && c.periodMonth === "2026-12-01")
      .map((c) => c.itemCode);
    const sgDecCodes = scopedResult.consumptionRows
      .filter((c) => c.targetStore === "sg_food" && c.periodMonth === "2026-12-01")
      .map((c) => c.itemCode);
    const kitchenNovCodes = scopedResult.consumptionRows
      .filter((c) => c.targetStore === "kitchen" && c.periodMonth === "2026-11-01")
      .map((c) => c.itemCode);
    expect(kitchenDecCodes).toContain("WIP-103066");
    expect(kitchenDecCodes).not.toContain("1107009");
    expect(sgDecCodes).not.toContain("WIP-103066");
    expect(sgDecCodes).toContain("1107009");
    expect(kitchenNovCodes).not.toContain("WIP-103066");
    expect(kitchenNovCodes).toContain("1107009");
    const kitchenDecCogs = scopedResult.consumptionRows
      .filter((c) => c.deptNo === 1 && c.periodMonth === "2026-12-01")
      .reduce((s, c) => s + c.totalCogs, 0);
    const sgDecCogs = scopedResult.consumptionRows
      .filter((c) => c.deptNo === 4 && c.periodMonth === "2026-12-01")
      .reduce((s, c) => s + c.totalCogs, 0);
    expect(Math.abs(kitchenDecCogs - sgDecCogs)).toBeLessThan(0.01);

    const catalogs = buildSampleCatalogs({
      trackedWipRecipeNos: new Set([103066]),
    });
    const pizzaWip = explodeRecipe(103072, 2, catalogs);
    expect(pizzaWip.ingredients.map((i) => i.itemCode)).toContain("WIP-103066");
    expect(pizzaWip.ingredients.map((i) => i.itemCode)).not.toContain("1107009");
    const doughLine = pizzaWip.ingredients.find((i) => i.itemCode === "WIP-103066")!;
    expect(doughLine.qtyStock).toBeCloseTo(2, 6);
    expect(pizzaWip.totalCogs).toBeCloseTo(14116.666667, 4);

    const bfCatalogs = buildSampleCatalogs({
      posArticlesByKey: new Map([
        ...catalogs.posArticlesByKey,
        [
          posArticleKey(1, 1603),
          {
            deptNo: 1,
            deptName: "d'Bistro",
            artNo: 1603,
            itemName: "Breakfast FIT",
            subgroupNo: 1,
            subgroupName: "Food",
            mainGroupNo: 1,
            unitPrice: 120000,
            artType: 0,
            recipeNo: 106757,
            stockArtNo: 0,
            isOpenItem: false,
            isActive: true,
          },
        ],
      ]),
    });
    const bfAudit = recomputePosAuditAndConsumptionFromStoredAudit(
      [
        {
          saleDate: "2026-12-10",
          deptNo: 1,
          outletName: "d'Bistro",
          artNo: 1603,
          itemName: "Breakfast FIT",
          qtySold: 10,
          qtyCancelled: 0,
          salesAmount: 1_200_000,
          isComplimentaryOrZero: false,
        },
      ],
      bfCatalogs,
    );
    expect(bfAudit.auditRows).toHaveLength(1);
    expect(bfAudit.auditRows[0].qtySold).toBe(10);
    expect(bfAudit.consumptionRows).toHaveLength(0);
  });

  it("computePosAuditAndConsumptionHash berubah saat nama menu di VHP berubah agar catatan sheet_hk_movements otomatis tersinkron", () => {
    const catalogsA = buildSampleCatalogs();
    const renamedArticles = new Map(catalogsA.posArticlesByKey);
    const pizza = renamedArticles.get(posArticleKey(4, 1430))!;
    renamedArticles.set(posArticleKey(4, 1430), {
      ...pizza,
      itemName: "BBQ Chicken Pizza Special",
    });
    const catalogsB = buildSampleCatalogs({ posArticlesByKey: renamedArticles });

    const seed = [
      {
        saleDate: "2026-12-08",
        deptNo: 4,
        outletName: "Sunset Grill",
        artNo: 1430,
        itemName: "BBQ Chicken Pizza",
        qtySold: 2,
        qtyCancelled: 0,
        salesAmount: 160_000,
        isComplimentaryOrZero: false,
      },
    ];
    const builtA = recomputePosAuditAndConsumptionFromStoredAudit(seed, catalogsA);
    const builtB = recomputePosAuditAndConsumptionFromStoredAudit(seed, catalogsB);

    expect(computePosAuditAndConsumptionHash(builtA, true)).not.toBe(
      computePosAuditAndConsumptionHash(builtB, true),
    );
  });
});
