import "server-only";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { instagramShortcodeFromUrl } from "@/lib/market/browser-social-sync";
import {
  CRAWLED_POSTS,
  latestCapturePerPost,
  parseStoredSocialPost,
} from "@/lib/market/marketing-sosmed";
import { OWN_TEAM_SOURCE } from "@/lib/market/own-promos";
import {
  archiveFeedPost,
  mergeSocialFeeds,
  metaToFeedPost,
  storedFeedPost,
  type MetaFeedStatus,
  type SocialFeedPost,
} from "@/lib/market/social-feed";
import {
  getMetaConfig,
  loadAllInstagramPosts,
  META_ALL_POSTS_MAX_PER_ACCOUNT,
  type InstagramAccount,
} from "@/lib/marketing/meta-instagram";

/** Postingan Instagram dari Graph API Meta beserta daftar akun & status sambungannya. */
export interface MetaFeed {
  accounts?: InstagramAccount[];
  posts: SocialFeedPost[];
  status: MetaFeedStatus;
}

/**
 * Batas per entri Next.js Data Cache adalah 2 MB; 400 postingan ≈ 640 KB tanpa gambar. Tautan gambar dipotong 1.000
 * karakter saat sinkron, jadi tambahannya paling banyak 400 KB per potongan dan seluruh potongan tetap lolos cache.
 */
const SOSMED_CHUNK_SIZE = 400;
/** Bentuk data cache mencakup paginasi penuh Meta, metaMediaId, dan daftar akun IG untuk berbagi lintas endpoint. */
const SOSMED_CACHE_VERSION = "feed-v5";

interface SosmedDbPostRow {
  id: string;
  title: string;
  description: string | null;
  startsAt: Date;
  source: string;
  sourceUrl: string | null;
  imageUrl: string | null;
  createdAt: Date;
  capturedAt: Date;
}

function parseCollabAccounts(description: string | null): string[] {
  if (!description?.trim().startsWith("{")) return [];
  try {
    const parsed = JSON.parse(description) as { collabAccounts?: unknown };
    if (!Array.isArray(parsed.collabAccounts)) return [];
    return parsed.collabAccounts
      .filter((h): h is string => typeof h === "string" && Boolean(h.trim()))
      .map((h) => h.trim().replace(/^@/, "").toLowerCase());
  } catch {
    return [];
  }
}

function dedupePostsByShortcode(rows: SocialFeedPost[]): SocialFeedPost[] {
  const byKey = new Map<string, SocialFeedPost>();
  const order: string[] = [];
  for (const post of rows) {
    const code = post.platform === "instagram" ? instagramShortcodeFromUrl(post.postUrl) : null;
    const key = code ? `ig:${code}` : post.postUrl;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, post);
      order.push(key);
      continue;
    }
    const mergedCollab = new Set<string>([...(prev.collabAccounts ?? []), ...(post.collabAccounts ?? [])]);
    const prevAcc = prev.account?.trim().replace(/^@/, "").toLowerCase();
    const curAcc = post.account?.trim().replace(/^@/, "").toLowerCase();
    if (curAcc && curAcc !== prevAcc) mergedCollab.add(curAcc);
    if (prevAcc) mergedCollab.delete(prevAcc);
    if (mergedCollab.size > 0) {
      prev.collabAccounts = [...mergedCollab].sort();
    }
  }
  return order.map((k) => byKey.get(k)!);
}

