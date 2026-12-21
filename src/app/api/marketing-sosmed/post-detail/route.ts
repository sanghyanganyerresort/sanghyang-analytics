import { NextRequest, NextResponse } from "next/server";
import { PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { loadSocialPostDetail, SocialPostMediaNotAllowedError } from "@/lib/marketing/social-insights-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAllowedSocialPermalink(raw: string, platform: "instagram" | "tiktok"): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (platform === "instagram") {
      return host === "www.instagram.com" || host === "instagram.com" || host === "m.instagram.com";
    }
    return host === "www.tiktok.com" || host === "tiktok.com" || host === "m.tiktok.com";
  } catch {
    return false;
  }
}

function parseOptionalNumber(raw: string | null): number | null {
  if (!raw || !raw.trim()) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function createPostDetailHandlers(
  checkAccess?: MarketingApiAccessGuard,
  loader: typeof loadSocialPostDetail = loadSocialPostDetail,
) {
  return {
    async GET(request: NextRequest) {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      const sp = request.nextUrl.searchParams;
      const postUrl = sp.get("postUrl")?.trim() ?? "";
      const rawPlatform = sp.get("platform")?.trim().toLowerCase();
      const platform = rawPlatform === "tiktok" ? "tiktok" : rawPlatform === "instagram" ? "instagram" : null;

      if (!platform || !postUrl || !isAllowedSocialPermalink(postUrl, platform)) {
        return NextResponse.json(
          { success: false, error: "Tautan postingan atau platform tidak valid." },
          { status: 400 },
        );
      }

      const mediaId = sp.get("mediaId")?.trim() || null;
      if (mediaId && !/^\d+$/.test(mediaId)) {
        return NextResponse.json(
          { success: false, error: "ID media Instagram harus berupa angka." },
          { status: 400 },
        );
      }

      try {
        const detail = await loader({
          postUrl,
          platform,
          mediaId,
          account: sp.get("account")?.trim() || null,
          postType: sp.get("postType")?.trim() || null,
          mediaProductType: sp.get("mediaProductType")?.trim() || null,
          accountAvgComments: parseOptionalNumber(sp.get("accountAvgComments")),
          reportedComments: parseOptionalNumber(sp.get("reportedComments")),
          fallbackMetrics: {
            views: parseOptionalNumber(sp.get("views")),
            likes: parseOptionalNumber(sp.get("likes")),
            comments: parseOptionalNumber(sp.get("comments")),
            shares: parseOptionalNumber(sp.get("shares")),
          },
        });
        return NextResponse.json(detail, {
          headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard },
        });
      } catch (error) {
        if (error instanceof SocialPostMediaNotAllowedError) {
          return NextResponse.json(
            { success: false, error: error.message },
            { status: 403, headers: { "Cache-Control": "no-store" } },
          );
        }
        console.error("[api/marketing-sosmed/post-detail] Galat GET:", error);
        return NextResponse.json(
          {
            success: false,
            error: "Gagal memuat rincian postingan dan komentar.",
          },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
      }
    },
  };
}

const handlers = createPostDetailHandlers();
export const GET = handlers.GET;
