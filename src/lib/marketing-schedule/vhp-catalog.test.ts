import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { buildGanttRows, buildGroupedGanttRows, type GanttFilterState } from "./gantt-tree";
import type { MarketingScheduleItem, ScheduleVhpTarget } from "./types";
import { queryVhpCampaignCatalog, type VhpCatalogDbClient } from "./vhp-catalog";
import {
  buildVhpCampaignCatalog,
  filterVhpCatalogItems,
  isCampaignableVhpPosArticle,
  mapVhpPosArticleToOutlet,
  parseStoredVhpTargets,
  suggestVhpTargetsForScheduleItem,
  toScheduleVhpTarget,
  type RawVhpPosArticleRow,
} from "./vhp-catalog-core";

function makePosArticle(overrides: Partial<RawVhpPosArticleRow> = {}): RawVhpPosArticleRow {
  return {
    deptNo: 4,
    deptName: "Sunset Grill",
    artNo: 135,
    itemName: "Grilled Snapper Sambal Matah",
    subgroupNo: 12,
    subgroupName: "SEAFOOD",
    unitPrice: 145000,
    artType: 0,
    recipeNo: 400135,
    isOpenItem: false,
    isActive: true,
    ...overrides,
  };
}

function makeScheduleItem(
  overrides: Partial<MarketingScheduleItem> & { id: string; title: string },
): MarketingScheduleItem {
  return {
    propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
    parentId: null,
    dependsOnId: null,
    outletKey: "resort",
    itemKind: "promo",
    vhpTargets: [],
    description: "",
    startDate: "2026-06-01",
    endDate: "2026-06-15",
    status: "active",
    progressPct: 40,
    picName: "Fadil",
    channel: "Instagram",
    sourceType: "manual",
    sourcePlatform: null,
    sourceRef: null,
    sourceUrl: null,
    userEdited: true,
    sortOrder: 0,
    version: 1,
    createdBy: "farras",
    updatedBy: "farras",
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("vhp-catalog-core: filter, pemetaan outlet, pembangunan katalog, dan saran target VHP", () => {
  it("isCampaignableVhpPosArticle menerima menu aktif Dept 1, 2, 3, 4, 5, 11, 14, 20 termasuk paket Banquet Rp 0 dan menolak artikel internal/non-jual", () => {
    for (const deptNo of [1, 2, 3, 4, 5, 11, 14, 20]) {
      expect(
        isCampaignableVhpPosArticle(makePosArticle({ deptNo, unitPrice: 85000 })),
        `dept ${deptNo} aktif wajib diterima`,
      ).toBe(true);
    }

    // Banquet Dept 11 dengan unitPrice 0 (paket/entertainer) dan artikel eksplisit PAKET/BUFFET Rp 0 diterima
    expect(
      isCampaignableVhpPosArticle(
        makePosArticle({ deptNo: 11, deptName: "Banquet", itemName: "Full Day Meeting", unitPrice: 0 }),
      ),
    ).toBe(true);
    expect(
      isCampaignableVhpPosArticle(
        makePosArticle({ deptNo: 4, itemName: "Paket BBQ Sunset", unitPrice: 0 }),
      ),
    ).toBe(true);

    // Tolak tidak aktif, art_type != 0, subgroup >= 700, art_no >= 9800
    expect(isCampaignableVhpPosArticle(makePosArticle({ isActive: false }))).toBe(false);
    expect(isCampaignableVhpPosArticle(makePosArticle({ artType: 1 }))).toBe(false);
    expect(isCampaignableVhpPosArticle(makePosArticle({ subgroupNo: 700 }))).toBe(false);
    expect(isCampaignableVhpPosArticle(makePosArticle({ artNo: 9800 }))).toBe(false);

    // Tolak Dept internal 6-10 dan 15
    for (const disallowedDept of [6, 7, 8, 9, 10, 15]) {
      expect(
        isCampaignableVhpPosArticle(makePosArticle({ deptNo: disallowedDept })),
        `dept ${disallowedDept} wajib ditolak`,
      ).toBe(false);
    }

    // Tolak subgroup internal kasir / Officer Check / Miscellaneous / Laundry Tips
    expect(
      isCampaignableVhpPosArticle(makePosArticle({ deptNo: 1, subgroupNo: 45, subgroupName: "OFFICE" })),
    ).toBe(false);
    expect(
      isCampaignableVhpPosArticle(makePosArticle({ deptNo: 4, subgroupNo: 99, subgroupName: "MISC" })),
    ).toBe(false);
    expect(
      isCampaignableVhpPosArticle(makePosArticle({ deptNo: 20, subgroupNo: 100, subgroupName: "TIPS" })),
    ).toBe(false);
    for (const excludedSub of ["Discount", "Compliment", "Credit Card", "Officer Check", "Miscellaneous", "Tips"]) {
      expect(
        isCampaignableVhpPosArticle(makePosArticle({ subgroupName: excludedSub })),
        `subgroup ${excludedSub} wajib ditolak`,
      ).toBe(false);
    }

    // Tolak anak paket / komplementer Rp 0 (PKG, FREE, MC, PG FREE, Officer Check, menu F&B biasa Rp 0)
    for (const zeroName of [
      "PKG Nasi Goreng",
      "FREE Welcome Drink",
      "PG FREE Coffee",
      "MC Mineral Water",
      "Officer Check Beverage",
      "Air Putih Biasa",
    ]) {
      expect(
        isCampaignableVhpPosArticle(makePosArticle({ deptNo: 1, itemName: zeroName, unitPrice: 0 })),
        `artikel Rp 0 "${zeroName}" wajib ditolak`,
      ).toBe(false);
    }
  });

  it("mapVhpPosArticleToOutlet memisahkan seluruh departemen termasuk Dept 3 Dragon Beach Club vs D'Bar", () => {
    expect(mapVhpPosArticleToOutlet({ deptNo: 1, subgroupNo: 10, itemName: "Soto Betawi" })).toBe("dbistro");
    expect(mapVhpPosArticleToOutlet({ deptNo: 2, subgroupNo: 10, itemName: "Club Sandwich RS" })).toBe("dbistro");

    // Dept 3 -> dragon-beach-club via subgroup 41..49, subgroupName DBC, atau itemName DBC/Dragon Beach
    expect(
      mapVhpPosArticleToOutlet({ deptNo: 3, subgroupNo: 41, subgroupName: "COCKTAIL", itemName: "Mojito" }),
    ).toBe("dragon-beach-club");
    expect(
      mapVhpPosArticleToOutlet({ deptNo: 3, subgroupNo: 49, subgroupName: "SNACK", itemName: "Calamari" }),
    ).toBe("dragon-beach-club");
    expect(
      mapVhpPosArticleToOutlet({ deptNo: 3, subgroupNo: 12, subgroupName: "DBC Beverage", itemName: "Tequila Sunrise" }),
    ).toBe("dragon-beach-club");
    expect(
      mapVhpPosArticleToOutlet({ deptNo: 3, subgroupNo: 12, subgroupName: "BAR", itemName: "Dragon Beach Platter" }),
    ).toBe("dragon-beach-club");
    // Dept 3 lainnya -> dbar
    expect(
      mapVhpPosArticleToOutlet({ deptNo: 3, subgroupNo: 15, subgroupName: "KARAOKE & BAR", itemName: "Karaoke VIP 2 Jam" }),
    ).toBe("dbar");

    expect(mapVhpPosArticleToOutlet({ deptNo: 4, subgroupNo: 12, itemName: "Grilled Snapper" })).toBe("sunset-grill");
    expect(mapVhpPosArticleToOutlet({ deptNo: 5, subgroupNo: 5, itemName: "Banana Boat" })).toBe("sport-recreation");
    expect(mapVhpPosArticleToOutlet({ deptNo: 11, subgroupNo: 1, itemName: "Meeting Package" })).toBe("banquet");
    expect(mapVhpPosArticleToOutlet({ deptNo: 14, subgroupNo: 3, itemName: "Aquamedic Therapy" })).toBe("dspa");
    expect(mapVhpPosArticleToOutlet({ deptNo: 20, subgroupNo: 2, itemName: "Express Laundry" })).toBe("resort");
  });

  it("buildVhpCampaignCatalog memetakan kapasitas kamar non-OOO, paket kamar vs watersport, rate code, FO billing, urutan terlaris, dan countsByOutlet", () => {
    const catalog = buildVhpCampaignCatalog({
      syncedAt: "2026-12-26T14:08:52.809Z",
      businessDate: "2026-12-26",
      roomCategories: [
        { zikatnr: 1, code: "BV", description: "BADUY VILLA", maxRooms: 12 },
        { zikatnr: 2, code: "BC", description: "BADUY CONDO", maxRooms: 18 },
        { zikatnr: 3, code: "KV", description: "KRAKATAU VILLA", maxRooms: 6 },
        { zikatnr: 4, code: "KS", description: "KRAKATAU SUITE", maxRooms: 3 },
        { zikatnr: 5, code: "KVB", description: "KRAKATAU VILLA BEACH", maxRooms: 11 },
        { zikatnr: 6, code: "SRD", description: "SANGHYANG DELUXE", maxRooms: 22 },
        { zikatnr: 7, code: "BS", description: "BADUY SUITE", maxRooms: 6 },
        { zikatnr: 8, code: "SS", description: "SANGHYANG SUITE", maxRooms: 2 },
      ],
      liveRoomCounts: {
        availableByType: {
          baduy_condo: 10,
          baduy_suite: 4,
          krakatau_suite: 3,
          sanghyang_deluxe: 22,
          sanghyang_suite: 2,
        },
        saleableByType: {
          baduy_condo: 12,
          baduy_suite: 5,
          krakatau_suite: 3,
          sanghyang_deluxe: 22,
          sanghyang_suite: 2,
        },
        oooByType: {
          baduy_condo: 2,
          baduy_suite: 1,
          krakatau_suite: 0,
          sanghyang_deluxe: 0,
          sanghyang_suite: 0,
        },
      },
      arrangements: [
        { code: "RB", description: "Room & Breakfast", category: "Paket Kamar & Reguler" },
        { code: "B&B", description: "Bed & Breakfast Special", category: "Paket Kamar & Reguler" },
        { code: "RO+BF", description: "Room Only Plus Breakfast", category: "Paket Kamar & Reguler" },
        { code: "PKG(A)", description: "Package A Family", category: "Paket Kamar & Reguler" },
        { code: "BAN", description: "Banana Boat 15 Menit", category: "Aktivitas Pantai" },
        { code: "BOAT", description: "Boat Rental Anyer", category: "Aktivitas Pantai" },
      ],
      rateCodes: [
        { code: "BAR", description: "Best Available Rate", segmentHint: "Retail" },
        { code: "CORP", description: "Corporate Rate", segmentHint: null },
        { code: "R10%", description: "Rate 10% Disc", segmentHint: null },
        { code: "R&B#1", description: "Rate & Breakfast #1", segmentHint: null },
      ],
      foBillingArticles: [
        { artNo: 1, name: "Room Charge", artType: 0 },
        { artNo: 2, name: "Cancellation Fee", artType: 0 },
        { artNo: 10, name: "Extra Bed", artType: 0 },
        { artNo: 11, name: "Billiard Table", artType: 0 },
        { artNo: 12, name: "Meeting Projector", artType: 0 },
        { artNo: 99, name: "Internal Ledger", artType: 1 },
      ],
      posArticles: [
        makePosArticle({
          deptNo: 4,
          artNo: 201,
          itemName: "Ikan Bakar Kecap",
          subgroupNo: 10,
          subgroupName: "MAIN COURSE",
          unitPrice: 120000,
          recipeNo: 0,
        }),
        makePosArticle({
          deptNo: 4,
          artNo: 202,
          itemName: "Tequila Sunset",
          subgroupNo: 20,
          subgroupName: "SIGNATURE COCKTAIL",
          unitPrice: 135000,
          recipeNo: 400202,
        }),
        makePosArticle({
          deptNo: 14,
          deptName: "d'Spa",
          artNo: 301,
          itemName: "Aquamedic Hydrotherapy",
          subgroupNo: 5,
          subgroupName: "TREATMENT",
          unitPrice: 350000,
          recipeNo: 0,
        }),
        makePosArticle({
          deptNo: 2,
          deptName: "Room Service",
          artNo: 401,
          itemName: "Nasi Goreng Kampung",
          subgroupNo: 11,
          subgroupName: "INDONESIAN",
          unitPrice: 95000,
          recipeNo: 200401,
        }),
        // Artikel tidak layak harus tersaring
        makePosArticle({ deptNo: 6, artNo: 501, itemName: "Internal Store", unitPrice: 10000 }),
      ],
      recentSoldQtyByKey: new Map([
        ["4:201", 88],
        ["4:202", 24],
        ["14:301", 55],
      ]),
    });

    expect(catalog.source).toBe("vhp_cloud_readonly");
    expect(catalog.syncedAt).toBe("2026-12-26T14:08:52.809Z");
    expect(catalog.businessDate).toBe("2026-12-26");
    expect(catalog.roomCategoryCount).toBe(8);
    expect(catalog.packageAndRateCount).toBe(10);
    expect(catalog.posMenuCount).toBe(4);

    // Cek kapasitas kamar aktif non-OOO (available_by_type) untuk BC/BS/KS/SRD/SS vs null untuk KV/KVB/BV
    const bc = catalog.items.find((i) => i.code === "BC");
    expect(bc?.roomCapacity).toEqual({ saleable: 10, maxRooms: 18, ooo: 2 });
    const srd = catalog.items.find((i) => i.code === "SRD");
    expect(srd?.roomCapacity).toEqual({ saleable: 22, maxRooms: 22, ooo: 0 });
    const bs = catalog.items.find((i) => i.code === "BS");
    expect(bs?.roomCapacity).toEqual({ saleable: 4, maxRooms: 6, ooo: 1 });
    const ks = catalog.items.find((i) => i.code === "KS");
    expect(ks?.roomCapacity).toEqual({ saleable: 3, maxRooms: 3, ooo: 0 });
    const ss = catalog.items.find((i) => i.code === "SS");
    expect(ss?.roomCapacity).toEqual({ saleable: 2, maxRooms: 2, ooo: 0 });
    for (const unmappedCode of ["BV", "KV", "KVB"]) {
      const rm = catalog.items.find((i) => i.code === unmappedCode);
      expect(rm?.roomCapacity?.saleable, unmappedCode).toBeNull();
      expect(rm?.roomCapacity?.ooo, unmappedCode).toBeNull();
      expect(rm?.roomCapacity?.maxRooms, unmappedCode).toBeGreaterThan(0);
    }

    // Seluruh item keluaran buildVhpCampaignCatalog (termasuk kode berkarakter %, &, +, (), #) wajib lolos validasi simpan
    for (const entry of catalog.items) {
      const target = toScheduleVhpTarget(entry);
      expect(parseStoredVhpTargets([target]), entry.refKey).toEqual([target]);
    }

    // Paket kamar vs watersport
    expect(catalog.items.find((i) => i.refKey === "room_pkg:RB")?.outletKey).toBe("resort");
    expect(catalog.items.find((i) => i.refKey === "room_pkg:BAN")?.outletKey).toBe("sport-recreation");
    expect(catalog.items.find((i) => i.refKey === "room_pkg:BOAT")?.outletKey).toBe("sport-recreation");

    // Rate codes
    expect(catalog.items.find((i) => i.refKey === "rate_code:BAR")?.subgroupName).toBe("Rate Code · Retail");
    expect(catalog.items.find((i) => i.refKey === "rate_code:CORP")?.subgroupName).toBe("Rate Code VHP");

    // FO billing tersaring
    expect(catalog.items.some((i) => i.refKey === "fo_art:1")).toBe(false);
    expect(catalog.items.some((i) => i.refKey === "fo_art:2")).toBe(false);
    expect(catalog.items.some((i) => i.refKey === "fo_art:99")).toBe(false);
    expect(catalog.items.find((i) => i.refKey === "fo_art:10")?.outletKey).toBe("resort");
    expect(catalog.items.find((i) => i.refKey === "fo_art:11")?.outletKey).toBe("sport-recreation");
    expect(catalog.items.find((i) => i.refKey === "fo_art:12")?.outletKey).toBe("banquet");

    // Pengurutan POS berdasar recentSoldQty (88 > 55 > 24 > 0)
    const posItems = catalog.items.filter((i) => i.targetKind === "pos_menu");
    expect(posItems.map((i) => i.refKey)).toEqual(["pos:4:201", "pos:14:301", "pos:4:202", "pos:2:401"]);
    expect(posItems[0].hasRecipe).toBe(false);
    expect(posItems[2].hasRecipe).toBe(true);
    expect(posItems[3].subgroupName).toBe("Room Service · INDONESIAN");

    // countsByOutlet
    expect(catalog.countsByOutlet["all-outlets"]).toBe(catalog.items.length);
    expect(catalog.countsByOutlet["sunset-grill"]).toBe(2);
    expect(catalog.countsByOutlet["dspa"]).toBe(1);
    expect(catalog.countsByOutlet["dbistro"]).toBe(1);
    expect(catalog.countsByOutlet["sport-recreation"]).toBe(3); // BAN + BOAT + Billiard
    expect(catalog.countsByOutlet["banquet"]).toBe(1); // Meeting Projector
    expect(catalog.countsByOutlet["resort"]).toBe(17); // 8 rooms + 4 arrangements + 4 rates + Extra Bed
  });

  it("filterVhpCatalogItems, suggestVhpTargetsForScheduleItem, dan parseStoredVhpTargets bekerja akurat", () => {
    const catalog = buildVhpCampaignCatalog({
      syncedAt: "2026-12-26T14:08:52.809Z",
      businessDate: "2026-12-26",
      roomCategories: [
        { zikatnr: 2, code: "BC", description: "BADUY CONDO", maxRooms: 18 },
        { zikatnr: 6, code: "SRD", description: "SANGHYANG DELUXE", maxRooms: 22 },
      ],
      posArticles: [
        makePosArticle({ deptNo: 2, deptName: "Room Service", artNo: 10, itemName: "Sop Buntut RS", unitPrice: 110000 }),
        makePosArticle({ deptNo: 4, artNo: 135, itemName: "Grilled Snapper Sambal Matah", unitPrice: 145000 }),
        makePosArticle({ deptNo: 14, deptName: "d'Spa", artNo: 21, itemName: "Aquamedic Therapy", unitPrice: 320000 }),
      ],
      recentSoldQtyByKey: new Map([["4:135", 40]]),
    });

    // Outlet resort juga menyertakan Room Service (dept 2)
    const resortFiltered = filterVhpCatalogItems(catalog.items, { outletKey: "resort" });
    expect(resortFiltered.map((i) => i.refKey)).toEqual(["room_cat:2:BC", "room_cat:6:SRD", "pos:2:10"]);

    // Filter jenis target & multi-token search
    const searchHit = filterVhpCatalogItems(catalog.items, {
      outletKey: "sunset-grill",
      targetKind: "pos_menu",
      search: "snapper matah",
    });
    expect(searchHit).toHaveLength(1);
    expect(searchHit[0].refKey).toBe("pos:4:135");

    // Saran otomatis berdasarkan judul & deskripsi promo (frasa cocok lebih panjang mendapat skor lebih tinggi)
    const roomSuggestions = suggestVhpTargetsForScheduleItem(
      {
        outletKey: "resort",
        title: "Promo Staycation Baduy Condo & Sanghyang Deluxe",
        description: "Harga spesial akhir pekan di kamar Baduy Condo",
      },
      catalog.items,
    );
    expect(roomSuggestions.map((s) => s.code)).toEqual(["SRD", "BC"]);

    const spaSuggestions = suggestVhpTargetsForScheduleItem(
      {
        outletKey: "dspa",
        title: "Relaksasi Aquamedic Akhir Pekan",
        description: "Rasakan kesegaran Aquamedic Therapy bersama keluarga",
      },
      catalog.items,
    );
    expect(spaSuggestions[0]?.refKey).toBe("pos:14:21");

    // parseStoredVhpTargets menangani input non-array / invalid dan deduplikasi refKey
    const target = toScheduleVhpTarget(catalog.items[0]);
    expect(parseStoredVhpTargets(null)).toEqual([]);
    expect(parseStoredVhpTargets("invalid")).toEqual([]);
    expect(parseStoredVhpTargets([{ bad: true }])).toEqual([]);
    expect(parseStoredVhpTargets([target, target])).toEqual([target]);
    // Satu elemen cacat tidak boleh menggugurkan elemen valid lain
    expect(parseStoredVhpTargets([target, { refKey: "bad", targetKind: "invalid" }])).toEqual([target]);
  });
});

describe("vhp-catalog server query & gantt-tree search VHP targets", () => {
  it("queryVhpCampaignCatalog menjalankan 3 kueri baca-saja paralel, mengambil syncedAt/businessDate terbaru, dan menyaring 42P01 saja (Zero Fallback untuk galat lain)", async () => {
    const mockClient = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ").toLowerCase();
        if (sql.includes("from public.vhp_pos_articles")) {
          return [
            {
              dept_no: 4,
              dept_name: "Sunset Grill",
              art_no: 135,
              item_name: "Tequila Sunrise",
              subgroup_no: 12,
              subgroup_name: "COCKTAIL",
              unit_price: 125000,
              art_type: 0,
              recipe_no: 401,
              is_open_item: false,
              is_active: true,
            },
          ];
        }
        if (sql.includes("from public.vhp_cloud_sync_state")) {
          return [
            {
              stream: "occupancy",
              business_date: "2026-12-25",
              last_synced_at: new Date("2026-12-26T01:00:00.000Z"),
              summary: {
                categories: [{ zikatnr: 6, code: "SRD", description: "SANGHYANG DELUXE", max_rooms: 22 }],
                live_room_day: {
                  available_by_type: { sanghyang_deluxe: 20 },
                  saleable_by_type: { sanghyang_deluxe: 22 },
                  ooo_by_type: { sanghyang_deluxe: 2 },
                },
              },
            },
            {
              stream: "finance",
              business_date: "2026-12-26",
              last_synced_at: new Date("2026-12-26T02:15:00.000Z"),
              summary: {
                domain_catalog: {
                  arrangements_samples: [{ code: "RB", description: "Room Breakfast", category: "Reguler" }],
                  rate_codes: [{ code: "BAR", description: "Best Available", segment_hint: "Retail" }],
                  fo_billing_articles: [{ art_no: 10, name: "Extra Bed", art_type: 0 }],
                },
              },
            },
          ];
        }
        if (sql.includes("from public.vhp_pos_daily_sales_audit")) {
          return [{ dept_no: 4, art_no: 135, qty_sold: 33 }];
        }
        return [];
      }),
    } as unknown as VhpCatalogDbClient;

    const catalog = await queryVhpCampaignCatalog("2e439433-e59f-4e56-93eb-32f6ee129bf1", mockClient);
    expect(catalog.syncedAt).toBe("2026-12-26T02:15:00.000Z");
    expect(catalog.businessDate).toBe("2026-12-26");
    expect(catalog.roomCategoryCount).toBe(1);
    expect(catalog.packageAndRateCount).toBe(2);
    expect(catalog.posMenuCount).toBe(1);
    expect(catalog.items.find((i) => i.refKey === "pos:4:135")?.recentSoldQty).toBe(33);
    expect(catalog.items.find((i) => i.refKey === "room_cat:6:SRD")?.roomCapacity).toEqual({
      saleable: 20,
      maxRooms: 22,
      ooo: 2,
    });

    // PG 42P01 (tabel belum ada di DB uji minimal) -> diperlakukan kosong tanpa menjatuhkan stream lain
    const missingAuditClient = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ").toLowerCase();
        if (sql.includes("from public.vhp_pos_daily_sales_audit")) {
          throw { code: "P2010", meta: { code: "42P01", message: "relation does not exist" } };
        }
        return [];
      }),
    } as unknown as VhpCatalogDbClient;
    const emptyCatalog = await queryVhpCampaignCatalog("2e439433-e59f-4e56-93eb-32f6ee129bf1", missingAuditClient);
    expect(emptyCatalog.items).toEqual([]);

    // Galat koneksi/SQL non-42P01 wajib dilempar jujur (Zero Fallback!)
    const brokenClient = {
      $queryRaw: vi.fn(async () => {
        throw new Error("connection refused");
      }),
    } as unknown as VhpCatalogDbClient;
    await expect(
      queryVhpCampaignCatalog("2e439433-e59f-4e56-93eb-32f6ee129bf1", brokenClient),
    ).rejects.toThrow("connection refused");
  });

  it("pencarian Gantt menemukan jadwal berdasarkan kode kamar, nama menu, subgrup, dan departemen pada vhpTargets", () => {
    const roomTarget: ScheduleVhpTarget = {
      refKey: "room_cat:7:BS",
      targetKind: "room_category",
      outletKey: "resort",
      code: "BS",
      name: "BADUY SUITE",
      deptNo: 0,
      deptName: "Front Office",
      subgroupName: "Jenis Kamar VHP",
      unitPrice: null,
    };
    const menuTarget: ScheduleVhpTarget = {
      refKey: "pos:3:412",
      targetKind: "pos_menu",
      outletKey: "dragon-beach-club",
      code: "#412",
      name: "Tequila Sunset",
      deptNo: 3,
      deptName: "d'Bar Karaoke & DBC",
      subgroupName: "DBC COCKTAIL",
      unitPrice: 135000,
    };
    const spaTarget: ScheduleVhpTarget = {
      refKey: "pos:14:21",
      targetKind: "pos_menu",
      outletKey: "dspa",
      code: "#21",
      name: "Aquamedic Hydrotherapy",
      deptNo: 14,
      deptName: "d'Spa",
      subgroupName: "TREATMENT",
      unitPrice: 350000,
    };

    const items = [
      makeScheduleItem({ id: "i1", title: "Paket Liburan Keluarga", outletKey: "resort", vhpTargets: [roomTarget] }),
      makeScheduleItem({ id: "i2", title: "Promo Akhir Pekan Pantai", outletKey: "dragon-beach-club", vhpTargets: [menuTarget] }),
      makeScheduleItem({ id: "i3", title: "Program Kesehatan Tamu", outletKey: "dspa", vhpTargets: [spaTarget] }),
    ];

    const search = (q: string) => {
      const f: GanttFilterState = { outlet: "all", status: "all", source: "all", search: q };
      return buildGanttRows(items, new Set(), f).map((r) => r.item.id);
    };

    expect(search("Baduy Suite")).toEqual(["i1"]);
    expect(search("Tequila")).toEqual(["i2"]);
    expect(search("Aquamedic")).toEqual(["i3"]);

    const grouped = buildGroupedGanttRows(items, new Set(), {
      outlet: "all",
      status: "all",
      source: "all",
      search: "Tequila",
    });
    expect(grouped.filter((r) => r.rowType === "item").map((r) => r.id)).toEqual(["i2"]);
  });
});