async function queryCombinedSosmedPosts(): Promise<SocialFeedPost[]> {
  // 1. Postingan akun resmi yang tersimpan: deduplikasi per sourceUrl & pangkas blob `audit` di PostgreSQL
  // karena `parseStoredSocialPost` selalu menghitung ulang `audit` secara deterministik (hemat ~51% egress description).
  const dbPosts: SosmedDbPostRow[] =
    typeof db.$queryRaw === "function"
      ? await db.$queryRaw<SosmedDbPostRow[]>`
          SELECT id, title, description, "startsAt", source, "sourceUrl", "imageUrl", "createdAt", "capturedAt"
          FROM (
            SELECT DISTINCT ON ("sourceUrl")
              id,
              title,
              CASE
                WHEN description IS NOT NULL
                  AND left(btrim(description, E' \\t\\r\\n'), 1) = '{'
                  AND pg_input_is_valid(description, 'jsonb')
                THEN ((description::jsonb) - 'audit')::text
                ELSE description
              END AS description,
              "startsAt",
              source,
              "sourceUrl",
              "imageUrl",
              "createdAt",
              "capturedAt"
            FROM "CompetitorPromotion"
            WHERE category = 'Postingan Sosmed Tayang'
              AND "sourceUrl" IS NOT NULL
              AND source <> ${OWN_TEAM_SOURCE}
            ORDER BY "sourceUrl", "capturedAt" DESC, "startsAt" DESC
          ) AS latest
          ORDER BY "startsAt" DESC, "capturedAt" DESC
        `
      : latestCapturePerPost(
          await db.competitorPromotion.findMany({
            where: {
              category: "Postingan Sosmed Tayang",
              sourceUrl: { not: null },
              source: { not: OWN_TEAM_SOURCE },
            },
            orderBy: [{ startsAt: "desc" }, { capturedAt: "desc" }],
            select: {
              id: true,
              title: true,
              description: true,
              startsAt: true,
              source: true,
              sourceUrl: true,
              imageUrl: true,
              createdAt: true,
              capturedAt: true,
            },
          }),
        );
  const parsedWithCollab: SocialFeedPost[] = [];
  for (const row of dbPosts) {
    const parsed = parseStoredSocialPost(row);
    if (!parsed) continue;
    const card = storedFeedPost(parsed, { imageUrl: row.imageUrl, collabAccounts: parseCollabAccounts(row.description) });
    if (!card) continue;
    parsedWithCollab.push(card);
  }
  const parsedDbPosts = dedupePostsByShortcode(parsedWithCollab);

  // 2. Gabungkan postingan tersimpan dari DB di urutan teratas, diikuti data crawl riil (dedup URL & shortcode IG)
  const dbUrls = new Set(parsedDbPosts.map((p) => p.postUrl));
  const dbIgCodes = new Set(
    parsedDbPosts.map((p) => instagramShortcodeFromUrl(p.postUrl)).filter((c): c is string => Boolean(c)),
  );
  return [
    ...parsedDbPosts,
    ...CRAWLED_POSTS.filter((p) => {
      if (dbUrls.has(p.postUrl)) return false;
      const code = instagramShortcodeFromUrl(p.postUrl);
      return !code || !dbIgCodes.has(code);
    }).map(archiveFeedPost),
  ];
}

// Singleflight in-process sementara (hanya selama Promise aktif, otomatis dibersihkan di finally) agar dua permintaan
// dingin bersamaan (/api/marketing-sosmed + /api/marketing-sosmed/insights) tidak memaginasi Meta 2x.
let inFlightStoredPosts: Promise<SocialFeedPost[]> | null = null;
let inFlightMetaFeed: Promise<MetaFeed> | null = null;

function singleflightStoredPosts(): Promise<SocialFeedPost[]> {
  if (!inFlightStoredPosts) {
    inFlightStoredPosts = queryCombinedSosmedPosts().finally(() => {
      inFlightStoredPosts = null;
    });
  }
  return inFlightStoredPosts;
}

/** Seluruh postingan tiap akun di portofolio Meta via paginasi cursor. Gagal baca menjadi `status.problem`, tidak pernah dilempar. */
async function loadMetaFeedUncached(): Promise<MetaFeed> {
  const result = await loadAllInstagramPosts(process.env, {
    paginateAll: true,
    maxPerAccount: META_ALL_POSTS_MAX_PER_ACCOUNT,
  });
  return {
    accounts: result.accounts,
    posts: result.posts.map(metaToFeedPost).filter((p): p is SocialFeedPost => p !== null),
    status: {
      keyInstalled: Boolean(getMetaConfig().token),
      connected: result.accounts.map((a) => a.username.toLowerCase()),
      unreadable: result.unreadable,
      problem: result.problem,
      perAccountLimit: 0,
      paginatedAll: true,
      truncated: result.truncated,
    },
  };
}

function singleflightMetaFeed(): Promise<MetaFeed> {
  if (!inFlightMetaFeed) {
    inFlightMetaFeed = loadMetaFeedUncached().finally(() => {
      inFlightMetaFeed = null;
    });
  }
  return inFlightMetaFeed;
}

