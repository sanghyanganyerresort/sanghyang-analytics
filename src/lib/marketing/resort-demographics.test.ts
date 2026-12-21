import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

import {
  canAccessRestrictedMarketing,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isPathAllowedForUser,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { fullMarketingAccess, marketingMutationAccess } from "@/lib/auth/rbac";
import { createResortDemographicsHandlers } from "@/app/api/marketing/resort-demographics/route";
import { createSocialInsightsHandlers } from "@/app/api/marketing-sosmed/insights/route";
import {
  aggregateVhpResortDemographics,
  compareSocialVsVhpDemographics,
  normalizeComparisonCity,
  VHP_DEMOGRAPHICS_KIND,
  type VhpResortDemographicsMonthDoc,
} from "@/lib/marketing/resort-demographics";
import type { AudienceDemographicView } from "@/lib/marketing/social-insights";
import {
  computeGuestDemographicsHash,
  vhpCloudIngestPayloadSchema,
} from "@/lib/vhp-cloud/schema";
import { assembleGraph } from "@/lib/knowledge-graph/assemble";

function makeSampleMonthDocs(): VhpResortDemographicsMonthDoc[] {
  return [
    {
      kind: VHP_DEMOGRAPHICS_KIND,
      version: 1,
      month: "2026-11",
      piiMasked: true,
      source: "vhp_cloud_readonly",
      businessDate: "2026-12-21",
      updatedAt: "2026-12-21T02:00:00Z",
      days: {
        "2026-11-28": {
          date: "2026-11-28",
          guests: 10,
          room_stays: 12,
          gender: { female: 4, male: 6, unknown: 0, corrected_from_title: 1 },
          ages: { "13-17": 0, "18-24": 1, "25-34": 4, "35-44": 3, "45-54": 2, "55-64": 0, "65+": 0 },
          age_known: 10,
          age_unknown: 0,
          cities: { Serang: 4, Tangerang: 3, Jakarta: 3 },
          city_known: 10,
          city_unknown: 0,
          provinces: { Banten: 7, "DKI Jakarta": 3 },
          province_known: 10,
          province_unknown: 0,
          nationalities: { Indonesia: 10 },
          nationality_known: 10,
          nationality_unknown: 0,
        },
      },
    },
    {
      kind: VHP_DEMOGRAPHICS_KIND,
      version: 1,
      month: "2026-12",
      piiMasked: true,
      source: "vhp_cloud_readonly",
      businessDate: "2026-12-21",
      updatedAt: "2026-12-21T02:10:00Z",
      days: {
        "2026-12-05": {
          date: "2026-12-05",
          guests: 20,
          room_stays: 24,
          gender: { female: 8, male: 12, unknown: 0, corrected_from_title: 2 },
          ages: { "13-17": 0, "18-24": 2, "25-34": 8, "35-44": 6, "45-54": 2, "55-64": 0, "65+": 0 },
          age_known: 18,
          age_unknown: 2,
          cities: { Serang: 6, Cilegon: 4, Tangerang: 4, Jakarta: 3, Bekasi: 2 },
          city_known: 19,
          city_unknown: 1,
          provinces: { Banten: 14, "DKI Jakarta": 3, "Jawa Barat": 2 },
          province_known: 19,
          province_unknown: 1,
          nationalities: { Indonesia: 18, China: 2 },
          nationality_known: 20,
          nationality_unknown: 0,
        },
        "2026-12-15": {
          date: "2026-12-15",
          guests: 10,
          room_stays: 11,
          gender: { female: 5, male: 5, unknown: 0, corrected_from_title: 1 },
          ages: { "13-17": 0, "18-24": 1, "25-34": 3, "35-44": 4, "45-54": 1, "55-64": 1, "65+": 0 },
          age_known: 10,
          age_unknown: 0,
          cities: { Jakarta: 4, Bogor: 3, Serang: 3 },
          city_known: 10,
          city_unknown: 0,
          provinces: { "DKI Jakarta": 4, "Jawa Barat": 3, Banten: 3 },
          province_known: 10,
          province_unknown: 0,
          nationalities: { Indonesia: 9, "Korea Selatan": 1 },
          nationality_known: 10,
          nationality_unknown: 0,
        },
      },
    },
  ];
}

describe("resort-demographics: normalisasi kota & agregasi rentang custom", () => {
  it("menyamakan nama kota Instagram/TikTok dan VHP ke nama kanonis", () => {
    expect(normalizeComparisonCity("Jakarta, Jakarta")).toBe("Jakarta");
    expect(normalizeComparisonCity("South Jakarta, Special Capital Region of Jakarta")).toBe("Jakarta");
    expect(normalizeComparisonCity("South Tangerang, Banten")).toBe("Tangerang Selatan");
    expect(normalizeComparisonCity("Tanggerang Selatan")).toBe("Tangerang Selatan");
    expect(normalizeComparisonCity("Tangerang, Banten")).toBe("Tangerang");
    expect(normalizeComparisonCity("Serang City, Banten")).toBe("Serang");
    expect(normalizeComparisonCity("Cilegon, Banten")).toBe("Cilegon");
    expect(normalizeComparisonCity("Ciegon")).toBe("Cilegon");
    expect(normalizeComparisonCity("Ciputat, Banten")).toBe("Tangerang Selatan");
    expect(normalizeComparisonCity("Anyer, Banten")).toBe("Serang");
    expect(normalizeComparisonCity("Cikarang, West Java")).toBe("Bekasi");
    expect(normalizeComparisonCity("Bekasi, West Java")).toBe("Bekasi");
    expect(normalizeComparisonCity("Bandung, West Java")).toBe("Bandung");
  });

  it("menyaring agregat VHP tepat pada rentang tanggal custom termasuk lintas bulan", () => {
    const docs = makeSampleMonthDocs();

    // Rentang khusus Desember 2026 saja
    const dec = aggregateVhpResortDemographics(docs, "2026-12-01", "2026-12-21");
    expect(dec.hasData).toBe(true);
    expect(dec.totalGuests).toBe(30);
    expect(dec.totalRoomStays).toBe(35);
    expect(dec.daysWithData).toBe(2);
    expect(dec.coveredDateFrom).toBe("2026-12-05");
    expect(dec.coveredDateTo).toBe("2026-12-15");
    expect(dec.availableDataRange).toEqual({ from: "2026-11-28", to: "2026-12-15" });
    expect(dec.genders.femaleCount).toBe(13);
    expect(dec.genders.maleCount).toBe(17);
    expect(dec.genders.correctedFromTitleCount).toBe(3);
    expect(dec.genders.femalePct).toBe(43.3);
    expect(dec.genders.malePct).toBe(56.7);
    expect(dec.domesticPct).toBe(90);
    expect(dec.internationalPct).toBe(10);
    expect(dec.cities[0]).toEqual({ label: "Serang", count: 9, pct: 31 });

    // Rentang sub-minggu (hanya 15 Des)
    const oneDay = aggregateVhpResortDemographics(docs, "2026-12-10", "2026-12-20");
    expect(oneDay.totalGuests).toBe(10);
    expect(oneDay.cities[0]?.label).toBe("Jakarta");

    // Rentang di luar data tersinkron (Zero Mock: hasData=false, availableDataRange jujur)
    const outside = aggregateVhpResortDemographics(docs, "2026-09-01", "2026-09-30");
    expect(outside.hasData).toBe(false);
    expect(outside.totalGuests).toBe(0);
    expect(outside.genders.femalePct).toBeNull();
    expect(outside.availableDataRange).toEqual({ from: "2026-11-28", to: "2026-12-15" });
  });

  it("menghitung skor kesesuaian audiens Media Sosial vs tamu aktual VHP untuk kasus sesuai, berbeda, dan tanpa pembanding", () => {
    const vhp = aggregateVhpResortDemographics(makeSampleMonthDocs(), "2026-12-01", "2026-12-21");

    const alignedSocial: AudienceDemographicView = {
      hasData: true,
      totalSample: 5000,
      cities: [
        { label: "Serang, Banten", count: 1400, pct: 28 },
        { label: "Jakarta, Jakarta", count: 1200, pct: 24 },
        { label: "Tangerang, Banten", count: 900, pct: 18 },
        { label: "Cilegon, Banten", count: 700, pct: 14 },
        { label: "Bekasi, West Java", count: 400, pct: 8 },
      ],
      ages: [
        { label: "18-24", count: 500, pct: 10 },
        { label: "25-34", count: 2000, pct: 40 },
        { label: "35-44", count: 1750, pct: 35 },
        { label: "45-54", count: 550, pct: 11 },
        { label: "55-64", count: 200, pct: 4 },
      ],
      genders: { femalePct: 48, malePct: 52, otherPct: null, femaleCount: 2400, maleCount: 2600, otherCount: 0 },
      problem: null,
    };

    const aligned = compareSocialVsVhpDemographics(vhp, alignedSocial, "Instagram Pengikut");
    expect(aligned.comparable).toBe(true);
    expect(aligned.overallVerdict).toBe("sesuai");
    expect(aligned.overallScorePct).toBeGreaterThanOrEqual(80);
    expect(aligned.age.sameTopBucket).toBe(true);
    expect(aligned.city.top5OverlapCount).toBeGreaterThanOrEqual(4);

    // Kasus audiens media sosial melenceng (didominasi 18-24, wanita 82%, kota luar Banten/Jabodetabek)
    const mismatchedSocial: AudienceDemographicView = {
      hasData: true,
      totalSample: 3000,
      cities: [
        { label: "Surabaya, East Java", count: 1200, pct: 40 },
        { label: "Medan, North Sumatra", count: 900, pct: 30 },
        { label: "Makassar, South Sulawesi", count: 500, pct: 17 },
      ],
      ages: [
        { label: "13-17", count: 600, pct: 20 },
        { label: "18-24", count: 1800, pct: 60 },
        { label: "25-34", count: 450, pct: 15 },
        { label: "35-44", count: 150, pct: 5 },
      ],
      genders: { femalePct: 82, malePct: 18, otherPct: null, femaleCount: 2460, maleCount: 540, otherCount: 0 },
      problem: null,
    };

    const mismatched = compareSocialVsVhpDemographics(vhp, mismatchedSocial, "Instagram Yang Dijangkau");
    expect(mismatched.comparable).toBe(true);
    expect(mismatched.overallVerdict).toBe("belum_sesuai");
    expect(mismatched.age.sameTopBucket).toBe(false);
    expect(mismatched.age.biggestSocialOverIndex?.label).toBe("18-24");
    expect(mismatched.age.biggestVhpUnderServed?.label).toBe("35-44");
    expect(mismatched.city.top5OverlapCount).toBe(0);
    expect(mismatched.recommendedActions.length).toBeGreaterThanOrEqual(2);

    // Kasus tanpa data pembanding media sosial -> tidak mengarang skor (null)
    const noSocial = compareSocialVsVhpDemographics(vhp, null, "TikTok Studio");
    expect(noSocial.comparable).toBe(false);
    expect(noSocial.overallScorePct).toBeNull();
    expect(noSocial.overallVerdict).toBe("belum_dapat_dibandingkan");

    // Kasus TikTok Studio hanya punya kota (gender 0/0 dan usia 0 semua) -> hanya dimensi kota yang dinilai
    const cityOnlyTikTok: AudienceDemographicView = {
      hasData: true,
      totalSample: 100,
      cities: [
        { label: "Serang", count: 50, pct: 50 },
        { label: "Tangerang", count: 50, pct: 50 },
      ],
      ages: [{ label: "25-34", count: 0, pct: 0 }],
      genders: { femalePct: 0, malePct: 0, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 },
      problem: null,
    };
    const cityOnly = compareSocialVsVhpDemographics(vhp, cityOnlyTikTok, "TikTok Studio");
    expect(cityOnly.gender.comparable).toBe(false);
    expect(cityOnly.age.comparable).toBe(false);
    expect(cityOnly.age.rows.every((r) => r.socialPct === null)).toBe(true);
    expect(cityOnly.city.comparable).toBe(true);
    expect(cityOnly.overallScorePct).toBe(40);
  });

  it("menangani kasus batas TikTok Studio: bucket 55+, normalisasi gender saat otherPct > 0, dan wilayah tingkat negara", () => {
    const vhpWithSenior = aggregateVhpResortDemographics(
      [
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
              guests: 100,
              room_stays: 110,
              gender: { female: 50, male: 50, unknown: 0, corrected_from_title: 0 },
              ages: { "13-17": 0, "18-24": 12, "25-34": 35, "35-44": 25, "45-54": 10, "55-64": 12, "65+": 6 },
              age_known: 100,
              age_unknown: 0,
              cities: { Serang: 30, Tangerang: 25, Jakarta: 20, Cilegon: 15, Bekasi: 10 },
              city_known: 100,
              city_unknown: 0,
              provinces: { Banten: 70, "DKI Jakarta": 20, "Jawa Barat": 10 },
              province_known: 100,
              province_unknown: 0,
              nationalities: { Indonesia: 95, Malaysia: 5 },
              nationality_known: 100,
              nationality_unknown: 0,
            },
          },
        },
      ],
      "2026-12-01",
      "2026-12-21",
    );

    const tiktokStudioDemo: AudienceDemographicView = {
      hasData: true,
      totalSample: 100,
      // Top territories tingkat negara (bukan kota!)
      cities: [
        { label: "Indonesia", count: 94, pct: 94 },
        { label: "Malaysia", count: 4, pct: 4 },
        { label: "Singapore", count: 2, pct: 2 },
      ],
      // TikTok menggabungkan 55-64 + 65+ menjadi "55+"
      ages: [
        { label: "18-24", count: 12, pct: 12 },
        { label: "25-34", count: 35, pct: 35 },
        { label: "35-44", count: 25, pct: 25 },
        { label: "45-54", count: 10, pct: 10 },
        { label: "55+", count: 18, pct: 18 },
      ],
      // Porsi "Lainnya" 20% -> rasio F/M dinormalkan ke 50%/50%
      genders: { femalePct: 40, malePct: 40, otherPct: 20, femaleCount: 40, maleCount: 40, otherCount: 20 },
      problem: null,
    };

    const res = compareSocialVsVhpDemographics(vhpWithSenior, tiktokStudioDemo, "TikTok Studio (@sanghyangsparesort)");
    // 1. Bucket 55+ harus digabung dari VHP 55-64 (12%) + 65+ (6%) = 18% -> cocok 100%
    const row55Plus = res.age.rows.find((r) => r.label === "55+");
    expect(row55Plus).toEqual({ label: "55+", vhpPct: 18, vhpCount: 18, socialPct: 18, diffPts: 0 });
    expect(res.age.overlapPct).toBe(100);
    // 2. Gender F/M dinormalkan (40/80 = 50% vs VHP 50%) -> 100% overlap & simpan socialOtherPct=20
    expect(res.gender.socialFemalePct).toBe(50);
    expect(res.gender.socialMalePct).toBe(50);
    expect(res.gender.socialOtherPct).toBe(20);
    expect(res.gender.overlapPct).toBe(100);
    expect(res.gender.femaleDiffPts).toBe(0);
    // 3. Top territories negara TIDAK boleh merusak skor dengan 0/5 kota palsu
    expect(res.city.comparable).toBe(false);
    expect(res.city.countryLevelOnly).toBe(true);
    expect(res.city.status).toBe("belum_dapat_dibandingkan");
    expect(res.city.rows.every((r) => r.socialPct === null)).toBe(true);
    expect(res.overallScorePct).toBe(100);
    expect(res.overallVerdict).toBe("sesuai");
    expect(res.insights.some((i) => i.includes("tingkat negara"))).toBe(true);
  });
});

