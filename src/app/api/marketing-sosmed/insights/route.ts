import { NextRequest, NextResponse } from "next/server";
import { PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { todayISO } from "@/lib/format-date";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import {
  isValidIsoDay,
  loadCachedSocialDemographics,
  loadCachedSocialInsights,
  resolveOutletChoiceParam,
} from "@/lib/marketing/social-insights-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // Batas eksekusi Vercel Hobby untuk paginasi dingin Meta Graph API

export function createSocialInsightsHandlers(
  checkAccess?: MarketingApiAccessGuard,
  loader: typeof loadCachedSocialInsights = loadCachedSocialInsights,
  demographicsLoader: typeof loadCachedSocialDemographics = loadCachedSocialDemographics,
) {
  return {
    async GET(request: NextRequest) {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      const sp = request.nextUrl.searchParams;
      const outlet = resolveOutletChoiceParam(sp.get("outlet"));
      const scope = sp.get("scope")?.trim().toLowerCase() ?? "";

      if (scope === "demographics") {
        try {
          const data = await demographicsLoader(outlet);
          return NextResponse.json(data, {
            headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard },
          });
        } catch (error) {
          console.error("[api/marketing-sosmed/insights] Galat GET scope=demographics:", error);
          return NextResponse.json(
            {
              success: false,
              error: "Gagal memuat demografi audiens media sosial.",
            },
            { status: 500, headers: { "Cache-Control": "no-store" } },
          );
        }
      }

      const today = todayISO();
      const defaultStart = `${today.slice(0, 7)}-01`;
      const rawStart = sp.get("startDate") ?? "";
      const rawEnd = sp.get("endDate") ?? "";
      const validRange = isValidIsoDay(rawStart) && isValidIsoDay(rawEnd) && rawStart <= rawEnd;
      const startDate = validRange ? rawStart : defaultStart;
      const endDate = validRange ? rawEnd : today;

      try {
        const data = await loader(outlet, startDate, endDate);
        return NextResponse.json(data, {
          headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard },
        });
      } catch (error) {
        console.error("[api/marketing-sosmed/insights] Galat GET:", error);
        return NextResponse.json(
          {
            success: false,
            error: "Gagal memuat analitik alur penonton dan demografi media sosial.",
          },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
      }
    },
  };
}

const handlers = createSocialInsightsHandlers();
export const GET = handlers.GET;
