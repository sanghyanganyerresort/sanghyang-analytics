/**
 * Tes unit hardening scraper CI, GitHub Actions, browser launch, promo extractor,
 * full-refresh, menu kompetitor (HTTP 403 fallback & ringkasan galat Prisma),
 * backfill publisherUrl, serta penanganan TLS non-retryable & Crawl4AI news-reader.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { localLaunchOptions } from "../../src/lib/browser-launch";
import { createAdminScrapingHandlers } from "../../src/app/api/admin/scraping/route";
import { createArticleRepository } from "../../src/lib/market/article-repository";
import { readPublisherArticle } from "../../src/lib/market/news-reader";
import { createGithubActions } from "../../src/lib/market/github-actions";
import { SOCIAL_POST_CATEGORY } from "../../src/lib/market/outlet-filters";

test("localLaunchOptions: aktifkan --no-sandbox otomatis di CI/GitHub Actions dan teruskan executablePath", () => {
  assert.deepEqual(localLaunchOptions({}).args, []);
  assert.equal(localLaunchOptions({}).executablePath, undefined);
  assert.deepEqual(localLaunchOptions({ PUPPETEER_NO_SANDBOX: "0" }).args, []);
  assert.deepEqual(localLaunchOptions({ PUPPETEER_NO_SANDBOX: "1" }).args, ["--no-sandbox", "--disable-setuid-sandbox"]);
  assert.deepEqual(localLaunchOptions({ GITHUB_ACTIONS: "true" }).args, ["--no-sandbox", "--disable-setuid-sandbox"]);
  assert.deepEqual(localLaunchOptions({ CI: "true" }).args, ["--no-sandbox", "--disable-setuid-sandbox"]);
  assert.equal(
    localLaunchOptions({ PUPPETEER_EXECUTABLE_PATH: " /usr/bin/chromium " }).executablePath,
    "/usr/bin/chromium",
  );
  assert.equal(localLaunchOptions({ PUPPETEER_EXECUTABLE_PATH: "   " }).executablePath, undefined);
});

test("workflow nightly-market-scrape.yml: env sandbox & 14-malam terpasang tanpa secret tak terpakai", () => {
  const workflowPath = path.resolve(process.cwd(), ".github/workflows/nightly-market-scrape.yml");
  const yaml = readFileSync(workflowPath, "utf8");

  for (const forbiddenSecret of [
    "BPS_WEBAPI_KEY",
    "INSTAGRAM_GRAPH_ACCESS_TOKEN",
    "INSTAGRAM_BUSINESS_ACCOUNT_ID",
    "META_ACCESS_TOKEN",
  ]) {
    assert.doesNotMatch(
      yaml,
      new RegExp(`\\b${forbiddenSecret}\\b`),
      `workflow tidak boleh mencantumkan secret yang tidak terpasang/dipakai di GitHub Actions: ${forbiddenSecret}`,
    );
  }

  const scrapeStepStart = yaml.indexOf("- name: Scrape news and market rates");
  const stopCrawlStart = yaml.indexOf("- name: Stop Crawl4AI");
  assert.ok(scrapeStepStart > 0 && stopCrawlStart > scrapeStepStart, "langkah Scrape news and market rates wajib ada");
  const scrapeStep = yaml.slice(scrapeStepStart, stopCrawlStart);

  for (const needle of ['PUPPETEER_NO_SANDBOX: "1"', 'REFRESH_14NIGHT_RATES: "1"']) {
    assert.ok(scrapeStep.includes(needle), `Scrape news and market rates wajib memuat ${needle}`);
  }

  const roomRatesStart = yaml.indexOf("- name: Crawl room rates");
  const officialRatesStart = yaml.indexOf("- name: Crawl official room rates");
  assert.ok(roomRatesStart > 0 && officialRatesStart > roomRatesStart);
  const roomRatesStep = yaml.slice(roomRatesStart, officialRatesStart);
  assert.ok(
    roomRatesStep.includes('PUPPETEER_NO_SANDBOX: "1"'),
    "Crawl room rates wajib menyetel PUPPETEER_NO_SANDBOX: \"1\"",
  );

  const compOfficialStart = yaml.indexOf("- name: Crawl competitor official room rates");
  const commitStart = yaml.indexOf("- name: Commit updated room rates");
  assert.ok(compOfficialStart > 0 && commitStart > compOfficialStart);
  const compOfficialStep = yaml.slice(compOfficialStart, commitStart);
  assert.ok(
    compOfficialStep.includes('PUPPETEER_NO_SANDBOX: "1"'),
    "Crawl competitor official room rates wajib menyetel PUPPETEER_NO_SANDBOX: \"1\"",
  );
});

test("POST /api/admin/scraping { job: 'promos' } memanggil syncCompetitorSocialPromoEvents, bukan scrapeWebsitePromos", async () => {
  let socialPromosCalls = 0;
  let websitePromosCalls = 0;

  const { POST } = createAdminScrapingHandlers({
    githubActions: createGithubActions({ env: {} }),
    checkAccess: async () => null,
    ensureNewsSource: async () => undefined,
    syncCompetitorSocialPromoEvents: async () => {
      socialPromosCalls++;
      return { totalSynced: 4, expiredCount: 1, checked: 5 };
    },
    scrapeWebsitePromos: async () => {
      websitePromosCalls++;
      return { sites: 3, saved: 2, updated: 1, failures: [] };
    },
  } as Parameters<typeof createAdminScrapingHandlers>[0]);

  const promoRes = await POST(
    new Request("http://127.0.0.1:3001/api/admin/scraping", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: "promos" }),
    }),
  );
  assert.equal(promoRes.status, 200);
  const promoBody = (await promoRes.json()) as { job: string; status: string; stats: { totalSynced?: number } };
  assert.equal(promoBody.job, "promos");
  assert.equal(promoBody.status, "success");
  assert.equal(socialPromosCalls, 1, "job='promos' wajib memanggil syncCompetitorSocialPromoEvents");
  assert.equal(websitePromosCalls, 0, "job='promos' tidak boleh memanggil scrapeWebsitePromos");

  const websiteRes = await POST(
    new Request("http://127.0.0.1:3001/api/admin/scraping", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: "website" }),
    }),
  );
  assert.equal(websiteRes.status, 200);
  assert.equal(websitePromosCalls, 1, "job='website' wajib memanggil scrapeWebsitePromos");
  assert.equal(socialPromosCalls, 1);
});

test("promo-extractor: classifyRawPosts membaca caption & imageUrl langsung dari JSON description DB tanpa meluncurkan Puppeteer", async () => {
  const mod = (await import("../../src/lib/market/promo-extractor")) as Record<string, unknown>;
  assert.equal(typeof mod.extractStoredPostContent, "function", "extractStoredPostContent wajib diekspor");

  const extractStoredPostContent = mod.extractStoredPostContent as (row: {
    description: string | null;
    title?: string | null;
    imageUrl: string | null;
  }) => { caption: string; imageUrl: string | null };

  const fromJson = extractStoredPostContent({
    description: JSON.stringify({
      platform: "instagram",
      postType: "feed",
      caption: "Promo Seafood BBQ Akhir Pekan Rp 250.000/pax berlaku 1-30 Desember 2026!",
      metrics: { likes: 45 },
    }),
    title: "Promo Seafood BBQ Akhir Pekan",
    imageUrl: "https://cdn.example.test/bbq.jpg",
  });
  assert.match(fromJson.caption, /Promo Seafood BBQ Akhir Pekan Rp 250\.000/);
  assert.equal(fromJson.imageUrl, "https://cdn.example.test/bbq.jpg");

  const classifyRawPosts = mod.classifyRawPosts as (
    limit?: number,
    deps?: {
      dbClient?: unknown;
      askGemini?: (prompt: string, image: { data: string; mimeType: string } | null) => Promise<string>;
      fetchImage?: (url: string) => Promise<{ data: string; mimeType: string } | null>;
    },
  ) => Promise<{ checked: number; promos: number; notPromos: number; failures: string[] }>;

  const updates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
  const promptsSeen: string[] = [];
  const fetchedImageUrls: string[] = [];

  const fakeDb = {
    competitorPromotion: {
      findMany: async () => [
        {
          id: "promo-row-1",
          sourceUrl: "https://www.instagram.com/astonanyer/p/DbOnlyPromo1/",
          title: "Seafood BBQ Night",
          description: JSON.stringify({
            platform: "instagram",
            postType: "feed",
            caption: "Seafood BBQ Night setiap Sabtu di Sunset Terrace hanya Rp 250.000 per orang. Free welcome drink.",
          }),
          imageUrl: "https://cdn.example.test/poster-bbq.jpg",
          startsAt: new Date("2026-11-25T08:00:00.000Z"),
          version: 2,
          competitor: { name: "Aston Anyer Beach Hotel" },
        },
        {
          id: "promo-row-2",
          sourceUrl: "https://www.instagram.com/astonanyer/p/DbOnlyLifestyle2/",
          title: "Sunset Vibes",
          description: JSON.stringify({
            platform: "instagram",
            postType: "feed",
            caption: "Menikmati senja hangat di tepi pantai Anyer bersama keluarga.",
          }),
          imageUrl: null,
          startsAt: new Date("2026-11-24T08:00:00.000Z"),
          version: 1,
          competitor: { name: "Aston Anyer Beach Hotel" },
        },
      ],
      updateMany: async (args: { where: unknown; data: Record<string, unknown> }) => {
        updates.push(args);
        return { count: 1 };
      },
    },
  };

  let callIdx = 0;
  const res = await classifyRawPosts(10, {
    dbClient: fakeDb,
    fetchImage: async (url) => {
      fetchedImageUrls.push(url);
      return { data: Buffer.from("fake-jpg").toString("base64"), mimeType: "image/jpeg" };
    },
    askGemini: async (prompt) => {
      promptsSeen.push(prompt);
      callIdx++;
      if (callIdx === 1) {
        return JSON.stringify({
          isPromo: true,
          kind: "promo",
          title: "Seafood BBQ Night Rp 250.000",
          category: "F&B & Kuliner",
          startsAt: "2026-11-28",
          endsAt: "2026-12-26",
          price: 250000,
          discountPercent: null,
          summary: "Paket Seafood BBQ setiap Sabtu Rp 250.000 per orang termasuk welcome drink.",
          details: ["Free welcome drink"],
          terms: ["setiap Sabtu"],
          ourVersion: "Tawarkan Seafood BBQ Sunset Grill dengan bonus hot spring pass.",
        });
      }
      return JSON.stringify({
        isPromo: false,
        kind: "promo",
        title: "",
        category: "Kamar & Menginap",
        startsAt: null,
        endsAt: null,
        price: null,
        discountPercent: null,
        summary: "",
        details: [],
        terms: [],
        ourVersion: null,
      });
    },
  });

  assert.equal(res.failures.length, 0, `Tidak boleh gagal tanpa Puppeteer: ${res.failures.join("; ")}`);
  assert.equal(res.checked, 2);
  assert.equal(res.promos, 1);
  assert.equal(res.notPromos, 1);
  assert.deepEqual(fetchedImageUrls, ["https://cdn.example.test/poster-bbq.jpg"]);
  assert.equal(promptsSeen.length, 2);
  assert.match(promptsSeen[0], /Seafood BBQ Night setiap Sabtu/);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0].where, { id: "promo-row-1", version: 2 });
  assert.equal(updates[0].data.category, "F&B & Kuliner");
  assert.equal(updates[1].data.category, mod.NOT_PROMO_CATEGORY);
  assert.notEqual(updates[0].data.category, SOCIAL_POST_CATEGORY);
});

test("full-refresh: runSocialPostClassificationStep berjalan berbatas aman walau totalDiscovered=0 dan di CI, serta bebas komentar ADR-013", async () => {
  const fullRefreshSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/full-refresh.ts"), "utf8");
  assert.doesNotMatch(fullRefreshSrc, /\bADR-013\b/, "komentar ADR-013 usang wajib dibersihkan dari full-refresh.ts");

  const mod = (await import("../../src/lib/market/full-refresh")) as Record<string, unknown>;
  assert.equal(typeof mod.DAILY_CLASSIFY_RAW_POSTS_LIMIT, "number", "DAILY_CLASSIFY_RAW_POSTS_LIMIT wajib diekspor");
  const dailyLimit = mod.DAILY_CLASSIFY_RAW_POSTS_LIMIT as number;
  assert.ok(dailyLimit >= 20 && dailyLimit <= 30, `batas aman harian harus 20..30 (dapat ${dailyLimit})`);
  assert.equal(typeof mod.runSocialPostClassificationStep, "function", "runSocialPostClassificationStep wajib diekspor");

  const runSocialPostClassificationStep = mod.runSocialPostClassificationStep as (params: {
    hasExtractionKey: boolean;
    writableDb: boolean;
    classify?: (limit: number) => Promise<{ checked: number; promos: number; notPromos: number; failures: string[] }>;
  }) => Promise<{ checked: number; promos: number; notPromos: number; failures: string[] } | null>;

  let receivedLimit = 0;
  const out = await runSocialPostClassificationStep({
    hasExtractionKey: true,
    writableDb: true,
    classify: async (limit) => {
      receivedLimit = limit;
      return { checked: 3, promos: 1, notPromos: 2, failures: [] };
    },
  });
  assert.equal(receivedLimit, dailyLimit);
  assert.deepEqual(out, { checked: 3, promos: 1, notPromos: 2, failures: [] });

  const skipped = await runSocialPostClassificationStep({
    hasExtractionKey: false,
    writableDb: true,
    classify: async () => {
      throw new Error("tidak boleh dipanggil tanpa GEMINI_API_KEY");
    },
  });
  assert.equal(skipped, null);
});

test("refresh-competitor-menus: HTTP 403 memakai fallback Crawl4AI/browser (patuh robots.txt & tolak CAPTCHA) dan ringkas galat Prisma", async () => {
  const mod = (await import("../../src/lib/market/refresh-competitor-menus")) as Record<string, unknown>;
  assert.equal(typeof mod.summarizeMenuError, "function", "summarizeMenuError wajib diekspor");
  assert.equal(typeof mod.fetchPageWith403Fallback, "function", "fetchPageWith403Fallback wajib diekspor");

  const summarizeMenuError = mod.summarizeMenuError as (err: unknown, maxLen?: number) => string;
  const prismaErr = new Error(
    [
      "",
      "Invalid `client.competitorFact.create()` invocation in",
      "/home/runner/work/sanghyang-analytics/src/lib/market/refresh-competitor-menus.ts:956:42",
      "",
      "  953   await client.competitorFact.create({",
      "  956     data: { section: 'menu' }",
      "",
      'Raw query failed. Code: `23514`. Message: `new row for relation "CompetitorFact" violates check constraint "CompetitorFact_section_check"`',
    ].join("\n"),
  );
  const summary = summarizeMenuError(prismaErr, 160);
  assert.match(summary, /23514|CompetitorFact_section_check/i, `penyebab akhir Prisma harus terbaca; dapat: ${summary}`);
  assert.doesNotMatch(summary, /^Invalid `client\.competitorFact\.create/i, "tidak boleh terpotong di header invocation Prisma");

  const fetchPageWith403Fallback = mod.fetchPageWith403Fallback as (
    url: string,
    deps?: {
      fetchImpl?: typeof fetch;
      checkRobots?: (url: string) => Promise<boolean>;
      crawl4aiUrl?: string | null;
      crawl4aiToken?: string | null;
      fetchWithBrowser?: (url: string) => Promise<{ url: string; html: string }>;
    },
  ) => Promise<{ url: string; html: string }>;

  // 1. Plain HTTP 403 (tanpa CAPTCHA) + robots.txt mengizinkan -> jatuh ke Crawl4AI (/crawl)
  const crawlCalls: string[] = [];
  const resCrawl = await fetchPageWith403Fallback("https://anyer.astonhotelsinternational.com/en/dining", {
    checkRobots: async () => true,
    crawl4aiUrl: "http://127.0.0.1:8000",
    fetchImpl: (async (input) => {
      const target = String(input);
      if (target === "http://127.0.0.1:8000/crawl") {
        crawlCalls.push(target);
        return new Response(
          JSON.stringify({
            url: "https://anyer.astonhotelsinternational.com/en/dining",
            title: "Sunset Cafe Dining",
            full_text: "Seafood BBQ Buffet - Rp 280.000 net per person setiap Sabtu malam.",
            markdown: "# Sunset Cafe Dining\nSeafood BBQ Buffet - Rp 280.000 net per person",
            error: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("<html><body>Forbidden</body></html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      });
    }) as typeof fetch,
  });
  assert.deepEqual(crawlCalls, ["http://127.0.0.1:8000/crawl"]);
  assert.match(resCrawl.html, /Seafood BBQ Buffet - Rp 280\.000/);

  // 2. HTTP 403 dengan halaman tantangan Cloudflare/CAPTCHA -> WAJIB ditolak tanpa fallback!
  let browserFallbackInvoked = false;
  await assert.rejects(
    fetchPageWith403Fallback("https://protected.hotel.test/menu", {
      checkRobots: async () => true,
      crawl4aiUrl: null,
      fetchImpl: (async () =>
        new Response("<html><head><title>Just a moment...</title></head><body>window._cf_chl_opt</body></html>", {
          status: 403,
          headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
        })) as typeof fetch,
      fetchWithBrowser: async () => {
        browserFallbackInvoked = true;
        return { url: "https://protected.hotel.test/menu", html: "<html></html>" };
      },
    }),
    /403|CAPTCHA|tantangan/i,
  );
  assert.equal(browserFallbackInvoked, false, "halaman tantangan WAF/CAPTCHA tidak boleh di-bypass lewat browser");

  // 3. robots.txt melarang -> WAJIB menolak fallback
  await assert.rejects(
    fetchPageWith403Fallback("https://disallowed.hotel.test/menu", {
      checkRobots: async () => false,
      crawl4aiUrl: "http://127.0.0.1:8000",
      fetchImpl: (async () => new Response("Forbidden", { status: 403 })) as typeof fetch,
      fetchWithBrowser: async () => {
        browserFallbackInvoked = true;
        return { url: "https://disallowed.hotel.test/menu", html: "<html></html>" };
      },
    }),
    /robots|403/i,
  );
  assert.equal(browserFallbackInvoked, false, "robots.txt melarang maka fallback tidak boleh dijalankan");

  // 4. Jika Crawl4AI mengalami gangguan jaringan/timeout, tetap lanjut ke browser fallback tanpa menggugurkan properti
  let browserAfterCrawlErr = false;
  const resAfterCrawlErr = await fetchPageWith403Fallback("https://plain403.hotel.test/menu", {
    checkRobots: async () => true,
    crawl4aiUrl: "http://127.0.0.1:8000",
    fetchImpl: (async (input) => {
      if (String(input).startsWith("http://127.0.0.1:8000")) {
        throw new Error("connect ECONNREFUSED 127.0.0.1:8000");
      }
      return new Response("<html><body>Forbidden</body></html>", { status: 403 });
    }) as typeof fetch,
    fetchWithBrowser: async (targetUrl) => {
      browserAfterCrawlErr = true;
      return { url: targetUrl, html: "<html><body><h1>Menu Resto</h1><p>Ikan Bakar Rp 120.000</p></body></html>" };
    },
  });
  assert.equal(browserAfterCrawlErr, true, "harus lanjut ke browser fallback saat Crawl4AI error jaringan");
  assert.match(resAfterCrawlErr.html, /Ikan Bakar Rp 120\.000/);

  // 5. Jika Crawl4AI mengembalikan HTTP 200 dengan full_text & markdown kosong tetapi title=url (teks-kosong dari scraper.py),
  //    wajib ditolak dan lanjut ke browser fallback (tidak mengembalikan <main></main> kosong)
  let browserAfterEmptyCrawl = false;
  const resAfterEmptyCrawl = await fetchPageWith403Fallback("https://empty-crawl.hotel.test/menu", {
    checkRobots: async () => true,
    crawl4aiUrl: "http://127.0.0.1:8000",
    fetchImpl: (async (input) => {
      if (String(input).startsWith("http://127.0.0.1:8000")) {
        return new Response(
          JSON.stringify({
            url: "https://empty-crawl.hotel.test/menu",
            title: "https://empty-crawl.hotel.test/menu",
            full_text: "",
            markdown: "",
            error: null,
            warnings: ["teks-kosong"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("<html><body>Forbidden</body></html>", { status: 403 });
    }) as typeof fetch,
    fetchWithBrowser: async (targetUrl) => {
      browserAfterEmptyCrawl = true;
      return { url: targetUrl, html: "<html><body><h1>Menu Browser</h1><p>Sop Buntut Rp 135.000</p></body></html>" };
    },
  });
  assert.equal(browserAfterEmptyCrawl, true, "Crawl4AI teks-kosong dengan title=url wajib jatuh ke browser fallback");
  assert.match(resAfterEmptyCrawl.html, /Sop Buntut Rp 135\.000/);
});

test("article-repository: backfill publisherUrl saat artikel duplikat ditemukan tetapi publisherUrl masih null", async () => {
  const updatedCalls: Array<{ where: { id: string }; data: { publisherUrl: string } }> = [];
  const storedByUrl = new Map<string, { id: string; publisherUrl: string | null }>([
    ["https://news.google.com/rss/articles/dup-null", { id: "art-1", publisherUrl: null }],
    ["https://news.google.com/rss/articles/dup-filled", { id: "art-2", publisherUrl: "https://existing.news.id" }],
  ]);

  const repo = createArticleRepository({
    article: {
      findUnique: async ({ where }) => storedByUrl.get(where.canonicalUrl) ?? null,
      findFirst: async ({ where }) =>
        where.normalizedTitle === "judul duplikat sidik jari"
          ? { id: "art-fp", publisherUrl: null }
          : null,
      create: async () => ({ id: "art-new", publisherUrl: null }),
      update: async (args) => {
        updatedCalls.push(args);
        return { id: args.where.id, publisherUrl: args.data.publisherUrl };
      },
    },
  });

  const baseArticle = {
    sourceId: "src-1",
    title: "Festival Anyer 2026",
    normalizedTitle: "festival anyer 2026",
    publishedAt: new Date("2026-11-28T05:00:00.000Z"),
  };

  // 1. Duplikat canonicalUrl dengan publisherUrl=null -> wajib backfill
  const r1 = await repo.saveArticle({
    ...baseArticle,
    canonicalUrl: "https://news.google.com/rss/articles/dup-null",
    publisherUrl: "https://www.bantenraya.com",
  });
  assert.deepEqual(r1, { saved: false, duplicate: true, articleId: "art-1" });
  assert.deepEqual(updatedCalls, [{ where: { id: "art-1" }, data: { publisherUrl: "https://www.bantenraya.com" } }]);

  // 2. Duplikat canonicalUrl yang sudah punya publisherUrl -> tidak boleh menimpa
  const r2 = await repo.saveArticle({
    ...baseArticle,
    canonicalUrl: "https://news.google.com/rss/articles/dup-filled",
    publisherUrl: "https://other.news.id",
  });
  assert.deepEqual(r2, { saved: false, duplicate: true, articleId: "art-2" });
  assert.equal(updatedCalls.length, 1);

  // 3. Duplikat fingerprint dengan publisherUrl=null -> wajib backfill
  const r3 = await repo.saveArticle({
    ...baseArticle,
    canonicalUrl: "https://news.google.com/rss/articles/fp-new-url",
    normalizedTitle: "judul duplikat sidik jari",
    publisherUrl: "https://radarbanten.co.id",
  });
  assert.deepEqual(r3, { saved: false, duplicate: true, articleId: "art-fp" });
  assert.equal(updatedCalls.length, 2);
  assert.deepEqual(updatedCalls[1], { where: { id: "art-fp" }, data: { publisherUrl: "https://radarbanten.co.id" } });
});

test("news-reader: tangani UNABLE_TO_VERIFY_LEAF_SIGNATURE non-retryable (ingat 24 jam) dan pakai Crawl4AI saat diizinkan robots.txt tanpa bypass WAF", async () => {
  // 1. TLS error non-retryable (mis. berita.cilegon.go.id)
  let tlsCalls = 0;
  let clockMs = Date.parse("2026-11-30T01:00:00.000Z");
  const now = () => new Date(clockMs);
  const tlsFetch: typeof fetch = async () => {
    tlsCalls++;
    const err = new TypeError("fetch failed") as TypeError & { cause?: { code?: string } };
    err.cause = { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" };
    throw err;
  };

  const tls1 = (await readPublisherArticle(
    {
      title: "Pemkot Cilegon Gelar Festival Kuliner Pantai Akhir Pekan Ini",
      publisherOrigin: "https://berita.cilegon.go.id",
      publishedAt: new Date("2026-11-29T05:00:00.000Z"),
    },
    { fetchImpl: tlsFetch, now },
  )) as { ok: false; reason: string; nonRetryable?: boolean; errorCode?: string };
  assert.equal(tls1.ok, false);
  assert.equal(tls1.nonRetryable, true, "UNABLE_TO_VERIFY_LEAF_SIGNATURE wajib ditandai nonRetryable=true");
  assert.equal(tls1.errorCode, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  assert.match(tls1.reason, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/);
  assert.equal(tlsCalls, 1);

  // Setelah 2 jam (melewati NETWORK_MEMORY_MS 1 jam, masih di bawah 24 jam) tidak boleh mengulang permintaan TLS rusak!
  clockMs += 2 * 60 * 60 * 1000;
  const tls2 = (await readPublisherArticle(
    {
      title: "Agenda Wisata Pantai Cilegon Akhir Tahun Meningkat Pesat",
      publisherOrigin: "https://berita.cilegon.go.id",
      publishedAt: new Date("2026-11-29T06:00:00.000Z"),
    },
    { fetchImpl: tlsFetch, now },
  )) as { ok: false; reason: string; nonRetryable?: boolean; errorCode?: string };
  assert.equal(tls2.ok, false);
  assert.equal(tls2.nonRetryable, true);
  assert.equal(tls2.errorCode, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  assert.equal(tlsCalls, 1, "host dengan TLS rusak tidak boleh dicoba lagi dalam 24 jam");

  // 2. Halaman SPA (HTTP 200 kosong, robots.txt mengizinkan) -> Crawl4AI membaca isi penuh artikel
  let spaClock = Date.parse("2026-11-30T02:00:00.000Z");
  const crawlRequests: string[] = [];
  const spaTitle = "Wisata Pantai Anyer Catat Lonjakan Kunjungan Jelang Libur Akhir Tahun";
  const articleUrl = "https://spa-berita.test/detail/wisata-pantai-anyer-lonjakan";
  const longBody =
    "Dinas Pariwisata Kabupaten Serang mencatat kunjungan wisatawan ke kawasan Pantai Anyer meningkat tajam menjelang libur akhir tahun. " +
    "Okupansi hotel tepi pantai mencapai delapan puluh persen pada akhir pekan, didorong oleh perbaikan akses jalan tol dan beragam acara kuliner tepi laut yang menarik wisatawan keluarga dari Jabodetabek. " +
    "Pengelola resor menyiapkan paket menginap keluarga dan pertunjukan musik pantai untuk menyambut tamu selama musim liburan panjang Desember mendatang.";

  const spaFetch: typeof fetch = async (input) => {
    const u = String(input);
    spaClock += 60_000;
    if (u === "https://spa-berita.test/robots.txt") {
      return new Response("User-agent: *\nAllow: /\nSitemap: https://spa-berita.test/sitemap.xml\n", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    if (u === "https://spa-berita.test/") {
      return new Response("<html><body><h1>SPA Berita</h1></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (u === "https://spa-berita.test/feed/" || u === "https://spa-berita.test/rss") {
      return new Response("Not Found", { status: 404 });
    }
    if (u === "https://spa-berita.test/sitemap.xml") {
      return new Response(
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
          <url>
            <loc>${articleUrl}</loc>
            <news:news><news:publication_date>2026-11-29T10:00:00Z</news:publication_date><news:title>${spaTitle}</news:title></news:news>
          </url>
        </urlset>`,
        { status: 200, headers: { "content-type": "application/xml" } },
      );
    }
    if (u === articleUrl) {
      return new Response(`<html><head><title>${spaTitle}</title></head><body><div id="root"></div></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (u === "http://127.0.0.1:8000/crawl") {
      crawlRequests.push(u);
      return new Response(
        JSON.stringify({
          url: articleUrl,
          title: spaTitle,
          full_text: longBody,
          markdown: `# ${spaTitle}\n\n${longBody}`,
          error: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`URL tak terduga: ${u}`);
  };

  const spaResult = await (
    readPublisherArticle as (
      q: { title: string; publisherOrigin: string; publishedAt: Date | null },
      d: { fetchImpl?: typeof fetch; now?: () => Date; crawl4aiUrl?: string | null },
    ) => Promise<{ ok: boolean; via?: string; text?: string; url?: string; reason?: string }>
  )(
    {
      title: spaTitle,
      publisherOrigin: "https://spa-berita.test",
      publishedAt: new Date("2026-11-29T10:00:00.000Z"),
    },
    { fetchImpl: spaFetch, now: () => new Date(spaClock), crawl4aiUrl: "http://127.0.0.1:8000" },
  );
  assert.equal(spaResult.ok, true, spaResult.ok ? "" : spaResult.reason);
  assert.equal(spaResult.via, "crawl4ai");
  assert.deepEqual(crawlRequests, ["http://127.0.0.1:8000/crawl"]);
  assert.match(spaResult.text ?? "", /Dinas Pariwisata Kabupaten Serang/);

  // 3. Penolakan WAF 403 pada penerbit tidak boleh pernah memanggil Crawl4AI!
  let wafCrawlCalls = 0;
  const wafFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u === "http://127.0.0.1:8000/crawl") {
      wafCrawlCalls++;
      return new Response("{}", { status: 200 });
    }
    if (u === "https://waf-portal.test/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response("<html><head><title>Just a moment...</title></head><body>window._cf_chl_opt</body></html>", {
      status: 403,
      headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
    });
  };
  const wafRes = await (
    readPublisherArticle as (
      q: { title: string; publisherOrigin: string; publishedAt: Date | null },
      d: { fetchImpl?: typeof fetch; now?: () => Date; crawl4aiUrl?: string | null },
    ) => Promise<{ ok: boolean; reason?: string }>
  )(
    {
      title: "Berita Uji Penolakan WAF Tidak Boleh Bypass",
      publisherOrigin: "https://waf-portal.test",
      publishedAt: new Date("2026-11-29T10:00:00.000Z"),
    },
    { fetchImpl: wafFetch, now: () => new Date("2026-11-30T03:00:00.000Z"), crawl4aiUrl: "http://127.0.0.1:8000" },
  );
  assert.equal(wafRes.ok, false);
  assert.equal(wafCrawlCalls, 0, "Crawl4AI dilarang dipakai untuk membypass penolakan WAF/CAPTCHA");
});

test("full-refresh: job GitHub tidak menimpa JSON atau memicu Exely tanpa EXELY_* secrets", () => {
  const src = readFileSync(path.resolve(process.cwd(), "src/lib/market/full-refresh.ts"), "utf8");
  assert.match(
    src,
    /syncRoomRatesWindow14ToDb\(\{[^}]*writeJsonFile:\s*isLocalWorkstationRun\(origin\)/,
    "syncRoomRatesWindow14ToDb pada runFullRefresh wajib meneruskan writeJsonFile: isLocalWorkstationRun(origin) agar job GitHub scrape hanya menulis DB dan tidak gagal karena EXELY_* hanya dipasang di job room-rates",
  );
});

test("cron routes: seluruh endpoint /api/cron/** hanya memakai CRON_SECRET tanpa terblokir RBAC username dan memakai no-store", async () => {
  const routes = [
    "src/app/api/cron/scrape/route.ts",
    "src/app/api/cron/sync-sheets/route.ts",
    "src/app/api/cron/train-forecast/route.ts",
  ];
  for (const rel of routes) {
    const src = readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.match(src, /\bisAuthorizedCronRequest\b/, `${rel} wajib memakai isAuthorizedCronRequest`);
    assert.doesNotMatch(
      src,
      /\b(currentUser|requireMarketingApiAccess|marketingAccess|canAccess|farras|fadil)\b/,
      `${rel} tidak boleh bergantung pada sesi/username pengguna`,
    );
  }
  const proxySrc = readFileSync(path.resolve(process.cwd(), "src/proxy.ts"), "utf8");
  assert.match(proxySrc, /["']\/api\/cron["']/, "src/proxy.ts wajib menempatkan /api/cron pada PUBLIC_PATHS");

  const { createCronScrapeHandler } = await import("../../src/app/api/cron/scrape/route");
  const handler = createCronScrapeHandler(async () => ({ runId: "run-1", status: "completed" }), "rahasia-cron-2026");
  const unauth = await handler(new Request("http://127.0.0.1:3001/api/cron/scrape"));
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("cache-control"), "no-store");
  const ok = await handler(
    new Request("http://127.0.0.1:3001/api/cron/scrape", {
      headers: { authorization: "Bearer rahasia-cron-2026" },
    }),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
});

test("holistic matcher & sync-hotel-venues: menghormati Keputusan audit 2 Des 2026 pada arsip D'Bar", async () => {
  const { ownerDecisionOf } = await import("../../src/lib/market/competitor-holistic-matcher");
  const auditDecisionBellezza = ownerDecisionOf({
    retiredReason:
      "Keputusan audit 2 Des 2026: kafe dan pool bar semi-outdoor tepi pantai di Nemuru; Nemuru Grand Anyer Palazo sudah diwakili Nemuru Light house lounge and karaoke di D'Bar & Karaoke.",
    notes: "Pool bar berlokasi di koordinat kawasan Nemuru Grand Anyer Palazo.",
  });
  assert.ok(auditDecisionBellezza, "Keputusan audit di retiredReason wajib dikenali sebagai keputusan yang dilindungi");
  assert.equal(auditDecisionBellezza.scope, "semua");

  const auditDecisionSarasa = ownerDecisionOf({
    retiredReason:
      "Keputusan audit 2 Des 2026: lounge kopi, teh sore, dan camilan siang hari di Novus Jiva (11.00–22.00), bukan bar malam atau karaoke pembanding D'Bar & Karaoke.",
    notes: "Sarasa Lounge di Novus Jiva.",
  });
  assert.ok(auditDecisionSarasa);
  assert.deepEqual(auditDecisionSarasa.scope, ["dbar"]);

  const syncVenuesSrc = readFileSync(path.resolve(process.cwd(), "scripts/ops/sync-hotel-venues.ts"), "utf8");
  assert.match(syncVenuesSrc, /retiredReason/, "sync-hotel-venues.ts wajib membaca retiredReason sebelum mengaktifkan baris");
  assert.match(syncVenuesSrc, /ownerDecisionOf/, "sync-hotel-venues.ts wajib menghormati keputusan pemilik/audit");
});

test("morning-briefing & knowledge-graph: menyaring kompetitor nonaktif dan penawaran situs tanpa tanggal", () => {
  const briefingSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/morning-briefing.ts"), "utf8");
  assert.match(briefingSrc, /isUndatedWebsiteOffer/, "morning-briefing.ts wajib menyaring isUndatedWebsiteOffer");
  const activeFilterMatches = briefingSrc.match(/competitor:\s*\{[^}]*active:\s*true/g) ?? [];
  assert.ok(
    activeFilterMatches.length >= 3,
    `morning-briefing.ts wajib menyaring competitor.active = true pada tarif, promo, dan ulasan (ditemukan ${activeFilterMatches.length})`,
  );

  const kgBuildSrc = readFileSync(path.resolve(process.cwd(), "src/lib/knowledge-graph/build.ts"), "utf8");
  assert.match(kgBuildSrc, /\bisUndatedWebsiteOffer\b/, "knowledge-graph/build.ts wajib menyaring isUndatedWebsiteOffer");
});

test("workflow VHP Cloud: jadwal otomatis sekali setiap hari pasca-Night Audit (09:07 WIB + job wait terpisah 90 mnt) di vhp-cloud-stream.yml dengan actions/cache & tanpa memblokir tombol manual", () => {
  const nightlyYaml = readFileSync(
    path.resolve(process.cwd(), ".github/workflows/nightly-market-scrape.yml"),
    "utf8",
  );
  const vhpYaml = readFileSync(
    path.resolve(process.cwd(), ".github/workflows/vhp-cloud-stream.yml"),
    "utf8",
  );

  const extractCrons = (yamlText: string, fileLabel: string) => {
    const rawMatches = Array.from(yamlText.matchAll(/^\s*-\s*cron:\s*([^\r\n#]+)/gm), (m) => m[1].trim());
    return rawMatches.map((raw) => {
      assert.match(
        raw,
        /^["'][^"']+["']$/,
        `${fileLabel}: setiap entri cron wajib diberi tanda kutip agar YAML tidak salah tafsir (${raw})`,
      );
      return raw.slice(1, -1);
    });
  };
  const cronUtcToWibHHMM = (cronExpr: string) => {
    const parts = cronExpr.trim().split(/\s+/);
    assert.equal(parts.length, 5, `Ekspresi cron tidak valid: ${cronExpr}`);
    const minute = Number(parts[0]);
    const hourUtc = Number(parts[1]);
    assert.ok(Number.isInteger(minute) && minute >= 0 && minute <= 59, `Menit cron tidak valid: ${cronExpr}`);
    assert.ok(Number.isInteger(hourUtc) && hourUtc >= 0 && hourUtc <= 23, `Jam UTC cron tidak valid: ${cronExpr}`);
    const hourWib = (hourUtc + 7) % 24;
    return `${String(hourWib).padStart(2, "0")}:${String(minute).padStart(2, "0")} WIB`;
  };

  // 1. nightly-market-scrape.yml (cron 22:23 WIB) tidak boleh lagi memuat job vhp-cloud-sync dan hanya berjalan 1x/malam.
  assert.doesNotMatch(
    nightlyYaml,
    /^\s+vhp-cloud-sync\s*:/m,
    "nightly-market-scrape.yml tidak boleh memuat job vhp-cloud-sync karena cron 22:23 WIB berjalan terpisah dari alur VHP",
  );
  const nightlyCrons = extractCrons(nightlyYaml, "nightly-market-scrape.yml");
  assert.deepEqual(
    nightlyCrons,
    ["23 15 * * *"],
    "nightly-market-scrape.yml wajib memiliki tepat 1 jadwal cron malam (22:23 WIB)",
  );
  assert.equal(cronUtcToWibHHMM(nightlyCrons[0]), "22:23 WIB");

  // 2. vhp-cloud-stream.yml wajib memiliki tepat 1 jadwal penuh setiap hari pasca-Night Audit (09:07 WIB / 02:07 UTC)
  //    supaya meski ada jitter GitHub Actions +35..45 menit (mulai ~09:42-09:52 WIB), tarikan 12 stream rampung ~10:05-10:15 WIB
  //    (sebelum jam buka pagi ~10:30 WIB) dan terpisah 34 menit dari security.yml Senin 09:41 WIB.
  //    Polling kesiapan Night Audit (90 menit, mencakup 100% / 88 hari hingga 10:31 WIB meski jitter +0 menit)
  //    wajib terpisah di job `wait-night-audit` dengan concurrency sendiri agar tombol manual "Tarik Data Sekarang"
  //    (`workflow_dispatch`) tidak pernah terblokir saat job terjadwal sedang menunggu Night Audit.
  assert.match(vhpYaml, /^\s*schedule\s*:/m, "vhp-cloud-stream.yml wajib memiliki schedule cron harian");
  assert.match(vhpYaml, /^\s*workflow_dispatch\s*:/m, "vhp-cloud-stream.yml wajib tetap mendukung workflow_dispatch untuk tombol manual");
  assert.doesNotMatch(vhpYaml, /\*\/15/, "vhp-cloud-stream.yml tidak boleh memuat cron */15");
  assert.doesNotMatch(vhpYaml, /"23 15 \* \* \*"/, "vhp-cloud-stream.yml tidak boleh bentrok dengan jadwal 22:23 WIB nightly-market-scrape.yml");
  assert.doesNotMatch(vhpYaml, /"30 18 \* \* 0"/, "vhp-cloud-stream.yml tidak boleh bentrok dengan jadwal Senin 01:30 WIB weekly-forecast-train.yml");
  const vhpCrons = extractCrons(vhpYaml, "vhp-cloud-stream.yml");
  assert.deepEqual(
    vhpCrons,
    ["07 2 * * *"],
    "vhp-cloud-stream.yml wajib menjadwalkan tepat 1 cron harian pasca-Night Audit (09:07 WIB = \"07 2 * * *\") tanpa slot dini hari/4x/terlalu siang",
  );
  assert.equal(cronUtcToWibHHMM(vhpCrons[0]), "09:07 WIB", "Cron 07 2 * * * UTC wajib tepat 09:07 WIB");
  for (const removedCron of ["17 18 * * *", "17 21 * * *", "17 2 * * *", "17 8 * * *", "17 13 * * *", "37 2 * * *"]) {
    assert.ok(
      !vhpCrons.includes(removedCron),
      `vhp-cloud-stream.yml tidak boleh menjadwalkan slot usang/pra-Night-Audit/terlalu siang "${removedCron}"`,
    );
  }

  // Pisahkan blok job `wait-night-audit` dan `stream-vhp-cloud` untuk memverifikasi isolasi concurrency & least-privilege.
  const jobsIdx = vhpYaml.indexOf("\njobs:");
  const waitJobIdx = vhpYaml.indexOf("\n  wait-night-audit:");
  const streamJobIdx = vhpYaml.indexOf("\n  stream-vhp-cloud:");
  assert.ok(jobsIdx > 0 && waitJobIdx > jobsIdx && streamJobIdx > waitJobIdx, "vhp-cloud-stream.yml wajib memiliki job wait-night-audit sebelum stream-vhp-cloud");
  const topLevelHeader = vhpYaml.slice(0, jobsIdx);
  const waitJobYaml = vhpYaml.slice(waitJobIdx, streamJobIdx);
  const streamJobYaml = vhpYaml.slice(streamJobIdx);

  assert.doesNotMatch(
    topLevelHeader,
    /^concurrency\s*:/m,
    "concurrency wajib diletakkan di level job (bukan top-level workflow) agar wait-night-audit tidak memblokir tombol manual workflow_dispatch",
  );
  assert.match(waitJobYaml, /if:\s*github\.event_name\s*==\s*'schedule'/, "wait-night-audit hanya boleh berjalan pada event schedule");
  assert.match(waitJobYaml, /group:\s*vhp-cloud-night-audit-wait/, "wait-night-audit wajib memakai grup concurrency terpisah vhp-cloud-night-audit-wait");
  assert.match(waitJobYaml, /cancel-in-progress:\s*false/, "wait-night-audit wajib memakai cancel-in-progress: false");
  assert.match(waitJobYaml, /contents:\s*read/, "wait-night-audit wajib memakai izin minimal contents: read");
  const waitTimeoutMatch = waitJobYaml.match(/timeout-minutes:\s*(\d+)/);
  assert.ok(waitTimeoutMatch && Number(waitTimeoutMatch[1]) >= 110, "wait-night-audit wajib memasang timeout-minutes >= 110 untuk batas tunggu 90 menit + setup + percobaan akhir");
  const waitMinMatch = waitJobYaml.match(/--wait-night-audit-minutes\s+(\d+)/);
  assert.ok(waitMinMatch && Number(waitMinMatch[1]) >= 85, "wait-night-audit wajib memasang --wait-night-audit-minutes >= 85 agar 09:07 WIB (jitter 0m) mencakup Night Audit hingga 10:31 WIB");
  assert.match(waitJobYaml, /--wait-night-audit-only/, "wait-night-audit wajib memakai --wait-night-audit-only");
  assert.match(waitJobYaml, /--wait-night-audit-interval\s+\d+/, "wait-night-audit wajib menyetel --wait-night-audit-interval eksplisit");
  assert.match(waitJobYaml, /rf=85.*rf=93.*htparam 87/, "langkah wait-night-audit wajib mencantumkan verifikasi rf=85, rf=93, dan htparam 87");
  assert.doesNotMatch(waitJobYaml, /VHP_INGEST_SECRET|CRON_SECRET/, "wait-night-audit tidak boleh menerima secret ingest Vercel (least-privilege)");

  assert.match(streamJobYaml, /needs:\s*\[?\s*wait-night-audit\s*\]?/, "stream-vhp-cloud wajib bergantung pada wait-night-audit");
  assert.match(streamJobYaml, /!cancelled\(\)/, "stream-vhp-cloud wajib memakai !cancelled() agar menghormati pembatalan sekaligus tetap jalan saat wait-night-audit dilewati pada workflow_dispatch");
  assert.match(streamJobYaml, /needs\.wait-night-audit\.result\s*==\s*'success'/, "stream-vhp-cloud hanya boleh jalan di schedule bila wait-night-audit sukses");
  assert.match(streamJobYaml, /group:\s*vhp-cloud-stream/, "stream-vhp-cloud wajib memakai grup concurrency vhp-cloud-stream");
  assert.match(streamJobYaml, /cancel-in-progress:\s*false/, "stream-vhp-cloud wajib mengantrekan run tanpa membatalkan run yang sedang berjalan");
  assert.match(streamJobYaml, /contents:\s*read/, "stream-vhp-cloud wajib memakai izin minimal contents: read");
  for (const [label, block] of [["wait-night-audit", waitJobYaml], ["stream-vhp-cloud", streamJobYaml]] as const) {
    assert.match(block, /VHP_HEADLESS_MODE:\s*"true"/, `${label} wajib mengunci VHP_HEADLESS_MODE=true`);
    assert.match(block, /VHP_DATA_MODE:\s*"cloud_readonly_pure"/, `${label} wajib mengunci VHP_DATA_MODE=cloud_readonly_pure`);
    assert.match(block, /VHP_CLOUD_READONLY:\s*"true"/, `${label} wajib mengunci VHP_CLOUD_READONLY=true`);
    assert.match(block, /VHP_CLOUD_RECIPE_WRITE_ENABLED:\s*"false"/, `${label} wajib mengunci VHP_CLOUD_RECIPE_WRITE_ENABLED=false (ADR-015)`);
  }
  const streamTimeoutMatch = streamJobYaml.match(/timeout-minutes:\s*(\d+)/);
  assert.ok(streamTimeoutMatch && Number(streamTimeoutMatch[1]) >= 60, "stream-vhp-cloud wajib memasang timeout-minutes >= 60 untuk tarikan penuh 12 stream lintas WAN");
  assert.match(streamJobYaml, /vhp-linux\/\.venv\/bin\/python\s+-u\s+scripts\/ops\/vhp-cloud-sync-worker\.py/, "stream-vhp-cloud wajib menjalankan worker dengan python -u agar log progres mengalir langsung");
  assert.match(streamJobYaml, /scripts\/ops\/vhp-cloud-sync-worker\.py/, "stream-vhp-cloud wajib memanggil worker resmi");
  assert.match(streamJobYaml, /EVENT_NAME:\s*\$\{\{\s*github\.event_name\s*\}\}/, "stream-vhp-cloud wajib meneruskan EVENT_NAME untuk membedakan schedule vs manual");
  assert.match(streamJobYaml, /--reconcile-prev-month/, "stream-vhp-cloud wajib memakai --reconcile-prev-month agar koreksi bulan lalu tertangkap");
  assert.match(vhpYaml, /force_full:[\s\S]*?default:\s*true/, "vhp-cloud-stream.yml wajib menyetel default force_full: true");
  assert.match(streamJobYaml, /--chunk-by-month/, "stream-vhp-cloud wajib memakai --chunk-by-month");

  const scheduleBranchMatch = streamJobYaml.match(/if \[ "\$\{EVENT_NAME\}" = "schedule" \]; then([\s\S]*?)else([\s\S]*?)fi/);
  assert.ok(scheduleBranchMatch, "stream-vhp-cloud wajib memisahkan cabang schedule dan workflow_dispatch");
  const dispatchBranch = scheduleBranchMatch[2];
  assert.doesNotMatch(
    dispatchBranch,
    /--wait-night-audit/,
    "cabang manual workflow_dispatch tidak boleh menunggu Night Audit agar tombol Tarik Data Sekarang tetap instan",
  );

  // 2a. Tombol manual "Tarik Data Sekarang" (sync-trigger.ts) wajib mengirim tepat 12 stream yang sama persis
  //     dengan default, schedule, & fallback workflow_dispatch di vhp-cloud-stream.yml (termasuk stream `finance` yang dipakai Knowledge Graph AI).
  const syncTriggerSrc = readFileSync(
    path.resolve(process.cwd(), "src/lib/vhp-cloud/sync-trigger.ts"),
    "utf8",
  );
  const fullStreamsMatch = syncTriggerSrc.match(/export const VHP_FULL_SYNC_STREAMS\s*=\s*"([^"]+)"/);
  const workflowDefaultStreamsMatch = vhpYaml.match(/streams:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*"([^"]+)"/);
  const workflowScheduleStreamsMatch = vhpYaml.match(/if \[ "\$\{EVENT_NAME\}" = "schedule" \]; then[\s\S]*?"--streams"\s+"([^"]+)"/);
  const workflowDispatchFallbackStreamsMatch = vhpYaml.match(/"--streams"\s+"\$\{INPUT_STREAMS:-([^}]+)\}"/);
  assert.ok(fullStreamsMatch, "sync-trigger.ts wajib mengekspor VHP_FULL_SYNC_STREAMS");
  assert.ok(workflowDefaultStreamsMatch, "vhp-cloud-stream.yml wajib memiliki default streams workflow_dispatch");
  assert.ok(workflowScheduleStreamsMatch, "vhp-cloud-stream.yml wajib memiliki --streams eksplisit pada event schedule");
  assert.ok(workflowDispatchFallbackStreamsMatch, "vhp-cloud-stream.yml wajib memiliki fallback ${INPUT_STREAMS:-...} pada cabang workflow_dispatch");
  assert.equal(
    fullStreamsMatch[1],
    workflowDefaultStreamsMatch[1],
    "VHP_FULL_SYNC_STREAMS di sync-trigger.ts wajib identik 1:1 dengan default 12 stream di vhp-cloud-stream.yml (termasuk finance)",
  );
  assert.equal(
    workflowScheduleStreamsMatch[1],
    workflowDefaultStreamsMatch[1],
    "Daftar stream schedule dan default workflow_dispatch di vhp-cloud-stream.yml wajib identik (12 stream)",
  );
  assert.equal(
    workflowDispatchFallbackStreamsMatch[1],
    workflowDefaultStreamsMatch[1],
    "Fallback ${INPUT_STREAMS:-...} pada cabang workflow_dispatch wajib identik 1:1 dengan default 12 stream",
  );
  assert.equal(
    fullStreamsMatch[1].split(",").length,
    12,
    "Tarikan penuh VHP Cloud wajib mencakup seluruh 12 stream baca-saja",
  );
  assert.ok(
    fullStreamsMatch[1].split(",").includes("finance"),
    "VHP_FULL_SYNC_STREAMS wajib menyertakan stream finance agar tombol manual tidak melompati katalog & keuangan VHP",
  );

  // 2b. Pastikan tidak ada workflow GitHub Actions lain atau Vercel Cron yang bentrok maupun berjalan berulang sehari.
  const forecastYaml = readFileSync(
    path.resolve(process.cwd(), ".github/workflows/weekly-forecast-train.yml"),
    "utf8",
  );
  const securityYaml = readFileSync(
    path.resolve(process.cwd(), ".github/workflows/security.yml"),
    "utf8",
  );
  const qualityYaml = readFileSync(
    path.resolve(process.cwd(), ".github/workflows/quality-ci.yml"),
    "utf8",
  );
  const vercelJson = JSON.parse(
    readFileSync(path.resolve(process.cwd(), "vercel.json"), "utf8"),
  ) as { crons?: Array<{ path: string; schedule: string }> };
  assert.deepEqual(extractCrons(forecastYaml, "weekly-forecast-train.yml"), ["30 18 * * 0"], "weekly-forecast-train.yml wajib tetap 1x/minggu (Senin 01:30 WIB)");
  assert.equal(cronUtcToWibHHMM("30 18 * * 0"), "01:30 WIB");
  assert.deepEqual(extractCrons(securityYaml, "security.yml"), ["41 2 * * 1"], "security.yml wajib tetap 1x/minggu (Senin 09:41 WIB)");
  assert.equal(cronUtcToWibHHMM("41 2 * * 1"), "09:41 WIB");
  assert.deepEqual(extractCrons(qualityYaml, "quality-ci.yml"), [], "quality-ci.yml wajib manual saja (0 jadwal cron)");
  assert.deepEqual(
    vercelJson.crons,
    [{ path: "/api/cron/sync-sheets", schedule: "0 18 * * 0" }],
    "vercel.json wajib menjadwalkan /api/cron/sync-sheets 1x/minggu (Senin 01:00 WIB) terpisah dari jadwal VHP Cloud 09:07 WIB",
  );
  assert.equal(cronUtcToWibHHMM(vercelJson.crons[0].schedule), "01:00 WIB");

  // 2c. nightly-market-scrape.yml & weekly-forecast-train.yml wajib menyegarkan tipe kamar & menu setiap malam
  //     serta membilas cache Vercel lewat /api/cron/revalidate-cache sesudah menulis data baru ke Supabase.
  assert.match(nightlyYaml, /DYNAMIC_REFRESH_FORCE:\s*"1"/, "nightly-market-scrape.yml wajib menyetel DYNAMIC_REFRESH_FORCE=1");
  assert.match(nightlyYaml, /DYNAMIC_REFRESH_MAX_CALLS:\s*"40"/, "nightly-market-scrape.yml wajib menyetel DYNAMIC_REFRESH_MAX_CALLS=40");
  assert.match(
    nightlyYaml,
    /\/api\/cron\/revalidate-cache/,
    "nightly-market-scrape.yml wajib memanggil /api/cron/revalidate-cache agar cache Vercel langsung segar",
  );
  assert.match(
    forecastYaml,
    /\/api\/cron\/revalidate-cache/,
    "weekly-forecast-train.yml wajib memanggil /api/cron/revalidate-cache agar cache 1 jam forecast di Vercel langsung segar",
  );

  // 3. vhp-cloud-stream.yml wajib meng-cache OpenEdge runtime JARs dengan SHA-pinned actions/cache & verifikasi integritas.
  assert.match(
    vhpYaml,
    /uses:\s*actions\/cache@[0-9a-f]{40}/,
    "vhp-cloud-stream.yml wajib memakai actions/cache terpin SHA-40",
  );
  assert.match(
    vhpYaml,
    /key:\s*vhp-openedge-jars-v1-\$\{\{\s*runner\.os\s*\}\}/,
    "vhp-cloud-stream.yml wajib memakai kunci cache vhp-openedge-jars-v1",
  );
  assert.match(
    vhpYaml,
    /if:\s*steps\.openedge-cache\.outputs\.cache-hit\s*!=\s*'true'/,
    "vhp-cloud-stream.yml hanya boleh mengunduh JAR dari Supabase Storage saat cache miss",
  );
  assert.match(
    vhpYaml,
    /jar tf "vhp-linux\/runtime\/openedge\/\$\{jar\}"/,
    "vhp-cloud-stream.yml wajib memverifikasi integritas JAR baik dari cache maupun unduhan",
  );
  assert.match(
    vhpYaml,
    /--connect-timeout\s+\d+[\s\S]*--max-time\s+\d+/,
    "vhp-cloud-stream.yml wajib memasang batas waktu curl (--connect-timeout & --max-time) saat mengunduh JAR dari Supabase Storage",
  );
});

