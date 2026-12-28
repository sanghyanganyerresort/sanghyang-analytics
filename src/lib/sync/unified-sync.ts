import "server-only";

import { after } from "next/server";
import {
  canAccessRestrictedMarketing,
  formatDisplayUsername,
} from "@/lib/auth/capabilities";
import { invalidateMarketRefreshCaches, invalidateUnifiedSyncCaches } from "@/lib/cache/invalidation";
import { ProductionWriteBlockedError } from "@/lib/db";
import { todayISO } from "@/lib/format-date";
import type { FullRefreshResult } from "@/lib/market/full-refresh";
import { createGithubActions, WorkflowDispatchRefused, type GithubActions } from "@/lib/market/github-actions";
import {
  beginRefresh,
  currentRefresh,
  endRefresh,
  isRefreshRunning,
  storeReporter,
  type RefreshReporter,
} from "@/lib/market/refresh-progress";
import { ensureSourceForJob } from "@/lib/market/scrape-log";
import { addDays } from "@/lib/marketing/metrics";
import { clearOutletPromoMetaMemo } from "@/lib/marketing/outlet-promo-audit-data";
import { fetchTikTokApiSnapshot, hasTikTokApiCredentials } from "@/lib/marketing/tiktok-ads";
import { syncSocialPromosToSchedule, type SyncSocialPromosResult } from "@/lib/marketing-schedule/social-sync";
import { syncAllSheets, type SourceSyncResult } from "@/lib/sheets/sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getVhpCloudSyncOverview, type VhpCloudSyncOverview } from "@/lib/vhp-cloud/ingest";
import {
  getLatestVhpWorkflowRun,
  triggerVhpCloudSyncForDataSheets,
  type RecentVhpDispatchContext,
  type VhpCloudSyncTriggerOutcome,
  type VhpSyncDispatchState,
  type VhpWorkflowRunInfo,
} from "@/lib/vhp-cloud/sync-trigger";

export type UnifiedSyncScope = "all" | "companion" | "operational_only";

export type UnifiedSyncSourceKey =
  | "vhp_cloud"
  | "dml"
  | "marketing_schedule"
  | "market_intelligence"
  | "tiktok_ads";

export type UnifiedSyncItemStatus =
  | "completed"
  | "queued"
  | "in_progress"
  | "unchanged"
  | "not_configured"
  | "error";

export interface UnifiedSyncSourceOutcome {
  source: UnifiedSyncSourceKey;
  label: string;
  status: UnifiedSyncItemStatus;
  message: string;
}

export interface MarketSyncOutcome {
  state: "running" | "queued" | "in_progress" | "completed" | "not_configured" | "error";
  mode: "local-all" | "remote";
  message: string;
  refreshStartedAt?: string | null;
}

export interface TikTokSyncOutcome {
  state: "completed" | "not_configured" | "error";
  message: string;
}

export interface OperationalSyncResult {
  sources: UnifiedSyncSourceOutcome[];
  vhpSync: VhpSyncDispatchState;
  vhpQueuedBehind: string | null;
  sheetResults: SourceSyncResult[];
  scheduleSync: SyncSocialPromosResult | null;
  tiktokSync: TikTokSyncOutcome;
}

export interface UnifiedSyncOutcome extends OperationalSyncResult {
  ok: boolean;
  hasErrors: boolean;
  triggeredAt: string;
  propertyId: string;
  scope: UnifiedSyncScope;
  mode: "local" | "remote";
  marketSync: MarketSyncOutcome;
  hasBackgroundWork: boolean;
  summaryText: string;
}

interface LocalHeavyState {
  vhpWorkerPromise: Promise<unknown> | null;
  chromiumPromise: Promise<unknown> | null;
}

const localHeavyHolder = globalThis as unknown as { __sanghyangLocalHeavy?: LocalHeavyState };

function localHeavyState(): LocalHeavyState {
  localHeavyHolder.__sanghyangLocalHeavy ??= {
    vhpWorkerPromise: null,
    chromiumPromise: null,
  };
  return localHeavyHolder.__sanghyangLocalHeavy;
}

/** Menunggu worker lokal VHP Cloud yang sedang berjalan di proses ini selesai sebelum Chromium scrape dijalankan. */
export async function waitForLocalVhpWorkerIdle(): Promise<void> {
  const pending = localHeavyState().vhpWorkerPromise;
  if (pending) {
    await pending.catch(() => undefined);
  }
}

/** Menunggu Chromium `runFullRefresh` lokal selesai sebelum memulai worker VHP lokal terpisah (menjaga anggaran RAM 14 GiB). */
export async function waitForLocalChromiumIdle(): Promise<void> {
  const pending = localHeavyState().chromiumPromise;
  if (pending) {
    await pending.catch(() => undefined);
  }
}

