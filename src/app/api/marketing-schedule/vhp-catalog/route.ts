import { canViewMarketingSchedule } from "@/lib/auth/capabilities";
import { RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import type { VhpCampaignCatalog } from "@/lib/marketing-schedule/types";
import { loadVhpCampaignCatalog } from "@/lib/marketing-schedule/vhp-catalog";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface MarketingScheduleVhpCatalogRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  loadCatalog?: (propertyId: string) => Promise<VhpCampaignCatalog>;
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE_PRIVATE_HEADERS });
}

export function createMarketingScheduleVhpCatalogHandlers(deps: MarketingScheduleVhpCatalogRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;
  const loadCatalog = deps.loadCatalog ?? loadVhpCampaignCatalog;

  return {
    async GET(_request?: Request): Promise<Response> {
      void _request;
      const me = await getUser();
      if (!me?.propertyId) {
        return jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401);
      }
      if (!canViewMarketingSchedule(me.username)) {
        return jsonResponse({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE }, 403);
      }

      try {
        const data = await loadCatalog(me.propertyId);
        return jsonResponse({ ok: true, data }, 200);
      } catch (error) {
        console.error(
          "[api/marketing-schedule/vhp-catalog] Gagal memuat katalog VHP:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse(
          { ok: false, error: "Gagal memuat katalog menu dan jenis kamar VHP Cloud." },
          500,
        );
      }
    },
  };
}

const handlers = createMarketingScheduleVhpCatalogHandlers();
export const GET = handlers.GET;