describe("vhp-cloud schema & Knowledge Graph isolation untuk guest_demographics", () => {
  const baseValidPayload = {
    source: "vhp_cloud_readonly" as const,
    readonly_enforced: true as const,
    period_start: "2026-12-01",
    period_end: "2026-12-21",
    business_date: "2026-12-21",
    streams: {
      occupancy: {
        pii_masked: true as const,
        business_date: "2026-12-21",
        summary: {
          total_rooms_registered: 80,
          sleeping_rooms: 61,
          room_categories: 8,
          active_reservations: 40,
          in_house: 15,
          reserved_future: 25,
        },
        guest_demographics: {
          pii_masked: true as const,
          business_date: "2026-12-21",
          date_from: "2026-12-01",
          date_to: "2026-12-21",
          daily: [
            {
              date: "2026-12-15",
              guests: 5,
              room_stays: 6,
              gender: { female: 2, male: 3, unknown: 0, corrected_from_title: 1 },
              ages: { "13-17": 0, "18-24": 1, "25-34": 2, "35-44": 2, "45-54": 0, "55-64": 0, "65+": 0 },
              age_known: 5,
              age_unknown: 0,
              cities: { Serang: 3, Jakarta: 2 },
              city_known: 5,
              city_unknown: 0,
              provinces: { Banten: 3, "DKI Jakarta": 2 },
              province_known: 5,
              province_unknown: 0,
              nationalities: { Indonesia: 5 },
              nationality_known: 5,
              nationality_unknown: 0,
            },
          ],
        },
      },
    },
  };

  it("menerima payload guest_demographics anonim valid dan menolak kolom PII/rupiah via .strict()", () => {
    const ok = vhpCloudIngestPayloadSchema.safeParse(baseValidPayload);
    expect(ok.success).toBe(true);
    if (ok.success && ok.data.streams.occupancy?.guest_demographics) {
      const h1 = computeGuestDemographicsHash(ok.data.streams.occupancy.guest_demographics);
      const h2 = computeGuestDemographicsHash({
        ...ok.data.streams.occupancy.guest_demographics,
        daily: [
          {
            ...ok.data.streams.occupancy.guest_demographics.daily[0],
            cities: { Jakarta: 2, Serang: 3 },
          },
        ],
      });
      expect(h1).toBe(h2);
    }

    // Tolak pii_masked=false
    const unmasked = vhpCloudIngestPayloadSchema.safeParse({
      ...baseValidPayload,
      streams: {
        occupancy: {
          ...baseValidPayload.streams.occupancy,
          guest_demographics: {
            ...baseValidPayload.streams.occupancy.guest_demographics,
            pii_masked: false,
          },
        },
      },
    });
    expect(unmasked.success).toBe(false);

    // Tolak kolom PII asing pada baris harian
    const withPii = vhpCloudIngestPayloadSchema.safeParse({
      ...baseValidPayload,
      streams: {
        occupancy: {
          ...baseValidPayload.streams.occupancy,
          guest_demographics: {
            ...baseValidPayload.streams.occupancy.guest_demographics,
            daily: [
              {
                ...baseValidPayload.streams.occupancy.guest_demographics.daily[0],
                guest_name: "BUDI SANTOSO",
              },
            ],
          },
        },
      },
    });
    expect(withPii.success).toBe(false);
  });

  it("mengabaikan fakta vhp_resort_demographics_month:* pada Knowledge Graph assemble", () => {
    const graph = assembleGraph({
      now: new Date("2026-12-21T06:00:00Z"),
      range: null,
      ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
      competitors: [
        {
          id: "comp-resort",
          name: "Sanghyang Indah Spa Resort",
          category: "Resort",
          compsetRole: "inti",
          outlets: ["resort"],
          parentId: null,
          parentMapsUrl: null,
          placeId: "ChIJ6R2mS0qPaS4RRgR1H5b7t0o",
          rating: 4.5,
          reviewCount: 1200,
          ratingSource: "Google",
          ratingSourceUrl: "https://sanghyang.com",
          websiteUrl: "https://sanghyang.com",
          mapsUrl: "https://maps.google.com/?q=sanghyang",
          roadKm: 0,
          starRating: 4,
          active: true,
          retiredReason: null,
          observedAt: new Date("2026-12-10T00:00:00Z"),
        },
      ],
      promos: [],
      reviews: [],
      articles: [],
      tpk: null,
      marketSize: {
        tpk: null,
        ratesCapturedAt: "2026-12-21",
        daysPerMonth: 30,
        rows: [],
        marketCapMonthly: null,
        sanghyang: {
          estimatedMonthlyRevenue: null,
          estimatedShare: null,
          rank: null,
          rankOf: 0,
          actual: null,
        },
      },
      ratesCapturedAt: "2026-12-21",
      internalSignals: null,
      rates: [],
      facts: [
        {
          id: "fact-real",
          competitorId: "comp-resort",
          section: "fasilitas",
          key: "kolam_renang",
          value: { text: "Kolam renang tepi pantai dengan hot spring Aquamedic", quote: "Kolam renang" },
          sourceUrl: "https://sanghyang.com/facilities",
          observedAt: new Date("2026-11-15T00:00:00Z"),
        },
        {
          id: "fact-vhp-demo",
          competitorId: "comp-resort",
          section: "segmen",
          key: "vhp_resort_demographics_month:2026-12",
          value: { text: "JANGAN BOCOR KE KG", kind: VHP_DEMOGRAPHICS_KIND },
          sourceUrl: "https://analytics.sanghyang.com/vhp-cloud/guest-demographics",
          observedAt: new Date("2026-12-21T00:00:00Z"),
        },
      ],
    });
    expect(JSON.stringify(graph.nodes)).not.toContain("JANGAN BOCOR KE KG");
    expect(JSON.stringify(graph.nodes)).not.toContain("vhp_resort_demographics_month");
  });
});

