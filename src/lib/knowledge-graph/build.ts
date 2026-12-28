/**
 * Memuat seluruh data graf pengetahuan terpadu lintas modul dari basis data dan loader terverifikasi,
 * lalu merakitnya lewat `assemble.ts`. Dipanggil oleh `/api/knowledge-graph`, `/api/market-intelligence/summary`,
 * dan laporan PDF. Jendela waktu: promo/event <= 90 hari, berita kawasan 30 hari, ulasan aktif seluruhnya,
 * tarif Google Hotels + status sarapan, tipe kamar resmi, target & potret bulanan, galeri, serta media sosial.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { loadInternalOutletSignals, type InternalOutletSignalsMap } from "../analytics/internal-signals";
import { withCache } from "../cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "../cache/tags";
import { buildExecutivePnl, canonicalPnlOutletId, type LiveFnbPurchaseRow, type LiveOutletRevenueRow, type PnlEntryRow, type PnlMonthStatusRow } from "../dashboard/executive-pnl";
import { articleGroup } from "../dashboard/purchase-groups";
import { resolveJournalOutlet } from "../dashboard/range-report";
import { nettRatios, type NettSource } from "../dashboard/revenue-nett";
import { db } from "../db";
import { HOTEL_PACKAGE_NAME, RATE_BATCH_WINDOW_MS } from "../market/collect-rates";
import { galleryPhotosOf, isShownPhoto } from "../market/competitor-gallery";
import { loadHolisticEvaluation, mergeCompetitorMenu } from "../market/compset-audit";
import type { DayRange } from "../market/date-range";
import { presetRange, promoInRange, promoRangeWhere, rangeLabel, wibDay } from "../market/date-range";
import { hasTikTokApiCredentials } from "../marketing/tiktok-ads";
import { GoogleAdsClient, googleAdsSettingsFromEnv } from "../marketing/google-ads";
import { ga4Summary } from "../marketing/ga4";
import { loadOutletPromoSignalsForGraph } from "../marketing/outlet-promo-audit-data";
import { formatAreaSqm, loadDynamicHotelRoomTypes, type HotelRoomTypesProfile } from "../market/hotel-room-types";
import { loadResortMarketSize, type ResortMarketSize } from "../market/market-size";
import { CRAWLED_FOLLOWERS, followerKey, OFFICIAL_SOCIAL_ACCOUNTS } from "../market/marketing-sosmed";
import { GUEST_REVIEWS_ONLY, OUTLET_PLACE_IDS, SOCIAL_POST_CATEGORY, isOutletKey, type OutletKey } from "../market/outlet-filters";
import { OWN_OUTLETS } from "../market/outlet-ratings";
import { OWN_TEAM_SOURCE, isOwnCompetitorName } from "../market/own-promos";
import { loadPlaceSpecsMap, type PlaceSpecs } from "../market/place-specs";
import { loadDynamicCompetitorMenuItems, type DynamicCompetitorMenuRecord } from "../market/refresh-competitor-menus";
import { OUTLET_MARKET_SHARE_DATA } from "../market/pricing-benchmark";
import {
  classifyPromoOrEvent,
  isPromoWithinRecencyWindow,
  isUndatedWebsiteOffer,
  NOT_PROMO_CATEGORY,
  OWN_SOCIAL_POST_CATEGORY,
  PROMO_MAX_AGE_DAYS,
  RAW_COMPETITOR_SOCIAL_CATEGORY,
} from "../market/promo-radar";
import {
  breakfastComparison,
  buildRoomRateSummaries,
  RESORT_ROOM_RATE_SOURCE,
} from "../market/resort-room-rates";
import { buildExecutiveBreakfastParity } from "../market/resort-strategy";
import { newestArticleFirst } from "../market/stable-order";
import visualInsightsData from "../market/competitor-visual-insights.data.json";
import officialMenuData from "../market/official-menu.data.json";
import competitorMenuData from "../market/competitor-menu.data.json";
import socialData from "../market/marketing-sosmed.data.json";
import { toIsoTimestamp } from "../vhp-cloud/ingest";
import {
  assembleGraph,
  type CompetitorRoomTypesInput,
  type CompetitorSocialInput,
  type GraphInput,
  type HolisticScoreInput,
  type OwnSocialExtraMetrics,
  type RateInput,
} from "./assemble";
import type {
  AdsAndBookingsSummary,
  KnowledgeGraph,
  OutletPromoImpactSignal,
  VhpCloudLiveSummary,
  VhpPnlNonRupiahSummary,
} from "./types";
import {
  loadEngineeringSummaryForGraph,
  loadForecastSummaryForGraph,
  loadGuestDemographicsForGraph,
  loadTikTokStudioForGraph,
  loadVhpDeepSummaryForGraph,
  resolvePropertyId,
} from "./vhp-deep-loader";

const DAY_MS = 86_400_000;
const NEWS_WINDOW_DAYS = 90;
const NEWS_EVENT_HORIZON_DAYS = 30;
/** Batas berita supaya graf tetap terbaca; yang ditampilkan adalah yang terbaru. */
const NEWS_LIMIT = 40;
const GOOGLE_ADS_MEMO_MS = 15 * 60 * 1000;
let googleAdsGraphMemo: { key: string; at: number; data: AdsAndBookingsSummary["googleAds"] } | null = null;
const mapsOf = (row: { mapsUrl: string | null; googleMapsUrl: string | null } | null) =>
  row ? row.mapsUrl ?? row.googleMapsUrl : null;

function isDayRange(arg: unknown): arg is DayRange {
  return (
    typeof arg === "object" &&
    arg !== null &&
    "from" in arg &&
    "to" in arg &&
    (arg as { from: unknown }).from instanceof Date &&
    (arg as { to: unknown }).to instanceof Date
  );
}

/**
 * Tarif Google Hotels putaran terakhir tiap hotel: pengamatan dalam RATE_BATCH_WINDOW_MS dari pengamatan terbaru hotel itu.
 */
async function loadLatestRates(client: PrismaClient): Promise<RateInput[]> {
  const where = { packageName: HOTEL_PACKAGE_NAME };
  const since = (newest: Date) => ({ gt: new Date(newest.getTime() - RATE_BATCH_WINDOW_MS) });
  const select = { price: true, currency: true, guests: true, checkIn: true, sourceUrl: true, observedAt: true } as const;
  const [newestPerCompetitor, newestOwn] = await Promise.all([
    client.competitorPriceSnapshot.groupBy({ by: ["competitorId"], where, _max: { observedAt: true } }),
    client.sanghyangPriceSnapshot.aggregate({ where, _max: { observedAt: true } }),
  ]);
  const batches = newestPerCompetitor.flatMap((g) => (g._max.observedAt ? [{ competitorId: g.competitorId, observedAt: since(g._max.observedAt) }] : []));
  const [competitorRows, ownRows] = await Promise.all([
    batches.length ? client.competitorPriceSnapshot.findMany({ where: { ...where, OR: batches }, select: { ...select, competitorId: true } }) : [],
    newestOwn._max.observedAt ? client.sanghyangPriceSnapshot.findMany({ where: { ...where, observedAt: since(newestOwn._max.observedAt) }, select }) : [],
  ]);
  return [
    ...competitorRows.map((r) => ({ ...r, price: Number(r.price) })),
    ...ownRows.map((r) => ({ ...r, competitorId: null, price: Number(r.price) })),
  ];
}

/**
 * Filter Prisma hemat egress untuk kueri promo Knowledge Graph:
 * - Hanya kompetitor aktif, bukan kategori bukan-promo, bukan catatan internal tim, dan bukan tangkapan arsip lama.
 * - Tanpa rentang (`range = null`), menyaring menurut tanggal efektif promo (`endsAt` / `startsAt` <= 90 hari)
 *   ditambah kartu situs resmi aktif tanpa tanggal, bukan `capturedAt` (yang menarik seluruh riwayat sosmed 2014–2025).
 * - Dengan rentang, memadukan `promoRangeWhere(range)` dengan batas 90 hari untuk baris media sosial agar selaras
 *   `isPromoWithinRecencyWindow(p, now, PROMO_MAX_AGE_DAYS)`.
 */
export function buildGraphPromoWhere(range: DayRange | null, now: Date): Prisma.CompetitorPromotionWhereInput {
  const recencyCutoff = new Date(now.getTime() - PROMO_MAX_AGE_DAYS * DAY_MS);
  const baseFilter: Prisma.CompetitorPromotionWhereInput = {
    category: { not: NOT_PROMO_CATEGORY },
    source: { not: OWN_TEAM_SOURCE },
    competitor: { active: true },
    NOT: [{ source: { contains: "(versi lama" } }, { source: { contains: "(duplikat" } }],
  };
  if (range) {
    return {
      AND: [
        baseFilter,
        promoRangeWhere(range),
        {
          OR: [
            { category: { notIn: [OWN_SOCIAL_POST_CATEGORY, RAW_COMPETITOR_SOCIAL_CATEGORY] } },
            { endsAt: { gte: recencyCutoff } },
            { endsAt: null, startsAt: { gte: recencyCutoff } },
          ],
        },
      ],
    };
  }
  return {
    AND: [
      baseFilter,
      {
        OR: [
          { endsAt: { gte: recencyCutoff } },
          { endsAt: null, startsAt: { gte: new Date(recencyCutoff.getTime() - DAY_MS) } },
          {
            endsAt: null,
            status: { not: "expired" },
            category: { notIn: [OWN_SOCIAL_POST_CATEGORY, RAW_COMPETITOR_SOCIAL_CATEGORY] },
          },
        ],
      },
    ],
  };
}

interface OwnSocialAccountRollupRow {
  platform: string;
  account: string;
  post_count: number;
  total_likes: number;
  avg_likes: number | null;
  avg_views: number | null;
  avg_comments: number | null;
  latest_starts_at: Date | null;
  latest_followers: number | null;
}

/**
 * Agregasi ringan media sosial akun resmi Sanghyang langsung di PostgreSQL (~2 KB menggantikan transfer ~9–10 MB JSON
 * caption & audit). Menghitung jumlah postingan unik per `sourceUrl` (tangkapan terbaru), total suka, rata-rata
 * suka/tayangan/komentar, tanggal tayang terbaru, dan angka pengikut terbaru per pasangan (platform, akun).
 */