/** Mendaftarkan promise eksekusi Chromium lokal agar panggilan lintas endpoint tidak menjalankan 2 proses berat bersamaan. */
export function trackLocalChromiumTask<T>(task: Promise<T>): Promise<T> {
  const state = localHeavyState();
  state.chromiumPromise = task;
  void task.finally(() => {
    if (state.chromiumPromise === task) state.chromiumPromise = null;
  });
  return task;
}

type QueueBeginResult =
  | { state: "started"; leaseToken: string | null }
  | { state: "queued"; runningBy: string | null }
  | { state: "error"; error: string };

export interface UnifiedSyncDeps {
  env?: Record<string, string | undefined>;
  manualRunAvailable?: () => boolean;
  triggerVhp?: (
    propertyId: string,
    opts?: { recentDispatch?: RecentVhpDispatchContext | null },
  ) => Promise<VhpCloudSyncTriggerOutcome>;
  getVhpOverview?: (propertyId: string) => Promise<VhpCloudSyncOverview>;
  getLatestVhpRun?: () => Promise<VhpWorkflowRunInfo | null>;
  syncSheets?: (propertyId: string) => Promise<SourceSyncResult[]>;
  syncScheduleSocial?: (propertyId: string, actorUsername: string) => Promise<SyncSocialPromosResult>;
  syncTikTokAds?: (propertyId: string, actorUsername: string) => Promise<TikTokSyncOutcome>;
  githubActions?: GithubActions;
  ensureNewsSource?: () => Promise<void>;
  runFullRefresh?: () => Promise<FullRefreshResult>;
  invalidateAll?: (propertyId: string) => void;
  scheduleBackground?: (task: Promise<unknown>) => void;
  beginPullQueue?: (propertyId: string, username: string) => Promise<QueueBeginResult>;
  finishPullQueue?: (params: {
    propertyId: string;
    leaseToken: string | null;
    succeeded: boolean;
    error: string | null;
    vhpSync: VhpSyncDispatchState | null;
  }) => Promise<void>;
  reporter?: RefreshReporter;
}

function serializeVhpSnapshot(vhpSync: VhpSyncDispatchState | null) {
  if (!vhpSync) return null;
  return {
    state: vhpSync.state,
    runId: typeof vhpSync.runId === "number" ? vhpSync.runId : null,
    beforeRunId: typeof vhpSync.beforeRunId === "number" ? vhpSync.beforeRunId : null,
    beforeLastSyncedAt: typeof vhpSync.beforeLastSyncedAt === "string" ? vhpSync.beforeLastSyncedAt : null,
  };
}

function defaultManualRunAvailable(env: Record<string, string | undefined>): boolean {
  return !env.VERCEL;
}

async function defaultBeginPullQueue(propertyId: string, username: string): Promise<QueueBeginResult> {
  const admin = createAdminClient();
  const begin = await admin.rpc("data_pull_begin", { p_property: propertyId, p_username: username });
  if (begin.error) {
    return { state: "error", error: `Antrean tarik data gagal dibaca: ${begin.error.message}` };
  }
  const data = begin.data as { state?: string; running_by?: string | null; lease_token?: string | null } | null;
  if (data?.state === "queued") {
    return {
      state: "queued",
      runningBy: data.running_by ? formatDisplayUsername(data.running_by) : null,
    };
  }
  return {
    state: "started",
    leaseToken: typeof data?.lease_token === "string" ? data.lease_token : null,
  };
}

async function defaultFinishPullQueue(params: {
  propertyId: string;
  leaseToken: string | null;
  succeeded: boolean;
  error: string | null;
  vhpSync: VhpSyncDispatchState | null;
}): Promise<void> {
  const admin = createAdminClient();
  await admin.rpc("data_pull_finish", {
    p_property: params.propertyId,
    p_allow_rerun: false,
    p_lease_token: params.leaseToken,
    p_succeeded: params.succeeded,
    p_error: params.error ? params.error.slice(0, 300) : null,
    p_vhp_sync: params.succeeded ? serializeVhpSnapshot(params.vhpSync) : null,
  });
}

