import { NextResponse } from "next/server";
import { PRIVATE_CACHE_CONTROL } from "@/lib/cache/tags";
import { parseDayRange, presetRange, wibDay } from "@/lib/market/date-range";
import { loadSocialCompareData } from "@/lib/market/social-compare-data";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { isOutletKey, OUTLET_KEYS, type OutletChoice } from "@/lib/marketing/market-intelligence-types";

export const dynamic = "force-dynamic";

/**
 * Endpoint perbandingan performa media sosial Sanghyang vs kompetitor aktif per outlet.
 * Hanya dapat diakses pengguna yang telah login dengan wewenang properti Marketing.
 */
export function createSocialCompareGet(checkAccess?: MarketingApiAccessGuard) {
  return async function GET(request: Request) {
    const refused = await requireMarketingApiAccess(checkAccess);
    if (refused) return refused;

    const params = new URL(request.url).searchParams;
    const rawOutlet = params.get("outlet");
    let outlet: OutletChoice = "resort";
    if (rawOutlet !== null) {
      if (rawOutlet !== "all" && !isOutletKey(rawOutlet)) {
        return NextResponse.json(
          { error: `Outlet tidak dikenal: ${rawOutlet || "(kosong)"}. Pakai all atau salah satu: ${OUTLET_KEYS.join(", ")}.` },
          { status: 400 },
        );
      }
      outlet = rawOutlet;
    }

    const customRange = parseDayRange(params.get("from"), params.get("to"));
    if (customRange === "invalid") {
      return NextResponse.json(
        { error: "Rentang tanggal from/to tidak sah. Gunakan format YYYY-MM-DD dengan from <= to dan rentang maksimal 400 hari." },
        { status: 400 },
      );
    }

    const resolvedRange = customRange ?? presetRange("30d", new Date());
    const fromDay = wibDay(resolvedRange.from);
    const toDay = wibDay(resolvedRange.to);

    const payload = await loadSocialCompareData(outlet, fromDay, toDay);
    return NextResponse.json(payload, {
      headers: { "Cache-Control": PRIVATE_CACHE_CONTROL.standard },
    });
  };
}

export const GET = createSocialCompareGet();
