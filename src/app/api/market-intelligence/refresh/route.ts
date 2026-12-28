import { NextResponse } from "next/server";
import {
  createAdminScrapingHandlers,
  createDefaultOperationalSyncRunner,
  type OperationalSyncRunner,
} from "@/app/api/admin/scraping/route";
import { canAccessDml, canAccessRestrictedMarketing, isReadOnlyUser } from "@/lib/auth/capabilities";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateMarketRefreshCaches, invalidateUnifiedSyncCaches } from "@/lib/cache/invalidation";
import { consumePendingRefreshRevalidation, currentRefresh, filterRefreshStateForUser } from "@/lib/market/refresh-progress";
import { lastRefreshAt } from "@/lib/market/refresh-heartbeat";
import { OUTLET_KEYS } from "@/lib/market/outlet-filters";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function createRefreshHandlers({
  checkAccess,
  checkMutationAccess,
  getUser,
  triggerOperationalSync,
}: {
  checkAccess?: MarketingApiAccessGuard;
  checkMutationAccess?: MarketingApiAccessGuard;
  getUser?: typeof currentUser;
  triggerOperationalSync?: OperationalSyncRunner;
} = {}) {
  const scrapingHandlers = createAdminScrapingHandlers({
    checkAccess,
    checkMutationAccess,
    getUser,
    triggerOperationalSync,
  });

  return {
    /** Status pembaruan menyeluruh lintas seluruh 6 outlet Sanghyang, termasuk bilas cache pasca-pembaruan selesai. */
    async GET(request?: Request) {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      const me = checkAccess && !getUser ? null : await (getUser ?? currentUser)();
      const readOnly = isReadOnlyUser(me?.username);
      const url = request ? new URL(request.url) : null;
      const forceRevalidate = !readOnly && url?.searchParams.get("revalidate") === "1";
      const revalidated = !readOnly && (consumePendingRefreshRevalidation() || forceRevalidate);
      if (revalidated) {
        invalidateMarketRefreshCaches(me?.propertyId ?? undefined);
        invalidateUnifiedSyncCaches(me?.propertyId ?? undefined);
      }

      const manualRunAvailable = !process.env.VERCEL;
      const lastSyncAt = await lastRefreshAt().catch(() => null);
      return NextResponse.json({
        scope: "all-outlets",
        outlets: [...OUTLET_KEYS],
        manualRunAvailable,
        refresh: filterRefreshStateForUser(currentRefresh(), {
          canAccessDml: canAccessDml(me?.username),
          canAccessRestrictedMarketing: canAccessRestrictedMarketing(me?.username),
        }),
        lastSyncAt,
        revalidated,
      });
    },

    /** Memicu 'Perbarui Semua Data' lintas seluruh 6 outlet Sanghyang (tidak pernah dibatasi ke tab outlet aktif saja). */
    async POST(request: Request) {
      const refused = checkMutationAccess
        ? await requireMarketingApiAccess(checkMutationAccess)
        : checkAccess
          ? await requireMarketingApiAccess(checkAccess)
          : await requireMarketingMutationApiAccess();
      if (refused) return refused;

      const manualRunAvailable = !process.env.VERCEL;
      const job = manualRunAvailable ? "local-all" : "remote";
      const forwarded = new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job }),
      });
      const res = await scrapingHandlers.POST(forwarded);
      if (res.status === 200 || consumePendingRefreshRevalidation()) {
        invalidateMarketRefreshCaches();
      }
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return NextResponse.json(
        {
          ...json,
          scope: "all-outlets",
          outlets: [...OUTLET_KEYS],
        },
        { status: res.status },
      );
    },
  };
}

const handlers = createRefreshHandlers({
  triggerOperationalSync: createDefaultOperationalSyncRunner(),
});
export const GET = handlers.GET;
export const POST = handlers.POST;