async function loadOwnSocialGraphRollup(
  client: PrismaClient,
  baseUrls: readonly string[],
): Promise<{ rollup: OwnSocialAccountRollupRow[]; matchedBaseUrls: Set<string> }> {
  const [rollup, matchedRows] = await Promise.all([
    client.$queryRaw<OwnSocialAccountRollupRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON ("sourceUrl")
          "id",
          "sourceUrl",
          "source",
          "startsAt",
          "capturedAt",
          CASE
            WHEN left(btrim(coalesce("description", '')), 1) = '{'
             AND right(btrim(coalesce("description", '')), 1) = '}'
             AND pg_input_is_valid(btrim("description"), 'jsonb')
            THEN btrim("description")::jsonb
            ELSE NULL
          END AS meta
        FROM "CompetitorPromotion"
        WHERE "category" = ${OWN_SOCIAL_POST_CATEGORY}
          AND "sourceUrl" IS NOT NULL
        ORDER BY "sourceUrl", "capturedAt" DESC, "id" DESC
      ),
      norm AS (
        SELECT
          "id",
          "startsAt",
          "capturedAt",
          CASE
            WHEN lower(coalesce(nullif(meta ->> 'platform', ''), "source")) LIKE '%tiktok%' THEN 'tiktok'
            WHEN lower(coalesce(nullif(meta ->> 'platform', ''), "source")) LIKE '%facebook%' THEN 'facebook'
            ELSE 'instagram'
          END AS platform,
          nullif(lower(btrim(regexp_replace(coalesce(meta ->> 'account', ''), '^@', ''))), '') AS meta_account,
          CASE
            WHEN lower(coalesce((regexp_match("sourceUrl", '(?:instagram\.com|tiktok\.com)/@?([^/?#]+)'))[1], '')) IN ('', 'p', 'reel', 'reels', 'tv')
            THEN ''
            ELSE lower(coalesce((regexp_match("sourceUrl", '(?:instagram\.com|tiktok\.com)/@?([^/?#]+)'))[1], ''))
          END AS url_handle,
          CASE
            WHEN jsonb_typeof(meta -> 'metrics' -> 'likes') = 'number'
            THEN (meta -> 'metrics' ->> 'likes')::double precision
            ELSE NULL
          END AS likes,
          CASE
            WHEN jsonb_typeof(meta -> 'metrics' -> 'views') = 'number'
            THEN (meta -> 'metrics' ->> 'views')::double precision
            ELSE NULL
          END AS views,
          CASE
            WHEN jsonb_typeof(meta -> 'metrics' -> 'comments') = 'number'
            THEN (meta -> 'metrics' ->> 'comments')::double precision
            ELSE NULL
          END AS comments,
          CASE
            WHEN jsonb_typeof(meta -> 'followers') = 'number'
            THEN (meta ->> 'followers')::double precision
            ELSE NULL
          END AS followers
        FROM latest
      )
      SELECT
        platform,
        coalesce(meta_account, url_handle, '') AS account,
        count(*)::int AS post_count,
        coalesce(sum(likes), 0)::double precision AS total_likes,
        avg(likes)::double precision AS avg_likes,
        avg(views)::double precision AS avg_views,
        avg(comments)::double precision AS avg_comments,
        max("startsAt") AS latest_starts_at,
        (array_agg(followers ORDER BY "capturedAt" DESC, "id" DESC)
          FILTER (WHERE meta_account IS NOT NULL AND followers IS NOT NULL))[1] AS latest_followers
      FROM norm
      GROUP BY platform, coalesce(meta_account, url_handle, '')
      ORDER BY platform, account
    `,
    baseUrls.length
      ? client.$queryRaw<{ url: string }[]>`
          SELECT DISTINCT "sourceUrl" AS url
          FROM "CompetitorPromotion"
          WHERE "category" = ${OWN_SOCIAL_POST_CATEGORY}
            AND "sourceUrl" = ANY(${[...baseUrls]}::text[])
        `
      : Promise.resolve([]),
  ]);
  return {
    rollup,
    matchedBaseUrls: new Set(matchedRows.map((r) => r.url)),
  };
}

interface CompetitorSocialRollupRow {
  competitor_id: string;
  platform: string;
  handle: string | null;
  followers: number | null;
  posts_total: number;
  posts_in_period: number;
  avg_likes: number | null;
  avg_views: number | null;
  avg_comments: number | null;
  latest_post_date: string | null;
}

interface SocialCommentMergedRow {
  competitor_id: string;
  positive: number;
  neutral: number;
  negative: number;
  top_themes: string[] | null;
}

/** Memuat agregat performa Instagram/TikTok & sentimen komentar kompetitor dari SQL. */
async function loadCompetitorSocialForGraph(
  client: PrismaClient,
  periodFrom: Date,
  periodTo: Date,
): Promise<{
  competitorSocial: CompetitorSocialInput[];
  commentByCompId: Map<string, { positive: number; neutral: number; negative: number; topThemes: string[] }>;
}> {
  const [rollupRows, commentMergedRows] = await Promise.all([
    client.$queryRaw<CompetitorSocialRollupRow[]>`
      WITH parsed AS MATERIALIZED (
        SELECT
          cp.id,
          cp."competitorId"::text AS competitor_id,
          cp."sourceUrl",
          cp."startsAt",
          cp."capturedAt",
          cp.source,
          CASE
            WHEN cp.description IS NOT NULL
              AND cp.description LIKE '{%}'
              AND pg_input_is_valid(cp.description, 'jsonb')
            THEN cp.description::jsonb
            ELSE '{}'::jsonb
          END AS j,
          CASE
            WHEN cp."sourceUrl" LIKE 'https://%instagram.com/%'
            THEN substring(split_part(cp."sourceUrl", '?', 1) FROM '/(?:p|reels?)/([A-Za-z0-9_-]+)/?$')
            ELSE NULL
          END AS ig_code
        FROM "CompetitorPromotion" cp
        JOIN "Competitor" c ON c.id = cp."competitorId"
        WHERE c.active = true
          AND cp.category = ${SOCIAL_POST_CATEGORY}
          AND cp."sourceUrl" LIKE 'https://%'
          AND cp."sourceUrl" NOT LIKE 'https://localhost%'
          AND cp."sourceUrl" NOT LIKE 'https://127.0.0.1%'
          AND cp."sourceUrl" NOT LIKE 'https://%example.com%'
      ),
      extracted AS MATERIALIZED (
        SELECT
          id,
          competitor_id,
          CASE
            WHEN lower(coalesce(j->>'platform', source)) LIKE '%tiktok%' THEN 'tiktok'
            ELSE 'instagram'
          END AS platform,
          CASE WHEN ig_code IS NOT NULL THEN 'ig:' || ig_code ELSE "sourceUrl" END AS dedup_key,
          coalesce("startsAt", "capturedAt") AS posted_at,
          "capturedAt",
          nullif(lower(btrim(regexp_replace(coalesce(j->>'account', ''), '^@', ''))), '') AS handle,
          CASE WHEN jsonb_typeof(j->'followers') = 'number' THEN (j->>'followers')::double precision ELSE NULL END AS followers,
          CASE WHEN jsonb_typeof(j->'metrics'->'likes') = 'number' THEN (j->'metrics'->>'likes')::double precision ELSE NULL END AS likes,
          CASE WHEN jsonb_typeof(j->'metrics'->'views') = 'number' THEN (j->'metrics'->>'views')::double precision ELSE NULL END AS views,
          CASE WHEN jsonb_typeof(j->'metrics'->'comments') = 'number' THEN (j->'metrics'->>'comments')::double precision ELSE NULL END AS comments
        FROM parsed
        WHERE NOT (lower(coalesce(j->>'platform', source)) LIKE '%facebook%')
      ),
      dedup AS (
        SELECT DISTINCT ON (competitor_id, platform, dedup_key) *
        FROM extracted
        ORDER BY competitor_id, platform, dedup_key, "capturedAt" DESC, id DESC
      )
      SELECT
        competitor_id,
        platform,
        (array_agg(handle ORDER BY "capturedAt" DESC, id DESC) FILTER (WHERE handle IS NOT NULL))[1] AS handle,
        (array_agg(followers ORDER BY "capturedAt" DESC, id DESC) FILTER (WHERE followers IS NOT NULL))[1] AS followers,
        count(*)::int AS posts_total,
        count(*) FILTER (WHERE posted_at >= ${periodFrom} AND posted_at <= ${periodTo})::int AS posts_in_period,
        coalesce(
          avg(likes) FILTER (WHERE posted_at >= ${periodFrom} AND posted_at <= ${periodTo}),
          avg(likes)
        )::double precision AS avg_likes,
        coalesce(
          avg(views) FILTER (WHERE posted_at >= ${periodFrom} AND posted_at <= ${periodTo}),
          avg(views)
        )::double precision AS avg_views,
        coalesce(
          avg(comments) FILTER (WHERE posted_at >= ${periodFrom} AND posted_at <= ${periodTo}),
          avg(comments)
        )::double precision AS avg_comments,
        max(posted_at)::date::text AS latest_post_date
      FROM dedup
      GROUP BY competitor_id, platform
      ORDER BY competitor_id, platform
    `,
    client.$queryRaw<SocialCommentMergedRow[]>`
      WITH rev AS MATERIALIZED (
        SELECT cr."competitorId"::text AS competitor_id, cr.sentiment, cr.themes
        FROM "CompetitorReview" cr
        JOIN "Competitor" c ON c.id = cr."competitorId"
        WHERE c.active = true
          AND cr."archivedAt" IS NULL
          AND lower(cr.source) IN ('instagram', 'tiktok')
      ),
      counts AS (
        SELECT
          competitor_id,
          COUNT(*) FILTER (WHERE sentiment = 'positive')::int AS positive,
          COUNT(*) FILTER (WHERE sentiment = 'neutral')::int AS neutral,
          COUNT(*) FILTER (WHERE sentiment = 'negative')::int AS negative
        FROM rev
        GROUP BY competitor_id
      ),
      themes AS (
        SELECT competitor_id, t AS theme, COUNT(*)::int AS cnt
        FROM rev, unnest(themes) AS t
        WHERE t <> 'outlet-dibaca-gemini' AND position(':' in t) = 0
        GROUP BY competitor_id, t
      ),
      top_themes AS (
        SELECT competitor_id, (array_agg(theme ORDER BY cnt DESC, theme ASC))[1:5] AS top_themes
        FROM themes
        GROUP BY competitor_id
      )
      SELECT c.competitor_id, c.positive, c.neutral, c.negative, tt.top_themes
      FROM counts c
      LEFT JOIN top_themes tt ON tt.competitor_id = c.competitor_id
    `,
  ]);

  const commentByCompId = new Map<string, { positive: number; neutral: number; negative: number; topThemes: string[] }>();
  for (const row of commentMergedRows) {
    commentByCompId.set(row.competitor_id, {
      positive: Number(row.positive ?? 0),
      neutral: Number(row.neutral ?? 0),
      negative: Number(row.negative ?? 0),
      topThemes: Array.isArray(row.top_themes) ? row.top_themes.slice(0, 5) : [],
    });
  }

  const competitorSocial: CompetitorSocialInput[] = rollupRows.map((r) => {
    const followers = r.followers !== null ? Number(r.followers) : null;
    const avgLikes = r.avg_likes !== null ? Number(r.avg_likes) : null;
    const avgComments = r.avg_comments !== null ? Number(r.avg_comments) : null;
    const erFollowersPct =
      followers && followers > 0 && avgLikes !== null
        ? Math.round((((avgLikes + (avgComments ?? 0)) / followers) * 100) * 100) / 100
        : null;
    const cs = commentByCompId.get(r.competitor_id);
    return {
      competitorId: r.competitor_id,
      platform: r.platform === "tiktok" ? "tiktok" : "instagram",
      handle: r.handle,
      followers,
      postsInPeriod: Number(r.posts_in_period ?? 0),
      postsTotal: Number(r.posts_total ?? 0),
      avgLikes,
      avgViews: r.avg_views !== null ? Number(r.avg_views) : null,
      avgComments,
      erFollowersPct,
      latestPostDate: r.latest_post_date,
      commentPositive: cs?.positive ?? 0,
      commentNeutral: cs?.neutral ?? 0,
      commentNegative: cs?.negative ?? 0,
      topCommentThemes: cs?.topThemes ?? [],
    };
  });

  return { competitorSocial, commentByCompId };
}

function isMissingPgTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  if (err.meta?.code === "42P01" || err.code === "42P01") return true;
  const msg = `${typeof err.message === "string" ? err.message : ""} ${typeof err.meta?.message === "string" ? err.meta.message : ""}`;
  return /(42P01|does not exist)/i.test(msg);
}

/** Membaca status kesegaran seluruh 12 aliran VHP Cloud, okupansi + status kamar HK, dan arsip laporan (0 rupiah, bebas PII). */
async function loadVhpCloudSyncForGraph(client: PrismaClient): Promise<VhpCloudLiveSummary | null> {
  const propertyId = (process.env.SHEETS_PROPERTY_ID ?? process.env.MARKETING_PROPERTY_ID ?? "").trim();
  try {
    const rows = propertyId
      ? await client.$queryRaw<
          {
            property_id: string;
            stream: string;
            status: string;
            business_date: string | null;
            period_end: string | null;
            last_synced_at: Date | string;
            summary: Record<string, unknown>;
          }[]
        >`
          SELECT property_id::text, stream, status, business_date::text, period_end::text, last_synced_at, summary
          FROM public.vhp_cloud_sync_state
          WHERE property_id = ${propertyId}::uuid
          ORDER BY stream ASC
        `
      : await client.$queryRaw<
          {
            property_id: string;
            stream: string;
            status: string;
            business_date: string | null;
            period_end: string | null;
            last_synced_at: Date | string;
            summary: Record<string, unknown>;
          }[]
        >`
          SELECT DISTINCT ON (stream)
                 property_id::text, stream, status, business_date::text, period_end::text, last_synced_at, summary
          FROM public.vhp_cloud_sync_state
          ORDER BY stream, last_synced_at DESC
        `;
    const allRow = rows.find((r) => r.stream === "all");
    if (!allRow) return null;
    const effectivePropertyId = propertyId || (allRow.property_id ?? "");
    const foRow = rows.find((r) => r.stream === "fo-turnover");
    const occRow = rows.find((r) => r.stream === "occupancy");
    const allSummary = (allRow.summary && typeof allRow.summary === "object" ? allRow.summary : {}) as Record<string, unknown>;
    const foSummary = (foRow?.summary && typeof foRow.summary === "object" ? foRow.summary : {}) as Record<string, unknown>;
    const occSummary = (occRow?.summary && typeof occRow.summary === "object" ? occRow.summary : null) as Record<string, unknown> | null;

    const latestAuditDate =
      (typeof foSummary.report_date === "string" ? foSummary.report_date : null) ??
      (typeof allSummary.latest_audit_date === "string" ? allSummary.latest_audit_date : null) ??
      (foRow?.period_end ? foRow.period_end.slice(0, 10) : null) ??
      (allRow.period_end ? allRow.period_end.slice(0, 10) : null);

    const rawHk = occSummary?.hk_status_counts;
    let hkStatusCounts: Record<string, number> | null = null;
    if (rawHk && typeof rawHk === "object" && !Array.isArray(rawHk)) {
      const parsed: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawHk as Record<string, unknown>)) {
        if (typeof v === "number" && Number.isFinite(v)) parsed[k] = v;
      }
      if (Object.keys(parsed).length > 0) hkStatusCounts = parsed;
    }

    const rawCats = Array.isArray(occSummary?.categories) ? (occSummary.categories as Array<Record<string, unknown>>) : [];
    const roomCategories = rawCats
      .map((c) => ({
        code: String(c.code ?? ""),
        description: String(c.description ?? ""),
        maxRooms: Number(c.max_rooms ?? 0) || 0,
      }))
      .filter((c) => c.code.length > 0);

    let reportArchiveSummary: VhpCloudLiveSummary["reportArchiveSummary"] = null;
    if (effectivePropertyId) {
      const [archRows, masterRows] = await Promise.all([
        client
          .$queryRaw<
            {
              days_archived: number;
              latest_archive_date: string | null;
              bs_accounts_count: number;
              gl_vouchers_count: number;
              gl_movements_count: number;
              ooo_count: number;
              resplan_count: number;
            }[]
          >`
            SELECT
              (SELECT count(*)::int FROM public.vhp_report_daily_archive WHERE property_id = ${effectivePropertyId}::uuid) AS days_archived,
              (SELECT max(report_date)::text FROM public.vhp_report_daily_archive WHERE property_id = ${effectivePropertyId}::uuid) AS latest_archive_date,
              (SELECT count(*)::int FROM public.vhp_report_gl_bs_accounts WHERE property_id = ${effectivePropertyId}::uuid) AS bs_accounts_count,
              (SELECT count(*)::int FROM public.vhp_report_gl_vouchers WHERE property_id = ${effectivePropertyId}::uuid) AS gl_vouchers_count,
              (SELECT count(*)::int FROM public.vhp_report_gl_bs_movements WHERE property_id = ${effectivePropertyId}::uuid) AS gl_movements_count,
              coalesce((
                SELECT CASE WHEN jsonb_typeof(out_of_order) = 'array' THEN jsonb_array_length(out_of_order)::int ELSE 0 END
                FROM public.vhp_report_daily_archive
                WHERE property_id = ${effectivePropertyId}::uuid
                ORDER BY report_date DESC
                LIMIT 1
              ), 0) AS ooo_count,
              coalesce((
                SELECT CASE WHEN jsonb_typeof(resplan_rows) = 'array' THEN jsonb_array_length(resplan_rows)::int ELSE 0 END
                FROM public.vhp_report_daily_archive
                WHERE property_id = ${effectivePropertyId}::uuid
                ORDER BY report_date DESC
                LIMIT 1
              ), 0) AS resplan_count
          `
          .catch((err: unknown) => {
            if (isMissingPgTable(err)) return [];
            throw err;
          }),
        client
          .$queryRaw<
            {
              stores_count: number;
              suppliers_count: number;
              fixed_assets_count: number;
              recipes_count: number;
              inventory_articles_count: number;
            }[]
          >`
            SELECT
              CASE WHEN jsonb_typeof(stores) = 'array' THEN jsonb_array_length(stores)::int ELSE 0 END AS stores_count,
              CASE WHEN jsonb_typeof(suppliers) = 'array' THEN jsonb_array_length(suppliers)::int ELSE 0 END AS suppliers_count,
              CASE WHEN jsonb_typeof(fixed_assets) = 'array' THEN jsonb_array_length(fixed_assets)::int ELSE 0 END AS fixed_assets_count,
              coalesce(h_rezept_count, 0)::int AS recipes_count,
              coalesce(inventory_articles_count, 0)::int AS inventory_articles_count
            FROM public.vhp_report_master_snapshot
            WHERE property_id = ${effectivePropertyId}::uuid
            LIMIT 1
          `
          .catch((err: unknown) => {
            if (isMissingPgTable(err)) return [];
            throw err;
          }),
      ]);
      const a = archRows[0];
      const m = masterRows[0];
      if (a && (a.days_archived > 0 || a.bs_accounts_count > 0 || a.gl_vouchers_count > 0 || Boolean(m))) {
        reportArchiveSummary = {
          daysArchived: Number(a.days_archived ?? 0),
          latestArchiveDate: a.latest_archive_date,
          bsAccountsCount: Number(a.bs_accounts_count ?? 0),
          glVouchersCount: Number(a.gl_vouchers_count ?? 0),
          glMovementsCount: Number(a.gl_movements_count ?? 0),
          outOfOrderRooms: Number(a.ooo_count ?? 0),
          resplanDays: Number(a.resplan_count ?? 0),
          ...(m
            ? {
                storesCount: Number(m.stores_count ?? 0),
                suppliersCount: Number(m.suppliers_count ?? 0),
                fixedAssetsCount: Number(m.fixed_assets_count ?? 0),
                recipesCount: Number(m.recipes_count ?? 0),
                inventoryArticlesCount: Number(m.inventory_articles_count ?? 0),
              }
            : {}),
        };
      }
    }

    return {
      status: (allRow.status as "ok" | "partial" | "error") ?? "ok",
      lastSyncedAt: toIsoTimestamp(allRow.last_synced_at) ?? "",
      businessDate: allRow.business_date ? allRow.business_date.slice(0, 10) : null,
      latestAuditDate,
      occupancySummary:
        occSummary && typeof occSummary.sleeping_rooms === "number"
          ? {
              businessDate: occRow?.business_date ? occRow.business_date.slice(0, 10) : null,
              totalRoomsRegistered: Number(occSummary.total_rooms_registered ?? 0),
              sleepingRooms: Number(occSummary.sleeping_rooms ?? 0),
              inHouse: Number(occSummary.in_house ?? 0),
              reservedFuture: Number(occSummary.reserved_future ?? 0),
              activeReservations: Number(occSummary.active_reservations ?? 0),
            }
          : null,
      ...(hkStatusCounts ? { hkStatusCounts } : {}),
      ...(roomCategories.length ? { roomCategories } : {}),
      streams: rows.map((r) => ({
        stream: r.stream,
        status: r.status,
        businessDate: r.business_date ? r.business_date.slice(0, 10) : null,
        periodEnd: r.period_end ? r.period_end.slice(0, 10) : null,
        lastSyncedAt: toIsoTimestamp(r.last_synced_at) ?? "",
      })),
      ...(reportArchiveSummary ? { reportArchiveSummary } : {}),
    };
  } catch (error) {
    // ZERO-FALLBACK: hanya mengembalikan null bila migrasi 0103 tidak ada pada DB uji parsial Prisma-only.
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

const pctRound1 = (num: number, den: number): number | null =>
  den > 0 ? Math.round(((num / den) * 100) * 10) / 10 : null;

const YM_RE = /^(\d{4})-(\d{2})$/;

/** Mengembalikan jendela 12 bulan bergulir inklusif yang berakhir pada `latestMonth` (`YYYY-MM`), melintasi batas tahun. */
export function rolling12MonthWindow(latestMonth: string): { windowStartMonth: string; windowEndMonth: string } {
  const m = YM_RE.exec(latestMonth);
  if (!m) return { windowStartMonth: latestMonth, windowEndMonth: latestMonth };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const startTotalMonths = year * 12 + (month - 1) - 11;
  const startYear = Math.floor(startTotalMonths / 12);
  const startMonth = (((startTotalMonths % 12) + 12) % 12) + 1;
  return {
    windowStartMonth: `${String(startYear).padStart(4, "0")}-${String(startMonth).padStart(2, "0")}`,
    windowEndMonth: latestMonth,
  };
}

/** Mengembalikan tanggal kalender terakhir (`YYYY-MM-DD`) untuk bulan `YYYY-MM`. */
function lastDayOfMonthIso(ym: string): string {
  const m = YM_RE.exec(ym);
  if (!m) return `${ym}-28`;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(lastDay).padStart(2, "0")}`;
}

/**
 * Menentukan bulan aktif dan jendela 12 bulan bergulir P&L Knowledge Graph.
 * Bila bulan berjalan pada `salesMaxDay` belum memiliki baris P&L (mis. 1–15 Jan tahun baru),
 * fallback otomatis ke bulan terbaru yang benar-benar ada datanya (`latestPnlMonth`) agar
 * ringkasan P&L KG, AI Grounding, dan PDF Rapat Senin tidak pernah kosong atau kehilangan histori 12 bulan.
 */
export function resolveRollingPnlPeriod(
  salesMaxDay: string,
  latestPnlMonth: string | null,
): { activeFromMonth: string; start: string; end: string; windowStartMonth: string } | null {
  if (!latestPnlMonth || !YM_RE.test(latestPnlMonth)) return null;
  const salesMonth = salesMaxDay.slice(0, 7);
  const activeFromMonth = latestPnlMonth < salesMonth ? latestPnlMonth : salesMonth;
  const start = `${activeFromMonth}-01`;
  const activeMonthEnd = lastDayOfMonthIso(activeFromMonth);
  const end = activeFromMonth === salesMonth ? salesMaxDay : activeMonthEnd < salesMaxDay ? activeMonthEnd : salesMaxDay;
  const { windowStartMonth } = rolling12MonthWindow(activeFromMonth);
  return { activeFromMonth, start, end, windowStartMonth };
}

/**
 * Menghitung ringkasan status tutup buku & margin/komposisi P&L VHP (100% dalam rasio persen, 0 nominal rupiah).
 * Semua angka rupiah diselesaikan di sini dan langsung dibuang sebelum keluar fungsi.
 */
export async function loadPnlSummaryForGraph(
  client: PrismaClient,
  asOfDate: Date | null,
): Promise<VhpPnlNonRupiahSummary | null> {
  const propertyId = await resolvePropertyId(client);
  if (!propertyId) return null;
  try {
    const asOfDay = asOfDate ? wibDay(asOfDate) : null;
    const [bound] = asOfDay
      ? await client.$queryRaw<{ max_day: string | null }[]>`
          SELECT max(sale_date)::text AS max_day
          FROM public.weekly_sales_lines
          WHERE property_id = ${propertyId}::uuid AND sale_date <= ${asOfDay}::date
        `
      : await client.$queryRaw<{ max_day: string | null }[]>`
          SELECT max(sale_date)::text AS max_day
          FROM public.weekly_sales_lines
          WHERE property_id = ${propertyId}::uuid
        `;
    const salesMaxDay = bound?.max_day?.slice(0, 10);
    if (!salesMaxDay) return null;
    const salesMonth = salesMaxDay.slice(0, 7);

    const [pnlBound] = await client.$queryRaw<{ latest_month: string | null }[]>`
      SELECT max(period_month) AS latest_month
      FROM (
        SELECT period_month
        FROM public.vhp_pnl_month_status
        WHERE property_id = ${propertyId}::uuid
          AND period_month <= ${salesMonth}
        UNION ALL
        SELECT period_month
        FROM public.vhp_pnl_entries
        WHERE property_id = ${propertyId}::uuid
          AND period_month <= ${salesMonth}
      ) pnl_months
    `;

    const resolvedPeriod = resolveRollingPnlPeriod(salesMaxDay, pnlBound?.latest_month ?? null);
    if (!resolvedPeriod) return null;
    const { activeFromMonth, start, end, windowStartMonth } = resolvedPeriod;

    const [rawEntries, rawStatuses, histMonthGopRows, dailySalesRows, purchaseRows, nettMetricRows] = await Promise.all([
      client.$queryRaw<
        {
          period_month: string;
          entry_date: string;
          source_kind: string;
          jtype: number;
          dept_no: number;
          dept_name: string;
          fs_type: number;
          fibukonto: string;
          account_name: string;
          outlet_hint: string | null;
          amount: string;
        }[]
      >`
        SELECT period_month, entry_date::text AS entry_date, source_kind,
               jtype::int AS jtype, dept_no::int AS dept_no, dept_name,
               fs_type::int AS fs_type, fibukonto, account_name, outlet_hint,
               amount::text AS amount
        FROM public.vhp_pnl_entries
        WHERE property_id = ${propertyId}::uuid
          AND period_month = ${activeFromMonth}
        ORDER BY entry_date ASC
      `,
      client.$queryRaw<
        {
          period_month: string;
          status: string;
          has_close_month: boolean;
          has_out_to_gl: boolean;
          has_jv_inv: boolean;
          has_rcv_to_gl: boolean;
          has_payroll: boolean;
          accounting_close_date: string | null;
          inventory_gl_date: string | null;
          rcv_gl_date: string | null;
          data_through: string | null;
        }[]
      >`
        SELECT period_month, status,
               has_close_month, has_out_to_gl, has_jv_inv, has_rcv_to_gl, has_payroll,
               accounting_close_date::text AS accounting_close_date,
               inventory_gl_date::text AS inventory_gl_date,
               rcv_gl_date::text AS rcv_gl_date,
               data_through::text AS data_through
        FROM public.vhp_pnl_month_status
        WHERE property_id = ${propertyId}::uuid
          AND period_month >= ${windowStartMonth}
          AND period_month <= ${activeFromMonth}
        ORDER BY period_month ASC
      `,
      client.$queryRaw<{ period_month: string; op_rev: string; op_cost: string }[]>`
        SELECT
          e.period_month,
          coalesce(sum(CASE WHEN e.fs_type = 7 THEN e.amount ELSE 0 END), 0)::text AS op_rev,
          coalesce(sum(CASE WHEN e.fs_type IN (8, 9) THEN e.amount ELSE 0 END), 0)::text AS op_cost
        FROM public.vhp_pnl_entries e
        JOIN public.vhp_pnl_month_status ms
          ON ms.property_id = e.property_id AND ms.period_month = e.period_month
        WHERE e.property_id = ${propertyId}::uuid
          AND e.period_month >= ${windowStartMonth}
          AND e.period_month < ${activeFromMonth}
          AND (
            (ms.has_close_month AND e.source_kind = 'closed_gl')
            OR (
              NOT ms.has_close_month AND (
                e.source_kind = 'gl_journal'
                OR (NOT ms.has_out_to_gl AND e.source_kind = 'stock_out' AND e.fs_type = 8)
              )
            )
          )
        GROUP BY e.period_month
      `,
      client.$queryRaw<
        { sale_date: string; outlet_name: string; sub_part: string | null; gross_amount: string }[]
      >`
        WITH sales_filtered AS MATERIALIZED (
          SELECT sale_date, outlet_name, bill_no, sales_amount, coupon_amount, category, description, art_no
          FROM public.weekly_sales_lines
          WHERE property_id = ${propertyId}::uuid
            AND sale_date >= ${start}::date AND sale_date <= ${end}::date
        ),
        dbar_lines AS (
          SELECT sale_date, nullif(bill_no, '') AS bill, sales_amount, coupon_amount,
                 CASE
                   WHEN coalesce(category, '') ILIKE 'disc%' THEN 'diskon'
                   WHEN coupon_amount <> 0 THEN 'compliment'
                   WHEN description ~* '^\\s*(<[0-9]+>)?\\s*DBC' THEN 'dbc'
                   ELSE 'bar'
                 END AS kind
          FROM sales_filtered
          WHERE outlet_name = 'd''Bar Karaoke & DBC'
        ),
        dbar_bills AS (
          SELECT sale_date, bill,
                 CASE WHEN bool_or(kind = 'dbc') AND bool_or(kind = 'bar') THEN 'belum' ELSE min(kind) END AS owner
          FROM dbar_lines
          WHERE bill IS NOT NULL AND kind IN ('dbc', 'bar')
          GROUP BY sale_date, bill
        ),
        dbar_split AS (
          SELECT d.sale_date, 'd''Bar Karaoke & DBC'::text AS outlet_name,
                 CASE WHEN d.kind IN ('dbc', 'bar') THEN d.kind ELSE coalesce(b.owner, 'belum') END AS sub_part,
                 sum(d.sales_amount - d.coupon_amount) AS gross_amount
          FROM dbar_lines d LEFT JOIN dbar_bills b ON b.sale_date = d.sale_date AND b.bill = d.bill
          GROUP BY d.sale_date, 3
        ),
        other_sales AS (
          SELECT sale_date, outlet_name,
                 CASE
                   WHEN outlet_name = 'Front Office' AND trim(coalesce(art_no, '')) = '190' THEN 'fo_other_income'
                   WHEN outlet_name ~* '(souvenir|sport|\\ysr\\y)' THEN
                     CASE WHEN description ~* '(watersport|water\\s*sport|banana\\s*boat|donat\\s*boat|boat\\s*mo+r+ing|jetski|jet\\s*ski|snork|canoe|kayak)' THEN 'watersport' ELSE 'sport_recreation' END
                   ELSE NULL
                 END AS sub_part,
                 sum(sales_amount - coupon_amount) AS gross_amount
          FROM sales_filtered
          WHERE outlet_name <> 'd''Bar Karaoke & DBC'
          GROUP BY sale_date, outlet_name, 3
        )
        SELECT sale_date::text AS sale_date, outlet_name, sub_part, gross_amount::text AS gross_amount FROM dbar_split
        UNION ALL
        SELECT sale_date::text AS sale_date, outlet_name, sub_part, gross_amount::text AS gross_amount FROM other_sales
      `,
      client.$queryRaw<{ receive_date: string; art_no: string | null; amount: string }[]>`
        SELECT receive_date::text AS receive_date, art_no, amount::text AS amount
        FROM public.weekly_purchase_lines
        WHERE property_id = ${propertyId}::uuid
          AND receive_date >= ${start}::date AND receive_date <= ${end}::date
      `,
      client.$queryRaw<{ outlet_name: string; period_start: string; period_end: string; revenue_amount: string; revenue_nett: string | null }[]>`
        SELECT o.outlet_name, m.period_start::text AS period_start, m.period_end::text AS period_end,
               o.revenue_amount::text AS revenue_amount, o.revenue_nett::text AS revenue_nett
        FROM public.weekly_outlet_metrics o
        INNER JOIN public.weekly_meetings m ON m.id = o.meeting_id
        WHERE m.property_id = ${propertyId}::uuid
          AND m.period_end >= ${start}::date AND m.period_start <= ${end}::date
      `,
    ]);

    if (rawEntries.length === 0 && rawStatuses.length === 0) return null;

    const pnlEntries: PnlEntryRow[] = rawEntries.map((r) => ({
      period_month: r.period_month,
      entry_date: r.entry_date.slice(0, 10),
      source_kind: r.source_kind as PnlEntryRow["source_kind"],
      jtype: Number(r.jtype),
      dept_no: Number(r.dept_no),
      dept_name: r.dept_name,
      fs_type: Number(r.fs_type) as PnlEntryRow["fs_type"],
      fibukonto: r.fibukonto,
      account_name: r.account_name,
      outlet_hint: r.outlet_hint,
      amount: Number(r.amount || 0),
    }));
    const monthStatuses: PnlMonthStatusRow[] = rawStatuses.map((s) => ({
      period_month: s.period_month,
      status: s.status as PnlMonthStatusRow["status"],
      has_close_month: Boolean(s.has_close_month),
      has_out_to_gl: Boolean(s.has_out_to_gl),
      has_jv_inv: Boolean(s.has_jv_inv),
      has_rcv_to_gl: Boolean(s.has_rcv_to_gl),
      has_payroll: Boolean(s.has_payroll),
      accounting_close_date: s.accounting_close_date ? s.accounting_close_date.slice(0, 10) : null,
      inventory_gl_date: s.inventory_gl_date ? s.inventory_gl_date.slice(0, 10) : null,
      rcv_gl_date: s.rcv_gl_date ? s.rcv_gl_date.slice(0, 10) : null,
      data_through: s.data_through ? s.data_through.slice(0, 10) : null,
    }));

    const nettSources: NettSource[] = nettMetricRows.map((r) => ({
      outlet_name: r.outlet_name,
      period_start: r.period_start.slice(0, 10),
      period_end: r.period_end.slice(0, 10),
      gross: Number(r.revenue_amount || 0),
      nett: r.revenue_nett !== null ? Number(r.revenue_nett) : null,
    }));
    const knownMetricOutlets = [...new Set(nettMetricRows.map((r) => r.outlet_name))];
    const ratioOf = nettRatios(nettSources);
    const dbarDayParts = new Map<string, { dbc: number; bar: number; belum: number }>();
    const dailyRevenueMap = new Map<string, LiveOutletRevenueRow>();

    const addDaily = (dt: string, outletId: string, rawOutletForRatio: string, gross: number) => {
      if (Math.abs(gross) < 0.005) return;
      const canonicalRawOutlet = resolveJournalOutlet(rawOutletForRatio, knownMetricOutlets);
      const nett = gross * ratioOf(canonicalRawOutlet, dt, dt);
      const key = `${dt}|${outletId}`;
      const cur = dailyRevenueMap.get(key) ?? { date: dt, outletId, nettRevenue: 0, grossRevenue: 0 };
      cur.grossRevenue += gross;
      cur.nettRevenue += nett;
      dailyRevenueMap.set(key, cur);
    };

    for (const r of dailySalesRows) {
      const dt = r.sale_date.slice(0, 10);
      const gross = Number(r.gross_amount || 0);
      if (r.outlet_name === "d'Bar Karaoke & DBC") {
        const cur = dbarDayParts.get(dt) ?? { dbc: 0, bar: 0, belum: 0 };
        if (r.sub_part === "dbc") cur.dbc += gross;
        else if (r.sub_part === "bar") cur.bar += gross;
        else cur.belum += gross;
        dbarDayParts.set(dt, cur);
        continue;
      }
      if (r.sub_part === "fo_other_income" || r.sub_part === "watersport" || r.sub_part === "sport_recreation") {
        addDaily(dt, r.sub_part, r.outlet_name, gross);
        continue;
      }
      const oid = canonicalPnlOutletId(r.outlet_name);
      if (oid) addDaily(dt, oid, r.outlet_name, gross);
    }

    for (const [dt, parts] of dbarDayParts) {
      const known = Math.max(0, parts.dbc) + Math.max(0, parts.bar);
      let dbcGross = parts.dbc;
      let barGross = parts.bar;
      if (Math.abs(parts.belum) >= 0.005) {
        if (known > 0) {
          const share = parts.belum * (Math.max(0, parts.dbc) / known);
          dbcGross += share;
          barGross += parts.belum - share;
        } else {
          dbcGross += parts.belum;
        }
      }
      addDaily(dt, "dragon_beach_club", "d'Bar Karaoke & DBC", dbcGross);
      addDaily(dt, "dbar_karaoke", "d'Bar Karaoke & DBC", barGross);
    }

    const dailyRevenue = [...dailyRevenueMap.values()];
    const monthlyMap = new Map<string, LiveOutletRevenueRow>();
    const dailyMonths = new Set<string>();
    for (const r of dailyRevenue) {
      const ym = r.date.slice(0, 7);
      dailyMonths.add(ym);
      const key = `${ym}|${r.outletId}`;
      const cur = monthlyMap.get(key) ?? { date: ym, outletId: r.outletId, nettRevenue: 0, grossRevenue: 0 };
      cur.nettRevenue += r.nettRevenue;
      cur.grossRevenue += r.grossRevenue;
      monthlyMap.set(key, cur);
    }
    for (const m of nettMetricRows) {
      const ym = m.period_start.slice(0, 7);
      if (m.period_end.slice(0, 7) !== ym || dailyMonths.has(ym)) continue;
      const oid = canonicalPnlOutletId(m.outlet_name);
      if (!oid) continue;
      const gross = Number(m.revenue_amount || 0);
      const nett = m.revenue_nett !== null ? Number(m.revenue_nett) : gross * ratioOf(m.outlet_name, m.period_start.slice(0, 10), m.period_end.slice(0, 10));
      const key = `${ym}|${oid}`;
      const cur = monthlyMap.get(key) ?? { date: ym, outletId: oid, nettRevenue: 0, grossRevenue: 0 };
      cur.grossRevenue += gross;
      cur.nettRevenue += nett;
      monthlyMap.set(key, cur);
    }

    const fnbPurchMap = new Map<string, LiveFnbPurchaseRow>();
    for (const r of purchaseRows) {
      const grp = articleGroup(r.art_no).main;
      if (grp !== "Food" && grp !== "Beverage") continue;
      const dt = r.receive_date.slice(0, 10);
      const amt = Number(r.amount || 0);
      if (Math.abs(amt) < 0.005) continue;
      const key = `${dt}|${grp}`;
      const cur = fnbPurchMap.get(key) ?? { date: dt, division: grp, amount: 0 };
      cur.amount += amt;
      fnbPurchMap.set(key, cur);
    }

    const pnl = buildExecutivePnl({
      start,
      end,
      prevStart: start,
      prevEnd: end,
      pnlEntries,
      monthStatuses,
      dailyRevenue,
      monthlyOutletRevenue: [...monthlyMap.values()],
      dailyFnbPurchases: [...fnbPurchMap.values()],
      hasPnlTableData: true,
    });

    const latestStatusRow = monthStatuses.find((s) => s.period_month === end.slice(0, 7)) ?? monthStatuses[monthStatuses.length - 1];
    const divMap = new Map(pnl.divisions.map((d) => [d.id, d.revenueSharePct]));
    const totals = pnl.totals;
    const opRev = totals.operatingRevenue;
    const outletSharePct = pnl.divisions
      .flatMap((d) =>
        d.outlets.map((o) => ({
          id: o.id,
          name: o.name,
          division: d.name,
          revenueSharePct: Math.round(o.revenueSharePct * 10) / 10,
          marginPct: o.marginPct !== null ? Math.round(o.marginPct * 10) / 10 : null,
        })),
      )
      .sort((a, b) => b.revenueSharePct - a.revenueSharePct)
      .slice(0, 10);

    const activeMonthlyMap = new Map(
      pnl.monthlySeries.map((m) => [m.month, pctRound1(m.gop, m.operatingRevenue)]),
    );
    const histGopMap = new Map<string, number | null>(
      histMonthGopRows.map((h) => {
        const rev = Number(h.op_rev || 0);
        const cost = Number(h.op_cost || 0);
        return [h.period_month, pctRound1(rev - cost, rev)];
      }),
    );
    const monthlyStatuses = monthStatuses.map((s) => ({
      month: s.period_month,
      status: s.status,
      gopMarginPct: activeMonthlyMap.get(s.period_month) ?? histGopMap.get(s.period_month) ?? null,
    }));
    const closedMonthsCount = monthStatuses.filter(
      (s) => s.status === "closed_gl" || s.status === "gl_with_inv",
    ).length;

    return {
      latestMonth: latestStatusRow?.period_month ?? end.slice(0, 7),
      latestStatus: latestStatusRow?.status ?? "live_provisional",
      dataThrough: pnl.period.latestDataDate,
      closedMonthsCount,
      totalMonthsCount: monthStatuses.length,
      hasCloseMonth: Boolean(latestStatusRow?.has_close_month),
      hasJvInv: Boolean(latestStatusRow?.has_jv_inv),
      hasOutToGl: Boolean(latestStatusRow?.has_out_to_gl),
      hasRcvToGl: Boolean(latestStatusRow?.has_rcv_to_gl),
      hasPayroll: Boolean(latestStatusRow?.has_payroll),
      divisionSharePct: {
        room: Math.round((divMap.get("room") ?? 0) * 10) / 10,
        fnb: Math.round((divMap.get("fnb") ?? 0) * 10) / 10,
        others: Math.round((divMap.get("others") ?? 0) * 10) / 10,
      },
      marginsPct: {
        grossMarginPct: pctRound1(totals.grossProfit, opRev),
        departmentalMarginPct: totals.departmentalMarginPct !== null ? Math.round(totals.departmentalMarginPct * 10) / 10 : null,
        gopMarginPct: totals.gopMarginPct !== null ? Math.round(totals.gopMarginPct * 10) / 10 : null,
        netMarginPct: pctRound1(totals.netProfit, opRev),
        cogsPctOfRevenue: pctRound1(totals.cogs, opRev),
        undistributedPctOfRevenue: pctRound1(totals.undistributedCost, opRev),
      },
      outletSharePct,
      monthlyStatuses,
    };
  } catch (error) {
    if (isMissingPgTable(error)) return null;
    throw error;
  }
}

async function loadGoogleAdsForGraph(
  fromDay: string,
  toDay: string,
): Promise<AdsAndBookingsSummary["googleAds"]> {
  if (!process.env.GOOGLE_ADS_REFRESH_TOKEN?.trim() || !process.env.GOOGLE_ADS_CUSTOMER_ID?.trim()) {
    return null;
  }
  const cacheKey = `${fromDay}..${toDay}`;
  if (googleAdsGraphMemo && googleAdsGraphMemo.key === cacheKey && Date.now() - googleAdsGraphMemo.at < GOOGLE_ADS_MEMO_MS) {
    return googleAdsGraphMemo.data;
  }

  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), 1800);
  try {
    const fetchWithTimeout: typeof fetch = (input, init) =>
      fetch(input, { ...init, signal: init?.signal ?? timer.signal });
    const ads = new GoogleAdsClient(googleAdsSettingsFromEnv(process.env), fetchWithTimeout);
    const safeSince = /^\d{4}-\d{2}-\d{2}$/.test(fromDay) ? fromDay : toDay;
    const safeUntil = /^\d{4}-\d{2}-\d{2}$/.test(toDay) ? toDay : safeSince;

    const [campaignRows, ga4] = await Promise.all([
      ads.search(
        `SELECT campaign.name, campaign.status, metrics.impressions, metrics.clicks, metrics.conversions, metrics.all_conversions
         FROM campaign
         WHERE segments.date BETWEEN '${safeSince}' AND '${safeUntil}' AND campaign.status != 'REMOVED'`,
      ),
      ga4Summary(process.env, safeSince, safeUntil, fetchWithTimeout).catch(() => null),
    ]);

    const byName = new Map<string, { status: string; impressions: number; clicks: number; conversions: number; allConversions: number }>();
    for (const r of campaignRows) {
      const c = r as { campaign?: { name?: string; status?: string }; metrics?: Record<string, unknown> };
      const name = String(c.campaign?.name ?? "").trim();
      if (!name) continue;
      const cur = byName.get(name) ?? {
        status: String(c.campaign?.status ?? "UNKNOWN"),
        impressions: 0,
        clicks: 0,
        conversions: 0,
        allConversions: 0,
      };
      cur.impressions += Number(c.metrics?.impressions ?? 0) || 0;
      cur.clicks += Number(c.metrics?.clicks ?? 0) || 0;
      cur.conversions += Number(c.metrics?.conversions ?? 0) || 0;
      cur.allConversions += Number(c.metrics?.allConversions ?? 0) || 0;
      byName.set(name, cur);
    }

    const values = [...byName.values()];
    const activeCampaigns = values.filter((v) => v.status === "ENABLED").length;
    const impressions = values.reduce((s, v) => s + v.impressions, 0);
    const clicks = values.reduce((s, v) => s + v.clicks, 0);
    const conversions = Math.round(values.reduce((s, v) => s + v.allConversions, 0));
    const contacts = ga4 ? Math.round(ga4.whatsapp.ads + ga4.phone.ads) : Math.round(values.reduce((s, v) => s + v.conversions, 0));

    if (byName.size === 0 && !ga4) return null;
    const result: AdsAndBookingsSummary["googleAds"] = {
      activeCampaigns,
      impressions,
      clicks,
      ctrPct: impressions > 0 ? Math.round(((clicks / impressions) * 100) * 100) / 100 : null,
      conversions,
      contacts,
      ga4WaClicks: ga4 ? Math.round(ga4.whatsapp.all) : null,
      latestWindow: `${safeSince} s.d. ${safeUntil}`,
      campaigns: [...byName.entries()]
        .filter(([, v]) => v.status === "ENABLED" || v.clicks > 0 || v.impressions > 0)
        .sort((a, b) => b[1].clicks - a[1].clicks)
        .slice(0, 6)
        .map(([name]) => name),
    };
    googleAdsGraphMemo = { key: cacheKey, at: Date.now(), data: result };
    return result;
  } catch (error) {
    // ZERO-FALLBACK: kegagalan jaringan/kuota Google API dicatat sebagai peringatan dan tidak meruntuhkan seluruh graf.
    console.warn("[knowledge-graph] ringkasan non-rupiah Google Ads/GA4 belum terbaca:", error instanceof Error ? error.message : String(error));
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** Memuat ringkasan non-rupiah TikTok Ads, Google Ads/GA4, dan Booking WhatsApp CS (Zero Mock saat kosong). */
async function loadAdsAndBookingsForGraph(
  client: PrismaClient,
  fromDay: string,
  toDay: string,
  includeExternalAds = false,
): Promise<AdsAndBookingsSummary | null> {
  const propertyId = await resolvePropertyId(client);
  if (!propertyId) return null;

  let tiktokAds: AdsAndBookingsSummary["tiktokAds"] = null;
  let waBookings: AdsAndBookingsSummary["waBookings"] = null;
  const googleAdsPromise = includeExternalAds ? loadGoogleAdsForGraph(fromDay, toDay) : Promise.resolve(null);

  try {
    const [accRows, campRows, aggRows] = await Promise.all([
      client.$queryRaw<{ advertiser_name: string }[]>`
        SELECT advertiser_name FROM public.tiktok_ads_account_state WHERE property_id = ${propertyId}::uuid LIMIT 1
      `,
      client.$queryRaw<{ campaign_name: string; objective: string; status: string }[]>`
        SELECT campaign_name, objective, status FROM public.tiktok_ads_campaigns
        WHERE property_id = ${propertyId}::uuid
        ORDER BY updated_at DESC
        LIMIT 20
      `,
      client.$queryRaw<
        {
          impressions: bigint | number;
          reach: bigint | number;
          clicks: bigint | number;
          conversions: bigint | number;
          video_views: bigint | number;
          latest_day: string | null;
        }[]
      >`
        SELECT
          coalesce(sum(impressions), 0) AS impressions,
          coalesce(sum(reach), 0) AS reach,
          coalesce(sum(clicks), 0) AS clicks,
          coalesce(sum(conversions), 0) AS conversions,
          coalesce(sum(video_views), 0) AS video_views,
          max(ad_date)::text AS latest_day
        FROM public.tiktok_ads_daily
        WHERE property_id = ${propertyId}::uuid
          AND ad_date >= ${fromDay}::date
          AND ad_date <= ${toDay}::date
      `,
    ]);
    const agg = aggRows[0];
    const impressions = Number(agg?.impressions ?? 0);
    const clicks = Number(agg?.clicks ?? 0);
    if (accRows.length > 0 || campRows.length > 0 || impressions > 0 || clicks > 0) {
      tiktokAds = {
        schemaReady: true,
        apiConfigured: hasTikTokApiCredentials(process.env),
        advertiserName: accRows[0]?.advertiser_name ?? null,
        activeCampaigns: campRows.filter((c) => c.status === "ENABLE").length,
        totalCampaigns: campRows.length,
        impressions,
        reach: Number(agg?.reach ?? 0),
        clicks,
        conversions: Number(agg?.conversions ?? 0),
        videoViews: Number(agg?.video_views ?? 0),
        ctrPct: impressions > 0 ? Math.round(((clicks / impressions) * 100) * 100) / 100 : null,
        latestDataDay: agg?.latest_day ?? null,
        campaigns: campRows.map((c) => ({ name: c.campaign_name, objective: c.objective, status: c.status })),
      };
    }
  } catch (error) {
    if (!isMissingPgTable(error)) throw error;
  }

  try {
    const [waAgg] = await client.$queryRaw<
      { total_bookings: number; total_nights: number; latest_check_in: string | null }[]
    >`
      SELECT
        count(*)::int AS total_bookings,
        coalesce(sum(greatest(1, check_out - check_in) * cardinality(rooms)), 0)::int AS total_nights,
        max(check_in)::text AS latest_check_in
      FROM public.wa_bookings
      WHERE property_id = ${propertyId}::uuid
        AND check_in >= ${fromDay}::date
        AND check_in <= ${toDay}::date
    `;
    if (waAgg && Number(waAgg.total_bookings) > 0) {
      waBookings = {
        totalBookings: Number(waAgg.total_bookings),
        totalNights: Number(waAgg.total_nights ?? 0),
        latestCheckIn: waAgg.latest_check_in,
        channels: [{ channel: "WhatsApp CS", bookings: Number(waAgg.total_bookings) }],
      };
    }
  } catch (error) {
    if (!isMissingPgTable(error)) throw error;
  }

  const googleAds = await googleAdsPromise;
  if (!tiktokAds && !waBookings && !googleAds) return null;
  return { tiktokAds, waBookings, ...(googleAds ? { googleAds } : {}) };
}

export interface BuildKnowledgeGraphOptions {
  client?: PrismaClient;
  marketSize?: ResortMarketSize;
  internalSignals?: InternalOutletSignalsMap | null;
  outletPromoSignals?: OutletPromoImpactSignal[] | null;
  roomTypesMap?: Map<string, HotelRoomTypesProfile>;
  specsMap?: Map<string, PlaceSpecs>;
  dynamicMenusMap?: Map<string, DynamicCompetitorMenuRecord>;
  /** Aktifkan pengambilan ringkasan non-rupiah Google Ads & GA4 untuk API/halaman Knowledge Graph. */
  includeExternalAds?: boolean;
  /** Lewati Next.js Data Cache (dipakai saat penyegaran penuh membangun ulang graf langsung dari DB terbaru). */
  bypassCache?: boolean;
}

export async function loadGraphInput(rangeOrNow?: DayRange | Date, options?: BuildKnowledgeGraphOptions): Promise<GraphInput> {
  const client = options?.client ?? db;
  const range = isDayRange(rangeOrNow) ? rangeOrNow : null;
  const now = range ? range.to : rangeOrNow instanceof Date ? rangeOrNow : new Date();
  const promoWindow = range ?? presetRange("30d", now);
  const promoFrom = wibDay(promoWindow.from);
  const promoTo = wibDay(promoWindow.to);
  const newsFrom = range ? range.from : new Date(now.getTime() - NEWS_WINDOW_DAYS * DAY_MS);
  const newsTo = range ? range.to : now;
  const newsHorizonTo = new Date(newsTo.getTime() + NEWS_EVENT_HORIZON_DAYS * DAY_MS);
  const basePosts =
    (socialData.posts as { account: string; url: string; postedAt: string; postType: string; caption: string; likes: number | null; platform?: string }[]) ??
    [];

  const roomTypesMapPromise = options?.roomTypesMap ? Promise.resolve(options.roomTypesMap) : loadDynamicHotelRoomTypes();
  const specsMapPromise = options?.specsMap ? Promise.resolve(options.specsMap) : loadPlaceSpecsMap();
  const dynamicMenusMapPromise = options?.dynamicMenusMap
    ? Promise.resolve(options.dynamicMenusMap)
    : loadDynamicCompetitorMenuItems(undefined, { client: client as unknown as Parameters<typeof loadDynamicCompetitorMenuItems>[1] extends { client?: infer C } ? C : never });
  const evaluationPromise = Promise.all([roomTypesMapPromise, specsMapPromise, dynamicMenusMapPromise]).then(
    ([rt, sp, dm]) => loadHolisticEvaluation({ roomTypesMap: rt, specsMap: sp, dynamicMenusMap: dm }),
  );

  const [
    competitors,
    promos,
    ownSocialSummary,
    competitorSocialBundle,
    reviews,
    articles,
    marketSize,
    internalSignals,
    outletPromoSignals,
    goals,
    monthlySnapshots,
    rates,
    facts,
    roomTypesMap,
    specsMap,
    dynamicMenusMap,
    evaluation,
    vhpCloudSync,
    vhpDeepSummary,
    pnlSummary,
    adsAndBookings,
    guestDemographics,
    tiktokStudio,
    engineeringSummary,
    forecastSummary,
  ] = await Promise.all([
    client.competitor.findMany({
      where: { OR: [{ active: true }, { active: false, retiredReason: { not: null } }] },
      select: {
        id: true,
        name: true,
        category: true,
        outlets: true,
        placeId: true,
        roadKm: true,
        driveMinutes: true,
        starRating: true,
        roomCount: true,
        rating: true,
        reviewCount: true,
        ratingSource: true,
        ratingSourceUrl: true,
        websiteUrl: true,
        googleMapsUrl: true,
        mapsUrl: true,
        compsetRole: true,
        active: true,
        retiredReason: true,
        ratingObservedAt: true,
        verifiedAt: true,
        updatedAt: true,
        notes: true,
        address: true,
        parentId: true,
        parent: { select: { name: true, starRating: true, active: true, compsetRole: true, mapsUrl: true, googleMapsUrl: true } },
      },
    }),
    client.competitorPromotion.findMany({
      where: buildGraphPromoWhere(range, now),
      select: {
        id: true,
        competitorId: true,
        title: true,
        category: true,
        description: true,
        discount: true,
        price: true,
        source: true,
        sourceUrl: true,
        imageUrl: true,
        capturedAt: true,
        startsAt: true,
        endsAt: true,
        status: true,
        kind: true,
        details: true,
        terms: true,
        competitor: { select: { active: true, name: true } },
      },
    }),
    // Agregasi ringan akun resmi di SQL (~4 KB menggantikan ribuan baris JSON caption & audit ~9-10 MB).
    loadOwnSocialGraphRollup(
      client,
      basePosts.map((p) => p.url),
    ),
    loadCompetitorSocialForGraph(client, promoWindow.from, promoWindow.to),
    // Periode mengikuti tanggal ulasan, sama dengan Insight Pasar; tanggal tangkap hanya kapan crawler membacanya.
    client.competitorReview.findMany({
      where: {
        archivedAt: null,
        ...(range ? { reviewDate: { gte: range.from, lte: range.to } } : {}),
        ...GUEST_REVIEWS_ONLY,
      },
      select: { competitorId: true, themes: true, sentiment: true, source: true, sourceUrl: true, capturedAt: true, reviewDate: true },
    }),
    client.article.findMany({
      where: {
        marketItem: { is: { readStatus: "relevan" } },
        OR: [
          { publishedAt: { gte: newsFrom, lte: newsTo } },
          { marketItem: { is: { createdAt: { gte: newsFrom, lte: newsTo } } } },
          { marketItem: { is: { startsAt: { gte: newsFrom, lte: newsHorizonTo } } } },
          { marketItem: { is: { endsAt: { gte: newsFrom, lte: newsTo } } } },
        ],
      },
      // Tanpa LIMIT di SQL: tanggal terbit RSS tersimpan per hari, dan seri di batas potong keluar dalam urutan bebas yang
      // berbeda per DB. Berita relevan dalam periode berjumlah puluhan; diurutkan dan dipotong NEWS_LIMIT di bawah.
      select: {
        id: true,
        title: true,
        canonicalUrl: true,
        publishedAt: true,
        source: { select: { name: true } },
        marketItem: {
          select: {
            articleUrl: true,
            kind: true,
            location: true,
            distanceKm: true,
            readSummary: true,
            readNote: true,
            outlets: true,
          },
        },
      },
    }),
    options?.marketSize ? Promise.resolve(options.marketSize) : loadResortMarketSize({ client }),
    options?.internalSignals !== undefined
      ? Promise.resolve(options.internalSignals)
      : loadInternalOutletSignals({ client, asOf: range?.to ?? null }),
    options?.outletPromoSignals !== undefined
      ? Promise.resolve(options.outletPromoSignals ?? [])
      : loadOutletPromoSignalsForGraph(null, promoFrom, promoTo, { client }),
    client.marketingGoal.findMany({ orderBy: [{ outletKey: "asc" }, { month: "desc" }], distinct: ["outletKey"] }),
    client.outletMonthlySnapshot.findMany({ orderBy: [{ outletKey: "asc" }, { month: "desc" }], distinct: ["outletKey"] }),
    loadLatestRates(client),
    client.competitorFact.findMany({
      where: {
        AND: [
          { NOT: { key: { startsWith: "tiktok_studio_export:" } } },
          { NOT: { key: { startsWith: "vhp_resort_demographics_month:" } } },
        ],
      },
      select: {
        id: true,
        competitorId: true,
        section: true,
        key: true,
        value: true,
        sourceUrl: true,
        observedAt: true,
      },
    }),
    roomTypesMapPromise,
    specsMapPromise,
    dynamicMenusMapPromise,
    evaluationPromise,
    loadVhpCloudSyncForGraph(client),
    loadVhpDeepSummaryForGraph(client),
    loadPnlSummaryForGraph(client, range?.to ?? null),
    loadAdsAndBookingsForGraph(client, promoFrom, promoTo, Boolean(options?.includeExternalAds)),
    loadGuestDemographicsForGraph(client, range ? wibDay(range.from) : null, range ? wibDay(range.to) : null),
    loadTikTokStudioForGraph(client),
    loadEngineeringSummaryForGraph(client, wibDay(now)),
    loadForecastSummaryForGraph(client),
  ]);

  const activePromos = promos
    .filter((p) => {
      if (!isPromoWithinRecencyWindow(p, now, PROMO_MAX_AGE_DAYS)) return false;
      if (isUndatedWebsiteOffer(p)) return false;
      return range ? promoInRange(p, range, now) : true;
    })
    .map((p) => {
      const classified = classifyPromoOrEvent(p);
      return classified ? { ...p, kind: classified } : null;
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  // Skor holistik dari mesin yang sama dengan Insight Pasar (lib/market/compset-audit.ts loadHolisticEvaluation), lengkap
  // dengan konteks Sanghyang per outlet; tanpa konteks itu skor penginapan menjadi netral dan tidak sebanding.
  void specsMap;
  const decisionById = new Map(evaluation.decisions.map((d) => [d.id, d]));
  const holisticScores: HolisticScoreInput[] = [];
  for (const c of competitors) {
    const decision = decisionById.get(c.id);
    if (!decision) continue;
    for (const outletKey of c.outlets.filter(isOutletKey)) {
      const result = decision.scoresByOutlet[outletKey];
      if (!result) continue;
      holisticScores.push({
        competitorId: c.id,
        outletKey,
        score: result.score,
        summary: result.summary,
        factors: Object.values(result.dimensions).map((d) => ({
          key: d.key,
          label: d.label,
          score: d.score,
          weight: d.weight,
          detail: d.reason,
        })),
      });
    }
  }

  // Tipe kamar resmi Sanghyang Resort
  const sanghyangRoomProfile = roomTypesMap.get("sanghyang");
  const officialRoomTypes = (sanghyangRoomProfile?.roomTypes ?? []).map((rt) => ({
    name: rt.name,
    category: rt.category,
    bedrooms: rt.bedrooms,
    areaLabel: formatAreaSqm(rt),
    smartTv: rt.smartTv,
    bathtub: rt.bathtub,
    weekdayPrice: rt.weekdayPrice,
    weekendPrice: rt.weekendPrice,
    sourceLabel: rt.sourceLabel,
    sourceUrl: rt.sourceUrl,
    observedAt: rt.observedAt,
  }));

  // Perbandingan sarapan & koridor harga untuk modul /direksi (sinkron dengan buildExecutiveBreakfastParity)
  const executiveBreakfast = buildExecutiveBreakfastParity();
  const baseBreakfastRates = breakfastComparison();
  const seenBfKey = new Set(baseBreakfastRates.map((b) => `${b.hotelId}|${b.stay}`));
  const breakfastRates = [...baseBreakfastRates];
  for (const row of executiveBreakfast.rows) {
    if ((row.weekdayWithBreakfast !== null || row.weekdayWithoutBreakfast !== null) && !seenBfKey.has(`${row.hotelId}|weekday`)) {
      seenBfKey.add(`${row.hotelId}|weekday`);
      breakfastRates.push({
        hotelId: row.hotelId,
        hotel: row.hotelName,
        stay: "weekday",
        withBreakfast: row.weekdayWithBreakfast,
        withoutBreakfast: row.weekdayWithoutBreakfast,
      });
    }
    if ((row.weekendWithBreakfast !== null || row.weekendWithoutBreakfast !== null) && !seenBfKey.has(`${row.hotelId}|weekend`)) {
      seenBfKey.add(`${row.hotelId}|weekend`);
      breakfastRates.push({
        hotelId: row.hotelId,
        hotel: row.hotelName,
        stay: "weekend",
        withBreakfast: row.weekendWithBreakfast,
        withoutBreakfast: row.weekendWithoutBreakfast,
      });
    }
  }
  const sanghyangBfRow = executiveBreakfast.rows.find((r) => r.isSanghyang);
  const enrichedOfficialRoomTypes = officialRoomTypes.map((rt) => ({
    ...rt,
    breakfastLabel: sanghyangBfRow?.overallStatus && sanghyangBfRow.overallStatus !== "Belum tercatat" ? sanghyangBfRow.overallStatus : null,
  }));

  // Tipe kamar & luas hotel kompetitor dari roomTypesMap
  const competitorRoomTypes: CompetitorRoomTypesInput[] = [];
  for (const [placeId, profile] of roomTypesMap.entries()) {
    if (placeId === "sanghyang" || !profile.roomTypes?.length) continue;
    const officialSite = profile.roomTypes.find((rt) => rt.sourcePriority === "official")?.sourceUrl ?? null;
    competitorRoomTypes.push({
      placeId,
      hotelName: profile.name,
      officialWebsiteUrl: officialSite,
      sourceSummary: profile.multiBedroomNote ?? "Spesifikasi situs resmi & OTA",
      observedAt: profile.roomTypes[0]?.observedAt ?? null,
      roomTypes: profile.roomTypes.map((rt) => ({
        name: rt.name,
        category: rt.category,
        areaLabel: formatAreaSqm(rt),
        smartTv: rt.smartTv,
        bathtub: rt.bathtub,
        weekdayPrice: rt.weekdayPrice,
        weekendPrice: rt.weekendPrice,
        sourceUrl: rt.sourceUrl,
        observedAt: rt.observedAt,
      })),
    });
  }

  // Gabungan daftar menu kompetitor (statis + CompetitorFact dinamis lewat mergeCompetitorMenu)
  const mergedCompetitorMenus: NonNullable<GraphInput["competitorMenus"]> = {};
  const dynByCompId = new Map<string, DynamicCompetitorMenuRecord>();
  for (const [cid, rec] of dynamicMenusMap.entries()) dynByCompId.set(cid, rec);
  const staticMenus = (competitorMenuData.places as Record<string, { items: { name: string; price: number; unit: string | null }[]; perPerson: { min: number; max: number; url: string; capturedAt: string } | null; sources: { label: string; url: string }[] }>) ?? {};
  const compNameSeen = new Set<string>();
  for (const c of competitors) {
    if (isOwnCompetitorName(c.name) || !c.active) continue;
    const dyn = dynByCompId.get(c.id);
    const merged = mergeCompetitorMenu(c.name, dyn);
    if (!merged) continue;
    compNameSeen.add(c.name);
    mergedCompetitorMenus[c.name] = {
      items: merged.items.map((i) => ({ name: i.name, price: i.price, unit: i.unit })),
      perPerson: merged.perPerson,
      sources: merged.sources,
    };
  }
  for (const [name, val] of Object.entries(staticMenus)) {
    if (!compNameSeen.has(name)) mergedCompetitorMenus[name] = val;
  }

  // Metrik tambahan media sosial akun resmi Sanghyang (rata-rata tayangan, suka, komentar, ER%, sentimen komentar)
  const ownByOutletKey = new Map<string, string>();
  const placeToOutlet = new Map<string, string>(Object.entries(OUTLET_PLACE_IDS).map(([k, v]) => [v, k]));
  for (const c of competitors) {
    const mapped = c.placeId ? placeToOutlet.get(c.placeId) : undefined;
    if (mapped) ownByOutletKey.set(mapped, c.id);
    else if (isOwnCompetitorName(c.name)) {
      const k = c.outlets.find((o) => isOutletKey(o));
      if (k) ownByOutletKey.set(k, c.id);
    }
  }
  const ownSocialExtras: Record<string, OwnSocialExtraMetrics> = {};
  for (const own of OWN_OUTLETS) {
    const accounts = OFFICIAL_SOCIAL_ACCOUNTS.filter(
      (a) => a.outlets.includes(own.outletKey as OutletKey) && (a.platform === "instagram" || a.platform === "tiktok"),
    );
    const accountKeys = new Set(accounts.map((a) => `${a.platform}:${a.label.replace(/^@/, "").toLowerCase()}`));
    const matchingRollups = ownSocialSummary.rollup.filter((r) => accountKeys.has(`${r.platform}:${r.account.toLowerCase()}`));
    const viewsList = matchingRollups.map((r) => r.avg_views).filter((v): v is number => v !== null && Number.isFinite(v));
    const likesList = matchingRollups.map((r) => r.avg_likes).filter((v): v is number => v !== null && Number.isFinite(v));
    const commentsList = matchingRollups.map((r) => r.avg_comments).filter((v): v is number => v !== null && Number.isFinite(v));
    const avgViews = viewsList.length ? viewsList.reduce((a, b) => a + b, 0) / viewsList.length : null;
    const avgLikes = likesList.length ? likesList.reduce((a, b) => a + b, 0) / likesList.length : null;
    const avgComments = commentsList.length ? commentsList.reduce((a, b) => a + b, 0) / commentsList.length : null;
    let totalFollowers = 0;
    for (const acc of accounts) {
      if (acc.platform !== "instagram" && acc.platform !== "tiktok") continue;
      const handle = acc.label.replace(/^@/, "");
      const rRow = ownSocialSummary.rollup.find((r) => r.platform === acc.platform && r.account.toLowerCase() === handle.toLowerCase());
      const f = (rRow?.latest_followers !== null && rRow?.latest_followers !== undefined ? Number(rRow.latest_followers) : null) ?? CRAWLED_FOLLOWERS[followerKey(acc.platform, handle)] ?? 0;
      totalFollowers += f;
    }
    const erFollowersPct =
      totalFollowers > 0 && avgLikes !== null
        ? Math.round((((avgLikes + (avgComments ?? 0)) / totalFollowers) * 100) * 100) / 100
        : null;
    const compId = ownByOutletKey.get(own.outletKey);
    const cs = compId ? competitorSocialBundle.commentByCompId.get(compId) : undefined;
    if (avgViews !== null || avgLikes !== null || erFollowersPct !== null || cs) {
      ownSocialExtras[own.outletKey] = {
        avgLikes,
        avgViews,
        avgComments,
        erFollowersPct,
        commentPositive: cs?.positive ?? 0,
        commentNeutral: cs?.neutral ?? 0,
        commentNegative: cs?.negative ?? 0,
        topThemes: cs?.topThemes ?? [],
      };
    }
  }
  const roomCorridors = buildRoomRateSummaries().map((s) => ({
    kind: s.kind,
    room: s.room,
    weekdaySanghyang: s.weekday.sanghyang,
    weekdayFloor: s.weekday.floor,
    weekdayMedian: s.weekday.median,
    weekendSanghyang: s.weekend.sanghyang,
    weekendFloor: s.weekend.floor,
    weekendMedian: s.weekend.median,
    positionWeekday: s.weekday.position,
    positionWeekend: s.weekend.position,
  }));

  // Jumlah foto galeri terverifikasi per placeId (/galeri-kompetitor)
  const galleryPhotoCounts: Record<string, number> = {};
  for (const c of competitors) {
    if (c.placeId) {
      const count = galleryPhotosOf(c.placeId).filter(isShownPhoto).length;
      if (count > 0) galleryPhotoCounts[c.placeId] = count;
    }
  }

  // Postingan akun resmi: hasil agregasi SQL untuk data sinkron ekstensi dan isian tim didahulukan,
  // lalu arsip crawl 10 Nov hanya melengkapi tautan yang belum tercatat di DB.
  const storedUrls = ownSocialSummary.matchedBaseUrls;
  const rolledUpPosts: NonNullable<GraphInput["socialPosts"]> = [];
  const syncedFollowers = new Map<string, number>();
  for (const row of ownSocialSummary.rollup) {
    const platform = row.platform === "tiktok" ? "tiktok" : row.platform === "facebook" ? "facebook" : "instagram";
    if (row.account && row.latest_followers !== null && Number.isFinite(Number(row.latest_followers))) {
      syncedFollowers.set(followerKey(platform, row.account.toLowerCase()), Number(row.latest_followers));
    }
    const postCount = Number(row.post_count ?? 0);
    if (postCount <= 0) continue;
    const postedAt = row.latest_starts_at ? wibDay(new Date(row.latest_starts_at)) : "";
    const totalLikes = Number(row.total_likes ?? 0);
    const postType = platform === "tiktok" ? "tiktok_video" : "reels";
    for (let i = 0; i < postCount; i++) {
      rolledUpPosts.push({
        account: row.account,
        url: `rollup:${platform}:${row.account}:${i}`,
        postedAt,
        postType,
        caption: "",
        likes: i === 0 && totalLikes > 0 ? totalLikes : null,
        platform,
      });
    }
  }
  const normalizedBasePosts = basePosts
    .filter((p) => !storedUrls.has(p.url))
    .map((p) => ({
      ...p,
      platform:
        p.platform ??
        (p.url.includes("tiktok.com") ? "tiktok" : p.url.includes("facebook.com") ? "facebook" : "instagram"),
    }));
  const mergedSocialPosts = [...rolledUpPosts, ...normalizedBasePosts];
  const socialFollowers: Record<string, { followers: number }> = {};
  for (const acc of OFFICIAL_SOCIAL_ACCOUNTS) {
    if (acc.platform !== "instagram" && acc.platform !== "tiktok") continue;
    const handle = acc.label.replace(/^@/, "");
    const key = followerKey(acc.platform, handle);
    const lookupKey = followerKey(acc.platform, handle.toLowerCase());
    const count = syncedFollowers.get(lookupKey) ?? CRAWLED_FOLLOWERS[key] ?? null;
    if (typeof count === "number") socialFollowers[key] = { followers: count };
  }

  return {
    now,
    range: range ? { from: wibDay(range.from), to: wibDay(range.to), label: rangeLabel(range) } : null,
    ownOutlets: OWN_OUTLETS.map((o) => ({
      outletKey: o.outletKey,
      competitorName: o.competitorName,
      label: (OUTLET_MARKET_SHARE_DATA[o.outletKey]?.outletName ?? o.competitorName).replace(/\s*\(.*\)$/, ""),
    })),
    competitors: competitors.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      outlets: c.outlets,
      placeId: c.placeId,
      roadKm: c.roadKm,
      starRating: c.starRating,
      rating: c.rating === null ? null : Number(c.rating),
      reviewCount: c.reviewCount,
      ratingSource: c.ratingSource,
      ratingSourceUrl: c.ratingSourceUrl,
      websiteUrl: c.websiteUrl,
      mapsUrl: mapsOf(c),
      compsetRole: c.compsetRole,
      active: c.active,
      retiredReason: c.retiredReason,
      observedAt: c.ratingObservedAt ?? c.verifiedAt ?? c.updatedAt,
      parentId: c.parentId,
      parentMapsUrl: mapsOf(c.parent),
    })),
    promos: activePromos.map((p) => ({ ...p, discount: p.discount === null ? null : Number(p.discount) })),
    reviews,
    articles: articles
      .map((a) => ({
        id: a.id,
        title: a.title,
        url: a.marketItem?.articleUrl ?? a.canonicalUrl,
        publisher: a.source.name,
        publishedAt: a.publishedAt,
        kind: a.marketItem?.kind ?? null,
        location: a.marketItem?.location ?? null,
        distanceKm: a.marketItem?.distanceKm ?? null,
        readSummary: a.marketItem?.readSummary ?? null,
        readNote: a.marketItem?.readNote ?? null,
        outlets: a.marketItem?.outlets ?? [],
      }))
      .sort(newestArticleFirst)
      .slice(0, NEWS_LIMIT),
    tpk: null,
    marketSize,
    ratesCapturedAt: RESORT_ROOM_RATE_SOURCE.capturedAt,
    internalSignals,
    rates,
    facts: facts.map((f) => ({
      id: f.id,
      competitorId: f.competitorId,
      section: f.section,
      key: f.key,
      value: f.value,
      sourceUrl: f.sourceUrl,
      observedAt: f.observedAt,
    })),
    visualInsights: (visualInsightsData.insights as Record<string, { designStyle: string; ambience: string; keyVisualElements: string[]; photoCount: number }>) ?? {},
    galleryPhotoCounts,
    officialMenus: (officialMenuData.outlets as Record<string, { items: { name: string; price: number; category: string | null; unit: string | null }[] }>) ?? {},
    competitorMenus: mergedCompetitorMenus,
    socialAccounts: OFFICIAL_SOCIAL_ACCOUNTS,
    socialPosts: mergedSocialPosts,
    socialFollowers,
    ownSocialExtras,
    competitorSocial: competitorSocialBundle.competitorSocial,
    officialRoomTypes: enrichedOfficialRoomTypes,
    competitorRoomTypes,
    breakfastRates,
    executiveBreakfastNote: executiveBreakfast.executiveNote,
    roomCorridors,
    goals: goals.map((g) => ({
      outletKey: g.outletKey,
      month: g.month.toISOString().slice(0, 10),
      targetRevenueGrowthPct: g.targetRevenueGrowthPct !== null ? Number(g.targetRevenueGrowthPct) : null,
      targetRating: g.targetRating !== null ? Number(g.targetRating) : null,
      strategy: g.strategy,
      decisions: g.decisions,
      filledBy: g.filledBy,
      evaluation: g.evaluation,
      updatedAt: g.updatedAt,
    })),
    monthlySnapshots: monthlySnapshots.map((s) => ({
      outletKey: s.outletKey,
      month: s.month.toISOString().slice(0, 10),
      googleRating: s.googleRating !== null ? Number(s.googleRating) : null,
      pricePositioningIndex: s.pricePositioningIndex !== null ? Number(s.pricePositioningIndex) : null,
      reviewsRecorded: s.reviewsRecorded,
      capturedAt: s.capturedAt,
    })),
    holisticScores,
    outletPromoSignals,
    vhpCloudSync,
    vhpDeepSummary,
    pnlSummary,
    adsAndBookings,
    guestDemographics,
    tiktokStudio,
    engineeringSummary,
    forecastSummary,
    visualObservedAt: typeof visualInsightsData.readAt === "string" ? visualInsightsData.readAt : null,
    officialMenuObservedAt: typeof officialMenuData.source?.capturedAt === "string" ? officialMenuData.source.capturedAt : null,
  };
}

