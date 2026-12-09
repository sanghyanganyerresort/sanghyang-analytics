/**
 * Tes regresi untuk perbaikan bug nyata Nightly Market Scrape (log CI Des 2026):
 * 1. market-analyst: responseMimeType JSON, pemulihan koma menggantung/teks tambahan (resort line 81 col 7).
 * 2. refresh-room-types: tautan "vila" Indonesia, hindari hotel saudara Nemuru, cocokkan vila/villa, dan status sebagian saat freshSkipped > 0.
 * 3. refresh-competitor-menus: eviksi promise gagal dari pageCache dan status sebagian saat freshSkipped > 0.
 * 4. official-pages: robots.txt yang dialihkan ke halaman HTML besar (mis. Aston) tidak menggantung/gagal.
 * 5. room-offers: deteksi cepat "No prices available" & halaman blokir Google (/sorry/).
 * 6. promo-extractor: hentikan loop segera saat kuota harian AI habis.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseAnalystJson } from "../../src/lib/ai/market-analyst";
import { isCrawlAllowed } from "../../src/lib/market/official-pages";
import { classifyRawPosts } from "../../src/lib/market/promo-extractor";
import {
  competitorMenusRefreshOutcome,
  refreshDynamicCompetitorMenus,
} from "../../src/lib/market/refresh-competitor-menus";
import {
  discoverRoomLinks,
  parseVerifiedRoomTypes,
  refreshDynamicRoomTypes,
  roomTypesRefreshOutcome,
} from "../../src/lib/market/refresh-room-types";
import { classifyRoomOfferPageState } from "../../src/lib/market/room-offers";

test("market-analyst: parseAnalystJson memulihkan trailing comma & blok markdown serta menolak non-JSON", () => {
  // Pola persis galat CI 7 Des 2026: "Expected property name or '}' in JSON at position 4374" akibat koma menggantung.
  const trailingComma = `\`\`\`json
{
  "headToHeadNarrative": {
    "summary": "Okupansi resort tumbuh stabil dibanding bulan lalu.",
    "teramati": ["Fakta satu yang cukup panjang.", "Fakta dua yang cukup panjang.",],
  },
  "periodRecommendations": [],
  "slideTranscripts": [],
}
\`\`\`
Catatan tambahan dengan kurung kurawal {tidak boleh ikut}.`;

  const parsed = parseAnalystJson(trailingComma);
  assert.equal(parsed.headToHeadNarrative?.summary, "Okupansi resort tumbuh stabil dibanding bulan lalu.");
  assert.equal(parsed.headToHeadNarrative?.teramati?.length, 2);

  assert.throws(() => parseAnalystJson("bukan jawaban berformat JSON"), SyntaxError);

  const analystSrc = readFileSync(path.resolve(process.cwd(), "src/lib/ai/market-analyst.ts"), "utf8");
  assert.match(
    analystSrc,
    /responseMimeType:\s*["']application\/json["']/,
    "synthesizeOutletAnalysis wajib meminta responseMimeType application/json ke generateWithRetry",
  );
});

test("refresh-room-types: discoverRoomLinks mengenali 'vila', menghindari hotel saudara di subhalaman, dan parseVerifiedRoomTypes menerima varian vila/villa", () => {
  // 1. Tautan Indonesian 'vila' dikenali
  const pisitaLinks = discoverRoomLinks(
    "https://pisitahotelanyer.com/",
    `<a href="/vila">Pilihan Vila</a><a href="/kontak">Kontak</a>`,
    3,
  );
  assert.deepEqual(pisitaLinks, ["https://pisitahotelanyer.com/vila"]);

  // 2. Halaman spesifik properti (nemuruhotels.com/pallazo.html) tidak boleh menyasar hotel saudara lain
  const nemuruHtml = `
    <nav>
      <a href="/grandsuites.html">Nemuru Grand Suites</a>
      <a href="/belleza.html">The Belleza Suites by Nemuru</a>
      <a href="/ubud.html">Nemuru Villa Ubud Anyer</a>
      <a href="/pallazo-rooms.html">Kamar Nemuru Pallazo</a>
    </nav>
  `;
  const nemuruLinks = discoverRoomLinks("https://nemuruhotels.com/pallazo.html", nemuruHtml, 3);
  assert.deepEqual(nemuruLinks, ["https://nemuruhotels.com/pallazo-rooms.html"]);

  // 3. My Pisita memakai ejaan "Vila", model kadang menulis "Villa Maisonette": tetap terverifikasi selama kutipan verbatim cocok
  const pisitaPage =
    "Pilihan menginap Temukan vila yang terasa pas. Maisonette Vila ringkas untuk pasangan atau keluarga kecil. 1 kamar tidur 1 kamar mandi Sarapan 2 orang";
  const aiOut = JSON.stringify({
    roomTypes: [
      {
        name: "Villa Maisonette",
        category: "villa",
        bedrooms: 1,
        areaSqm: null,
        areaLabel: null,
        smartTv: null,
        bathtub: null,
        highlights: ["1 kamar tidur", "Sarapan 2 orang"],
        weekdayPrice: null,
        weekendPrice: null,
        quote: "Maisonette Vila ringkas untuk pasangan atau keluarga kecil. 1 kamar tidur",
      },
    ],
  });
  const verified = parseVerifiedRoomTypes(
    aiOut,
    pisitaPage,
    "https://pisitahotelanyer.com/",
    "Situs resmi pisitahotelanyer.com",
    "2026-12-09",
  );
  assert.equal(verified.roomTypes.length, 1, `seharusnya lolos verifikasi, ditolak: ${JSON.stringify(verified.rejected)}`);
  assert.equal(verified.roomTypes[0].name, "Villa Maisonette");
});

test("roomTypesRefreshOutcome & competitorMenusRefreshOutcome: saat mayoritas masih segar dan 1 gagal -> sebagian (bukan gagal total)", () => {
  // Hari ke-2..7: 8 properti segar, hanya 1 properti dicoba dan gagal -> status sebagian (bukan gagal total exit 1).
  const partialRooms = roomTypesRefreshOutcome({
    attempted: 1,
    updated: 0,
    roomTypesSaved: 0,
    freshSkipped: 8,
    failures: ["My Pisita Anyer Resort: tidak ada spesifikasi tipe kamar terverifikasi"],
    staleAfterDays: 7,
  });
  assert.equal(partialRooms.status, "sebagian");
  assert.match(partialRooms.detail, /8.*segar/i);
  assert.match(partialRooms.issue ?? "", /My Pisita/);

  // Bila 0 segar dan semua yang dicoba gagal -> tetap gagal total.
  const allFailedRooms = roomTypesRefreshOutcome({
    attempted: 2,
    updated: 0,
    roomTypesSaved: 0,
    freshSkipped: 0,
    failures: ["Hotel A: HTTP 500", "Hotel B: timeout"],
    staleAfterDays: 7,
  });
  assert.equal(allFailedRooms.status, "gagal");

  // Hal yang sama untuk menu_pesaing:
  const partialMenus = competitorMenusRefreshOutcome({
    attempted: 2,
    updated: 0,
    itemsSaved: 0,
    noOnlinePrice: 0,
    freshSkipped: 10,
    failures: ["Outlet A: timeout", "Outlet B: timeout"],
    staleAfterDays: 7,
  });
  assert.equal(partialMenus.status, "sebagian");
  assert.match(partialMenus.detail, /10.*segar/i);

  const allFailedMenus = competitorMenusRefreshOutcome({
    attempted: 2,
    updated: 0,
    itemsSaved: 0,
    noOnlinePrice: 0,
    freshSkipped: 0,
    failures: ["Outlet A: timeout", "Outlet B: timeout"],
    staleAfterDays: 7,
  });
  assert.equal(allFailedMenus.status, "gagal");
});

test("official-pages: isCrawlAllowed mengabaikan body HTML besar saat /robots.txt dialihkan ke beranda HTML", async () => {
  let textCalled = false;
  let bodyCanceled = false;
  const fakeFetch: typeof fetch = async () => {
    const stream = new ReadableStream({
      cancel() {
        bodyCanceled = true;
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    const origText = res.text.bind(res);
    res.text = async () => {
      textCalled = true;
      return origText();
    };
    return res;
  };
  const allowed = await isCrawlAllowed("https://anyer-redirect-html.test/en/dining", {
    fetchImpl: fakeFetch,
    bypassCache: true,
  });
  assert.equal(allowed, true, "robots.txt yang dialihkan ke halaman HTML bukan berkas larangan robots.txt");
  assert.equal(textCalled, false, "res.text() tidak boleh dipanggil pada body HTML besar untuk robots.txt");
  assert.equal(bodyCanceled, true, "stream body HTML wajib dibatalkan agar soket langsung bebas");
});

test("refresh-competitor-menus: kegagalan transien pada venue pertama tidak meracuni venue kedua lewat pageCache", async () => {
  let fetchCount = 0;
  const fakeDb = {
    source: { upsert: async () => ({ id: "s1" }) },
    scrapeRun: { create: async () => ({ id: "r1" }), update: async () => ({}) },
    scrapeError: { create: async () => ({}) },
    competitor: {
      findMany: async () => [
        {
          id: "v1",
          name: "Sunset Cafe Aston",
          placeId: "v1",
          category: "resto",
          websiteUrl: "https://shared-hotel.test/",
          parent: null,
        },
        {
          id: "v2",
          name: "Hotel Pier Aston",
          placeId: "v2",
          category: "resto",
          websiteUrl: "https://shared-hotel.test/",
          parent: null,
        },
      ],
    },
    competitorFact: {
      findMany: async () => [],
      findUnique: async () => null,
      updateMany: async () => ({ count: 1 }),
      create: async () => ({}),
    },
  };

  const res = await refreshDynamicCompetitorMenus({
    force: true,
    recordRun: false,
    client: fakeDb as never,
    checkRobots: async () => true,
    fetchPage: async (url) => {
      fetchCount++;
      if (fetchCount === 1) throw new Error("Timed out");
      return { url, html: "<html><body><h1>Hotel Pier</h1><p>Dining overlooking Anyer beach.</p></body></html>" };
    },
  });
  assert.equal(fetchCount, 2, "venue kedua harus mencoba ulang fetchPage, bukan memakai Promise gagal yang di-cache");
  assert.equal(res.failures.length, 1);
  assert.equal(res.noOnlinePrice, 1);
});

test("room-offers: classifyRoomOfferPageState mendeteksi 'No prices available' dan halaman blokir Google secara cepat", () => {
  assert.equal(classifyRoomOfferPageState("Marbella Place Anyer\nNo prices available for your dates", false), "sold_out");
  assert.equal(classifyRoomOfferPageState("Prices aren't available for these dates", false), "sold_out");
  assert.equal(
    classifyRoomOfferPageState("Our systems have detected unusual traffic from your computer network.", false),
    "rate_limited",
  );
});

test("promo-extractor: classifyRawPosts berhenti segera saat kuota harian AI habis agar tidak membakar waktu job malam", async () => {
  let aiCalls = 0;
  const fakeDb = {
    competitorPromotion: {
      findMany: async () =>
        Array.from({ length: 5 }, (_, idx) => ({
          id: `p-${idx}`,
          sourceUrl: `https://www.instagram.com/hotel/p/id${idx}/`,
          title: `Promo ${idx}`,
          description: JSON.stringify({ caption: `Promo akhir pekan spesial ke-${idx}` }),
          imageUrl: null,
          startsAt: new Date("2026-12-01T00:00:00Z"),
          version: 1,
          competitor: { name: "Hotel Uji" },
        })),
      updateMany: async () => ({ count: 1 }),
    },
  };

  const res = await classifyRawPosts(5, {
    dbClient: fakeDb as never,
    askGemini: async () => {
      aiCalls++;
      throw new Error("429 Quota exceeded for metric GenerateRequestsPerDay");
    },
  });
  assert.equal(aiCalls, 1, "harus langsung berhenti pada panggilan pertama saat kuota harian habis");
  assert.equal(res.checked, 0);
  assert.equal(res.failures.length, 1);
});

test("official-pages: isCrawlAllowed menangani 302 /robots.txt ke beranda HTML host lain (kasus Aston) dengan membaca /robots.txt host tujuan tanpa mengunduh HTML 778 KB", async () => {
  const requestedUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);
    if (url === "https://anyer.aston-test.example/robots.txt") {
      return new Response("", {
        status: 302,
        headers: { location: "https://www.aston-test.example/en/hotel/view/3/aston-anyer-beach-hotel" },
      });
    }
    if (url === "https://www.aston-test.example/robots.txt") {
      return new Response("User-agent: *\nDisallow: /private/\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    throw new Error(`Seharusnya tidak pernah mengunduh halaman HTML berat: ${url}`);
  };

  const allowedPublic = await isCrawlAllowed("https://anyer.aston-test.example/", {
    fetchImpl: fakeFetch,
    bypassCache: true,
  });
  assert.equal(allowedPublic, true);
  assert.deepEqual(requestedUrls, [
    "https://anyer.aston-test.example/robots.txt",
    "https://www.aston-test.example/robots.txt",
  ]);

  const disallowedPrivate = await isCrawlAllowed("https://anyer.aston-test.example/private/secret", {
    fetchImpl: fakeFetch,
    bypassCache: true,
  });
  assert.equal(disallowedPrivate, false, "aturan Disallow dari robots.txt host tujuan tetap wajib dipatuhi");

  // Pengalihan same-origin dari /robots.txt ke beranda HTML (/) berhenti tanpa mengunduh beranda.
  const sameOriginUrls: string[] = [];
  const sameOriginAllowed = await isCrawlAllowed("https://same-redir.example/rooms", {
    bypassCache: true,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      sameOriginUrls.push(url);
      if (url === "https://same-redir.example/robots.txt") {
        return new Response("", { status: 302, headers: { location: "/" } });
      }
      throw new Error(`Tidak boleh mengunduh beranda HTML saat robots.txt mengalihkan ke /: ${url}`);
    },
  });
  assert.equal(sameOriginAllowed, true);
  assert.deepEqual(sameOriginUrls, ["https://same-redir.example/robots.txt"]);
});

test("market-analyst: parseAnalystJson menangani prolog berisi '{...}' sebelum blok ```json dan karakter kontrol mentah", () => {
  const withPreambleBraces = `Analisis untuk {outlet resort}:
\`\`\`json
{
  "headToHeadNarrative": {
    "summary": "Ringkasan\fbersih\tdengan\nbaris baru.",
    "teramati": ["Fakta satu yang sah.", "Fakta dua yang sah.",]
  },
  "periodRecommendations": [],
  "slideTranscripts": []
}
\`\`\``;
  const parsed = parseAnalystJson(withPreambleBraces);
  assert.match(parsed.headToHeadNarrative?.summary ?? "", /Ringkasan/);
  assert.equal(parsed.headToHeadNarrative?.teramati?.length, 2);
});

test("refresh-room-types & refresh-competitor-menus: satu sub-tautan rusak (404/timeout) tidak menggugurkan beranda yang sudah terbaca, dan discoverRoomLinks menerima saudara /overview -> /rooms", async () => {
  // 1. Subhalaman generik (/anyer-resort/overview) tetap menemukan /anyer-resort/rooms
  const overviewLinks = discoverRoomLinks(
    "https://group-resort.example/anyer-resort/overview",
    `<a href="/anyer-resort/rooms">Rooms</a><a href="/bali-resort/rooms">Bali Rooms</a>`,
    3,
  );
  assert.deepEqual(overviewLinks, ["https://group-resort.example/anyer-resort/rooms"]);

  // 2. Sub-tautan kamar 404 tidak menggugurkan seluruh properti bila beranda punya tipe kamar valid
  const fakeRoomDb = {
    source: { upsert: async () => ({ id: "s1" }) },
    scrapeRun: { create: async () => ({ id: "r1" }), update: async () => ({}) },
    scrapeError: { create: async () => ({}) },
    competitor: {
      findMany: async () => [
        {
          id: "c1",
          name: "Resort Sublink Rusak",
          placeId: "resort_sublink",
          category: "resort",
          websiteUrl: "https://resort-sublink.example/",
        },
      ],
    },
    competitorFact: {
      findMany: async () => [],
      findUnique: async () => null,
      updateMany: async () => ({ count: 1 }),
      create: async () => ({}),
    },
    competitorPriceSnapshot: { findMany: async () => [] },
  };
  const roomRes = await refreshDynamicRoomTypes({
    force: true,
    recordRun: false,
    client: fakeRoomDb as never,
    checkRobots: async () => true,
    fetchPage: async (url) => {
      if (url.endsWith("/rooms-broken")) throw new Error("HTTP 404 saat membuka /rooms-broken");
      return {
        url: "https://resort-sublink.example/",
        html: `<html><body><a href="/rooms-broken">Rooms</a><p>Deluxe Ocean Room luas 42 m² dilengkapi balkon pribadi, Wi-Fi berkecepatan tinggi, pembuat kopi, dan sarapan untuk 2 orang di tepi pantai Anyer dengan pemandangan Selat Sunda.</p></body></html>`,
      };
    },
    generate: async () =>
      JSON.stringify({
        roomTypes: [
          {
            name: "Deluxe Ocean Room",
            category: "standard",
            bedrooms: 1,
            areaSqm: 42,
            areaLabel: "42 m²",
            smartTv: null,
            bathtub: null,
            highlights: ["Balkon pribadi"],
            weekdayPrice: null,
            weekendPrice: null,
            quote: "Deluxe Ocean Room luas 42 m² dilengkapi balkon pribadi",
          },
        ],
      }),
  });
  assert.equal(roomRes.failures.length, 0, `sub-tautan 404 tidak boleh menggugurkan properti: ${roomRes.failures.join("; ")}`);
  assert.equal(roomRes.updated, 1);

  // 3. Sub-tautan menu 404 tidak menggugurkan outlet saat beranda berhasil dibaca
  const fakeMenuDb = {
    source: { upsert: async () => ({ id: "s1" }) },
    scrapeRun: { create: async () => ({ id: "r1" }), update: async () => ({}) },
    scrapeError: { create: async () => ({}) },
    competitor: {
      findMany: async () => [
        {
          id: "m1",
          name: "Resto Sublink Rusak",
          placeId: "m1",
          category: "resto",
          websiteUrl: "https://resto-sublink.example/",
          parent: null,
        },
      ],
    },
    competitorFact: {
      findMany: async () => [],
      findUnique: async () => null,
      updateMany: async () => ({ count: 1 }),
      create: async () => ({}),
    },
  };
  const menuRes = await refreshDynamicCompetitorMenus({
    force: true,
    recordRun: false,
    client: fakeMenuDb as never,
    checkRobots: async () => true,
    fetchPage: async (url) => {
      if (url.endsWith("/menu-broken")) throw new Error("HTTP 404 saat membuka /menu-broken");
      return {
        url: "https://resto-sublink.example/",
        html: `<html><body><a href="/menu-broken">Menu</a><h1>Resto Sublink</h1><p>Ikan Bakar Anyer Rp 125.000 per porsi disajikan dengan sambal dabu-dabu segar.</p></body></html>`,
      };
    },
    generate: async () =>
      JSON.stringify({
        items: [
          {
            name: "Ikan Bakar Anyer",
            price: 125000,
            priceMax: null,
            category: "Makanan",
            unit: "per porsi",
            quote: "Ikan Bakar Anyer Rp 125.000 per porsi",
          },
        ],
      }),
  });
  assert.equal(menuRes.failures.length, 0, `sub-tautan 404 tidak boleh menggugurkan outlet: ${menuRes.failures.join("; ")}`);
  assert.equal(menuRes.updated, 1);
});

test("room-offers & workflow: Sanghyang tetap mendapat sampel pemulihan penuh, windowCtx terisolasi per hotel, dan job room-rates berbatas 90 menit", () => {
  const roomOffersSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/room-offers.ts"), "utf8");
  assert.doesNotMatch(
    roomOffersSrc,
    /if\s*\(\s*consecutiveTimeouts\s*>=\s*3\s*\)\s*break/,
    "stays loop tidak boleh memutus sampel pemulihan Sanghyang (s4..s6) sesudah 3 timeout",
  );
  assert.match(
    roomOffersSrc,
    /for\s*\(\s*const\s+hotelId\s+of\s+hotelIds\s*\)[\s\S]*createBrowserContext\(\)/,
    "windowCtx harus dibuat dan dibersihkan per hotel agar sesi satu hotel tidak meracuni hotel lain",
  );

  const workflowSrc = readFileSync(path.resolve(process.cwd(), ".github/workflows/nightly-market-scrape.yml"), "utf8");
  const roomRatesIdx = workflowSrc.indexOf("room-rates:");
  assert.ok(roomRatesIdx > 0);
  const roomRatesBlock = workflowSrc.slice(roomRatesIdx, roomRatesIdx + 400);
  assert.match(
    roomRatesBlock,
    /timeout-minutes:\s*90\b/,
    "job Tarif per tipe kamar wajib memiliki timeout-minutes: 90 sama seperti job scrape",
  );
});
