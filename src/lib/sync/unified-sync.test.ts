import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    children,
    ...props
  }: {
    href: string;
    prefetch?: boolean;
    children?: unknown;
    [k: string]: unknown;
  }) => {
    void _prefetch;
    return createElement("a", { href, ...props }, children as never);
  },
}));

const proxyClaims = vi.hoisted(() => ({
  claims: null as { sub: string; email?: string } | null,
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({
        data: proxyClaims.claims ? { claims: proxyClaims.claims } : null,
      }),
    },
  }),
}));

import { createAdminScrapingHandlers } from "@/app/api/admin/scraping/route";
import { createMarketingScheduleSyncHandlers } from "@/app/api/marketing-schedule/sync-social/route";
import { KnowledgeGraphView } from "@/components/knowledge-graph/knowledge-graph-view";
import {
  UNIFIED_SYNC_API_PREFIX,
  canPullDataSheets,
  canTriggerUnifiedSync,
  canViewForecast,
  isPathAllowedForUser,
} from "@/lib/auth/capabilities";
import { CACHE_TAGS, INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { ProductionWriteBlockedError } from "@/lib/db";
import { WorkflowDispatchRefused } from "@/lib/market/github-actions";
import {
  ALL_REFRESH_STEPS,
  OPERATIONAL_REFRESH_STEPS,
  beginRefresh,
  currentRefresh,
  endRefresh,
  filterRefreshStateForUser,
  isRefreshRunning,
  updateStep,
} from "@/lib/market/refresh-progress";
import { progressStreamResponse } from "@/lib/market/refresh-stream";
import {
  announceUnifiedRefreshEnded,
  extractVhpPollFields,
  startVhpBackgroundPolling,
  subscribeUnifiedRefreshEnded,
} from "@/lib/sync/client-poll";
import {
  buildUnifiedSummary,
  runOperationalSyncSources,
  runUnifiedDataSync,
  trackLocalChromiumTask,
  triggerMarketIntelligenceSync,
} from "@/lib/sync/unified-sync";
import { proxy } from "@/proxy";

const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

describe("RBAC & Proxy untuk sinkronisasi terpadu (/api/sync/all)", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_key";
    proxyClaims.claims = null;
  });

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
  });

  it("membuka canTriggerUnifiedSync untuk seluruh akun edit (termasuk fadil, departemen, Engineering, all_in, developer) dan menutup ketat gm/owner/direksi/eksternal", () => {
    const allowed = [
      "farras",
      "demon",
      "awi",
      "trian",
      "hera",
      "fadil",
      "farhan",
      "devita",
      "gita",
      "dian",
      "rahadika",
      "ajo",
      "ridwan",
      "supomo",
      "vino",
      "fadli",
      "lantita",
      "dewa",
      "yudi",
      "meli",
      "romi",
      "andri",
      "fo",
      "liani",
      "friska",
      "fela",
      "staf_baru",
    ];
    for (const u of allowed) {
      expect(canTriggerUnifiedSync(u), u).toBe(true);
      expect(isPathAllowedForUser(u, UNIFIED_SYNC_API_PREFIX), `${u} path`).toBe(true);
    }

    // fadil tetap tidak punya Daily Inventory (canPullDataSheets=false), tetapi boleh memicu sinkron terpadu
    expect(canPullDataSheets("fadil")).toBe(false);
    expect(canTriggerUnifiedSync("fadil")).toBe(true);

    // Guard Forecast tetap khusus farras
    expect(canViewForecast("farras")).toBe(true);
    for (const nonForecast of ["demon", "awi", "trian", "hera", "fadil", "gm", "owner", "direksi", "gita"]) {
      expect(canViewForecast(nonForecast), `forecast ${nonForecast}`).toBe(false);
    }

    // Ditolak fail-closed untuk baca-saja, Direksi, email eksternal, UUID, dan kosong
    for (const denied of [
      "gm",
      "GM",
      "gm@sanghyang-analytics.local",
      "owner",
      "direksi",
      "farras@gmail.com",
      "gm@gmail.com",
      "11111111-1111-4111-8111-111111111111",
      "",
      "   ",
      null,
      undefined,
    ]) {
      expect(canTriggerUnifiedSync(denied), String(denied)).toBe(false);
    }

    expect(isPathAllowedForUser("owner", UNIFIED_SYNC_API_PREFIX)).toBe(false);
    expect(isPathAllowedForUser("direksi", UNIFIED_SYNC_API_PREFIX)).toBe(false);
    expect(isPathAllowedForUser("devita", `${UNIFIED_SYNC_API_PREFIX}x`)).toBe(false);
  });

  it("proxy mengizinkan same-origin GET/POST /api/sync/all untuk fadil/gita/devita/farras, menolak gm POST (403 read-only), owner/direksi (403), dan CSRF cross-origin (403)", async () => {
    const sameOriginHeaders = {
      host: "localhost:3001",
      origin: "http://localhost:3001",
      "sec-fetch-site": "same-origin",
    };

    for (const u of ["farras", "fadil", "gita", "devita", "awi"]) {
      proxyClaims.claims = { sub: `u-${u}`, email: `${u}@sanghyang-analytics.local` };
      expect((await proxy(new NextRequest("http://localhost:3001/api/sync/all"))).status, `${u} GET`).toBe(200);
      expect(
        (
          await proxy(
            new NextRequest("http://localhost:3001/api/sync/all", { method: "POST", headers: sameOriginHeaders }),
          )
        ).status,
        `${u} POST`,
      ).toBe(200);
    }

    // GM ditolak read-only pada POST
    proxyClaims.claims = { sub: "u-gm", email: "gm@sanghyang-analytics.local" };
    const gmPost = await proxy(
      new NextRequest("http://localhost:3001/api/sync/all", { method: "POST", headers: sameOriginHeaders }),
    );
    expect(gmPost.status).toBe(403);

    // Owner & Direksi ditolak total pada GET & POST
    for (const dir of ["owner", "direksi"]) {
      proxyClaims.claims = { sub: `u-${dir}`, email: `${dir}@sanghyang-analytics.local` };
      expect((await proxy(new NextRequest("http://localhost:3001/api/sync/all"))).status, `${dir} GET`).toBe(403);
      expect(
        (
          await proxy(
            new NextRequest("http://localhost:3001/api/sync/all", { method: "POST", headers: sameOriginHeaders }),
          )
        ).status,
        `${dir} POST`,
      ).toBe(403);
    }

    // Cross-origin CSRF ditolak
    proxyClaims.claims = { sub: "u-fadil", email: "fadil@sanghyang-analytics.local" };
    const csrfRes = await proxy(
      new NextRequest("http://localhost:3001/api/sync/all", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(csrfRes.status).toBe(403);
  });
});

