import { NextResponse } from "next/server";
import { PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import {
  CRAWLED_POSTS_SOURCE,
  INSTAGRAM_ACCOUNTS,
  OFFICIAL_SOCIAL_ACCOUNTS,
} from "@/lib/market/marketing-sosmed";
import { mergeSocialFeeds } from "@/lib/market/social-feed";
import {
  loadCachedMetaFeed,
  loadCachedSosmedPosts,
  type MetaFeed,
} from "@/lib/marketing/social-feed-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // Batas eksekusi Vercel Hobby untuk paginasi dingin Meta Graph API

/**
 * `loadMeta` kosong = GET tanpa Graph API Meta (uji route memakai DB lokal saja dan tidak boleh memanggil Meta).
 * Ekspor GET halaman memasang pemuat Meta ber-cache yang dibagikan dengan `/api/marketing-sosmed/insights`.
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
          { status: 500 },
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
            "Pencatatan postingan manual oleh tim telah dihapus dari aplikasi. Data Media Sosial dibaca otomatis dari Meta dan Ekstensi Chrome.",
        },
        { status: 410 },
      );
    },
  };
}

const handlers = createMarketingSosmedHandlers(undefined, loadCachedMetaFeed);
export const GET = handlers.GET;
export const POST = handlers.POST;
