import { NextResponse } from "next/server";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL, PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { getMetaConfig, loadAllInstagramPosts, META_RECENT_POSTS_PER_ACCOUNT } from "@/lib/marketing/meta-instagram";
import { instagramShortcodeFromUrl } from "@/lib/market/browser-social-sync";
import {
  CRAWLED_POSTS,
  CRAWLED_POSTS_SOURCE,
  INSTAGRAM_ACCOUNTS,
  OFFICIAL_SOCIAL_ACCOUNTS,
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

export const dynamic = "force-dynamic";

/** Postingan Instagram dari Graph API Meta beserta status sambungannya. */
interface MetaFeed {
  posts: SocialFeedPost[];
  status: MetaFeedStatus;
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

/**
 * Batas per entri Next.js Data Cache adalah 2 MB; 400 postingan ≈ 640 KB tanpa gambar. Tautan gambar dipotong 1.000
 * karakter saat sinkron, jadi tambahannya paling banyak 400 KB per potongan dan seluruh potongan tetap lolos cache.
 */
const SOSMED_CHUNK_SIZE = 400;
/** Bentuk data cache berubah (tanpa catatan tim & tanpa tautan uji sintetis): entri lama tidak dibaca lagi. */
const SOSMED_CACHE_VERSION = "feed-v3";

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

async function loadCachedSosmedPosts(): Promise<SocialFeedPost[]> {
  // Singleflight lokal per permintaan: saat cache miss, DB tetap hanya dikueri 1 kali untuk mengisi seluruh chunk.
  let freshPromise: Promise<SocialFeedPost[]> | null = null;
  const getFresh = () => (freshPromise ??= queryCombinedSosmedPosts());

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

/** Postingan terbaru tiap akun di portofolio Meta. Gagal baca menjadi `status.problem`, tidak pernah dilempar. */
async function loadMetaFeed(): Promise<MetaFeed> {
  const result = await loadAllInstagramPosts(process.env, { limit: META_RECENT_POSTS_PER_ACCOUNT });
  return {
    posts: result.posts.map(metaToFeedPost).filter((p): p is SocialFeedPost => p !== null),
    status: {
      keyInstalled: Boolean(getMetaConfig().token),
      connected: result.accounts.map((a) => a.username.toLowerCase()),
      unreadable: result.unreadable,
      problem: result.problem,
      perAccountLimit: META_RECENT_POSTS_PER_ACCOUNT,
    },
  };
}

// Route ini force-dynamic, jadi fetch Meta tidak tersimpan di cache fetch; tanpa cache ini setiap buka tab Media Sosial
// memanggil Graph API untuk daftar akun dan untuk tiap akun. Sinkron ekstensi dan isian tim mematikan tag yang sama.
const loadCachedMetaFeed = (): Promise<MetaFeed> =>
  withCache(loadMetaFeed, ["mi-marketing-sosmed-meta-feed", SOSMED_CACHE_VERSION], {
    tags: [CACHE_TAGS.marketingSosmed],
    revalidate: CACHE_TTL.marketingSosmed,
  });

/**
 * `loadMeta` kosong = GET tanpa Graph API Meta (uji route memakai DB lokal saja dan tidak boleh memanggil Meta).
 * Ekspor GET halaman memasang pemuat Meta ber-cache.
 */
export function createMarketingSosmedHandlers(checkAccess?: MarketingApiAccessGuard, loadMeta?: () => Promise<MetaFeed>) {
  return {
    async GET() {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      try {
        const [storedPosts, metaFeed] = await Promise.all([loadCachedSosmedPosts(), loadMeta ? loadMeta() : null]);
        return NextResponse.json(
          {
            success: true,
            posts: metaFeed
              ? mergeSocialFeeds(metaFeed.posts, storedPosts, {
                  connectedAccounts: metaFeed.status.connected,
                  unreadableAccounts: metaFeed.status.unreadable,
                })
              : storedPosts,
            meta: metaFeed?.status ?? null,
            crawledSource: CRAWLED_POSTS_SOURCE,
            accounts: INSTAGRAM_ACCOUNTS,
            officialAccounts: OFFICIAL_SOCIAL_ACCOUNTS,
          },
          { headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard } },
        );
      } catch (error) {
        console.error("[api/marketing-sosmed] Galat GET postingan sosmed:", error);
        return NextResponse.json(
          {
            success: false,
            error: "Gagal mengambil data postingan media sosial.",
            detail: (error as Error).message,
          },
          { status: 500 }
        );
      }
    },

    async POST() {
      const refused = checkAccess
        ? await requireMarketingApiAccess(checkAccess)
        : await requireMarketingMutationApiAccess();
      if (refused) return refused;
      return NextResponse.json(
        {
          success: false,
          error:
            "Pencatatan postingan manual oleh tim telah dihapus dari aplikasi. Data Media Sosial dibaca otomatis dari Meta Graph API dan Ekstensi Chrome.",
        },
        { status: 410 },
      );
    },
  };
}

const handlers = createMarketingSosmedHandlers(undefined, loadCachedMetaFeed);
export const GET = handlers.GET;
export const POST = handlers.POST;
