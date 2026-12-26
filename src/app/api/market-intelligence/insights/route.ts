import { NextResponse } from "next/server";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS, PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { fullMarketingAccess, requireFullMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { generateInsights, INSIGHT_STATUSES, INSIGHT_TYPES } from "@/lib/market/insights";
import type { GeneratedInsight } from "@/lib/market/insights";
import { insightFingerprint, insightRepository } from "@/lib/market/insight-repository";
import { GUEST_REVIEWS_ONLY } from "@/lib/market/outlet-filters";
import { NOT_OWN_PROMO } from "@/lib/market/own-promos";
import { NOT_PROMO_CATEGORY } from "@/lib/market/promo-radar";
import { COMPARABLE_RATE_WHERE } from "@/lib/market/rate-basis";

const DAY_MS = 86_400_000;
const INSIGHTS_LOOKBACK_DAYS = 90;
const INSIGHTS_MAX_ROWS_PER_SOURCE = 100;

async function loadInsightsSourceData(now = new Date()) {
  const since = new Date(now.getTime() - INSIGHTS_LOOKBACK_DAYS * DAY_MS);
  const [items, prices, promotions, reviews] = await Promise.all([
    db.marketItem.findMany({
      where: { createdAt: { gte: since } },
      select: { createdAt: true, kind: true, description: true },
      orderBy: { createdAt: "desc" },
      take: INSIGHTS_MAX_ROWS_PER_SOURCE,
    }),
    db.competitorPriceSnapshot.findMany({
      where: { ...COMPARABLE_RATE_WHERE, observedAt: { gte: since } },
      select: { observedAt: true, source: true, roomName: true, packageName: true, price: true, competitorId: true },
      orderBy: { observedAt: "desc" },
      take: INSIGHTS_MAX_ROWS_PER_SOURCE,
    }),
    db.competitorPromotion.findMany({
      where: {
        ...NOT_OWN_PROMO,
        competitor: { ...NOT_OWN_PROMO.competitor, active: true },
        category: { not: NOT_PROMO_CATEGORY },
        capturedAt: { gte: since },
      },
      select: { capturedAt: true, source: true, title: true },
      orderBy: { capturedAt: "desc" },
      take: INSIGHTS_MAX_ROWS_PER_SOURCE,
    }),
    db.competitorReview.findMany({
      where: { archivedAt: null, ...GUEST_REVIEWS_ONLY, capturedAt: { gte: since } },
      select: { capturedAt: true, source: true, text: true, sentiment: true },
      orderBy: { capturedAt: "desc" },
      take: INSIGHTS_MAX_ROWS_PER_SOURCE,
    }),
  ]);
  return { items, prices, promotions, reviews };
}

const valid = (value: unknown, values: readonly string[]) =>
  value === undefined || (typeof value === "string" && values.includes(value));

export function createInsightsGet(
  checkAccess: MarketingApiAccessGuard = fullMarketingAccess,
  repository: Pick<typeof insightRepository, "list"> = insightRepository,
) {
  return async function GET(request: Request) {
    const refused = await requireMarketingApiAccess(checkAccess);
    if (refused) return refused;

    const params = new URL(request.url).searchParams;
    if (!valid(params.get("type") ?? undefined, INSIGHT_TYPES) || !valid(params.get("status") ?? undefined, INSIGHT_STATUSES)) {
      return NextResponse.json({ error: "invalid filters" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    try {
      return NextResponse.json(
        await repository.list({
          type: (params.get("type") as never) || undefined,
          status: (params.get("status") as never) || undefined,
        }),
        { headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard } },
      );
    } catch (error) {
      console.error("[api/market-intelligence/insights] Galat GET:", error);
      return NextResponse.json(
        { error: "Gagal memuat wawasan pasar." },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }
  };
}

export const GET = createInsightsGet();

export async function createInsightsPost(
  _request: Request,
  deps: {
    repository: typeof insightRepository;
    generate: typeof generateInsights;
    findData: () => Promise<{
      items: Array<{ createdAt: Date; kind: string; description: string | null }>;
      prices: Array<{ observedAt: Date; source: string; roomName: string | null; packageName: string | null; price: unknown; competitorId: string }>;
      promotions: Array<{ capturedAt: Date; source: string; title: string }>;
      reviews: Array<{ capturedAt: Date; source: string; text: string; sentiment: string }>;
    }>;
    checkAccess?: MarketingApiAccessGuard;
  } = {
    repository: insightRepository,
    generate: generateInsights,
    findData: () => loadInsightsSourceData(),
  },
) {
  const refused = deps.checkAccess
    ? await requireMarketingApiAccess(deps.checkAccess)
    : await requireFullMarketingMutationApiAccess();
  if (refused) return refused;

  try {
    const { items, prices, promotions, reviews } = await deps.findData();
    const rows = [
      ...items.map((x) => ({
        date: x.createdAt.toISOString(),
        category: x.kind,
        source: "Market news",
        headline: x.description ?? "Market item",
        sentiment: "positive" as const,
      })),
      ...prices.map((x) => ({
        date: x.observedAt.toISOString(),
        category: "competitor",
        source: x.source,
        headline: `${x.roomName ?? x.packageName ?? "Rate"} ${x.price}`,
        sentiment: "neutral" as const,
      })),
      ...promotions.map((x) => ({
        date: x.capturedAt.toISOString(),
        category: "promotion",
        source: x.source,
        headline: x.title,
        sentiment: "neutral" as const,
      })),
      ...reviews.map((x) => ({
        date: x.capturedAt.toISOString(),
        category: "review",
        source: x.source,
        headline: x.text,
        sentiment: x.sentiment as "positive" | "neutral" | "negative",
      })),
    ];
    const generated = await deps.generate({
      rows,
      counts: {
        marketItems: items.length,
        competitors: new Set(prices.map((x) => x.competitorId)).size,
        promotions: promotions.length,
        reviews: reviews.length,
      },
    });
    const active = await deps.repository.list({ status: "active" });
    const existing = new Set(
      active.map((x) => {
        const row = x as { fingerprint?: unknown; type: GeneratedInsight["type"]; title: string; summary: string };
        return typeof row.fingerprint === "string" && row.fingerprint ? row.fingerprint : insightFingerprint(row);
      }),
    );
    const saved = await Promise.all(
      generated.filter((item) => !existing.has(insightFingerprint(item))).map((item) => deps.repository.create(item)),
    );
    if (saved.length > 0) invalidateTags(INVALIDATION_GROUPS.forMarketItemOrInsightMutation());
    return NextResponse.json(saved, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[api/market-intelligence/insights] Galat POST:", error);
    return NextResponse.json(
      { error: "Gagal menyusun wawasan pasar." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  return createInsightsPost(request);
}
