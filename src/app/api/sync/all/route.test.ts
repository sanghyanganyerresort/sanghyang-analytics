import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import type { UnifiedSyncOutcome } from "@/lib/sync/unified-sync";
import { createUnifiedSyncHandlers } from "./route";

const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
const NO_INDEX = "noindex, nofollow, noarchive, nosnippet, noimageindex";

type MockUser = {
  id: string;
  role: string;
  propertyId: string | null;
  propertyName: string | null;
  username: string;
} | null;

function sampleOutcome(overrides: Partial<UnifiedSyncOutcome> = {}): UnifiedSyncOutcome {
  return {
    ok: true,
    hasErrors: false,
    triggeredAt: "2026-12-28T08:15:00.000Z",
    propertyId: PROP_ID,
    scope: "all",
    mode: "remote",
    sources: [
      { source: "vhp_cloud", label: "VHP Cloud (12 Stream Baca-Saja)", status: "queued", message: "VHP dipicu di latar." },
      { source: "dml", label: "Google Sheet DML", status: "completed", message: "2 sheet DML diperbarui." },
      { source: "marketing_schedule", label: "Jadwal Marketing (Promo Sosmed & Meta IG)", status: "completed", message: "1 baru." },
      { source: "market_intelligence", label: "Data Pasar (6 Outlet & Knowledge Graph)", status: "queued", message: "Pasar dipicu di latar." },
      { source: "tiktok_ads", label: "TikTok Ads API", status: "completed", message: "TikTok Ads diperbarui." },
    ],
    vhpSync: { state: "queued", beforeRunId: 500, beforeLastSyncedAt: "2026-12-28T03:07:00Z" },
    vhpQueuedBehind: null,
    sheetResults: [],
    scheduleSync: {
      created: 1,
      updated: 0,
      skipped: 4,
      trackedCount: 5,
      metaConnectedAccounts: ["sanghyangresort"],
      metaNote: null,
      checkedAt: "2026-12-28T08:15:00.000Z",
      collected: {
        candidates: [],
        metaConnectedAccounts: ["sanghyangresort"],
        metaNote: null,
        checkedAt: "2026-12-28T08:15:00.000Z",
      },
    },
    tiktokSync: { state: "completed", message: "TikTok Ads diperbarui." },
    marketSync: { state: "queued", mode: "remote", message: "Pasar dipicu di latar." },
    hasBackgroundWork: true,
    summaryText: "VHP Cloud (12 stream) sedang ditarik di latar · Jadwal Marketing: 1 baru, 0 diperbarui (4 sesuai) · Google Sheet DML diperbarui.",
    ...overrides,
  };
}

