import { NextRequest, NextResponse } from "next/server";
import { withCache } from "@/lib/cache/cached";
import { invalidateMarketingSosmedCaches } from "@/lib/cache/invalidation";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { ProductionWriteBlockedError } from "@/lib/db";
import {
  BrowserSyncConflictError,
  BrowserSyncValidationError,
  buildSocialSyncTargets,
  loadAllowedSocialHandles,
  persistBrowserSyncBatch,
  sanitizeBrowserSyncPayload,
} from "@/lib/market/browser-social-sync";
import { loadExtensionManifestInfo } from "@/lib/market/extension-zip";
import { getJobStatusSummary } from "@/lib/market/scrape-log";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";

export const dynamic = "force-dynamic";

/** Batas 2 MB per entri Next.js Data Cache: 15.000 URL (~0,9 MB) agar tetap aman bahkan bila arsip bertambah berkali lipat. */
const KNOWN_URLS_CHUNK_SIZE = 15_000;
const BROWSER_SYNC_CACHE_VERSION = "targets-v1";

function browserSyncCacheTags(): readonly string[] {
  const pid = process.env.MARKETING_PROPERTY_ID?.trim() || "";
  return [
    CACHE_TAGS.marketingSosmed,
    CACHE_TAGS.marketCompetitors,
    ...(pid ? [CACHE_TAGS.socialPromos(pid)] : []),
  ];
}

async function loadCachedSocialSyncTargets() {
  const tags = browserSyncCacheTags();
  let freshPromise: ReturnType<typeof buildSocialSyncTargets> | null = null;
  const getFresh = () => (freshPromise ??= buildSocialSyncTargets());

  const meta = await withCache(
    async () => {
      const full = await getFresh();
      return {
        targets: full.targets,
        allowedHandles: full.allowedHandles,
        extensionId: full.extensionId,
        extensionVersion: full.extensionVersion,
        knownChunkCount: Math.ceil(full.knownPostUrls.length / KNOWN_URLS_CHUNK_SIZE),
      };
    },
    ["mi-browser-sync-targets-meta", BROWSER_SYNC_CACHE_VERSION],
    { tags, revalidate: CACHE_TTL.marketingSosmed },
  );

  const knownChunks =
    meta.knownChunkCount === 0
      ? []
      : await Promise.all(
          Array.from({ length: meta.knownChunkCount }, (_, idx) =>
            withCache(
              async () =>
                (await getFresh()).knownPostUrls.slice(
                  idx * KNOWN_URLS_CHUNK_SIZE,
                  (idx + 1) * KNOWN_URLS_CHUNK_SIZE,
                ),
              ["mi-browser-sync-known-chunk", BROWSER_SYNC_CACHE_VERSION, String(idx)],
              { tags, revalidate: CACHE_TTL.marketingSosmed },
            ),
          ),
        );

  return {
    targets: meta.targets,
    allowedHandles: meta.allowedHandles,
    knownPostUrls: knownChunks.flat(),
    extensionId: meta.extensionId,
    extensionVersion: meta.extensionVersion,
  };
}

/**
 * Verifikasi origin dinamis (Zero Hardcode): hanya menerima permintaan same-origin
 * terhadap host aplikasi yang sedang melayani permintaan.
 */
function isSameOriginAllowed(request: NextRequest): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === request.nextUrl.origin;
  }
  return true;
}

export interface BrowserSyncHandlerDeps {
  invalidateCaches?: () => void;
  checkMutationAccess?: MarketingApiAccessGuard;
}

export function createBrowserSyncHandlers(
  checkAccess?: MarketingApiAccessGuard,
  deps?: BrowserSyncHandlerDeps,
) {
  return {
    async GET(request?: NextRequest) {
      const refused = await requireMarketingApiAccess(checkAccess);
      if (refused) return refused;

      try {
        // Mode ringan (?lite=1 atau ?metaOnly=1) dipakai saat deteksi awal ekstensi di halaman Marketing: 0 kueri DB / 0 egress.
        const sp = request?.nextUrl?.searchParams;
        if (sp?.get("lite") === "1" || sp?.get("metaOnly") === "1") {
          const { manifest, extensionId } = loadExtensionManifestInfo();
          return NextResponse.json({
            extensionId,
            extensionVersion: manifest.version,
          });
        }

        const [targetInfo, socialJob] = await Promise.all([
          loadCachedSocialSyncTargets(),
          getJobStatusSummary("social"),
        ]);
        return NextResponse.json({
          targets: targetInfo.targets,
          allowedHandles: targetInfo.allowedHandles,
          knownPostUrls: targetInfo.knownPostUrls,
          extensionId: targetInfo.extensionId,
          extensionVersion: targetInfo.extensionVersion,
          socialJob,
        });
      } catch (err) {
        console.error("[api/marketing-sosmed/browser-sync] Galat GET:", err);
        return NextResponse.json({ error: "Gagal menyusun daftar akun media sosial." }, { status: 500 });
      }
    },

    async POST(request: NextRequest) {
      const refused = deps?.checkMutationAccess
        ? await requireMarketingApiAccess(deps.checkMutationAccess)
        : checkAccess
          ? await requireMarketingApiAccess(checkAccess)
          : await requireMarketingMutationApiAccess();
      if (refused) return refused;

      if (!isSameOriginAllowed(request)) {
        return NextResponse.json({ error: "Origin permintaan ditolak." }, { status: 403 });
      }

      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return NextResponse.json({ error: "Payload JSON tidak valid." }, { status: 400 });
      }

      try {
        const allowedHandles = await loadAllowedSocialHandles();
        const validated = sanitizeBrowserSyncPayload(rawBody, allowedHandles);
        const saved = await persistBrowserSyncBatch(validated);
        // Invalidasi cache hanya saat sinkronisasi selesai atau terjeda tantangan; jangan memecah cache 400x di batch tengah.
        if (validated.finalizeRun || validated.pausedChallenge !== null) {
          if (deps?.invalidateCaches) {
            deps.invalidateCaches();
          } else {
            invalidateMarketingSosmedCaches();
          }
        }
        return NextResponse.json({
          success: true,
          ...saved,
        });
      } catch (err) {
        if (err instanceof BrowserSyncValidationError) {
          return NextResponse.json({ error: err.message }, { status: 422 });
        }
        if (err instanceof BrowserSyncConflictError) {
          return NextResponse.json({ error: err.message }, { status: 409 });
        }
        if (err instanceof ProductionWriteBlockedError) {
          return NextResponse.json({ error: err.message }, { status: 403 });
        }
        console.error("[api/marketing-sosmed/browser-sync] Galat POST:", err);
        return NextResponse.json({ error: "Gagal menyimpan hasil sinkronisasi media sosial." }, { status: 500 });
      }
    },
  };
}

const handlers = createBrowserSyncHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
