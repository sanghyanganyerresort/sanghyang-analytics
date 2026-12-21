import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  aggregateVhpResortDemographics,
  VHP_DEMOGRAPHICS_KIND,
  type VhpResortDemographicsMonthDoc,
} from "@/lib/marketing/resort-demographics";
import type { SocialInsightsApiResponse } from "@/lib/marketing/social-insights";
import { VhpResortDemographicsPanelContent } from "./vhp-resort-demographics-panel";
import { StrategyViewContent } from "./strategy-view";

const SAMPLE_DOCS: VhpResortDemographicsMonthDoc[] = [
  {
    kind: VHP_DEMOGRAPHICS_KIND,
    version: 1,
    month: "2026-12",
    piiMasked: true,
    source: "vhp_cloud_readonly",
    businessDate: "2026-12-21",
    updatedAt: "2026-12-21T03:00:00Z",
    days: {
      "2026-12-10": {
        date: "2026-12-10",
        guests: 40,
        room_stays: 46,
        gender: { female: 18, male: 22, unknown: 0, corrected_from_title: 4 },
        ages: { "13-17": 0, "18-24": 6, "25-34": 15, "35-44": 12, "45-54": 5, "55-64": 2, "65+": 0 },
        age_known: 40,
        age_unknown: 0,
        cities: { Serang: 12, Tangerang: 10, Jakarta: 8, Cilegon: 6, Bekasi: 4 },
        city_known: 40,
        city_unknown: 0,
        provinces: { Banten: 28, "DKI Jakarta": 8, "Jawa Barat": 4 },
        province_known: 40,
        province_unknown: 0,
        nationalities: { Indonesia: 38, China: 2 },
        nationality_known: 40,
        nationality_unknown: 0,
      },
    },
  },
];

const SAMPLE_SOCIAL: SocialInsightsApiResponse = {
  success: true,
  outlet: "resort",
  startDate: "2026-12-01",
  endDate: "2026-12-21",
  instagram: {
    connectedAccounts: ["sanghyangresort"],
    missingOutletAccounts: [],
    funnel: {
      views: null,
      reach: null,
      profileViews: null,
      websiteClicks: null,
      contactButtonTaps: null,
      contactButtonBreakdown: {},
      accountsEngaged: null,
      totalInteractions: null,
      newFollows: null,
      unfollows: null,
      netFollows: null,
      avgWatchTimeSeconds: null,
      reelsWatchSamples: 0,
      windowChunked: false,
    },
    demographics: {
      followers: {
        hasData: true,
        totalSample: 8000,
        cities: [
          { label: "Jakarta, Jakarta", count: 2400, pct: 30 },
          { label: "Tangerang, Banten", count: 1600, pct: 20 },
          { label: "Serang, Banten", count: 1200, pct: 15 },
          { label: "Bandung, West Java", count: 800, pct: 10 },
          { label: "Bekasi, West Java", count: 800, pct: 10 },
        ],
        ages: [
          { label: "18-24", count: 1200, pct: 15 },
          { label: "25-34", count: 3200, pct: 40 },
          { label: "35-44", count: 2400, pct: 30 },
          { label: "45-54", count: 800, pct: 10 },
          { label: "55-64", count: 400, pct: 5 },
        ],
        genders: { femalePct: 50, malePct: 50, otherPct: null, femaleCount: 4000, maleCount: 4000, otherCount: 0 },
        problem: null,
      },
      reached: {
        hasData: false,
        totalSample: 0,
        cities: [],
        ages: [],
        genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 },
        problem: null,
      },
      engaged: {
        hasData: false,
        totalSample: 0,
        cities: [],
        ages: [],
        genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 },
        problem: null,
      },
    },
    problem: null,
  },
  tiktok: {
    studioExports: [],
  },
  websiteJourney: { available: false, data: null, error: null },
  postEnrichments: {},
  preferences: {
    basedOnPostsCount: 0,
    scopeLabel: "Kamar & Resort",
    bestFormat: null,
    formatRanking: [],
    topTopics: [],
    bestTimeSlot: null,
    topCommentTriggers: [],
  },
};

