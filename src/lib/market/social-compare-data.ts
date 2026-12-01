/**
 * Loader murni ter-cache untuk Perbandingan Sosmed Kompetitor (`GET /api/market-intelligence/social-compare`).
 *
 * Seluruh agregasi metrik postingan dan sentimen komentar dijalankan di PostgreSQL lewat CTE
 * `AS MATERIALIZED` (`db.$queryRaw`) agar `description::jsonb` hanya diurai sekali per baris
 * dan egress per permintaan tetap ringkas (~15-115 KB). Mematuhi aturan Zero Mock, Zero Hardcode,
 * Zero Fallback, bebas nama mesin AI, dan bebas data omset operasional.
 */
import "server-only";
import { cache } from "react";
import { stripAiModelMentions } from "@/lib/ai/market-analyst";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { rangeLabel, wibDay, wibDayStart } from "@/lib/market/date-range";
import { IG_RESERVED_PATHS } from "@/lib/market/instagram-url";
import {
  CRAWLED_FOLLOWERS,
  CRAWLED_POSTS_SOURCE,
  followerKey,
  INSTAGRAM_ACCOUNTS,
  OFFICIAL_SOCIAL_ACCOUNTS,
  TIKTOK_ACCOUNTS,
} from "@/lib/market/marketing-sosmed";
import { isOutletKey, OUTLET_KEYS, OUTLET_PLACE_IDS, SOCIAL_POST_CATEGORY, type OutletKey } from "@/lib/market/outlet-filters";
import { isOwnCompetitorName, OWN_TEAM_SOURCE } from "@/lib/market/own-promos";
import { OWN_SOCIAL_POST_CATEGORY } from "@/lib/market/promo-radar";
import { visibleThemes } from "@/lib/market/review-outlet-tagger";
import { httpsUrlOrNull, isSyntheticTestSocialUrl } from "@/lib/market/social-feed";
import {
  OUTLET_LABELS,
  type CompetitorSocialComparison,
  type OutletChoice,
  type SocialCompareAccountScope,
  type SocialCompareCommentSentiment,
  type SocialCompareEntityRow,
  type SocialComparePlatform,
  type SocialComparePlatformMetrics,
  type SocialCompareSamplePost,
} from "@/lib/marketing/market-intelligence-types";
import { stripLoneSurrogates, truncateText } from "@/lib/text/safe-truncate";

const DAY_MS = 86_400_000;
const MAX_CAPTION_LEN = 220;
const MAX_TOP_THEMES = 5;
const CACHE_VERSION = "v1";

const VALID_POST_TYPES = new Set<SocialCompareSamplePost["postType"]>([
  "reels",
  "feed",
  "carousel",
  "tiktok_video",
  "story",
]);

const AI_RESIDUAL_RE = /\b(?:gemini|flash[- ]?lite|claude|openai|chatgpt|gpt|llm)\b|outlet-dibaca-gemini/gi;

const PLACE_ID_TO_OUTLET = new Map<string, OutletKey>(
  (Object.entries(OUTLET_PLACE_IDS) as [OutletKey, string][]).map(([outletKey, placeId]) => [placeId, outletKey]),
);

interface ActiveCompetitorRow {
  id: string;
  name: string;
  placeId: string | null;
  outlets: string[];
  compsetRole: string | null;
  roadKm: number | null;
  parentId: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
}

interface AggregatedPostStatsRow {
  entity_key: string;
  platform: string;
  synced_posts_total: number;
  posts_in_period: number;
  earliest_post_at: string | Date | null;
  latest_post_at: string | Date | null;
  last_synced_at: string | Date | null;
  followers: number | null;
  followers_observed_at: string | Date | null;
  profile_posts_total: number | null;
  account: string | null;
  period_avg_likes: number | null;
  period_avg_views: number | null;
  period_avg_comments: number | null;
  period_avg_shares: number | null;
  period_likes_counted: number;
  period_views_counted: number;
  period_comments_counted: number;
  period_er_views_pct: number | null;
  all_avg_likes: number | null;
  all_avg_views: number | null;
  all_avg_comments: number | null;
  all_avg_shares: number | null;
  all_likes_counted: number;
  all_views_counted: number;
  all_comments_counted: number;
  all_er_views_pct: number | null;
}

interface OwnAccountSnapshotRow {
  platform: string;
  account: string;
  followers: number | null;
  followers_observed_at: string | Date | null;
  profile_posts_total: number | null;
}

interface SamplePostRow {
  entity_key: string;
  id: string;
  platform: string;
  post_type: string | null;
  starts_at: string | Date;
  source_url: string;
  caption_raw: string;
  image_url: string | null;
  likes: number | null;
  views: number | null;
  comments: number | null;
  shares: number | null;
}

interface CompetitorBatchResultRow {
  stats: AggregatedPostStatsRow[] | null;
  samples: SamplePostRow[] | null;
}

interface OwnBatchResultRow {
  stats: AggregatedPostStatsRow[] | null;
  snapshots: OwnAccountSnapshotRow[] | null;
  samples: SamplePostRow[] | null;
}

interface CommentCountRow {
  competitor_id: string;
  total_all_time: number;
  total_in_period: number;
  positive: number;
  neutral: number;
  negative: number;
}

interface CommentThemeRow {
  competitor_id: string;
  theme: string;
  cnt: number;
}

function round1(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

function round2(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toIsoOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toWibDayOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : wibDay(d);
}

function normalizeHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^@+/, "").toLowerCase();
  return clean || null;
}

function extractHandleFromProfileUrl(rawUrl: string | null | undefined, platform: SocialComparePlatform): string | null {
  const safe = httpsUrlOrNull(rawUrl);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    if (platform === "instagram" && host.includes("instagram.com")) {
      const first = normalizeHandle(segments[0]);
      if (!first || IG_RESERVED_PATHS.has(first)) return null;
      return first;
    }
    if (platform === "tiktok" && host.includes("tiktok.com")) {
      return normalizeHandle(segments[0]);
    }
    return null;
  } catch {
    return null;
  }
}

function defaultProfileUrl(platform: SocialComparePlatform, handle: string | null): string | null {
  if (!handle) return null;
  return platform === "instagram" ? `https://www.instagram.com/${handle}/` : `https://www.tiktok.com/@${handle}`;
}