describe("runUnifiedDataSync: orkestrator penarikan semua sumber data", () => {
  beforeEach(() => {
    if (isRefreshRunning()) endRefresh(false);
  });

  it("scope='all' mode produksi menarik VHP Cloud (12 stream), Google Sheet DML, Jadwal Marketing, Market Intelligence, & TikTok Ads lalu membilas cache terpadu", async () => {
    const calls: string[] = [];
    const finishArgs: Array<Record<string, unknown>> = [];
    const invalidated: string[] = [];

    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "fadil", scope: "all" },
      {
        env: { VERCEL: "1", SHEETS_PROPERTY_ID: PROP_ID },
        beginPullQueue: async () => {
          calls.push("queue_begin");
          return { state: "started", leaseToken: "tok-all" };
        },
        finishPullQueue: async (args) => {
          calls.push("queue_finish");
          finishArgs.push(args as unknown as Record<string, unknown>);
        },
        triggerVhp: async () => {
          calls.push("vhp");
          return {
            result: {
              source: "vhp_cloud",
              label: "Stok & Transaksi VHP Cloud",
              status: "changed",
              message: "Penarikan penuh VHP Cloud dimulai di latar.",
            },
            vhpSync: { state: "queued", beforeRunId: 700, beforeLastSyncedAt: "2026-12-28T01:00:00Z" },
          };
        },
        syncSheets: async () => {
          calls.push("dml");
          return [{ source: "dml", label: "DML Pembelian Outlet", status: "changed", message: "1 sheet diperbarui" }];
        },
        syncScheduleSocial: async () => {
          calls.push("schedule");
          return {
            created: 2,
            updated: 1,
            skipped: 5,
            trackedCount: 8,
            metaConnectedAccounts: ["sanghyangresort"],
            metaNote: null,
            checkedAt: "2026-12-28T08:00:00Z",
            collected: {
              candidates: [],
              metaConnectedAccounts: ["sanghyangresort"],
              metaNote: null,
              checkedAt: "2026-12-28T08:00:00Z",
            },
          };
        },
        syncTikTokAds: async () => {
          calls.push("tiktok");
          return { state: "completed", message: "TikTok Ads diperbarui." };
        },
        githubActions: {
          configured: true,
          latestRun: async () => null,
          dispatch: async () => {
            calls.push("market_remote");
          },
        },
        invalidateAll: (pid) => {
          invalidated.push(pid);
        },
      },
    );

    expect(out.ok).toBe(true);
    expect(out.mode).toBe("remote");
    expect(out.hasBackgroundWork).toBe(true);
    expect(out.vhpSync).toMatchObject({ state: "queued", beforeRunId: 700 });
    expect(out.marketSync.state).toBe("queued");
    expect(calls).toContain("queue_begin");
    expect(calls).toContain("vhp");
    expect(calls).toContain("dml");
    expect(calls).toContain("schedule");
    expect(calls).toContain("tiktok");
    expect(calls).toContain("market_remote");
    expect(calls).toContain("queue_finish");
    expect(finishArgs[0]).toMatchObject({
      propertyId: PROP_ID,
      leaseToken: "tok-all",
      succeeded: true,
      error: null,
    });
    expect(invalidated).toEqual([PROP_ID]);
    expect(out.sources.map((s) => s.source).sort()).toEqual([
      "dml",
      "market_intelligence",
      "marketing_schedule",
      "tiktok_ads",
      "vhp_cloud",
    ]);
    expect(out.summaryText).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);
  });

  it("scope='companion' melewati VHP & DML (anti-tarik ganda untuk /data-sheets) tetapi tetap menyinkronkan Jadwal Marketing & Data Pasar", async () => {
    const calls: string[] = [];
    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "trian", scope: "companion" },
      {
        env: { VERCEL: "1", SHEETS_PROPERTY_ID: PROP_ID },
        beginPullQueue: async () => {
          calls.push("queue_begin");
          return { state: "started", leaseToken: "tok" };
        },
        triggerVhp: async () => {
          calls.push("vhp");
          throw new Error("tidak boleh dipanggil pada scope companion");
        },
        syncSheets: async () => {
          calls.push("dml");
          throw new Error("tidak boleh dipanggil pada scope companion");
        },
        syncScheduleSocial: async () => {
          calls.push("schedule");
          return {
            created: 0,
            updated: 0,
            skipped: 3,
            trackedCount: 3,
            metaConnectedAccounts: [],
            metaNote: null,
            checkedAt: "2026-12-28T08:00:00Z",
            collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:00:00Z" },
          };
        },
        githubActions: {
          configured: true,
          latestRun: async () => null,
          dispatch: async () => {
            calls.push("market_remote");
          },
        },
        invalidateAll: vi.fn(),
      },
    );

    expect(out.ok).toBe(true);
    expect(calls).toEqual(["schedule", "market_remote"]);
    expect(out.sources.map((s) => s.source)).toEqual(["marketing_schedule", "market_intelligence"]);
  });

  it("tidak menarik VHP/DML ganda saat antrean data_pull_queue sedang dipegang akun lain, sambil tetap menyinkronkan jadwal & pasar", async () => {
    let vhpCalled = 0;
    let dmlCalled = 0;

    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "fadil", scope: "all" },
      {
        env: { VERCEL: "1", SHEETS_PROPERTY_ID: PROP_ID },
        beginPullQueue: async () => ({ state: "queued", runningBy: "Ridwan Yusuf" }),
        getVhpOverview: async () => ({
          propertyId: PROP_ID,
          source: "vhp_cloud_readonly",
          status: "ok",
          version: 30,
          businessDate: "2026-12-28",
          periodStart: "2026-12-01",
          periodEnd: "2026-12-27",
          lastSyncedAt: "2026-12-28T03:15:00Z",
          lastChangedAt: "2026-12-28T03:15:00Z",
          error: null,
          streams: {},
        }),
        getLatestVhpRun: async () => ({
          id: 888,
          status: "in_progress",
          conclusion: null,
          event: "workflow_dispatch",
          createdAt: "2026-12-28T08:00:00Z",
          updatedAt: "2026-12-28T08:01:00Z",
          htmlUrl: "https://github.com/org/repo/actions/runs/888",
        }),
        triggerVhp: async () => {
          vhpCalled += 1;
          throw new Error("tidak boleh dipanggil saat queued");
        },
        syncSheets: async () => {
          dmlCalled += 1;
          throw new Error("tidak boleh dipanggil saat queued");
        },
        syncScheduleSocial: async () => ({
          created: 1,
          updated: 0,
          skipped: 0,
          trackedCount: 1,
          metaConnectedAccounts: [],
          metaNote: null,
          checkedAt: "2026-12-28T08:01:00Z",
          collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:01:00Z" },
        }),
        githubActions: {
          configured: true,
          latestRun: async () => null,
          dispatch: async () => {
            throw new WorkflowDispatchRefused("Pembaruan data masih berjalan. Tunggu sampai selesai.", 409);
          },
        },
        invalidateAll: vi.fn(),
      },
    );

    expect(out.ok).toBe(true);
    expect(vhpCalled).toBe(0);
    expect(dmlCalled).toBe(0);
    expect(out.vhpQueuedBehind).toBe("Ridwan Yusuf");
    expect(out.vhpSync).toMatchObject({ state: "in_progress", runId: 888 });
    expect(out.marketSync.state).toBe("in_progress");
    expect(out.sources.find((s) => s.source === "vhp_cloud")?.message).toContain("Ridwan Yusuf");
  });

  it("melepas kunci data_pull_queue dengan succeeded=false saat VHP Cloud gagal dan menolak menarik DML milik properti lain", async () => {
    const finishCalls: Array<{ succeeded: boolean; error: string | null }> = [];
    let dmlCalled = 0;

    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "trian", scope: "all" },
      {
        env: { VERCEL: "1", SHEETS_PROPERTY_ID: "99999999-9999-4999-8999-999999999999" },
        beginPullQueue: async () => ({ state: "started", leaseToken: "tok-fail" }),
        finishPullQueue: async (args) => {
          finishCalls.push({ succeeded: args.succeeded, error: args.error });
        },
        triggerVhp: async () => ({
          result: {
            source: "vhp_cloud",
            label: "Stok & Transaksi VHP Cloud",
            status: "error",
            message: "GitHub Actions menolak token (HTTP 403).",
          },
          vhpSync: { state: "error" },
        }),
        syncSheets: async () => {
          dmlCalled += 1;
          return [];
        },
        syncScheduleSocial: async () => ({
          created: 0,
          updated: 0,
          skipped: 1,
          trackedCount: 1,
          metaConnectedAccounts: [],
          metaNote: null,
          checkedAt: "2026-12-28T08:00:00Z",
          collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:00:00Z" },
        }),
        githubActions: {
          configured: true,
          latestRun: async () => null,
          dispatch: async () => {
            throw new WorkflowDispatchRefused("Baru selesai 2 menit lalu.", 429);
          },
        },
        invalidateAll: vi.fn(),
      },
    );

    expect(dmlCalled).toBe(0);
    expect(finishCalls).toHaveLength(1);
    expect(finishCalls[0].succeeded).toBe(false);
    expect(finishCalls[0].error).toContain("HTTP 403");
    expect(out.sources.find((s) => s.source === "dml")?.status).toBe("error");
    expect(out.marketSync.state).toBe("completed");
  });

  it("triggerMarketIntelligenceSync mode lokal menangani ProductionWriteBlockedError secara jujur tanpa meninggalkan progres palsu", async () => {
    const res = await triggerMarketIntelligenceSync(PROP_ID, {
      env: {},
      manualRunAvailable: () => true,
      ensureNewsSource: async () => {
        throw new ProductionWriteBlockedError("create", "Source");
      },
    });
    expect(res.state).toBe("error");
    expect(res.message).toMatch(/menolak penulisan/);
    expect(isRefreshRunning()).toBe(false);
  });

  it("triggerMarketIntelligenceSync mode lokal menjalankan runFullRefresh di latar dan memanggil invalidateAll sebelum endRefresh", async () => {
    const events: string[] = [];
    let bgTask: Promise<unknown> | null = null;

    const res = await triggerMarketIntelligenceSync(PROP_ID, {
      env: {},
      manualRunAvailable: () => true,
      ensureNewsSource: async () => undefined,
      runFullRefresh: async () => {
        events.push("full_refresh");
        return { failed: false, issues: [], steps: [], outletsRefreshed: [] };
      },
      invalidateAll: () => {
        events.push("invalidate");
      },
      scheduleBackground: (task) => {
        bgTask = task;
      },
    });

    expect(res.state).toBe("running");
    expect(res.refreshStartedAt).toBeTruthy();
    expect(bgTask).not.toBeNull();
    await bgTask;
    expect(events).toEqual(["full_refresh", "invalidate"]);
    expect(isRefreshRunning()).toBe(false);
  });

  it("fail-closed: bila data_pull_begin gagal (error), VHP Cloud & DML tidak boleh melewati kunci antrean namun Jadwal & Pasar tetap berjalan", async () => {
    let vhpCalled = 0;
    let dmlCalled = 0;
    let finishCalled = 0;
    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "awi", scope: "all" },
      {
        env: { VERCEL: "1", SHEETS_PROPERTY_ID: PROP_ID },
        beginPullQueue: async () => ({ state: "error", error: "RPC data_pull_begin timeout" }),
        finishPullQueue: async () => {
          finishCalled += 1;
        },
        triggerVhp: async () => {
          vhpCalled += 1;
          return {
            result: { source: "vhp_cloud", label: "VHP", status: "changed", message: "ok" },
            vhpSync: { state: "completed" },
          };
        },
        syncSheets: async () => {
          dmlCalled += 1;
          return [];
        },
        syncScheduleSocial: async () => ({
          created: 0,
          updated: 0,
          skipped: 1,
          trackedCount: 1,
          metaConnectedAccounts: [],
          metaNote: null,
          checkedAt: "2026-12-28T08:00:00Z",
          collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:00:00Z" },
        }),
        githubActions: {
          configured: true,
          dispatch: async () => undefined,
          latestRun: async () => null,
        },
        invalidateAll: () => undefined,
      },
    );

    expect(vhpCalled).toBe(0);
    expect(dmlCalled).toBe(0);
    expect(finishCalled).toBe(0);
    expect(out.vhpSync.state).toBe("error");
    expect(out.sources.find((s) => s.source === "vhp_cloud")?.status).toBe("error");
    expect(out.sources.find((s) => s.source === "dml")?.status).toBe("error");
    expect(out.sources.find((s) => s.source === "marketing_schedule")?.status).toBe("unchanged");
    expect(out.marketSync.state).toBe("queued");
  });

  it("mode lokal menjalankan sinkronisasi VHP/DML/Jadwal selesai lebih dulu sebelum memulai runFullRefresh (1 proses berat sekaligus)", async () => {
    const order: string[] = [];
    let bgTask: Promise<unknown> | null = null;

    const out = await runUnifiedDataSync(
      { propertyId: PROP_ID, actorUsername: "farras", scope: "all" },
      {
        env: { SHEETS_PROPERTY_ID: PROP_ID },
        manualRunAvailable: () => true,
        beginPullQueue: async () => ({ state: "started", leaseToken: "tok-local" }),
        finishPullQueue: async () => {
          order.push("queue_finish");
        },
        triggerVhp: async () => {
          order.push("vhp_start");
          await new Promise((r) => setTimeout(r, 15));
          order.push("vhp_done");
          return {
            result: { source: "vhp_cloud", label: "VHP", status: "changed", message: "12 stream selesai" },
            vhpSync: { state: "completed" },
          };
        },
        syncSheets: async () => {
          order.push("dml_done");
          return [{ source: "dml", label: "DML", status: "unchanged", message: "tidak berubah" }];
        },
        syncScheduleSocial: async () => {
          order.push("schedule_done");
          return {
            created: 0,
            updated: 0,
            skipped: 2,
            trackedCount: 2,
            metaConnectedAccounts: [],
            metaNote: null,
            checkedAt: "2026-12-28T08:00:00Z",
            collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:00:00Z" },
          };
        },
        ensureNewsSource: async () => {
          order.push("market_prepare");
        },
        runFullRefresh: async () => {
          order.push("market_full_refresh");
          return { failed: false, issues: [], steps: [], outletsRefreshed: [] };
        },
        scheduleBackground: (task) => {
          bgTask = task;
        },
        invalidateAll: () => undefined,
      },
    );

    expect(out.ok).toBe(true);
    expect(out.mode).toBe("local");
    expect(bgTask).not.toBeNull();
    await bgTask;
    expect(order.indexOf("vhp_done")).toBeGreaterThan(-1);
    expect(order.indexOf("queue_finish")).toBeLessThan(order.indexOf("market_prepare"));
    expect(order.indexOf("schedule_done")).toBeLessThan(order.indexOf("market_prepare"));
    expect(order.indexOf("market_prepare")).toBeLessThan(order.indexOf("market_full_refresh"));
  });

  it("buildUnifiedSummary menyertakan status TikTok Ads API ketika berhasil atau gagal", () => {
    const okSummary = buildUnifiedSummary({
      sources: [
        { source: "tiktok_ads", label: "TikTok Ads API", status: "completed", message: "3 kampanye" },
      ],
      scheduleSync: null,
      vhpSync: { state: "not_configured" },
      marketSync: { state: "completed", mode: "remote", message: "ok" },
    });
    expect(okSummary).toContain("TikTok Ads API diperbarui");

    const errSummary = buildUnifiedSummary({
      sources: [
        { source: "tiktok_ads", label: "TikTok Ads API", status: "error", message: "Token kedaluwarsa" },
      ],
      scheduleSync: null,
      vhpSync: { state: "not_configured" },
      marketSync: { state: "completed", mode: "remote", message: "ok" },
    });
    expect(errSummary).toContain("TikTok Ads gagal (Token kedaluwarsa)");
  });
});

