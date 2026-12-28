import type { ScrapeRun, ScrapeRunStatus, Source } from "@/lib/db-types";
import { invalidateMarketRefreshCaches, invalidateUnifiedSyncCaches } from "@/lib/cache/invalidation";
import { NewsRunInProgressError, runNewsNow } from "@/lib/market/run-news";
import { ensureSourceForJob, listRecentRuns } from "@/lib/market/scrape-log";
import { getEnabledSources } from "@/lib/market/source-registry";
import { after } from "next/server";
import { createGithubActions, WorkflowDispatchRefused, type GithubActions } from "@/lib/market/github-actions";
import type { FullRefreshResult } from "@/lib/market/full-refresh";
import {
  beginRefresh,
  consumePendingRefreshRevalidation,
  currentRefresh,
  endRefresh,
  filterRefreshStateForUser,
  isRefreshRunning,
  storeReporter,
  type RefreshReporter,
} from "@/lib/market/refresh-progress";
import type { StepRecord } from "@/lib/market/refresh-outcome";
import { HOTEL_PACKAGE_NAME, RATE_BATCH_WINDOW_MS } from "@/lib/market/collect-rates";
import { ProductionWriteBlockedError } from "@/lib/db";
import { canAccessDml, canAccessRestrictedMarketing, isReadOnlyUser } from "@/lib/auth/capabilities";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import {
  runOperationalSyncSources,
  trackLocalChromiumTask,
  waitForLocalVhpWorkerIdle,
  type OperationalSyncResult,
  type UnifiedSyncSourceOutcome,
} from "@/lib/sync/unified-sync";

type RunNewsNow = () => Promise<{ runId: string; status: ScrapeRunStatus }>;
type LocalRefresh = { startedAt: string; finishedAt: string | null; failed: boolean | null; issues: string[]; steps: StepRecord[] };

/** Scrape butuh Chrome dan berjalan beberapa menit, jadi di Vercel hanya berjalan lewat GitHub Actions. */
const manualRunAvailable = () => !process.env.VERCEL;

/** Putaran terakhir tiap hotel, satu baris per tanggal menginap, Sanghyang lebih dulu. */
function latestRateBatch<T extends { hotel: string; checkIn: string | null; observedAt: string }>(rates: T[]) {
  const newest = new Map<string, number>();
  for (const rate of rates) newest.set(rate.hotel, Math.max(newest.get(rate.hotel) ?? 0, Date.parse(rate.observedAt)));
  return rates
    .filter((rate) => Date.parse(rate.observedAt) > (newest.get(rate.hotel) ?? 0) - RATE_BATCH_WINDOW_MS)
    .sort((a, b) =>
      (a.checkIn ?? "").localeCompare(b.checkIn ?? "") ||
      Number(b.hotel === "Sanghyang") - Number(a.hotel === "Sanghyang") ||
      a.hotel.localeCompare(b.hotel));
}

const publicSource = (source: Source) => ({
  id: source.id,
  name: source.name,
  domain: safeDomain(source.domain),
  category: source.category,
  enabled: source.enabled,
  priority: source.priority,
  intervalMinutes: source.intervalMinutes,
  lastRunAt: source.lastRunAt,
  lastSuccessAt: source.lastSuccessAt,
  failureCount: source.failureCount,
});

export const publicRun = (run: ScrapeRun) => ({
  id: run.id,
  sourceId: run.sourceId,
  job: run.job,
  status: run.status,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  recordsDiscovered: run.recordsDiscovered,
  recordsSaved: run.recordsSaved,
  duplicates: run.duplicates,
  errors: run.errors,
  createdAt: run.createdAt,
});

function safeDomain(domain: string): string {
  try {
    const url = new URL(domain);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return domain;
  }
}

export type OperationalSyncRunner = (params: {
  propertyId: string;
  actorUsername: string;
  reporter?: RefreshReporter;
}) => Promise<OperationalSyncResult>;

export function createDefaultOperationalSyncRunner(): OperationalSyncRunner {
  return ({ propertyId, actorUsername, reporter }) =>
    runOperationalSyncSources(
      {
        propertyId,
        actorUsername,
        includeVhpAndDml: true,
        includeSchedule: true,
        includeTiktok: true,
      },
      reporter ? { reporter } : {},
    );
}