function cleanPublicSocialText(raw: string): string {
  return stripAiModelMentions(stripLoneSurrogates(raw).replace(/outlet-dibaca-gemini/gi, ""))
    .replace(AI_RESIDUAL_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatCaptionExcerpt(raw: string): string {
  const cleaned = cleanPublicSocialText(raw);
  if (cleaned.length <= MAX_CAPTION_LEN) return cleaned;
  return `${truncateText(cleaned, MAX_CAPTION_LEN - 1).trimEnd()}…`;
}

function normalizePostType(
  rawType: string | null,
  platform: SocialComparePlatform,
  postUrl: string,
): SocialCompareSamplePost["postType"] {
  if (rawType && VALID_POST_TYPES.has(rawType as SocialCompareSamplePost["postType"])) {
    return rawType as SocialCompareSamplePost["postType"];
  }
  if (platform === "tiktok") return "tiktok_video";
  if (/\/reels?\//i.test(postUrl)) return "reels";
  return "feed";
}

function computeEngagementByFollowersPct(
  avgLikes: number | null,
  avgComments: number | null,
  followers: number | null,
): number | null {
  if (avgLikes === null || followers === null || followers <= 0) return null;
  return round2(((avgLikes + (avgComments ?? 0)) / followers) * 100);
}

function numericMedian(values: readonly number[], decimals = 2): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const factor = 10 ** decimals;
  return Math.round(raw * factor) / factor;
}

function buildEmptyPlatformMetrics(
  platform: SocialComparePlatform,
  handle: string | null,
  profileUrl: string | null,
  followers: number | null = null,
  followersObservedAt: string | null = null,
  profilePostsTotal: number | null = null,
): SocialComparePlatformMetrics {
  return {
    platform,
    handle,
    profileUrl,
    followers,
    followersObservedAt,
    profilePostsTotal,
    syncedPostsTotal: 0,
    postsInPeriod: 0,
    earliestPostDate: null,
    latestPostDate: null,
    lastSyncedAt: null,
    periodMetrics: {
      avgLikes: null,
      avgViews: null,
      avgComments: null,
      avgShares: null,
      likesCounted: 0,
      viewsCounted: 0,
      commentsCounted: 0,
      engagementRateByFollowersPct: null,
      engagementRateByViewsPct: null,
    },
    allTimeMetrics: {
      avgLikes: null,
      avgViews: null,
      avgComments: null,
      avgShares: null,
      likesCounted: 0,
      viewsCounted: 0,
      commentsCounted: 0,
      engagementRateByFollowersPct: null,
      engagementRateByViewsPct: null,
    },
  };
}

function buildPlatformMetricsFromAgg(
  platform: SocialComparePlatform,
  agg: AggregatedPostStatsRow | undefined,
  opts: {
    handle: string | null;
    profileUrl: string | null;
    overrideFollowers?: {
      followers: number | null;
      followersObservedAt: string | null;
      profilePostsTotal: number | null;
    };
  },
): SocialComparePlatformMetrics {
  const followers =
    opts.overrideFollowers !== undefined
      ? opts.overrideFollowers.followers
      : toFiniteNumberOrNull(agg?.followers);
  const followersObservedAt =
    opts.overrideFollowers !== undefined
      ? opts.overrideFollowers.followersObservedAt
      : toIsoOrNull(agg?.followers_observed_at);
  const profilePostsTotal =
    opts.overrideFollowers !== undefined
      ? opts.overrideFollowers.profilePostsTotal
      : toFiniteNumberOrNull(agg?.profile_posts_total);

  if (!agg || Number(agg.synced_posts_total) <= 0) {
    return buildEmptyPlatformMetrics(
      platform,
      opts.handle,
      opts.profileUrl,
      followers,
      followersObservedAt,
      profilePostsTotal,
    );
  }

  const pAvgLikes = toFiniteNumberOrNull(agg.period_avg_likes);
  const pAvgViews = toFiniteNumberOrNull(agg.period_avg_views);
  const pAvgComments = toFiniteNumberOrNull(agg.period_avg_comments);
  const pAvgShares = toFiniteNumberOrNull(agg.period_avg_shares);
  const aAvgLikes = toFiniteNumberOrNull(agg.all_avg_likes);
  const aAvgViews = toFiniteNumberOrNull(agg.all_avg_views);
  const aAvgComments = toFiniteNumberOrNull(agg.all_avg_comments);
  const aAvgShares = toFiniteNumberOrNull(agg.all_avg_shares);

  return {
    platform,
    handle: opts.handle,
    profileUrl: opts.profileUrl,
    followers,
    followersObservedAt,
    profilePostsTotal,
    syncedPostsTotal: Number(agg.synced_posts_total) || 0,
    postsInPeriod: Number(agg.posts_in_period) || 0,
    earliestPostDate: toWibDayOrNull(agg.earliest_post_at),
    latestPostDate: toWibDayOrNull(agg.latest_post_at),
    lastSyncedAt: toIsoOrNull(agg.last_synced_at),
    periodMetrics: {
      avgLikes: round1(pAvgLikes),
      avgViews: round1(pAvgViews),
      avgComments: round1(pAvgComments),
      avgShares: round1(pAvgShares),
      likesCounted: Number(agg.period_likes_counted) || 0,
      viewsCounted: Number(agg.period_views_counted) || 0,
      commentsCounted: Number(agg.period_comments_counted) || 0,
      engagementRateByFollowersPct: computeEngagementByFollowersPct(pAvgLikes, pAvgComments, followers),
      engagementRateByViewsPct: round2(toFiniteNumberOrNull(agg.period_er_views_pct)),
    },
    allTimeMetrics: {
      avgLikes: round1(aAvgLikes),
      avgViews: round1(aAvgViews),
      avgComments: round1(aAvgComments),
      avgShares: round1(aAvgShares),
      likesCounted: Number(agg.all_likes_counted) || 0,
      viewsCounted: Number(agg.all_views_counted) || 0,
      commentsCounted: Number(agg.all_comments_counted) || 0,
      engagementRateByFollowersPct: computeEngagementByFollowersPct(aAvgLikes, aAvgComments, followers),
      engagementRateByViewsPct: round2(toFiniteNumberOrNull(agg.all_er_views_pct)),
    },
  };
}

function buildCommentSentiment(
  countRow: CommentCountRow | undefined,
  themeRows: readonly CommentThemeRow[],
): SocialCompareCommentSentiment {
  const totalAllTime = Number(countRow?.total_all_time) || 0;
  const totalInPeriod = Number(countRow?.total_in_period) || 0;
  const positive = Number(countRow?.positive) || 0;
  const neutral = Number(countRow?.neutral) || 0;
  const negative = Number(countRow?.negative) || 0;

  const mergedThemes = new Map<string, number>();
  for (const row of themeRows) {
    const allowed = visibleThemes([row.theme]);
    if (allowed.length === 0) continue;
    const clean = cleanPublicSocialText(allowed[0]);
    if (!clean || clean.includes(":")) continue;
    mergedThemes.set(clean, (mergedThemes.get(clean) ?? 0) + (Number(row.cnt) || 0));
  }

  const topThemes = [...mergedThemes.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, MAX_TOP_THEMES)
    .map(([theme, count]) => ({ theme, count }));

  return {
    totalAllTime,
    totalInPeriod,
    positive,
    neutral,
    negative,
    positiveRatioPct: totalAllTime > 0 ? round1((positive / totalAllTime) * 100) : null,
    topThemes,
  };
}

function mapSamplePosts(rows: readonly SamplePostRow[], limit: number): SocialCompareSamplePost[] {
  const result: SocialCompareSamplePost[] = [];
  for (const row of rows) {
    if (result.length >= limit) break;
    const postUrl = httpsUrlOrNull(row.source_url);
    if (!postUrl || isSyntheticTestSocialUrl(postUrl)) continue;
    const postedAt = toWibDayOrNull(row.starts_at);
    if (!postedAt) continue;
    const platform: SocialComparePlatform = row.platform === "tiktok" ? "tiktok" : "instagram";
    result.push({
      id: row.id,
      platform,
      postType: normalizePostType(row.post_type, platform, postUrl),
      postedAt,
      postUrl,
      captionExcerpt: formatCaptionExcerpt(row.caption_raw ?? ""),
      imageUrl: httpsUrlOrNull(row.image_url),
      likes: toFiniteNumberOrNull(row.likes),
      views: toFiniteNumberOrNull(row.views),
      comments: toFiniteNumberOrNull(row.comments),
      shares: toFiniteNumberOrNull(row.shares),
    });
  }
  return result;
}

function resolveOwnPrimaryHandle(outletKey: OutletKey, platform: SocialComparePlatform): {
  handle: string | null;
  profileUrl: string | null;
  isDedicated: boolean;
} {
  if (platform === "instagram") {
    const dedicated = INSTAGRAM_ACCOUNTS.find((a) => a.outlet === outletKey);
    const parent = INSTAGRAM_ACCOUNTS.find((a) => a.outlet === null);
    const handle = normalizeHandle(dedicated?.username ?? parent?.username);
    const official = OFFICIAL_SOCIAL_ACCOUNTS.find(
      (a) => a.platform === "instagram" && normalizeHandle(a.label) === handle,
    );
    return {
      handle,
      profileUrl: httpsUrlOrNull(official?.url) ?? defaultProfileUrl("instagram", handle),
      isDedicated: Boolean(dedicated),
    };
  }

  const dedicated = TIKTOK_ACCOUNTS.find((a) => a.outlet === outletKey);
  const parent = TIKTOK_ACCOUNTS.find((a) => a.outlet === "resort");
  const handle = normalizeHandle(dedicated?.username ?? parent?.username);
  const official = OFFICIAL_SOCIAL_ACCOUNTS.find(
    (a) => a.platform === "tiktok" && normalizeHandle(a.label) === handle,
  );
  return {
    handle,
    profileUrl: httpsUrlOrNull(official?.url) ?? defaultProfileUrl("tiktok", handle),
    isDedicated: Boolean(dedicated),
  };
}

function hasPlatformData(metrics: SocialComparePlatformMetrics): boolean {
  return metrics.syncedPostsTotal > 0 || metrics.followers !== null;
}

function competitorScopeRank(row: SocialCompareEntityRow): number {
  if (row.accountScope === "direct") {
    return hasPlatformData(row.instagram) || hasPlatformData(row.tiktok) ? 0 : 1;
  }
  if (row.accountScope === "parent_hotel") return 2;
  return 3;
}

function compareCompetitorRows(a: SocialCompareEntityRow, b: SocialCompareEntityRow): number {
  const scopeDiff = competitorScopeRank(a) - competitorScopeRank(b);
  if (scopeDiff !== 0) return scopeDiff;

  const igFolDiff = (b.instagram.followers ?? -1) - (a.instagram.followers ?? -1);
  if (igFolDiff !== 0) return igFolDiff;

  const ttFolDiff = (b.tiktok.followers ?? -1) - (a.tiktok.followers ?? -1);
  if (ttFolDiff !== 0) return ttFolDiff;

  const periodDiff =
    b.instagram.postsInPeriod + b.tiktok.postsInPeriod - (a.instagram.postsInPeriod + a.tiktok.postsInPeriod);
  if (periodDiff !== 0) return periodDiff;

  const syncedDiff =
    b.instagram.syncedPostsTotal + b.tiktok.syncedPostsTotal - (a.instagram.syncedPostsTotal + a.tiktok.syncedPostsTotal);
  if (syncedDiff !== 0) return syncedDiff;

  return a.name.localeCompare(b.name, "id");
}

/**
 * Satu kali pindai `AS MATERIALIZED` atas postingan sosmed kompetitor aktif:
 * menghasilkan agregat metrik periode/sepanjang-waktu DAN sampel postingan terbaru sekaligus.
 */
async function queryCompetitorBatch(
  allNeededIds: readonly string[],
  directSampleIds: readonly string[],
  periodFrom: Date,
  periodTo: Date,
  limitPerEntity: number,
): Promise<{ stats: AggregatedPostStatsRow[]; samples: SamplePostRow[] }> {
  if (allNeededIds.length === 0) return { stats: [], samples: [] };
  const sqlLimit = limitPerEntity + 4;
  const rows = await db.$queryRaw<CompetitorBatchResultRow[]>`
    WITH parsed AS MATERIALIZED (
      SELECT
        cp.id::text AS id,
        cp."competitorId"::text AS entity_key,
        cp.title,
        cp."sourceUrl",
        cp."imageUrl",
        cp."startsAt",
        cp."capturedAt",
        cp.source,
        CASE
          WHEN cp.description IS NOT NULL
            AND left(btrim(cp.description, E' \t\r\n'), 1) = '{'
            AND pg_input_is_valid(cp.description, 'jsonb')
          THEN cp.description::jsonb
          ELSE '{}'::jsonb
        END AS j,
        CASE
          WHEN cp."sourceUrl" ~* '^https://(?:www\.|m\.)?instagram\.com/'
          THEN substring(split_part(cp."sourceUrl", '?', 1) FROM '/(?:p|reels?)/([A-Za-z0-9_-]+)/?$')
          ELSE NULL
        END AS ig_code
      FROM "CompetitorPromotion" cp
      JOIN "Competitor" c ON c.id = cp."competitorId"
      WHERE c.active = true
        AND cp."competitorId" = ANY(${allNeededIds}::uuid[])
        AND cp.category = ${SOCIAL_POST_CATEGORY}
        AND cp."sourceUrl" IS NOT NULL
        AND cp."sourceUrl" ~* '^https://'
        AND NOT (cp."sourceUrl" ~* '(^|/)(Batch[12][0-9]{6,}|uji-[a-z0-9-]+|test-d10-[0-9]+|UjiDedupShift[0-9]+|FtBatch[0-9]+[A-Za-z0-9]*)(/|$)')
        AND NOT (cp."sourceUrl" ~* '^https://(localhost|127\.0\.0\.1|([a-z0-9-]+\.)?example\.com)(:|/|$)')
    ),
    extracted AS MATERIALIZED (
      SELECT
        id,
        entity_key,
        CASE
          WHEN lower(coalesce(j->>'platform', source)) LIKE '%tiktok%' THEN 'tiktok'
          WHEN lower(coalesce(j->>'platform', source)) LIKE '%facebook%' THEN 'facebook'
          ELSE 'instagram'
        END AS platform,
        CASE WHEN ig_code IS NOT NULL THEN 'ig:' || ig_code ELSE "sourceUrl" END AS dedup_key,
        "sourceUrl" AS source_url,
        coalesce(
          nullif(btrim("imageUrl"), ''),
          nullif(btrim(j->>'imageUrl'), ''),
          nullif(btrim(j->>'thumbnailUrl'), '')
        ) AS image_url,
        "startsAt" AS starts_at,
        "capturedAt" AS captured_at,
        j->>'postType' AS post_type,
        left(coalesce(nullif(btrim(j->>'caption'), ''), title, ''), 420) AS caption_raw,
        CASE WHEN jsonb_typeof(j->'metrics'->'likes') = 'number' THEN (j->'metrics'->>'likes')::double precision END AS likes,
        CASE WHEN jsonb_typeof(j->'metrics'->'views') = 'number' THEN (j->'metrics'->>'views')::double precision END AS views,
        CASE WHEN jsonb_typeof(j->'metrics'->'comments') = 'number' THEN (j->'metrics'->>'comments')::double precision END AS comments,
        CASE WHEN jsonb_typeof(j->'metrics'->'shares') = 'number' THEN (j->'metrics'->>'shares')::double precision END AS shares,
        CASE WHEN jsonb_typeof(j->'followers') = 'number' THEN (j->>'followers')::int END AS followers,
        CASE WHEN jsonb_typeof(j->'profilePostsTotal') = 'number' THEN (j->>'profilePostsTotal')::int END AS profile_posts_total,
        nullif(lower(ltrim(btrim(coalesce(j->>'account', '')), '@')), '') AS account
      FROM parsed
      WHERE NOT ("sourceUrl" ~* '^https://(?:www\.|m\.)?instagram\.com/')
        OR (ig_code IS NOT NULL AND char_length(ig_code) BETWEEN 8 AND 16)
    ),
    deduped AS MATERIALIZED (
      SELECT DISTINCT ON (entity_key, platform, dedup_key)
        id,
        entity_key,
        platform,
        source_url,
        image_url,
        starts_at,
        captured_at,
        post_type,
        caption_raw,
        likes,
        views,
        comments,
        shares,
        followers,
        profile_posts_total,
        account,
        (starts_at >= ${periodFrom} AND starts_at <= ${periodTo}) AS in_period
      FROM extracted
      WHERE platform IN ('instagram', 'tiktok')
      ORDER BY entity_key, platform, dedup_key, captured_at DESC, starts_at DESC
    ),
    stats_cte AS (
      SELECT
        entity_key,
        platform,
        COUNT(*)::int AS synced_posts_total,
        COUNT(*) FILTER (WHERE in_period)::int AS posts_in_period,
        MIN(starts_at) AS earliest_post_at,
        MAX(starts_at) AS latest_post_at,
        MAX(captured_at) AS last_synced_at,
        (ARRAY_AGG(followers ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers,
        (ARRAY_AGG(captured_at ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers_observed_at,
        (ARRAY_AGG(profile_posts_total ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE profile_posts_total IS NOT NULL))[1] AS profile_posts_total,
        (ARRAY_AGG(account ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE account IS NOT NULL))[1] AS account,
        AVG(likes) FILTER (WHERE in_period AND likes IS NOT NULL) AS period_avg_likes,
        AVG(views) FILTER (WHERE in_period AND views IS NOT NULL) AS period_avg_views,
        AVG(comments) FILTER (WHERE in_period AND comments IS NOT NULL) AS period_avg_comments,
        AVG(shares) FILTER (WHERE in_period AND shares IS NOT NULL) AS period_avg_shares,
        COUNT(likes) FILTER (WHERE in_period AND likes IS NOT NULL)::int AS period_likes_counted,
        COUNT(views) FILTER (WHERE in_period AND views IS NOT NULL)::int AS period_views_counted,
        COUNT(comments) FILTER (WHERE in_period AND comments IS NOT NULL)::int AS period_comments_counted,
        AVG(((coalesce(likes, 0) + coalesce(comments, 0) + coalesce(shares, 0)) / views) * 100.0)
          FILTER (WHERE in_period AND views IS NOT NULL AND views > 0) AS period_er_views_pct,
        AVG(likes) FILTER (WHERE likes IS NOT NULL) AS all_avg_likes,
        AVG(views) FILTER (WHERE views IS NOT NULL) AS all_avg_views,
        AVG(comments) FILTER (WHERE comments IS NOT NULL) AS all_avg_comments,
        AVG(shares) FILTER (WHERE shares IS NOT NULL) AS all_avg_shares,
        COUNT(likes) FILTER (WHERE likes IS NOT NULL)::int AS all_likes_counted,
        COUNT(views) FILTER (WHERE views IS NOT NULL)::int AS all_views_counted,
        COUNT(comments) FILTER (WHERE comments IS NOT NULL)::int AS all_comments_counted,
        AVG(((coalesce(likes, 0) + coalesce(comments, 0) + coalesce(shares, 0)) / views) * 100.0)
          FILTER (WHERE views IS NOT NULL AND views > 0) AS all_er_views_pct
      FROM deduped
      GROUP BY entity_key, platform
    ),
    ranked_samples AS (
      SELECT
        entity_key,
        id,
        platform,
        post_type,
        starts_at,
        source_url,
        caption_raw,
        image_url,
        likes,
        views,
        comments,
        shares,
        ROW_NUMBER() OVER (PARTITION BY entity_key ORDER BY starts_at DESC, captured_at DESC) AS rn
      FROM deduped
      WHERE starts_at <= ${periodTo}
        AND entity_key = ANY(${directSampleIds}::text[])
    )
    SELECT
      coalesce((SELECT jsonb_agg(row_to_json(s)) FROM stats_cte s), '[]'::jsonb) AS stats,
      coalesce(
        (
          SELECT jsonb_agg(row_to_json(r) ORDER BY r.entity_key, r.rn)
          FROM ranked_samples r
          WHERE r.rn <= ${sqlLimit}
        ),
        '[]'::jsonb
      ) AS samples
  `;
  return {
    stats: rows[0]?.stats ?? [],
    samples: rows[0]?.samples ?? [],
  };
}

/**
 * Satu kali pindai `AS MATERIALIZED` atas postingan sosmed resmi Sanghyang:
 * menghasilkan agregat per outlet, potret pengikut terbaru per akun resmi, dan sampel postingan terbaru sekaligus.
 */
async function queryOwnBatch(
  outletKeys: readonly OutletKey[],
  periodFrom: Date,
  periodTo: Date,
  limitPerEntity: number,
): Promise<{
  stats: AggregatedPostStatsRow[];
  snapshots: OwnAccountSnapshotRow[];
  samples: SamplePostRow[];
}> {
  if (outletKeys.length === 0) return { stats: [], snapshots: [], samples: [] };
  const sqlLimit = limitPerEntity + 4;
  const rows = await db.$queryRaw<OwnBatchResultRow[]>`
    WITH parsed AS MATERIALIZED (
      SELECT
        cp.id::text AS id,
        c."placeId",
        cp.title,
        cp."sourceUrl",
        cp."imageUrl",
        cp."startsAt",
        cp."capturedAt",
        cp.source,
        CASE
          WHEN cp.description IS NOT NULL
            AND left(btrim(cp.description, E' \t\r\n'), 1) = '{'
            AND pg_input_is_valid(cp.description, 'jsonb')
          THEN cp.description::jsonb
          ELSE '{}'::jsonb
        END AS j,
        CASE
          WHEN cp."sourceUrl" ~* '^https://(?:www\.|m\.)?instagram\.com/'
          THEN substring(split_part(cp."sourceUrl", '?', 1) FROM '/(?:p|reels?)/([A-Za-z0-9_-]+)/?$')
          ELSE NULL
        END AS ig_code
      FROM "CompetitorPromotion" cp
      JOIN "Competitor" c ON c.id = cp."competitorId"
      WHERE c.active = true
        AND cp.category = ${OWN_SOCIAL_POST_CATEGORY}
        AND cp.source <> ${OWN_TEAM_SOURCE}
        AND cp."sourceUrl" IS NOT NULL
        AND cp."sourceUrl" ~* '^https://'
        AND NOT (cp."sourceUrl" ~* '(^|/)(Batch[12][0-9]{6,}|uji-[a-z0-9-]+|test-d10-[0-9]+|UjiDedupShift[0-9]+|FtBatch[0-9]+[A-Za-z0-9]*)(/|$)')
        AND NOT (cp."sourceUrl" ~* '^https://(localhost|127\.0\.0\.1|([a-z0-9-]+\.)?example\.com)(:|/|$)')
    ),
    extracted AS MATERIALIZED (
      SELECT
        id,
        CASE
          WHEN (j->>'outletKey') = ANY(${OUTLET_KEYS as unknown as string[]}::text[]) THEN j->>'outletKey'
          WHEN "placeId" = 'sunset_grill_sanghyang' THEN 'sunset-grill'
          WHEN "placeId" = 'dragon_beach_club_sanghyang' THEN 'dragon-beach-club'
          WHEN "placeId" = 'dbistro_sanghyang' THEN 'dbistro'
          WHEN "placeId" = 'dbar_sanghyang' THEN 'dbar'
          WHEN "placeId" = 'dspa_sanghyang' THEN 'dspa'
          WHEN "placeId" = 'sanghyang' THEN 'resort'
          ELSE NULL
        END AS entity_key,
        CASE
          WHEN lower(coalesce(j->>'platform', source)) LIKE '%tiktok%' THEN 'tiktok'
          WHEN lower(coalesce(j->>'platform', source)) LIKE '%facebook%' THEN 'facebook'
          ELSE 'instagram'
        END AS platform,
        nullif(lower(ltrim(btrim(coalesce(j->>'account', '')), '@')), '') AS account,
        CASE WHEN ig_code IS NOT NULL THEN 'ig:' || ig_code ELSE "sourceUrl" END AS dedup_key,
        "sourceUrl" AS source_url,
        coalesce(
          nullif(btrim("imageUrl"), ''),
          nullif(btrim(j->>'imageUrl'), ''),
          nullif(btrim(j->>'thumbnailUrl'), '')
        ) AS image_url,
        "startsAt" AS starts_at,
        "capturedAt" AS captured_at,
        j->>'postType' AS post_type,
        left(coalesce(nullif(btrim(j->>'caption'), ''), title, ''), 420) AS caption_raw,
        CASE WHEN jsonb_typeof(j->'metrics'->'likes') = 'number' THEN (j->'metrics'->>'likes')::double precision END AS likes,
        CASE WHEN jsonb_typeof(j->'metrics'->'views') = 'number' THEN (j->'metrics'->>'views')::double precision END AS views,
        CASE WHEN jsonb_typeof(j->'metrics'->'comments') = 'number' THEN (j->'metrics'->>'comments')::double precision END AS comments,
        CASE WHEN jsonb_typeof(j->'metrics'->'shares') = 'number' THEN (j->'metrics'->>'shares')::double precision END AS shares,
        CASE WHEN jsonb_typeof(j->'followers') = 'number' THEN (j->>'followers')::int END AS followers,
        CASE WHEN jsonb_typeof(j->'profilePostsTotal') = 'number' THEN (j->>'profilePostsTotal')::int END AS profile_posts_total
      FROM parsed
      WHERE NOT ("sourceUrl" ~* '^https://(?:www\.|m\.)?instagram\.com/')
        OR (ig_code IS NOT NULL AND char_length(ig_code) BETWEEN 8 AND 16)
    ),
    valid_own AS MATERIALIZED (
      SELECT *
      FROM extracted
      WHERE platform IN ('instagram', 'tiktok')
        AND account IS NOT NULL
    ),
    snapshots_cte AS (
      SELECT
        platform,
        account,
        (ARRAY_AGG(followers ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers,
        (ARRAY_AGG(captured_at ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers_observed_at,
        (ARRAY_AGG(profile_posts_total ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE profile_posts_total IS NOT NULL))[1] AS profile_posts_total
      FROM valid_own
      GROUP BY platform, account
    ),
    deduped AS MATERIALIZED (
      SELECT DISTINCT ON (entity_key, platform, dedup_key)
        id,
        entity_key,
        platform,
        account,
        source_url,
        image_url,
        starts_at,
        captured_at,
        post_type,
        caption_raw,
        likes,
        views,
        comments,
        shares,
        followers,
        profile_posts_total,
        (starts_at >= ${periodFrom} AND starts_at <= ${periodTo}) AS in_period
      FROM valid_own
      WHERE entity_key = ANY(${outletKeys as unknown as string[]}::text[])
      ORDER BY entity_key, platform, dedup_key, captured_at DESC, starts_at DESC
    ),
    stats_cte AS (
      SELECT
        entity_key,
        platform,
        COUNT(*)::int AS synced_posts_total,
        COUNT(*) FILTER (WHERE in_period)::int AS posts_in_period,
        MIN(starts_at) AS earliest_post_at,
        MAX(starts_at) AS latest_post_at,
        MAX(captured_at) AS last_synced_at,
        (ARRAY_AGG(followers ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers,
        (ARRAY_AGG(captured_at ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers_observed_at,
        (ARRAY_AGG(profile_posts_total ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE profile_posts_total IS NOT NULL))[1] AS profile_posts_total,
        (ARRAY_AGG(account ORDER BY captured_at DESC, starts_at DESC) FILTER (WHERE account IS NOT NULL))[1] AS account,
        AVG(likes) FILTER (WHERE in_period AND likes IS NOT NULL) AS period_avg_likes,
        AVG(views) FILTER (WHERE in_period AND views IS NOT NULL) AS period_avg_views,
        AVG(comments) FILTER (WHERE in_period AND comments IS NOT NULL) AS period_avg_comments,
        AVG(shares) FILTER (WHERE in_period AND shares IS NOT NULL) AS period_avg_shares,
        COUNT(likes) FILTER (WHERE in_period AND likes IS NOT NULL)::int AS period_likes_counted,
        COUNT(views) FILTER (WHERE in_period AND views IS NOT NULL)::int AS period_views_counted,
        COUNT(comments) FILTER (WHERE in_period AND comments IS NOT NULL)::int AS period_comments_counted,
        AVG(((coalesce(likes, 0) + coalesce(comments, 0) + coalesce(shares, 0)) / views) * 100.0)
          FILTER (WHERE in_period AND views IS NOT NULL AND views > 0) AS period_er_views_pct,
        AVG(likes) FILTER (WHERE likes IS NOT NULL) AS all_avg_likes,
        AVG(views) FILTER (WHERE views IS NOT NULL) AS all_avg_views,
        AVG(comments) FILTER (WHERE comments IS NOT NULL) AS all_avg_comments,
        AVG(shares) FILTER (WHERE shares IS NOT NULL) AS all_avg_shares,
        COUNT(likes) FILTER (WHERE likes IS NOT NULL)::int AS all_likes_counted,
        COUNT(views) FILTER (WHERE views IS NOT NULL)::int AS all_views_counted,
        COUNT(comments) FILTER (WHERE comments IS NOT NULL)::int AS all_comments_counted,
        AVG(((coalesce(likes, 0) + coalesce(comments, 0) + coalesce(shares, 0)) / views) * 100.0)
          FILTER (WHERE views IS NOT NULL AND views > 0) AS all_er_views_pct
      FROM deduped
      GROUP BY entity_key, platform
    ),
    ranked_samples AS (
      SELECT
        entity_key,
        id,
        platform,
        post_type,
        starts_at,
        source_url,
        caption_raw,
        image_url,
        likes,
        views,
        comments,
        shares,
        ROW_NUMBER() OVER (PARTITION BY entity_key ORDER BY starts_at DESC, captured_at DESC) AS rn
      FROM deduped
      WHERE starts_at <= ${periodTo}
    )
    SELECT
      coalesce((SELECT jsonb_agg(row_to_json(s)) FROM stats_cte s), '[]'::jsonb) AS stats,
      coalesce((SELECT jsonb_agg(row_to_json(sn)) FROM snapshots_cte sn), '[]'::jsonb) AS snapshots,
      coalesce(
        (
          SELECT jsonb_agg(row_to_json(r) ORDER BY r.entity_key, r.rn)
          FROM ranked_samples r
          WHERE r.rn <= ${sqlLimit}
        ),
        '[]'::jsonb
      ) AS samples
  `;
  return {
    stats: rows[0]?.stats ?? [],
    snapshots: rows[0]?.snapshots ?? [],
    samples: rows[0]?.samples ?? [],
  };
}

async function queryCommentCounts(
  competitorIds: readonly string[],
  periodFrom: Date,
  periodTo: Date,
): Promise<CommentCountRow[]> {
  if (competitorIds.length === 0) return [];
  return db.$queryRaw<CommentCountRow[]>`
    SELECT
      cr."competitorId"::text AS competitor_id,
      COUNT(*)::int AS total_all_time,
      COUNT(*) FILTER (WHERE cr."reviewDate" >= ${periodFrom} AND cr."reviewDate" <= ${periodTo})::int AS total_in_period,
      COUNT(*) FILTER (WHERE cr.sentiment = 'positive')::int AS positive,
      COUNT(*) FILTER (WHERE cr.sentiment = 'neutral')::int AS neutral,
      COUNT(*) FILTER (WHERE cr.sentiment = 'negative')::int AS negative
    FROM "CompetitorReview" cr
    JOIN "Competitor" c ON c.id = cr."competitorId"
    WHERE c.active = true
      AND cr."archivedAt" IS NULL
      AND cr."competitorId" = ANY(${competitorIds}::uuid[])
      AND lower(cr.source) IN ('instagram', 'tiktok')
    GROUP BY cr."competitorId"
  `;
}

async function queryCommentThemes(competitorIds: readonly string[]): Promise<CommentThemeRow[]> {
  if (competitorIds.length === 0) return [];
  return db.$queryRaw<CommentThemeRow[]>`
    SELECT
      cr."competitorId"::text AS competitor_id,
      t AS theme,
      COUNT(*)::int AS cnt
    FROM "CompetitorReview" cr
    JOIN "Competitor" c ON c.id = cr."competitorId",
    unnest(cr.themes) AS t
    WHERE c.active = true
      AND cr."archivedAt" IS NULL
      AND cr."competitorId" = ANY(${competitorIds}::uuid[])
      AND lower(cr.source) IN ('instagram', 'tiktok')
      AND t <> 'outlet-dibaca-gemini'
      AND position(':' in t) = 0
    GROUP BY cr."competitorId", t
    ORDER BY cr."competitorId", cnt DESC, t ASC
  `;
}

async function buildSocialCompareData(
  outlet: OutletChoice,
  fromDay: string,
  toDay: string,
): Promise<CompetitorSocialComparison> {
  const start = wibDayStart(fromDay);
  const lastDayStart = wibDayStart(toDay);
  if (!start || !lastDayStart || lastDayStart < start) {
    throw new Error(`Rentang tanggal tidak sah: ${fromDay}..${toDay}`);
  }
  const periodFrom = start;
  const periodTo = new Date(lastDayStart.getTime() + DAY_MS - 1);
  const sampleLimit = outlet === "all" ? 3 : 5;

  const activeCompetitors = await db.$queryRaw<ActiveCompetitorRow[]>`
    SELECT
      id::text AS id,
      name,
      "placeId",
      outlets,
      "compsetRole",
      "roadKm",
      "parentId"::text AS "parentId",
      "instagramUrl",
      "tiktokUrl"
    FROM "Competitor"
    WHERE active = true
    ORDER BY name ASC
  `;

  const byId = new Map(activeCompetitors.map((c) => [c.id, c]));
  const ownByOutlet = new Map<OutletKey, ActiveCompetitorRow>();
  const rivalPool: ActiveCompetitorRow[] = [];

  for (const row of activeCompetitors) {
    const mappedOutlet = row.placeId ? PLACE_ID_TO_OUTLET.get(row.placeId) : undefined;
    if (mappedOutlet || isOwnCompetitorName(row.name)) {
      const key = mappedOutlet ?? (row.outlets.find((o) => isOutletKey(o)) as OutletKey | undefined);
      if (key) ownByOutlet.set(key, row);
      continue;
    }
    rivalPool.push(row);
  }

  const targetOwnOutlets: OutletKey[] = outlet === "all" ? [...OUTLET_KEYS] : [outlet];
  const selectedRivals =
    outlet === "all" ? rivalPool : rivalPool.filter((c) => c.outlets.includes(outlet));

  const rivalAndParentIds = new Set<string>();
  const directSampleCandidateIds = new Set<string>();
  for (const rival of selectedRivals) {
    rivalAndParentIds.add(rival.id);
    directSampleCandidateIds.add(rival.id);
    if (rival.parentId && byId.has(rival.parentId)) {
      rivalAndParentIds.add(rival.parentId);
    }
  }

  const commentTargetIds = new Set<string>();
  for (const key of targetOwnOutlets) {
    const ownComp = ownByOutlet.get(key);
    if (ownComp) commentTargetIds.add(ownComp.id);
  }
  for (const rival of selectedRivals) {
    commentTargetIds.add(rival.id);
  }

  const [compBatch, ownBatch, commentCountRows, commentThemeRows] = await Promise.all([
    queryCompetitorBatch([...rivalAndParentIds], [...directSampleCandidateIds], periodFrom, periodTo, sampleLimit),
    queryOwnBatch(targetOwnOutlets, periodFrom, periodTo, sampleLimit),
    queryCommentCounts([...commentTargetIds], periodFrom, periodTo),
    queryCommentThemes([...commentTargetIds]),
  ]);

  const compStatsMap = new Map<string, AggregatedPostStatsRow>();
  for (const row of compBatch.stats) {
    compStatsMap.set(`${row.entity_key}|${row.platform}`, row);
  }

  const ownStatsMap = new Map<string, AggregatedPostStatsRow>();
  for (const row of ownBatch.stats) {
    ownStatsMap.set(`${row.entity_key}|${row.platform}`, row);
  }

  const ownSnapshotMap = new Map<string, OwnAccountSnapshotRow>();
  for (const row of ownBatch.snapshots) {
    ownSnapshotMap.set(`${row.platform}|${row.account}`, row);
  }

  const compSamplesByEntity = new Map<string, SamplePostRow[]>();
  for (const row of compBatch.samples) {
    const bucket = compSamplesByEntity.get(row.entity_key) ?? [];
    bucket.push(row);
    compSamplesByEntity.set(row.entity_key, bucket);
  }

  const ownSamplesByOutlet = new Map<string, SamplePostRow[]>();
  for (const row of ownBatch.samples) {
    const bucket = ownSamplesByOutlet.get(row.entity_key) ?? [];
    bucket.push(row);
    ownSamplesByOutlet.set(row.entity_key, bucket);
  }

  const commentCountMap = new Map(commentCountRows.map((r) => [r.competitor_id, r]));
  const commentThemesMap = new Map<string, CommentThemeRow[]>();
  for (const row of commentThemeRows) {
    const bucket = commentThemesMap.get(row.competitor_id) ?? [];
    bucket.push(row);
    commentThemesMap.set(row.competitor_id, bucket);
  }

  const sanghyangRows: SocialCompareEntityRow[] = targetOwnOutlets.map((outletKey) => {
    const ownComp = ownByOutlet.get(outletKey);
    const igInfo = resolveOwnPrimaryHandle(outletKey, "instagram");
    const ttInfo = resolveOwnPrimaryHandle(outletKey, "tiktok");

    const igSnap = igInfo.handle ? ownSnapshotMap.get(`instagram|${igInfo.handle}`) : undefined;
    const ttSnap = ttInfo.handle ? ownSnapshotMap.get(`tiktok|${ttInfo.handle}`) : undefined;

    const crawledIgFollowers = igInfo.handle ? (CRAWLED_FOLLOWERS[followerKey("instagram", igInfo.handle)] ?? null) : null;
    const igFollowers = toFiniteNumberOrNull(igSnap?.followers) ?? crawledIgFollowers;
    const igFollowersObservedAt =
      toIsoOrNull(igSnap?.followers_observed_at) ?? (igFollowers !== null ? CRAWLED_POSTS_SOURCE.crawledAt : null);
    const igProfilePostsTotal = toFiniteNumberOrNull(igSnap?.profile_posts_total);

    const ttFollowers = toFiniteNumberOrNull(ttSnap?.followers);
    const ttFollowersObservedAt = toIsoOrNull(ttSnap?.followers_observed_at);
    const ttProfilePostsTotal = toFiniteNumberOrNull(ttSnap?.profile_posts_total);

    const igMetrics = buildPlatformMetricsFromAgg("instagram", ownStatsMap.get(`${outletKey}|instagram`), {
      handle: igInfo.handle,
      profileUrl: igInfo.profileUrl,
      overrideFollowers: {
        followers: igFollowers,
        followersObservedAt: igFollowersObservedAt,
        profilePostsTotal: igProfilePostsTotal,
      },
    });

    const ttMetrics = buildPlatformMetricsFromAgg("tiktok", ownStatsMap.get(`${outletKey}|tiktok`), {
      handle: ttInfo.handle,
      profileUrl: ttInfo.profileUrl,
      overrideFollowers: {
        followers: ttFollowers,
        followersObservedAt: ttFollowersObservedAt,
        profilePostsTotal: ttProfilePostsTotal,
      },
    });

    const accountScope: SocialCompareAccountScope = igInfo.isDedicated ? "own_outlet" : "own_parent";
    const commentSentiment = ownComp
      ? buildCommentSentiment(commentCountMap.get(ownComp.id), commentThemesMap.get(ownComp.id) ?? [])
      : buildCommentSentiment(undefined, []);

    return {
      entityId: `sanghyang:${outletKey}`,
      name: ownComp?.name ?? OUTLET_LABELS[outletKey] ?? outletKey,
      isSanghyang: true,
      compsetRole: "sanghyang",
      outlets: [outletKey],
      roadKm: 0,
      accountScope,
      parentHotelName: null,
      instagram: igMetrics,
      tiktok: ttMetrics,
      commentSentiment,
      latestPosts: mapSamplePosts(ownSamplesByOutlet.get(outletKey) ?? [], sampleLimit),
    };
  });

  const buildDirectCompetitorPlatform = (
    comp: ActiveCompetitorRow,
    platform: SocialComparePlatform,
  ): SocialComparePlatformMetrics => {
    const agg = compStatsMap.get(`${comp.id}|${platform}`);
    const url = platform === "instagram" ? httpsUrlOrNull(comp.instagramUrl) : httpsUrlOrNull(comp.tiktokUrl);
    const handle = normalizeHandle(agg?.account) ?? extractHandleFromProfileUrl(url, platform);
    const profileUrl = url ?? defaultProfileUrl(platform, handle);
    return buildPlatformMetricsFromAgg(platform, agg, { handle, profileUrl });
  };

  const competitorHasOwnAccount = (comp: ActiveCompetitorRow): boolean => {
    if (extractHandleFromProfileUrl(comp.instagramUrl, "instagram")) return true;
    if (extractHandleFromProfileUrl(comp.tiktokUrl, "tiktok")) return true;
    const igAgg = compStatsMap.get(`${comp.id}|instagram`);
    const ttAgg = compStatsMap.get(`${comp.id}|tiktok`);
    return Number(igAgg?.synced_posts_total ?? 0) > 0 || Number(ttAgg?.synced_posts_total ?? 0) > 0;
  };

  const competitorRows: SocialCompareEntityRow[] = selectedRivals
    .map((rival): SocialCompareEntityRow => {
      const hasOwn = competitorHasOwnAccount(rival);
      const parent = !hasOwn && rival.parentId ? (byId.get(rival.parentId) ?? null) : null;
      const parentHasAccount = parent ? competitorHasOwnAccount(parent) : false;

      const accountScope: SocialCompareAccountScope = hasOwn
        ? "direct"
        : parent && parentHasAccount
          ? "parent_hotel"
          : "none";
      const metricsSource = accountScope === "parent_hotel" && parent ? parent : rival;

      const instagram =
        accountScope === "none"
          ? buildEmptyPlatformMetrics("instagram", null, null)
          : buildDirectCompetitorPlatform(metricsSource, "instagram");
      const tiktok =
        accountScope === "none"
          ? buildEmptyPlatformMetrics("tiktok", null, null)
          : buildDirectCompetitorPlatform(metricsSource, "tiktok");

      const compsetRole: SocialCompareEntityRow["compsetRole"] =
        rival.compsetRole === "inti" || rival.compsetRole === "benchmark" ? rival.compsetRole : null;
      const validOutlets = rival.outlets.filter((o): o is OutletKey => isOutletKey(o));

      return {
        entityId: rival.id,
        name: rival.name,
        isSanghyang: false,
        compsetRole,
        outlets: validOutlets,
        roadKm: typeof rival.roadKm === "number" && Number.isFinite(rival.roadKm) ? rival.roadKm : null,
        accountScope,
        parentHotelName: accountScope === "parent_hotel" && parent ? parent.name : null,
        instagram,
        tiktok,
        commentSentiment: buildCommentSentiment(commentCountMap.get(rival.id), commentThemesMap.get(rival.id) ?? []),
        latestPosts:
          accountScope === "direct" ? mapSamplePosts(compSamplesByEntity.get(rival.id) ?? [], sampleLimit) : [],
      };
    })
    .sort(compareCompetitorRows);

  const directIgPeers = competitorRows.filter((r) => r.accountScope === "direct" && hasPlatformData(r.instagram));
  const directTikTokPeers = competitorRows.filter((r) => r.accountScope === "direct" && hasPlatformData(r.tiktok));

  const igFollowerValues = directIgPeers
    .map((r) => r.instagram.followers)
    .filter((v): v is number => v !== null && v > 0);
  const igPeriodPostsValues = directIgPeers.map((r) => r.instagram.postsInPeriod);
  const igPeriodAvgLikesValues = directIgPeers
    .map((r) => r.instagram.periodMetrics.avgLikes)
    .filter((v): v is number => v !== null);
  const igPeriodErValues = directIgPeers
    .map((r) => r.instagram.periodMetrics.engagementRateByFollowersPct)
    .filter((v): v is number => v !== null);

  return {
    outlet,
    outletLabel: OUTLET_LABELS[outlet] ?? outlet,
    range: {
      from: fromDay,
      to: toDay,
      label: rangeLabel({ from: periodFrom, to: periodTo }),
    },
    generatedAt: new Date().toISOString(),
    sanghyangRows,
    competitorRows,
    benchmarks: {
      competitorsWithIgData: directIgPeers.length,
      competitorsWithTikTokData: directTikTokPeers.length,
      competitorsTotal: competitorRows.length,
      medianCompetitorIgFollowers: numericMedian(igFollowerValues, 0),
      medianCompetitorIgPostsInPeriod: numericMedian(igPeriodPostsValues, 1),
      medianCompetitorIgAvgLikesPeriod: numericMedian(igPeriodAvgLikesValues, 1),
      medianCompetitorIgErFollowersPeriodPct: numericMedian(igPeriodErValues, 2),
    },
  };
}

export const loadSocialCompareData = cache(
  async (outlet: OutletChoice, fromDay: string, toDay: string): Promise<CompetitorSocialComparison> =>
    withCache(
      () => buildSocialCompareData(outlet, fromDay, toDay),
      ["mi-social-compare", CACHE_VERSION, outlet, fromDay, toDay],
      {
        tags: [CACHE_TAGS.socialCompare, CACHE_TAGS.marketingSosmed, CACHE_TAGS.marketCompetitors],
        revalidate: CACHE_TTL.marketingSosmed,
      },
    ),
);