describe("Integrasi handler eksisting: /api/admin/scraping & /api/marketing-schedule/sync-social", () => {
  beforeEach(() => {
    if (isRefreshRunning()) endRefresh(false);
  });

  it("POST /api/admin/scraping { job: 'remote' } tetap menarik VHP Cloud + DML + Jadwal Marketing meski Market Scrape sedang berjalan (409) atau cooldown (429)", async () => {
    for (const status of [409, 429] as const) {
      let opCalls = 0;
      const { POST } = createAdminScrapingHandlers({
        checkAccess: async () => null,
        getUser: async () => ({ id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" }),
        githubActions: {
          configured: true,
          latestRun: async () => null,
          dispatch: async () => {
            throw new WorkflowDispatchRefused(
              status === 409 ? "Pembaruan data masih berjalan." : "Baru selesai 2 menit lalu.",
              status,
            );
          },
        },
        triggerOperationalSync: async () => {
          opCalls += 1;
          return {
            sources: [
              { source: "vhp_cloud", label: "VHP Cloud", status: "queued", message: "VHP dipicu" },
              { source: "dml", label: "Google Sheet DML", status: "completed", message: "DML ok" },
              { source: "marketing_schedule", label: "Jadwal Marketing", status: "completed", message: "1 baru" },
            ],
            vhpSync: { state: "queued", beforeRunId: 500, beforeLastSyncedAt: "2026-12-28T03:00:00Z" },
            vhpQueuedBehind: null,
            sheetResults: [],
            scheduleSync: null,
            tiktokSync: { state: "not_configured", message: "belum dikonfigurasi" },
          };
        },
      });

      const res = await POST(
        new Request("http://127.0.0.1:3001/api/admin/scraping", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ job: "remote" }),
        }),
      );
      expect(res.status, String(status)).toBe(202);
      expect(opCalls, String(status)).toBe(1);
      const body = (await res.json()) as {
        status: string;
        vhpSync: { state: string; beforeRunId: number };
        operationalSources: Array<{ source: string }>;
        marketSync: { state: string };
      };
      expect(body.status).toBe("queued");
      expect(body.vhpSync).toMatchObject({ state: "queued", beforeRunId: 500 });
      // fadil tidak boleh melihat baris DML
      expect(body.operationalSources.map((s) => s.source)).toEqual(["vhp_cloud", "marketing_schedule"]);
      expect(body.marketSync.state).toBe(status === 409 ? "in_progress" : "completed");
    }
  });

  it("POST /api/admin/scraping { job: 'local-all' } menjalankan triggerOperationalSync sebelum runFullRefresh dan melaporkan langkah dinamis vhp_cloud", async () => {
    const order: string[] = [];
    const { POST } = createAdminScrapingHandlers({
      checkAccess: async () => null,
      getUser: async () => ({ id: "u-farras", role: "admin", propertyId: PROP_ID, propertyName: "Sanghyang", username: "farras" }),
      ensureNewsSource: async () => undefined,
      triggerOperationalSync: async ({ reporter }) => {
        order.push("operational");
        reporter?.step("vhp_cloud", "berhasil", "12 stream VHP Cloud selesai.");
        return {
          sources: [{ source: "vhp_cloud", label: "VHP Cloud", status: "completed", message: "ok" }],
          vhpSync: { state: "completed" },
          vhpQueuedBehind: null,
          sheetResults: [],
          scheduleSync: null,
          tiktokSync: { state: "not_configured", message: "belum dikonfigurasi" },
        };
      },
      runFullRefresh: async () => {
        order.push("market_full");
        return { failed: false, issues: [], steps: [], outletsRefreshed: [] };
      },
    });

    const res = await POST(
      new Request("http://127.0.0.1:3001/api/admin/scraping", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ job: "local-all" }),
      }),
    );
    expect(res.status).toBe(202);
    // Tunggu task asinkron selesai
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["operational", "market_full"]);
    expect(currentRefresh()?.steps.some((s) => s.key === "vhp_cloud" && s.status === "berhasil")).toBe(true);
    expect(isRefreshRunning()).toBe(false);
  });

  it("POST /api/marketing-schedule/sync-social memicu triggerExternalSync (VHP Cloud + DML + Pasar) dan menyembunyikan baris DML untuk akun departemen", async () => {
    const triggerExternalSync = vi.fn(async () => ({
      operational: {
        sources: [
          { source: "vhp_cloud" as const, label: "VHP Cloud", status: "queued" as const, message: "VHP dipicu" },
          { source: "dml" as const, label: "DML", status: "completed" as const, message: "DML ok" },
        ],
        vhpSync: { state: "queued" as const, beforeRunId: 601 },
        vhpQueuedBehind: null,
        sheetResults: [],
        scheduleSync: null,
        tiktokSync: { state: "not_configured" as const, message: "n/a" },
      },
      marketSync: { state: "queued" as const, mode: "remote" as const, message: "Pasar dipicu" },
    }));

    const handlers = createMarketingScheduleSyncHandlers({
      getUser: async () => ({
        id: "u-ajo",
        role: "staff",
        propertyId: PROP_ID,
        propertyName: "Sanghyang",
        username: "ajo",
      }),
      syncSocial: async () => ({
        created: 1,
        updated: 0,
        skipped: 2,
        trackedCount: 3,
        metaConnectedAccounts: [],
        metaNote: null,
        checkedAt: "2026-12-28T08:00:00Z",
        collected: { candidates: [], metaConnectedAccounts: [], metaNote: null, checkedAt: "2026-12-28T08:00:00Z" },
      }),
      loadPayload: async (p) => ({
        items: [],
        socialMeta: {
          trackedCount: 3,
          persistedSocialCount: 3,
          liveVirtualCount: 0,
          metaConnectedAccounts: [],
          metaNote: null,
          checkedAt: "2026-12-28T08:00:00Z",
        },
        canEdit: p.canEdit,
        defaultOutletKey: p.defaultOutletKey,
        currentUsername: p.username,
        currentDisplayName: p.displayName,
        todayIso: "2026-12-28",
      }),
      invalidate: vi.fn(),
      triggerExternalSync,
    });

    const res = await handlers.POST(
      new Request("http://127.0.0.1:3001/api/marketing-schedule/sync-social", { method: "POST" }),
    );
    expect(res.status).toBe(200);
    expect(triggerExternalSync).toHaveBeenCalledWith(PROP_ID, "ajo");
    const body = (await res.json()) as {
      ok: boolean;
      vhpSync: { state: string; beforeRunId: number };
      marketSync: { state: string };
      externalSources: Array<{ source: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.vhpSync).toEqual({ state: "queued", beforeRunId: 601 });
    expect(body.marketSync.state).toBe("queued");
    // Akun departemen (ajo) tidak melihat baris DML
    expect(body.externalSources.map((s) => s.source)).toEqual(["vhp_cloud"]);
  });
});

