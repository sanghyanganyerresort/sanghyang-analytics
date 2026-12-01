import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { SOCIAL_POST_CATEGORY } from "@/lib/market/outlet-filters";
import { OWN_SOCIAL_POST_CATEGORY } from "@/lib/market/promo-radar";
import { resolveSocialThumbnail, type SocialThumbnailPostInput } from "@/lib/market/social-thumbnail";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIVATE_THUMBNAIL_CACHE = "private, max-age=21600, stale-while-revalidate=86400";

export type SocialThumbnailPostRecord = SocialThumbnailPostInput;

export interface SocialThumbnailRouteDeps {
  findPost?: (id: string) => Promise<SocialThumbnailPostRecord | null>;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

interface ThumbnailDbRow {
  id: string;
  platform: string;
  source_url: string;
  image_url: string | null;
}

async function findPostInDb(id: string): Promise<SocialThumbnailPostRecord | null> {
  const rows = await db.$queryRaw<ThumbnailDbRow[]>`
    SELECT
      cp.id::text AS id,
      CASE
        WHEN lower(coalesce(
          CASE
            WHEN cp.description IS NOT NULL
              AND left(btrim(cp.description, E' \t\r\n'), 1) = '{'
              AND pg_input_is_valid(cp.description, 'jsonb')
            THEN (cp.description::jsonb)->>'platform'
            ELSE NULL
          END,
          cp.source
        )) LIKE '%tiktok%' THEN 'tiktok'
        ELSE 'instagram'
      END AS platform,
      cp."sourceUrl" AS source_url,
      cp."imageUrl" AS image_url
    FROM "CompetitorPromotion" cp
    JOIN "Competitor" c ON c.id = cp."competitorId"
    WHERE cp.id = ${id}::uuid
      AND c.active = true
      AND cp.category IN (${SOCIAL_POST_CATEGORY}, ${OWN_SOCIAL_POST_CATEGORY})
      AND cp."sourceUrl" IS NOT NULL
      AND cp."sourceUrl" ~* '^https://'
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform === "tiktok" ? "tiktok" : "instagram",
    postUrl: row.source_url,
    imageUrl: row.image_url,
  };
}

/**
 * Proxy same-origin terautentikasi untuk thumbnail postingan media sosial.
 * Hanya menerima UUID baris `CompetitorPromotion` (tidak pernah menerima URL arbitrer dari klien)
 * agar bebas SSRF sekaligus mengatasi tanda tangan CDN Instagram/TikTok yang kadaluarsa dan header CORP same-origin.
 */
export function createSocialThumbnailGet(
  checkAccess?: MarketingApiAccessGuard,
  deps?: SocialThumbnailRouteDeps,
) {
  const findPost = deps?.findPost ?? findPostInDb;

  return async function GET(request: Request): Promise<Response> {
    const refused = await requireMarketingApiAccess(checkAccess);
    if (refused) return refused;

    const id = new URL(request.url).searchParams.get("id")?.trim() ?? "";
    if (!UUID_RE.test(id)) {
      return NextResponse.json(
        { error: "Parameter id postingan tidak sah. Gunakan UUID postingan yang tercatat di aplikasi." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const record = await findPost(id);
    if (!record) {
      return new Response(null, {
        status: 404,
        headers: {
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Thumbnail-Reason": "not_found",
        },
      });
    }

    const result = await resolveSocialThumbnail(record, {
      fetchImpl: deps?.fetchImpl,
      nowMs: deps?.nowMs,
    });

    if (!result.ok) {
      return new Response(null, {
        status: 404,
        headers: {
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Thumbnail-Reason": result.reason,
        },
      });
    }

    const body = new Uint8Array(result.bytes.byteLength);
    body.set(result.bytes);

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Content-Length": String(body.byteLength),
        "Cache-Control": PRIVATE_THUMBNAIL_CACHE,
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Thumbnail-Source": result.source,
      },
    });
  };
}

export const GET = createSocialThumbnailGet();
