import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import {
  formatLocalWorkerSyncSummary,
  LOCAL_WORKER_TIMEOUT_MS,
  MIN_SECONDS_BETWEEN_VHP_DISPATCH,
  triggerVhpCloudSyncForDataSheets,
  VHP_FULL_SYNC_STREAMS,
  VHP_MANUAL_SYNC_STREAMS,
  VHP_STREAM_WORKFLOW_FILE,
} from "./sync-trigger";

describe("triggerVhpCloudSyncForDataSheets (Tombol Tarik Data Sekarang)", () => {
  it("mengirim workflow_dispatch vhp-cloud-stream.yml pada target produksi dan mengembalikan status queued", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      if (url.endsWith("/runs?per_page=1")) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 100,
                status: "completed",
                conclusion: "success",
                event: "schedule",
                created_at: "2026-12-10T02:00:00Z",
                updated_at: "2026-12-10T02:05:00Z",
                html_url: "https://github.com/org/repo/actions/runs/100",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/dispatches")) {
        return new Response(null, { status: 204 });
      }
      return new Response("not found", { status: 404 });
    });

    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      env: {
        VERCEL: "1",
        GITHUB_DISPATCH_TOKEN: "ghp_test_token_1234567890",
        GITHUB_REPO: "sanghyanganyerresort/sanghyang-analytics",
        GITHUB_DISPATCH_REF: "main",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      getOverview: async () => ({
        propertyId: "prop-1",
        source: "vhp_cloud_readonly",
        status: "ok",
        version: 12,
        businessDate: "2026-12-10",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-09",
        lastSyncedAt: "2026-12-10T04:01:00Z",
        lastChangedAt: "2026-12-10T03:56:00Z",
        error: null,
        streams: {},
      }),
      now: () => new Date("2026-12-10T06:00:00Z"),
    });

    expect(out.result.source).toBe("vhp_cloud");
    expect(out.result.status).toBe("changed");
    expect(out.result.message).toContain("±15–25 menit");
    expect(out.vhpSync.state).toBe("queued");
    expect(out.vhpSync.beforeRunId).toBe(100);
    expect(calls.some((c) => c.url.includes(`/workflows/${VHP_STREAM_WORKFLOW_FILE}/dispatches`) && c.method === "POST")).toBe(true);
    const dispatchCall = calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(dispatchCall.body!)).toEqual({
      ref: "main",
      inputs: {
        streams: VHP_FULL_SYNC_STREAMS,
        chunk_by_month: "true",
        force_full: "true",
        dry_run: "false",
      },
    });
  });

  function runsFetch(status: string) {
    return vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? new Response(null, { status: 204 })
        : new Response(
            JSON.stringify({
              workflow_runs: [
                {
                  id: 200,
                  status,
                  conclusion: null,
                  event: "workflow_dispatch",
                  created_at: "2026-12-10T05:59:00Z",
                  updated_at: "2026-12-10T05:59:30Z",
                  html_url: "https://github.com/org/repo/actions/runs/200",
                },
              ],
            }),
            { status: 200 },
          ),
    );
  }

  const productionDeps = (fetchMock: ReturnType<typeof runsFetch>) => ({
    env: {
      VERCEL: "1",
      GITHUB_DISPATCH_TOKEN: "ghp_test_token_1234567890",
      GITHUB_REPO: "sanghyanganyerresort/sanghyang-analytics",
    },
    fetchImpl: fetchMock as unknown as typeof fetch,
    getOverview: async () => ({
      propertyId: "prop-1",
      source: "vhp_cloud_readonly" as const,
      status: "ok" as const,
      version: 12,
      businessDate: "2026-12-10",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-09",
      lastSyncedAt: "2026-12-10T04:01:00Z",
      lastChangedAt: null,
      error: null,
      streams: {},
    }),
    now: () => new Date("2026-12-10T06:00:00Z"),
  });

  it("ikut menunggu run VHP Cloud yang masih antre belum mulai (queued/waiting), tanpa memicu run baru", async () => {
    for (const pendingStatus of ["queued", "waiting"]) {
      const fetchMock = runsFetch(pendingStatus);
      const out = await triggerVhpCloudSyncForDataSheets("prop-1", productionDeps(fetchMock));

      expect(out.result.status, pendingStatus).toBe("unchanged");
      expect(out.vhpSync, pendingStatus).toMatchObject({ state: "queued", runId: 200 });
      expect(fetchMock, pendingStatus).toHaveBeenCalledTimes(1);
    }
  });

  it("mengantrekan run VHP Cloud baru di belakang run yang sedang berjalan", async () => {
    const fetchMock = runsFetch("in_progress");
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", productionDeps(fetchMock));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]?.method).toBe("POST");
    expect(out.result.status).toBe("changed");
    expect(out.result.message).toMatch(/masuk antrean/);
    // The poller waits past run 200 for the newly dispatched run.
    expect(out.vhpSync).toMatchObject({ state: "queued", beforeRunId: 200 });
  });

  it("tidak mengirim dispatch ganda ketika recentDispatch baru dikirim beberapa detik lalu dan GitHub API masih menampilkan beforeRunId lama", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? new Response(null, { status: 204 })
        : new Response(
            JSON.stringify({
              workflow_runs: [
                {
                  id: 100,
                  status: "completed",
                  conclusion: "success",
                  event: "schedule",
                  created_at: "2026-12-10T02:00:00Z",
                  updated_at: "2026-12-10T02:05:00Z",
                  html_url: "https://github.com/org/repo/actions/runs/100",
                },
              ],
            }),
            { status: 200 },
          ),
    );
    const nowMs = Date.parse("2026-12-10T06:00:05Z");
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      ...productionDeps(fetchMock),
      now: () => new Date(nowMs),
      recentDispatch: {
        beforeRunId: 100,
        dispatchedAtMs: nowMs - 4_000,
        beforeLastSyncedAt: "2026-12-10T04:01:00Z",
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.result.status).toBe("unchanged");
    expect(out.vhpSync).toEqual({
      state: "queued",
      beforeRunId: 100,
      beforeLastSyncedAt: "2026-12-10T04:01:00Z",
    });
  });

  it("tetap mengirim dispatch baru saat run sudah in_progress meski recentDispatch diisi", async () => {
    const fetchMock = runsFetch("in_progress");
    const nowMs = Date.parse("2026-12-10T06:00:05Z");
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      ...productionDeps(fetchMock),
      now: () => new Date(nowMs),
      recentDispatch: {
        beforeRunId: 200,
        dispatchedAtMs: nowMs - 4_000,
        beforeLastSyncedAt: "2026-12-10T04:01:00Z",
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]?.method).toBe("POST");
    expect(out.vhpSync).toMatchObject({ state: "queued", beforeRunId: 200 });
  });

  it("menjalankan sinkronisasi worker lokal non-blocking saat mode lokal terkonfigurasi dan gagal jujur saat error", async () => {
    const spawnCalls: Array<string[]> = [];
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      env: {
        DATABASE_URL: "postgresql://user:pass@127.0.0.1:55432/sanghyang_analytics",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3001",
        VHP_CLOUD_USERNAME: "op1",
        VHP_CLOUD_PASSWORD: "secret",
        CRON_SECRET: "local-cron-secret",
      },
      localWorkerAvailable: () => true,
      runLocalWorker: async (args) => {
        spawnCalls.push(args);
        return { ok: true, summary: "Tersinkron 280 barang baru & 119 transfer" };
      },
      getOverview: async () => ({
        propertyId: "prop-1",
        source: "vhp_cloud_readonly",
        status: "ok",
        version: 15,
        businessDate: "2026-12-10",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-09",
        lastSyncedAt: "2026-12-10T06:00:05Z",
        lastChangedAt: "2026-12-10T06:00:05Z",
        error: null,
        streams: {},
      }),
    });

    expect(out.result.status).toBe("changed");
    expect(out.vhpSync.state).toBe("completed");
    expect(spawnCalls[0]).toContain("http://127.0.0.1:3001/api/ingest/vhp-cloud");
    expect(spawnCalls[0]).toContain(VHP_MANUAL_SYNC_STREAMS);
    expect(spawnCalls[0]).not.toContain("--smart-incremental");
  });

  it("mengembalikan status error secara jujur jika GitHub menolak token dispatch (HTTP 403)", async () => {
    const fetchMock = vi.fn(async () => new Response("forbidden", { status: 403 }));
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      env: {
        VERCEL: "1",
        GITHUB_DISPATCH_TOKEN: "bad_token",
        GITHUB_REPO: "sanghyanganyerresort/sanghyang-analytics",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      getOverview: async () => ({
        propertyId: "prop-1",
        source: "vhp_cloud_readonly",
        status: "ok",
        version: 1,
        businessDate: "2026-12-10",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-09",
        lastSyncedAt: "2026-12-10T04:01:00Z",
        lastChangedAt: null,
        error: null,
        streams: {},
      }),
    });

    expect(out.result.status).toBe("error");
    expect(out.vhpSync.state).toBe("error");
  });

  it("tetap mengarah ke loopback lokal meski VHP_VERCEL_INGEST_URL produksi terbawa dari .env.local", async () => {
    const spawnCalls: Array<string[]> = [];
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      env: {
        DATABASE_URL: "postgresql://user:pass@127.0.0.1:55432/sanghyang_analytics",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3001",
        VHP_VERCEL_INGEST_URL: "https://analytics.sanghyang.com/api/ingest/vhp-cloud",
        VHP_CLOUD_USERNAME: "op1",
        VHP_CLOUD_PASSWORD: "secret",
        VHP_INGEST_SECRET: "local-secret",
      },
      localWorkerAvailable: () => true,
      runLocalWorker: async (args) => {
        spawnCalls.push(args);
        return { ok: true, summary: "ok" };
      },
      getOverview: async () => ({
        propertyId: "prop-1",
        source: "vhp_cloud_readonly",
        status: "ok",
        version: 1,
        businessDate: "2026-12-10",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-09",
        lastSyncedAt: "2026-12-10T06:00:05Z",
        lastChangedAt: null,
        error: null,
        streams: {},
      }),
    });

    expect(out.result.status).toBe("changed");
    expect(out.vhpSync.state).toBe("completed");
    expect(spawnCalls[0]).toContain("http://127.0.0.1:3001/api/ingest/vhp-cloud");
    expect(spawnCalls[0]).not.toContain("https://analytics.sanghyang.com/api/ingest/vhp-cloud");
  });

  it("menolak VHP_LOCAL_INGEST_URL yang tidak menunjuk loopback", async () => {
    const out = await triggerVhpCloudSyncForDataSheets("prop-1", {
      env: {
        DATABASE_URL: "postgresql://user:pass@127.0.0.1:55432/sanghyang_analytics",
        VHP_LOCAL_INGEST_URL: "https://evil.example/api/ingest/vhp-cloud",
        VHP_CLOUD_USERNAME: "op1",
        VHP_CLOUD_PASSWORD: "secret",
        VHP_INGEST_SECRET: "local-secret",
      },
      localWorkerAvailable: () => true,
    });

    expect(out.result.status).toBe("error");
    expect(out.vhpSync.state).toBe("error");
  });

  it("formatLocalWorkerSyncSummary merangkum auditOpeningUpdated, auditNewItemsPulled, dan transfersPosted dengan bersih", () => {
    expect(
      formatLocalWorkerSyncSummary(
        JSON.stringify({
          ok: true,
          chunks: [
            { response: { counts: { transfersPosted: 4 } } },
            { response: { counts: { auditNewItemsPulled: 2, auditOpeningUpdated: 6 } } },
          ],
        }),
      ),
    ).toBe("Sinkron VHP lokal selesai (+2 barang baru, 6 stok awal disesuaikan, +4 transfer).");

    expect(
      formatLocalWorkerSyncSummary(
        JSON.stringify({
          ok: true,
          chunks: [{ response: { counts: { auditOpeningUpdated: 6 } } }],
        }),
      ),
    ).toBe("Sinkron VHP lokal selesai (6 stok awal disesuaikan).");

    expect(formatLocalWorkerSyncSummary(JSON.stringify({ ok: true, chunks: [] }))).toBe(
      "Data VHP Cloud berhasil disinkronkan ke aplikasi lokal.",
    );
    expect(formatLocalWorkerSyncSummary("")).toBe("Data VHP Cloud berhasil ditarik ke aplikasi lokal.");
  });

  it("menyertakan seluruh 12 stream penuh (termasuk finance) pada VHP_FULL_SYNC_STREAMS dan VHP_MANUAL_SYNC_STREAMS serta memberi batas waktu worker lokal yang cukup (>= 180 detik, di bawah lease 240 detik)", () => {
    const streams = VHP_MANUAL_SYNC_STREAMS.split(",");
    expect(streams).toHaveLength(12);
    expect(streams).toContain("fo-turnover");
    expect(streams).toContain("fo-journal");
    expect(streams).toContain("finance");
    expect(streams).toContain("pnl");
    expect(streams).toContain("occupancy");
    expect(streams).toContain("report-archive-daily");
    expect(streams).not.toContain("report-archive");
    const fullStreams = VHP_FULL_SYNC_STREAMS.split(",");
    expect(fullStreams).toHaveLength(12);
    expect(fullStreams).toContain("fo-turnover");
    expect(fullStreams).toContain("fo-journal");
    expect(fullStreams).toContain("finance");
    expect(fullStreams).toContain("pnl");
    expect(fullStreams).toContain("report-archive");
    expect(LOCAL_WORKER_TIMEOUT_MS).toBeGreaterThanOrEqual(210_000);
    expect(LOCAL_WORKER_TIMEOUT_MS).toBeLessThan(240_000);
  });

  it("jeda 30 detik hanya membatasi klik ganda workflow_dispatch, tidak pernah memblokir tarikan manual setelah run schedule", async () => {
    expect(MIN_SECONDS_BETWEEN_VHP_DISPATCH).toBe(30);

    const makeFetch = (event: string, secondsAgo: number) => {
      const nowMs = Date.parse("2026-12-10T06:00:00Z");
      const updatedAt = new Date(nowMs - secondsAgo * 1000).toISOString();
      return vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(null, { status: 204 })
          : new Response(
              JSON.stringify({
                workflow_runs: [
                  {
                    id: 300,
                    status: "completed",
                    conclusion: "success",
                    event,
                    created_at: updatedAt,
                    updated_at: updatedAt,
                    html_url: "https://github.com/org/repo/actions/runs/300",
                  },
                ],
              }),
              { status: 200 },
            ),
      );
    };

    // 1. Run schedule baru selesai 5 detik lalu -> tombol manual TETAP langsung mengirim dispatch penuh!
    const schedFetch = makeFetch("schedule", 5);
    const afterSched = await triggerVhpCloudSyncForDataSheets("prop-1", productionDeps(schedFetch));
    expect(afterSched.result.status).toBe("changed");
    expect(afterSched.vhpSync.state).toBe("queued");
    expect(schedFetch).toHaveBeenCalledTimes(2);

    // 2. Run workflow_dispatch baru selesai 10 detik lalu (< 30 detik) -> debounce klik ganda.
    const manualRecentFetch = makeFetch("workflow_dispatch", 10);
    const debounced = await triggerVhpCloudSyncForDataSheets("prop-1", productionDeps(manualRecentFetch));
    expect(debounced.result.status).toBe("unchanged");
    expect(debounced.vhpSync.state).toBe("completed");
    expect(manualRecentFetch).toHaveBeenCalledTimes(1);

    // 3. Run workflow_dispatch selesai 35 detik lalu (> 30 detik) -> diizinkan mengirim dispatch baru.
    const manualReadyFetch = makeFetch("workflow_dispatch", 35);
    const allowed = await triggerVhpCloudSyncForDataSheets("prop-1", productionDeps(manualReadyFetch));
    expect(allowed.result.status).toBe("changed");
    expect(allowed.vhpSync.state).toBe("queued");
    expect(manualReadyFetch).toHaveBeenCalledTimes(2);
  });
});
