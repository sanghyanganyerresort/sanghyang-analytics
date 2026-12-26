import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  applySocialReadOutcome,
  applyWebsiteTypeFailures,
  graphAnalysesOutcome,
} from "./full-refresh";
import {
  competitorMenusRefreshOutcome,
  refreshDynamicCompetitorMenus,
  type RefreshCompetitorMenusDbClient,
} from "./refresh-competitor-menus";
import {
  refreshDynamicRoomTypes,
  roomTypesRefreshOutcome,
  type RefreshRoomTypesDbClient,
} from "./refresh-room-types";
import { skippedOutcome, taggingOutcome, websiteOutcome } from "./refresh-outcome";
import { tagResortReviews } from "./review-outlet-tagger";
import { scrapeWebsitePromos } from "./website-promos";

const AI_MODEL_LEAK = /\b(gemini|flash[- ]?lite|claude|openai|chatgpt|gpt-?\d|llm)\b/i;
const REAL_403_FREE_TIER = Object.assign(
  new Error(
    "403 The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing at https://aistudio.google.com/billing.",
  ),
  { status: 403, statusCode: 403 },
);
const REAL_429_DAILY = Object.assign(
  new Error("429 Quota exceeded for metric GenerateRequestsPerDay"),
  { status: 429, statusCode: 429 },
);
const BREAKER_MSG =
  "Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).";

describe("graphAnalysesOutcome: isolasi blokir AI vs kegagalan nyata", () => {
  it("mengembalikan 'sebagian' ketika seluruh outlet deterministik semata-mata karena blokir AI 403 dan Audit Promo Outlet tersedia", () => {
    const out = graphAnalysesOutcome([
      {
        outletKey: "resort",
        origin: "deterministic",
        fingerprint: "fp-1",
        failure: `model tidak dapat dipanggil: ${BREAKER_MSG}`,
        promoImpactCount: 10,
      },
      {
        outletKey: "sunset-grill",
        origin: "deterministic",
        fingerprint: "fp-2",
        failure: `model tidak dapat dipanggil: ${BREAKER_MSG}`,
        promoImpactCount: 7,
      },
    ]);
    expect(out.status).toBe("sebagian");
    expect(out.detail).toMatch(/17 sinyal dampak promo\/event/i);
    expect(out.detail).not.toMatch(AI_MODEL_LEAK);
    expect(out.issue).toBeTruthy();
    expect(out.issue).not.toMatch(AI_MODEL_LEAK);
  });

  it("mengembalikan 'dilewati' ketika seluruh outlet deterministik semata-mata karena kuota harian AI dan promoImpactCount=0", () => {
    const out = graphAnalysesOutcome([
      {
        outletKey: "dspa",
        origin: "deterministic",
        fingerprint: "fp-3",
        failure: "model tidak dapat dipanggil: Jatah harian AI sudah habis. Coba lagi besok siang.",
        promoImpactCount: 0,
      },
    ]);
    expect(out.status).toBe("dilewati");
    expect(out.detail).not.toMatch(AI_MODEL_LEAK);
    expect(out.issue).toBeTruthy();
  });

  it("tetap mengembalikan 'gagal' bila kegagalan disebabkan galat simpan DB, JSON rusak, atau failure null (Zero Fallback)", () => {
    expect(
      graphAnalysesOutcome([
        {
          outletKey: "dspa",
          origin: "deterministic",
          fingerprint: "fp-db",
          failure: "hasil model gagal disimpan: invalid byte sequence for encoding UTF8: 0x00",
          promoImpactCount: 5,
        },
      ]).status,
    ).toBe("gagal");

    expect(
      graphAnalysesOutcome([
        {
          outletKey: "dspa",
          origin: "deterministic",
          fingerprint: "fp-json",
          failure: "jawaban model bukan JSON yang terbaca: Unexpected token",
          promoImpactCount: 5,
        },
      ]).status,
    ).toBe("gagal");

    expect(
      graphAnalysesOutcome([
        {
          outletKey: "dbar",
          origin: "deterministic",
          fingerprint: "fp-null",
          failure: null,
          promoImpactCount: 0,
        },
      ]).status,
    ).toBe("gagal");

    // Campuran: 1 outlet kena AI block, 1 outlet gagal simpan DB -> wajib tetap gagal!
    expect(
      graphAnalysesOutcome([
        {
          outletKey: "resort",
          origin: "deterministic",
          fingerprint: "fp-1",
          failure: `model tidak dapat dipanggil: ${BREAKER_MSG}`,
          promoImpactCount: 10,
        },
        {
          outletKey: "dspa",
          origin: "deterministic",
          fingerprint: "fp-2",
          failure: "hasil model gagal disimpan: connection refused",
          promoImpactCount: 2,
        },
      ]).status,
    ).toBe("gagal");
  });
});

