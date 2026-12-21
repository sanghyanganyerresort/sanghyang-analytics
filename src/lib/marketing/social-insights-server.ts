import "server-only";
import type { Prisma } from "@prisma/client";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { wibDay } from "@/lib/market/date-range";
import { instagramShortcodeFromUrl } from "@/lib/market/instagram-url";
import {
  INSTAGRAM_ACCOUNTS,
  LEGACY_OFFICIAL_SOCIAL_OUTLETS,
  OFFICIAL_SOCIAL_ACCOUNTS,
  TIKTOK_ACCOUNTS,
} from "@/lib/market/marketing-sosmed";
import { isOutletKey, OUTLET_PLACE_IDS, type OutletKey } from "@/lib/market/outlet-filters";
import type { SocialFeedPost } from "@/lib/market/social-feed";
import { ga4SocialJourney, type Ga4SocialJourney } from "@/lib/marketing/ga4";
import {
  OUTLET_LABELS,
  socialPostsInPeriod,
  type OutletChoice,
  type SnSocialPost,
} from "@/lib/marketing/market-intelligence-types";
import {
  getMetaConfig,
  loadInstagramAccountInsights,
  loadInstagramAccountsWithProblem,
  loadInstagramDemographics,
  loadInstagramMediaComments,
  loadInstagramMediaInsights,
  loadInstagramMediaInsightsBatch,
  type InstagramAccount,
  type InstagramAccountInsights,
  type InstagramMediaInsights,
} from "@/lib/marketing/meta-instagram";
import { loadCachedMergedSocialFeed } from "@/lib/marketing/social-feed-server";
import {
  aggregateInstagramDemographics,
  analyzeAccountPreferences,
  analyzePostComments,
  mergeTikTokStudioExport,
  normalizeSocialHandleLower,
  type PostDetailApiResponse,
  type PostInsightEnrichment,
  type RawSocialCommentInput,
  type SocialInsightsApiResponse,
  type SocialPlatformFilter,
  type TikTokStudioExportData,
} from "@/lib/marketing/social-insights";

const TIKTOK_STUDIO_SECTION = "segmen";
const TIKTOK_STUDIO_KEY_PREFIX = "tiktok_studio_export:";
const INSIGHTS_CACHE_VERSION = "v2";
const MAX_PERIOD_INSIGHTS_ENRICH = 20;
const MAX_PERIOD_COMMENT_CHECK = 12;
const COMMENT_CHECK_CONCURRENCY = 4;

export const ALLOWED_TIKTOK_STUDIO_HANDLES: ReadonlyMap<string, OutletKey> = new Map(
  TIKTOK_ACCOUNTS.map((a) => [a.username.toLowerCase(), a.outlet]),
);

const OWN_PLACE_IDS = Object.values(OUTLET_PLACE_IDS);

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

