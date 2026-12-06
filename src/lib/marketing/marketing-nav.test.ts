import { describe, expect, it } from "vitest";
import { buildMarketingFilterParams } from "@/components/marketing/marketing-filter-bar";
import { canAccessRestrictedMarketing, isReadOnlyUser } from "@/lib/auth/capabilities";
import {
  activeUnifiedMarketingTabKey,
  buildUnifiedMarketingTabs,
  legacyMarketingHref,
  restrictedMarketingFallbackHref,
} from "./marketing-nav";

describe("legacyMarketingHref: tautan lama tab Marketing yang dilebur", () => {
  it("mengalihkan bagian=sosmed dengan lihat apa pun ke tab Media Sosial, outlet bawaan", () => {
    for (const lihat of [undefined, "feed", "audit", "akun", "tidak-dikenal"]) {
      expect(legacyMarketingHref({ bagian: "sosmed", lihat }), String(lihat)).toBe("/marketing?bagian=media-sosial");
    }
  });

  it("membawa periode yang sah dan membuang periode yang rusak atau terbalik", () => {
    expect(legacyMarketingHref({ bagian: "sosmed", lihat: "audit", startDate: "2026-11-01", endDate: "2026-11-24" })).toBe(
      "/marketing?bagian=media-sosial&startDate=2026-11-01&endDate=2026-11-24",
    );
    expect(legacyMarketingHref({ bagian: "sosmed", startDate: "2026-11-24", endDate: "2026-11-01" })).toBe("/marketing?bagian=media-sosial");
    expect(legacyMarketingHref({ bagian: "sosmed", startDate: "kemarin", endDate: "2026-11-01" })).toBe("/marketing?bagian=media-sosial");
    expect(legacyMarketingHref({ bagian: ["sosmed", "google"] })).toBe("/marketing?bagian=media-sosial");
  });

  it("mengalihkan bagian=meta lama ke tab Iklan (TikTok Ads), membawa periode yang sah", () => {
    expect(legacyMarketingHref({ bagian: "meta" })).toBe("/marketing?bagian=iklan&lihat=tiktok");
    expect(legacyMarketingHref({ bagian: "meta", startDate: "2026-11-01", endDate: "2026-11-30" })).toBe(
      "/marketing?bagian=iklan&lihat=tiktok&startDate=2026-11-01&endDate=2026-11-30",
    );
  });

  it("mengalihkan bagian=insight-pasar&lihat=sosmed ke Media Sosial sub-tab Kompetitor sambil menjaga outlet dan periode", () => {
    expect(legacyMarketingHref({ bagian: "insight-pasar", lihat: "sosmed", outlet: "resort" })).toBe(
      "/marketing?bagian=media-sosial&lihat=resort&tab=kompetitor",
    );
    expect(
      legacyMarketingHref({
        bagian: "insight-pasar",
        lihat: "sosmed",
        outlet: "sunset-grill",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      }),
    ).toBe("/marketing?bagian=media-sosial&lihat=sunset-grill&tab=kompetitor&startDate=2026-11-01&endDate=2026-11-30");
    expect(legacyMarketingHref({ bagian: "insight-pasar", lihat: "sosmed" })).toBe(
      "/marketing?bagian=media-sosial&tab=kompetitor",
    );
    expect(legacyMarketingHref({ bagian: "insight-pasar", lihat: "sosmed", outlet: "tidak-valid" })).toBe(
      "/marketing?bagian=media-sosial&tab=kompetitor",
    );
  });

  it("tidak mengalihkan bagian yang ditangani langsung atau nama bawaan objek", () => {
    for (const bagian of [undefined, "iklan", "google", "tiktok", "insight-pasar", "media-sosial", "strategy", "constructor", "__proto__"]) {
      expect(legacyMarketingHref({ bagian }), String(bagian)).toBeNull();
    }
    expect(legacyMarketingHref({ bagian: "insight-pasar", lihat: "berita", outlet: "resort" })).toBeNull();
    expect(legacyMarketingHref({ bagian: "insight-pasar", lihat: "langkah", outlet: "resort" })).toBeNull();
  });
});