describe("API /api/sync/all (GET & POST)", () => {
  let activeUser: MockUser = null;

  beforeEach(() => {
    activeUser = null;
  });

  it("GET menolak anon (401), gm (403 read-only), owner/direksi (403), dan properti tidak cocok (403); mengizinkan fadil, departemen, & admin (200) plus ?revalidate=1", async () => {
    const invalidateAll = vi.fn();
    const handlers = createUnifiedSyncHandlers({
      env: { SHEETS_PROPERTY_ID: PROP_ID, VERCEL: "1" },
      getUser: async () => activeUser,
      getVhpOverview: async () => ({
        propertyId: PROP_ID,
        source: "vhp_cloud_readonly",
        status: "ok",
        version: 40,
        businessDate: "2026-12-28",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-27",
        lastSyncedAt: "2026-12-28T03:20:00Z",
        lastChangedAt: "2026-12-28T03:20:00Z",
        error: null,
        streams: {},
      }),
      getLatestVhpRun: async () => ({
        id: 501,
        status: "completed",
        conclusion: "success",
        event: "workflow_dispatch",
        createdAt: "2026-12-28T03:10:00Z",
        updatedAt: "2026-12-28T03:20:00Z",
        htmlUrl: "https://github.com/org/repo/actions/runs/501",
      }),
      githubActions: { configured: false, latestRun: async () => null, dispatch: async () => undefined },
      readQueueRow: async () => null,
      invalidateAll,
    });

    // Anon -> 401
    const r401 = await handlers.GET(new NextRequest("http://127.0.0.1:3001/api/sync/all"));
    expect(r401.status).toBe(401);
    expect(r401.headers.get("cache-control")).toBe("no-store");
    expect(r401.headers.get("x-robots-tag")).toBe(NO_INDEX);

    // GM -> 403 READ_ONLY
    activeUser = { id: "u-gm", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gm" };
    const rGm = await handlers.GET(new NextRequest("http://127.0.0.1:3001/api/sync/all"));
    expect(rGm.status).toBe(403);
    expect(await rGm.json()).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });

    // Owner, Direksi, dan amy (strictDataSheetsOnly) -> 403
    for (const u of ["owner", "direksi", "amy"]) {
      activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
      const r = await handlers.GET(new NextRequest("http://127.0.0.1:3001/api/sync/all"));
      expect(r.status, u).toBe(403);
      expect(await r.json()).toEqual({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });
    }

    // Properti lain -> 403
    activeUser = {
      id: "u-farras",
      role: "admin",
      propertyId: "99999999-9999-4999-8999-999999999999",
      propertyName: "Lain",
      username: "farras",
    };
    expect((await handlers.GET(new NextRequest("http://127.0.0.1:3001/api/sync/all"))).status).toBe(403);

    // fadil, ajo, devita, trian, farras -> 200
    for (const u of ["fadil", "ajo", "devita", "trian", "farras"]) {
      activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
      const res = await handlers.GET(new NextRequest("http://127.0.0.1:3001/api/sync/all?revalidate=1"));
      expect(res.status, u).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-robots-tag")).toBe(NO_INDEX);
      const body = (await res.json()) as { ok: boolean; revalidated: boolean; vhp: { version: number; workflowRun: { id: number } } };
      expect(body.ok).toBe(true);
      expect(body.revalidated).toBe(true);
      expect(body.vhp.version).toBe(40);
      expect(body.vhp.workflowRun.id).toBe(501);
    }
    expect(invalidateAll).toHaveBeenCalledTimes(5);
  });

  it("POST menolak payload invalid (400), menolak gm/owner (403), menyaring baris DML & TikTok sesuai RBAC, dan mengembalikan 502 saat semua sumber gagal", async () => {
    const runSync = vi.fn(async () => sampleOutcome());
    const handlers = createUnifiedSyncHandlers({
      env: { SHEETS_PROPERTY_ID: PROP_ID, VERCEL: "1" },
      getUser: async () => activeUser,
      runSync,
    });

    // GM dan amy (strictDataSheetsOnly) ditolak 403
    for (const deniedUser of ["gm", "amy"] as const) {
      activeUser = {
        id: `u-${deniedUser}`,
        role: "staff",
        propertyId: PROP_ID,
        propertyName: "Sanghyang",
        username: deniedUser,
      };
      expect(
        (await handlers.POST(new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }))).status,
        deniedUser,
      ).toBe(403);
    }

    // Payload rusak & scope tidak dikenal -> 400
    activeUser = { id: "u-farras", role: "admin", propertyId: PROP_ID, propertyName: "Sanghyang", username: "farras" };
    for (const badBody of ["{bad", JSON.stringify([]), JSON.stringify({ scope: "invalid" }), JSON.stringify({ skipTiktok: "yes" })]) {
      const r400 = await handlers.POST(
        new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST", body: badBody }),
      );
      expect(r400.status, badBody).toBe(400);
    }
    expect(runSync).not.toHaveBeenCalled();

    // fadil (marketing): melihat vhp_cloud, marketing_schedule, market_intelligence, tiktok_ads; TIDAK melihat dml di sources maupun summaryText
    activeUser = { id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" };
    const fadilRes = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST", body: JSON.stringify({ scope: "all" }) }),
    );
    expect(fadilRes.status).toBe(200);
    const fadilBody = (await fadilRes.json()) as {
      ok: boolean;
      summaryText: string;
      sources: Array<{ source: string }>;
    };
    expect(fadilBody.ok).toBe(true);
    expect(fadilBody.sources.map((s) => s.source)).toEqual([
      "vhp_cloud",
      "marketing_schedule",
      "market_intelligence",
      "tiktok_ads",
    ]);
    expect(fadilBody.summaryText).not.toContain("DML");

    // ajo (department): TIDAK melihat dml maupun tiktok_ads
    activeUser = { id: "u-ajo", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "ajo" };
    const ajoRes = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }),
    );
    expect(ajoRes.status).toBe(200);
    const ajoBody = (await ajoRes.json()) as { sources: Array<{ source: string }>; summaryText: string };
    expect(ajoBody.sources.map((s) => s.source)).toEqual([
      "vhp_cloud",
      "marketing_schedule",
      "market_intelligence",
    ]);
    expect(ajoBody.summaryText).not.toContain("DML");

    // trian (all_in): melihat seluruh 5 sumber termasuk dml dan tiktok_ads
    activeUser = { id: "u-trian", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "trian" };
    const trianRes = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }),
    );
    expect(trianRes.status).toBe(200);
    const trianBody = (await trianRes.json()) as { sources: Array<{ source: string }>; summaryText: string };
    expect(trianBody.sources.map((s) => s.source)).toEqual([
      "vhp_cloud",
      "dml",
      "marketing_schedule",
      "market_intelligence",
      "tiktok_ads",
    ]);
    expect(trianBody.summaryText).toContain("Google Sheet DML diperbarui");

    // Kegagalan total (ok=false) -> 502 jujur
    runSync.mockResolvedValueOnce(
      sampleOutcome({
        ok: false,
        hasErrors: true,
        hasBackgroundWork: false,
        vhpSync: { state: "error" },
        marketSync: { state: "error", mode: "remote", message: "GitHub 502" },
        sources: [{ source: "vhp_cloud", label: "VHP Cloud", status: "error", message: "GitHub 502" }],
      }),
    );
    const failRes = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }),
    );
    expect(failRes.status).toBe(502);

    // Regresi RBAC: jika seluruh sumber YANG TERLIHAT oleh fadil gagal sementara DML (tersembunyi) berhasil,
    // respons ke fadil WAJIB 502 (ok: false, hasErrors: true), tidak boleh 200 palsu!
    activeUser = { id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" };
    runSync.mockResolvedValueOnce(
      sampleOutcome({
        ok: true,
        hasErrors: true,
        hasBackgroundWork: false,
        vhpSync: { state: "error" },
        marketSync: { state: "error", mode: "remote", message: "GitHub 502" },
        scheduleSync: null,
        sources: [
          { source: "vhp_cloud", label: "VHP Cloud", status: "error", message: "HTTP 403" },
          { source: "dml", label: "Google Sheet DML", status: "unchanged", message: "tidak berubah" },
          { source: "marketing_schedule", label: "Jadwal Marketing", status: "error", message: "Meta error" },
          { source: "market_intelligence", label: "Data Pasar", status: "error", message: "GitHub 502" },
        ],
      }),
    );
    const fadilAllVisibleFail = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }),
    );
    expect(fadilAllVisibleFail.status).toBe(502);
    const fadilFailBody = (await fadilAllVisibleFail.json()) as { ok: boolean; hasErrors: boolean; sources: Array<{ source: string }> };
    expect(fadilFailBody.ok).toBe(false);
    expect(fadilFailBody.hasErrors).toBe(true);
    expect(fadilFailBody.sources.map((s) => s.source)).not.toContain("dml");

    // Partial failure (VHP gagal, Jadwal berhasil) -> HTTP 200 tetapi hasErrors: true agar UI tidak menampilkan banner sukses hijau palsu!
    runSync.mockResolvedValueOnce(
      sampleOutcome({
        ok: true,
        hasErrors: true,
        hasBackgroundWork: false,
        vhpSync: { state: "error" },
        sources: [
          { source: "vhp_cloud", label: "VHP Cloud", status: "error", message: "HTTP 403" },
          { source: "marketing_schedule", label: "Jadwal Marketing", status: "unchanged", message: "sesuai" },
        ],
      }),
    );
    const partialRes = await handlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/sync/all", { method: "POST" }),
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as { ok: boolean; hasErrors: boolean };
    expect(partialBody.ok).toBe(true);
    expect(partialBody.hasErrors).toBe(true);
  });
});