function filterOperationalSourcesForUser(
  sources: readonly UnifiedSyncSourceOutcome[],
  username: string | null | undefined,
): UnifiedSyncSourceOutcome[] {
  const showDml = canAccessDml(username);
  const showRestricted = canAccessRestrictedMarketing(username);
  return sources.filter((src) => {
    if (src.source === "dml" && !showDml) return false;
    if (src.source === "tiktok_ads" && (!showRestricted || src.status === "not_configured")) return false;
    return true;
  });
}

function filterLocalRefreshForUser(
  state: LocalRefresh | null,
  username: string | null | undefined,
): LocalRefresh | null {
  if (!state) return null;
  const showDml = canAccessDml(username);
  const showRestricted = canAccessRestrictedMarketing(username);
  return {
    ...state,
    steps: state.steps.filter((step) => {
      if (step.key === "google_sheets" && !showDml) return false;
      if (step.key === "tiktok_ads" && !showRestricted) return false;
      return true;
    }),
  };
}

function visibleRefreshForUser(username: string | null | undefined) {
  return filterRefreshStateForUser(currentRefresh(), {
    canAccessDml: canAccessDml(username),
    canAccessRestrictedMarketing: canAccessRestrictedMarketing(username),
  });
}

function mapSourceToStepStatus(status: UnifiedSyncSourceOutcome["status"]): StepRecord["status"] {
  if (status === "error") return "gagal";
  if (status === "not_configured") return "dilewati";
  if (status === "queued" || status === "in_progress") return "sebagian";
  return "berhasil";
}

function sourceKeyToStepKey(source: UnifiedSyncSourceOutcome["source"]): StepRecord["key"] | null {
  if (source === "vhp_cloud") return "vhp_cloud";
  if (source === "dml") return "google_sheets";
  if (source === "marketing_schedule") return "jadwal_marketing";
  if (source === "tiktok_ads") return "tiktok_ads";
  return null;
}