describe("buildUnifiedMarketingTabs: 9 tab Marketing terpadu ala Pluang", () => {
  it("menyatukan seluruh 9 tab Marketing utama dalam satu daftar rapi tanpa Sosmed Kompetitor terpisah", () => {
    const tabs = buildUnifiedMarketingTabs({
      outlet: "resort",
      isCustomRange: true,
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });

    expect(tabs.map((t) => t.key)).toEqual([
      "insight:ringkasan",
      "insight:kata-tamu",
      "insight:kompetitor",
      "insight:harga",
      "insight:promo",
      "insight:berita",
      "media-sosial",
      "iklan",
      "strategy",
    ]);

    expect(tabs.map((t) => t.label)).toEqual([
      "Ringkasan",
      "Kata Tamu",
      "Kompetitor",
      "Harga",
      "Promo & Event",
      "Berita",
      "Media Sosial",
      "Iklan",
      "Strategy",
    ]);

    expect(tabs.find((t) => t.key === "insight:berita")?.href).toBe(
      "/marketing?bagian=insight-pasar&lihat=berita&outlet=resort&startDate=2026-11-01&endDate=2026-11-30",
    );
    expect(tabs.find((t) => t.key === "media-sosial")?.href).toBe(
      "/marketing?bagian=media-sosial&lihat=resort&startDate=2026-11-01&endDate=2026-11-30",
    );
    expect(tabs.find((t) => t.key === "iklan")?.href).toBe(
      "/marketing?bagian=iklan&lihat=google&startDate=2026-11-01&endDate=2026-11-30",
    );
    expect(tabs.find((t) => t.key === "strategy")?.href).toBe(
      "/marketing?bagian=strategy&outlet=resort&startDate=2026-11-01&endDate=2026-11-30",
    );
  });

  it("memetakan kunci tab aktif termasuk alias langkah, sosmed, google, dan tiktok", () => {
    expect(activeUnifiedMarketingTabKey("insight-pasar", "berita")).toBe("insight:berita");
    expect(activeUnifiedMarketingTabKey("insight-pasar", "langkah")).toBe("insight:berita");
    expect(activeUnifiedMarketingTabKey("insight-pasar", "sosmed")).toBe("media-sosial");
    expect(activeUnifiedMarketingTabKey("media-sosial")).toBe("media-sosial");
    expect(activeUnifiedMarketingTabKey("iklan")).toBe("iklan");
    expect(activeUnifiedMarketingTabKey("google")).toBe("iklan");
    expect(activeUnifiedMarketingTabKey("tiktok")).toBe("iklan");
    expect(activeUnifiedMarketingTabKey("strategy")).toBe("strategy");
  });

  it("buildMarketingFilterParams mendukung iklan (lihat=google|tiktok) dan tab untuk media-sosial", () => {
    expect(
      buildMarketingFilterParams({
        section: "iklan",
        view: "tiktok",
        outlet: "resort",
        range: { startDate: "2026-11-01", endDate: "2026-11-30" },
      }).toString(),
    ).toBe("bagian=iklan&lihat=tiktok&startDate=2026-11-01&endDate=2026-11-30");

    expect(
      buildMarketingFilterParams({
        section: "media-sosial",
        view: "resort",
        tab: "kompetitor",
        range: { startDate: "2026-11-01", endDate: "2026-11-30" },
      }).toString(),
    ).toBe("bagian=media-sosial&lihat=resort&tab=kompetitor&startDate=2026-11-01&endDate=2026-11-30");

    expect(
      buildMarketingFilterParams({
        section: "strategy",
        view: "radar",
        outlet: "sunset-grill",
        tab: "kompetitor",
        range: null,
      }).toString(),
    ).toBe("bagian=strategy&outlet=sunset-grill");
  });

  it("menghapus bersih tab Kompetitor, Berita, Iklan, dan Strategy saat allowRestrictedTabs=false", () => {
    const tabs = buildUnifiedMarketingTabs({
      outlet: "resort",
      isCustomRange: true,
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      allowRestrictedTabs: false,
    });

    expect(tabs.map((t) => t.key)).toEqual([
      "insight:ringkasan",
      "insight:kata-tamu",
      "insight:harga",
      "insight:promo",
      "media-sosial",
    ]);
    expect(tabs.map((t) => t.label)).toEqual([
      "Ringkasan",
      "Kata Tamu",
      "Harga",
      "Promo & Event",
      "Media Sosial",
    ]);
  });

  it("restrictedMarketingFallbackHref mengalihkan URL tab terbatas ke ringkasan dengan outlet & periode sah untuk non-farras", () => {
    expect(restrictedMarketingFallbackHref({ tab: "kompetitor" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );
    expect(restrictedMarketingFallbackHref({ tab: "berita" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );
    expect(restrictedMarketingFallbackHref({ tab: "iklan" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );
    expect(restrictedMarketingFallbackHref({ tab: "strategy" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );
    expect(
      restrictedMarketingFallbackHref(
        {
          bagian: "iklan",
          lihat: "tiktok",
          outlet: "sunset-grill",
          startDate: "2026-11-01",
          endDate: "2026-11-30",
        },
        false,
      ),
    ).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan&outlet=sunset-grill&startDate=2026-11-01&endDate=2026-11-30",
    );
    expect(restrictedMarketingFallbackHref({ bagian: "meta" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );
    expect(restrictedMarketingFallbackHref({ bagian: "insight-pasar", lihat: "langkah" }, false)).toBe(
      "/marketing?bagian=insight-pasar&lihat=ringkasan",
    );

    // Tab yang diizinkan tetap null (tidak dialihkan)
    expect(restrictedMarketingFallbackHref({ bagian: "insight-pasar", lihat: "harga" }, false)).toBeNull();
    expect(restrictedMarketingFallbackHref({ bagian: "media-sosial", tab: "kompetitor" }, false)).toBeNull();

    // Pengguna farras (allowRestrictedTabs=true) tidak pernah dialihkan
    expect(restrictedMarketingFallbackHref({ bagian: "iklan", lihat: "tiktok" }, true)).toBeNull();
    expect(restrictedMarketingFallbackHref({ tab: "strategy" }, true)).toBeNull();
  });

  it("akun baca-saja gm dan owner mendapatkan seluruh 9 tab Marketing (termasuk Kompetitor, Berita, Iklan, Strategy) tanpa pengalihan", () => {
    for (const username of ["gm", "owner"]) {
      expect(isReadOnlyUser(username), username).toBe(true);
      const allowRestrictedTabs = canAccessRestrictedMarketing(username);
      expect(allowRestrictedTabs, username).toBe(true);

      const tabs = buildUnifiedMarketingTabs({
        outlet: "resort",
        isCustomRange: true,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        allowRestrictedTabs,
      });

      expect(tabs.map((t) => t.key), username).toEqual([
        "insight:ringkasan",
        "insight:kata-tamu",
        "insight:kompetitor",
        "insight:harga",
        "insight:promo",
        "insight:berita",
        "media-sosial",
        "iklan",
        "strategy",
      ]);
      expect(tabs.map((t) => t.label), username).toEqual([
        "Ringkasan",
        "Kata Tamu",
        "Kompetitor",
        "Harga",
        "Promo & Event",
        "Berita",
        "Media Sosial",
        "Iklan",
        "Strategy",
      ]);

      expect(
        restrictedMarketingFallbackHref({ bagian: "insight-pasar", lihat: "kompetitor" }, allowRestrictedTabs),
        username,
      ).toBeNull();
      expect(
        restrictedMarketingFallbackHref({ bagian: "insight-pasar", lihat: "berita" }, allowRestrictedTabs),
        username,
      ).toBeNull();
      expect(
        restrictedMarketingFallbackHref({ bagian: "iklan", lihat: "tiktok" }, allowRestrictedTabs),
        username,
      ).toBeNull();
      expect(
        restrictedMarketingFallbackHref({ bagian: "strategy", outlet: "resort" }, allowRestrictedTabs),
        username,
      ).toBeNull();
    }
  });
});
