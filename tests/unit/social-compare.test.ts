import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSocialCompareGet, GET as GET_UNAUTH } from "../../src/app/api/market-intelligence/social-compare/route";
import { PRIVATE_CACHE_CONTROL } from "../../src/lib/cache/tags";
import { db } from "../../src/lib/db";
import { OUTLET_KEYS, type CompetitorSocialComparison, type OutletChoice } from "../../src/lib/marketing/market-intelligence-types";

const GET = createSocialCompareGet(async () => null);
const BASE_URL = "http://127.0.0.1:3001/api/market-intelligence/social-compare";
const AI_NAME_RE = /\b(?:gemini|flash[- ]?lite|claude|openai|chatgpt|gpt|llm)\b|outlet-dibaca-gemini/i;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

after(() => db.$disconnect());

function makeReq(query = ""): Request {
  return new Request(query ? `${BASE_URL}?${query}` : BASE_URL);
}

test("auth: GET /api/market-intelligence/social-compare menolak permintaan tanpa sesi dengan HTTP 401", async () => {
  const res = await GET_UNAUTH(makeReq("outlet=resort"));
  assert.equal(res.status, 401);
  const body = (await res.json()) as { ok?: boolean; error?: string };
  assert.equal(body.ok, false);
  assert.match(body.error ?? "", /sesi login/i);
});

test("validasi: menolak outlet atau rentang tanggal tidak sah dengan HTTP 400 tanpa fallback diam-diam", async () => {
  const invalidQueries = [
    "outlet=tidak-ada",
    "outlet=",
    "outlet=resort&from=2026-11-01",
    "outlet=resort&to=2026-11-30",
    "outlet=resort&from=2026-02-30&to=2026-03-05",
    "outlet=resort&from=2026-11-30&to=2026-11-01",
    "outlet=resort&from=2024-01-01&to=2026-11-30",
    "outlet=resort&from=bukan-tanggal&to=2026-11-30",
  ];

  for (const q of invalidQueries) {
    const res = await GET(makeReq(q));
    assert.equal(res.status, 400, `query "${q}" wajib ditolak HTTP 400`);
    const body = (await res.json()) as { error?: string };
    assert.ok(typeof body.error === "string" && body.error.length > 0, `query "${q}" wajib menyertakan pesan galat`);
  }
});

test("default parameter & header privat: default outlet=resort 30 hari WIB dan Cache-Control privat", async () => {
  const res = await GET(makeReq());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), PRIVATE_CACHE_CONTROL.standard);
  assert.doesNotMatch(res.headers.get("cache-control") ?? "", /\b(public|s-maxage)\b/i);

  const data = (await res.json()) as CompetitorSocialComparison;
  assert.equal(data.outlet, "resort");
  assert.equal(data.sanghyangRows.length, 1);
  assert.match(data.range.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(data.range.to, /^\d{4}-\d{2}-\d{2}$/);
});

