import { NextResponse, type NextRequest } from "next/server";
import {
  canAccessDml,
  canAccessRestrictedMarketing,
  canTriggerUnifiedSync,
  formatDisplayUsername,
  isDashboardOnlyUser,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateUnifiedSyncCaches } from "@/lib/cache/invalidation";
import { createGithubActions, type GithubActions } from "@/lib/market/github-actions";
import { currentRefresh, filterRefreshStateForUser } from "@/lib/market/refresh-progress";
import {
  buildUnifiedSummary,
  runUnifiedDataSync,
  type UnifiedSyncDeps,
  type UnifiedSyncOutcome,
  type UnifiedSyncScope,
  type UnifiedSyncSourceOutcome,
} from "@/lib/sync/unified-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { getVhpCloudSyncOverview, type VhpCloudSyncOverview } from "@/lib/vhp-cloud/ingest";
import { getLatestVhpWorkflowRun, type VhpWorkflowRunInfo } from "@/lib/vhp-cloud/sync-trigger";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

const PULL_LEASE_MS = 240_000;
const VALID_SCOPES = new Set<UnifiedSyncScope>(["all", "companion"]);

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface UnifiedSyncRouteDeps {
  env?: Record<string, string | undefined>;
  getUser?: () => Promise<CurrentUserInfo>;
  getVhpOverview?: (propertyId: string) => Promise<VhpCloudSyncOverview>;
  getLatestVhpRun?: () => Promise<VhpWorkflowRunInfo | null>;
  githubActions?: GithubActions;
  readQueueRow?: (propertyId: string) => Promise<{
    running_since?: string | null;
    running_by?: string | null;
    pending?: boolean | null;
    last_finished_at?: string | null;
    last_vhp_sync?: unknown;
  } | null>;
  runSync?: (
    params: {
      propertyId: string;
      actorUsername: string;
      scope: UnifiedSyncScope;
      skipTiktok?: boolean;
    },
    deps?: UnifiedSyncDeps,
  ) => Promise<UnifiedSyncOutcome>;
  invalidateAll?: (propertyId: string) => void;
}

function jsonResponse(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: NO_STORE_PRIVATE_HEADERS });
}

function resolveAllowedPropertyId(
  userPropertyId: string,
  env: Record<string, string | undefined>,
): { propertyId: string } | { error: string } {
  const sheetsProp = env.SHEETS_PROPERTY_ID?.trim();
  const marketingProp = env.MARKETING_PROPERTY_ID?.trim();
  const configured = sheetsProp || marketingProp;
  if (configured && configured !== userPropertyId) {
    return { error: "Properti tidak sesuai dengan konfigurasi server." };
  }
  return { propertyId: userPropertyId };
}

function filterSourcesForUser(
  sources: readonly UnifiedSyncSourceOutcome[],
  username: string,
  env: Record<string, string | undefined>,
): UnifiedSyncSourceOutcome[] {
  const showDml = canAccessDml(username, env);
  const showRestricted = canAccessRestrictedMarketing(username, env);
  return sources.filter((src) => {
    if (src.source === "dml" && !showDml) return false;
    if (src.source === "tiktok_ads" && (!showRestricted || src.status === "not_configured")) return false;
    return true;
  });
}

async function defaultReadQueueRow(propertyId: string) {
  const { data, error } = await createAdminClient()
    .from("data_pull_queue")
    .select("running_since, running_by, pending, last_finished_at, last_vhp_sync")
    .eq("property_id", propertyId)
    .maybeSingle();
  if (error) return null;
  return data;
}

