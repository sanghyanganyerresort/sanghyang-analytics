import { revalidatePath } from "next/cache";
import {
  MARKETING_SCHEDULE_PATH,
  canEditMarketingSchedule,
  canViewMarketingSchedule,
  formatDisplayUsername,
  getUserCapabilities,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags, isOutsideNextCacheScopeError } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { loadMarketingSchedulePayload } from "@/lib/marketing-schedule/loader";
import { ScheduleConflictError, ScheduleValidationError } from "@/lib/marketing-schedule/repository";
import { syncSocialPromosToSchedule, type SyncSocialPromosResult } from "@/lib/marketing-schedule/social-sync";
import { defaultOutletForUserStores, type MarketingSchedulePayload } from "@/lib/marketing-schedule/types";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface MarketingScheduleSyncRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  syncSocial?: (propertyId: string, actorUsername: string) => Promise<SyncSocialPromosResult>;
  loadPayload?: (params: Parameters<typeof loadMarketingSchedulePayload>[0]) => Promise<MarketingSchedulePayload>;
  invalidate?: (propertyId: string) => void;
}

function defaultInvalidate(propertyId: string): void {
  invalidateTags(INVALIDATION_GROUPS.forMarketingScheduleMutation(propertyId));
  try {
    revalidatePath(MARKETING_SCHEDULE_PATH);
  } catch (error) {
    if (!isOutsideNextCacheScopeError(error)) throw error;
  }
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE_PRIVATE_HEADERS });
}

export function createMarketingScheduleSyncHandlers(deps: MarketingScheduleSyncRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;
  const syncSocial = deps.syncSocial ?? syncSocialPromosToSchedule;
  const loadPayload = deps.loadPayload ?? loadMarketingSchedulePayload;
  const invalidate = deps.invalidate ?? defaultInvalidate;

  return {
    async POST(_request: Request): Promise<Response> {
      void _request;
      const me = await getUser();
      if (!me?.propertyId) {
        return jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401);
      }
      if (!canViewMarketingSchedule(me.username)) {
        return jsonResponse({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE }, 403);
      }
      if (!canEditMarketingSchedule(me.username)) {
        return jsonResponse(
          {
            ok: false,
            error: isReadOnlyUser(me.username) ? READ_ONLY_FORBIDDEN_MESSAGE : RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
          },
          403,
        );
      }

      try {
        const synced = await syncSocial(me.propertyId, me.username);
        invalidate(me.propertyId);

        const caps = getUserCapabilities(me.username);
        const displayName = formatDisplayUsername(me.username);
        const defaultOutletKey = defaultOutletForUserStores(caps.allowedDataSheetTabs, me.username);

        const data = await loadPayload({
          propertyId: me.propertyId,
          username: me.username,
          displayName,
          canEdit: caps.canEditMarketingSchedule,
          defaultOutletKey,
          includeLiveMeta: true,
          preloadedCollected: synced.collected,
        });

        return jsonResponse(
          {
            ok: true,
            created: synced.created,
            updated: synced.updated,
            skipped: synced.skipped,
            metaNote: synced.metaNote ?? data.socialMeta.metaNote,
            data,
          },
          200,
        );
      } catch (error) {
        if (error instanceof ScheduleValidationError) {
          return jsonResponse({ ok: false, error: error.message }, 400);
        }
        if (error instanceof ScheduleConflictError) {
          return jsonResponse({ ok: false, error: error.message }, 409);
        }
        console.error(
          "[api/marketing-schedule/sync-social] Gagal sinkronisasi promo sosmed:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal menyinkronkan promo media sosial ke Jadwal Marketing." }, 500);
      }
    },
  };
}

const handlers = createMarketingScheduleSyncHandlers();
export const POST = handlers.POST;