describe("RBAC parity lintas seluruh akun Marketing (Strategy Demografi VHP + Media Sosial)", () => {
  const MARKETING_ALLOWED_EDITORS = ["farras", "demon", "awi", "trian", "hera", "fadil"] as const;
  const MARKETING_ALLOWED_READONLY = ["gm"] as const;
  const MARKETING_BLOCKED_USERS = ["owner", "direksi", "farhan", "devita", "gita", "dian", "fo", "yudi"] as const;

  it("memastikan seluruh akun berizin Marketing mendapat akses Strategy & Media Sosial secara konsisten (termasuk GM read-only)", async () => {
    for (const user of [...MARKETING_ALLOWED_EDITORS, ...MARKETING_ALLOWED_READONLY]) {
      expect(canAccessRestrictedMarketing(user), `${user} wajib berizin Strategy`).toBe(true);
      expect(isDataSheetsOnlyUser(user), `${user} bukan dataSheetsOnly`).toBe(false);
      expect(isDashboardOnlyUser(user), `${user} bukan dashboardOnly`).toBe(false);
      expect(isPathAllowedForUser(user, "/marketing"), `${user} boleh buka /marketing`).toBe(true);
      expect(isPathAllowedForUser(user, "/api/marketing/resort-demographics"), `${user} boleh baca demografi VHP`).toBe(true);
      expect(isPathAllowedForUser(user, "/api/marketing-sosmed/insights"), `${user} boleh baca insights Media Sosial`).toBe(true);
      expect(isPathAllowedForUser(user, "/api/marketing-sosmed/post-detail"), `${user} boleh baca post-detail Media Sosial`).toBe(true);

      const stratGuard = await fullMarketingAccess({
        checkBaseAccess: async () => null,
        getUser: async () => ({
          id: user,
          username: user,
          propertyId: "prop-1",
          propertyName: "Sanghyang Indah Spa Resort",
          role: "staff",
        }),
      });
      expect(stratGuard, `${user} lolos fullMarketingAccess`).toBeNull();
    }

    // GM bersifat read-only: boleh baca semua analitik Marketing, ditolak pada mutasi (mis. unggah TikTok Studio)
    expect(isReadOnlyUser("gm")).toBe(true);
    const gmMutation = await marketingMutationAccess({
      checkBaseAccess: async () => null,
      getUser: async () => ({
        id: "gm",
        username: "gm",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        role: "staff",
      }),
    });
    expect(gmMutation?.status).toBe(403);

    // Editor Marketing (termasuk demon, farras, awi, trian, hera, fadil) lolos mutasi
    for (const editor of MARKETING_ALLOWED_EDITORS) {
      expect(isReadOnlyUser(editor)).toBe(false);
      const res = await marketingMutationAccess({
        checkBaseAccess: async () => null,
        getUser: async () => ({
          id: editor,
          username: editor,
          propertyId: "prop-1",
          propertyName: "Sanghyang Indah Spa Resort",
          role: "staff",
        }),
      });
      expect(res, `${editor} lolos marketingMutationAccess`).toBeNull();
    }

    // Akun Direksi (owner/direksi) & Engineering/Department tetap diblokir ketat dari Marketing
    for (const blocked of MARKETING_BLOCKED_USERS) {
      expect(canAccessRestrictedMarketing(blocked), `${blocked} dilarang buka Strategy`).toBe(false);
      expect(isPathAllowedForUser(blocked, "/marketing"), `${blocked} dilarang buka /marketing`).toBe(false);
      expect(isPathAllowedForUser(blocked, "/api/marketing/resort-demographics"), `${blocked} dilarang buka API demografi`).toBe(false);
      expect(isPathAllowedForUser(blocked, "/api/marketing-sosmed/insights"), `${blocked} dilarang buka API Media Sosial`).toBe(false);
    }
  });

  it("GET /api/marketing/resort-demographics memvalidasi autentikasi, rentang tanggal, dan Cache-Control privat", async () => {
    const unauthHandlers = createResortDemographicsHandlers(
      async () => new Response("Silakan login.", { status: 401 }),
    );
    const r401 = await unauthHandlers.GET(new NextRequest("http://localhost:3001/api/marketing/resort-demographics"));
    expect(r401.status).toBe(401);

    const forbiddenHandlers = createResortDemographicsHandlers(
      async () => new Response("Dilarang.", { status: 403 }),
    );
    const r403 = await forbiddenHandlers.GET(new NextRequest("http://localhost:3001/api/marketing/resort-demographics"));
    expect(r403.status).toBe(403);

    const okHandlers = createResortDemographicsHandlers(
      async () => null,
      async (startDate, endDate) => aggregateVhpResortDemographics(makeSampleMonthDocs(), startDate, endDate),
    );

    // Tanggal mustahil / terbalik -> 400
    const rBad1 = await okHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing/resort-demographics?startDate=2026-02-31&endDate=2026-03-01"),
    );
    expect(rBad1.status).toBe(400);

    const rBad2 = await okHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing/resort-demographics?startDate=2026-12-20&endDate=2026-12-01"),
    );
    expect(rBad2.status).toBe(400);

    // Rentang sah -> 200 dengan Cache-Control privat
    const rOk = await okHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing/resort-demographics?startDate=2026-12-01&endDate=2026-12-21"),
    );
    expect(rOk.status).toBe(200);
    expect(rOk.headers.get("cache-control")).toMatch(/^private,/i);
    const body = (await rOk.json()) as { success: boolean; data: { totalGuests: number; cities: Array<{ label: string }> } };
    expect(body.success).toBe(true);
    expect(body.data.totalGuests).toBe(30);
    expect(body.data.cities[0]?.label).toBe("Serang");

    // Saat DB gagal (summary.problem non-null) -> 503 + Cache-Control: no-store (tidak boleh di-cache 200!)
    const dbDownHandlers = createResortDemographicsHandlers(
      async () => null,
      async (startDate, endDate) =>
        aggregateVhpResortDemographics([], startDate, endDate, {
          problem: "Data demografi tamu VHP sementara tidak dapat dibaca dari basis data.",
        }),
    );
    const r503 = await dbDownHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing/resort-demographics?startDate=2026-12-01&endDate=2026-12-21"),
    );
    expect(r503.status).toBe(503);
    expect(r503.headers.get("cache-control")).toBe("no-store");

    // GET /api/marketing-sosmed/insights?outlet=resort&scope=demographics memakai loader ringan tanpa memicu full insights
    const fullSpy = vi.fn();
    const demoSpy = vi.fn(async (outlet) => ({
      success: true as const,
      outlet,
      scope: "demographics" as const,
      instagram: {
        connectedAccounts: ["sanghyangresort"],
        missingOutletAccounts: [],
        demographics: {
          followers: { hasData: false, totalSample: 0, cities: [], ages: [], genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 }, problem: null },
          reached: { hasData: false, totalSample: 0, cities: [], ages: [], genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 }, problem: null },
          engaged: { hasData: false, totalSample: 0, cities: [], ages: [], genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 }, problem: null },
        },
        problem: null,
      },
      tiktok: { studioExports: [] },
    }));
    const insightsHandlers = createSocialInsightsHandlers(async () => null, fullSpy, demoSpy);
    const rScope = await insightsHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/insights?outlet=resort&scope=demographics"),
    );
    expect(rScope.status).toBe(200);
    expect(demoSpy).toHaveBeenCalledWith("resort");
    expect(fullSpy).not.toHaveBeenCalled();
  });
});