export function createAdminScrapingHandlers({
  runNewsNow: start = runNewsNow,
  collectHotelRates = async () => {
    const { collectGoogleHotelMarketRates } = await import("@/lib/market/collect-rates");
    return (await collectGoogleHotelMarketRates({ dateMode: "both" })).rates;
  },
  getEnabledSources: sources = () => getEnabledSources("news"),
  listRecentRuns: runs = () => listRecentRuns(20),
  // Nama dan kategori sumber berita dari registri tugas (DEFAULT_JOB_SOURCES), sama dengan job perayapan; nama berbeda
  // di sini dulu membuat label penerbit di kartu berita berganti setiap kali tombol ini ditekan.
  ensureNewsSource = async () => {
    await ensureSourceForJob("news");
  },
  githubActions = createGithubActions(),
  runFullRefresh = async () =>
    (await import("@/lib/market/full-refresh")).runFullRefresh("lokal", storeReporter, {
      forceDynamicRefresh: true,
      include14NightRoomRates: true,
    }),
  triggerOperationalSync,
  syncCompetitorSocialPromoEvents,
  scrapeWebsitePromos,
  checkAccess,
  checkMutationAccess,
  getUser,
}: {
  runNewsNow?: RunNewsNow;
  collectHotelRates?: () => Promise<Array<{ hotel: string; price: number; currency: string; sourceUrl: string }>>;
  getEnabledSources?: () => Promise<Source[]>;
  listRecentRuns?: () => Promise<ScrapeRun[]>;
  ensureNewsSource?: () => Promise<void>;
  githubActions?: GithubActions;
  runFullRefresh?: () => Promise<FullRefreshResult>;
  triggerOperationalSync?: OperationalSyncRunner;
  syncCompetitorSocialPromoEvents?: () => Promise<unknown>;
  scrapeWebsitePromos?: () => Promise<unknown>;
  checkAccess?: MarketingApiAccessGuard;
  checkMutationAccess?: MarketingApiAccessGuard;
  getUser?: typeof currentUser;
} = {}) {
  // ponytail: status di memori proses; hilang bila aplikasi lokal ditutup, cukup untuk satu komputer.
  let localRefresh: LocalRefresh | null = null;

  return {
    // Hanya membaca: panel tetap terbuka di lingkungan yang menolak tulis. Sumber berita disiapkan oleh aksi yang menulis (POST).
    async GET(request?: Request) {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      const me = checkAccess && !getUser ? null : await (getUser ?? currentUser)();
      if (!isReadOnlyUser(me?.username) && consumePendingRefreshRevalidation()) {
        invalidateMarketRefreshCaches();
      }

      // Mode ringan (?lite=1) dipakai tombol "Perbarui Semua Data" saat mount: tidak memukul DB maupun GitHub API.
      const isLite = request ? new URL(request.url).searchParams.get("lite") === "1" : false;
      if (isLite) {
        return Response.json({
          manualRunAvailable: manualRunAvailable(),
          localRefresh: filterLocalRefreshForUser(localRefresh, me?.username),
          refresh: visibleRefreshForUser(me?.username),
        });
      }

      const { db } = await import("@/lib/db");
      const rateWhere = { packageName: HOTEL_PACKAGE_NAME };
      const since = (newest: Date) => ({ gt: new Date(newest.getTime() - RATE_BATCH_WINDOW_MS) });
      const [newestOwn, newestPerCompetitor] = await Promise.all([
        db.sanghyangPriceSnapshot.aggregate({ where: rateWhere, _max: { observedAt: true } }),
        db.competitorPriceSnapshot.groupBy({ by: ["competitorId"], where: rateWhere, _max: { observedAt: true } }),
      ]);
      const competitorBatches = newestPerCompetitor.flatMap((g) =>
        g._max.observedAt ? [{ competitorId: g.competitorId, observedAt: since(g._max.observedAt) }] : [],
      );
      const [sanghyangRates, competitorRates] = await Promise.all([
        newestOwn._max.observedAt
          ? db.sanghyangPriceSnapshot.findMany({
              where: { ...rateWhere, observedAt: since(newestOwn._max.observedAt) },
              select: { price: true, currency: true, checkIn: true, observedAt: true, sourceUrl: true },
              orderBy: { observedAt: "desc" },
            })
          : [],
        competitorBatches.length
          ? db.competitorPriceSnapshot.findMany({
              where: { ...rateWhere, OR: competitorBatches },
              select: {
                price: true,
                currency: true,
                checkIn: true,
                observedAt: true,
                sourceUrl: true,
                competitor: { select: { name: true } },
              },
              orderBy: { observedAt: "desc" },
            })
          : [],
      ]);

      const hotelRates = latestRateBatch([
        ...sanghyangRates.map((s) => ({
          hotel: "Sanghyang",
          price: Number(s.price),
          currency: s.currency,
          checkIn: s.checkIn.toISOString(),
          observedAt: s.observedAt.toISOString(),
          sourceUrl: s.sourceUrl,
        })),
        ...competitorRates.map((c) => ({
          hotel: c.competitor?.name ?? "Kompetitor",
          price: Number(c.price),
          currency: c.currency,
          checkIn: c.checkIn?.toISOString() ?? null,
          observedAt: c.observedAt.toISOString(),
          sourceUrl: c.sourceUrl,
        })),
      ]);

      // Status pembaruan lengkap di GitHub Actions; kegagalan membacanya tidak boleh membuat panel kosong.
      const remote = githubActions.configured
        ? await githubActions.latestRun().then(
            (latest) => ({ configured: true, latest, error: null }),
            (error: unknown) => ({ configured: true, latest: null, error: (error as Error).message }),
          )
        : { configured: false, latest: null, error: null };

      return Response.json({
        sources: (await sources()).map(publicSource),
        runs: (await runs()).map(publicRun),
        hotelRates,
        manualRunAvailable: manualRunAvailable(),
        remote,
        localRefresh: filterLocalRefreshForUser(localRefresh, me?.username),
        refresh: visibleRefreshForUser(me?.username),
      });
    },

    async POST(request: Request) {
      const refused = checkMutationAccess
        ? await requireMarketingApiAccess(checkMutationAccess)
        : checkAccess
          ? await requireMarketingApiAccess(checkAccess)
          : await requireMarketingMutationApiAccess();
      if (refused) return refused;

      const body: unknown = await request.json().catch(() => undefined);
      const job = (body && typeof body === "object" && typeof (body as { job?: unknown }).job === "string")
        ? (body as { job: string }).job
        : undefined;

      const me = (checkAccess || checkMutationAccess) && !getUser ? null : await (getUser ?? currentUser)().catch(() => null);
      const propertyId =
        me?.propertyId ?? process.env.SHEETS_PROPERTY_ID?.trim() ?? process.env.MARKETING_PROPERTY_ID?.trim() ?? null;
      const actorUsername = me?.username?.trim().toLowerCase() || "marketing_refresh";

      // Pembaruan lengkap: memicu workflow scrape malam di GitHub Actions SEKALIGUS menarik VHP Cloud 12 stream,
      // Google Sheet DML, Jadwal Marketing (promo sosmed), dan TikTok Ads API (bila terkonfigurasi).
      if (job === "remote") {
        const opPromise =
          triggerOperationalSync && propertyId
            ? triggerOperationalSync({ propertyId, actorUsername })
            : Promise.resolve<OperationalSyncResult | null>(null);

        let marketError: unknown = null;
        try {
          await githubActions.dispatch();
        } catch (error) {
          marketError = error;
        }

        const opResult = await opPromise.catch((err: unknown): OperationalSyncResult => ({
          sources: [
            {
              source: "vhp_cloud",
              label: "VHP Cloud (12 Stream Baca-Saja)",
              status: "error",
              message: err instanceof Error ? err.message : "Gagal memicu sinkronisasi operasional VHP Cloud.",
            },
          ],
          vhpSync: { state: "error" },
          vhpQueuedBehind: null,
          sheetResults: [],
          scheduleSync: null,
          tiktokSync: { state: "not_configured", message: "TikTok Ads API dilewati." },
        }));

        if (propertyId && opResult) {
          invalidateUnifiedSyncCaches(propertyId);
        }

        const visibleOperational = opResult ? filterOperationalSourcesForUser(opResult.sources, me?.username) : [];

        if (marketError) {
          if (marketError instanceof WorkflowDispatchRefused) {
            // Bila pembaruan pasar sedang berjalan (409) atau baru selesai <5 mnt (429) sementara sumber operasional
            // (VHP Cloud, DML, Jadwal Marketing) tetap dijalankan, balas 202 dengan status jujur per sumber.
            if (opResult && (marketError.httpStatus === 409 || marketError.httpStatus === 429)) {
              return Response.json(
                {
                  status: "queued",
                  vhpSync: opResult.vhpSync,
                  vhpQueuedBehind: opResult.vhpQueuedBehind,
                  operationalSources: visibleOperational,
                  marketSync: {
                    state: marketError.httpStatus === 409 ? "in_progress" : "completed",
                    mode: "remote",
                    message: marketError.message,
                  },
                },
                { status: 202 },
              );
            }
            if (!opResult) {
              return Response.json({ error: marketError.message }, { status: marketError.httpStatus });
            }
            const opHasProgress = opResult.sources.some(
              (s) => s.status === "completed" || s.status === "queued" || s.status === "in_progress" || s.status === "unchanged",
            );
            if (opHasProgress) {
              return Response.json(
                {
                  status: "queued",
                  vhpSync: opResult.vhpSync,
                  vhpQueuedBehind: opResult.vhpQueuedBehind,
                  operationalSources: visibleOperational,
                  marketSync: {
                    state: marketError.httpStatus === 503 ? "not_configured" : "error",
                    mode: "remote",
                    message: marketError.message,
                  },
                },
                { status: 202 },
              );
            }
            return Response.json({ error: marketError.message }, { status: marketError.httpStatus });
          }
          throw marketError;
        }

        return Response.json(
          {
            status: "queued",
            ...(opResult
              ? {
                  vhpSync: opResult.vhpSync,
                  vhpQueuedBehind: opResult.vhpQueuedBehind,
                  operationalSources: visibleOperational,
                }
              : {}),
            marketSync: {
              state: "queued",
              mode: "remote",
              message: "Pembaruan penuh data pasar (6 outlet & Knowledge Graph) dimulai di latar.",
            },
          },
          { status: 202 },
        );
      }

      if (!manualRunAvailable()) {
        return Response.json({ error: "Di server web, pengambilan data hanya berjalan lewat GitHub Actions." }, { status: 501 });
      }

      // Pembaruan lengkap dari komputer lokal: menjalankan sinkronisasi VHP Cloud 12 stream + DML + Jadwal Marketing
      // lebih dulu (1 proses berat sekaligus, ramah RAM 14 GiB) lalu 12 langkah Market Intelligence & Knowledge Graph.
      if (job === "local-all") {
        if ((localRefresh && localRefresh.finishedAt === null) || isRefreshRunning()) {
          return Response.json({ error: "Pembaruan dari komputer ini masih berjalan." }, { status: 409 });
        }
        // Berita membutuhkan baris Source Google News; disiapkan di sini supaya basis data yang menolak tulis gagal di awal.
        try {
          await ensureNewsSource();
        } catch (error) {
          console.error("[admin/scraping] sumber berita tidak dapat disiapkan:", error);
          return error instanceof ProductionWriteBlockedError
            ? Response.json({ error: "Basis data ini menolak penulisan (basis data produksi tanpa izin tulis), jadi pembaruan tidak dijalankan." }, { status: 403 })
            : Response.json({ error: "Sumber berita Google News tidak dapat disiapkan." }, { status: 500 });
        }
        const state: LocalRefresh = { startedAt: new Date().toISOString(), finishedAt: null, failed: null, issues: [], steps: [] };
        localRefresh = state;
        beginRefresh("lokal");
        const task = trackLocalChromiumTask(
          (async () => {
            let opFailed = false;
            const opIssues: string[] = [];
            const opSteps: StepRecord[] = [];
            if (triggerOperationalSync && propertyId) {
              try {
                const opRes = await triggerOperationalSync({
                  propertyId,
                  actorUsername,
                  reporter: storeReporter,
                });
                for (const src of opRes.sources) {
                  const stepKey = sourceKeyToStepKey(src.source);
                  if (stepKey) {
                    opSteps.push({
                      key: stepKey,
                      label: src.label,
                      status: mapSourceToStepStatus(src.status),
                      detail: src.message,
                    });
                  }
                  if (src.status === "error") {
                    opFailed = true;
                    opIssues.push(`${src.label}: ${src.message}`);
                  }
                }
              } catch (opErr) {
                opFailed = true;
                const msg = opErr instanceof Error ? opErr.message : String(opErr);
                opIssues.push(`Sinkronisasi VHP/DML/Jadwal gagal: ${msg}`);
                opSteps.push({
                  key: "vhp_cloud",
                  label: "Data operasional & katalog VHP Cloud (12 stream baca-saja)",
                  status: "gagal",
                  detail: msg,
                });
                storeReporter.step("vhp_cloud", "gagal", msg);
              }
            }
            // Pastikan tidak ada worker VHP lokal dari permintaan tab lain yang masih berjalan sebelum Chromium dibuka.
            await waitForLocalVhpWorkerIdle();
            const result = await runFullRefresh();
            Object.assign(state, {
              ...result,
              steps: [...opSteps, ...result.steps],
              failed: Boolean(result.failed) || opFailed,
              issues: [...opIssues, ...result.issues],
            });
          })()
            .catch((error: unknown) => {
              Object.assign(state, { failed: true, issues: [(error as Error).message] });
            })
            .finally(() => {
              state.finishedAt = new Date().toISOString();
              // Invalidasi cache berjalan sebelum endRefresh agar klien SSE tidak membaca data basi saat selesai.
              invalidateMarketRefreshCaches(propertyId ?? undefined);
              if (propertyId) invalidateUnifiedSyncCaches(propertyId);
              endRefresh(state.failed === true);
            }),
        );
        try {
          after(() => task);
        } catch {
          // Di luar request Next (uji), task tetap berjalan sendiri.
        }
        return Response.json(
          {
            status: "running",
            localRefresh: filterLocalRefreshForUser(state, me?.username),
            refresh: visibleRefreshForUser(me?.username),
          },
          { status: 202 },
        );
      }

      await ensureNewsSource();
      const validJobs = ["remote", "local-all", "news", "rates", "all", "reviews", "social", "promos", "website", "ratings"];
      if (!job || !validJobs.includes(job)) {
        return Response.json({ error: `Body must be { job: '${validJobs.join("' | '")}' }.` }, { status: 400 });
      }

      if (job === "rates") {
        try {
          const rates = await collectHotelRates();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "rates", status: "success", rates }, { status: 200 });
        } catch (error) {
          console.error("Rates scraping error:", error);
          return Response.json({ job: "rates", status: "failed", error: "Gagal mengambil tarif hotel." }, { status: 500 });
        }
      }

      if (job === "reviews") {
        try {
          const { scrapeNewGoogleReviews } = await import("@/lib/market/scrape-new-reviews");
          const stats = await scrapeNewGoogleReviews();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "reviews", status: "success", stats }, { status: 200 });
        } catch (error) {
          console.error("Reviews scraping error:", error);
          return Response.json({ job: "reviews", status: "failed", error: "Gagal mengambil ulasan Google." }, { status: 500 });
        }
      }

      if (job === "social") {
        try {
          const { scrapeSocialBuzz } = await import("@/lib/market/scrape-social-buzz");
          const stats = await scrapeSocialBuzz();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "social", status: "success", stats }, { status: 200 });
        } catch (error) {
          console.error("Social scraping error:", error);
          return Response.json({ job: "social", status: "failed", error: "Gagal mengambil data media sosial." }, { status: 500 });
        }
      }

      if (job === "promos") {
        try {
          const runPromos =
            syncCompetitorSocialPromoEvents ??
            (await import("@/lib/market/sync-social-promos")).syncCompetitorSocialPromoEvents;
          const stats = await runPromos();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "promos", status: "success", stats }, { status: 200 });
        } catch (error) {
          console.error("Social promos sync error:", error);
          return Response.json({ job: "promos", status: "failed", error: "Gagal menyinkronkan promo media sosial." }, { status: 500 });
        }
      }

      if (job === "website") {
        try {
          const runWebsite =
            scrapeWebsitePromos ??
            (await import("@/lib/market/website-promos")).scrapeWebsitePromos;
          const stats = await runWebsite();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "website", status: "success", stats }, { status: 200 });
        } catch (error) {
          console.error("Website promos scraping error:", error);
          return Response.json({ job: "website", status: "failed", error: "Gagal mengambil promo situs web." }, { status: 500 });
        }
      }

      if (job === "ratings") {
        try {
          const { refreshOwnOutletRatings } = await import("@/lib/market/outlet-ratings");
          const stats = await refreshOwnOutletRatings();
          invalidateMarketRefreshCaches();
          return Response.json({ job: "ratings", status: "success", stats }, { status: 200 });
        } catch (error) {
          console.error("Ratings scraping error:", error);
          return Response.json({ job: "ratings", status: "failed", error: "Gagal memperbarui rating outlet." }, { status: 500 });
        }
      }

      try {
        const task = (async () => {
          const newsRes = await start();
          // Concurrently or immediately after news run, refresh hotel market rates
          await collectHotelRates().catch((err) => {
            console.error("Background hotel rates crawl failed:", err);
          });
          invalidateMarketRefreshCaches();
          return newsRes;
        })();

        try {
          after(async () => { await task.catch(() => undefined); });
          return Response.json({ runId: "pending", status: "running" }, { status: 202 });
        } catch {
          return Response.json(await task, { status: 202 });
        }
      } catch (error) {
        if (error instanceof NewsRunInProgressError) return Response.json({ error: error.message }, { status: 409 });
        throw error;
      }
    },
  };
}

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const handlers = createAdminScrapingHandlers({
  triggerOperationalSync: createDefaultOperationalSyncRunner(),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
