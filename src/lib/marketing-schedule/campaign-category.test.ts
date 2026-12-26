import { describe, expect, it } from "vitest";
import { PROMOTION_TYPES } from "@/lib/market/promo-type";
import {
  ALL_CAMPAIGN_CATEGORIES,
  CAMPAIGN_CATEGORY_INFO,
  EVENT_CAMPAIGN_CATEGORIES,
  PROMO_CAMPAIGN_CATEGORIES,
  campaignCategoriesForKind,
  campaignCategoryLabel,
  classifyCampaignCategory,
  isCampaignCategory,
  resolveCampaignGroupKind,
} from "./campaign-category";

describe("campaign-category: kategori kanonis promo & event serta klasifikasi deterministik", () => {
  it("menyelaraskan 9 kategori Promo 1-ke-1 dengan promo-type.ts dan 7 kategori Event (total 16 kode unik)", () => {
    expect(PROMO_CAMPAIGN_CATEGORIES).toHaveLength(9);
    expect([...PROMO_CAMPAIGN_CATEGORIES].sort()).toEqual([...PROMOTION_TYPES].sort());

    expect(EVENT_CAMPAIGN_CATEGORIES).toEqual([
      "acara_live_music",
      "wellness_relaksasi",
      "postingan_sosmed_tayang",
      "product_education",
      "fnb_kuliner",
      "keluarga_anak",
      "acara_terjadwal",
    ]);

    expect(ALL_CAMPAIGN_CATEGORIES).toHaveLength(16);
    expect(new Set(ALL_CAMPAIGN_CATEGORIES).size).toBe(16);

    for (const key of ALL_CAMPAIGN_CATEGORIES) {
      expect(isCampaignCategory(key)).toBe(true);
      expect(CAMPAIGN_CATEGORY_INFO[key].label.length).toBeGreaterThan(0);
      expect(campaignCategoryLabel(key)).toBe(CAMPAIGN_CATEGORY_INFO[key].label);
      expect(CAMPAIGN_CATEGORY_INFO[key].label).not.toContain("—");
    }

    expect(isCampaignCategory("")).toBe(false);
    expect(isCampaignCategory("tidak_valid")).toBe(false);
    expect(campaignCategoryLabel("")).toBe("Belum Dikategorikan");
    expect(campaignCategoryLabel(null)).toBe("Belum Dikategorikan");

    expect(campaignCategoriesForKind("promo")).toEqual(PROMO_CAMPAIGN_CATEGORIES);
    expect(campaignCategoriesForKind("event")).toEqual(EVENT_CAMPAIGN_CATEGORIES);

    expect(resolveCampaignGroupKind("event")).toBe("event");
    expect(resolveCampaignGroupKind("promo")).toBe("promo");
    expect(resolveCampaignGroupKind("program")).toBe("promo");
    expect(resolveCampaignGroupKind("task")).toBe("promo");
    expect(resolveCampaignGroupKind("milestone")).toBe("promo");
  });

  it("mempertahankan campaignCategory manual valid yang sesuai jenis, dan mengklasifikasi ulang bila tidak sesuai jenis", () => {
    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        campaignCategory: "kontes_hadiah",
        title: "Paket Menginap Biasa",
      }),
    ).toBe("kontes_hadiah");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        campaignCategory: "product_education",
        title: "Live Music Sunset",
      }),
    ).toBe("product_education");

    // Promo category disimpan di itemKind "event" -> wajib diklasifikasi ulang ke kategori event
    expect(
      classifyCampaignCategory({
        itemKind: "event",
        campaignCategory: "potongan_harga",
        title: "Live Music Acoustic Night",
      }),
    ).toBe("acara_live_music");

    // Event category disimpan di itemKind "promo" -> wajib diklasifikasi ulang ke kategori promo
    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        campaignCategory: "acara_live_music",
        title: "Diskon 25% Kamar Deluxe",
      }),
    ).toBe("potongan_harga");
  });

  it("mengklasifikasikan Promo dari promotionType DB terlebih dahulu lalu kata kunci sesuai prioritas PROMOTION_TYPE_INFO", () => {
    // promotionType DB menang di atas kata kunci
    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        promotionType: "kerja_sama_mitra",
        title: "Diskon 20% Sunset Grill",
      }),
    ).toBe("kerja_sama_mitra");

    // Prioritas kata kunci Promo
    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Diskon 20% Kartu Kredit BCA",
      }),
    ).toBe("kerja_sama_mitra");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Program Member Loyalty Poin Menginap",
      }),
    ).toBe("program_member");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Giveaway Voucher Staycation Berhadiah",
      }),
    ).toBe("kontes_hadiah");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Early Bird Diskon 30% Kamar",
      }),
    ).toBe("potongan_harga");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Flash Sale 11.11 Potongan Harga",
      }),
    ).toBe("potongan_harga");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Disc. Kamar Deluxe Minggu Ini",
      }),
    ).toBe("potongan_harga");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Beli 1 Gratis 1 Cocktail Sunset Grill",
      }),
    ).toBe("bonus_tambahan");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Staycation + Dinner Romantis",
      }),
    ).toBe("paket_bundling");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Paket Bundling Staycation + Dinner",
      }),
    ).toBe("paket_bundling");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Happy Hour Twin Pack D'Bar",
      }),
    ).toBe("paket_bundling");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Kamar Deluxe Mulai Rp 850.000",
        description: "Harga belum termasuk 21% tax & service",
      }),
    ).toBe("harga_spesial");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Weekday Escape Start IDR 950.000",
      }),
    ).toBe("harga_spesial");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Steak & Grill Mulai 450K",
      }),
    ).toBe("harga_spesial");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Sunset Drink Mulai 95K",
      }),
    ).toBe("harga_spesial");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Menu Baru Lobster Bakar Anyer",
      }),
    ).toBe("produk_baru");

    expect(
      classifyCampaignCategory({
        itemKind: "promo",
        title: "Seaside Candlelight Dinner",
        description: "Suasana makan malam romantis tepi pantai dengan bahan 100% halal dan dana acara tertata rapi",
      }),
    ).toBe("brand_awareness");
  });

  it("mengklasifikasikan Event dari rawCategory DB lalu kata kunci deterministik dan fallback sosmed vs terjadwal", () => {
    expect(
      classifyCampaignCategory({
        itemKind: "event",
        rawCategory: "Wellness & Relaksasi",
        title: "Sesi Pagi Tepi Pantai",
      }),
    ).toBe("wellness_relaksasi");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        rawCategory: "Edukasi Produk",
        title: "Kenali Fasilitas Kami",
      }),
    ).toBe("product_education");

    // rawCategory "Postingan Sosmed Tayang" tidak boleh menutupi sinyal spesifik judul (mis. DJ / Live Music)
    expect(
      classifyCampaignCategory({
        itemKind: "event",
        rawCategory: "Postingan Sosmed Tayang",
        title: "Friday Night Live Music & DJ Party at DBC",
        sourcePlatform: "instagram",
      }),
    ).toBe("acara_live_music");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Sunrise Yoga & Hot Spring Aquamedic",
      }),
    ).toBe("wellness_relaksasi");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Cooking Class & Behind The Scenes D'Bistro",
      }),
    ).toBe("product_education");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Lomba Mewarnai Kids Club Akhir Pekan",
      }),
    ).toBe("keluarga_anak");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Sunday Brunch & Seafood BBQ Buffet",
      }),
    ).toBe("fnb_kuliner");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Sunset Vibes di Dermaga Sanghyang",
        sourcePlatform: "instagram",
        channel: "Instagram",
      }),
    ).toBe("postingan_sosmed_tayang");

    expect(
      classifyCampaignCategory({
        itemKind: "event",
        title: "Kunjungan Komunitas Otomotif Anyer",
        channel: "On-Site / Banner",
      }),
    ).toBe("acara_terjadwal");
  });
});