/** Daftar postingan tersimpan DB + arsip yang di-chunk di Next.js Data Cache (tag `marketingSosmed`). */
export async function loadCachedSosmedPosts(): Promise<SocialFeedPost[]> {
  let localPromise: Promise<SocialFeedPost[]> | null = null;
  const getFresh = () => (localPromise ??= singleflightStoredPosts());

  const meta = await withCache(
    async () => ({ chunkCount: Math.ceil((await getFresh()).length / SOSMED_CHUNK_SIZE) }),
    ["mi-marketing-sosmed-meta", SOSMED_CACHE_VERSION],
    { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
  );
  if (meta.chunkCount === 0) return [];
  const chunks = await Promise.all(
    Array.from({ length: meta.chunkCount }, (_, idx) =>
      withCache(
        async () => (await getFresh()).slice(idx * SOSMED_CHUNK_SIZE, (idx + 1) * SOSMED_CHUNK_SIZE),
        ["mi-marketing-sosmed-chunk", SOSMED_CACHE_VERSION, String(idx)],
        { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
      ),
    ),
  );
  return chunks.flat();
}

class UncacheableMetaFeedError extends Error {
  readonly feed: MetaFeed;
  constructor(feed: MetaFeed) {
    super("Transient Meta feed failure; skip Data Cache");
    this.feed = feed;
  }
}

/**
 * Seluruh postingan & akun Meta hasil paginasi penuh, di-chunk per 400 postingan agar selalu aman di bawah batas
 * 2 MB Next.js Data Cache dan dibagikan bersama antara `/api/marketing-sosmed` dan `/api/marketing-sosmed/insights`.
 * Galat transien Meta (ketika kunci terpasang tetapi respons gagal/terpotong) tidak di-cache 5 menit.
 */
export async function loadCachedMetaFeed(): Promise<MetaFeed> {
  let localPromise: Promise<MetaFeed> | null = null;
  const getFresh = () => (localPromise ??= singleflightMetaFeed());

  try {
    const header = await withCache(
      async () => {
        const full = await getFresh();
        if (full.status.keyInstalled && full.status.problem && (full.posts.length === 0 || full.status.truncated)) {
          throw new UncacheableMetaFeedError(full);
        }
        return {
          accounts: full.accounts ?? [],
          status: full.status,
          chunkCount: Math.ceil(full.posts.length / SOSMED_CHUNK_SIZE),
        };
      },
      ["mi-marketing-sosmed-meta-feed-header", SOSMED_CACHE_VERSION],
      { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
    );

    if (header.chunkCount === 0) {
      return { accounts: header.accounts, posts: [], status: header.status };
    }

    const chunks = await Promise.all(
      Array.from({ length: header.chunkCount }, (_, idx) =>
        withCache(
          async () => (await getFresh()).posts.slice(idx * SOSMED_CHUNK_SIZE, (idx + 1) * SOSMED_CHUNK_SIZE),
          ["mi-marketing-sosmed-meta-feed-chunk", SOSMED_CACHE_VERSION, String(idx)],
          { tags: [CACHE_TAGS.marketingSosmed], revalidate: CACHE_TTL.marketingSosmed },
        ),
      ),
    );

    return {
      accounts: header.accounts,
      posts: chunks.flat(),
      status: header.status,
    };
  } catch (err) {
    if (err instanceof UncacheableMetaFeedError) {
      return err.feed;
    }
    throw err;
  }
}

/** Gabungan postingan tersimpan + paginasi Meta yang identik persis untuk endpoint daftar maupun analitik. */
export async function loadCachedMergedSocialFeed(): Promise<{
  posts: SocialFeedPost[];
  metaFeed: MetaFeed;
}> {
  const [storedPosts, metaFeed] = await Promise.all([loadCachedSosmedPosts(), loadCachedMetaFeed()]);
  const posts = mergeSocialFeeds(metaFeed.posts, storedPosts, {
    connectedAccounts: metaFeed.status.connected,
    unreadableAccounts: metaFeed.status.unreadable,
  });
  return { posts, metaFeed };
}
