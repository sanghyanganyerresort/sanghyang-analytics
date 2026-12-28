import { NextRequest, NextResponse } from "next/server";
import { requireFullMarketingApiAccess } from "@/lib/auth/rbac";
import { PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { todayISO } from "@/lib/format-date";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { resolveDefaultMarketingDateRange } from "@/lib/marketing/date-range";
import { loadVhpResortDemographics } from "@/lib/marketing/resort-demographics-server";
import { isValidIsoDay } from "@/lib/marketing/social-insights-server";

export const dynamic = "force-dynamic";

export function createResortDemographicsHandlers(
  checkAccess?: MarketingApiAccessGuard,
  loader: typeof loadVhpResortDemographics = loadVhpResortDemographics,
  getToday: () => string = todayISO,
) {
  return {
    async GET(request: NextRequest) {
      const refused = checkAccess
        ? await requireMarketingApiAccess(checkAccess)
        : await requireFullMarketingApiAccess();
      if (refused) return refused;

      const sp = request.nextUrl.searchParams;
      const today = getToday();
      const defaultStart = `${today.slice(0, 7)}-01`;
      const rawStart = sp.get("startDate")?.trim() ?? "";
      const rawEnd = sp.get("endDate")?.trim() ?? "";

      if ((rawStart || rawEnd) && (!isValidIsoDay(rawStart) || !isValidIsoDay(rawEnd) || rawStart > rawEnd)) {
        return NextResponse.json(
          { success: false, error: "Rentang tanggal tidak valid (gunakan YYYY-MM-DD dan startDate <= endDate)." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }

      const hasExplicitRange = Boolean(rawStart && rawEnd);
      const startDate = hasExplicitRange ? rawStart : defaultStart;
      const endDate = hasExplicitRange ? rawEnd : today;

      try {
        let data = await loader(startDate, endDate);
        if (!hasExplicitRange && defaultStart === today && !data.problem && !data.hasData) {
          const fallback = resolveDefaultMarketingDateRange(today, {
            hasCurrentMonthData: false,
            latestDataDay: data.availableDataRange?.to ?? null,
          });
          if (fallback.usedRollingFallback) {
            data = await loader(fallback.startDate, fallback.endDate);
          }
        }
        if (data.problem) {
          return NextResponse.json(
            { success: false, error: data.problem, data },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
        return NextResponse.json(
          { success: true, data },
          { headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard } },
        );
      } catch (error) {
        console.error("[api/marketing/resort-demographics] Galat GET:", error);
        return NextResponse.json(
          { success: false, error: "Gagal memuat demografi tamu Kamar & Resort VHP." },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
      }
    },
  };
}

const handlers = createResortDemographicsHandlers();
export const GET = handlers.GET;