export async function buildKnowledgeGraph(rangeOrNow?: DayRange | Date, options?: BuildKnowledgeGraphOptions): Promise<KnowledgeGraph> {
  if (
    options?.bypassCache ||
    options?.client ||
    options?.internalSignals !== undefined ||
    options?.outletPromoSignals !== undefined
  ) {
    return assembleGraph(await loadGraphInput(rangeOrNow, options));
  }
  const range = isDayRange(rangeOrNow) ? rangeOrNow : null;
  const now = range ? range.to : rangeOrNow instanceof Date ? rangeOrNow : new Date();
  const key = `${range ? `range:${wibDay(range.from)}..${wibDay(range.to)}` : `asof:${wibDay(now)}`}:ads:${options?.includeExternalAds ? "1" : "0"}`;
  const propertyId = (process.env.SHEETS_PROPERTY_ID ?? process.env.MARKETING_PROPERTY_ID ?? "").trim();
  return withCache(
    async () => assembleGraph(await loadGraphInput(rangeOrNow, options)),
    ["knowledge-graph", key],
    {
      tags: [
        CACHE_TAGS.knowledgeGraph,
        CACHE_TAGS.internalSignals,
        CACHE_TAGS.marketCompetitors,
        CACHE_TAGS.marketingSosmed,
        CACHE_TAGS.outletPromoMetaIg,
        CACHE_TAGS.marketingGoals,
        CACHE_TAGS.vhpResortDemographics,
        ...(propertyId
          ? [
              CACHE_TAGS.vhpSyncState(propertyId),
              CACHE_TAGS.sheets(propertyId),
              CACHE_TAGS.revenueForecast(propertyId),
            ]
          : []),
      ],
      revalidate: CACHE_TTL.marketIntelligence,
    },
  );
}
