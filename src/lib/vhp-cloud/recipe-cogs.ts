import crypto from "node:crypto";
import { isWebStockStore, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type { PosJournalStream } from "./schema";
import { normalizeVhpArticleCode } from "./transform";

const PAYMENT_ART_FROM = 9800;
const MAX_RECIPE_DEPTH = 10;

const DEPT3_PACKAGE_HEADER_RE = /\b(PACKAGE|PAKET|MAJESTIC|PROMO\s*2|BIRTHDAY|TP)\b/i;
const DEPT4_PACKAGE_HEADER_RE = /\b(PAKET\s+\d+\s+SOJU|PROMO\s+SOJU\s+BOMB|PROMO\s+BINTANG\s+PITCHER)\b/i;
const DEPT3_PACKAGE_CHILD_RE = /^(PKG|MC\b|MAJ\b|SP-|FREE\b)/i;
const DISCOUNT_OR_VOUCHER_RE = /^(disc(\s|$)|discount\b|gift\s*voucher\b|dbc\s*gift\s*voucher\b)/i;
const MANUAL_BREAKFAST_BANQUET_RE = /\b(breakfast\b.*\bfit|banquet)\b/i;
const TOBACCO_SUBGROUP_RE = /\b(cigarette|tobacco|rokok)\b/i;
const TOBACCO_NAME_RE = /\b(sampoerna|marlboro|esse|djarum|class\s+mild|la\s+ice|la\s+light)\b/i;
const DBC_SUBGROUP_SET = new Set([41, 42, 43, 44, 45, 46, 47, 48, 49]);
const NON_FNB_DEPT_SET = new Set([0, 5, 14, 20]);

export type VhpCostBasis = "vk_preis" | "ek_aktuell";

export type PosAuditCostStatus =
  | "costed"
  | "package_header_excluded"
  | "missing_recipe"
  | "open_item_no_recipe"
  | "zero_cost_recipe"
  | "discount_or_voucher"
  | "non_fnb_excluded";

export interface VhpMasterItemEntry {
  itemCode: string;
  itemName: string;
  mainGroupNo: number;
  subgroupNo: number;
  unit: string | null;
  content: number;
  vkPreis: number;
  ekAktuell: number;
  ekLetzter?: number;
}

export interface VhpPosArticleEntry {
  deptNo: number;
  deptName?: string | null;
  artNo: number;
  itemName: string;
  subgroupNo: number;
  subgroupName?: string | null;
  mainGroupNo: number;
  unitPrice: number;
  artType: number;
  recipeNo: number;
  stockArtNo: number;
  vhpStoreNo?: string | null;
  isOpenItem: boolean;
  isActive: boolean;
}

export interface VhpRecipeEntry {
  recipeNo: number;
  recipeName: string;
  categoryNo: number;
  portion: number;
  rawPortion: number;
  batchCostVhp: number;
  unitCostVhp: number;
}

export interface VhpRecipeLineEntry {
  recipeNo: number;
  componentCode: string;
  qty: number;
  isSubrecipe: boolean;
  lostPct: number;
}

export interface VhpRecipeCatalogs {
  masterItemsByCode: ReadonlyMap<string, VhpMasterItemEntry>;
  posArticlesByKey: ReadonlyMap<string, VhpPosArticleEntry>;
  recipesByNo: ReadonlyMap<number, VhpRecipeEntry>;
  recipeLinesByNo: ReadonlyMap<number, readonly VhpRecipeLineEntry[]>;
  deptNameByNo?: ReadonlyMap<number, string>;
  costBasis?: VhpCostBasis;
  /** Nomor resep Barang Setengah Jadi (WIP) datar (kompatibel uji unit); utamakan `trackedWipByStoreMonth`. */
  trackedWipRecipeNos?: ReadonlySet<number>;
  /** Pemetaan `${store}|${periodMonth}` -> Set nomor resep WIP yang benar-benar terdaftar pada gudang & bulan tersebut. */
  trackedWipByStoreMonth?: ReadonlyMap<string, ReadonlySet<number>>;
}

export interface ExplodedIngredientLine {
  itemCode: string;
  itemName: string;
  mainGroupNo: number;
  unit: string | null;
  content: number;
  qtyStock: number;
  unitCost: number;
  cogs: number;
}

export interface RecipeExplosionResult {
  recipeNo: number;
  qtyPortions: number;
  totalCogs: number;
  maxDepth: number;
  hasZeroCostIngredient: boolean;
  ingredients: ExplodedIngredientLine[];
  warnings: string[];
}

export interface PosDailySalesAuditRow {
  saleDate: string;
  deptNo: number;
  outletName: string;
  artNo: number;
  itemName: string;
  subgroupNo: number | null;
  subgroupName: string | null;
  qtySold: number;
  qtyCancelled: number;
  salesAmount: number;
  isComplimentaryOrZero: boolean;
  isPackageHeader: boolean;
  isOpenItem: boolean;
  recipeNoSnapshot: number;
  unitCostSnapshot: number | null;
  totalCogs: number | null;
  costStatus: PosAuditCostStatus;
  targetStore: WebStockStore | null;
}

export interface PosMenuConsumptionPart {
  artNo: number;
  itemName: string;
  recipeNo: number;
  qtySold: number;
  qtyConsumed: number;
  cogs: number;
}

export interface PosDailyConsumptionRow {
  saleDate: string;
  periodMonth: string;
  deptNo: number;
  outletName: string;
  targetStore: WebStockStore;
  itemCode: string;
  itemName: string;
  unit: string | null;
  contentSnapshot: number;
  qtyConsumed: number;
  unitCostSnapshot: number;
  totalCogs: number;
  menuBreakdown: PosMenuConsumptionPart[];
  sourceHash: string;
}

export interface PosOutBuildResult {
  auditRows: PosDailySalesAuditRow[];
  consumptionRows: PosDailyConsumptionRow[];
  excludedTransferCount: number;
  excludedPaymentCount: number;
  outOfPeriodCount: number;
  warnings: string[];
}

export function posArticleKey(deptNo: number, artNo: number): string {
  return `${deptNo}:${artNo}`;
}

export function resolveCostBasisFromParam1024(param1024: number | null | undefined): VhpCostBasis {
  return Number(param1024) === 1 ? "ek_aktuell" : "vk_preis";
}

/**
 * Menentukan apakah potong stok kasir otomatis (`out_vhp`) aktif.
 * Aktif secara bawaan agar menu dengan resep valid langsung memotong stok harian
 * (sementara bahan berkode lama stok 0 ditahan sampai resep VHP diperbarui);
 * dapat dimatikan sementara ke Mode Pratinjau melalui `VHP_POS_AUTO_POST_OUT=0` (`false`/`off`).
 */
export function isVhpPosAutoPostOutEnabled(envValue: string | undefined = process.env.VHP_POS_AUTO_POST_OUT): boolean {
  const normalized = (envValue ?? "").trim().toLowerCase();
  if (normalized === "0" || normalized === "false" || normalized === "off") {
    return false;
  }
  return true;
}

/**
 * Mengidentifikasi header paket POS di Dept 3 (d'Bar & DBC, zknr 45/93) dan Dept 4 (Sunset Grill, zknr 57:
 * mis. 4492 PAKET 6 SOJU, 4487 PROMO SOJU BOMB, 4490 PROMO BINTANG PITCHER) yang stoknya sudah dipotong
 * oleh baris anak paket (`PKG ...`) Rp 0, sehingga wajib dikecualikan dari daftar "Menu Tanpa Resep".
 */
export function isPosPackageHeader(article: {
  deptNo: number;
  subgroupNo: number;
  recipeNo: number;
  unitPrice: number;
  itemName: string;
}): boolean {
  if (article.recipeNo > 0) return false;
  if (article.unitPrice <= 0) return false;
  const trimmed = article.itemName.trim();
  if (!trimmed) return false;
  if (article.deptNo === 3 && (article.subgroupNo === 45 || article.subgroupNo === 93)) {
    return DEPT3_PACKAGE_HEADER_RE.test(trimmed) && !DEPT3_PACKAGE_CHILD_RE.test(trimmed);
  }
  if (article.deptNo === 4 && article.subgroupNo === 57) {
    return DEPT4_PACKAGE_HEADER_RE.test(trimmed) && !DEPT3_PACKAGE_CHILD_RE.test(trimmed);
  }
  return false;
}

export const isDept3PackageHeader = isPosPackageHeader;

/**
 * Mengidentifikasi menu POS Breakfast FIT dan Banquet yang pemakaian bahannya diisi manual oleh staf
 * melalui fitur khusus (`pos_manual_menu_out_lines` / `out_manual_menu`) dan kebal timpa sinkronisasi VHP.
 */
export function isManualBreakfastOrBanquetMenu(itemName: string): boolean {
  return MANUAL_BREAKFAST_BANQUET_RE.test(itemName.trim());
}

/** Mengidentifikasi baris diskon / voucher POS (`zknr = 700` atau nama Discount / Gift Voucher). */
export function isPosDiscountOrVoucher(article: {
  subgroupNo?: number | null;
  subgroupName?: string | null;
  itemName: string;
}): boolean {
  if (article.subgroupNo === 700) return true;
  if (article.subgroupName && /^discount$/i.test(article.subgroupName.trim())) return true;
  return DISCOUNT_OR_VOUCHER_RE.test(article.itemName.trim());
}

/**
 * Memetakan kombinasi outlet POS (`deptNo`, subgrup, kategori menu) + bahan (`itemCode`, `ingredientMainGroupNo`)
 * ke divisi Daily Inventory (`WebStockStore`), mengikuti struktur fisik gudang Sanghyang:
 * - Dept 4 (Sunset Grill): bahan 2xxxx / Beverage -> `sg_bev`, bahan 1xxxx / Food -> `sg_food` (Opsi A Gudang 29).
 * - Dept 3 (d'Bar Karaoke & DBC): subgrup/nama DBC -> `dbc`, selain itu Food -> `kitchen` dan Beverage/Lainnya -> `bar`.
 * - Dept 1 (d'Bistro) & Dept 2 (Room Service): menu Beverage (`menuMainGroupNo = 2`) -> `bistro`, Food -> `kitchen`.
 * - Dept 11 (Banquet) -> `banquet`, Dept 14 (d'Spa) -> `spa`, Dept 5 (Souvenir) -> `souvenir`, Dept 20 (Laundry) -> `laundry`.
 */
export function mapPosOutletToDailyStore(params: {
  deptNo: number;
  menuMainGroupNo?: number;
  subgroupNo?: number | null;
  subgroupName?: string | null;
  menuName?: string | null;
  ingredientCode?: string | null;
  ingredientMainGroupNo?: number | null;
  customDeptMapping?: Readonly<Record<string, WebStockStore>>;
}): WebStockStore | null {
  const {
    deptNo,
    menuMainGroupNo = 0,
    subgroupNo = 0,
    subgroupName = "",
    menuName = "",
    ingredientCode = "",
    ingredientMainGroupNo = 0,
    customDeptMapping,
  } = params;

  const customKey = String(deptNo);
  if (customDeptMapping && customKey in customDeptMapping) {
    const mapped = customDeptMapping[customKey];
    if (isWebStockStore(mapped)) return mapped;
  }

  const normIngCode = normalizeVhpArticleCode(ingredientCode);
  const ingIsFood = ingredientMainGroupNo === 1 || normIngCode.startsWith("1");
  const ingIsBev = ingredientMainGroupNo === 2 || normIngCode.startsWith("2");
  const ingIsTobacco =
    normIngCode.startsWith("3301") ||
    TOBACCO_SUBGROUP_RE.test(subgroupName ?? "") ||
    TOBACCO_NAME_RE.test(menuName ?? "");

  if (deptNo === 4) {
    if (ingIsBev || ingIsTobacco) return "sg_bev";
    if (ingIsFood) return "sg_food";
    return menuMainGroupNo === 2 ? "sg_bev" : "sg_food";
  }

  if (deptNo === 3) {
    const upperSub = (subgroupName ?? "").trim().toUpperCase();
    const upperMenu = (menuName ?? "").trim().toUpperCase();
    const isDbc =
      (subgroupNo !== null && DBC_SUBGROUP_SET.has(subgroupNo)) ||
      upperSub.startsWith("DBC") ||
      upperMenu.startsWith("DBC");
    if (isDbc) {
      return "dbc";
    }
    if (ingIsFood && menuMainGroupNo === 1) {
      return "kitchen";
    }
    if (menuMainGroupNo === 1 && !ingIsBev && !ingIsTobacco) {
      return "kitchen";
    }
    return "bar";
  }

  if (deptNo === 1 || deptNo === 2) {
    if (ingIsTobacco) return "bistro";
    if (menuMainGroupNo === 2) return "bistro";
    if (menuMainGroupNo === 1) return "kitchen";
    if (ingIsBev) return "bistro";
    return "kitchen";
  }

  if (deptNo === 11) return "banquet";
  if (deptNo === 14) return "spa";
  if (deptNo === 5) return "souvenir";
  if (deptNo === 20) return "laundry";
  return null;
}

/**
 * Meledakkan satu resep VHP (`h-rezept` + `h-rezlin` + `l-artikel`) secara rekursif
 * mengikuti rumus persis `nt-hcost.r` / `prepare-recipe-listbl.p` (0 Rp selisih di 2.267/2.267 resep live):
 * - Pengali awal `M0 = qtyPortions / max(portion, 1)`.
 * - Sub-resep (`isSubrecipe = true`): `M_sub = (M * menge / max(sub.portion, 1)) / lossFactor` (maks kedalaman 10, anti-siklus).
 * - Bahan mentah: `inhalt = content > 0 ? content : 1`; `qty_stock = (M * menge / inhalt) / lossFactor`; `cogs = qty_stock * unitCost`.
 */
export function explodeRecipe(
  recipeNo: number,
  qtyPortions: number,
  catalogs: Pick<VhpRecipeCatalogs, "masterItemsByCode" | "recipesByNo" | "recipeLinesByNo" | "costBasis" | "trackedWipRecipeNos">,
): RecipeExplosionResult {
  const recipe = catalogs.recipesByNo.get(recipeNo);
  if (!recipe) {
    return {
      recipeNo,
      qtyPortions,
      totalCogs: 0,
      maxDepth: 0,
      hasZeroCostIngredient: false,
      ingredients: [],
      warnings: [`Resep ${recipeNo} tidak ditemukan di katalog h-rezept.`],
    };
  }

  const costBasis: VhpCostBasis = catalogs.costBasis ?? "vk_preis";
  const basePortion = Math.max(Math.trunc(recipe.portion || 0), 1);
  const startMultiplier = qtyPortions / basePortion;

  const acc = new Map<
    string,
    {
      itemCode: string;
      itemName: string;
      mainGroupNo: number;
      unit: string | null;
      content: number;
      qtyStock: number;
      unitCost: number;
      cogs: number;
    }
  >();
  const warnings: string[] = [];
  let maxDepth = 1;
  let hasZeroCostIngredient = false;

  const visit = (curRecipeNo: number, multiplier: number, depth: number, visited: Set<number>) => {
    if (depth > MAX_RECIPE_DEPTH) {
      warnings.push(`Resep ${curRecipeNo} melebihi batas kedalaman sub-resep (${MAX_RECIPE_DEPTH}).`);
      return;
    }
    if (visited.has(curRecipeNo)) {
      warnings.push(`Terdeteksi referensi siklis pada sub-resep ${curRecipeNo}.`);
      return;
    }
    if (depth > maxDepth) maxDepth = depth;

    const nextVisited = new Set(visited);
    nextVisited.add(curRecipeNo);

    const lines = catalogs.recipeLinesByNo.get(curRecipeNo) ?? [];
    for (const line of lines) {
      const menge = Number(line.qty);
      if (!Number.isFinite(menge) || menge === 0) continue;
      const lost = Number(line.lostPct);
      const lossFactor = Number.isFinite(lost) && lost > 0 && lost < 100 ? 1 - lost / 100 : 1;

      if (line.isSubrecipe) {
        const subNo = Number(line.componentCode);
        const sub = catalogs.recipesByNo.get(subNo);
        if (!sub) {
          warnings.push(`Sub-resep ${line.componentCode} (induk ${curRecipeNo}) tidak ditemukan di h-rezept.`);
          hasZeroCostIngredient = true;
          continue;
        }
        // Jika sub-resep terdaftar di seksi Barang Setengah Jadi (WIP), potong stok WIP-<subNo> langsung
        // tanpa memotong bahan mentah ulang (bahan mentah sudah dipotong saat produksi WIP).
        if (catalogs.trackedWipRecipeNos?.has(subNo)) {
          const wipCode = `WIP-${subNo}`;
          const wipQty = (multiplier * menge) / lossFactor;
          const rawSub = explodeRecipe(subNo, 1, { ...catalogs, trackedWipRecipeNos: undefined });
          let subUnitCost = rawSub.totalCogs > 0 ? rawSub.totalCogs : 0;
          if (subUnitCost <= 0 && sub.unitCostVhp > 0) {
            subUnitCost = sub.unitCostVhp;
          }
          if (subUnitCost <= 0) hasZeroCostIngredient = true;
          const wipCogs = wipQty * subUnitCost;
          const prevWip = acc.get(wipCode);
          if (prevWip) {
            prevWip.qtyStock += wipQty;
            prevWip.cogs += wipCogs;
          } else {
            acc.set(wipCode, {
              itemCode: wipCode,
              itemName: sub.recipeName,
              mainGroupNo: 0,
              unit: "Porsi",
              content: 1,
              qtyStock: wipQty,
              unitCost: subUnitCost,
              cogs: wipCogs,
            });
          }
          continue;
        }
        const subPortion = Math.max(Math.trunc(sub.portion || 0), 1);
        const subMultiplier = ((multiplier * menge) / subPortion) / lossFactor;
        visit(subNo, subMultiplier, depth + 1, nextVisited);
      } else {
        const normCode = normalizeVhpArticleCode(line.componentCode);
        const master = catalogs.masterItemsByCode.get(normCode);
        const inhalt = master && Number.isFinite(master.content) && master.content > 0 ? master.content : 1;
        const unitCost = master
          ? costBasis === "ek_aktuell"
            ? master.ekAktuell
            : master.vkPreis
          : 0;
        if (!master) {
          warnings.push(`Bahan ${normCode} (resep ${curRecipeNo}) tidak ditemukan di Master Barang l-artikel.`);
          hasZeroCostIngredient = true;
        } else if (unitCost <= 0) {
          hasZeroCostIngredient = true;
        }
        const qtyStock = (multiplier * menge) / inhalt / lossFactor;
        const cogs = qtyStock * unitCost;

        const prev = acc.get(normCode);
        if (prev) {
          prev.qtyStock += qtyStock;
          prev.cogs += cogs;
        } else {
          acc.set(normCode, {
            itemCode: normCode,
            itemName: master?.itemName ?? normCode,
            mainGroupNo: master?.mainGroupNo ?? 0,
            unit: master?.unit ?? null,
            content: inhalt,
            qtyStock,
            unitCost,
            cogs,
          });
        }
      }
    }
  };

  visit(recipeNo, startMultiplier, 1, new Set());

  const ingredients = [...acc.values()].sort((a, b) => a.itemCode.localeCompare(b.itemCode));
  const totalCogs = ingredients.reduce((s, x) => s + x.cogs, 0);

  return {
    recipeNo,
    qtyPortions,
    totalCogs,
    maxDepth,
    hasZeroCostIngredient,
    ingredients,
    warnings,
  };
}

/** Menghitung COGS per batch (`portion` porsi) dan per 1 porsi untuk 1 resep VHP. */
export function computeRecipeBatchAndUnitCost(
  recipeNo: number,
  catalogs: Pick<VhpRecipeCatalogs, "masterItemsByCode" | "recipesByNo" | "recipeLinesByNo" | "costBasis">,
): {
  batchCost: number;
  unitCost: number;
  maxDepth: number;
  hasZeroCostIngredient: boolean;
  warnings: string[];
} {
  const recipe = catalogs.recipesByNo.get(recipeNo);
  const portion = Math.max(Math.trunc(recipe?.portion || 0), 1);
  const explodedUnit = explodeRecipe(recipeNo, 1, catalogs);
  const unitCost = Math.round(explodedUnit.totalCogs * 1_000_000) / 1_000_000;
  const batchCost = Math.round(explodedUnit.totalCogs * portion * 1_000_000) / 1_000_000;
  return {
    batchCost,
    unitCost,
    maxDepth: explodedUnit.maxDepth,
    hasZeroCostIngredient: explodedUnit.hasZeroCostIngredient,
    warnings: explodedUnit.warnings,
  };
}

/** Hash SHA-256 deterministik untuk baris OUT otomatis POS (`out_vhp`) agar posting 100% idempoten. */
export function computeVhpPosOutSourceHash(input: {
  saleDate: string;
  deptNo: number;
  targetStore: WebStockStore;
  itemCode: string;
}): string {
  const canonical = ["vhp_out_v1", input.saleDate, String(input.deptNo), input.targetStore, input.itemCode].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

interface AggregatedPosSaleItem {
  saleDate: string;
  deptNo: number;
  outletName: string;
  artNo: number;
  fallbackName: string;
  qtySold: number;
  qtyCancelled: number;
  salesAmount: number;
  sawZeroAmount: boolean;
}

export interface StoredPosAuditSeedRow {
  saleDate: string;
  deptNo: number;
  outletName: string;
  artNo: number;
  itemName: string;
  qtySold: number;
  qtyCancelled: number;
  salesAmount: number;
  isComplimentaryOrZero: boolean;
}

function evaluateAggregatedPosSales(
  sortedAgg: readonly AggregatedPosSaleItem[],
  catalogs: VhpRecipeCatalogs,
  options?: {
    customDeptMapping?: Readonly<Record<string, WebStockStore>>;
  },
): Pick<PosOutBuildResult, "auditRows" | "consumptionRows" | "warnings"> {
  const warnings: string[] = [];
  const auditRows: PosDailySalesAuditRow[] = [];
  const consumptionMap = new Map<
    string,
    {
      saleDate: string;
      periodMonth: string;
      deptNo: number;
      outletName: string;
      targetStore: WebStockStore;
      itemCode: string;
      itemName: string;
      unit: string | null;
      contentSnapshot: number;
      qtyConsumed: number;
      unitCostSnapshot: number;
      totalCogs: number;
      menuBreakdown: PosMenuConsumptionPart[];
    }
  >();

  for (const item of sortedAgg) {
    // Baris yang dibatalkan penuh di hari yang sama (net qty = 0 dan net sales = 0) tidak perlu masuk audit/OUT.
    if (Math.abs(item.qtySold) < 1e-9 && Math.abs(item.salesAmount) < 1e-9) {
      continue;
    }

    const article = catalogs.posArticlesByKey.get(posArticleKey(item.deptNo, item.artNo));
    const itemName = article?.itemName || item.fallbackName;
    const subgroupNo = article?.subgroupNo ?? null;
    const subgroupName = article?.subgroupName ?? null;
    const mainGroupNo = article?.mainGroupNo ?? 0;
    const recipeNo = article?.recipeNo ?? 0;
    const isOpenItem = Boolean(article?.isOpenItem);
    const isPkgHeader = article
      ? isDept3PackageHeader({
          deptNo: item.deptNo,
          subgroupNo: article.subgroupNo,
          recipeNo: article.recipeNo,
          unitPrice: article.unitPrice,
          itemName: article.itemName,
        })
      : false;
    const isDiscount = isPosDiscountOrVoucher({
      subgroupNo,
      subgroupName,
      itemName,
    });

    const primaryStore = mapPosOutletToDailyStore({
      deptNo: item.deptNo,
      menuMainGroupNo: mainGroupNo,
      subgroupNo,
      subgroupName,
      menuName: itemName,
      customDeptMapping: options?.customDeptMapping,
    });

    const isComplimentaryOrZero = item.sawZeroAmount || (Math.abs(item.salesAmount) < 1e-9 && Math.abs(item.qtySold) > 0);

    if (isPkgHeader) {
      auditRows.push({
        saleDate: item.saleDate,
        deptNo: item.deptNo,
        outletName: item.outletName,
        artNo: item.artNo,
        itemName,
        subgroupNo,
        subgroupName,
        qtySold: item.qtySold,
        qtyCancelled: item.qtyCancelled,
        salesAmount: Math.round(item.salesAmount * 100) / 100,
        isComplimentaryOrZero,
        isPackageHeader: true,
        isOpenItem,
        recipeNoSnapshot: 0,
        unitCostSnapshot: null,
        totalCogs: null,
        costStatus: "package_header_excluded",
        targetStore: primaryStore,
      });
      continue;
    }

    if (isDiscount) {
      auditRows.push({
        saleDate: item.saleDate,
        deptNo: item.deptNo,
        outletName: item.outletName,
        artNo: item.artNo,
        itemName,
        subgroupNo,
        subgroupName,
        qtySold: item.qtySold,
        qtyCancelled: item.qtyCancelled,
        salesAmount: Math.round(item.salesAmount * 100) / 100,
        isComplimentaryOrZero,
        isPackageHeader: false,
        isOpenItem,
        recipeNoSnapshot: 0,
        unitCostSnapshot: null,
        totalCogs: null,
        costStatus: "discount_or_voucher",
        targetStore: primaryStore,
      });
      continue;
    }

    const hasRecipe = recipeNo > 0 && catalogs.recipesByNo.has(recipeNo);

    if (hasRecipe) {
      const salePeriodMonth = `${item.saleDate.slice(0, 7)}-01`;
      const scopedTrackedWip = catalogs.trackedWipByStoreMonth
        ? primaryStore
          ? catalogs.trackedWipByStoreMonth.get(`${primaryStore}|${salePeriodMonth}`)
          : undefined
        : catalogs.trackedWipRecipeNos;
      const itemCatalogs =
        scopedTrackedWip === catalogs.trackedWipRecipeNos
          ? catalogs
          : { ...catalogs, trackedWipRecipeNos: scopedTrackedWip };

      const exploded = explodeRecipe(recipeNo, item.qtySold, itemCatalogs);
      if (exploded.warnings.length > 0) {
        warnings.push(...exploded.warnings);
      }
      const unitExplosion = explodeRecipe(recipeNo, 1, itemCatalogs);
      const unitCost = Math.round(unitExplosion.totalCogs * 10_000) / 10_000;
      const totalCogs = Math.round(exploded.totalCogs * 100) / 100;
      const costStatus: PosAuditCostStatus = unitCost > 0 ? "costed" : "zero_cost_recipe";

      auditRows.push({
        saleDate: item.saleDate,
        deptNo: item.deptNo,
        outletName: item.outletName,
        artNo: item.artNo,
        itemName,
        subgroupNo,
        subgroupName,
        qtySold: item.qtySold,
        qtyCancelled: item.qtyCancelled,
        salesAmount: Math.round(item.salesAmount * 100) / 100,
        isComplimentaryOrZero,
        isPackageHeader: false,
        isOpenItem,
        recipeNoSnapshot: recipeNo,
        unitCostSnapshot: unitCost,
        totalCogs,
        costStatus,
        targetStore: primaryStore,
      });

      // Menu Breakfast FIT & Banquet dikelola manual melalui fitur khusus (out_manual_menu); jangan pernah timpa dengan out_vhp.
      if (isManualBreakfastOrBanquetMenu(itemName)) {
        continue;
      }

      for (const ing of exploded.ingredients) {
        if (Math.abs(ing.qtyStock) < 1e-12) continue;
        const targetStore = mapPosOutletToDailyStore({
          deptNo: item.deptNo,
          menuMainGroupNo: mainGroupNo,
          subgroupNo,
          subgroupName,
          menuName: itemName,
          ingredientCode: ing.itemCode,
          ingredientMainGroupNo: ing.mainGroupNo,
          customDeptMapping: options?.customDeptMapping,
        });
        if (!targetStore) continue;

        const cKey = `${item.saleDate}|${item.deptNo}|${targetStore}|${ing.itemCode}`;
        const part: PosMenuConsumptionPart = {
          artNo: item.artNo,
          itemName,
          recipeNo,
          qtySold: item.qtySold,
          qtyConsumed: Math.round(ing.qtyStock * 1_000_000) / 1_000_000,
          cogs: Math.round(ing.cogs * 100) / 100,
        };
        const prev = consumptionMap.get(cKey);
        if (prev) {
          prev.qtyConsumed += ing.qtyStock;
          prev.totalCogs += ing.cogs;
          prev.menuBreakdown.push(part);
        } else {
          consumptionMap.set(cKey, {
            saleDate: item.saleDate,
            periodMonth: `${item.saleDate.slice(0, 7)}-01`,
            deptNo: item.deptNo,
            outletName: item.outletName,
            targetStore,
            itemCode: ing.itemCode,
            itemName: ing.itemName,
            unit: ing.unit,
            contentSnapshot: ing.content,
            qtyConsumed: ing.qtyStock,
            unitCostSnapshot: Math.round(ing.unitCost * 10_000) / 10_000,
            totalCogs: ing.cogs,
            menuBreakdown: [part],
          });
        }
      }
      continue;
    }

    let costStatus: PosAuditCostStatus = "missing_recipe";
    if (isOpenItem) {
      costStatus = "open_item_no_recipe";
    } else if (NON_FNB_DEPT_SET.has(item.deptNo)) {
      costStatus = "non_fnb_excluded";
    }

    auditRows.push({
      saleDate: item.saleDate,
      deptNo: item.deptNo,
      outletName: item.outletName,
      artNo: item.artNo,
      itemName,
      subgroupNo,
      subgroupName,
      qtySold: item.qtySold,
      qtyCancelled: item.qtyCancelled,
      salesAmount: Math.round(item.salesAmount * 100) / 100,
      isComplimentaryOrZero,
      isPackageHeader: false,
      isOpenItem,
      recipeNoSnapshot: recipeNo,
      unitCostSnapshot: null,
      totalCogs: null,
      costStatus,
      targetStore: primaryStore,
    });
  }

  const consumptionRows: PosDailyConsumptionRow[] = [...consumptionMap.values()]
    .filter((row) => Math.abs(row.qtyConsumed) >= 1e-9)
    .sort(
      (a, b) =>
        a.saleDate.localeCompare(b.saleDate) ||
        a.targetStore.localeCompare(b.targetStore) ||
        a.deptNo - b.deptNo ||
        a.itemCode.localeCompare(b.itemCode),
    )
    .map((row) => ({
      ...row,
      qtyConsumed: Math.round(row.qtyConsumed * 1_000_000) / 1_000_000,
      totalCogs: Math.round(row.totalCogs * 100) / 100,
      sourceHash: computeVhpPosOutSourceHash({
        saleDate: row.saleDate,
        deptNo: row.deptNo,
        targetStore: row.targetStore,
        itemCode: row.itemCode,
      }),
    }));

  return {
    auditRows,
    consumptionRows,
    warnings: [...new Set(warnings)],
  };
}

/**
 * Mengolah stream mentah `pos_journal` (`items + cancellations`) SEBELUM penyaringan `amount === 0`
 * agar anak paket Rp 0 dan Officer Check (`MENU OC`) ikut dihitung COGS & ledakan bahan bakunya.
 */
export function buildPosDailySalesAuditAndConsumption(
  posStream: PosJournalStream,
  periodStart: string,
  periodEnd: string,
  catalogs: VhpRecipeCatalogs,
  options?: {
    customDeptMapping?: Readonly<Record<string, WebStockStore>>;
  },
): PosOutBuildResult {
  const combined: Array<{ row: PosJournalStream["items"][number]; isCancel: boolean }> = [
    ...posStream.items.map((row) => ({ row, isCancel: false })),
    ...(posStream.cancellations ?? []).map((row) => ({ row, isCancel: true })),
  ];

  let excludedTransferCount = 0;
  let excludedPaymentCount = 0;
  let outOfPeriodCount = 0;

  const aggMap = new Map<string, AggregatedPosSaleItem>();

  for (const { row, isCancel } of combined) {
    if (row.tx_date < periodStart || row.tx_date > periodEnd) {
      outOfPeriodCount++;
      continue;
    }
    const artDigits = row.art_no.trim().replace(/^0+(?=\d)/, "");
    const artNum = /^\d+$/.test(artDigits) ? Number(artDigits) : 0;
    if (artNum === 0) {
      excludedTransferCount++;
      continue;
    }
    if (artNum >= PAYMENT_ART_FROM) {
      excludedPaymentCount++;
      continue;
    }

    const deptNo = Number(row.dept_no ?? 0);
    const key = `${row.tx_date}|${deptNo}|${artNum}`;
    const existing = aggMap.get(key);
    const qty = Number(row.qty || 0);
    const amount = Number(row.amount || 0);

    if (existing) {
      existing.qtySold += qty;
      if (isCancel) existing.qtyCancelled += Math.abs(qty);
      existing.salesAmount += amount;
      if (amount === 0) existing.sawZeroAmount = true;
    } else {
      aggMap.set(key, {
        saleDate: row.tx_date,
        deptNo,
        outletName: catalogs.deptNameByNo?.get(deptNo) || row.department.trim() || `Dept ${deptNo}`,
        artNo: artNum,
        fallbackName: row.description.trim() || String(artNum),
        qtySold: qty,
        qtyCancelled: isCancel ? Math.abs(qty) : 0,
        salesAmount: amount,
        sawZeroAmount: amount === 0,
      });
    }
  }

  const sortedAgg = [...aggMap.values()].sort(
    (a, b) => a.saleDate.localeCompare(b.saleDate) || a.deptNo - b.deptNo || a.artNo - b.artNo,
  );
  const evaluated = evaluateAggregatedPosSales(sortedAgg, catalogs, options);

  return {
    auditRows: evaluated.auditRows,
    consumptionRows: evaluated.consumptionRows,
    excludedTransferCount,
    excludedPaymentCount,
    outOfPeriodCount,
    warnings: evaluated.warnings,
  };
}

/**
 * Menghitung ulang audit POS & konsumsi bahan baku dari baris `vhp_pos_daily_sales_audit` tersimpan
 * memakai katalog artikel POS, resep, & Master Barang VHP terbaru (mempertahankan `qtyCancelled` & `isComplimentaryOrZero`).
 */
export function recomputePosAuditAndConsumptionFromStoredAudit(
  storedRows: readonly StoredPosAuditSeedRow[],
  catalogs: VhpRecipeCatalogs,
  options?: {
    customDeptMapping?: Readonly<Record<string, WebStockStore>>;
  },
): Pick<PosOutBuildResult, "auditRows" | "consumptionRows" | "warnings"> {
  const sortedAgg: AggregatedPosSaleItem[] = [...storedRows]
    .map((r) => ({
      saleDate: r.saleDate,
      deptNo: r.deptNo,
      outletName: catalogs.deptNameByNo?.get(r.deptNo) || r.outletName.trim() || `Dept ${r.deptNo}`,
      artNo: r.artNo,
      fallbackName: r.itemName.trim() || String(r.artNo),
      qtySold: Number(r.qtySold) || 0,
      qtyCancelled: Number(r.qtyCancelled) || 0,
      salesAmount: Number(r.salesAmount) || 0,
      sawZeroAmount: Boolean(r.isComplimentaryOrZero),
    }))
    .sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.deptNo - b.deptNo || a.artNo - b.artNo);

  return evaluateAggregatedPosSales(sortedAgg, catalogs, options);
}

/**
 * Hash SHA-256 deterministik atas hasil audit POS & konsumsi bahan (plus flag autoPostOut)
 * agar sinkronisasi berulang yang identik tidak melakukan DELETE+INSERT berlebih, sedangkan
 * backfill perdana pasca-0114 atau perubahan resep/harga selalu memicu pembaruan & invalidasi cache.
 */
export function computePosAuditAndConsumptionHash(
  built: Pick<PosOutBuildResult, "auditRows" | "consumptionRows">,
  autoPostOut: boolean,
): string {
  const auditPart = built.auditRows
    .map((a) =>
      [
        a.saleDate,
        a.deptNo,
        a.artNo,
        a.qtySold.toFixed(4),
        a.qtyCancelled.toFixed(4),
        a.salesAmount.toFixed(2),
        a.recipeNoSnapshot,
        a.unitCostSnapshot === null ? "" : a.unitCostSnapshot.toFixed(4),
        a.totalCogs === null ? "" : a.totalCogs.toFixed(2),
        a.costStatus,
        a.targetStore ?? "",
      ].join("|"),
    )
    .join("\n");
  const consPart = built.consumptionRows
    .map((c) =>
      [
        c.saleDate,
        c.deptNo,
        c.targetStore,
        c.itemCode,
        c.qtyConsumed.toFixed(6),
        c.unitCostSnapshot.toFixed(4),
        c.totalCogs.toFixed(2),
      ].join("|"),
    )
    .join("\n");
  return crypto
    .createHash("sha256")
    .update(`pos_audit_v1|${autoPostOut ? 1 : 0}\n${auditPart}\n--\n${consPart}`)
    .digest("hex");
}