describe("scrapeWebsitePromos: aiBlockedReason & nonAiFailures", () => {
  it("tidak meluncurkan browser dan mengisi aiBlockedReason saat circuit breaker sudah terbuka sebelum mulai", async () => {
    let browserLaunched = false;
    const res = await scrapeWebsitePromos({
      getSites: async () => [
        { id: "c1", name: "Mambruk", websiteUrl: "https://mambruk.example.test/" },
        { id: "c2", name: "Aston", websiteUrl: "https://aston.example.test/" },
      ],
      getCircuitBreakerReason: () => BREAKER_MSG,
      launchBrowser: async () => {
        browserLaunched = true;
        throw new Error("tidak boleh meluncurkan browser saat AI circuit breaker terbuka");
      },
    });
    expect(browserLaunched).toBe(false);
    expect(res.sites).toBe(2);
    expect(res.aiBlockedReason).toBe(BREAKER_MSG);
    expect(res.nonAiFailures).toBe(0);
    expect(res.failures).toHaveLength(2);

    const outcomeWithOwn = websiteOutcome({
      sites: res.sites,
      saved: 1,
      siteFailures: res.failures,
      ownFailure: null,
      aiBlockedReason: res.aiBlockedReason,
      nonAiSiteFailures: res.nonAiFailures,
      ownOffersChecked: true,
    });
    expect(outcomeWithOwn.status).toBe("sebagian");
  });

  it("menandai aiBlockedReason saat galat AI 403 di situs pertama dan tidak membedah situs berikutnya", async () => {
    let readCalls = 0;
    const res = await scrapeWebsitePromos({
      getSites: async () => [
        { id: "c1", name: "Hotel Satu", websiteUrl: "https://hotel1.example.test/" },
        { id: "c2", name: "Hotel Dua", websiteUrl: "https://hotel2.example.test/" },
      ],
      getCircuitBreakerReason: () => null,
      launchBrowser: async () => ({
        newPage: async () => ({ setUserAgent: async () => undefined, close: async () => undefined }),
        close: async () => undefined,
      }),
      isCrawlAllowed: async () => true,
      readOfficialPage: async (_page, url) => {
        readCalls += 1;
        return { url, text: "Promo akhir pekan spesial Rp 1.200.000", links: [] };
      },
      dbClient: {
        competitorPromotion: {
          findMany: async () => [],
          create: async () => {
            throw new Error("create tidak boleh dipanggil saat AI 403");
          },
          updateMany: async () => ({ count: 1 }),
        },
      },
      generate: async () => {
        throw REAL_403_FREE_TIER;
      },
    });
    expect(readCalls).toBe(1);
    expect(res.aiBlockedReason).toBeTruthy();
    expect(res.aiBlockedReason).not.toMatch(AI_MODEL_LEAK);
    expect(res.nonAiFailures).toBe(0);
    expect(res.failures).toHaveLength(2);
  });

  it("HTTP 403 situs pihak ketiga tidak mengisi aiBlockedReason dan tetap dihitung nonAiFailures", async () => {
    const res = await scrapeWebsitePromos({
      getSites: async () => [
        { id: "c1", name: "Aston", websiteUrl: "https://aston.example.test/" },
      ],
      getCircuitBreakerReason: () => null,
      launchBrowser: async () => ({
        newPage: async () => ({ setUserAgent: async () => undefined, close: async () => undefined }),
        close: async () => undefined,
      }),
      isCrawlAllowed: async () => true,
      readOfficialPage: async () => {
        throw new Error("HTTP 403 Forbidden from website WAF");
      },
    });
    expect(res.aiBlockedReason).toBeNull();
    expect(res.nonAiFailures).toBe(1);
    const outcome = websiteOutcome({
      sites: res.sites,
      saved: 0,
      siteFailures: res.failures,
      ownFailure: null,
      aiBlockedReason: res.aiBlockedReason,
      nonAiSiteFailures: res.nonAiFailures,
      ownOffersChecked: true,
    });
    expect(outcome.status).toBe("gagal");
  });
});

