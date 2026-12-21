import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CACHE_TAGS, INVALIDATION_GROUPS } from "./tags";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readSrc(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

describe("penjaga arsitektur cache native Next.js 16.4.6", () => {
  const cachedQueryModules = [
    "src/lib/dashboard/dashboard-data.ts",
    "src/lib/dashboard/range-data.ts",
    "src/lib/dashboard/occupancy-query.ts",
    "src/lib/dashboard/outlet-targets-query.ts",
    "src/lib/dashboard/settings-query.ts",
    "src/lib/resort/resort-data.ts",
    "src/lib/sheets/queries.ts",
    "src/lib/sheets/vhp-master-queries.ts",
    "src/lib/marketing/vhp-load.ts",
    "src/lib/analytics/internal-signals.ts",
    "src/lib/knowledge-graph/build.ts",
    "src/lib/market/competitor-comparison.ts",
    "src/lib/market/ota-directory.server.ts",
    "src/lib/market/hotel-room-types.ts",
    "src/lib/market/place-specs.ts",
    "src/lib/market/refresh-competitor-menus.ts",
    "src/lib/market/promo-venues.ts",
    "src/lib/market/market-size.ts",
    "src/lib/market/gallery-outlets.ts",
    "src/lib/market/fnb-compare-data.ts",
    "src/lib/market/social-compare-data.ts",
    "src/lib/marketing/outlet-promo-audit-data.ts",
    "src/lib/marketing/tiktok-ads-data.ts",
    "src/lib/marketing/social-feed-server.ts",
    "src/lib/marketing/social-insights-server.ts",
    "src/lib/marketing/resort-demographics-server.ts",
    "src/lib/forecast/pipeline.ts",
    "src/lib/vhp-cloud/status.ts",
  ];

  it("melarang pemanggilan cookies(), headers(), atau createClient() sesi di dalam modul kueri ter-cache", () => {
    for (const rel of cachedQueryModules) {
      const code = readSrc(rel);
      expect(code, `${rel} tidak boleh memanggil cookies()/headers()`).not.toMatch(/\b(cookies|headers)\s*\(/);
      expect(code, `${rel} tidak boleh mengimpor createClient sesi`).not.toMatch(/@\/lib\/supabase\/server/);
    }
  });

  it("memastikan seluruh titik mutasi memanggil invalidateTags (revalidateTag dengan { expire: 0 })", () => {
    const mutationModules: Array<{ file: string; expectedGroup: string }> = [
      { file: "src/lib/actions/weekly-meeting.ts", expectedGroup: "forVhpMutation" },
      { file: "src/lib/actions/targets.ts", expectedGroup: "forTargetsMutation" },
      { file: "src/lib/actions/settings.ts", expectedGroup: "forRoomsMutation" },
      { file: "src/lib/actions/settings.ts", expectedGroup: "forBudgetsMutation" },
      { file: "src/lib/actions/settings.ts", expectedGroup: "forMenuRulesMutation" },
      { file: "src/lib/actions/sheets.ts", expectedGroup: "forSheetsMutation" },
      { file: "src/lib/actions/hk-stock.ts", expectedGroup: "forSheetsMutation" },
      { file: "src/lib/actions/vhp-inventory.ts", expectedGroup: "forSheetsMutation" },
      { file: "src/lib/actions/dml-web.ts", expectedGroup: "forSheetsMutation" },
      { file: "src/lib/actions/social-promo.ts", expectedGroup: "forSocialPromoMutation" },
      { file: "src/lib/marketing/web.ts", expectedGroup: "forWaBookingsMutation" },
      { file: "src/app/api/marketing-sosmed/browser-sync/route.ts", expectedGroup: "forMarketingSosmedMutation" },
      { file: "src/app/api/marketing-sosmed/tiktok-studio/route.ts", expectedGroup: "forMarketingSosmedMutation" },
      { file: "src/lib/actions/tiktok-ads.ts", expectedGroup: "forTikTokAdsMutation" },
      { file: "src/app/api/market-intelligence/goals/route.ts", expectedGroup: "forGoalsMutation" },
      { file: "src/app/api/market-intelligence/insights/route.ts", expectedGroup: "forMarketItemOrInsightMutation" },
      { file: "src/app/api/market-intelligence/route.ts", expectedGroup: "forMarketItemOrInsightMutation" },
      { file: "src/app/api/cron/sync-sheets/route.ts", expectedGroup: "forSheetsMutation" },
      { file: "src/app/api/cron/train-forecast/route.ts", expectedGroup: "forForecastMutation" },
      { file: "src/app/api/cron/revalidate-cache/route.ts", expectedGroup: "forMarketRefreshMutation" },
      { file: "src/app/api/cron/revalidate-cache/route.ts", expectedGroup: "forForecastMutation" },
      { file: "src/app/api/cron/scrape/route.ts", expectedGroup: "forMarketRefreshMutation" },
      { file: "src/app/api/admin/scraping/route.ts", expectedGroup: "forMarketRefreshMutation" },
      { file: "src/app/api/competitors/route.ts", expectedGroup: "forMarketRefreshMutation" },
      { file: "src/app/api/ingest/vhp-cloud/route.ts", expectedGroup: "forVhpMutation" },
    ];

    for (const { file, expectedGroup } of mutationModules) {
      const code = readSrc(file);
      const usesDirectInvalidate = code.includes("invalidateTags(") && code.includes(expectedGroup);
      const usesMarketHelper =
        expectedGroup === "forMarketRefreshMutation" && code.includes("invalidateMarketRefreshCaches(");
      const usesSosmedHelper =
        expectedGroup === "forMarketingSosmedMutation" && code.includes("invalidateMarketingSosmedCaches(");
      const usesForecastHelper =
        expectedGroup === "forForecastMutation" && code.includes("invalidateForecastCaches(");
      expect(
        usesDirectInvalidate || usesMarketHelper || usesSosmedHelper || usesForecastHelper,
        `${file} wajib memanggil invalidateTags(${expectedGroup}) atau helper invalidasi terpusat`,
      ).toBe(true);
    }

    const cachedHelper = readSrc("src/lib/cache/cached.ts");
    expect(cachedHelper).toContain("revalidateTag(tag, { expire: 0 })");
  });

  it("memastikan forVhpSyncStateOnly bersifat bedah (hanya vhpSyncState + knowledgeGraph, tidak membongkar cache berat weekly_*)", () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    const syncOnlyTags = INVALIDATION_GROUPS.forVhpSyncStateOnly(propId);
    expect(syncOnlyTags).toContain(CACHE_TAGS.vhpSyncState(propId));
    expect(syncOnlyTags).toContain(CACHE_TAGS.knowledgeGraph);
    expect(syncOnlyTags).not.toContain(CACHE_TAGS.vhpDashboard(propId));
    expect(syncOnlyTags).not.toContain(CACHE_TAGS.vhpOccupancy(propId));
    expect(syncOnlyTags).not.toContain(CACHE_TAGS.vhpMeetings(propId));
    expect(syncOnlyTags).not.toContain(CACHE_TAGS.vhpSales(propId));

    expect(INVALIDATION_GROUPS.forVhpMutation(propId)).toContain(CACHE_TAGS.vhpSyncState(propId));
    expect(readSrc("src/lib/vhp-cloud/status.ts")).toContain("CACHE_TAGS.vhpSyncState(propertyId)");

    // Pastikan ingest POS Audit & Daily Inventory selalu menyegarkan cache sheets + vhpSales + /data-sheets
    const vhpDailyTags = INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId);
    expect(vhpDailyTags).toContain(CACHE_TAGS.sheets(propId));
    expect(vhpDailyTags).toContain(CACHE_TAGS.vhpSales(propId));
    const ingestRoute = readSrc("src/app/api/ingest/vhp-cloud/route.ts");
    expect(ingestRoute).toContain("posAuditMutated");
    expect(ingestRoute).toContain("dailyInventoryPosted");
    expect(ingestRoute).toContain("inventoryTransfersMutated");
    expect(ingestRoute).toContain("inventoryAuditMutated");
    expect(ingestRoute).toContain("inventory-transfers");
    expect(ingestRoute).toContain("inventory-audit");
    expect(ingestRoute).toContain("forVhpDailyInventoryMutation");
    expect(ingestRoute).toContain('revalidatePath("/data-sheets")');

    const vhpInvActions = readSrc("src/lib/actions/vhp-inventory.ts");
    expect(vhpInvActions).toContain("recalculateVhpPosAuditAction");
    expect(vhpInvActions).toContain("CACHE_TAGS.vhpSales(");
    expect(vhpInvActions).toContain('revalidatePath("/data-sheets")');
  });

  it("mengunci invalidasi penuh Perbarui Semua Data untuk Audit Promo Outlet dan Knowledge Graph", () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    const marketTags = INVALIDATION_GROUPS.forMarketRefreshMutation(propId);
    for (const required of [
      CACHE_TAGS.marketingSosmed,
      CACHE_TAGS.outletPromoMetaIg,
      CACHE_TAGS.marketIntelligence,
      CACHE_TAGS.marketSummary,
      CACHE_TAGS.knowledgeGraph,
      CACHE_TAGS.internalSignals,
      CACHE_TAGS.vhpMeetings(propId),
      CACHE_TAGS.vhpSales(propId),
      CACHE_TAGS.vhpDashboard(propId),
      CACHE_TAGS.socialPromos(propId),
    ]) {
      expect(marketTags, `forMarketRefreshMutation wajib menyertakan tag ${required}`).toContain(required);
    }
    expect(CACHE_TAGS.outletPromoMetaIg).toBe("mi-outlet-promo-meta-ig");

    for (const groupTags of [
      INVALIDATION_GROUPS.forSheetsMutation(propId),
      INVALIDATION_GROUPS.forBudgetsMutation(propId),
    ]) {
      expect(groupTags).toContain(CACHE_TAGS.internalSignals);
      expect(groupTags).toContain(CACHE_TAGS.marketSummary);
      expect(groupTags).toContain(CACHE_TAGS.knowledgeGraph);
    }

    const invalidationModule = readSrc("src/lib/cache/invalidation.ts");
    expect(invalidationModule).toContain("invalidateTags(");
    expect(invalidationModule).toContain("forMarketRefreshMutation");
    expect(invalidationModule).toContain("forMarketingSosmedMutation");
    expect(invalidationModule).toContain('revalidatePath("/marketing")');
    expect(invalidationModule).toContain('revalidatePath("/knowledge-graph")');
    expect(invalidationModule).toContain("clearKnowledgeGraphGroundingMemo");
    expect(invalidationModule).toContain("clearOutletPromoMetaMemo");

    const kgBuildModule = readSrc("src/lib/knowledge-graph/build.ts");
    expect(kgBuildModule).toContain("loadOutletPromoSignalsForGraph(null, promoFrom, promoTo, { client })");

    for (const file of [
      "src/app/api/market-intelligence/refresh/route.ts",
      "src/app/api/admin/scraping/route.ts",
      "src/lib/market/full-refresh.ts",
    ]) {
      expect(readSrc(file), `${file} wajib memanggil invalidateMarketRefreshCaches`).toContain(
        "invalidateMarketRefreshCaches(",
      );
    }

    const updateAllClient = readSrc("src/components/marketing/sn-update-all.tsx");
    expect(updateAllClient).toContain("useRouter");
    expect(updateAllClient).toContain("router.refresh");

    const insightClient = readSrc("src/components/marketing/insight-pasar-view.tsx");
    expect(insightClient).toContain("router.refresh");

    const mediaSosialClient = readSrc("src/components/marketing/media-sosial-view.tsx");
    expect(mediaSosialClient).toContain("useRouter");
    expect(mediaSosialClient).toContain("router.refresh");
    expect(mediaSosialClient).toContain("REFRESH_CHANNEL");
  });

  it("melarang Cache-Control public atau s-maxage pada seluruh endpoint API privat yang dioptimasi", () => {
    const apiRoutes = [
      "src/app/api/market-intelligence/summary/route.ts",
      "src/app/api/knowledge-graph/route.ts",
      "src/app/api/marketing-sosmed/route.ts",
      "src/app/api/marketing-sosmed/insights/route.ts",
      "src/app/api/marketing-sosmed/post-detail/route.ts",
      "src/app/api/marketing-sosmed/tiktok-studio/route.ts",
      "src/app/api/marketing/resort-demographics/route.ts",
      "src/app/api/market-intelligence/fnb-compare/route.ts",
      "src/app/api/market-intelligence/social-compare/route.ts",
      "src/app/api/market-intelligence/goals/route.ts",
      "src/app/api/market-intelligence/trends/route.ts",
      "src/app/api/market-intelligence/social-sources/route.ts",
      "src/app/api/market-intelligence/insights/route.ts",
      "src/app/api/market-intelligence/route.ts",
      "src/app/api/competitors/route.ts",
      "src/app/api/cron/train-forecast/route.ts",
      "src/app/api/cron/revalidate-cache/route.ts",
      "src/app/api/cron/sync-sheets/route.ts",
      "src/app/api/ingest/vhp-cloud/route.ts",
    ];
    for (const rel of apiRoutes) {
      const code = readSrc(rel);
      expect(code, `${rel} dilarang memakai Cache-Control public/s-maxage`).not.toMatch(
        /cache-control["']?\s*:\s*["'][^"']*(?:public|s-maxage)/i,
      );
    }
  });
});
