import { NextResponse } from "next/server";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL, PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { requireMarketingApiAccess } from "@/lib/marketing/api-auth";
import { countSocialTargets, socialSourceStatuses } from "@/lib/market/social-sources";

export const dynamic = "force-dynamic";

function loadCachedSocialTargets() {
  const pid = process.env.MARKETING_PROPERTY_ID?.trim() || "";
  return withCache(() => countSocialTargets(), ["mi-social-sources-targets", "v1"], {
    tags: [
      CACHE_TAGS.marketingSosmed,
      CACHE_TAGS.marketIntelligence,
      ...(pid ? [CACHE_TAGS.socialPromos(pid)] : []),
    ],
    revalidate: CACHE_TTL.marketingSosmed,
  });
}

/** Status jalur resmi media sosial per sumber untuk Langkah 1 Insight Pasar. Hanya nama kunci yang dikirim, bukan nilainya. */
export async function GET() {
  const refused = await requireMarketingApiAccess();
  if (refused) return refused;

  const sources = socialSourceStatuses(process.env, await loadCachedSocialTargets());
  return NextResponse.json(
    { sources, checkedAt: new Date().toISOString() },
    { headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.medium } },
  );
}