async function defaultSyncTikTokAds(
  propertyId: string,
  actorUsername: string,
  env: Record<string, string | undefined>,
): Promise<TikTokSyncOutcome> {
  if (!hasTikTokApiCredentials(env as NodeJS.ProcessEnv)) {
    return {
      state: "not_configured",
      message: "TikTok Ads API belum dikonfigurasi (pembaruan melalui unggah laporan).",
    };
  }
  if (!canAccessRestrictedMarketing(actorUsername, env)) {
    return {
      state: "not_configured",
      message: "Sinkronisasi TikTok Ads API dilewati untuk tingkat akses akun ini.",
    };
  }
  const today = todayISO();
  const from = addDays(today, -30);
  try {
    const snap = await fetchTikTokApiSnapshot(env as NodeJS.ProcessEnv, from, today);
    const supabase = await createClient();
    const [{ error: reportErr }, { error: advErr }] = await Promise.all([
      supabase.rpc("upsert_tiktok_ads_report", {
        p_daily: snap.daily,
        p_campaigns: snap.campaigns,
        p_source: "api",
      }),
      supabase.from("tiktok_ads_account_state").upsert(
        {
          property_id: propertyId,
          advertiser_id: snap.advertiser.advertiserId,
          advertiser_name: snap.advertiser.advertiserName,
          balance: snap.advertiser.balance,
          currency: snap.advertiser.currency,
          source: "api",
          observed_at: new Date().toISOString(),
        },
        { onConflict: "property_id" },
      ),
    ]);
    if (reportErr || advErr) {
      return {
        state: "error",
        message: `Gagal menyimpan tarikan API TikTok: ${(reportErr ?? advErr)!.message}`,
      };
    }
    return {
      state: "completed",
      message: `TikTok Ads API diperbarui (${snap.campaigns.length} kampanye, ${snap.daily.length} baris harian).`,
    };
  } catch (err) {
    return {
      state: "error",
      message: err instanceof Error ? err.message : "Gagal menarik laporan TikTok Ads API.",
    };
  }
}

function mapVhpStatus(outcome: VhpCloudSyncTriggerOutcome): UnifiedSyncItemStatus {
  if (outcome.vhpSync.state === "queued") return "queued";
  if (outcome.vhpSync.state === "in_progress") return "in_progress";
  if (outcome.vhpSync.state === "not_configured") return "not_configured";
  if (outcome.vhpSync.state === "error" || outcome.result.status === "error") return "error";
  if (outcome.result.status === "unchanged") return "unchanged";
  return "completed";
}

function mapDmlStatus(results: readonly SourceSyncResult[]): { status: UnifiedSyncItemStatus; message: string } {
  if (results.length === 0) {
    return { status: "not_configured", message: "Sumber Google Sheet DML belum dikonfigurasi." };
  }
  const err = results.find((r) => r.status === "error");
  if (err) {
    return { status: "error", message: `${err.label}: ${err.message}` };
  }
  const changed = results.filter((r) => r.status === "changed");
  if (changed.length > 0) {
    return { status: "completed", message: changed.map((r) => r.message).join("; ") };
  }
  const configured = results.filter((r) => r.status !== "not_configured");
  if (configured.length === 0) {
    return { status: "not_configured", message: results[0].message };
  }
  return { status: "unchanged", message: configured.map((r) => r.message).join("; ") };
}

function defaultScheduleBackground(task: Promise<unknown>): void {
  try {
    after(() => task);
  } catch {
    // Di luar lingkup request Next.js (misalnya unit test), biarkan promise tetap berjalan terkelola.
    void task;
  }
}

/**
 * Menjalankan sinkronisasi operasional lintas sumber:
 * 1) VHP Cloud (12 stream penuh, 100% baca-saja) + 2) Google Sheet DML (diserialisasi lewat `data_pull_queue`)
 * 3) Jadwal Marketing — promo & event media sosial + Meta IG segar (`clearOutletPromoMetaMemo`)
 * 4) TikTok Ads API (hanya bila kredensial terpasang & pengguna berizin Marketing penuh).
 *
 * Setiap sumber diisolasi sehingga galat pada satu sumber tidak menghalangi sumber lain,
 * namun seluruh kegagalan tetap dilaporkan jujur (Zero Fallback).
 */
