import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { createMarketingScheduleHandlers } from "@/app/api/marketing-schedule/route";
import { createResortDemographicsHandlers } from "@/app/api/marketing/resort-demographics/route";
import { createSocialInsightsHandlers } from "@/app/api/marketing-sosmed/insights/route";
import { resolveDefaultMarketingDateRange, rollingBaselineMonth } from "@/lib/marketing/date-range";
import { aggregateVhpResortDemographics, VHP_DEMOGRAPHICS_KIND } from "@/lib/marketing/resort-demographics";
import { aggregateInstagramDemographics, analyzeAccountPreferences } from "@/lib/marketing/social-insights";
import {
  buildGroupedGanttRows,
  buildHierarchicalTimeline,
  computeScheduleHorizonYears,
  createDefaultColumnExpansion,
  summarizeScheduleCompletion,
} from "./gantt-tree";
import {
  getIndonesiaCalendarEvents,
  getIndonesiaDayCalendarInfo,
  isLongWeekendDay,
} from "./indonesia-calendar";
import { loadMarketingSchedulePayload } from "./loader";
import { defaultUntilIso, projectExpiredSocialSyncItems } from "./social-sync";
import type { MarketingScheduleItem, MarketingSchedulePayload } from "./types";

const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

function makeScheduleItem(
  overrides: Partial<MarketingScheduleItem> & { id: string; title: string },
): MarketingScheduleItem {
  return {
    propertyId: PROP_ID,
    parentId: null,
    dependsOnId: null,
    outletKey: "sunset-grill",
    itemKind: "promo",
    description: "",
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    status: "active",
    progressPct: 50,
    picName: "",
    channel: "Instagram",
    sourceType: "social_sync",
    sourcePlatform: "instagram",
    sourceRef: `ig:${overrides.id}:sunset-grill:2026-12-01`,
    sourceUrl: "https://www.instagram.com/p/ABC12345/",
    userEdited: false,
    sortOrder: 0,
    version: 1,
    createdBy: "social_sync",
    updatedBy: "social_sync",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Jadwal Marketing & halaman /marketing year-rollover (2027, 2030, 2037+)", () => {
  it("computeScheduleHorizonYears & createDefaultColumnExpansion menghitung horizon dinamis lintas 2027, 2030, 2037", () => {
    // 2027-01-01 dengan item historis 2026 -> startYear tetap 2026 agar riwayat terbuka, endYear maju ke 2037
    const h2027WithHist = computeScheduleHorizonYears("2027-01-01", [
      { startDate: "2026-03-01", endDate: "2026-12-31" },
      { startDate: "2027-02-01", endDate: "2027-03-15" },
    ]);
    expect(h2027WithHist.startYear).toBe(2026);
    expect(h2027WithHist.endYear).toBe(2037);
    expect(h2027WithHist.years).toHaveLength(12);

    const exp2027 = createDefaultColumnExpansion("2027-01-01", h2027WithHist.startYear, h2027WithHist.endYear);
    expect(exp2027.expandedYears.has(2027)).toBe(true);
    expect(exp2027.expandedYears.has(2028)).toBe(true);
    const scale2027 = buildHierarchicalTimeline(h2027WithHist.startYear, h2027WithHist.endYear, exp2027);
    expect(scale2027.startYear).toBe(2026);
    expect(scale2027.endYear).toBe(2037);

    // 2027-04-01 tanpa item lama -> startYear = 2027, endYear = 2037
    const h2027Apr = computeScheduleHorizonYears("2027-04-01", []);
    expect(h2027Apr.startYear).toBe(2027);
    expect(h2027Apr.endYear).toBe(2037);

    // 2030-01-01 & 2037-01-01 -> horizon bergeser otomatis 10 tahun ke depan (2030..2040, 2037..2047)
    expect(computeScheduleHorizonYears("2030-01-01", [])).toMatchObject({
      startYear: 2030,
      endYear: 2040,
      startIso: "2030-01-01",
      endIso: "2040-12-31",
    });
    expect(computeScheduleHorizonYears("2037-01-01", [])).toMatchObject({
      startYear: 2037,
      endYear: 2047,
      startIso: "2037-01-01",
      endIso: "2047-12-31",
    });

    // Item dengan jadwal jauh melampaui currentYear + 10 ikut memperluas endYear
    expect(
      computeScheduleHorizonYears("2037-01-01", [{ startDate: "2037-01-01", endDate: "2049-12-31" }]).endYear,
    ).toBe(2049);

    // Pastikan marketing-gantt-board.tsx tidak lagi memiliki hardcode START_YEAR/END_YEAR 2026..2036
    const boardSrc = readFileSync(
      path.resolve(process.cwd(), "src/components/marketing-schedule/marketing-gantt-board.tsx"),
      "utf8",
    );
    expect(boardSrc).not.toContain("const START_YEAR = 2026");
    expect(boardSrc).not.toContain("const END_YEAR = 2036");
    expect(boardSrc).not.toContain("2026 s.d. 2036");
  });

  it("indonesia-calendar membangkitkan hari libur tetap, Paskah, proyeksi Hijriah, Hari Kartini/Ibu, dan musim wisata untuk tahun 2037+", () => {
    for (const year of [2037, 2038, 2040]) {
      const ys = String(year);
      const events = getIndonesiaCalendarEvents(`${ys}-01-01`, `${ys}-12-31`);
      expect(events.length, `events ${ys}`).toBeGreaterThan(15);

      const national = events.filter((e) => e.category === "national");
      const cuti = events.filter((e) => e.category === "cuti");
      const seasonal = events.filter((e) => e.category === "seasonal");

      expect(national.some((e) => e.date === `${ys}-01-01`), `Tahun Baru ${ys}`).toBe(true);
      expect(national.some((e) => e.date === `${ys}-05-01`), `Hari Buruh ${ys}`).toBe(true);
      expect(national.some((e) => e.date === `${ys}-06-01`), `Pancasila ${ys}`).toBe(true);
      expect(
        national.some((e) => e.date === `${ys}-08-17` && e.name.includes(`ke-${year - 1945}`)),
        `HUT RI ${ys}`,
      ).toBe(true);
      expect(national.some((e) => e.date === `${ys}-12-25`), `Natal ${ys}`).toBe(true);
      expect(national.some((e) => /paskah/i.test(e.name)), `Paskah ${ys}`).toBe(true);
      expect(national.some((e) => /idul fitri/i.test(e.name) && e.isProjection === true), `Idul Fitri ${ys}`).toBe(
        true,
      );
      expect(cuti.length, `Cuti Bersama ${ys}`).toBeGreaterThanOrEqual(1);
      expect(seasonal.some((e) => /libur sekolah/i.test(e.name)), `Libur Sekolah ${ys}`).toBe(true);
      expect(seasonal.some((e) => /nataru/i.test(e.name)), `Nataru ${ys}`).toBe(true);
      expect(seasonal.some((e) => e.date === `${ys}-04-21` && /kartini/i.test(e.name)), `Kartini ${ys}`).toBe(true);
      expect(seasonal.some((e) => e.date === `${ys}-12-22` && /hari ibu/i.test(e.name)), `Hari Ibu ${ys}`).toBe(true);
    }

    // 17 Agustus 2037 jatuh pada hari Senin -> Sabtu 15 + Minggu 16 + Senin 17 = long weekend!
    expect(isLongWeekendDay("2037-08-17")).toBe(true);
    expect(isLongWeekendDay("2037-08-15")).toBe(true);

    // Transisi Nataru 2036->2037 konsisten hingga 2 Jan 2037 seperti 2028..2036
    expect(getIndonesiaDayCalendarInfo("2037-01-01").isSchoolHoliday).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2037-01-02").isSchoolHoliday).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2037-01-03").isSchoolHoliday).toBe(false);

    // Idul Fitri lintas batas tahun (1555 H: eid1 = 2131-01-01, cutiBefore = 2130-12-31;
    // 1723 H: eid1 = 2293-12-30, cutiAfter = 2294-01-01) wajib masuk ke bucket tahun tanggal masing-masing.
    expect(getIndonesiaDayCalendarInfo("2130-12-31").isCutiBersama).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2131-01-01").isNationalHoliday).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2131-01-02").isNationalHoliday).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2131-01-03").isCutiBersama).toBe(true);
    expect(getIndonesiaDayCalendarInfo("2294-01-01").isCutiBersama).toBe(true);

    const crossYearEvents = getIndonesiaCalendarEvents("2130-12-30", "2131-01-04");
    const cuti2130 = crossYearEvents.filter((e) => e.category === "cuti" && e.date === "2130-12-31");
    expect(cuti2130).toHaveLength(1);
    expect(crossYearEvents.some((e) => e.category === "national" && e.date === "2131-01-01" && /idul fitri/i.test(e.name))).toBe(true);
    expect(crossYearEvents.some((e) => e.category === "cuti" && e.date === "2131-01-03")).toBe(true);
  });

  it("defaultUntilIso di social-sync.ts sepenuhnya dinamis tanpa literal 2027", () => {
    expect(defaultUntilIso("2027-01-01")).toBe("2028-12-31");
    expect(defaultUntilIso("2030-01-01")).toBe("2031-12-31");
    expect(defaultUntilIso("2037-01-01")).toBe("2038-12-31");
    expect(defaultUntilIso("invalid", new Date("2030-06-01T00:00:00Z"))).toBe("2031-12-31");

    const syncSrc = readFileSync(
      path.resolve(process.cwd(), "src/lib/marketing-schedule/social-sync.ts"),
      "utf8",
    );
    expect(syncSrc).not.toContain(": 2027");
  });

  it("loadMarketingSchedulePayload (SSR) dan GET /api/marketing-schedule identik memproyeksikan social_sync belum diedit yang lewat end_date menjadi completed (100%) tepat 1 Jan 2027", async () => {
    const expiredAutoSocial = makeScheduleItem({
      id: "soc-dec31",
      title: "Promo Nataru 2026 IG",
      startDate: "2026-12-15",
      endDate: "2026-12-31",
      status: "active",
      progressPct: 50,
      sourceType: "social_sync",
      userEdited: false,
    });
    const editedSocial = makeScheduleItem({
      id: "soc-edited",
      title: "Promo IG Disunting Staf",
      startDate: "2026-12-15",
      endDate: "2026-12-31",
      status: "active",
      progressPct: 60,
      sourceType: "social_sync",
      userEdited: true,
    });
    const cancelledSocial = makeScheduleItem({
      id: "soc-cancel",
      title: "Promo IG Dibatalkan",
      startDate: "2026-12-15",
      endDate: "2026-12-31",
      status: "cancelled",
      progressPct: 0,
      sourceType: "social_sync",
      userEdited: false,
    });
    const activeJan1Social = makeScheduleItem({
      id: "soc-jan1",
      title: "Promo Tahun Baru 2027",
      startDate: "2026-12-28",
      endDate: "2027-01-03",
      status: "active",
      progressPct: 50,
      sourceType: "social_sync",
      userEdited: false,
    });
    const manualItem = makeScheduleItem({
      id: "man-dec31",
      title: "Manual Promo Akhir Tahun",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      status: "in_progress",
      progressPct: 75,
      sourceType: "manual",
      userEdited: true,
    });

    const rawPersisted = [expiredAutoSocial, editedSocial, cancelledSocial, activeJan1Social, manualItem];
    const preloadedCollected = {
      candidates: [],
      metaConnectedAccounts: ["sanghyangresort"],
      metaNote: null,
      checkedAt: "2027-01-01T00:05:00.000Z",
    };

    const loadViaSsrLoader = (params: Parameters<typeof loadMarketingSchedulePayload>[0]) =>
      loadMarketingSchedulePayload(
        { ...params, preloadedCollected },
        {
          todayIso: "2027-01-01",
          listItemsAndRefs: async () => ({
            items: rawPersisted,
            knownSourceRefs: new Set<string>(),
          }),
        },
      );

    // 1. Jalur SSR langsung (`/jadwal-marketing` -> `loadMarketingSchedulePayload`) wajib sudah memproyeksikan status
    const ssrPayload = await loadViaSsrLoader({
      propertyId: PROP_ID,
      username: "fadil",
      displayName: "fadil",
      canEdit: true,
      defaultOutletKey: "resort",
      includeLiveMeta: true,
    });
    const ssrById = new Map(ssrPayload.items.map((i) => [i.id, i]));
    expect(ssrPayload.todayIso).toBe("2027-01-01");
    expect(ssrById.get("soc-dec31")).toMatchObject({ status: "completed", progressPct: 100 });
    expect(ssrById.get("soc-edited")).toMatchObject({ status: "active", progressPct: 60 });
    expect(ssrById.get("soc-cancel")).toMatchObject({ status: "cancelled", progressPct: 0 });
    expect(ssrById.get("soc-jan1")).toMatchObject({ status: "active", progressPct: 50 });
    expect(ssrById.get("man-dec31")).toMatchObject({ status: "in_progress", progressPct: 75 });

    // 2. Jalur API (`GET /api/marketing-schedule`) mengembalikan payload identik 100% dengan SSR tanpa proyeksi ganda
    const handlers = createMarketingScheduleHandlers({
      getUser: async () => ({
        id: "u-fadil",
        role: "staff",
        propertyId: PROP_ID,
        propertyName: "Sanghyang",
        username: "fadil",
      }),
      loadPayload: loadViaSsrLoader,
    });

    const res = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: MarketingSchedulePayload };
    expect(body.ok).toBe(true);
    expect(body.data.items).toEqual(ssrPayload.items);

    const byId = new Map(body.data.items.map((i) => [i.id, i]));
    // Promo sosmed berakhir 2026-12-31 otomatis completed 100% pada 2027-01-01
    expect(byId.get("soc-dec31")).toMatchObject({ status: "completed", progressPct: 100 });
    // Item disunting manual, dibatalkan, masih berjalan, & item manual tidak diubah
    expect(byId.get("soc-edited")).toMatchObject({ status: "active", progressPct: 60 });
    expect(byId.get("soc-cancel")).toMatchObject({ status: "cancelled", progressPct: 0 });
    expect(byId.get("soc-jan1")).toMatchObject({ status: "active", progressPct: 50 });
    expect(byId.get("man-dec31")).toMatchObject({ status: "in_progress", progressPct: 75 });

    // Verifikasi langsung masuk kategori "Promo/Event yang telah berlalu" di Gantt tree
    const summary = summarizeScheduleCompletion(body.data.items);
    expect(summary.completedRootCount).toBe(1);
    const activeRows = buildGroupedGanttRows(body.data.items, new Set(), {
      outlet: "all",
      status: "all",
      source: "all",
      search: "",
      hideCompleted: true,
    });
    expect(activeRows.some((r) => r.rowType === "item" && r.item.id === "soc-dec31")).toBe(false);
    expect(activeRows.some((r) => r.rowType === "item" && r.item.id === "soc-jan1")).toBe(true);

    // Cek juga rollover 2030-01-01 & 2037-01-01
    const proj2037 = projectExpiredSocialSyncItems(
      [makeScheduleItem({ id: "soc-2036", title: "Promo 2036", startDate: "2036-12-01", endDate: "2036-12-31" })],
      "2037-01-01",
    );
    expect(proj2037[0]).toMatchObject({ status: "completed", progressPct: 100 });
  });

  it("halaman /marketing & API terkait memakai rentang 30 hari bergulir pada tgl 1 tanpa data serta baseline dinamis di web.ts", async () => {
    // 1. resolveDefaultMarketingDateRange pada tgl 1 (2027-01-01, 2027-04-01, 2030-01-01, 2037-01-01)
    expect(resolveDefaultMarketingDateRange("2027-01-01", { latestDataDay: "2026-12-31" })).toEqual({
      startDate: "2026-12-03",
      endDate: "2027-01-01",
      usedRollingFallback: true,
    });
    expect(resolveDefaultMarketingDateRange("2027-01-01", { latestDataDay: "2027-01-01" })).toEqual({
      startDate: "2027-01-01",
      endDate: "2027-01-01",
      usedRollingFallback: false,
    });
    expect(resolveDefaultMarketingDateRange("2027-04-01", { latestDataDay: "2027-03-31" })).toEqual({
      startDate: "2027-03-03",
      endDate: "2027-04-01",
      usedRollingFallback: true,
    });
    expect(resolveDefaultMarketingDateRange("2030-01-01", { latestDataDay: null })).toEqual({
      startDate: "2029-12-03",
      endDate: "2030-01-01",
      usedRollingFallback: true,
    });
    expect(resolveDefaultMarketingDateRange("2037-01-01", { latestDataDay: "2036-12-31" })).toEqual({
      startDate: "2036-12-03",
      endDate: "2037-01-01",
      usedRollingFallback: true,
    });
    // Hari biasa bukan tanggal 1 tetap awal bulan..today
    expect(resolveDefaultMarketingDateRange("2027-01-15", { latestDataDay: "2026-12-31" })).toEqual({
      startDate: "2027-01-01",
      endDate: "2027-01-15",
      usedRollingFallback: false,
    });

    // 2. rollingBaselineMonth menggantikan hardcode "2026-01" di web.ts
    expect(rollingBaselineMonth("2027-01-01", "2026-12-31")).toBe("2026-01");
    expect(rollingBaselineMonth("2027-04-01", "2027-03-31")).toBe("2026-04");
    expect(rollingBaselineMonth("2030-01-01", "2029-12-31")).toBe("2029-01");
    expect(rollingBaselineMonth("2037-01-01", "2036-12-31")).toBe("2036-01");

    const webSrc = readFileSync(path.resolve(process.cwd(), "src/lib/marketing/web.ts"), "utf8");
    expect(webSrc).not.toContain('monthPeriods("2026-01"');

    // 3. GET /api/marketing/resort-demographics pada pagi 2027-01-01 otomatis fallback ke 30 hari terakhir saat Jan 1 kosong
    const decDocs = [
      {
        kind: VHP_DEMOGRAPHICS_KIND,
        version: 1 as const,
        month: "2026-12",
        piiMasked: true as const,
        source: "vhp_cloud_readonly" as const,
        businessDate: "2026-12-31",
        updatedAt: "2026-12-31T03:00:00Z",
        days: {
          "2026-12-20": {
            date: "2026-12-20",
            guests: 12,
            room_stays: 15,
            gender: { female: 6, male: 6, unknown: 0, corrected_from_title: 0 },
            ages: { "13-17": 0, "18-24": 2, "25-34": 5, "35-44": 3, "45-54": 2, "55-64": 0, "65+": 0 },
            age_known: 12,
            age_unknown: 0,
            cities: { Serang: 7, Jakarta: 5 },
            city_known: 12,
            city_unknown: 0,
            provinces: { Banten: 7, "DKI Jakarta": 5 },
            province_known: 12,
            province_unknown: 0,
            nationalities: { Indonesia: 12 },
            nationality_known: 12,
            nationality_unknown: 0,
          },
        },
      },
    ];
    const demoCalls: Array<[string, string]> = [];
    const demoHandlers = createResortDemographicsHandlers(
      async () => null,
      async (start, end) => {
        demoCalls.push([start, end]);
        return aggregateVhpResortDemographics(decDocs, start, end);
      },
      () => "2027-01-01",
    );
    const demoRes = await demoHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing/resort-demographics"),
    );
    expect(demoRes.status).toBe(200);
    const demoJson = (await demoRes.json()) as { success: boolean; data: { hasData: boolean; totalGuests: number } };
    expect(demoCalls).toEqual([
      ["2027-01-01", "2027-01-01"],
      ["2026-12-03", "2027-01-01"],
    ]);
    expect(demoJson.data.hasData).toBe(true);
    expect(demoJson.data.totalGuests).toBe(12);

    // 4. GET /api/marketing-sosmed/insights pada pagi 2027-01-01 otomatis fallback ke 30 hari terakhir saat Jan 1 kosong
    const insightsCalls: Array<[string, string]> = [];
    const insightsHandlers = createSocialInsightsHandlers(
      async () => null,
      async (outlet, start, end) => {
        insightsCalls.push([start, end]);
        const hasPeriod = start <= "2026-12-20";
        return {
          success: true,
          outlet,
          startDate: start,
          endDate: end,
          instagram: {
            connectedAccounts: ["sanghyangresort"],
            missingOutletAccounts: [],
            funnel: {
              views: hasPeriod ? 500 : 0,
              reach: hasPeriod ? 400 : 0,
              profileViews: hasPeriod ? 50 : 0,
              websiteClicks: 0,
              contactButtonTaps: 0,
              contactButtonBreakdown: {},
              accountsEngaged: hasPeriod ? 80 : 0,
              totalInteractions: hasPeriod ? 90 : 0,
              newFollows: 0,
              unfollows: 0,
              netFollows: 0,
              avgWatchTimeSeconds: null,
              reelsWatchSamples: 0,
              windowChunked: false,
            },
            demographics: aggregateInstagramDemographics([]),
            problem: null,
          },
          tiktok: { studioExports: [] },
          websiteJourney: { available: false, data: null, error: null },
          postEnrichments: {},
          preferences: analyzeAccountPreferences({ posts: [], scopeLabel: "Uji" }),
        };
      },
      undefined,
      () => "2027-01-01",
    );

    const insRes = await insightsHandlers.GET(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/insights?outlet=resort"),
    );
    expect(insRes.status).toBe(200);
    const insJson = (await insRes.json()) as { startDate: string; endDate: string; instagram: { funnel: { views: number } } };
    expect(insightsCalls).toEqual([
      ["2027-01-01", "2027-01-01"],
      ["2026-12-03", "2027-01-01"],
    ]);
    expect(insJson.startDate).toBe("2026-12-03");
    expect(insJson.instagram.funnel.views).toBe(500);
  });
});