describe("client-poll & cache tags & UI KnowledgeGraphView RBAC", () => {
  it("extractVhpPollFields mendukung format /api/sync/all dan /api/data-sheets/vhp-sync serta startVhpBackgroundPolling memanggil ?revalidate=1 saat selesai", async () => {
    expect(
      extractVhpPollFields({
        ok: true,
        vhp: { lastSyncedAt: "2026-12-28T05:00:00Z", workflowRun: { id: 42, status: "completed", conclusion: "success" } },
      }),
    ).toEqual({
      lastSyncedAt: "2026-12-28T05:00:00Z",
      workflowRun: { id: 42, status: "completed", conclusion: "success" },
    });
    expect(
      extractVhpPollFields({
        ok: true,
        lastSyncedAt: "2026-12-28T05:00:00Z",
        workflowRun: { id: 42, status: "in_progress", conclusion: null },
      }),
    ).toEqual({
      lastSyncedAt: "2026-12-28T05:00:00Z",
      workflowRun: { id: 42, status: "in_progress", conclusion: null },
    });

    const fetched: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response(
        JSON.stringify({
          ok: true,
          vhp: {
            lastSyncedAt: "2026-12-28T08:15:00Z",
            workflowRun: { id: 901, status: "completed", conclusion: "success" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      const done = await new Promise<{ ok: boolean; conclusion: string | null; timedOut: boolean }>((resolve) => {
        startVhpBackgroundPolling({
          endpoint: "/api/sync/all",
          context: { baselineSyncAt: "2026-12-28T03:00:00Z", beforeRunId: 900, activeRunId: null },
          intervalMs: 10,
          maxTicks: 5,
          onDone: resolve,
        });
      });
      expect(done).toEqual({ ok: true, conclusion: "success", timedOut: false });
      expect(fetched).toEqual(["/api/sync/all", "/api/sync/all?revalidate=1"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("INVALIDATION_GROUPS menyertakan marketingSchedule pada mutasi VHP, Sheets, Sosmed, Pasar, & Unified Sync", () => {
    for (const group of [
      INVALIDATION_GROUPS.forVhpMutation(PROP_ID),
      INVALIDATION_GROUPS.forVhpDailyInventoryMutation(PROP_ID),
      INVALIDATION_GROUPS.forSheetsMutation(PROP_ID),
      INVALIDATION_GROUPS.forMarketingSosmedMutation(PROP_ID),
      INVALIDATION_GROUPS.forMarketRefreshMutation(PROP_ID),
      INVALIDATION_GROUPS.forUnifiedSyncMutation(PROP_ID),
    ]) {
      expect(group).toContain(CACHE_TAGS.marketingSchedule(PROP_ID));
    }
  });

  it("KnowledgeGraphView menampilkan tombol Tarik Data Sekarang hanya untuk akun canSyncData=true dan menyembunyikannya untuk akun baca-saja (GM)", () => {
    const editableHtml = renderToStaticMarkup(
      createElement<NonNullable<Parameters<typeof KnowledgeGraphView>[0]>>(KnowledgeGraphView, {
        canSyncData: true,
        canViewForecast: false,
      }),
    );
    expect(editableHtml).toContain("Tarik Data Sekarang");
    expect(editableHtml).toContain("Memuat…");

    const readOnlyHtml = renderToStaticMarkup(
      createElement<NonNullable<Parameters<typeof KnowledgeGraphView>[0]>>(KnowledgeGraphView, {
        canSyncData: false,
        canViewForecast: false,
      }),
    );
    expect(readOnlyHtml).not.toContain("Tarik Data Sekarang");
    expect(readOnlyHtml).toContain("Memuat…");
  });

  it("ALL_REFRESH_STEPS tetap 12 langkah pasar murni (tanpa mencemari heartbeat/full-refresh dengan langkah operasional 'menunggu'), sementara SSE tetap mendukung OPERATIONAL_REFRESH_STEPS dan menyaring RBAC", async () => {
    const marketKeys = ALL_REFRESH_STEPS.map((s) => s.key);
    expect(marketKeys).toHaveLength(12);
    for (const op of OPERATIONAL_REFRESH_STEPS) {
      expect(marketKeys).not.toContain(op.key);
    }

    if (isRefreshRunning()) endRefresh(false);
    beginRefresh("lokal");
    updateStep("vhp_cloud", "berhasil", "12 stream VHP selesai.");
    updateStep("google_sheets", "berhasil", "DML diperbarui.");
    updateStep("jadwal_marketing", "berhasil", "Jadwal sinkron.");
    updateStep("tiktok_ads", "berhasil", "TikTok Ads diperbarui.");
    endRefresh(false);

    const full = currentRefresh();
    expect(full?.steps.map((s) => s.key)).toContain("vhp_cloud");
    expect(full?.steps.map((s) => s.key)).toContain("google_sheets");

    // Akun marketing (fadil): google_sheets (DML) wajib disaring; tiktok_ads tetap tampil
    const forFadil = filterRefreshStateForUser(full, {
      canAccessDml: false,
      canAccessRestrictedMarketing: true,
    });
    expect(forFadil?.steps.map((s) => s.key)).not.toContain("google_sheets");
    expect(forFadil?.steps.map((s) => s.key)).toContain("tiktok_ads");
    expect(forFadil?.steps.map((s) => s.key)).toContain("vhp_cloud");

    // Akun departemen (ajo): google_sheets & tiktok_ads keduanya disaring
    const forAjo = filterRefreshStateForUser(full, {
      canAccessDml: false,
      canAccessRestrictedMarketing: false,
    });
    expect(forAjo?.steps.map((s) => s.key)).not.toContain("google_sheets");
    expect(forAjo?.steps.map((s) => s.key)).not.toContain("tiktok_ads");

    // SSE stream dengan transform menyaring langkah sebelum dikirim ke klien
    const controller = new AbortController();
    const sseRes = progressStreamResponse(controller.signal, 60_000, (state) =>
      filterRefreshStateForUser(state, { canAccessDml: false, canAccessRestrictedMarketing: true }),
    );
    const sseText = await sseRes.text();
    expect(sseText).not.toContain("google_sheets");
    expect(sseText).toContain("vhp_cloud");
  });

  it("serialisasi proses berat lokal lintas endpoint: Chromium menunggu worker VHP lokal selesai, dan worker VHP lokal menunggu Chromium selesai", async () => {
    if (isRefreshRunning()) endRefresh(false);
    const timeline: string[] = [];
    let releaseVhp!: () => void;
    const vhpGate = new Promise<void>((resolve) => {
      releaseVhp = resolve;
    });

    // 1. Mulai worker VHP lokal dari satu permintaan (mis. /jadwal-marketing)
    const opPromise = runOperationalSyncSources(
      { propertyId: PROP_ID, actorUsername: "farras", includeVhpAndDml: true, includeSchedule: false, includeTiktok: false },
      {
        env: { SHEETS_PROPERTY_ID: PROP_ID },
        manualRunAvailable: () => true,
        beginPullQueue: async () => ({ state: "started", leaseToken: "tok-heavy-1" }),
        finishPullQueue: async () => undefined,
        triggerVhp: async () => {
          timeline.push("vhp_started");
          await vhpGate;
          timeline.push("vhp_finished");
          return {
            result: { source: "vhp_cloud", label: "VHP", status: "changed", message: "ok" },
            vhpSync: { state: "completed" },
          };
        },
        syncSheets: async () => [],
      },
    );

    // Beri kesempatan vhp_started tercatat
    await new Promise((r) => setTimeout(r, 10));
    expect(timeline).toEqual(["vhp_started"]);

    // 2. Permintaan lain memicu Chromium lokal -> WAJIB menunggu vhp_finished
    let bgTask: Promise<unknown> | null = null;
    await triggerMarketIntelligenceSync(PROP_ID, {
      env: {},
      manualRunAvailable: () => true,
      ensureNewsSource: async () => undefined,
      runFullRefresh: async () => {
        timeline.push("chromium_started");
        return { failed: false, issues: [], steps: [], outletsRefreshed: [] };
      },
      invalidateAll: () => undefined,
      scheduleBackground: (t) => {
        bgTask = t;
      },
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(timeline).toEqual(["vhp_started"]);

    releaseVhp();
    await opPromise;
    await bgTask;
    expect(timeline).toEqual(["vhp_started", "vhp_finished", "chromium_started"]);

    // 3. Sebaliknya, jika Chromium lokal sedang aktif, worker VHP lokal standalone menunggu Chromium selesai
    const reverseTimeline: string[] = [];
    let releaseChromium!: () => void;
    const chromiumTask = trackLocalChromiumTask(
      new Promise<void>((resolve) => {
        reverseTimeline.push("chromium_active");
        releaseChromium = () => {
          reverseTimeline.push("chromium_done");
          resolve();
        };
      }),
    );

    const vhpWaiting = runOperationalSyncSources(
      { propertyId: PROP_ID, actorUsername: "farras", includeVhpAndDml: true, includeSchedule: false, includeTiktok: false },
      {
        env: { SHEETS_PROPERTY_ID: PROP_ID },
        manualRunAvailable: () => true,
        beginPullQueue: async () => ({ state: "started", leaseToken: "tok-heavy-2" }),
        finishPullQueue: async () => undefined,
        triggerVhp: async () => {
          reverseTimeline.push("vhp_after_chromium");
          return {
            result: { source: "vhp_cloud", label: "VHP", status: "changed", message: "ok" },
            vhpSync: { state: "completed" },
          };
        },
        syncSheets: async () => [],
      },
    );

    await new Promise((r) => setTimeout(r, 15));
    expect(reverseTimeline).toEqual(["chromium_active"]);
    releaseChromium();
    await Promise.all([chromiumTask, vhpWaiting]);
    expect(reverseTimeline).toEqual(["chromium_active", "chromium_done", "vhp_after_chromium"]);
  });

  it("announceUnifiedRefreshEnded & subscribeUnifiedRefreshEnded mengirim sinyal same-tab lewat CustomEvent walau BroadcastChannel tidak tersedia dan melakukan deduplikasi startedAt", () => {
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const fakeWindow = {
      addEventListener: (type: string, fn: (e: Event) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (e: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (event: Event) => {
        for (const fn of listeners.get(event.type) ?? []) fn(event);
        return true;
      },
    };
    const origWindow = globalThis.window;
    const origBC = globalThis.BroadcastChannel;
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, "BroadcastChannel", { value: undefined, configurable: true, writable: true });

    try {
      const received: string[] = [];
      const unsubscribe = subscribeUnifiedRefreshEnded((ended) => {
        received.push(ended.startedAt);
      });
      announceUnifiedRefreshEnded({ startedAt: "2026-12-28T09:00:00.000Z" });
      // Duplikat startedAt wajib diabaikan
      announceUnifiedRefreshEnded({ startedAt: "2026-12-28T09:00:00.000Z" });
      announceUnifiedRefreshEnded({ startedAt: "2026-12-28T09:01:00.000Z" });
      unsubscribe();
      announceUnifiedRefreshEnded({ startedAt: "2026-12-28T09:02:00.000Z" });

      expect(received).toEqual(["2026-12-28T09:00:00.000Z", "2026-12-28T09:01:00.000Z"]);
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true, writable: true });
      Object.defineProperty(globalThis, "BroadcastChannel", { value: origBC, configurable: true, writable: true });
    }
  });
});