/** Validasi tanggal ISO kalender nyata (menolak tanggal mustahil seperti 2026-02-31). */
export function isValidIsoDay(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Akun Instagram resmi yang relevan dengan pilihan outlet aktif (akun outlet sendiri, atau semua saat outlet="all"). */
export function expectedIgHandlesForOutlet(outlet: OutletChoice): string[] {
  if (outlet === "all") return INSTAGRAM_ACCOUNTS.map((a) => a.username.toLowerCase());
  const dedicated = INSTAGRAM_ACCOUNTS.filter((a) => a.outlet === outlet).map((a) => a.username.toLowerCase());
  if (outlet === "resort") {
    const parent = INSTAGRAM_ACCOUNTS.filter((a) => a.outlet === null).map((a) => a.username.toLowerCase());
    return [...new Set([...parent, ...dedicated])];
  }
  if (outlet === "dbar") {
    // D'Bar berbagi akun IG dengan Dragon Beach Club di OFFICIAL_SOCIAL_ACCOUNTS
    return ["dragonbeachclub"];
  }
  return dedicated;
}

/** Memuat seluruh data ekspor TikTok Studio yang tersimpan di `CompetitorFact` (section = 'segmen'). */
export async function loadSavedTikTokStudioExports(outlet: OutletChoice = "all"): Promise<TikTokStudioExportData[]> {
  try {
    const rows = await db.competitorFact.findMany({
      where: {
        section: TIKTOK_STUDIO_SECTION,
        key: { startsWith: TIKTOK_STUDIO_KEY_PREFIX },
      },
      select: { value: true, observedAt: true },
      orderBy: { observedAt: "desc" },
    });
    const out: TikTokStudioExportData[] = [];
    for (const row of rows) {
      const v = row.value as Partial<TikTokStudioExportData> | null;
      if (!v || v.kind !== "tiktok_studio_export" || typeof v.handle !== "string") continue;
      if (outlet !== "all" && v.outletKey !== outlet) continue;
      out.push(v as TikTokStudioExportData);
    }
    return out;
  } catch (err) {
    console.warn("[social-insights] Gagal membaca ekspor TikTok Studio:", err instanceof Error ? err.message : String(err));
    return [];
  }
}

/** Dilempar saat pembaruan atau penyisipan ekspor TikTok Studio bertabrakan dengan penulisan konkuren (OCC). */
export class TikTokStudioVersionConflictError extends Error {
  constructor(message = "Konflik versi saat menyimpan data TikTok Studio. Coba unggah ulang.") {
    super(message);
    this.name = "TikTokStudioVersionConflictError";
  }
}

/**
 * Menyimpan ekspor TikTok Studio ke `CompetitorFact` (section = 'segmen') dengan OCC.
 * Unggahan bertahap untuk akun yang sama (mis. Overview.csv lalu Followers/Gender.csv) digabung otomatis
 * agar bagian yang sudah diunggah sebelumnya tidak hilang.
 */
export async function saveTikTokStudioExport(data: TikTokStudioExportData): Promise<TikTokStudioExportData> {
  const placeId = OUTLET_PLACE_IDS[data.outletKey] ?? OUTLET_PLACE_IDS.resort;
  const comp =
    (await db.competitor.findFirst({ where: { placeId, active: true }, select: { id: true } })) ??
    (await db.competitor.findFirst({ where: { placeId: OUTLET_PLACE_IDS.resort, active: true }, select: { id: true } }));
  if (!comp) {
    throw new Error("Entitas properti Sanghyang belum terdaftar di tabel Competitor.");
  }

  const key = `${TIKTOK_STUDIO_KEY_PREFIX}${data.handle.toLowerCase()}`;
  const sourceUrl = `https://www.tiktok.com/@${data.handle.toLowerCase()}`;
  const now = new Date();

  let existing = await db.competitorFact.findUnique({
    where: {
      competitorId_section_key: {
        competitorId: comp.id,
        section: TIKTOK_STUDIO_SECTION,
        key,
      },
    },
    select: { id: true, version: true, value: true },
  });

  // Cegah duplikasi baris lintas competitorId bila unggahan sebelumnya tersimpan pada fallback resort.
  if (!existing && typeof db.competitorFact.findFirst === "function") {
    existing = await db.competitorFact.findFirst({
      where: {
        section: TIKTOK_STUDIO_SECTION,
        key,
      },
      select: { id: true, version: true, value: true },
      orderBy: { observedAt: "desc" },
    });
  }

  if (existing) {
    const prevValue = existing.value as TikTokStudioExportData | null;
    const merged = mergeTikTokStudioExport(prevValue, data);
    const jsonValue = merged as unknown as Prisma.InputJsonValue;
    const res = await db.competitorFact.updateMany({
      where: { id: existing.id, version: existing.version },
      data: {
        value: jsonValue,
        sourceUrl,
        observedAt: now,
        verifiedAt: now,
        version: { increment: 1 },
      },
    });
    if (res.count !== 1) {
      throw new TikTokStudioVersionConflictError();
    }
    return merged;
  }

  const jsonValue = data as unknown as Prisma.InputJsonValue;
  try {
    await db.competitorFact.create({
      data: {
        competitorId: comp.id,
        section: TIKTOK_STUDIO_SECTION,
        key,
        value: jsonValue,
        sourceUrl,
        observedAt: now,
        verifiedAt: now,
        version: 1,
      },
      select: { id: true },
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2002") {
      throw new TikTokStudioVersionConflictError();
    }
    throw err;
  }
  return data;
}

/** Menghapus ekspor TikTok Studio tersimpan untuk satu akun. */
export async function deleteTikTokStudioExport(handle: string): Promise<number> {
  const clean = normalizeSocialHandleLower(handle);
  if (!clean) return 0;
  const res = await db.competitorFact.deleteMany({
    where: {
      section: TIKTOK_STUDIO_SECTION,
      key: `${TIKTOK_STUDIO_KEY_PREFIX}${clean}`,
    },
  });
  return res.count;
}

/** Memuat komentar media sosial tersimpan dari Ekstensi Chrome di `CompetitorReview` untuk postingan tertentu milik Sanghyang. */
export async function loadStoredCommentsForPost(
  postUrl: string,
  platform: "instagram" | "tiktok",
): Promise<RawSocialCommentInput[]> {
  try {
    const sourceLabel = platform === "tiktok" ? "TikTok" : "Instagram";
    const rawShortcode = platform === "instagram" ? instagramShortcodeFromUrl(postUrl) : null;
    // Shortcode Instagram sah 8-16 karakter; tolak substring pendek agar tidak salah mencocokkan URL lain.
    const safeShortcode = rawShortcode && rawShortcode.length >= 8 && rawShortcode.length <= 16 ? rawShortcode : null;
    const rows = await db.competitorReview.findMany({
      where: {
        source: sourceLabel,
        archivedAt: null,
        competitor: { placeId: { in: OWN_PLACE_IDS } },
        ...(safeShortcode
          ? {
              OR: [
                { sourceUrl: postUrl },
                { sourceUrl: { contains: `/${safeShortcode}/` } },
                { sourceUrl: { endsWith: `/${safeShortcode}` } },
              ],
            }
          : { sourceUrl: postUrl }),
      },
      select: { id: true, text: true, reviewDate: true },
      orderBy: { reviewDate: "desc" },
      take: 200,
    });
    return rows.map((r) => ({
      id: `db:${r.id}`,
      source: "extension",
      text: r.text,
      timestamp: r.reviewDate.toISOString(),
      username: null,
      likeCount: 0,
      replies: [],
    }));
  } catch (err) {
    console.warn("[social-insights] Gagal membaca komentar DB:", err instanceof Error ? err.message : String(err));
    return [];
  }
}

interface TaggedStoredComment {
  platform: "instagram" | "tiktok";
  comment: RawSocialCommentInput;
}

/**
 * Memuat sampel komentar media sosial tersimpan milik outlet Sanghyang di DB untuk analisa pemicu komentar.
 * Membatasi strictly pada placeId outlet terpilih agar komentar Resort tidak mencemari outlet F&B / Spa.
 */
async function loadStoredOwnSocialComments(outlet: OutletChoice, limit = 150): Promise<TaggedStoredComment[]> {
  try {
    const placeIds = outlet === "all" ? OWN_PLACE_IDS : [OUTLET_PLACE_IDS[outlet]];
    const rows = await db.competitorReview.findMany({
      where: {
        source: { in: ["Instagram", "TikTok"] },
        archivedAt: null,
        competitor: { placeId: { in: placeIds } },
      },
      select: { id: true, source: true, text: true, reviewDate: true },
      orderBy: { reviewDate: "desc" },
      take: limit,
    });
    return rows.map((r) => ({
      platform: r.source === "TikTok" ? "tiktok" : "instagram",
      comment: {
        id: `db:${r.id}`,
        source: "extension",
        text: r.text,
        timestamp: r.reviewDate.toISOString(),
        username: null,
        likeCount: 0,
        replies: [],
      },
    }));
  } catch {
    return [];
  }
}

function aggregateAccountFunnels(
  insightsList: readonly InstagramAccountInsights[],
  avgWatchSecondsList: readonly number[],
  reelsWatchFromPeriod: boolean,
): SocialInsightsApiResponse["instagram"]["funnel"] {
  let views: number | null = null;
  let reach: number | null = null;
  let profileViews: number | null = null;
  let websiteClicks: number | null = null;
  let contactButtonTaps: number | null = null;
  let accountsEngaged: number | null = null;
  let totalInteractions: number | null = null;
  let newFollows: number | null = null;
  let unfollows: number | null = null;
  let windowChunked = false;
  const contactButtonBreakdown: Record<string, number> = {};

  for (const ins of insightsList) {
    views = addNullable(views, ins.views);
    reach = addNullable(reach, ins.reach);
    profileViews = addNullable(profileViews, ins.profileViews);
    websiteClicks = addNullable(websiteClicks, ins.websiteClicks);
    contactButtonTaps = addNullable(contactButtonTaps, ins.profileLinksTaps);
    accountsEngaged = addNullable(accountsEngaged, ins.accountsEngaged);
    totalInteractions = addNullable(totalInteractions, ins.totalInteractions);
    newFollows = addNullable(newFollows, ins.newFollows);
    unfollows = addNullable(unfollows, ins.unfollows);
    if (ins.windowChunked) windowChunked = true;
    for (const [k, v] of Object.entries(ins.contactButtonBreakdown)) {
      contactButtonBreakdown[k] = (contactButtonBreakdown[k] ?? 0) + v;
    }
  }

  const avgWatchTimeSeconds =
    avgWatchSecondsList.length > 0
      ? Math.round((avgWatchSecondsList.reduce((s, n) => s + n, 0) / avgWatchSecondsList.length) * 10) / 10
      : null;

  return {
    views,
    reach,
    profileViews,
    websiteClicks,
    contactButtonTaps,
    contactButtonBreakdown,
    accountsEngaged,
    totalInteractions,
    newFollows,
    unfollows,
    netFollows: newFollows !== null && unfollows !== null ? newFollows - unfollows : null,
    avgWatchTimeSeconds,
    reelsWatchSamples: avgWatchSecondsList.length,
    reelsWatchFromPeriod,
    windowChunked,
  };
}

/**
 * Menggabungkan hasil insights media dan pemeriksaan komentar ke peta `postEnrichments`.
 * Wajib mencakup seluruh postingan baik dari `insightsPosts` (20 terbaru) maupun `commentedPosts` (12 teratas
 * ber-komentar) agar postingan ramai komentar di luar 20 terbaru tetap mendapatkan penanda pertanyaan belum dibalas.
 */
export function buildPostEnrichments(params: {
  insightsPosts: ReadonlyArray<SocialFeedPost>;
  commentedPosts: ReadonlyArray<SocialFeedPost>;
  insightsMap: ReadonlyMap<string, InstagramMediaInsights>;
  liveCommentsByPostUrl: ReadonlyMap<string, RawSocialCommentInput[]>;
  officialHandles: readonly string[];
  startDate: string;
  endDate: string;
}): {
  postEnrichments: Record<string, PostInsightEnrichment>;
  extrasMap: Map<string, { saved?: number | null; shares?: number | null }>;
  periodWatchSeconds: number[];
} {
  const { insightsPosts, commentedPosts, insightsMap, liveCommentsByPostUrl, officialHandles, startDate, endDate } = params;
  const allByUrl = new Map<string, SocialFeedPost>();
  for (const p of insightsPosts) allByUrl.set(p.postUrl, p);
  for (const p of commentedPosts) {
    if (!allByUrl.has(p.postUrl)) allByUrl.set(p.postUrl, p);
  }

  const postEnrichments: Record<string, PostInsightEnrichment> = {};
  const extrasMap = new Map<string, { saved?: number | null; shares?: number | null }>();
  const periodWatchSeconds: number[] = [];

  for (const p of allByUrl.values()) {
    const mediaId = p.metaMediaId ?? null;
    const ins = mediaId ? insightsMap.get(mediaId) : undefined;
    const liveComments = liveCommentsByPostUrl.get(p.postUrl);
    const handles = p.account ? [...officialHandles, p.account] : officialHandles;
    const commentAnalysis = liveComments ? analyzePostComments(liveComments, { officialHandles: handles }) : null;

    if (ins?.avgWatchTimeSeconds !== null && ins?.avgWatchTimeSeconds !== undefined) {
      const day = wibDay(new Date(p.publishedAt ?? `${p.postedAt}T00:00:00+07:00`));
      if (day >= startDate && day <= endDate) {
        periodWatchSeconds.push(ins.avgWatchTimeSeconds);
      }
    }

    postEnrichments[p.postUrl] = {
      postUrl: p.postUrl,
      mediaId,
      views: ins?.views ?? null,
      reach: ins?.reach ?? null,
      saved: ins?.saved ?? null,
      shares: ins?.shares ?? null,
      profileVisits: ins?.profileVisits ?? null,
      follows: ins?.follows ?? null,
      bioLinkClicks: ins?.bioLinkClicks ?? null,
      avgWatchTimeSeconds: ins?.avgWatchTimeSeconds ?? null,
      unrepliedQuestionCount: commentAnalysis ? commentAnalysis.unrepliedQuestionCount : null,
      questionCount: commentAnalysis ? commentAnalysis.questionCount : null,
    };
    extrasMap.set(p.postUrl, { saved: ins?.saved ?? null, shares: ins?.shares ?? null });
  }

  return { postEnrichments, extrasMap, periodWatchSeconds };
}

async function mapWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const count = Math.max(1, Math.min(concurrency, items.length));
  let idx = 0;
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (idx < items.length) {
        const current = items[idx];
        idx += 1;
        await worker(current);
      }
    }),
  );
}