describe("VhpResortDemographicsPanelContent & integrasi Strategy > Kamar & Resort", () => {
  it("merender perbandingan demografi VHP vs Media Sosial lengkap tanpa rupiah, tanpa PII, dan tanpa nama mesin AI", () => {
    const vhp = aggregateVhpResortDemographics(SAMPLE_DOCS, "2026-12-01", "2026-12-21");
    const html = renderToStaticMarkup(
      createElement(VhpResortDemographicsPanelContent, {
        startDate: "2026-12-01",
        endDate: "2026-12-21",
        isCustomRange: true,
        vhpDemographics: vhp,
        socialInsights: SAMPLE_SOCIAL,
        selectedCohort: "ig_followers",
        onSelectCohort: () => {},
        readOnly: false,
        onPickVhpTopic: () => {},
      }),
    );

    expect(html).toContain("Demografi Tamu Menginap (VHP)");
    expect(html).toContain("40 tamu unik");
    expect(html).toContain("46 kamar");
    expect(html).toContain("Sesuai dengan tamu menginap");
    expect(html).toContain("25-34 thn");
    expect(html).toContain("35-44 thn");
    expect(html).toContain("Serang");
    expect(html).toContain("Tangerang");
    expect(html).toContain("Banten");
    expect(html).toContain("Indonesia");
    expect(html).toContain("China");
    expect(html).toContain("4 profil tamu dengan sapaan Mrs./Ms.");
    expect(html).toContain("Buat konten target tamu ini");
    expect(html).toContain("/marketing?bagian=media-sosial&amp;lihat=resort&amp;startDate=2026-12-01&amp;endDate=2026-12-21");
    // Format tanggal DD/MM/YYYY
    expect(html).toContain("10/12/2026");
    // Nol kebocoran rupiah & nol nama model AI
    expect(html).not.toMatch(/\bRp\s?\d/i);
    expect(html).not.toMatch(/\b(?:gemini|openai|gpt|claude|anthropic)\b/i);
  });

  it("menyembunyikan tombol Buat konten pada akun baca-saja (gm) sambil mempertahankan seluruh grafik & pembanding", () => {
    const vhp = aggregateVhpResortDemographics(SAMPLE_DOCS, "2026-12-01", "2026-12-21");
    const html = renderToStaticMarkup(
      createElement(VhpResortDemographicsPanelContent, {
        startDate: "2026-12-01",
        endDate: "2026-12-21",
        vhpDemographics: vhp,
        socialInsights: SAMPLE_SOCIAL,
        selectedCohort: "ig_followers",
        onSelectCohort: () => {},
        readOnly: true,
        onPickVhpTopic: undefined,
      }),
    );

    expect(html).toContain("Demografi Tamu Menginap (VHP)");
    expect(html).toContain("Evaluasi Kesesuaian Audiens");
    expect(html).not.toContain("Buat konten target tamu ini");
  });

  it("menampilkan pesan kosong jujur beserta rentang tersedia saat periode custom di luar data VHP tersinkron", () => {
    const emptyVhp = aggregateVhpResortDemographics(SAMPLE_DOCS, "2026-08-01", "2026-08-31");
    const html = renderToStaticMarkup(
      createElement(VhpResortDemographicsPanelContent, {
        startDate: "2026-08-01",
        endDate: "2026-08-31",
        vhpDemographics: emptyVhp,
        socialInsights: SAMPLE_SOCIAL,
        selectedCohort: "ig_followers",
        onSelectCohort: () => {},
      }),
    );

    expect(html).toContain("Belum ada data demografi tamu VHP");
    expect(html).toContain("10/12/2026");
  });

  it("hanya tampil di Strategy > Kamar & Resort, tidak bocor ke outlet lain", () => {
    const vhp = aggregateVhpResortDemographics(SAMPLE_DOCS, "2026-12-01", "2026-12-21");
    const baseProps = {
      startDate: "2026-12-01",
      endDate: "2026-12-21",
      isCustomRange: true,
      summary: null,
      loading: false,
      error: null,
      resortDemographics: vhp,
      onSelectOutlet: () => {},
      selectedSeedId: null,
      promoTitle: "",
      promoCategory: "Promo Sanghyang",
      promoAngle: "",
      competitorContextId: "",
      preferredFormat: "reels" as const,
      generating: false,
      draftError: null,
      draftModal: null,
      draftTab: "reels" as const,
      copiedId: null,
      onPickSeed: () => {},
      onClearSeed: () => {},
      onChangePromoTitle: () => {},
      onChangePromoAngle: () => {},
      onChangeCompetitorContextId: () => {},
      onChangePreferredFormat: () => {},
      onSubmitGenerate: () => {},
      onCloseModal: () => {},
      onChangeDraftTab: () => {},
      onCopyText: () => {},
    };

    const resortHtml = renderToStaticMarkup(
      createElement(StrategyViewContent, {
        ...baseProps,
        selectedOutlet: "resort",
        outletLabel: "Kamar & Resort",
      }),
    );
    expect(resortHtml).toContain("Demografi Tamu Menginap (VHP)");

    const grillHtml = renderToStaticMarkup(
      createElement(StrategyViewContent, {
        ...baseProps,
        selectedOutlet: "sunset-grill",
        outletLabel: "Sunset Grill",
      }),
    );
    expect(grillHtml).not.toContain("Demografi Tamu Menginap (VHP)");
  });

  it("menangani TikTok Studio (55+, otherPct > 0, wilayah negara, periode DD/MM/YYYY beda rentang) dan label jujur kota di luar Top 10", () => {
    const vhp = aggregateVhpResortDemographics(SAMPLE_DOCS, "2026-12-01", "2026-12-21");
    const tiktokSocial: SocialInsightsApiResponse = {
      ...SAMPLE_SOCIAL,
      instagram: {
        ...SAMPLE_SOCIAL.instagram,
        problem: "Token Meta sedang diperbarui",
      },
      tiktok: {
        studioExports: [
          {
            kind: "tiktok_studio_export",
            version: 1,
            handle: "sanghyangsparesort",
            outletKey: "resort",
            uploadedAt: "2026-12-10T00:00:00Z",
            fileName: "Followers.csv",
            periodLabel: "2026-10-01 s.d. 2026-10-31",
            overview: {
              videoViews: null,
              profileViews: null,
              likes: null,
              comments: null,
              shares: null,
              linkClicks: null,
              newFollowers: null,
              unfollows: null,
              netFollowers: null,
              avgWatchTimeSeconds: null,
            },
            demographics: {
              hasData: true,
              totalSample: 100,
              cities: [
                { label: "Indonesia", count: 96, pct: 96 },
                { label: "Malaysia", count: 4, pct: 4 },
              ],
              ages: [
                { label: "18-24", count: 15, pct: 15 },
                { label: "25-34", count: 40, pct: 40 },
                { label: "35-44", count: 30, pct: 30 },
                { label: "45-54", count: 10, pct: 10 },
                { label: "55+", count: 5, pct: 5 },
              ],
              genders: { femalePct: 40, malePct: 40, otherPct: 20, femaleCount: 40, maleCount: 40, otherCount: 20 },
              problem: null,
            },
          },
        ],
      },
    };

    const htmlTt = renderToStaticMarkup(
      createElement(VhpResortDemographicsPanelContent, {
        startDate: "2026-12-01",
        endDate: "2026-12-21",
        isCustomRange: true,
        vhpDemographics: vhp,
        socialInsights: tiktokSocial,
        selectedCohort: "tiktok_studio",
        onSelectCohort: () => {},
      }),
    );

    // Periode TikTok diformat DD/MM/YYYY + peringatan beda periode filter VHP aktif
    expect(htmlTt).toContain("01/10/2026");
    expect(htmlTt).toContain("31/10/2026");
    expect(htmlTt).not.toContain("2026-10-01");
    expect(htmlTt).toContain("berbeda dari filter tanggal VHP aktif");
    // Bucket 55+ tampil & catatan normalisasi Lainnya 20% tampil
    expect(htmlTt).toContain("55+ thn");
    expect(htmlTt).toContain("20%");
    // Wilayah tingkat negara tidak masuk daftar baris kota maupun dinilai 0/5 kota palsu
    expect(htmlTt).toContain("sebaran tingkat negara");
    const citySectionTt = htmlTt.slice(
      htmlTt.indexOf("Kota Asal:"),
      htmlTt.indexOf("Provinsi &amp; Kewarganegaraan"),
    );
    const cityListTt = citySectionTt.slice(citySectionTt.indexOf("<ul"));
    expect(cityListTt).not.toContain("Indonesia");
    expect(cityListTt).not.toContain(">0%</strong>");

    // Saat memilih IG dengan problem aktif -> catatan masalah sumber ditampilkan jujur
    const htmlIgProblem = renderToStaticMarkup(
      createElement(VhpResortDemographicsPanelContent, {
        startDate: "2026-12-01",
        endDate: "2026-12-21",
        vhpDemographics: vhp,
        socialInsights: tiktokSocial,
        selectedCohort: "ig_followers",
        onSelectCohort: () => {},
      }),
    );
    expect(htmlIgProblem).toContain("Token Meta sedang diperbarui");
    // Kota dari sosmed (Bandung) yang tidak ada di VHP Top tidak ditulis palsu "0%"
    const citySectionIg = htmlIgProblem.slice(
      htmlIgProblem.indexOf("Kota Asal:"),
      htmlIgProblem.indexOf("Provinsi &amp; Kewarganegaraan"),
    );
    expect(citySectionIg).toContain("Bandung");
    expect(citySectionIg).toContain("Tidak tercatat");
    expect(citySectionIg).not.toContain(">0%</strong>");
  });
});