describe("tagResortReviews: cek circuit breaker sebelum loop & aiBlockedReason", () => {
  const sampleRows = [
    { id: "rev-1", text: "Spa enak sekali dan staf ramah", themes: [], version: 1 },
    { id: "rev-2", text: "Sunset Grill makanannya segar", themes: [], version: 1 },
  ];

  it("berhenti sebelum loop tanpa memanggil AI ketika getAiCircuitBreakerReason sudah aktif", async () => {
    let aiCalls = 0;
    const res = await tagResortReviews(200, 24, {
      dbClient: {
        competitorReview: {
          findMany: async () => sampleRows,
          updateMany: async () => ({ count: 1 }),
        },
      },
      getCircuitBreakerReason: () => BREAKER_MSG,
      generate: async () => {
        aiCalls += 1;
        return { text: '{"reviews":[]}' };
      },
    });
    expect(aiCalls).toBe(0);
    expect(res.attempted).toBe(2);
    expect(res.checked).toBe(0);
    expect(res.aiBlockedReason).toBe(BREAKER_MSG);
    expect(res.nonAiFailures).toBe(0);

    const outcome = taggingOutcome(res);
    expect(outcome.status).toBe("dilewati");
    expect(outcome.detail).not.toMatch(AI_MODEL_LEAK);
  });

  it("menangkap 429 kuota harian di batch pertama, menghentikan loop, dan menghasilkan status 'dilewati'", async () => {
    let aiCalls = 0;
    const manyRows = Array.from({ length: 25 }, (_, i) => ({
      id: `rev-${i}`,
      text: `Ulasan tamu ke-${i}`,
      themes: [],
      version: 1,
    }));
    const res = await tagResortReviews(200, 24, {
      dbClient: {
        competitorReview: {
          findMany: async () => manyRows,
          updateMany: async () => ({ count: 1 }),
        },
      },
      getCircuitBreakerReason: () => null,
      generate: async () => {
        aiCalls += 1;
        throw REAL_429_DAILY;
      },
    });
    expect(aiCalls).toBe(1);
    expect(res.aiBlockedReason).toMatch(/Jatah harian/i);
    expect(res.nonAiFailures).toBe(0);
    expect(taggingOutcome(res).status).toBe("dilewati");
  });

  it("galat non-AI (jawaban rusak atau DB error) tidak mengisi aiBlockedReason dan menghasilkan 'gagal'", async () => {
    const res = await tagResortReviews(200, 24, {
      dbClient: {
        competitorReview: {
          findMany: async () => sampleRows,
          updateMany: async () => ({ count: 1 }),
        },
      },
      getCircuitBreakerReason: () => null,
      generate: async () => ({ text: "bukan json" }),
    });
    expect(res.aiBlockedReason).toBeNull();
    expect(res.nonAiFailures).toBe(1);
    expect(taggingOutcome(res).status).toBe("gagal");
  });
});