async function computeSocialInsightsUncached(
  outlet: OutletChoice,
  startDate: string,
  endDate: string,
): Promise<SocialInsightsApiResponse> {
  const expectedHandles = expectedIgHandlesForOutlet(outlet);
  const expectedSet = new Set(expectedHandles);

  // Berbagi cache paginasi Meta & postingan DB yang sama persis dengan `/api/marketing-sosmed` (0 paginasi ganda).
  const [mergedBundle, ga4Res, studioExports, storedComments] = await Promise.all([
    loadCachedMergedSocialFeed(),
    ga4SocialJourney(process.env, startDate, endDate).then(
      (data): { available: true; data: Ga4SocialJourney; error: null } => ({ available: true, data, error: null }),
      (err: unknown) => ({
        available: false,
        data: null,
        error: err instanceof Error ? err.message : String(err),
      }),
    ),
    loadSavedTikTokStudioExports(outlet),
    loadStoredOwnSocialComments(outlet, 150),
  ]);

  const igAccounts: InstagramAccount[] = mergedBundle.metaFeed.accounts ?? [];
  const connectedLower = new Set(igAccounts.map((a) => a.username.toLowerCase()));
  const targetIgAccounts: InstagramAccount[] = igAccounts.filter((a) => expectedSet.has(a.username.toLowerCase()));
  const missingOutletAccounts = expectedHandles.filter((h) => !connectedLower.has(h));

  // Ambil funnel & demografi untuk akun IG tersambung yang cocok dengan outlet aktif
  const [accountInsights, accountDemos] = await Promise.all([
    Promise.all(targetIgAccounts.map((acc) => loadInstagramAccountInsights(acc, startDate, endDate, process.env))),
    Promise.all(targetIgAccounts.map((acc) => loadInstagramDemographics(acc, process.env, "last_30_days"))),
  ]);

  // Lupakan Facebook secara konsisten di server juga.
  const activePlatformPosts = mergedBundle.posts.filter((p) => p.platform !== "facebook");
  const outletAllPosts = outlet === "all" ? activePlatformPosts : activePlatformPosts.filter((p) => p.outletKey === outlet);
  const periodPosts = socialPostsInPeriod(outletAllPosts, startDate, endDate);

  // Enrich hingga 20 postingan Meta di periode aktif (simpan, bagikan, lama tonton Reels, kunjungan profil)
  const metaPeriodCandidates = periodPosts
    .filter((p) => p.platform === "instagram" && p.metaMediaId)
    .slice(0, MAX_PERIOD_INSIGHTS_ENRICH);
  // Bila periode belum ada Reels, ambil hingga 5 Reels terbaru (terurut terbaru dulu) dari akun target sebagai acuan berlabel jujur.
  const reelSourcePool =
    outlet === "dbar"
      ? activePlatformPosts.filter(
          (p) =>
            p.platform === "instagram" &&
            p.postType === "reels" &&
            p.metaMediaId &&
            (p.outletKey === "dbar" || expectedSet.has(normalizeSocialHandleLower(p.account) ?? "")),
        )
      : outletAllPosts.filter((p) => p.platform === "instagram" && p.postType === "reels" && p.metaMediaId);
  const reelFallbackCandidates =
    metaPeriodCandidates.some((p) => p.postType === "reels")
      ? []
      : [...reelSourcePool]
          .sort((a, b) => (b.publishedAt ?? b.postedAt).localeCompare(a.publishedAt ?? a.postedAt))
          .slice(0, 5);

  const uniqueEnrichItems = new Map<string, SocialFeedPost>();
  for (const p of [...metaPeriodCandidates, ...reelFallbackCandidates]) {
    if (p.metaMediaId) uniqueEnrichItems.set(p.metaMediaId, p);
  }

  const insightsMap = await loadInstagramMediaInsightsBatch(
    [...uniqueEnrichItems.values()].map((p) => ({
      id: p.metaMediaId!,
      mediaType: p.postType === "reels" ? "VIDEO" : p.postType === "carousel" ? "CAROUSEL_ALBUM" : "IMAGE",
      mediaProductType: p.mediaProductType ?? undefined,
    })),
    process.env,
    4,
  );

  // Periksa komentar asli & pertanyaan belum dibalas untuk hingga 12 postingan Meta ber-komentar terbanyak di periode aktif
  const commentedCandidates = periodPosts
    .filter((p) => p.platform === "instagram" && p.metaMediaId && (p.metrics?.comments ?? 0) > 0)
    .sort((a, b) => (b.metrics?.comments ?? 0) - (a.metrics?.comments ?? 0))
    .slice(0, MAX_PERIOD_COMMENT_CHECK);

  const liveCommentsByPostUrl = new Map<string, RawSocialCommentInput[]>();
  const allLiveIgCommentsSample: RawSocialCommentInput[] = [];
  const commentProblems: string[] = [];

  await mapWithConcurrency(commentedCandidates, COMMENT_CHECK_CONCURRENCY, async (p) => {
    const res = await loadInstagramMediaComments(p.metaMediaId!, { maxComments: 50 }, process.env);
    if (res.problem) {
      commentProblems.push(res.problem);
      // Zero Fallback: bila gagal membaca komentar tanpa satu pun komentar terbaca, jangan tandai 0 belum dibalas.
      if (res.comments.length === 0) return;
    }
    const rawList: RawSocialCommentInput[] = res.comments.map((c) => ({
      id: `meta:${c.id}`,
      source: "meta",
      text: c.text,
      timestamp: c.timestamp || null,
      username: c.username,
      likeCount: c.likeCount,
      replies: c.replies.map((r) => ({
        id: `meta:${r.id}`,
        text: r.text,
        timestamp: r.timestamp || null,
        username: r.username,
        likeCount: r.likeCount,
      })),
    }));
    liveCommentsByPostUrl.set(p.postUrl, rawList);
    allLiveIgCommentsSample.push(...rawList);
  });

  const officialHandles = OFFICIAL_SOCIAL_ACCOUNTS.filter(
    (a) => a.platform === "instagram" || a.platform === "tiktok",
  ).map((a) => a.label);

  const { postEnrichments, extrasMap, periodWatchSeconds } = buildPostEnrichments({
    insightsPosts: [...uniqueEnrichItems.values()],
    commentedPosts: commentedCandidates,
    insightsMap,
    liveCommentsByPostUrl,
    officialHandles,
    startDate,
    endDate,
  });

  const reelsWatchFromPeriod = periodWatchSeconds.length > 0;
  const watchSecondsForFunnel = reelsWatchFromPeriod
    ? periodWatchSeconds
    : [...insightsMap.values()]
        .map((i) => i.avgWatchTimeSeconds)
        .filter((v): v is number => typeof v === "number" && v > 0);

  const igFunnel = aggregateAccountFunnels(accountInsights, watchSecondsForFunnel, reelsWatchFromPeriod);
  const igDemos = aggregateInstagramDemographics(accountDemos);
  const mediaInsightProblems = [...insightsMap.values()]
    .map((ins) => ins.problem)
    .filter((p): p is string => Boolean(p));
  const rawIgProblems = [
    mergedBundle.metaFeed.status.problem,
    ...accountInsights.map((i) => i.problem),
    ...mediaInsightProblems,
    ...commentProblems,
  ].filter((p): p is string => Boolean(p));
  const uniqueIgProblems = [...new Set(rawIgProblems)];
  // Utamakan galat nyata di depan catatan pembatasan rentang deterministik agar tidak tertutup & tidak ter-cache 5 menit.
  const isDeterministicRangeNote = (msg: string) =>
    /melebihi 168 hari|belum memiliki data atau tidak valid/i.test(msg);
  uniqueIgProblems.sort((a, b) => Number(isDeterministicRangeNote(a)) - Number(isDeterministicRangeNote(b)));
  const combinedIgProblem = uniqueIgProblems.length > 0 ? uniqueIgProblems.slice(0, 3).join("; ") : null;

  // Analisa "Yang Disukai di Akun Ini" per filter platform (Semua, Instagram, TikTok)
  const outletLabel = OUTLET_LABELS[outlet] ?? "Semua Outlet";
  const storedIgComments = storedComments.filter((c) => c.platform === "instagram").map((c) => c.comment);
  const storedTtComments = storedComments.filter((c) => c.platform === "tiktok").map((c) => c.comment);
  const igCommentsCombined = [...allLiveIgCommentsSample, ...storedIgComments];
  const allCommentsCombined = [...allLiveIgCommentsSample, ...storedIgComments, ...storedTtComments];

  const buildPlatformPref = (platform: SocialPlatformFilter) => {
    const allFiltered =
      platform === "all" ? outletAllPosts : outletAllPosts.filter((p) => p.platform === platform);
    const periodFiltered =
      platform === "all" ? periodPosts : periodPosts.filter((p) => p.platform === platform);
    const usePeriod = periodFiltered.length >= 5;
    const pool = (usePeriod ? periodFiltered : allFiltered) as unknown as SnSocialPost[];
    const platTag = platform === "instagram" ? "Instagram" : platform === "tiktok" ? "TikTok" : "IG & TikTok";
    const scopeLabel = usePeriod
      ? `${outletLabel} (${platTag}) · periode terpilih`
      : `${outletLabel} (${platTag}) · seluruh riwayat postingan yang terbaca`;
    const comments =
      platform === "instagram"
        ? igCommentsCombined
        : platform === "tiktok"
          ? storedTtComments
          : allCommentsCombined;
    return analyzeAccountPreferences({
      posts: pool,
      scopeLabel,
      observedComments: comments,
      postExtrasByUrl: extrasMap,
    });
  };

  const preferencesByPlatform: Record<SocialPlatformFilter, ReturnType<typeof analyzeAccountPreferences>> = {
    all: buildPlatformPref("all"),
    instagram: buildPlatformPref("instagram"),
    tiktok: buildPlatformPref("tiktok"),
  };

  return {
    success: true,
    outlet,
    startDate,
    endDate,
    instagram: {
      connectedAccounts: targetIgAccounts.map((a) => a.username.toLowerCase()),
      missingOutletAccounts,
      funnel: igFunnel,
      demographics: igDemos,
      problem: combinedIgProblem,
    },
    tiktok: {
      studioExports,
    },
    websiteJourney: ga4Res,
    postEnrichments,
    preferences: preferencesByPlatform.all,
    preferencesByPlatform,
  };
}