test("data nyata DB lokal seluruh 6 outlet + all: struktur, metrik, parent_hotel, nol BM Seaside, nol AI, nol rupiah, hemat payload", async () => {
  const allChoices: OutletChoice[] = ["resort", "sunset-grill", "dragon-beach-club", "dbistro", "dbar", "dspa", "all"];
  const payloads = new Map<OutletChoice, CompetitorSocialComparison>();

  for (const choice of allChoices) {
    const res = await GET(makeReq(`outlet=${choice}&from=2026-11-01&to=2026-11-30`));
    assert.equal(res.status, 200, `outlet=${choice} harus 200`);
    const text = await res.text();
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(bytes < 150 * 1024, `payload outlet=${choice} terlalu besar: ${bytes} bytes (batas 150 KB)`);

    assert.doesNotMatch(text, AI_NAME_RE, `outlet=${choice} tidak boleh membocorkan nama mesin AI`);
    assert.doesNotMatch(text, /BM Seaside/i, `kompetitor non-aktif BM Seaside tidak boleh muncul di outlet=${choice}`);
    assert.doesNotMatch(text, /My Pisita/i, `kompetitor non-aktif My Pisita tidak boleh muncul di outlet=${choice}`);
    assert.doesNotMatch(text, /"revenueActual"|"weekly_meetings"|"weekly_sales_lines"/i, `outlet=${choice} bebas kolom VHP/omset`);

    const data = JSON.parse(text) as CompetitorSocialComparison;
    payloads.set(choice, data);

    const maxSamples = choice === "all" ? 3 : 5;
    for (const row of [...data.sanghyangRows, ...data.competitorRows]) {
      assert.ok(row.latestPosts.length <= maxSamples, `${row.name} (${choice}) latestPosts melebihi batas ${maxSamples}`);
      for (const post of row.latestPosts) {
        assert.match(post.postUrl, /^https:\/\//, `postUrl wajib HTTPS: ${post.postUrl}`);
        if (post.imageUrl !== null) {
          assert.match(post.imageUrl, /^https:\/\//, `imageUrl wajib HTTPS atau null: ${post.imageUrl}`);
        }
        assert.ok(post.captionExcerpt.length <= 220, `captionExcerpt melebihi 220 karakter: ${post.captionExcerpt.length}`);
      }
      assert.ok(row.commentSentiment.topThemes.length <= 5, `${row.name} topThemes maks 5`);
      for (const t of row.commentSentiment.topThemes) {
        assert.ok(!t.theme.includes(":"), `tema internal "${t.theme}" tidak boleh lolos`);
        assert.doesNotMatch(t.theme, AI_NAME_RE, `tema "${t.theme}" bebas nama AI`);
      }
    }
  }

  // 1. Resort
  const resort = payloads.get("resort")!;
  assert.equal(resort.sanghyangRows.length, 1);
  assert.equal(resort.sanghyangRows[0].entityId, "sanghyang:resort");
  assert.equal(resort.sanghyangRows[0].accountScope, "own_parent");
  assert.equal(resort.sanghyangRows[0].instagram.handle, "sanghyangresort");
  assert.ok((resort.sanghyangRows[0].instagram.followers ?? 0) >= 7000);
  assert.ok(resort.sanghyangRows[0].instagram.syncedPostsTotal >= 500);
  assert.ok(resort.sanghyangRows[0].instagram.postsInPeriod > 0);
  assert.equal(resort.sanghyangRows[0].tiktok.handle, "sanghyangsparesort");
  assert.ok((resort.sanghyangRows[0].tiktok.followers ?? 0) >= 2000);
  assert.ok(resort.sanghyangRows[0].tiktok.syncedPostsTotal >= 150);

  const resortNames = resort.competitorRows.map((r) => r.name);
  assert.ok(resortNames.includes("Mambruk Hotel & Convention"));
  assert.ok(resortNames.includes("Aston Anyer Beach Hotel"));
  assert.ok(resortNames.includes("Marbella Place Anyer by Jayakarta"));
  assert.ok(resortNames.includes("Novus Jiva Anyer Villa, Resort & Spa"));
  assert.equal(resortNames.includes("My Pisita Anyer Resort"), false, "My Pisita non-aktif tidak boleh masuk resort");
  assert.ok(resortNames.includes("Nemuru Grand Anyer Palazo"));
  assert.equal(resort.competitorRows[0].name, "Mambruk Hotel & Convention", "Mambruk (52K) wajib di urutan teratas resort");
  assert.equal(resort.competitorRows[1].name, "Aston Anyer Beach Hotel", "Aston (41K) wajib di urutan kedua resort");
  const novus = resort.competitorRows.find((r) => r.name === "Novus Jiva Anyer Villa, Resort & Spa")!;
  assert.equal(novus.accountScope, "direct");
  assert.equal(novus.instagram.handle, "novusjivaanyer");
  assert.equal(novus.tiktok.handle, "novusjivaanyer");
  const nemuru = resort.competitorRows.find((r) => r.name === "Nemuru Grand Anyer Palazo")!;
  assert.equal(nemuru.accountScope, "none");
  assert.equal(nemuru.instagram.followers, null);
  assert.equal(nemuru.instagram.periodMetrics.avgLikes, null);
  assert.equal(resort.benchmarks.competitorsWithIgData, 5);
  assert.equal(resort.benchmarks.competitorsWithTikTokData, 0);
  assert.ok((resort.benchmarks.medianCompetitorIgFollowers ?? 0) > 0);
  assert.ok((resort.benchmarks.medianCompetitorIgPostsInPeriod ?? 0) > 0);

  // 2. Sunset Grill
  const sg = payloads.get("sunset-grill")!;
  assert.equal(sg.sanghyangRows[0].accountScope, "own_outlet");
  assert.equal(sg.sanghyangRows[0].instagram.handle, "sunsetgrillsanghyang");
  assert.equal(sg.sanghyangRows[0].instagram.followers, 11000);
  assert.equal(sg.sanghyangRows[0].tiktok.handle, "sunsetgrill.sanghyang");
  assert.equal(sg.sanghyangRows[0].tiktok.followers, 114);
  const sgDirectNames = sg.competitorRows.filter((r) => r.accountScope === "direct").map((r) => r.name);
  assert.deepEqual(sgDirectNames, [
    "Beach Point Anyer",
    "Kamalika Beach Cafe & Resto",
    "Andalan Beach Resto & Coffee",
  ]);
  const campo = sg.competitorRows.find((r) => r.name === "Campo del Sol Pool Bar Marbella")!;
  assert.equal(campo.accountScope, "parent_hotel");
  assert.equal(campo.parentHotelName, "Marbella Place Anyer by Jayakarta");
  assert.equal(campo.instagram.handle, "marbellaplaceanyer");
  assert.equal(sg.benchmarks.competitorsWithIgData, 3);
  assert.equal(sg.benchmarks.medianCompetitorIgFollowers, 5421);

  // 3. Dragon Beach Club (cek zero mock saat periode 0 post untuk Star Queen)
  const dbc = payloads.get("dragon-beach-club")!;
  const starQueen = dbc.competitorRows.find((r) => r.name === "Star Queen Restoran N Karaoke Cilegon")!;
  assert.equal(starQueen.accountScope, "direct");
  assert.equal(starQueen.instagram.followers, 485);
  assert.equal(starQueen.instagram.postsInPeriod, 0);
  assert.equal(starQueen.instagram.periodMetrics.avgLikes, null, "0 post di periode wajib avgLikes null, bukan 0 buatan");
  assert.ok((starQueen.instagram.allTimeMetrics.avgLikes ?? 0) > 0, "allTimeMetrics tetap memuat data historis 2018");

  // 4. D'Bistro, D'Spa, D'Bar (cek parent_hotel jujur termasuk 4 outlet Novus Jiva)
  const dbistro = payloads.get("dbistro")!;
  assert.equal(dbistro.sanghyangRows[0].instagram.handle, "dbistro.anyer");
  const dbistroParentRows = dbistro.competitorRows.filter((r) => r.accountScope === "parent_hotel");
  assert.equal(dbistroParentRows.length, 7);
  for (const row of dbistroParentRows) {
    assert.ok(row.parentHotelName && row.parentHotelName.length > 0);
    assert.ok(row.instagram.handle && row.instagram.handle.length > 0);
    if (row.parentHotelName !== "Novus Jiva Anyer Villa, Resort & Spa") {
      assert.ok(row.instagram.followers !== null);
    }
  }
  assert.equal(dbistro.benchmarks.competitorsWithIgData, 0);
  assert.equal(dbistro.benchmarks.medianCompetitorIgFollowers, null);

  const dspa = payloads.get("dspa")!;
  assert.equal(dspa.sanghyangRows[0].instagram.handle, "dspasanghyang");
  assert.ok(dspa.sanghyangRows[0].instagram.syncedPostsTotal >= 900);
  const dspaParentRows = dspa.competitorRows.filter((r) => r.accountScope === "parent_hotel");
  assert.equal(dspaParentRows.length, 3);

  const dbar = payloads.get("dbar")!;
  assert.equal(dbar.sanghyangRows[0].accountScope, "own_parent");
  // Pasca pembersihan 2 Des 2026: 6 kompetitor D'Bar relevan (2 direct IG: Star Queen & Anang Family Karaoke, 1 parent_hotel: Lighthouse Mambruk, 3 none).
  assert.equal(dbar.competitorRows.length, 6);
  assert.equal(dbar.competitorRows.filter((r) => r.accountScope === "direct").length, 2);
  assert.equal(dbar.competitorRows.filter((r) => r.accountScope === "parent_hotel").length, 1);

  // 5. All (32 - 3 venue non-bar yang diarsipkan pada 2 Des 2026 = 29 kompetitor aktif)
  const all = payloads.get("all")!;
  assert.equal(all.sanghyangRows.length, OUTLET_KEYS.length);
  assert.equal(all.competitorRows.length, 29);
});

test("higiene: baris Sanghyang tanpa account, catatan tim, dan URL uji sintetis tidak pernah masuk agregasi", async () => {
  const resort = await db.competitor.findFirst({ where: { placeId: "sanghyang" }, select: { id: true } });
  assert.ok(resort, "baris Sanghyang Indah Spa Resort ada di DB lokal");

  const stamp = Date.now();
  const noAccountUrl = `https://www.instagram.com/sanghyangresort/p/NoAcc${String(stamp).slice(-6)}/`;
  const syntheticUrl = `https://www.instagram.com/sanghyangresort/p/Batch1${stamp}/`;
  const teamUrl = `https://www.instagram.com/sanghyangresort/p/TmSrc${String(stamp).slice(-6)}/`;

  const baselineRes = await GET(makeReq("outlet=resort&from=2026-11-01&to=2026-11-30"));
  const baseline = (await baselineRes.json()) as CompetitorSocialComparison;
  const beforeSynced = baseline.sanghyangRows[0].instagram.syncedPostsTotal;

  await db.competitorPromotion.createMany({
    data: [
      {
        competitorId: resort.id,
        title: "Catatan uji tanpa account",
        category: "Postingan Sosmed Tayang",
        description: JSON.stringify({ outletKey: "resort", platform: "instagram", postType: "feed", caption: "Tanpa akun" }),
        startsAt: new Date("2026-11-29T10:00:00Z"),
        source: "Instagram",
        sourceUrl: noAccountUrl,
        capturedAt: new Date(),
        status: "new",
      },
      {
        competitorId: resort.id,
        title: "Postingan uji sintetis",
        category: "Postingan Sosmed Tayang",
        description: JSON.stringify({
          outletKey: "resort",
          account: "sanghyangresort",
          platform: "instagram",
          postType: "feed",
          caption: "Sintetis",
        }),
        startsAt: new Date("2026-11-29T10:05:00Z"),
        source: "Instagram",
        sourceUrl: syntheticUrl,
        capturedAt: new Date(),
        status: "new",
      },
      {
        competitorId: resort.id,
        title: "Catatan tim marketing",
        category: "Postingan Sosmed Tayang",
        description: JSON.stringify({
          outletKey: "resort",
          account: "sanghyangresort",
          platform: "instagram",
          postType: "feed",
          caption: "Tim marketing",
        }),
        startsAt: new Date("2026-11-29T10:10:00Z"),
        source: "Tim marketing Sanghyang",
        sourceUrl: teamUrl,
        capturedAt: new Date(),
        status: "new",
      },
    ],
  });

  try {
    const afterRes = await GET(makeReq("outlet=resort&from=2026-11-01&to=2026-11-30"));
    const afterData = (await afterRes.json()) as CompetitorSocialComparison;
    assert.equal(afterData.sanghyangRows[0].instagram.syncedPostsTotal, beforeSynced);
    const urls = afterData.sanghyangRows[0].latestPosts.map((p) => p.postUrl);
    assert.equal(urls.includes(noAccountUrl), false);
    assert.equal(urls.includes(syntheticUrl), false);
    assert.equal(urls.includes(teamUrl), false);
  } finally {
    await db.competitorPromotion.deleteMany({ where: { sourceUrl: { in: [noAccountUrl, syntheticUrl, teamUrl] } } });
  }
});

test("statis: modul social-compare-data.ts bebas tabel weekly_*, cookies/headers, dan supabase server", () => {
  const src = readFileSync(path.join(ROOT, "src/lib/market/social-compare-data.ts"), "utf8");
  assert.doesNotMatch(src, /\bweekly_[a-z_]+/i, "dilarang menyentuh tabel VHP weekly_*");
  assert.doesNotMatch(src, /\b(cookies|headers)\s*\(/, "dilarang memanggil cookies()/headers() di modul ter-cache");
  assert.doesNotMatch(src, /@\/lib\/supabase\/server/, "dilarang mengimpor supabase server di modul ter-cache");
});