describe("refreshDynamicRoomTypes & roomTypesRefreshOutcome: isolasi blokir AI", () => {
  const makeFakeRoomDb = () =>
    ({
      competitor: {
        findMany: async () => [
          { id: "h1", name: "Hotel Satu", placeId: "p1", category: "hotel", websiteUrl: "https://hotel1.example.test/" },
          { id: "h2", name: "Hotel Dua", placeId: "p2", category: "hotel", websiteUrl: "https://hotel2.example.test/" },
        ],
      },
      competitorFact: {
        findMany: async () => [],
        findUnique: async () => null,
        updateMany: async () => ({ count: 1 }),
        create: async () => ({}),
      },
      competitorPriceSnapshot: { findMany: async () => [] },
    }) as unknown as RefreshRoomTypesDbClient;

  it("langsung berhenti sebelum fetch ketika aiBlockedReason aktif sejak awal dan outcome berstatus 'dilewati'", async () => {
    let fetchCalls = 0;
    const res = await refreshDynamicRoomTypes({
      client: makeFakeRoomDb(),
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => BREAKER_MSG,
      fetchPage: async () => {
        fetchCalls += 1;
        throw new Error("tidak boleh fetch saat AI circuit breaker terbuka");
      },
    });
    expect(fetchCalls).toBe(0);
    expect(res.aiBlockedReason).toBe(BREAKER_MSG);
    expect(res.nonAiFailures).toBe(0);
    const outcome = roomTypesRefreshOutcome(res);
    expect(outcome.status).toBe("dilewati");
    expect(outcome.detail).not.toMatch(AI_MODEL_LEAK);
    expect(outcome.issue).toBeTruthy();
  });

  it("menghentikan loop lebih awal saat 403 AI pada properti #1 dan tetap 'gagal' bila properti #1 gagal non-AI lalu #2 kena 403 AI", async () => {
    let fetchCalls = 0;
    const aiOnly = await refreshDynamicRoomTypes({
      client: makeFakeRoomDb(),
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => null,
      checkRobots: async () => true,
      fetchPage: async (url) => {
        fetchCalls += 1;
        return {
          url,
          html: "<html><body><h1>Rooms</h1><p>Deluxe Ocean Room 40 m2 with king bed, balcony, coffee maker, air conditioning, bathtub, and breakfast for two guests every morning in Anyer resort.</p></body></html>",
        };
      },
      generate: async () => {
        throw REAL_403_FREE_TIER;
      },
    });
    expect(fetchCalls).toBe(1);
    expect(aiOnly.aiBlockedReason).toBeTruthy();
    expect(aiOnly.nonAiFailures).toBe(0);
    expect(roomTypesRefreshOutcome(aiOnly).status).toBe("dilewati");

    // Campuran non-AI + AI block -> WAJIB tetap gagal (Zero Fallback)
    const mixed = await refreshDynamicRoomTypes({
      client: makeFakeRoomDb(),
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => null,
      checkRobots: async (url) => !url.includes("hotel1"),
      fetchPage: async (url) => ({
        url,
        html: "<html><body><h1>Rooms</h1><p>Deluxe Ocean Room 40 m2 with king bed, balcony, coffee maker, air conditioning, bathtub, and breakfast for two guests every morning in Anyer resort.</p></body></html>",
      }),
      generate: async () => {
        throw REAL_403_FREE_TIER;
      },
    });
    expect(mixed.nonAiFailures).toBe(1);
    expect(mixed.aiBlockedReason).toBeTruthy();
    expect(roomTypesRefreshOutcome(mixed).status).toBe("gagal");
  });
});

