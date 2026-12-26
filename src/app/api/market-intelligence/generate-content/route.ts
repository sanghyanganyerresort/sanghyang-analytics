import { NextResponse } from "next/server";
import { requireFullMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { failureReason } from "@/lib/ai/market-analyst";
import { generateSocialContentDrafts, parseGenerateContentPayload } from "@/lib/market/ai-content-generator";

export function createGenerateContentPost(deps?: {
  checkAccess?: MarketingApiAccessGuard;
  generate?: typeof generateSocialContentDrafts;
}) {
  return async function POST(request: Request) {
    const refused = deps?.checkAccess
      ? await requireMarketingApiAccess(deps.checkAccess)
      : await requireFullMarketingMutationApiAccess();
    if (refused) return refused;

    try {
      const body: unknown = await request.json().catch(() => null);
      const parsed = parseGenerateContentPayload(body);

      if (!parsed.ok) {
        return NextResponse.json(
          { error: parsed.error },
          { status: parsed.status, headers: { "Cache-Control": "no-store" } },
        );
      }

      const bundle = await (deps?.generate ?? generateSocialContentDrafts)(parsed.input);

      return NextResponse.json({ success: true, data: bundle }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      console.error("[generate-content] Error:", error);
      // Klien menambahkan awalan "Draf konten belum bisa dibuat:", jadi route cukup mengirim alasannya.
      return NextResponse.json(
        { error: failureReason(error) },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  };
}

export const POST = createGenerateContentPost();
