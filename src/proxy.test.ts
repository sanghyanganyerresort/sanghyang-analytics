import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const claimsState = vi.hoisted(() => ({
  claims: null as { sub: string; email?: string } | null,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({
        data: claimsState.claims ? { claims: claimsState.claims } : null,
      }),
    },
  }),
}));

import { proxy } from "./proxy";

describe("proxy auth guard", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_key";
    claimsState.claims = null;
  });

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
  });

  it("returns 401 JSON for private /api/* routes when session is missing or expired", async () => {
    const privateApis = [
      "http://localhost:3001/api/market-intelligence/summary?period=30d&segment=all",
      "http://localhost:3001/api/marketing-sosmed",
      "http://localhost:3001/api/admin/scraping",
      "http://localhost:3001/api/export-meeting?id=123",
    ];

    for (const url of privateApis) {
      const res = await proxy(new NextRequest(url));
      expect(res.status, url).toBe(401);
      expect(res.headers.get("location"), url).toBeNull();
      expect(await res.json(), url).toEqual({
        ok: false,
        error: "Sesi login telah berakhir. Silakan login ulang.",
      });
    }
  });

  it("allows public API routes and exact /robots.txt without a user session, while still protecting /robots.txt/* paths", async () => {
    const publicApis = [
      "http://localhost:3001/robots.txt",
      "http://localhost:3001/api/health",
      "http://localhost:3001/api/health/ready",
      "http://localhost:3001/api/cron/sync-sheets",
      "http://localhost:3001/api/ingest/vhp-cloud",
    ];

    for (const url of publicApis) {
      const res = await proxy(new NextRequest(url));
      expect(res.status, url).toBe(200);
      expect(res.headers.get("location"), url).toBeNull();
    }

    const sneakyRobots = await proxy(new NextRequest("http://localhost:3001/robots.txt/admin"));
    expect(sneakyRobots.status).toBe(307);
    expect(new URL(sneakyRobots.headers.get("location")!).pathname).toBe("/login");
    expect(sneakyRobots.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive, nosnippet, noimageindex");
  });

  it("enforces same-origin CSRF protection and attaches X-Robots-Tag on authenticated API mutations", async () => {
    claimsState.claims = { sub: "user-farras", email: "farras@sanghyang-analytics.local" };

    const crossOrigin = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive, nosnippet, noimageindex");
    expect(await crossOrigin.json()).toEqual({ ok: false, error: "Origin permintaan ditolak." });

    const crossSiteFetch = await proxy(
      new NextRequest("http://localhost:3001/api/market-intelligence/goals", {
        method: "PUT",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(crossSiteFetch.status).toBe(403);

    const sameSiteSubdomainBlocked = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: { "sec-fetch-site": "same-site" },
      }),
    );
    expect(sameSiteSubdomainBlocked.status).toBe(403);

    const secFetchNoneWithoutOriginBlocked = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: { "sec-fetch-site": "none" },
      }),
    );
    expect(secFetchNoneWithoutOriginBlocked.status).toBe(403);

    const crossSiteRefererBlocked = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: {
          host: "analytics.sanghyang.com",
          "x-forwarded-proto": "https",
          referer: "https://evil.example/csrf.html",
        },
      }),
    );
    expect(crossSiteRefererBlocked.status).toBe(403);

    const sameOriginRefererOk = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: {
          "x-forwarded-host": "analytics.sanghyang.com",
          "x-forwarded-proto": "https",
          referer: "https://analytics.sanghyang.com/marketing",
        },
      }),
    );
    expect(sameOriginRefererOk.status).toBe(200);

    const sameOriginOk = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: {
          host: "localhost:3001",
          origin: "http://localhost:3001",
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    expect(sameOriginOk.status).toBe(200);
    expect(sameOriginOk.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive, nosnippet, noimageindex");

    const nullOriginBlocked = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: { origin: "null" },
      }),
    );
    expect(nullOriginBlocked.status).toBe(403);

    const proxyDefaultPortOk = await proxy(
      new NextRequest("http://localhost:3001/api/competitors", {
        method: "POST",
        headers: {
          "x-forwarded-host": "analytics.sanghyang.com:443",
          "x-forwarded-proto": "https",
          origin: "https://analytics.sanghyang.com",
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    expect(proxyDefaultPortOk.status).toBe(200);
  });

  it("redirects unauthenticated non-API pages (including removed /auth path) to /login without leaking query parameters", async () => {
    const res = await proxy(
      new NextRequest("http://localhost:3001/marketing?bagian=insight-pasar&outlet=resort&startDate=2026-11-01"),
    );
    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    const target = new URL(location!);
    expect(target.pathname).toBe("/login");
    expect(target.search).toBe("");

    const authRes = await proxy(new NextRequest("http://localhost:3001/auth/callback"));
    expect(authRes.status).toBe(307);
    expect(new URL(authRes.headers.get("location")!).pathname).toBe("/login");

    // Rute /upload-mingguan sudah dihapus; akses tanpa sesi tetap fail-closed dialihkan ke /login
    const removedUploadRes = await proxy(new NextRequest("http://localhost:3001/upload-mingguan"));
    expect(removedUploadRes.status).toBe(307);
    expect(new URL(removedUploadRes.headers.get("location")!).pathname).toBe("/login");
  });

  it("passes through private /api/* routes when user session is valid", async () => {
    claimsState.claims = { sub: "user-analytics-1" };
    const res = await proxy(new NextRequest("http://localhost:3001/api/market-intelligence/summary?period=30d"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("fails closed with 503 JSON for private /api/* routes when Supabase auth env is unconfigured", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    const res = await proxy(new NextRequest("http://localhost:3001/api/market-intelligence/summary?period=30d"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: "Konfigurasi autentikasi belum lengkap.",
    });
  });

  it("restricts devita exclusively to /data-sheets (redirects non-API pages, returns 403 on private /api/*)", async () => {
    claimsState.claims = { sub: "user-devita", email: "devita@sanghyang-analytics.local" };

    const allowedSheet = await proxy(new NextRequest("http://localhost:3001/data-sheets?tab=eng"));
    expect(allowedSheet.status).toBe(200);
    expect(allowedSheet.headers.get("location")).toBeNull();

    // Devita diizinkan membuka /pengaturan (ubah password sendiri saja)
    const allowedSettings = await proxy(new NextRequest("http://localhost:3001/pengaturan"));
    expect(allowedSettings.status).toBe(200);
    expect(allowedSettings.headers.get("location")).toBeNull();

    for (const blockedPage of [
      "http://localhost:3001/",
      "http://localhost:3001/upload-mingguan",
      "http://localhost:3001/marketing?bagian=insight-pasar",
      "http://localhost:3001/laporan-resort",
      "http://localhost:3001/riwayat",
      "http://localhost:3001/knowledge-graph",
    ]) {
      const res = await proxy(new NextRequest(blockedPage));
      expect(res.status, blockedPage).toBe(307);
      const target = new URL(res.headers.get("location")!);
      expect(target.pathname, blockedPage).toBe("/data-sheets");
      expect(target.search, blockedPage).toBe("");
    }

    for (const blockedApi of [
      "http://localhost:3001/api/market-intelligence/summary?period=30d",
      "http://localhost:3001/api/export-meeting",
      "http://localhost:3001/api/knowledge-graph",
      "http://localhost:3001/api/marketing-sosmed",
    ]) {
      const res = await proxy(new NextRequest(blockedApi));
      expect(res.status, blockedApi).toBe(403);
      expect(await res.json(), blockedApi).toEqual({
        ok: false,
        error: "Anda tidak memiliki izin untuk mengakses fitur ini.",
      });
    }

    // Akun biasa (trian) tetap boleh membuka Dashboard dan halaman lain
    claimsState.claims = { sub: "user-trian", email: "trian@sanghyang-analytics.local" };
    const trianDash = await proxy(new NextRequest("http://localhost:3001/"));
    expect(trianDash.status).toBe(200);
  });

  it("enforces read-only guard for gm (allows /, /pengaturan & /engineering/saya, blocks /engineering/baru and mutations) and dashboard-only guard for owner/direksi", async () => {
    const readOnlyError = {
      ok: false,
      error: "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.",
    };
    const forbiddenError = {
      ok: false,
      error: "Anda tidak memiliki izin untuk mengakses fitur ini.",
    };

    // 1. GM: baca-saja menyeluruh + Dashboard (/) dipulihkan identik dengan awi + /pantauan-harian, /pengaturan, /engineering/saya, & /engineering/mr,
    // blokir /api/dashboard/export-vhp-pdf, /engineering/baru, & /engineering/mr/baru; redirect ke /
    claimsState.claims = { sub: "user-gm", email: "gm@sanghyang-analytics.local" };

    for (const blockedPage of [
      "http://localhost:3001/engineering/baru",
      "http://localhost:3001/engineering/baru?kind=wo",
      "http://localhost:3001/engineering/mr/baru",
    ]) {
      const res = await proxy(new NextRequest(blockedPage));
      expect(res.status, `gm ${blockedPage}`).toBe(307);
      const target = new URL(res.headers.get("location")!);
      expect(target.pathname, `gm ${blockedPage}`).toBe("/");
      expect(target.search, `gm ${blockedPage}`).toBe("");
    }

    const blockedDashboardPdfRes = await proxy(
      new NextRequest("http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-12-01&endDate=2026-12-10"),
    );
    expect(blockedDashboardPdfRes.status, "gm GET export-vhp-pdf").toBe(403);
    expect(await blockedDashboardPdfRes.json(), "gm GET export-vhp-pdf").toEqual(forbiddenError);

    const blockedMutations: Array<{ url: string; method: string }> = [
      { url: "http://localhost:3001/api/competitors", method: "POST" },
      { url: "http://localhost:3001/api/competitors?id=11111111-1111-4111-8111-111111111111", method: "PATCH" },
      { url: "http://localhost:3001/api/competitors?id=11111111-1111-4111-8111-111111111111", method: "DELETE" },
      { url: "http://localhost:3001/api/admin/scraping", method: "POST" },
      { url: "http://localhost:3001/marketing/laporan", method: "POST" },
      { url: "http://localhost:3001/api/market-intelligence/goals", method: "PUT" },
      { url: "http://localhost:3001/api/market-intelligence/generate-content", method: "POST" },
      { url: "http://localhost:3001/api/market-intelligence/insights", method: "POST" },
      { url: "http://localhost:3001/api/market-intelligence/refresh", method: "POST" },
      { url: "http://localhost:3001/api/marketing-sosmed/browser-sync", method: "POST" },
    ];

    for (const { url, method } of blockedMutations) {
      const res = await proxy(new NextRequest(url, { method }));
      expect(res.status, `gm ${method} ${url}`).toBe(403);
      expect(await res.json(), `gm ${method} ${url}`).toEqual(readOnlyError);
    }

    // POST /api/market-intelligence/export-pdf murni baca/ekspor sehingga tetap diizinkan bagi GM
    const exportPdfRes = await proxy(
      new NextRequest("http://localhost:3001/api/market-intelligence/export-pdf", { method: "POST" }),
    );
    expect(exportPdfRes.status, "gm export-pdf").toBe(200);
    expect(exportPdfRes.headers.get("location"), "gm export-pdf").toBeNull();

    // Seluruh rute baca termasuk Dashboard (/) + /pantauan-harian + /pengaturan terbuka bagi GM
    for (const allowedRead of [
      "http://localhost:3001/",
      "http://localhost:3001/?mode=range&startDate=2026-11-01&endDate=2026-11-30",
      "http://localhost:3001/pantauan-harian",
      "http://localhost:3001/pengaturan",
      "http://localhost:3001/marketing",
      "http://localhost:3001/marketing?bagian=strategy",
      "http://localhost:3001/engineering",
      "http://localhost:3001/engineering/saya",
      "http://localhost:3001/engineering/mr",
      "http://localhost:3001/engineering/11111111-1111-4111-8111-111111111111",
      "http://localhost:3001/api/engineering/photo/11111111-1111-4111-8111-111111111111/before",
      "http://localhost:3001/data-sheets",
      "http://localhost:3001/laporan-resort",
      "http://localhost:3001/riwayat",
      "http://localhost:3001/api/market-intelligence/summary?period=30d",
      "http://localhost:3001/api/export-meeting?id=123",
    ]) {
      const res = await proxy(new NextRequest(allowedRead));
      expect(res.status, `gm GET ${allowedRead}`).toBe(200);
      expect(res.headers.get("location"), `gm GET ${allowedRead}`).toBeNull();
    }

    // 2. Direksi (owner): HANYA Dashboard (/), /pengaturan, /api/dashboard/export-vhp-pdf (GET), /login, /api/health
    claimsState.claims = { sub: "user-owner", email: "owner@sanghyang-analytics.local" };

    for (const allowedDireksi of [
      "http://localhost:3001/",
      "http://localhost:3001/pengaturan",
      "http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-12-01&endDate=2026-12-10",
    ]) {
      const res = await proxy(new NextRequest(allowedDireksi));
      expect(res.status, `owner ALLOW ${allowedDireksi}`).toBe(200);
      expect(res.headers.get("location"), `owner ALLOW ${allowedDireksi}`).toBeNull();
    }

    // Server Action POST pada /pengaturan (ubah password sendiri / signOut) tetap lolos edge proxy
    const ownPassPost = await proxy(new NextRequest("http://localhost:3001/pengaturan", { method: "POST" }));
    expect(ownPassPost.status).toBe(200);

    // Mutasi POST pada /api/dashboard/export-vhp-pdf tetap ditolak read-only (403)
    const exportPdfPost = await proxy(
      new NextRequest("http://localhost:3001/api/dashboard/export-vhp-pdf", { method: "POST" }),
    );
    expect(exportPdfPost.status).toBe(403);
    expect(await exportPdfPost.json()).toEqual(readOnlyError);

    for (const blockedDireksiPage of [
      "http://localhost:3001/data-sheets",
      "http://localhost:3001/marketing",
      "http://localhost:3001/marketing?bagian=strategy",
      "http://localhost:3001/laporan-resort",
      "http://localhost:3001/laporan-resort/lihat",
      "http://localhost:3001/engineering",
      "http://localhost:3001/engineering/baru",
      "http://localhost:3001/engineering/saya",
      "http://localhost:3001/engineering/11111111-1111-4111-8111-111111111111",
      "http://localhost:3001/cetak/engineering/mr/11111111-1111-4111-8111-111111111111",
      "http://localhost:3001/riwayat",
      "http://localhost:3001/knowledge-graph",
    ]) {
      const res = await proxy(new NextRequest(blockedDireksiPage));
      expect(res.status, `owner BLOCK PAGE ${blockedDireksiPage}`).toBe(307);
      const target = new URL(res.headers.get("location")!);
      expect(target.pathname, `owner BLOCK PAGE ${blockedDireksiPage}`).toBe("/");
      expect(target.search, `owner BLOCK PAGE ${blockedDireksiPage}`).toBe("");
    }

    for (const blockedDireksiApi of [
      { url: "http://localhost:3001/api/market-intelligence/summary?period=30d", method: "GET" },
      { url: "http://localhost:3001/api/market-intelligence/export-pdf", method: "POST" },
      { url: "http://localhost:3001/api/export-meeting?id=123", method: "GET" },
      { url: "http://localhost:3001/api/knowledge-graph", method: "GET" },
      { url: "http://localhost:3001/api/competitors", method: "GET" },
      { url: "http://localhost:3001/api/competitors", method: "POST" },
      { url: "http://localhost:3001/api/engineering/photo/11111111-1111-4111-8111-111111111111/before", method: "GET" },
    ]) {
      const res = await proxy(new NextRequest(blockedDireksiApi.url, { method: blockedDireksiApi.method }));
      expect(res.status, `owner BLOCK API ${blockedDireksiApi.method} ${blockedDireksiApi.url}`).toBe(403);
      expect(await res.json(), `owner BLOCK API ${blockedDireksiApi.url}`).toEqual(forbiddenError);
    }

    // Akun Auditor (kukuh): akses operasional penuh termasuk Buat WO/MR, Pantauan Harian, ekspor PDF VHP, dan mutasi same-origin
    claimsState.claims = { sub: "user-kukuh", email: "kukuh@sanghyang-analytics.local" };
    for (const allowedKukuh of [
      "http://localhost:3001/",
      "http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-12-01&endDate=2026-12-10",
      "http://localhost:3001/pantauan-harian",
      "http://localhost:3001/data-sheets",
      "http://localhost:3001/engineering/baru",
      "http://localhost:3001/engineering/saya",
      "http://localhost:3001/engineering/mr",
      "http://localhost:3001/engineering/mr/baru",
      "http://localhost:3001/laporan-resort",
      "http://localhost:3001/marketing",
      "http://localhost:3001/marketing?bagian=strategy",
      "http://localhost:3001/riwayat",
      "http://localhost:3001/pengaturan",
    ]) {
      const res = await proxy(new NextRequest(allowedKukuh));
      expect(res.status, `kukuh GET ${allowedKukuh}`).toBe(200);
      expect(res.headers.get("location"), `kukuh GET ${allowedKukuh}`).toBeNull();
    }
    expect(
      (await proxy(new NextRequest("http://localhost:3001/api/competitors", { method: "POST" }))).status,
      "kukuh POST /api/competitors",
    ).toBe(200);

    // Tidak ada regresi untuk akun penuh (farras)
    claimsState.claims = { sub: "user-farras", email: "farras@sanghyang-analytics.local" };
    expect((await proxy(new NextRequest("http://localhost:3001/pengaturan"))).status).toBe(200);
    expect((await proxy(new NextRequest("http://localhost:3001/engineering/baru"))).status).toBe(200);
    expect(
      (await proxy(new NextRequest("http://localhost:3001/api/competitors", { method: "POST" }))).status,
    ).toBe(200);
  });
});