export async function runOperationalSyncSources(
  params: {
    propertyId: string;
    actorUsername: string;
    includeVhpAndDml?: boolean;
    includeSchedule?: boolean;
    includeTiktok?: boolean;
    recentDispatch?: RecentVhpDispatchContext | null;
  },
  deps: UnifiedSyncDeps = {},
): Promise<OperationalSyncResult> {
  const env = deps.env ?? process.env;
  const includeVhpAndDml = params.includeVhpAndDml ?? true;
  const includeSchedule = params.includeSchedule ?? true;
  const includeTiktok = params.includeTiktok ?? true;
  const reporter = deps.reporter;

  const sources: UnifiedSyncSourceOutcome[] = [];
  let vhpSync: VhpSyncDispatchState = { state: "not_configured" };
  let vhpQueuedBehind: string | null = null;
  let sheetResults: SourceSyncResult[] = [];
  let scheduleSync: SyncSocialPromosResult | null = null;
  let tiktokSync: TikTokSyncOutcome = {
    state: "not_configured",
    message: "TikTok Ads API belum dikonfigurasi.",
  };

  const normalizedActor = params.actorUsername.trim().toLowerCase();

  const isLocal = (deps.manualRunAvailable ?? (() => defaultManualRunAvailable(env)))();

  const vhpAndDmlPromise = (async () => {
    if (!includeVhpAndDml) return;
    if (isLocal && !reporter) {
      // Hindari menjalankan worker lokal VHP Cloud bersamaan dengan Chromium scrape lokal (batas RAM 14 GiB).
      await waitForLocalChromiumIdle();
    }
    reporter?.step("vhp_cloud", "berjalan", "Memulai penarikan 12 stream VHP Cloud (baca-saja)...");
    reporter?.step("google_sheets", "berjalan", "Memeriksa pembaruan Google Sheet DML...");

    const beginQueue = deps.beginPullQueue ?? defaultBeginPullQueue;
    const finishQueue = deps.finishPullQueue ?? defaultFinishPullQueue;
    const queueState = await beginQueue(params.propertyId, normalizedActor).catch((err: unknown) => ({
      state: "error" as const,
      error: err instanceof Error ? err.message : "Antrean tarik data gagal dibaca.",
    }));

    if (queueState.state === "queued") {
      vhpQueuedBehind = queueState.runningBy;
      const getOverview = deps.getVhpOverview ?? getVhpCloudSyncOverview;
      const getLatestRun = deps.getLatestVhpRun ?? (() => getLatestVhpWorkflowRun({ env }));
      const [overview, latestRun] = await Promise.all([
        getOverview(params.propertyId).catch(() => null),
        getLatestRun().catch(() => null),
      ]);
      const activeRunId =
        latestRun && latestRun.status !== "completed" && typeof latestRun.id === "number" ? latestRun.id : undefined;
      vhpSync = {
        state: "in_progress",
        beforeLastSyncedAt: overview?.lastSyncedAt ?? null,
        beforeRunId: activeRunId === undefined ? (latestRun?.id ?? null) : null,
        ...(activeRunId !== undefined ? { runId: activeRunId } : {}),
        ...(latestRun?.htmlUrl ? { workflowUrl: latestRun.htmlUrl } : {}),
      };
      const queuedMsg = vhpQueuedBehind
        ? `Tarikan VHP Cloud & DML sedang berjalan oleh ${vhpQueuedBehind}; halaman akan ikut diperbarui setelah selesai.`
        : "Tarikan VHP Cloud & DML dari akun lain sedang berjalan; halaman akan ikut diperbarui setelah selesai.";
      sources.push({
        source: "vhp_cloud",
        label: "VHP Cloud (12 Stream Baca-Saja)",
        status: "in_progress",
        message: queuedMsg,
      });
      sources.push({
        source: "dml",
        label: "Google Sheet DML",
        status: "in_progress",
        message: queuedMsg,
      });
      reporter?.step("vhp_cloud", "sebagian", queuedMsg);
      reporter?.step("google_sheets", "dilewati", queuedMsg);
      return;
    }

    if (queueState.state === "error") {
      vhpSync = { state: "error" };
      sources.push({
        source: "vhp_cloud",
        label: "VHP Cloud (12 Stream Baca-Saja)",
        status: "error",
        message: queueState.error,
      });
      sources.push({
        source: "dml",
        label: "Google Sheet DML",
        status: "error",
        message: queueState.error,
      });
      reporter?.step("vhp_cloud", "gagal", queueState.error);
      reporter?.step("google_sheets", "gagal", queueState.error);
      return;
    }

    const leaseToken = queueState.leaseToken;
    const hasQueueLock = true;

    const configuredSheetsProp = env.SHEETS_PROPERTY_ID?.trim();
    const shouldPullDml = Boolean(configuredSheetsProp && configuredSheetsProp === params.propertyId);

    let vhpOutcome: VhpCloudSyncTriggerOutcome | null = null;
    let dmlError: string | null = null;
    let vhpError: string | null = null;

    try {
      const triggerVhp =
        deps.triggerVhp ??
        ((pid: string, opts?: { recentDispatch?: RecentVhpDispatchContext | null }) =>
          triggerVhpCloudSyncForDataSheets(pid, { env, recentDispatch: opts?.recentDispatch }));
      const runSheets = deps.syncSheets ?? syncAllSheets;

      const vhpCall = triggerVhp(
        params.propertyId,
        params.recentDispatch ? { recentDispatch: params.recentDispatch } : undefined,
      );
      if (isLocal) {
        const heavy = localHeavyState();
        heavy.vhpWorkerPromise = vhpCall;
        void vhpCall.finally(() => {
          if (heavy.vhpWorkerPromise === vhpCall) heavy.vhpWorkerPromise = null;
        });
      }

      const [vhpSettled, dmlSettled] = await Promise.allSettled([
        vhpCall,
        shouldPullDml
          ? runSheets(params.propertyId)
          : Promise.resolve<SourceSyncResult[]>([
              {
                source: "dml",
                label: "DML Pembelian Outlet",
                status: configuredSheetsProp ? "error" : "not_configured",
                message: configuredSheetsProp
                  ? "Google Sheet DML bukan milik properti ini."
                  : "SHEETS_PROPERTY_ID belum diisi di server.",
              },
            ]),
      ]);

      if (vhpSettled.status === "fulfilled") {
        vhpOutcome = vhpSettled.value;
        vhpSync = vhpOutcome.vhpSync;
        const vhpStatus = mapVhpStatus(vhpOutcome);
        if (vhpStatus === "error") vhpError = vhpOutcome.result.message;
        sources.push({
          source: "vhp_cloud",
          label: "VHP Cloud (12 Stream Baca-Saja)",
          status: vhpStatus,
          message: vhpOutcome.result.message,
        });
        reporter?.step(
          "vhp_cloud",
          vhpStatus === "error"
            ? "gagal"
            : vhpStatus === "not_configured"
              ? "dilewati"
              : vhpStatus === "queued" || vhpStatus === "in_progress"
                ? "sebagian"
                : "berhasil",
          vhpOutcome.result.message,
        );
      } else {
        vhpError =
          vhpSettled.reason instanceof Error
            ? vhpSettled.reason.message
            : "Gagal menjalankan sinkronisasi VHP Cloud.";
        vhpSync = { state: "error" };
        sources.push({
          source: "vhp_cloud",
          label: "VHP Cloud (12 Stream Baca-Saja)",
          status: "error",
          message: vhpError,
        });
        reporter?.step("vhp_cloud", "gagal", vhpError);
      }

      if (dmlSettled.status === "fulfilled") {
        sheetResults = dmlSettled.value;
        const mapped = mapDmlStatus(sheetResults);
        if (mapped.status === "error") dmlError = mapped.message;
        sources.push({
          source: "dml",
          label: "Google Sheet DML",
          status: mapped.status,
          message: mapped.message,
        });
        reporter?.step(
          "google_sheets",
          mapped.status === "error" ? "gagal" : mapped.status === "not_configured" ? "dilewati" : "berhasil",
          mapped.message,
        );
      } else {
        dmlError =
          dmlSettled.reason instanceof Error
            ? dmlSettled.reason.message
            : "Gagal menarik Google Sheet DML.";
        sheetResults = [
          {
            source: "dml",
            label: "DML Pembelian Outlet",
            status: "error",
            message: dmlError,
          },
        ];
        sources.push({
          source: "dml",
          label: "Google Sheet DML",
          status: "error",
          message: dmlError,
        });
        reporter?.step("google_sheets", "gagal", dmlError);
      }
    } finally {
      if (hasQueueLock) {
        const combinedErr = [vhpError, dmlError].filter(Boolean).join("; ") || null;
        try {
          await finishQueue({
            propertyId: params.propertyId,
            leaseToken,
            succeeded: combinedErr === null,
            error: combinedErr,
            vhpSync: combinedErr === null ? vhpSync : null,
          });
        } catch {
          // Jangan menimpa hasil/galat utama bila pelepasan kunci gagal.
        }
      }
    }
  })();

  const schedulePromise = (async () => {
    if (!includeSchedule) return;
    reporter?.step("jadwal_marketing", "berjalan", "Menyinkronkan promo media sosial ke Jadwal Marketing...");
    try {
      clearOutletPromoMetaMemo();
      const runScheduleSync = deps.syncScheduleSocial ?? syncSocialPromosToSchedule;
      scheduleSync = await runScheduleSync(params.propertyId, normalizedActor);
      const msg =
        scheduleSync.created > 0 || scheduleSync.updated > 0
          ? `${scheduleSync.created} baru, ${scheduleSync.updated} diperbarui, ${scheduleSync.skipped} sesuai.`
          : `${scheduleSync.skipped} promo media sosial sudah sesuai.`;
      sources.push({
        source: "marketing_schedule",
        label: "Jadwal Marketing (Promo Sosmed & Meta IG)",
        status: scheduleSync.created > 0 || scheduleSync.updated > 0 ? "completed" : "unchanged",
        message: scheduleSync.metaNote ? `${msg} (${scheduleSync.metaNote})` : msg,
      });
      reporter?.step("jadwal_marketing", "berhasil", msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Gagal menyinkronkan promo media sosial ke Jadwal Marketing.";
      sources.push({
        source: "marketing_schedule",
        label: "Jadwal Marketing (Promo Sosmed & Meta IG)",
        status: "error",
        message: msg,
      });
      reporter?.step("jadwal_marketing", "gagal", msg);
    }
  })();

  const tiktokPromise = (async () => {
    if (!includeTiktok) return;
    const runTikTok =
      deps.syncTikTokAds ?? ((pid: string, actor: string) => defaultSyncTikTokAds(pid, actor, env));
    const configured = deps.syncTikTokAds !== undefined || hasTikTokApiCredentials(env as NodeJS.ProcessEnv);
    if (!configured) {
      tiktokSync = {
        state: "not_configured",
        message: "TikTok Ads API belum dikonfigurasi (pembaruan melalui unggah laporan).",
      };
      return;
    }
    reporter?.step("tiktok_ads", "berjalan", "Menarik laporan iklan TikTok Ads API...");
    try {
      tiktokSync = await runTikTok(params.propertyId, normalizedActor);
      sources.push({
        source: "tiktok_ads",
        label: "TikTok Ads API",
        status: tiktokSync.state === "completed" ? "completed" : tiktokSync.state === "not_configured" ? "not_configured" : "error",
        message: tiktokSync.message,
      });
      reporter?.step(
        "tiktok_ads",
        tiktokSync.state === "completed" ? "berhasil" : tiktokSync.state === "not_configured" ? "dilewati" : "gagal",
        tiktokSync.message,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal menarik laporan TikTok Ads API.";
      tiktokSync = { state: "error", message: msg };
      sources.push({
        source: "tiktok_ads",
        label: "TikTok Ads API",
        status: "error",
        message: msg,
      });
      reporter?.step("tiktok_ads", "gagal", msg);
    }
  })();

  await Promise.all([vhpAndDmlPromise, schedulePromise, tiktokPromise]);

  return {
    sources,
    vhpSync,
    vhpQueuedBehind,
    sheetResults,
    scheduleSync,
    tiktokSync,
  };
}

/**
 * Memicu pembaruan penuh Market Intelligence (6 outlet + Knowledge Graph):
 * - Di produksi (Vercel): mengirim `workflow_dispatch` ke `nightly-market-scrape.yml` (dedup 409/429 tanpa galat palsu).
 * - Di komputer lokal: memulai `runFullRefresh("lokal", storeReporter, ...)` secara asinkron di latar dengan aliran SSE.
 */
export async function triggerMarketIntelligenceSync(
  propertyId: string,
  deps: UnifiedSyncDeps = {},
): Promise<MarketSyncOutcome> {
  const env = deps.env ?? process.env;
  const isLocal = (deps.manualRunAvailable ?? (() => defaultManualRunAvailable(env)))();

  if (!isLocal) {
    const gh = deps.githubActions ?? createGithubActions({ env });
    try {
      await gh.dispatch();
      return {
        state: "queued",
        mode: "remote",
        message: "Pembaruan penuh data pasar (6 outlet & Knowledge Graph) dimulai di latar.",
      };
    } catch (error) {
      if (error instanceof WorkflowDispatchRefused) {
        if (error.httpStatus === 409) {
          return {
            state: "in_progress",
            mode: "remote",
            message: "Pembaruan data pasar (6 outlet) sedang berjalan di latar.",
          };
        }
        if (error.httpStatus === 429) {
          return {
            state: "completed",
            mode: "remote",
            message: error.message,
          };
        }
        if (error.httpStatus === 503) {
          return {
            state: "not_configured",
            mode: "remote",
            message: error.message,
          };
        }
        return {
          state: "error",
          mode: "remote",
          message: error.message,
        };
      }
      return {
        state: "error",
        mode: "remote",
        message: error instanceof Error ? error.message : "Gagal memicu pembaruan data pasar.",
      };
    }
  }

  if (isRefreshRunning()) {
    return {
      state: "in_progress",
      mode: "local-all",
      message: "Pembaruan data pasar lokal (6 outlet & Knowledge Graph) sedang berjalan di latar.",
      refreshStartedAt: currentRefresh()?.startedAt ?? null,
    };
  }

  const ensureNews = deps.ensureNewsSource ?? (async () => {
    await ensureSourceForJob("news");
  });
  try {
    await ensureNews();
  } catch (error) {
    if (error instanceof ProductionWriteBlockedError) {
      return {
        state: "error",
        mode: "local-all",
        message: "Basis data menolak penulisan (basis data produksi tanpa izin tulis), jadi pembaruan pasar tidak dijalankan.",
      };
    }
    return {
      state: "error",
      mode: "local-all",
      message: error instanceof Error ? error.message : "Sumber berita pasar tidak dapat disiapkan.",
    };
  }

  const started = beginRefresh("lokal");
  const runRefresh =
    deps.runFullRefresh ??
    (async () =>
      (await import("@/lib/market/full-refresh")).runFullRefresh("lokal", storeReporter, {
        forceDynamicRefresh: true,
        include14NightRoomRates: true,
      }));
  const invalidate = deps.invalidateAll ?? ((pid: string) => {
    invalidateMarketRefreshCaches(pid);
    invalidateUnifiedSyncCaches(pid);
  });

  const task = trackLocalChromiumTask(
    waitForLocalVhpWorkerIdle()
      .then(() => runRefresh())
      .then(
        (res) => Boolean(res.failed),
        () => true,
      )
      .then((failed) => {
        invalidate(propertyId);
        endRefresh(failed);
      }),
  );

  (deps.scheduleBackground ?? defaultScheduleBackground)(task);

  return {
    state: "running",
    mode: "local-all",
    message: "Pembaruan penuh data pasar lokal (6 outlet & Knowledge Graph) dimulai di latar.",
    refreshStartedAt: started.startedAt,
  };
}

function marketSourceOutcome(marketSync: MarketSyncOutcome): UnifiedSyncSourceOutcome {
  const status: UnifiedSyncItemStatus =
    marketSync.state === "running" || marketSync.state === "in_progress"
      ? "in_progress"
      : marketSync.state === "queued"
        ? "queued"
        : marketSync.state === "completed"
          ? "unchanged"
          : marketSync.state === "not_configured"
            ? "not_configured"
            : "error";
  return {
    source: "market_intelligence",
    label: "Data Pasar (6 Outlet & Knowledge Graph)",
    status,
    message: marketSync.message,
  };
}

export function buildUnifiedSummary(params: {
  sources: readonly UnifiedSyncSourceOutcome[];
  scheduleSync: Pick<SyncSocialPromosResult, "created" | "updated" | "skipped"> | null;
  vhpSync: VhpSyncDispatchState;
  marketSync: MarketSyncOutcome;
}): string {
  const parts: string[] = [];
  const vhpSrc = params.sources.find((s) => s.source === "vhp_cloud");
  if (vhpSrc) {
    if (params.vhpSync.state === "queued" || params.vhpSync.state === "in_progress") {
      parts.push("VHP Cloud (12 stream) sedang ditarik di latar");
    } else if (vhpSrc.status === "completed") {
      parts.push("VHP Cloud diperbarui");
    } else if (vhpSrc.status === "unchanged") {
      parts.push(`VHP Cloud: ${vhpSrc.message.replace(/\.$/, "")}`);
    } else if (vhpSrc.status === "error") {
      parts.push(`VHP Cloud gagal (${vhpSrc.message})`);
    }
  }

  if (params.scheduleSync) {
    const { created, updated, skipped } = params.scheduleSync;
    if (created > 0 || updated > 0) {
      parts.push(`Jadwal Marketing: ${created} baru, ${updated} diperbarui (${skipped} sesuai)`);
    } else {
      parts.push(`Jadwal Marketing sesuai (${skipped} promo)`);
    }
  }

  const mktSrc = params.sources.find((s) => s.source === "market_intelligence");
  if (mktSrc) {
    if (params.marketSync.state === "queued" || params.marketSync.state === "running" || params.marketSync.state === "in_progress") {
      parts.push("Data pasar 6 outlet & Knowledge Graph sedang diperbarui di latar");
    } else if (mktSrc.status === "error") {
      parts.push(`Data pasar gagal (${mktSrc.message})`);
    }
  }

  const dmlSrc = params.sources.find((s) => s.source === "dml");
  if (dmlSrc && dmlSrc.status === "completed") {
    parts.push("Google Sheet DML diperbarui");
  } else if (dmlSrc && dmlSrc.status === "error") {
    parts.push(`DML gagal (${dmlSrc.message})`);
  }

  const tiktokSrc = params.sources.find((s) => s.source === "tiktok_ads");
  if (tiktokSrc && tiktokSrc.status === "completed") {
    parts.push("TikTok Ads API diperbarui");
  } else if (tiktokSrc && tiktokSrc.status === "error") {
    parts.push(`TikTok Ads gagal (${tiktokSrc.message})`);
  }

  if (parts.length === 0) {
    return "Sinkronisasi data terpadu selesai diperiksa.";
  }
  return `${parts.join(" · ")}.`;
}

/**
 * Orkestrator tunggal penarikan semua data aplikasi:
 * - `scope: "all"` (bawaan): VHP Cloud 12 stream baca-saja + Google Sheet DML + Jadwal Marketing (promo sosmed & Meta IG)
 *   + Market Intelligence (6 outlet & Knowledge Graph) + TikTok Ads API (bila terkonfigurasi).
 * - `scope: "companion"`: Jadwal Marketing + Market Intelligence + TikTok Ads API (dipakai setelah VHP & DML baru saja ditarik).
 * - `scope: "operational_only"`: VHP Cloud + Google Sheet DML + Jadwal Marketing + TikTok Ads API (dipakai bersama runFullRefresh/remote market).
 */
export async function runUnifiedDataSync(
  params: {
    propertyId: string;
    actorUsername: string;
    scope?: UnifiedSyncScope;
    skipTiktok?: boolean;
    recentDispatch?: RecentVhpDispatchContext | null;
  },
  deps: UnifiedSyncDeps = {},
): Promise<UnifiedSyncOutcome> {
  const env = deps.env ?? process.env;
  const scope = params.scope ?? "all";
  const isLocal = (deps.manualRunAvailable ?? (() => defaultManualRunAvailable(env)))();
  const triggeredAt = new Date().toISOString();

  const includeVhpAndDml = scope === "all" || scope === "operational_only";
  const includeMarket = scope === "all" || scope === "companion";
  const includeTiktok = !params.skipTiktok;

  const skippedMarket = (): MarketSyncOutcome => ({
    state: "completed",
    mode: isLocal ? "local-all" : "remote",
    message: "Pembaruan pasar dijalankan oleh pemanggil utama.",
  });

  const operationalInput = {
    propertyId: params.propertyId,
    actorUsername: params.actorUsername,
    includeVhpAndDml,
    includeSchedule: true,
    includeTiktok,
    recentDispatch: params.recentDispatch,
  };

  let operational: OperationalSyncResult;
  let marketSync: MarketSyncOutcome;
  if (isLocal && includeMarket) {
    // Di komputer lokal, selesaikan VHP Cloud / DML / Jadwal lebih dulu sebelum Chromium scrape berjalan
    // agar anggaran RAM 14 GiB terjaga (1 proses berat sekaligus) dan Knowledge Graph membaca data VHP segar.
    operational = await runOperationalSyncSources(operationalInput, deps);
    marketSync = await triggerMarketIntelligenceSync(params.propertyId, deps);
  } else {
    [operational, marketSync] = await Promise.all([
      runOperationalSyncSources(operationalInput, deps),
      includeMarket ? triggerMarketIntelligenceSync(params.propertyId, deps) : Promise.resolve(skippedMarket()),
    ]);
  }

  const sources: UnifiedSyncSourceOutcome[] = [...operational.sources];
  if (includeMarket) {
    sources.push(marketSourceOutcome(marketSync));
  }

  const invalidate = deps.invalidateAll ?? invalidateUnifiedSyncCaches;
  invalidate(params.propertyId);

  const hasBackgroundWork =
    operational.vhpSync.state === "queued" ||
    operational.vhpSync.state === "in_progress" ||
    marketSync.state === "queued" ||
    marketSync.state === "running" ||
    marketSync.state === "in_progress";

  const hasAnyError = sources.some((s) => s.status === "error");
  const hasAnySuccessOrActive = sources.some(
    (s) => s.status === "completed" || s.status === "queued" || s.status === "in_progress" || s.status === "unchanged",
  );

  return {
    ok: !hasAnyError || hasAnySuccessOrActive,
    hasErrors: hasAnyError,
    triggeredAt,
    propertyId: params.propertyId,
    scope,
    mode: isLocal ? "local" : "remote",
    sources,
    vhpSync: operational.vhpSync,
    vhpQueuedBehind: operational.vhpQueuedBehind,
    sheetResults: operational.sheetResults,
    scheduleSync: operational.scheduleSync,
    tiktokSync: operational.tiktokSync,
    marketSync,
    hasBackgroundWork,
    summaryText: buildUnifiedSummary({
      sources,
      scheduleSync: operational.scheduleSync,
      vhpSync: operational.vhpSync,
      marketSync,
    }),
  };
}