class UncacheableSocialInsightsError extends Error {
  readonly payload: SocialInsightsApiResponse;
  constructor(payload: SocialInsightsApiResponse) {
    super("Transient upstream social insights error; skip Data Cache");
    this.payload = payload;
  }
}

/** Dilempar saat parameter `mediaId` tidak cocok dengan postingan akun Instagram resmi Sanghyang (anti-probing). */
export class SocialPostMediaNotAllowedError extends Error {
  constructor(message = "ID media Instagram tidak cocok dengan postingan akun resmi Sanghyang.") {
    super(message);
    this.name = "SocialPostMediaNotAllowedError";
  }
}

function isNonTransientMetaNotice(problem: string): boolean {
  const parts = problem
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((p) => /melebihi 168 hari|belum memiliki data atau tidak valid/i.test(p))
  );
}

function hasTransientInsightsError(payload: SocialInsightsApiResponse): boolean {
  const metaKeyInstalled = Boolean(getMetaConfig().token);
  const ga4Configured =
    Boolean(process.env.GA4_PROPERTY_ID?.trim()) &&
    Boolean(process.env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || process.env.GA4_CREDENTIALS_FILE?.trim());
  if (metaKeyInstalled) {
    if (payload.instagram.problem && !isNonTransientMetaNotice(payload.instagram.problem)) {
      return true;
    }
    const demoProblems = [
      payload.instagram.demographics.followers.problem,
      payload.instagram.demographics.reached.problem,
      payload.instagram.demographics.engaged.problem,
    ].filter((p): p is string => Boolean(p));
    if (demoProblems.some((p) => !isNonTransientMetaNotice(p))) {
      return true;
    }
  }
  if (ga4Configured && !payload.websiteJourney.available) return true;
  return false;
}