describe("refreshDynamicCompetitorMenus & competitorMenusRefreshOutcome: isolasi blokir AI", () => {
  it("mengembalikan 'dilewati' bila seluruh venue butuh AI dan gagal semata-mata karena aiBlockedReason, serta 'sebagian' bila venue iSeller non-AI tersimpan", async () => {
    const aiOnlyDb = {
      competitor: {
        findMany: async () => [
          { id: "v1", name: "Resto AI Satu", placeId: "pv1", category: "resto", websiteUrl: "https://resto1.example.test/", parent: null },
        ],
      },
      competitorFact: {
        findMany: async () => [],
        findUnique: async () => null,
        updateMany: async () => ({ count: 1 }),
        create: async () => ({}),
      },
    } as unknown as RefreshCompetitorMenusDbClient;

    let aiCalls = 0;
    const aiOnly = await refreshDynamicCompetitorMenus({
      client: aiOnlyDb,
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => BREAKER_MSG,
      checkRobots: async () => true,
      fetchPage: async (url) => ({
        url,
        html: "<html><body><a href='/menu'>Menu</a><p>Ikan Bakar Anyer Rp 165.000 per porsi disajikan hangat.</p></body></html>",
      }),
      generate: async () => {
        aiCalls += 1;
        return '{"items":[]}';
      },
    });
    expect(aiCalls).toBe(0);
    expect(aiOnly.aiBlockedReason).toBe(BREAKER_MSG);
    expect(aiOnly.aiFailures).toBe(1);
    expect(aiOnly.nonAiFailures).toBe(0);
    const aiOnlyOutcome = competitorMenusRefreshOutcome(aiOnly);
    expect(aiOnlyOutcome.status).toBe("dilewati");
    expect(aiOnlyOutcome.detail).not.toMatch(AI_MODEL_LEAK);

    // Venue iSeller non-AI tetap tersimpan saat AI circuit breaker terbuka -> status 'sebagian'
    const mixedDb = {
      competitor: {
        findMany: async () => [
          { id: "v1", name: "Resto AI Satu", placeId: "pv1", category: "resto", websiteUrl: "https://resto1.example.test/", parent: null },
          { id: "v2", name: "Toko iSeller", placeId: "pv2", category: "resto", websiteUrl: "https://toko.iseller.example.test/", parent: null },
        ],
      },
      competitorFact: {
        findMany: async () => [],
        findUnique: async () => null,
        updateMany: async () => ({ count: 1 }),
        create: async () => ({}),
      },
    } as unknown as RefreshCompetitorMenusDbClient;

    const withIseller = await refreshDynamicCompetitorMenus({
      client: mixedDb,
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => BREAKER_MSG,
      checkRobots: async () => true,
      fetchPage: async (url) => {
        if (url.includes("iseller")) {
          return {
            url,
            html: '<html><body><script>var cfg={"endpoint":"/services/Liquid/Collections","outlet_id":"11111111-1111-1111-1111-111111111111"};</script></body></html>',
          };
        }
        return {
          url,
          html: "<html><body><p>Ikan Bakar Anyer Rp 165.000 per porsi.</p></body></html>",
        };
      },
      fetchPostJson: async (url) =>
        url.endsWith("/services/Liquid/Collections")
          ? { IsSuccess: true, Data: [{ id: "c1", title: "Menu", all_product_count: 1 }] }
          : { IsSuccess: true, Data: [{ title: "Udang Bakar", price: 120000, available: true }] },
      generate: async () => {
        throw new Error("AI tidak boleh dipanggil ketika circuit breaker terbuka");
      },
    });
    expect(withIseller.updated).toBe(1);
    expect(withIseller.aiFailures).toBe(1);
    expect(withIseller.nonAiFailures).toBe(0);
    expect(competitorMenusRefreshOutcome(withIseller).status).toBe("sebagian");

    // Semua venue gagal non-AI -> WAJIB tetap 'gagal'
    const nonAiFail = await refreshDynamicCompetitorMenus({
      client: aiOnlyDb,
      force: true,
      recordRun: false,
      getCircuitBreakerReason: () => null,
      checkRobots: async () => true,
      fetchPage: async () => {
        throw new Error("HTTP 500 saat membuka situs");
      },
      generate: async () => '{"items":[]}',
    });
    expect(nonAiFail.nonAiFailures).toBe(1);
    expect(nonAiFail.aiBlockedReason).toBeNull();
    expect(competitorMenusRefreshOutcome(nonAiFail).status).toBe("gagal");
  });
});

describe("applySocialReadOutcome & applyWebsiteTypeFailures: menjaga 'dilewati' tidak berubah menjadi 'gagal' saat AI terblokir", () => {
  it("applySocialReadOutcome mempertahankan 'dilewati' saat readFailures hanya blokir AI, tetapi tetap 'gagal' pada galat non-AI", () => {
    const baseSkipped = skippedOutcome("Instagram belum tersambung lewat akses resmi, jadi langkah ini dilewati.");
    const aiBlocked = applySocialReadOutcome(baseSkipped, {
      checked: 0,
      promos: 0,
      notPromos: 0,
      failures: [`Hotel A: ${BREAKER_MSG}`],
    });
    expect(aiBlocked.status).toBe("dilewati");
    expect(aiBlocked.detail).not.toMatch(AI_MODEL_LEAK);

    const nonAi = applySocialReadOutcome(baseSkipped, {
      checked: 0,
      promos: 0,
      notPromos: 0,
      failures: ["Hotel A: OCC conflict"],
    });
    expect(nonAi.status).toBe("gagal");
  });

  it("applyWebsiteTypeFailures mempertahankan 'dilewati' saat typeFailures hanya blokir AI, tetapi tetap 'gagal' bila typesError atau non-AI terjadi", () => {
    const baseSkipped = skippedOutcome("Pembacaan 6 situs kompetitor ditunda karena batas kuota atau paket layanan ekstraksi otomatis.");
    const aiBlocked = applyWebsiteTypeFailures(baseSkipped, [`kategori promosi: ${BREAKER_MSG}`], null);
    expect(aiBlocked.status).toBe("dilewati");
    expect(aiBlocked.detail).not.toMatch(AI_MODEL_LEAK);

    const crashed = applyWebsiteTypeFailures(baseSkipped, ["DB connection lost"], "DB connection lost");
    expect(crashed.status).toBe("gagal");

    const occFail = applyWebsiteTypeFailures(baseSkipped, ['Hotel A: konflik versi saat menandai kategori "Promo"'], null);
    expect(occFail.status).toBe("gagal");
  });
});