test("createGithubActions: jeda 5 menit hanya membatasi klik ganda workflow_dispatch, tidak memblokir tombol setelah schedule malam", async () => {
  const { MIN_MINUTES_BETWEEN_RUNS, WorkflowDispatchRefused } = await import("../../src/lib/market/github-actions");
  assert.equal(MIN_MINUTES_BETWEEN_RUNS, 5);

  const nowMs = Date.parse("2026-12-21T08:00:00Z");
  const makeClient = (event: string, minutesAgo: number) => {
    let dispatched = 0;
    const updatedAt = new Date(nowMs - minutesAgo * 60_000).toISOString();
    const gh = createGithubActions({
      env: { GITHUB_DISPATCH_TOKEN: "ghp_test", GITHUB_REPO: "org/repo" },
      now: () => new Date(nowMs),
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === "POST") {
          dispatched++;
          return new Response(null, { status: 204 });
        }
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                status: "completed",
                conclusion: "success",
                event,
                created_at: updatedAt,
                updated_at: updatedAt,
                html_url: "https://github.com/org/repo/actions/runs/1",
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    return { gh, getDispatched: () => dispatched };
  };

  // 1. Run schedule selesai 1 menit lalu -> tombol manual TETAP boleh jalan!
  const afterSchedule = makeClient("schedule", 1);
  await afterSchedule.gh.dispatch();
  assert.equal(afterSchedule.getDispatched(), 1);

  // 2. Run workflow_dispatch selesai 2 menit lalu (< 5 menit) -> tolak 429 anti klik ganda.
  const recentManual = makeClient("workflow_dispatch", 2);
  await assert.rejects(
    () => recentManual.gh.dispatch(),
    (err: unknown) => err instanceof WorkflowDispatchRefused && err.httpStatus === 429,
  );
  assert.equal(recentManual.getDispatched(), 0);

  // 3. Run workflow_dispatch selesai 6 menit lalu (> 5 menit) -> boleh jalan lagi!
  const readyManual = makeClient("workflow_dispatch", 6);
  await readyManual.gh.dispatch();
  assert.equal(readyManual.getDispatched(), 1);
});

test("room-offers: runWithRateLimitCooldown memulihkan /sorry/ dengan backoff terbatas dan menolak galat non-rate-limit tanpa retry", async () => {
  const { GoogleRateLimitError, runWithRateLimitCooldown } = await import("../../src/lib/market/room-offers");

  // 1. Berhasil pulih pada percobaan ke-2 setelah jeda backoff dan memanggil callback reset konteks.
  const slept: number[] = [];
  const resetCalls: number[] = [];
  let attempts = 0;
  const budget = { remainingGlobalRetries: 4 };
  const okVal = await runWithRateLimitCooldown(
    "nemuru weekday s1",
    async () => {
      attempts += 1;
      if (attempts <= 2) throw new GoogleRateLimitError("Google Travel membatasi akses (/sorry/)");
      return "ok-offers";
    },
    {
      backoffMs: [100, 250],
      budget,
      sleep: async (ms) => {
        slept.push(ms);
      },
      onRateLimit: (attempt) => {
        resetCalls.push(attempt);
      },
    },
  );
  assert.equal(okVal, "ok-offers");
  assert.equal(attempts, 3);
  assert.deepEqual(slept, [100, 250]);
  assert.deepEqual(resetCalls, [1, 2]);
  assert.equal(budget.remainingGlobalRetries, 2);

  // 2. Jika kuota pemulihan global habis, gagal cepat (Zero Fallback) tanpa tidur lagi.
  const emptyBudget = { remainingGlobalRetries: 0 };
  let emptySleeps = 0;
  await assert.rejects(
    () =>
      runWithRateLimitCooldown(
        "aston weekday s1",
        async () => {
          throw new GoogleRateLimitError("Google Travel membatasi akses (/sorry/)");
        },
        {
          backoffMs: [100, 250],
          budget: emptyBudget,
          sleep: async () => {
            emptySleeps += 1;
          },
        },
      ),
    GoogleRateLimitError,
  );
  assert.equal(emptySleeps, 0);

  // 3. Galat non-rate-limit (mis. sold_out) langsung dilempar tanpa backoff.
  let nonRlCalls = 0;
  await assert.rejects(
    () =>
      runWithRateLimitCooldown(
        "novus weekday s1",
        async () => {
          nonRlCalls += 1;
          throw new Error("tidak tersedia untuk Novus");
        },
        {
          backoffMs: [100, 250],
          budget: { remainingGlobalRetries: 3 },
          sleep: async () => {
            throw new Error("tidak boleh tidur untuk galat bukan rate-limit");
          },
        },
      ),
    /tidak tersedia/,
  );
  assert.equal(nonRlCalls, 1);

  // 4. scripts/ops/crawl-room-rates.ts wajib meneruskan prefetched probe Sanghyang dan menjaga otaProviders lama bila penemuan kosong.
  const crawlScript = readFileSync(path.resolve(process.cwd(), "scripts/ops/crawl-room-rates.ts"), "utf8");
  assert.match(crawlScript, /prefetched/, "crawl-room-rates.ts wajib meneruskan hasil probe weekday Sanghyang ke crawlRoomRates");
  assert.match(
    crawlScript,
    /discovered\.otaProviders\.length\s*>\s*0/,
    "crawl-room-rates.ts tidak boleh menimpa otaProviders lama dengan larik kosong saat Google Travel membatasi penemuan OTA",
  );

  // 5. ota-crawler.ts wajib menghentikan pemindaian lebih dini bila menemui /sorry/ agar tidak memperpanjang blokir IP.
  const otaCrawlerSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/ota-crawler.ts"), "utf8");
  assert.match(otaCrawlerSrc, /\\\/sorry\\\//, "ota-crawler.ts wajib mendeteksi redirect /sorry/");
  assert.match(otaCrawlerSrc, /OTA_DISCOVERY_PACING_MS/, "ota-crawler.ts wajib menerapkan jeda sopan antar halaman");
});
