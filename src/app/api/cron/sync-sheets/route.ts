import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/auth/cron-secret";
import { invalidateTags } from "@/lib/cache/cached";
import { invalidateForecastCaches } from "@/lib/cache/invalidation";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { trainAndPersistRevenueForecast } from "@/lib/forecast/pipeline";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { syncAllSheets } from "@/lib/sheets/sync";

// Membaca workbook DML memakan ~10 dtk secara lokal; beri ruang untuk unduhan lambat dan training model prediksi.
export const maxDuration = 300;

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

/**
 * Vercel Cron (vercel.json, "0 18 * * 0" UTC = Senin 01:00 WIB) memanggil endpoint ini
 * dengan `Authorization: Bearer $CRON_SECRET` (diverifikasi dengan timingSafeEqual).
 *
 * Menjalankan sinkronisasi Google Sheets DAN pelatihan ulang model prediksi revenue 30 hari (1 bulan)
 * secara terisolasi agar kegagalan satu tahap tidak memblokir tahap lain secara diam-diam,
 * sementara status keduanya dilaporkan jujur dalam respons JSON.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  const propertyId = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!secret || !propertyId) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET dan SHEETS_PROPERTY_ID wajib diisi." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
  if (!isAuthorizedCronRequest(request, secret)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }

  let sheetsFailed = false;
  let results: Awaited<ReturnType<typeof syncAllSheets>> = [];
  let sheetsError: string | null = null;
  try {
    results = await syncAllSheets(propertyId);
    invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
    clearKnowledgeGraphGroundingMemo();
    revalidatePath("/");
    revalidatePath("/data-sheets");
    revalidatePath("/pengaturan");
    revalidatePath("/marketing");
    revalidatePath("/knowledge-graph");
    sheetsFailed = results.some((r) => r.status === "error");
  } catch (error) {
    sheetsFailed = true;
    sheetsError = error instanceof Error ? error.message : String(error);
  }

  let forecast: {
    ok: boolean;
    version?: number;
    dataUntil?: string;
    forecastFrom?: string;
    forecastTo?: string;
    horizonDays?: number;
    winnerModel?: string;
    overallWapePct?: number;
    persistedTarget?: string;
    trainingDurationMs?: number;
    error?: string;
  };
  try {
    const { artifact, persisted } = await trainAndPersistRevenueForecast(propertyId);
    invalidateForecastCaches(propertyId);
    forecast = {
      ok: true,
      version: artifact.version,
      dataUntil: artifact.dataUntil,
      forecastFrom: artifact.payload.forecastFrom,
      forecastTo: artifact.payload.forecastTo,
      horizonDays: artifact.payload.horizonDays,
      winnerModel: artifact.payload.winnerModel,
      overallWapePct: artifact.payload.overallWapePct,
      persistedTarget: persisted.target,
      trainingDurationMs: artifact.diagnostics.trainingDurationMs,
    };
  } catch (error) {
    forecast = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const ok = !sheetsFailed && forecast.ok;
  return NextResponse.json(
    {
      ok,
      results,
      ...(sheetsError ? { sheetsError } : {}),
      forecast,
    },
    { status: ok ? 200 : 500, headers: NO_STORE_HEADERS },
  );
}
