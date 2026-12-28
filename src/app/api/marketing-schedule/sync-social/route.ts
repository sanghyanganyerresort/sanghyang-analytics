import { revalidatePath } from "next/cache";
import {
  MARKETING_SCHEDULE_PATH,
  canAccessDml,
  canAccessRestrictedMarketing,
  canEditMarketingSchedule,
  canViewMarketingSchedule,
  formatDisplayUsername,
  getUserCapabilities,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags, isOutsideNextCacheScopeError } from "@/lib/cache/cached";
import { invalidateUnifiedSyncCaches } from "@/lib/cache/invalidation";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { loadMarketingSchedulePayload } from "@/lib/marketing-schedule/loader";
import { ScheduleConflictError, ScheduleValidationError } from "@/lib/marketing-schedule/repository";
import { syncSocialPromosToSchedule, type SyncSocialPromosResult } from "@/lib/marketing-schedule/social-sync";
import { defaultOutletForUserStores, type MarketingSchedulePayload } from "@/lib/marketing-schedule/types";
import {
  runOperationalSyncSources,
  triggerMarketIntelligenceSync,
  type MarketSyncOutcome,
  type OperationalSyncResult,
} from "@/lib/sync/unified-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface ScheduleExternalSyncResult {
  operational: OperationalSyncResult;
  marketSync: MarketSyncOutcome;
}

export interface MarketingScheduleSyncRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  syncSocial?: (propertyId: string, actorUsername: string) => Promise<SyncSocialPromosResult>;
  loadPayload?: (params: Parameters<typeof loadMarketingSchedulePayload>[0]) => Promise<MarketingSchedulePayload>;
  invalidate?: (propertyId: string) => void;
  /** Memicu penarikan VHP Cloud 12 stream, Google Sheet DML, Market Intelligence, & TikTok Ads bersamaan. */
  triggerExternalSync?: (propertyId: string, actorUsername: string) => Promise<ScheduleExternalSyncResult>;
}

async function defaultTriggerExternalSync(
  propertyId: string,
  actorUsername: string,
): Promise<ScheduleExternalSyncResult> {
  const operationalParams = {
    propertyId,
    actorUsername,
    includeVhpAndDml: true,
    includeSchedule: false,
    includeTiktok: true,
  };
  let operational: OperationalSyncResult;
  let marketSync: MarketSyncOutcome;
  if (!process.env.VERCEL) {
    // Di komputer lokal, selesaikan worker VHP Cloud & DML lebih dulu sebelum Chromium market scrape berjalan
    // agar anggaran RAM 14 GiB terjaga (1 proses berat sekaligus) dan Knowledge Graph membaca data VHP segar.
    operational = await runOperationalSyncSources(operationalParams);
    marketSync = await triggerMarketIntelligenceSync(propertyId);
  } else {
    [operational, marketSync] = await Promise.all([
      runOperationalSyncSources(operationalParams),
      triggerMarketIntelligenceSync(propertyId),
    ]);
  }
  invalidateUnifiedSyncCaches(propertyId);
  return { operational, marketSync };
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
  const triggerExternalSync = deps.triggerExternalSync;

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
        const [synced, external] = await Promise.all([
          syncSocial(me.propertyId, me.username),
          triggerExternalSync
            ? triggerExternalSync(me.propertyId, me.username).catch((err: unknown): ScheduleExternalSyncResult => ({
                operational: {
                  sources: [
                    {
                      source: "vhp_cloud",
                      label: "VHP Cloud (12 Stream Baca-Saja)",
                      status: "error",
                      message: err instanceof Error ? err.message : "Gagal memicu penarikan VHP Cloud.",
                    },
                  ],
                  vhpSync: { state: "error" },
                  vhpQueuedBehind: null,
                  sheetResults: [],
                  scheduleSync: null,
                  tiktokSync: { state: "not_configured", message: "TikTok Ads API dilewati." },
                },
                marketSync: {
                  state: "error",
                  mode: process.env.VERCEL ? "remote" : "local-all",
                  message: err instanceof Error ? err.message : "Gagal memicu pembaruan data pasar.",
                },
              }))
            : Promise.resolve<ScheduleExternalSyncResult | null>(null),
        ]);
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

        const showDml = canAccessDml(me.username);
        const showRestricted = canAccessRestrictedMarketing(me.username);
        const visibleExternalSources = external
          ? external.operational.sources.filter((src) => {
              if (src.source === "dml" && !showDml) return false;
              if (src.source === "tiktok_ads" && (!showRestricted || src.status === "not_configured")) return false;
              return true;
            })
          : undefined;

        return jsonResponse(
          {
            ok: true,
            created: synced.created,
            updated: synced.updated,
            skipped: synced.skipped,
            metaNote: synced.metaNote ?? data.socialMeta.metaNote,
            data,
            ...(external
              ? {
                  vhpSync: external.operational.vhpSync,
                  vhpQueuedBehind: external.operational.vhpQueuedBehind,
                  marketSync: external.marketSync,
                  externalSources: visibleExternalSources,
                }
              : {}),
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

const handlers = createMarketingScheduleSyncHandlers({
  triggerExternalSync: defaultTriggerExternalSync,
});
export const POST = handlers.POST;
