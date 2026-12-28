import { NextResponse, type NextRequest } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/auth/cron-secret";
import {
  invalidateForecastCaches,
  invalidateMarketRefreshCaches,
  invalidateUnifiedSyncCaches,
} from "@/lib/cache/invalidation";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;
const VALID_SCOPES = new Set(["market", "forecast", "all"] as const);
type RevalidateScope = "market" | "forecast" | "all";

export interface CronRevalidateCacheDeps {
  invalidateMarket?: (propertyId?: string) => void;
  invalidateForecast?: (propertyId: string) => void;
  env?: Record<string, string | undefined>;
}

/**
 * Endpoint invalidasi Next.js Data Cache terautentikasi (`Authorization: Bearer $CRON_SECRET`, timingSafeEqual)
 * yang dipanggil GitHub Actions (`nightly-market-scrape.yml` & `weekly-forecast-train.yml`) tepat setelah menulis
 * data baru ke Supabase / Supabase Storage, agar cache Vercel (termasuk 6 jam `marketingImpact` & 1 jam `revenueForecast`)
 * langsung segar tanpa menunggu TTL habis.
 */
export function createCronRevalidateCacheHandler(deps: CronRevalidateCacheDeps = {}) {
  return async function POST(request: NextRequest | Request) {
    const env = deps.env ?? process.env;
    const secret = env.CRON_SECRET?.trim();
    if (!secret) {
      return NextResponse.json(
        { ok: false, error: "CRON_SECRET wajib diisi." },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }
    if (!isAuthorizedCronRequest(request, secret)) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }

    let rawScope: unknown = "all";
    const contentLength = request.headers.get("content-length");
    if (contentLength !== "0") {
      const text = await request.text().catch(() => "");
      if (text.trim().length > 0) {
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return NextResponse.json(
            { ok: false, error: "Payload JSON tidak valid." },
            { status: 400, headers: NO_STORE_HEADERS },
          );
        }
        if (body && typeof body === "object" && !Array.isArray(body) && "scope" in body) {
          rawScope = (body as { scope?: unknown }).scope;
        }
      }
    }

    if (typeof rawScope !== "string" || !VALID_SCOPES.has(rawScope as RevalidateScope)) {
      return NextResponse.json(
        { ok: false, error: "Parameter scope harus bernilai 'market', 'forecast', atau 'all'." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const scope = rawScope as RevalidateScope;
    const propertyId = env.SHEETS_PROPERTY_ID?.trim() || env.MARKETING_PROPERTY_ID?.trim() || undefined;

    const invalidated: string[] = [];
    if (scope === "market" || scope === "all") {
      if (deps.invalidateMarket) {
        deps.invalidateMarket(propertyId);
      } else {
        invalidateMarketRefreshCaches(propertyId);
        invalidateUnifiedSyncCaches(propertyId);
      }
      invalidated.push("market");
    }
    if (scope === "forecast" || scope === "all") {
      if (!propertyId) {
        return NextResponse.json(
          { ok: false, error: "SHEETS_PROPERTY_ID atau MARKETING_PROPERTY_ID wajib diisi untuk invalidasi forecast." },
          { status: 500, headers: NO_STORE_HEADERS },
        );
      }
      if (deps.invalidateForecast) {
        deps.invalidateForecast(propertyId);
      } else {
        invalidateForecastCaches(propertyId);
      }
      invalidated.push("forecast");
    }

    return NextResponse.json(
      { ok: true, scope, invalidated, revalidatedAt: new Date().toISOString() },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  };
}

export const POST = createCronRevalidateCacheHandler();
