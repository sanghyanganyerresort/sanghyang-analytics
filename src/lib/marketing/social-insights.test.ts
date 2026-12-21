import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

import { READ_ONLY_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { ProductionWriteBlockedError } from "@/lib/db";
import { assembleGraph } from "@/lib/knowledge-graph/assemble";
import { evaluateSocialPromoPost } from "@/lib/market/marketing-sosmed";
import type { SocialFeedPost } from "@/lib/market/social-feed";
import type { SnSocialPost } from "@/lib/marketing/market-intelligence-types";
import {
  aggregateInstagramDemographics,
  analyzeAccountPreferences,
  analyzePostComments,
  classifyCommentReason,
  classifyPostTopics,
  isQuestionComment,
  mergeTikTokStudioExport,
  parseTikTokStudioCsv,
  parseTikTokStudioSheets,
  parseWatchDurationSeconds,
  type RawSocialCommentInput,
  type TikTokStudioExportData,
} from "@/lib/marketing/social-insights";
import {
  buildPostEnrichments,
  isValidIsoDay,
  loadSocialPostDetail,
  loadStoredCommentsForPost,
  saveTikTokStudioExport,
  SocialPostMediaNotAllowedError,
  TikTokStudioVersionConflictError,
} from "@/lib/marketing/social-insights-server";
import { createSocialInsightsHandlers } from "@/app/api/marketing-sosmed/insights/route";
import { createPostDetailHandlers } from "@/app/api/marketing-sosmed/post-detail/route";
import { createTikTokStudioHandlers } from "@/app/api/marketing-sosmed/tiktok-studio/route";

function makePost(overrides: Partial<SnSocialPost> = {}): SnSocialPost {
  const base = {
    outletKey: "sunset-grill" as const,
    platform: "instagram" as const,
    postType: "reels" as const,
    postedAt: "2026-12-18",
    postUrl: "https://www.instagram.com/sunsetgrillsanghyang/reel/TestCode001/",
    caption: "Nikmati sore memancing dan makan seafood tepi pantai Sunset Grill!",
    metrics: { views: 2500, likes: 60, comments: 5, shares: 4, inquiriesWa: null },
    account: "sunsetgrillsanghyang",
  };
  const merged = { ...base, ...overrides };
  return {
    id: overrides.id ?? merged.postUrl,
    ...merged,
    sources: overrides.sources ?? ["meta"],
    audit: overrides.audit ?? evaluateSocialPromoPost(merged),
  };
}

describe("Klasifikasi komentar, deteksi pertanyaan, dan status balasan admin", () => {
  it("mengenali pertanyaan bahasa sehari-hari Indonesia dan membedakannya dari pujian", () => {
    expect(isQuestionComment("coba spil lokasinya pas mancing nya min")).toBe(true);
    expect(isQuestionComment("Rata-rata Ikan pa bang?")).toBe(true);
    expect(isQuestionComment("200 buat 1 orang ? Kalo ajak temen yang ga mancing cuma nonton bisa kah ?")).toBe(true);
    expect(isQuestionComment("harga paket dinner brp kak")).toBe(true);
    expect(isQuestionComment("jam buka sampai jam berapa")).toBe(true);
    expect(isQuestionComment("depostinya dibalikin apa gmna min")).toBe(true);
    expect(isQuestionComment("Kebetulan saya mau ke carita. Jauh ga bang")).toBe(true);
    expect(isQuestionComment("Keren banget sunsetnya 🔥")).toBe(false);
    expect(isQuestionComment("@budi yuk gas kesini")).toBe(false);
    expect(isQuestionComment("a")).toBe(false);
  });

  it("mengelompokkan alasan utama komentar secara deterministik", () => {
    expect(classifyCommentReason("200 buat 1 orang ? Kalo ajak temen yang ga mancing cuma nonton bisa kah ?")).toBe("tanya_harga");
    expect(classifyCommentReason("depostinya dibalikin apa gmna min")).toBe("tanya_harga");
    expect(classifyCommentReason("coba spil lokasinya pas mancing nya min")).toBe("tanya_lokasi");
    expect(classifyCommentReason("Brp km dari Cinde wulung?")).toBe("tanya_lokasi");
    expect(classifyCommentReason("Kebetulan saya mau ke carita. Jauh ga bang")).toBe("tanya_lokasi");
    expect(classifyCommentReason("jam buka sampai jam berapa")).toBe("tanya_reservasi");
    expect(classifyCommentReason("Cara reservasi lewat WA gimana kak?")).toBe("tanya_reservasi");
    expect(classifyCommentReason("Rata-rata Ikan pa bang?")).toBe("tanya_fasilitas");
    expect(classifyCommentReason("Keren banget pemandangannya, mau dong kesini!")).toBe("pujian_minat");
    expect(classifyCommentReason("menarik ni🤔")).toBe("pujian_minat");
    expect(classifyCommentReason("@andi @rara yuk gas kesini")).toBe("tag_ajakan");
    expect(classifyCommentReason("Pelayanan agak lambat pas weekend")).toBe("keluhan_masukan");
  });

  it("analyzePostComments mendeteksi balasan admin, menandai pertanyaan belum dibalas, dan merangkum alasan ramai komentar", () => {
    const raw: RawSocialCommentInput[] = [
      {
        id: "meta:1",
        source: "meta",
        text: "coba spil lokasinya pas mancing nya min",
        timestamp: "2026-12-18T16:56:37+0000",
        username: "pangzzyyy",
        replies: [],
      },
      {
        id: "meta:2",
        source: "meta",
        text: "Rata-rata Ikan pa bang?",
        timestamp: "2026-12-18T04:46:37+0000",
        username: "imam.a2",
        replies: [
          {
            id: "meta:r1",
            text: "@imam.a2 macem macem bang",
            timestamp: "2026-12-18T10:01:51+0000",
            username: "sunsetgrillsanghyang",
          },
        ],
      },
      {
        id: "meta:3",
        source: "meta",
        text: "200 buat 1 orang ? Kalo ajak temen yang ga mancing cuma nonton bisa kah ?",
        timestamp: "2026-12-18T04:13:32+0000",
        username: "kevndkprtm_",
        replies: [
          {
            id: "meta:r2",
            text: "Bisa kak, yang tidak memancing tetap bisa pesan makanan biasa.",
            timestamp: "2026-12-18T05:00:00+0000",
            username: "sunsetgrillsanghyang",
          },
        ],
      },
      {
        id: "meta:4",
        source: "meta",
        text: "Keren banget spot sunsetnya!",
        timestamp: "2026-12-18T03:00:00+0000",
        username: "tamu_senang",
        replies: [],
      },
    ];

    const res = analyzePostComments(raw, { accountAvgComments: 1.5, totalReportedComments: 4 });
    expect(res.totalComments).toBe(4);
    expect(res.questionCount).toBe(3);
    expect(res.repliedByAdminCount).toBe(2);
    expect(res.unrepliedQuestionCount).toBe(1);
    expect(res.replyStatusVerified).toBe(true);
    // Pertanyaan belum dibalas wajib berada di urutan paling atas
    expect(res.comments[0].username).toBe("pangzzyyy");
    expect(res.comments[0].needsAdminReply).toBe(true);
    expect(res.comments.find((c) => c.username === "imam.a2")?.repliedByAdmin).toBe(true);
    expect(res.comments.find((c) => c.username === "imam.a2")?.replies[0].isAdmin).toBe(true);
    expect(res.whyManyComments.join(" ")).toContain("3 dari 4 komentar (75%) berupa pertanyaan");
    expect(res.whyManyComments.join(" ")).toContain("1 pertanyaan belum dibalas");
    expect(res.whyManyComments.join(" ")).toContain("lebih ramai dari rata-rata akun");
  });

  it("menangani komentar sumber ekstensi tanpa status balasan palsu (repliedByAdmin = null) dan postingan tanpa komentar", () => {
    const extRes = analyzePostComments([
      {
        id: "db:1",
        source: "extension",
        text: "Harga paketnya berapa min?",
        timestamp: "2026-12-10T08:00:00.000Z",
        username: null,
      },
    ]);
    expect(extRes.replyStatusVerified).toBe(false);
    expect(extRes.unrepliedQuestionCount).toBe(0);
    expect(extRes.comments[0].isQuestion).toBe(true);
    expect(extRes.comments[0].repliedByAdmin).toBeNull();
    expect(extRes.whyManyComments.join(" ")).toContain("sinkronisasi ekstensi");

    const empty = analyzePostComments([], { totalReportedComments: 0 });
    expect(empty.totalComments).toBe(0);
    expect(empty.whyManyComments[0]).toContain("Belum ada komentar");

    const unreported = analyzePostComments([], { totalReportedComments: 5 });
    expect(unreported.whyManyComments[0]).toContain("teks komentarnya belum terbaca");
  });
});

describe("Analisa Yang Disukai di Akun Ini (analyzeAccountPreferences)", () => {
  it("mengelompokkan tipe konten, topik, jam aktif WIB dari timestamp nyata, dan pemicu komentar", () => {
    expect(classifyPostTopics("Promo diskon seafood bakar tepi pantai")).toEqual([
      "Aktivitas Pantai & Memancing",
      "Kuliner & Seafood",
    ]);
    expect(classifyPostTopics("")).toEqual(["Suasana & Momen Tamu"]);

    const posts: SnSocialPost[] = [
      makePost({
        id: "p1",
        postType: "reels",
        publishedAt: "2026-12-18T10:00:00.000Z", // 17:00 WIB (Sore, Jumat)
        caption: "Mancing sambil sunset dan seafood bakar di Sunset Grill",
        metrics: { views: 8000, likes: 180, comments: 20, shares: 15, inquiriesWa: null },
      }),
      makePost({
        id: "p2",
        postType: "reels",
        publishedAt: "2026-12-19T09:30:00.000Z", // 16:30 WIB (Sore, Sabtu)
        caption: "Seafood segar tepi dermaga sore ini",
        metrics: { views: 6000, likes: 150, comments: 14, shares: 10, inquiriesWa: null },
      }),
      makePost({
        id: "p3",
        postType: "feed",
        publishedAt: "2026-12-17T03:00:00.000Z", // 10:00 WIB (Pagi, Kamis)
        caption: "Promo diskon kamar keluarga akhir pekan",
        metrics: { views: 1200, likes: 25, comments: 2, shares: 1, inquiriesWa: null },
      }),
    ];

    const summary = analyzeAccountPreferences({
      posts,
      scopeLabel: "Sunset Grill · periode terpilih",
      observedComments: [
        { id: "c1", source: "meta", text: "Berapa harganya kak?", timestamp: null, username: "a" },
        { id: "c2", source: "meta", text: "Spill harga paket mancing min", timestamp: null, username: "b" },
        { id: "c3", source: "meta", text: "Lokasi tepatnya dimana?", timestamp: null, username: "c" },
      ],
    });

    expect(summary.basedOnPostsCount).toBe(3);
    expect(summary.bestFormat?.label).toBe("Reels (Video Pendek IG)");
    expect(summary.topTopics[0].label).toBe("Kuliner & Seafood");
    expect(summary.bestTimeSlot?.slotLabel).toBe("Sore (15.00–18.00 WIB)");
    expect(summary.bestTimeSlot?.postsWithTimeCount).toBe(3);
    expect(summary.topCommentTriggers[0].label).toBe("Tanya harga / paket");
    expect(summary.topCommentTriggers[0].count).toBe(2);
  });

  it("mengembalikan bestTimeSlot = null bila kurang dari 3 postingan punya jam tayang nyata (Zero Mock)", () => {
    const posts = [
      makePost({ id: "p1", publishedAt: null }),
      makePost({ id: "p2", publishedAt: "2026-12-18T10:00:00.000Z" }),
    ];
    const summary = analyzeAccountPreferences({ posts, scopeLabel: "Uji" });
    expect(summary.bestTimeSlot).toBeNull();
    expect(analyzeAccountPreferences({ posts: [], scopeLabel: "Kosong" }).bestFormat).toBeNull();
  });
});

describe("Agregasi Demografi Instagram 3 Audiens & Parser Ekspor TikTok Studio", () => {
  it("menggabungkan demografi 2 akun Instagram tersambung, mengurutkan kota & usia, dan menghitung persen gender", () => {
    const demo = aggregateInstagramDemographics([
      {
        accountId: "1",
        username: "sunsetgrillsanghyang",
        timeframe: "last_30_days",
        followers: {
          audience: "followers",
          cities: [
            { label: "Cilegon, Banten", count: 400 },
            { label: "Jakarta, DKI Jakarta", count: 300 },
          ],
          ageGender: [
            { age: "25-34", gender: "F", count: 300 },
            { age: "25-34", gender: "M", count: 200 },
            { age: "18-24", gender: "F", count: 100 },
          ],
          problem: null,
        },
        reached: { audience: "reached", cities: [], ageGender: [], problem: "Belum cukup data" },
        engaged: { audience: "engaged", cities: [], ageGender: [], problem: null },
      },
      {
        accountId: "2",
        username: "sanghyangresort",
        timeframe: "last_30_days",
        followers: {
          audience: "followers",
          cities: [
            { label: "Jakarta, DKI Jakarta", count: 500 },
            { label: "Serang, Banten", count: 200 },
          ],
          ageGender: [{ age: "35-44", gender: "M", count: 400 }],
          problem: null,
        },
        reached: { audience: "reached", cities: [], ageGender: [], problem: null },
        engaged: { audience: "engaged", cities: [], ageGender: [], problem: null },
      },
    ]);

    expect(demo.followers.hasData).toBe(true);
    expect(demo.followers.cities[0]).toEqual({ label: "Jakarta, DKI Jakarta", count: 800, pct: 57.1 });
    expect(demo.followers.ages.map((a) => a.label)).toEqual(["18-24", "25-34", "35-44"]);
    expect(demo.followers.genders.femalePct).toBe(40);
    expect(demo.followers.genders.malePct).toBe(60);
    expect(demo.reached.hasData).toBe(false);
    expect(demo.reached.problem).toBe("Belum cukup data");
  });

  it("mengurai durasi tonton dan file CSV/Excel ekspor TikTok Studio (Overview + Demographics) serta menolak file asing", () => {
    expect(parseWatchDurationSeconds("12.4s")).toBe(12.4);
    expect(parseWatchDurationSeconds("0:15")).toBe(15);
    expect(parseWatchDurationSeconds("1m 5s")).toBe(65);
    expect(parseWatchDurationSeconds("8,5 detik")).toBe(8.5);
    expect(parseWatchDurationSeconds("-")).toBeNull();

    const csvOverview = [
      "Date,Video views,Profile views,Likes,Comments,Shares,Link clicks,New followers,Unfollows,Followers,Average watch time",
      "2026-12-01,1200,45,80,6,9,4,12,3,1500,11.5s",
      "2026-12-02,1800,60,110,9,11,6,18,5,1513,14.5s",
      "Total,3000,105,190,15,20,10,30,8,1513,13.0s",
    ].join("\n");
    const parsedOverview = parseTikTokStudioCsv(csvOverview);
    expect(parsedOverview.problems).toEqual([]);
    // Baris "Total" wajib dilewati agar angka tidak terhitung 2x, dan kolom kumulatif Followers tidak dijumlah ke netFollowers.
    expect(parsedOverview.rowsRead).toBe(2);
    expect(parsedOverview.overview).toEqual({
      videoViews: 3000,
      profileViews: 105,
      likes: 190,
      comments: 15,
      shares: 20,
      linkClicks: 10,
      newFollowers: 30,
      unfollows: 8,
      netFollowers: 22,
      avgWatchTimeSeconds: 13,
    });
    expect(parsedOverview.periodLabel).toBe("2026-12-01 s.d. 2026-12-02");

    // Tes koma desimal Indonesia ("0,625" -> 62.5%) & header Territory
    const parsedIndo = parseTikTokStudioSheets([
      {
        name: "Gender",
        rows: [
          ["Gender", "Distribution"],
          ["Wanita", "0,625"],
          ["Pria", "0,375"],
        ],
      },
      {
        name: "Territory",
        rows: [
          ["Territory", "Percentage"],
          ["Indonesia", "92%"],
        ],
      },
    ]);
    expect(parsedIndo.demographics.genders.femalePct).toBe(62.5);
    expect(parsedIndo.demographics.cities[0].label).toBe("Indonesia");

    // mergeTikTokStudioExport menggabungkan unggahan Overview + Followers terpisah tanpa saling menimpa
    const firstUpload: TikTokStudioExportData = {
      kind: "tiktok_studio_export",
      version: 1,
      handle: "sanghyangsparesort",
      outletKey: "resort",
      uploadedAt: "2026-12-19T10:00:00.000Z",
      fileName: "overview.csv",
      periodLabel: parsedOverview.periodLabel,
      overview: parsedOverview.overview,
      demographics: parsedOverview.demographics,
    };
    const secondUpload: TikTokStudioExportData = {
      kind: "tiktok_studio_export",
      version: 1,
      handle: "sanghyangsparesort",
      outletKey: "resort",
      uploadedAt: "2026-12-20T10:00:00.000Z",
      fileName: "followers.csv",
      periodLabel: null,
      overview: parsedIndo.overview,
      demographics: parsedIndo.demographics,
    };
    const merged = mergeTikTokStudioExport(firstUpload, secondUpload);
    expect(merged.overview.videoViews).toBe(3000);
    expect(merged.overview.profileViews).toBe(105);
    expect(merged.periodLabel).toBe("2026-12-01 s.d. 2026-12-02");
    expect(merged.demographics.genders.femalePct).toBe(62.5);
    expect(merged.demographics.cities[0].label).toBe("Indonesia");

    const parsedSheets = parseTikTokStudioSheets([
      {
        name: "Gender",
        rows: [
          ["Gender", "Distribution"],
          ["Female", "62.5%"],
          ["Male", "37.5%"],
        ],
      },
      {
        name: "Age",
        rows: [
          ["Usia", "Persentase"],
          ["18-24", "30%"],
          ["25-34", "50%"],
          ["35-44", "20%"],
        ],
      },
      {
        name: "Top Cities",
        rows: [
          ["Top cities", "Percentage"],
          ["Jakarta", "40%"],
          ["Serang", "35%"],
          ["Cilegon", "25%"],
        ],
      },
    ]);
    expect(parsedSheets.problems).toEqual([]);
    expect(parsedSheets.demographics.hasData).toBe(true);
    expect(parsedSheets.demographics.genders.femalePct).toBe(62.5);
    expect(parsedSheets.demographics.cities[0].label).toBe("Jakarta");
    expect(parsedSheets.demographics.ages[1].label).toBe("25-34");

    const garbage = parseTikTokStudioCsv("KolomA,KolomB\nfoo,bar\n");
    expect(garbage.problems.length).toBe(1);
  });
});

describe("API Route Handlers Media Sosial baru (insights, post-detail, tiktok-studio + RBAC)", () => {
  it("GET /api/marketing-sosmed/insights menolak unauth (401) dan meloloskan permintaan sah dengan Cache-Control private", async () => {
    const unauth = createSocialInsightsHandlers(async () => new Response("Silakan login.", { status: 401 }));
    const res401 = await unauth.GET(new NextRequest("http://localhost:3001/api/marketing-sosmed/insights"));
    expect(res401.status).toBe(401);

    const mockLoader = vi.fn(async (outlet, startDate, endDate) => ({
      success: true,
      outlet,
      startDate,
      endDate,
      instagram: {
        connectedAccounts: ["sunsetgrillsanghyang"],
        missingOutletAccounts: [],
        funnel: {
          views: 1000,
          reach: 800,
          profileViews: 90,
          websiteClicks: 15,
          contactButtonTaps: 3,
          contactButtonBreakdown: {},
          accountsEngaged: 120,
          totalInteractions: 140,
          newFollows: 20,
          unfollows: 5,
          netFollows: 15,
          avgWatchTimeSeconds: 6.2,
          reelsWatchSamples: 2,
          windowChunked: false,
        },
        demographics: aggregateInstagramDemographics([]),
        problem: null,
      },
      tiktok: { studioExports: [] },
      websiteJourney: { available: false, data: null, error: null },
      postEnrichments: {},
      preferences: analyzeAccountPreferences({ posts: [], scopeLabel: "Uji" }),
    }));

    const authed = createSocialInsightsHandlers(async () => null, mockLoader);
    const res = await authed.GET(
      new NextRequest(
        "http://localhost:3001/api/marketing-sosmed/insights?outlet=sunset-grill&startDate=2026-12-01&endDate=2026-12-20",
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("private");
    expect(res.headers.get("cache-control")).not.toMatch(/public|s-maxage/i);
    expect(mockLoader).toHaveBeenCalledWith("sunset-grill", "2026-12-01", "2026-12-20");
  });

  it("GET /api/marketing-sosmed/post-detail memvalidasi permalink HTTPS & mediaId numerik (anti-SSRF)", async () => {
    const mockLoader = vi.fn(async () => ({
      success: true,
      postUrl: "https://www.instagram.com/p/Abc12345678/",
      platform: "instagram" as const,
      mediaId: "18117995798153711",
      metrics: {
        views: 13515,
        reach: 9000,
        likes: 80,
        comments: 4,
        saved: 20,
        shares: 10,
        profileVisits: 351,
        bioLinkClicks: 4,
        follows: 23,
        avgWatchTimeSeconds: null,
        profileActivityBreakdown: {},
      },
      insightsProblem: null,
      commentsProblem: null,
      commentAnalysis: analyzePostComments([]),
    }));

    const handlers = createPostDetailHandlers(async () => null, mockLoader);

    const badHost = await handlers.GET(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/post-detail?platform=instagram&postUrl=https://evil.example/p/1"),
    );
    expect(badHost.status).toBe(400);

    const badMediaId = await handlers.GET(
      new NextRequest(
        "http://localhost:3001/api/marketing-sosmed/post-detail?platform=instagram&postUrl=https://www.instagram.com/p/Abc12345678/&mediaId=../../me",
      ),
    );
    expect(badMediaId.status).toBe(400);

    const okRes = await handlers.GET(
      new NextRequest(
        "http://localhost:3001/api/marketing-sosmed/post-detail?platform=instagram&postUrl=https://www.instagram.com/p/Abc12345678/&mediaId=18117995798153711",
      ),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toContain("private");
    expect(mockLoader).toHaveBeenCalledOnce();
  });

  it("POST & DELETE /api/marketing-sosmed/tiktok-studio menolak read-only (403), menolak file buruk (422), dan menyimpan CSV valid + invalidasi cache", async () => {
    // 1. Akun read-only (gm/owner) ditolak 403
    const readOnlyHandlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => new Response(READ_ONLY_FORBIDDEN_MESSAGE, { status: 403 }),
    });
    const roPost = await readOnlyHandlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST" }),
    );
    expect(roPost.status).toBe(403);
    const roDel = await readOnlyHandlers.DELETE(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio?handle=sanghyangsparesort", {
        method: "DELETE",
      }),
    );
    expect(roDel.status).toBe(403);

    // 2. Pengunggah sah: validasi handle, format, isi CSV, lalu simpan + invalidasi cache
    const savedPayloads: TikTokStudioExportData[] = [];
    const deletedHandles: string[] = [];
    let invalidated = 0;

    const handlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => null,
      saveExport: async (data) => {
        savedPayloads.push(data);
      },
      deleteExport: async (handle) => {
        deletedHandles.push(handle);
        return 1;
      },
      invalidateCaches: () => {
        invalidated += 1;
      },
    });

    // Cross-origin ditolak 403
    const crossOrigin = await handlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(crossOrigin.status).toBe(403);

    // Akun bukan resmi Sanghyang ditolak 422
    const badHandleFd = new FormData();
    badHandleFd.set("handle", "akun_orang_lain");
    badHandleFd.set("file", new File(["Date,Video views\n2026-12-01,100\n"], "test.csv", { type: "text/csv" }));
    const badHandleRes = await handlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: badHandleFd }),
    );
    expect(badHandleRes.status).toBe(422);

    // CSV tidak dikenali ditolak 422
    const badCsvFd = new FormData();
    badCsvFd.set("handle", "sanghyangsparesort");
    badCsvFd.set("file", new File(["A,B\n1,2\n"], "random.csv", { type: "text/csv" }));
    const badCsvRes = await handlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: badCsvFd }),
    );
    expect(badCsvRes.status).toBe(422);

    // CSV TikTok Studio sah -> 200, tersimpan, cache terinvalidasi
    const validFd = new FormData();
    validFd.set("handle", "@sunsetgrill.sanghyang");
    validFd.set(
      "file",
      new File(
        ["Date,Video views,Profile views,Average watch time\n2026-12-10,5000,180,14.2s\n"],
        "tiktok-studio-overview.csv",
        { type: "text/csv" },
      ),
    );
    const okPost = await handlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: validFd }),
    );
    expect(okPost.status).toBe(200);
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]).toMatchObject({
      handle: "sunsetgrill.sanghyang",
      outletKey: "sunset-grill",
      overview: { videoViews: 5000, profileViews: 180, avgWatchTimeSeconds: 14.2 },
    });
    expect(invalidated).toBe(1);

    // DELETE menghapus & menginvalidasi cache
    const okDel = await handlers.DELETE(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio?handle=sunsetgrill.sanghyang", {
        method: "DELETE",
      }),
    );
    expect(okDel.status).toBe(200);
    expect(deletedHandles).toEqual(["sunsetgrill.sanghyang"]);
    expect(invalidated).toBe(2);

    // Round-trip biner .xlsx nyata lewat ExcelJS (Date + RichText + multiple sheets)
    const wb = new ExcelJS.Workbook();
    const overviewSheet = wb.addWorksheet("Overview");
    overviewSheet.addRow([{ richText: [{ text: "Date" }] }, "Video views", "Profile views", "Average watch time"]);
    overviewSheet.addRow([new Date("2026-12-15T00:00:00.000Z"), 4200, 140, "10.5s"]);
    overviewSheet.addRow(["Total", 4200, 140, "10.5s"]);
    const demoSheet = wb.addWorksheet("Followers");
    demoSheet.addRow(["Gender", "Distribution"]);
    demoSheet.addRow(["Female", 0.64]);
    demoSheet.addRow(["Male", 0.36]);
    const xlsxBuf = await wb.xlsx.writeBuffer();
    const xlsxFd = new FormData();
    xlsxFd.set("handle", "sanghyangsparesort");
    xlsxFd.set(
      "file",
      new File([xlsxBuf], "tiktok-studio.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const xlsxRes = await handlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: xlsxFd }),
    );
    expect(xlsxRes.status).toBe(200);
    const xlsxJson = (await xlsxRes.json()) as { data: TikTokStudioExportData };
    expect(xlsxJson.data.overview.videoViews).toBe(4200);
    expect(xlsxJson.data.overview.profileViews).toBe(140);
    expect(xlsxJson.data.periodLabel).toBe("2026-12-15");
    expect(xlsxJson.data.demographics.genders.femalePct).toBe(64);
  });

  it("POST /api/marketing-sosmed/tiktok-studio mengembalikan HTTP 409 Conflict saat OCC konflik versi dan saveTikTokStudioExport melempar TikTokStudioVersionConflictError untuk updateMany count !== 1 serta Prisma P2002", async () => {
    let invalidated = 0;
    const conflictMessage = "Konflik versi saat menyimpan data TikTok Studio. Coba unggah ulang.";
    const conflictHandlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => null,
      saveExport: async () => {
        throw new TikTokStudioVersionConflictError(conflictMessage);
      },
      invalidateCaches: () => {
        invalidated += 1;
      },
    });

    const conflictFd = new FormData();
    conflictFd.set("handle", "sanghyangsparesort");
    conflictFd.set(
      "file",
      new File(
        ["Date,Video views,Profile views\n2026-12-10,1200,40\n"],
        "tiktok-conflict.csv",
        { type: "text/csv" },
      ),
    );
    const conflictRes = await conflictHandlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", {
        method: "POST",
        body: conflictFd,
      }),
    );
    expect(conflictRes.status).toBe(409);
    const conflictJson = (await conflictRes.json()) as { success: boolean; error: string };
    expect(conflictJson).toEqual({ success: false, error: conflictMessage });
    expect(invalidated).toBe(0);

    // Uji langsung saveTikTokStudioExport: updateMany count !== 1, create P2002, dan error lain tetap diteruskan
    const sampleExport: TikTokStudioExportData = {
      kind: "tiktok_studio_export",
      version: 1,
      handle: "sanghyangsparesort",
      outletKey: "resort",
      uploadedAt: "2026-12-20T00:00:00.000Z",
      fileName: "overview.csv",
      periodLabel: "2026-12-10",
      overview: {
        videoViews: 1200,
        profileViews: 40,
        likes: null,
        comments: null,
        shares: null,
        linkClicks: null,
        newFollowers: null,
        unfollows: null,
        netFollowers: null,
        avgWatchTimeSeconds: null,
      },
      demographics: {
        hasData: false,
        totalSample: 0,
        cities: [],
        ages: [],
        genders: { femalePct: null, malePct: null, otherPct: null, femaleCount: 0, maleCount: 0, otherCount: 0 },
        problem: null,
      },
    };

    const globalSlot = globalThis as unknown as { db?: unknown };
    const prevDb = globalSlot.db;
    const makeConflictFormData = () => {
      const fd = new FormData();
      fd.set("handle", "sanghyangsparesort");
      fd.set(
        "file",
        new File(
          ["Date,Video views,Profile views\n2026-12-10,1200,40\n"],
          "tiktok-conflict.csv",
          { type: "text/csv" },
        ),
      );
      return fd;
    };
    const defaultWiredHandlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => null,
      invalidateCaches: () => {
        invalidated += 1;
      },
    });
    try {
      // Kasus 1: record sudah ada, tetapi updateMany mengembalikan count = 0 (OCC version mismatch)
      const updateManyZero = vi.fn(async () => ({ count: 0 }));
      const createSpy = vi.fn();
      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => ({ id: "fact-1", version: 3, value: sampleExport })),
          updateMany: updateManyZero,
          create: createSpy,
        },
      };
      await expect(saveTikTokStudioExport(sampleExport)).rejects.toMatchObject({
        name: "TikTokStudioVersionConflictError",
      });
      expect(updateManyZero).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "fact-1", version: 3 },
          data: expect.objectContaining({ version: { increment: 1 } }),
        }),
      );
      expect(createSpy).not.toHaveBeenCalled();

      // Jalur POST bawaan (tanpa override saveExport) saat updateMany count === 0 -> HTTP 409
      const wiredUpdateConflictRes = await defaultWiredHandlers.POST(
        new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", {
          method: "POST",
          body: makeConflictFormData(),
        }),
      );
      expect(wiredUpdateConflictRes.status).toBe(409);
      expect(await wiredUpdateConflictRes.json()).toEqual({ success: false, error: conflictMessage });
      expect(invalidated).toBe(0);

      // Kasus 1b: updateMany mengembalikan count > 1 (bukan 1) juga dianggap konflik OCC
      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => ({ id: "fact-1", version: 3, value: sampleExport })),
          updateMany: vi.fn(async () => ({ count: 2 })),
          create: vi.fn(),
        },
      };
      await expect(saveTikTokStudioExport(sampleExport)).rejects.toBeInstanceOf(TikTokStudioVersionConflictError);

      // Kasus 2: record belum ada, tetapi create bertabrakan unique constraint Prisma (P2002)
      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => null),
          updateMany: vi.fn(),
          create: vi.fn(async () => {
            throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          }),
        },
      };
      await expect(saveTikTokStudioExport(sampleExport)).rejects.toBeInstanceOf(TikTokStudioVersionConflictError);

      // Jalur POST bawaan saat create melempar Prisma P2002 -> HTTP 409 tanpa invalidasi cache
      const wiredCreateConflictRes = await defaultWiredHandlers.POST(
        new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", {
          method: "POST",
          body: makeConflictFormData(),
        }),
      );
      expect(wiredCreateConflictRes.status).toBe(409);
      expect(await wiredCreateConflictRes.json()).toEqual({ success: false, error: conflictMessage });
      expect(invalidated).toBe(0);

      // Kasus 3: error create selain P2002 (termasuk ProductionWriteBlockedError dan nilai non-objek) tidak boleh salah diklasifikasikan sebagai konflik versi
      const dbDownErr = new Error("Koneksi basis data terputus");
      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => null),
          updateMany: vi.fn(),
          create: vi.fn(async () => {
            throw dbDownErr;
          }),
        },
      };
      await expect(saveTikTokStudioExport(sampleExport)).rejects.toBe(dbDownErr);

      const prodBlockedErr = new ProductionWriteBlockedError("create", "CompetitorFact");
      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => null),
          updateMany: vi.fn(),
          create: vi.fn(async () => {
            throw prodBlockedErr;
          }),
        },
      };
      const wiredProdBlockedRes = await defaultWiredHandlers.POST(
        new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", {
          method: "POST",
          body: makeConflictFormData(),
        }),
      );
      expect(wiredProdBlockedRes.status).toBe(403);
      expect(invalidated).toBe(0);

      globalSlot.db = {
        competitor: { findFirst: vi.fn(async () => ({ id: "comp-1" })) },
        competitorFact: {
          findUnique: vi.fn(async () => null),
          updateMany: vi.fn(),
          create: vi.fn(async () => {
            throw null;
          }),
        },
      };
      await expect(saveTikTokStudioExport(sampleExport)).rejects.toBeNull();

      // Kasus 4: pesan TikTok pada loadSocialPostDetail bebas istilah teknis ("API publik")
      globalSlot.db = {
        competitorReview: { findMany: vi.fn(async () => []) },
      };
      const tiktokDetail = await loadSocialPostDetail({
        postUrl: "https://www.tiktok.com/@sunsetgrill.sanghyang/video/7705662298588859700",
        platform: "tiktok",
        account: "sunsetgrill.sanghyang",
        fallbackMetrics: { views: 4500, likes: 120, comments: 5, shares: 9 },
      });
      expect(tiktokDetail.insightsProblem).toBe(
        "TikTok belum menyediakan statistik per postingan secara otomatis; data tayangan, suka, komentar, dan bagikan berasal dari Ekstensi Chrome.",
      );
      expect(tiktokDetail.insightsProblem).not.toMatch(/API publik|Meta Graph API/i);
    } finally {
      if (prevDb === undefined) {
        delete globalSlot.db;
      } else {
        globalSlot.db = prevDb;
      }
    }
  });

  it("buildPostEnrichments mempertahankan komentar postingan di luar 20 terbaru, isValidIsoDay menolak 2026-02-31, dan Knowledge Graph mengabaikan tiktok_studio_export:*", () => {
    expect(isValidIsoDay("2026-12-20")).toBe(true);
    expect(isValidIsoDay("2026-02-31")).toBe(false);
    expect(isValidIsoDay("2026-13-01")).toBe(false);

    const commentedOutsideTop20: SocialFeedPost = {
      ...(makePost({
        id: "meta:999",
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/OldHotPost01/",
        metaMediaId: "999",
        postedAt: "2026-12-01",
      }) as unknown as SocialFeedPost),
      sources: ["meta"],
      imageUrl: null,
      publishedAt: "2026-12-01T10:00:00.000Z",
    };

    const { postEnrichments } = buildPostEnrichments({
      insightsPosts: [],
      commentedPosts: [commentedOutsideTop20],
      insightsMap: new Map(),
      liveCommentsByPostUrl: new Map([
        [
          commentedOutsideTop20.postUrl,
          [{ id: "meta:c1", source: "meta", text: "Spill lokasi min?", timestamp: null, username: "calon_tamu", replies: [] }],
        ],
      ]),
      officialHandles: ["@sunsetgrillsanghyang"],
      startDate: "2026-12-01",
      endDate: "2026-12-20",
    });
    expect(postEnrichments[commentedOutsideTop20.postUrl]?.unrepliedQuestionCount).toBe(1);
    expect(postEnrichments[commentedOutsideTop20.postUrl]?.questionCount).toBe(1);

    // Pastikan fakta tiktok_studio_export:* di CompetitorFact tidak pernah bocor ke simpul Fasilitas & Kamar di Knowledge Graph
    const kg = assembleGraph({
      now: new Date("2026-12-20T00:00:00.000Z"),
      range: null,
      ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
      competitors: [
        {
          id: "comp-sanghyang",
          name: "Sanghyang Indah Spa Resort",
          category: "Resort",
          outlets: ["resort"],
          placeId: "sanghyang",
          roadKm: 0,
          starRating: 4,
          rating: 4.5,
          reviewCount: 500,
          ratingSource: "Google",
          ratingSourceUrl: "https://sanghyang.com",
          websiteUrl: "https://sanghyang.com",
          mapsUrl: "https://maps.google.com/?q=sanghyang",
          compsetRole: "inti",
          active: true,
          retiredReason: null,
          observedAt: new Date("2026-12-10T00:00:00.000Z"),
          parentId: null,
          parentMapsUrl: null,
        },
      ],
      promos: [],
      reviews: [],
      articles: [],
      tpk: null,
      marketSize: {
        tpk: null,
        ratesCapturedAt: "2026-12-20",
        daysPerMonth: 30,
        rows: [],
        marketCapMonthly: null,
        sanghyang: {
          estimatedMonthlyRevenue: null,
          estimatedShare: null,
          rank: null,
          rankOf: 0,
          actual: null,
        },
      },
      ratesCapturedAt: "2026-12-20",
      internalSignals: null,
      rates: [],
      facts: [
        {
          id: "f-real",
          competitorId: "comp-sanghyang",
          section: "fasilitas",
          key: "kolam_renang",
          value: { text: "Kolam renang tepi pantai dengan hot spring Aquamedic", quote: "Kolam renang" },
          sourceUrl: "https://sanghyang.com/facilities",
          observedAt: new Date("2026-11-15T00:00:00.000Z"),
        },
        {
          id: "f-tiktok",
          competitorId: "comp-sanghyang",
          section: "segmen",
          key: "tiktok_studio_export:sanghyangsparesort",
          value: { kind: "tiktok_studio_export", handle: "sanghyangsparesort" },
          sourceUrl: "https://www.tiktok.com/@sanghyangsparesort",
          observedAt: new Date("2026-12-20T00:00:00.000Z"),
        },
      ],
    });
    const facNode = kg.nodes.find((n) => n.id.startsWith("fasilitas:"));
    expect(facNode).toBeDefined();
    expect(facNode?.sources.some((s) => (s.url ?? "").includes("tiktok.com"))).toBe(false);
    expect(facNode?.observedAt).toBe("2026-11-15T00:00:00.000Z");
  });

  it("perbaikan regresi audit f971824: anti-korupsi skala 100x, multi-tabel bertumpuk, tanggal terurut, Net followers, komentar campuran & top-level admin, serta keamanan post-detail", async () => {
    // 1. Anti-korupsi 100x pada persentase kecil (<1) berdampingan dengan persentase >1 tanpa tanda "%"
    const mixedScale = parseTikTokStudioSheets([
      {
        name: "Territories",
        rows: [
          ["Top territories", "Percentage"],
          ["Indonesia", "92.5"],
          ["Malaysia", "0.8"],
          ["Singapore", "0.5"],
        ],
      },
    ]);
    expect(mixedScale.demographics.cities[0].label).toBe("Indonesia");
    expect(mixedScale.demographics.cities[0].pct).toBeGreaterThan(95);
    expect(mixedScale.demographics.cities[1].label).toBe("Malaysia");
    expect(mixedScale.demographics.cities[1].pct).toBeLessThan(2);

    // 2. Satu sheet bertumpuk multi-tabel (Gender + Usia + Wilayah) semuanya terbaca tanpa membuang tabel bawah
    const stackedSheet = parseTikTokStudioSheets([
      {
        name: "Audience",
        rows: [
          ["Gender", "Distribution"],
          ["Female", "0.60"],
          ["Male", "0.40"],
          ["", ""],
          ["Usia", "Persentase"],
          ["18-24", "35%"],
          ["25-34", "65%"],
          ["", ""],
          ["Top cities", "Percentage"],
          ["Jakarta", "55%"],
          ["Cilegon", "45%"],
        ],
      },
    ]);
    expect(stackedSheet.demographics.genders.femalePct).toBe(60);
    expect(stackedSheet.demographics.ages.map((a) => a.label)).toEqual(["18-24", "25-34"]);
    expect(stackedSheet.demographics.cities.map((c) => c.label)).toEqual(["Jakarta", "Cilegon"]);

    // 3. Tanggal menurun tetap menghasilkan periodLabel terurut kronologis & Net followers tetap terbaca bersama New followers
    const descCsv = parseTikTokStudioCsv(
      [
        "Date,Video views,New followers,Net followers",
        "2026-12-20,900,15,10",
        "2026-12-05,600,12,8",
        "2026-12-01,500,8,5",
      ].join("\n"),
    );
    expect(descCsv.periodLabel).toBe("2026-12-01 s.d. 2026-12-20");
    expect(descCsv.overview.newFollowers).toBe(35);
    expect(descCsv.overview.netFollowers).toBe(23);

    // 4. mergeTikTokStudioExport tidak menimpa netFollowers baru dengan newFollowers-unfollows lama
    const prevExp: TikTokStudioExportData = {
      kind: "tiktok_studio_export",
      version: 1,
      handle: "sanghyangsparesort",
      outletKey: "resort",
      uploadedAt: "2026-12-10T00:00:00.000Z",
      fileName: "old.csv",
      periodLabel: "2026-12-01 s.d. 2026-12-10",
      overview: {
        videoViews: 1000,
        profileViews: 20,
        likes: null,
        comments: null,
        shares: null,
        linkClicks: null,
        newFollowers: 30,
        unfollows: 8,
        netFollowers: 22,
        avgWatchTimeSeconds: null,
      },
      demographics: stackedSheet.demographics,
    };
    const nextExp: TikTokStudioExportData = {
      ...prevExp,
      uploadedAt: "2026-12-20T00:00:00.000Z",
      fileName: "net-only.csv",
      overview: { ...prevExp.overview, newFollowers: null, unfollows: null, netFollowers: 45 },
    };
    expect(mergeTikTokStudioExport(prevExp, nextExp).overview.netFollowers).toBe(45);

    // 5. Komentar pujian deklaratif tidak false-positive sebagai pertanyaan; pertanyaan non-fasilitas tidak jatuh ke tanya_fasilitas
    expect(isQuestionComment("Harga terjangkau dan lokasinya strategis banget, suka!")).toBe(false);
    expect(classifyCommentReason("Harga terjangkau dan lokasinya strategis banget, suka!")).toBe("pujian_minat");
    expect(isQuestionComment("Tiket masuknya murah, viewnya keren!")).toBe(false);
    expect(classifyCommentReason("Keren kan?")).not.toBe("tanya_fasilitas");

    // 6. Komentar campuran (Meta + Extension) tidak boleh mengklaim semua pertanyaan sudah dibalas; komentar top-level admin tidak dilabeli repliedByAdmin=true
    const mixedComments = analyzePostComments([
      {
        id: "meta:admin1",
        source: "meta",
        text: "Reservasi bisa klik tautan di bio ya kak!",
        timestamp: "2026-12-18T01:00:00+0000",
        username: "sunsetgrillsanghyang",
        replies: [],
      },
      {
        id: "meta:q1",
        source: "meta",
        text: "Harga paket berapa kak?",
        timestamp: "2026-12-18T02:00:00+0000",
        username: "tamu_a",
        replies: [
          {
            id: "meta:r1",
            text: "Mulai 200rb ya kak",
            timestamp: "2026-12-18T03:00:00+0000",
            username: "sunsetgrillsanghyang",
          },
        ],
      },
      {
        id: "db:q2",
        source: "extension",
        text: "Lokasi tepatnya dimana min?",
        timestamp: "2026-12-18T04:00:00+0000",
        username: null,
        replies: [],
      },
    ]);
    expect(mixedComments.replyStatusVerified).toBe(false);
    expect(mixedComments.whyManyComments.join(" ")).not.toContain("Semua 2 pertanyaan audiens sudah ditanggapi");
    expect(mixedComments.whyManyComments.join(" ")).toContain("ekstensi");
    const adminRow = mixedComments.comments.find((c) => c.id === "meta:admin1");
    expect(adminRow?.isAdmin).toBe(true);
    expect(adminRow?.repliedByAdmin).toBeNull();

    // 7. Demografi parsial tetap mempertahankan `problem` (Zero Fallback)
    const partialDemo = aggregateInstagramDemographics([
      {
        accountId: "1",
        username: "sunsetgrillsanghyang",
        timeframe: "last_30_days",
        followers: {
          audience: "followers",
          cities: [{ label: "Cilegon, Banten", count: 500 }],
          ageGender: [],
          problem: "Usia & gender tidak bisa dibaca (kode 500)",
        },
        reached: { audience: "reached", cities: [], ageGender: [], problem: null },
        engaged: { audience: "engaged", cities: [], ageGender: [], problem: null },
      },
    ]);
    expect(partialDemo.followers.hasData).toBe(true);
    expect(partialDemo.followers.problem).toContain("kode 500");

    // 8. Keamanan post-detail: menolak mediaId asing (HTTP 403), mencegah spoofing account sebagai admin, dan tidak membocorkan detail 500
    await expect(
      loadSocialPostDetail({
        postUrl: "https://www.instagram.com/p/Abc12345678/",
        platform: "instagram",
        mediaId: "99999999999999",
        verifyMediaId: async () => false,
      }),
    ).rejects.toBeInstanceOf(SocialPostMediaNotAllowedError);

    const deniedHandlers = createPostDetailHandlers(
      async () => null,
      async () => {
        throw new SocialPostMediaNotAllowedError();
      },
    );
    const res403 = await deniedHandlers.GET(
      new NextRequest(
        "http://localhost:3001/api/marketing-sosmed/post-detail?platform=instagram&postUrl=https://www.instagram.com/p/Abc12345678/&mediaId=99999999999999",
      ),
    );
    expect(res403.status).toBe(403);

    const crashHandlers = createPostDetailHandlers(
      async () => null,
      async () => {
        throw new Error("postgresql://secret-host-leak");
      },
    );
    const res500 = await crashHandlers.GET(
      new NextRequest(
        "http://localhost:3001/api/marketing-sosmed/post-detail?platform=instagram&postUrl=https://www.instagram.com/p/Abc12345678/",
      ),
    );
    expect(res500.status).toBe(500);
    const body500 = (await res500.json()) as Record<string, unknown>;
    expect(body500.detail).toBeUndefined();
    expect(JSON.stringify(body500)).not.toContain("secret-host-leak");

    // 9. loadStoredCommentsForPost menyaring OWN_PLACE_IDS dan menolak shortcode 1 karakter
    const globalSlot = globalThis as unknown as { db?: unknown };
    const prevDb = globalSlot.db;
    const findManySpy = vi.fn(async () => []);
    globalSlot.db = { competitorReview: { findMany: findManySpy } };
    try {
      await loadStoredCommentsForPost("https://www.instagram.com/p/a/", "instagram");
      const queryArg = (findManySpy.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0];
      expect(queryArg.where.competitor).toBeDefined();
      expect(queryArg.where.OR).toBeUndefined();
      expect(queryArg.where.sourceUrl).toBe("https://www.instagram.com/p/a/");
    } finally {
      if (prevDb === undefined) delete globalSlot.db;
      else globalSlot.db = prevDb;
    }

    // 10. ExcelJS sel berformat persentase (`numFmt: "0%"` nilai 1 -> 100%, `0.008` -> 0.8%) tidak terkorupsi 100x
    const wbPct = new ExcelJS.Workbook();
    const shPct = wbPct.addWorksheet("Territories");
    shPct.addRow(["Top territories", "Percentage"]);
    const r1 = shPct.addRow(["Indonesia", 0.992]);
    r1.getCell(2).numFmt = "0.0%";
    const r2 = shPct.addRow(["Malaysia", 0.008]);
    r2.getCell(2).numFmt = "0.0%";
    const pctBuf = await wbPct.xlsx.writeBuffer();
    const pctFd = new FormData();
    pctFd.set("handle", "sanghyangsparesort");
    pctFd.set(
      "file",
      new File([pctBuf], "pct.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const pctHandlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => null,
      saveExport: async (d) => d,
      invalidateCaches: () => {},
    });
    const pctRes = await pctHandlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: pctFd }),
    );
    expect(pctRes.status).toBe(200);
    const pctJson = (await pctRes.json()) as { data: TikTokStudioExportData };
    expect(pctJson.data.demographics.cities[0]).toMatchObject({ label: "Indonesia", pct: 99.2 });
    expect(pctJson.data.demographics.cities[1]).toMatchObject({ label: "Malaysia", pct: 0.8 });

    // 11. Regresi desimal 3 digit (0.854 / 0.008 / 0,854 / 0.008%) tidak terkorupsi 1000x oleh regex ribuan
    const threeDecCsv = [
      "Top territories,Distribution",
      "Indonesia,0.92",
      "Singapore,0.008",
      "",
      "Gender,Distribution",
      "Female,0.854",
      "Male,0.146",
    ].join("\n");
    const threeDecRes = parseTikTokStudioCsv(threeDecCsv);
    expect(threeDecRes.demographics.cities[0]).toMatchObject({ label: "Indonesia", pct: 99.1 });
    expect(threeDecRes.demographics.cities[1]).toMatchObject({ label: "Singapore", pct: 0.9 });
    expect(threeDecRes.demographics.genders.femalePct).toBe(85.4);
    expect(threeDecRes.demographics.genders.malePct).toBe(14.6);

    const smallPctRes = parseTikTokStudioCsv("Top territories,Distribution\nIndonesia,92.5%\nSingapore,0.008%\n");
    expect(smallPctRes.demographics.cities[0]?.label).toBe("Indonesia");
    expect(smallPctRes.demographics.cities[0]?.pct).toBeGreaterThan(99);
    expect(smallPctRes.demographics.cities[1]?.label).toBe("Singapore");
    expect(smallPctRes.demographics.cities[1]?.pct).toBeLessThan(0.1);

    // 12. Komentar keluhan harga/tiket tidak salah dianggap pertanyaan belum dibalas
    expect(isQuestionComment("Tiket masuknya mahal banget")).toBe(false);
    expect(isQuestionComment("Harganya terlalu mahal")).toBe(false);
    const complaintCheck = analyzePostComments([
      { id: "c-mahal", source: "meta", text: "Tiket masuknya mahal banget", timestamp: null, username: "tamu", replies: [] },
    ]);
    expect(complaintCheck.questionCount).toBe(0);
    expect(complaintCheck.unrepliedQuestionCount).toBe(0);
    expect(complaintCheck.comments[0]?.reasonKey).toBe("keluhan_masukan");

    // 13. POST tiktok-studio di balik reverse proxy (X-Forwarded-Host/Proto) diterima, dan galat 500 tidak membocorkan detail mentah
    const proxyFd = new FormData();
    proxyFd.set("handle", "sanghyangsparesort");
    proxyFd.set("file", new File(["Date,Video views\n2026-12-01,120\n"], "overview.csv", { type: "text/csv" }));
    const proxyOkRes = await pctHandlers.POST(
      new NextRequest("http://127.0.0.1:3001/api/marketing-sosmed/tiktok-studio", {
        method: "POST",
        headers: {
          "x-forwarded-host": "analytics.sanghyang.com",
          "x-forwarded-proto": "https",
          origin: "https://analytics.sanghyang.com",
          "sec-fetch-site": "same-origin",
        },
        body: proxyFd,
      }),
    );
    expect(proxyOkRes.status).toBe(200);

    const leakHandlers = createTikTokStudioHandlers({
      checkMutationAccess: async () => null,
      saveExport: async () => {
        throw new Error("prisma://internal-secret-dsn");
      },
    });
    const leakFd = new FormData();
    leakFd.set("handle", "sanghyangsparesort");
    leakFd.set("file", new File(["Date,Video views\n2026-12-01,120\n"], "overview.csv", { type: "text/csv" }));
    const leakRes = await leakHandlers.POST(
      new NextRequest("http://localhost:3001/api/marketing-sosmed/tiktok-studio", { method: "POST", body: leakFd }),
    );
    expect(leakRes.status).toBe(500);
    const leakBody = (await leakRes.json()) as { error: string };
    expect(leakBody.error).not.toContain("internal-secret-dsn");

    // 14. GET /api/admin/scraping/status?job=toString menolak properti prototype dengan HTTP 400
    const { createScrapingStatusGet } = await import("@/app/api/admin/scraping/status/route");
    const statusHandler = createScrapingStatusGet(async () => null);
    for (const badJob of ["toString", "constructor", "__proto__"]) {
      const badRes = await statusHandler(
        new NextRequest(`http://localhost:3001/api/admin/scraping/status?job=${badJob}`),
      );
      expect(badRes.status, badJob).toBe(400);
    }
  });
});