export type SocialDemographicsOnlyResponse = {
  success: true;
  outlet: OutletChoice;
  scope: "demographics";
  instagram: Pick<
    SocialInsightsApiResponse["instagram"],
    "connectedAccounts" | "missingOutletAccounts" | "demographics" | "problem"
  >;
  tiktok: SocialInsightsApiResponse["tiktok"];
};

class UncacheableSocialDemographicsError extends Error {
  readonly payload: SocialDemographicsOnlyResponse;
  constructor(payload: SocialDemographicsOnlyResponse) {
    super("Transient upstream social demographics error; skip Data Cache");
    this.payload = payload;
  }
}

function hasTransientDemographicsError(payload: SocialDemographicsOnlyResponse): boolean {
  const metaKeyInstalled = Boolean(getMetaConfig().token);
  if (!metaKeyInstalled) return false;
  if (payload.instagram.problem && !isNonTransientMetaNotice(payload.instagram.problem)) {
    return true;
  }
  const demoProblems = [
    payload.instagram.demographics.followers.problem,
    payload.instagram.demographics.reached.problem,
    payload.instagram.demographics.engaged.problem,
  ].filter((p): p is string => Boolean(p));
  return demoProblems.some((p) => !isNonTransientMetaNotice(p));
}

async function computeSocialDemographicsUncached(outlet: OutletChoice): Promise<SocialDemographicsOnlyResponse> {
  const expectedHandles = expectedIgHandlesForOutlet(outlet);
  const expectedSet = new Set(expectedHandles);

  const [igAccountsRes, studioExports] = await Promise.all([
    loadInstagramAccountsWithProblem(process.env),
    loadSavedTikTokStudioExports(outlet),
  ]);

  const igAccounts = igAccountsRes.accounts;
  const connectedLower = new Set(igAccounts.map((a) => a.username.toLowerCase()));
  const targetIgAccounts = igAccounts.filter((a) => expectedSet.has(a.username.toLowerCase()));
  const missingOutletAccounts = expectedHandles.filter((h) => !connectedLower.has(h));

  const accountDemos = await Promise.all(
    targetIgAccounts.map((acc) => loadInstagramDemographics(acc, process.env, "last_30_days")),
  );
  const igDemos = aggregateInstagramDemographics(accountDemos);

  return {
    success: true,
    outlet,
    scope: "demographics",
    instagram: {
      connectedAccounts: targetIgAccounts.map((a) => a.username.toLowerCase()),
      missingOutletAccounts,
      demographics: igDemos,
      problem: igAccountsRes.problem,
    },
    tiktok: {
      studioExports,
    },
  };
}

