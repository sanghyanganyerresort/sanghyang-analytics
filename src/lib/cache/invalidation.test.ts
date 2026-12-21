import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revalidateTagCalls: [] as Array<{ tag: string; profile: unknown }>,
  revalidatePathCalls: [] as string[],
  clearedGroundingCount: 0,
  clearedMetaMemoCount: 0,
  simulateOutsideScope: false,
}));

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: unknown[]) => Promise<unknown>>(fn: T) => fn,
  revalidateTag: (tag: string, profile: unknown) => {
    if (mocks.simulateOutsideScope) {
      throw new Error(`Invariant: static generation store missing in revalidateTag ${tag}`);
    }
    mocks.revalidateTagCalls.push({ tag, profile });
  },
  revalidatePath: (targetPath: string) => {
    if (mocks.simulateOutsideScope) {
      throw new Error(`Invariant: static generation store missing in revalidatePath ${targetPath}`);
    }
    mocks.revalidatePathCalls.push(targetPath);
  },
}));

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: () => {
    mocks.clearedGroundingCount += 1;
  },
}));

vi.mock("@/lib/marketing/outlet-promo-audit-data", () => ({
  clearOutletPromoMetaMemo: () => {
    mocks.clearedMetaMemoCount += 1;
  },
}));

import { invalidateMarketRefreshCaches, invalidateMarketingSosmedCaches } from "./invalidation";
import { CACHE_TAGS } from "./tags";

describe("invalidation.ts: invalidasi cache Perbarui Semua Data dan Media Sosial", () => {
  beforeEach(() => {
    mocks.revalidateTagCalls = [];
    mocks.revalidatePathCalls = [];
    mocks.clearedGroundingCount = 0;
    mocks.clearedMetaMemoCount = 0;
    mocks.simulateOutsideScope = false;
  });

  it("menginvalidasi seluruh tag Audit Promo Outlet, Knowledge Graph, dan VHP properti serta revalidatePath /marketing & /knowledge-graph", () => {
    const propertyId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    invalidateMarketRefreshCaches(propertyId);

    const tags = mocks.revalidateTagCalls.map((c) => c.tag);
    expect(tags).toContain(CACHE_TAGS.marketingSosmed);
    expect(tags).toContain("mi-outlet-promo-meta-ig");
    expect(tags).toContain(CACHE_TAGS.marketIntelligence);
    expect(tags).toContain(CACHE_TAGS.marketSummary);
    expect(tags).toContain(CACHE_TAGS.knowledgeGraph);
    expect(tags).toContain(CACHE_TAGS.internalSignals);
    expect(tags).toContain(CACHE_TAGS.vhpMeetings(propertyId));
    expect(tags).toContain(CACHE_TAGS.vhpSales(propertyId));
    expect(tags).toContain(CACHE_TAGS.vhpDashboard(propertyId));
    expect(tags).toContain(CACHE_TAGS.vhpOccupancy(propertyId));
    expect(tags).toContain(CACHE_TAGS.marketingAds(propertyId));
    expect(tags).toContain(CACHE_TAGS.whatsappChats(propertyId));
    expect(tags).toContain(CACHE_TAGS.waBookings(propertyId));
    expect(tags).toContain(CACHE_TAGS.socialPromos(propertyId));
    for (const call of mocks.revalidateTagCalls) {
      expect(call.profile).toEqual({ expire: 0 });
    }
    expect(mocks.revalidatePathCalls).toEqual(["/marketing", "/knowledge-graph"]);
    expect(mocks.clearedGroundingCount).toBe(1);
    expect(mocks.clearedMetaMemoCount).toBe(1);
  });

  it("invalidateMarketingSosmedCaches membersihkan tag sosmed, Meta IG, KG, memo grounding, dan path terkait", () => {
    const propertyId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    invalidateMarketingSosmedCaches(propertyId);

    const tags = mocks.revalidateTagCalls.map((c) => c.tag);
    expect(tags).toContain(CACHE_TAGS.marketingSosmed);
    expect(tags).toContain("mi-outlet-promo-meta-ig");
    expect(tags).toContain(CACHE_TAGS.knowledgeGraph);
    expect(tags).toContain(CACHE_TAGS.socialPromos(propertyId));
    expect(mocks.revalidatePathCalls).toEqual(["/marketing", "/knowledge-graph"]);
    expect(mocks.clearedGroundingCount).toBe(1);
    expect(mocks.clearedMetaMemoCount).toBe(1);
  });

  it("aman dipanggil dari skrip CLI di luar runtime Next.js tanpa menelan galat lain", () => {
    mocks.simulateOutsideScope = true;
    expect(() => invalidateMarketRefreshCaches("prop-cli")).not.toThrow();
    expect(mocks.clearedGroundingCount).toBe(1);
    expect(mocks.clearedMetaMemoCount).toBe(1);
  });
});
