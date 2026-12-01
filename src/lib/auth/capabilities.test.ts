import { describe, expect, it } from "vitest";
import {
  RESTRICTED_MARKETING_TAB_KEYS,
  canAccessRestrictedMarketing,
  canViewForecast,
  getUserCapabilities,
  isRestrictedMarketingQuery,
  isRestrictedMarketingTabKey,
  normalizeCapabilityUsername,
} from "./capabilities";

describe("capabilities: kontrol akses terpusat berbasis username (hanya farras)", () => {
  it("menormalisasi username dan email akun aplikasi tanpa menerima domain eksternal", () => {
    expect(normalizeCapabilityUsername("farras")).toBe("farras");
    expect(normalizeCapabilityUsername("  Farras ")).toBe("farras");
    expect(normalizeCapabilityUsername("farras@sanghyang-analytics.local")).toBe("farras");
    expect(normalizeCapabilityUsername("FARRAS@SANGHYANG-ANALYTICS.LOCAL")).toBe("farras");
    expect(normalizeCapabilityUsername("demon@gmail.com")).toBe("demon");
    expect(normalizeCapabilityUsername("farras@gmail.com")).toBe("farras@gmail.com");
    expect(normalizeCapabilityUsername("")).toBe("");
    expect(normalizeCapabilityUsername(null)).toBe("");
    expect(normalizeCapabilityUsername(undefined)).toBe("");
  });

  it("hanya membuka Marketing penuh dan Forecast untuk username farras", () => {
    for (const allowed of ["farras", "  Farras ", "farras@sanghyang-analytics.local", "FARRAS@SANGHYANG-ANALYTICS.LOCAL"]) {
      const caps = getUserCapabilities(allowed);
      expect(caps, allowed).toEqual({
        username: "farras",
        canAccessRestrictedMarketing: true,
        canViewForecast: true,
      });
      expect(canAccessRestrictedMarketing(allowed), allowed).toBe(true);
      expect(canViewForecast(allowed), allowed).toBe(true);
    }
  });

  it("menutup akses fitur terbatas untuk demon, awi, trian, fadil, email luar, dan sesi kosong (fail-closed)", () => {
    const deniedInputs = [
      "fadil",
      "fadil@sanghyang-analytics.local",
      "demon",
      "demon@gmail.com",
      "awi",
      "awi@sanghyang-analytics.local",
      "trian",
      "trian@sanghyang-analytics.local",
      "farras@gmail.com",
      "farras@evil.com",
      "farras2",
      "",
      "   ",
      null,
      undefined,
    ];

    for (const user of deniedInputs) {
      const caps = getUserCapabilities(user);
      expect(caps.canAccessRestrictedMarketing, String(user)).toBe(false);
      expect(caps.canViewForecast, String(user)).toBe(false);
      expect(canAccessRestrictedMarketing(user), String(user)).toBe(false);
      expect(canViewForecast(user), String(user)).toBe(false);
    }
  });

  it("mengidentifikasi tepat 4 kunci tab Marketing terbatas", () => {
    expect([...RESTRICTED_MARKETING_TAB_KEYS].sort()).toEqual([
      "iklan",
      "insight:berita",
      "insight:kompetitor",
      "strategy",
    ]);

    expect(isRestrictedMarketingTabKey("insight:kompetitor")).toBe(true);
    expect(isRestrictedMarketingTabKey("insight:berita")).toBe(true);
    expect(isRestrictedMarketingTabKey("iklan")).toBe(true);
    expect(isRestrictedMarketingTabKey("strategy")).toBe(true);

    expect(isRestrictedMarketingTabKey("insight:ringkasan")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:kata-tamu")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:harga")).toBe(false);
    expect(isRestrictedMarketingTabKey("insight:promo")).toBe(false);
    expect(isRestrictedMarketingTabKey("media-sosial")).toBe(false);
  });

  it("mendeteksi seluruh pola query URL Marketing terbatas termasuk ?tab=*, ?lihat=*, dan tautan lama", () => {
    const restrictedQueries = [
      { tab: "kompetitor" },
      { tab: "berita" },
      { tab: "iklan" },
      { tab: "strategy" },
      { tab: "langkah" },
      { bagian: "insight-pasar", lihat: "kompetitor" },
      { bagian: "insight-pasar", lihat: "berita" },
      { bagian: "insight-pasar", lihat: "langkah" },
      { lihat: "kompetitor" },
      { lihat: "berita" },
      { bagian: "iklan" },
      { bagian: "iklan", lihat: "google" },
      { bagian: "iklan", lihat: "tiktok" },
      { bagian: "google" },
      { bagian: "tiktok" },
      { bagian: "meta" },
      { bagian: "strategy" },
      { bagian: "strategy", outlet: "resort" },
      { bagian: "insight-pasar", lihat: "ringkasan", tab: "kompetitor" },
      { bagian: "media-sosial", tab: "berita" },
      { bagian: "media-sosial", tab: "iklan" },
      { bagian: "media-sosial", tab: "strategy" },
    ];

    for (const q of restrictedQueries) {
      expect(isRestrictedMarketingQuery(q), JSON.stringify(q)).toBe(true);
    }

    const allowedQueries = [
      {},
      { bagian: "insight-pasar" },
      { bagian: "insight-pasar", lihat: "ringkasan" },
      { bagian: "insight-pasar", lihat: "kata-tamu" },
      { bagian: "insight-pasar", lihat: "harga" },
      { bagian: "insight-pasar", lihat: "promo" },
      { bagian: "insight-pasar", lihat: "sosmed", outlet: "resort" },
      { bagian: "media-sosial" },
      { bagian: "media-sosial", lihat: "resort", tab: "akun" },
      { bagian: "media-sosial", lihat: "resort", tab: "kompetitor" },
      { bagian: "sosmed" },
    ];

    for (const q of allowedQueries) {
      expect(isRestrictedMarketingQuery(q), JSON.stringify(q)).toBe(false);
    }
  });
});