/**
 * Pemuat ringan khusus demografi Media Sosial (IG 30 hari berjalan + ekspor TikTok Studio) tanpa GA4,
 * tanpa paginasi postingan, dan tanpa tarik komentar — dipakai panel Strategy agar ganti tanggal custom instan.
 */
export async function loadCachedSocialDemographics(outlet: OutletChoice): Promise<SocialDemographicsOnlyResponse> {
  try {
    return await withCache(
      async () => {
        const result = await computeSocialDemographicsUncached(outlet);
        if (hasTransientDemographicsError(result)) {
          throw new UncacheableSocialDemographicsError(result);
        }
        return result;
      },
      ["mi-marketing-sosmed-demographics", INSIGHTS_CACHE_VERSION, outlet],
      { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
    );
  } catch (err) {
    if (err instanceof UncacheableSocialDemographicsError) {
      return err.payload;
    }
    throw err;
  }
}

/** Versi ter-cache (5 menit, diinvalidasi otomatis oleh `CACHE_TAGS.marketingSosmed`). Galat transien tidak di-cache. */
export async function loadCachedSocialInsights(
  outlet: OutletChoice,
  startDate: string,
  endDate: string,
): Promise<SocialInsightsApiResponse> {
  try {
    return await withCache(
      async () => {
        const result = await computeSocialInsightsUncached(outlet, startDate, endDate);
        if (hasTransientInsightsError(result)) {
          throw new UncacheableSocialInsightsError(result);
        }
        return result;
      },
      ["mi-marketing-sosmed-insights", INSIGHTS_CACHE_VERSION, outlet, startDate, endDate],
      { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
    );
  } catch (err) {
    if (err instanceof UncacheableSocialInsightsError) {
      return err.payload;
    }
    throw err;
  }
}

const normalizeCommentTextKey = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

async function verifyOwnedInstagramMediaId(mediaId: string, postUrl: string): Promise<boolean> {
  const { posts } = await loadCachedMergedSocialFeed();
  const requestedCode = instagramShortcodeFromUrl(postUrl);
  return posts.some((p) => {
    if (p.platform !== "instagram" || p.metaMediaId !== mediaId) return false;
    if (!requestedCode) return p.postUrl === postUrl;
    const knownCode = instagramShortcodeFromUrl(p.postUrl);
    return knownCode ? knownCode === requestedCode : p.postUrl === postUrl;
  });
}

/** Memuat rincian lengkap 1 postingan (perjalanan postingan + komentar asli + balasan + kenapa ramai komentar). */
export async function loadSocialPostDetail(params: {
  postUrl: string;
  platform: "instagram" | "tiktok";
  mediaId?: string | null;
  account?: string | null;
  postType?: string | null;
  mediaProductType?: string | null;
  accountAvgComments?: number | null;
  reportedComments?: number | null;
  fallbackMetrics?: {
    views?: number | null;
    likes?: number | null;
    comments?: number | null;
    shares?: number | null;
  };
  verifyMediaId?: (mediaId: string, postUrl: string) => Promise<boolean>;
}): Promise<PostDetailApiResponse> {
  const { postUrl, platform } = params;
  const validMediaId = params.mediaId && /^\d+$/.test(params.mediaId) ? params.mediaId : null;

  if (platform === "instagram" && validMediaId) {
    const allowed = await (params.verifyMediaId ?? verifyOwnedInstagramMediaId)(validMediaId, postUrl);
    if (!allowed) {
      throw new SocialPostMediaNotAllowedError();
    }
  }

  const [metaInsights, metaCommentsRes, dbComments] = await Promise.all([
    platform === "instagram" && validMediaId
      ? loadInstagramMediaInsights(
          validMediaId,
          {
            mediaType:
              params.postType === "reels" ? "VIDEO" : params.postType === "carousel" ? "CAROUSEL_ALBUM" : "IMAGE",
            mediaProductType: params.mediaProductType ?? undefined,
          },
          process.env,
        )
      : Promise.resolve(null),
    platform === "instagram" && validMediaId
      ? loadInstagramMediaComments(validMediaId, { maxComments: 200 }, process.env)
      : Promise.resolve(null),
    loadStoredCommentsForPost(postUrl, platform),
  ]);

  const rawComments: RawSocialCommentInput[] = [];
  const seenTexts = new Set<string>();

  if (metaCommentsRes && metaCommentsRes.comments.length > 0) {
    for (const c of metaCommentsRes.comments) {
      const key = normalizeCommentTextKey(c.text);
      if (key) seenTexts.add(key);
      rawComments.push({
        id: `meta:${c.id}`,
        source: "meta",
        text: c.text,
        timestamp: c.timestamp || null,
        username: c.username,
        likeCount: c.likeCount,
        replies: c.replies.map((r) => ({
          id: `meta:${r.id}`,
          text: r.text,
          timestamp: r.timestamp || null,
          username: r.username,
          likeCount: r.likeCount,
        })),
      });
    }
  }

  for (const dbc of dbComments) {
    const key = normalizeCommentTextKey(dbc.text);
    if (key && seenTexts.has(key)) continue;
    rawComments.push(dbc);
  }

  // Jangan pernah memasukkan parameter `account` dari query string klien ke daftar admin resmi (anti spoofing admin).
  const officialHandles = [
    ...OFFICIAL_SOCIAL_ACCOUNTS.filter((a) => a.platform === "instagram" || a.platform === "tiktok").map((a) => a.label),
    ...INSTAGRAM_ACCOUNTS.map((a) => a.username),
    ...Object.keys(LEGACY_OFFICIAL_SOCIAL_OUTLETS),
  ];

  const commentAnalysis = analyzePostComments(rawComments, {
    officialHandles,
    accountAvgComments: params.accountAvgComments ?? null,
    totalReportedComments: metaInsights?.comments ?? params.reportedComments ?? params.fallbackMetrics?.comments ?? null,
  });

  return {
    success: true,
    postUrl,
    platform,
    mediaId: validMediaId,
    metrics: {
      views: metaInsights?.views ?? params.fallbackMetrics?.views ?? null,
      reach: metaInsights?.reach ?? null,
      likes: metaInsights?.likes ?? params.fallbackMetrics?.likes ?? null,
      comments:
        metaInsights?.comments ??
        params.fallbackMetrics?.comments ??
        (commentAnalysis.totalComments > 0 ? commentAnalysis.totalComments : null),
      saved: metaInsights?.saved ?? null,
      shares: metaInsights?.shares ?? params.fallbackMetrics?.shares ?? null,
      profileVisits: metaInsights?.profileVisits ?? null,
      bioLinkClicks: metaInsights?.bioLinkClicks ?? null,
      follows: metaInsights?.follows ?? null,
      avgWatchTimeSeconds: metaInsights?.avgWatchTimeSeconds ?? null,
      profileActivityBreakdown: metaInsights?.profileActivityBreakdown ?? {},
    },
    insightsProblem:
      platform === "tiktok"
        ? "TikTok belum menyediakan statistik per postingan secara otomatis; data tayangan, suka, komentar, dan bagikan berasal dari Ekstensi Chrome."
        : !validMediaId
          ? "Akun Instagram postingan ini belum tersambung ke Meta Business Portfolio, jadi simpan, kunjungan profil, dan komentar langsung belum terbaca otomatis."
          : (metaInsights?.problem ?? null),
    commentsProblem: metaCommentsRes?.problem ?? null,
    commentAnalysis,
  };
}

/** Validasi sederhana bahwa string adalah OutletKey yang sah. */
export function resolveOutletChoiceParam(raw: string | null): OutletChoice {
  if (!raw || raw === "all") return "all";
  return isOutletKey(raw) ? raw : "all";
}