export function createUnifiedSyncHandlers(deps: UnifiedSyncRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;

  async function authorize(
    env: Record<string, string | undefined>,
  ): Promise<
    | { ok: false; response: Response }
    | { ok: true; me: NonNullable<CurrentUserInfo>; propertyId: string; username: string }
  > {
    const me = await getUser();
    if (!me?.propertyId || !me.username?.trim()) {
      return {
        ok: false,
        response: jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401),
      };
    }
    if (!canTriggerUnifiedSync(me.username, env)) {
      return {
        ok: false,
        response: jsonResponse(
          {
            ok: false,
            error:
              !isDashboardOnlyUser(me.username, env) && isReadOnlyUser(me.username, env)
                ? READ_ONLY_FORBIDDEN_MESSAGE
                : RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
          },
          403,
        ),
      };
    }
    const prop = resolveAllowedPropertyId(me.propertyId, env);
    if ("error" in prop) {
      return { ok: false, response: jsonResponse({ ok: false, error: prop.error }, 403) };
    }
    return { ok: true, me, propertyId: prop.propertyId, username: me.username.trim().toLowerCase() };
  }

  return {
    /** Status terpadu sinkronisasi VHP Cloud (12 stream), Market Intelligence, & antrean tarik data + `?revalidate=1`. */
    async GET(request?: NextRequest | Request): Promise<Response> {
      const env = deps.env ?? process.env;
      const auth = await authorize(env);
      if (!auth.ok) return auth.response;

      const url = request ? new URL(request.url) : null;
      const shouldRevalidate = url?.searchParams.get("revalidate") === "1";

      try {
        const gh = deps.githubActions ?? createGithubActions({ env });
        const getOverview = deps.getVhpOverview ?? getVhpCloudSyncOverview;
        const getLatestVhp = deps.getLatestVhpRun ?? (() => getLatestVhpWorkflowRun({ env }));
        const readQueue = deps.readQueueRow ?? defaultReadQueueRow;

        const [overview, vhpRun, marketRemoteRun, queueRow] = await Promise.all([
          getOverview(auth.propertyId),
          getLatestVhp().catch(() => null),
          gh.configured ? gh.latestRun().catch(() => null) : Promise.resolve(null),
          readQueue(auth.propertyId).catch(() => null),
        ]);

        if (shouldRevalidate) {
          (deps.invalidateAll ?? invalidateUnifiedSyncCaches)(auth.propertyId);
        }

        const runningSinceMs = queueRow?.running_since ? Date.parse(queueRow.running_since) : NaN;
        const queueRunning = Number.isFinite(runningSinceMs) && Date.now() - runningSinceMs < PULL_LEASE_MS;

        return jsonResponse(
          {
            ok: true,
            revalidated: shouldRevalidate,
            vhp: {
              businessDate: overview.businessDate,
              lastSyncedAt: overview.lastSyncedAt,
              lastChangedAt: overview.lastChangedAt,
              version: overview.version,
              workflowRun: vhpRun,
            },
            market: {
              manualRunAvailable: !env.VERCEL,
              refresh: filterRefreshStateForUser(currentRefresh(), {
                canAccessDml: canAccessDml(auth.username, env),
                canAccessRestrictedMarketing: canAccessRestrictedMarketing(auth.username, env),
              }),
              remoteRun: marketRemoteRun,
            },
            queue: {
              running: queueRunning,
              runningBy: queueRunning && queueRow?.running_by ? formatDisplayUsername(queueRow.running_by) : null,
              pending: Boolean(queueRow?.pending),
            },
          },
          200,
        );
      } catch (err) {
        console.error(
          "[api/sync/all] Gagal memeriksa status sinkronisasi terpadu:",
          err instanceof Error ? err.message : String(err),
        );
        return jsonResponse({ ok: false, error: "Gagal memeriksa status sinkronisasi data." }, 500);
      }
    },

    /** Memicu sinkronisasi terpadu seluruh sumber data (VHP Cloud 12 stream baca-saja, DML, Jadwal Marketing, Pasar, TikTok Ads). */
    async POST(request: NextRequest | Request): Promise<Response> {
      const env = deps.env ?? process.env;
      const auth = await authorize(env);
      if (!auth.ok) return auth.response;

      let scope: UnifiedSyncScope = "all";
      let skipTiktok = false;
      const rawText = await request.text().catch(() => "");
      if (rawText.trim().length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return jsonResponse({ ok: false, error: "Payload JSON tidak valid." }, 400);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return jsonResponse({ ok: false, error: "Payload harus berupa objek JSON." }, 400);
        }
        const obj = parsed as { scope?: unknown; skipTiktok?: unknown };
        if (obj.scope !== undefined) {
          if (typeof obj.scope !== "string" || !VALID_SCOPES.has(obj.scope as UnifiedSyncScope)) {
            return jsonResponse({ ok: false, error: "Parameter scope harus bernilai 'all' atau 'companion'." }, 400);
          }
          scope = obj.scope as UnifiedSyncScope;
        }
        if (obj.skipTiktok !== undefined) {
          if (typeof obj.skipTiktok !== "boolean") {
            return jsonResponse({ ok: false, error: "Parameter skipTiktok harus berupa boolean." }, 400);
          }
          skipTiktok = obj.skipTiktok;
        }
      }

      try {
        const execute = deps.runSync ?? runUnifiedDataSync;
        const outcome = await execute({
          propertyId: auth.propertyId,
          actorUsername: auth.username,
          scope,
          skipTiktok,
        });

        const visibleSources = filterSourcesForUser(outcome.sources, auth.username, env);
        const visibleHasErrors = visibleSources.some((s) => s.status === "error");
        const visibleHasSuccessOrActive = visibleSources.some(
          (s) => s.status === "completed" || s.status === "queued" || s.status === "in_progress" || s.status === "unchanged",
        );
        const visibleOk = visibleSources.length > 0 ? !visibleHasErrors || visibleHasSuccessOrActive : outcome.ok;
        const visibleSummaryText = buildUnifiedSummary({
          sources: visibleSources,
          scheduleSync: outcome.scheduleSync,
          vhpSync: outcome.vhpSync,
          marketSync: outcome.marketSync,
        });

        return jsonResponse(
          {
            ok: visibleOk,
            hasErrors: visibleHasErrors,
            triggeredAt: outcome.triggeredAt,
            scope: outcome.scope,
            mode: outcome.mode,
            hasBackgroundWork: outcome.hasBackgroundWork,
            summaryText: visibleSummaryText,
            sources: visibleSources,
            vhpSync: outcome.vhpSync,
            vhpQueuedBehind: outcome.vhpQueuedBehind,
            marketSync: outcome.marketSync,
            scheduleSync: outcome.scheduleSync
              ? {
                  created: outcome.scheduleSync.created,
                  updated: outcome.scheduleSync.updated,
                  skipped: outcome.scheduleSync.skipped,
                  metaNote: outcome.scheduleSync.metaNote,
                }
              : null,
          },
          visibleOk ? 200 : 502,
        );
      } catch (err) {
        console.error(
          "[api/sync/all] Gagal menjalankan sinkronisasi terpadu:",
          err instanceof Error ? err.message : String(err),
        );
        return jsonResponse({ ok: false, error: "Gagal menjalankan sinkronisasi data terpadu." }, 500);
      }
    },
  };
}

const handlers = createUnifiedSyncHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
