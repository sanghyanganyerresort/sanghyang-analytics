import { NextResponse, type NextRequest } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/auth/cron-secret";
import { invalidateForecastCaches } from "@/lib/cache/invalidation";
import { trainAndPersistRevenueForecast } from "@/lib/forecast/pipeline";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

type TrainRunner = typeof trainAndPersistRevenueForecast;
type InvalidateRunner = typeof invalidateForecastCaches;

export interface CronTrainForecastDeps {
  train?: TrainRunner;
  invalidate?: InvalidateRunner;
  env?: Record<string, string | undefined>;
}

/**
 * Factory handler untuk `/api/cron/train-forecast` (dapat diuji unit secara terisolasi).
 * Gagal tertutup bila `CRON_SECRET` atau ID properti kosong (`500`) atau token Bearer tidak cocok (`401`).
 */
export function createCronTrainForecastHandler(deps: CronTrainForecastDeps = {}) {
  return async function GET(request: NextRequest | Request) {
    const env = deps.env ?? process.env;
    const secret = env.CRON_SECRET?.trim();
    const propertyId = env.SHEETS_PROPERTY_ID?.trim() || env.MARKETING_PROPERTY_ID?.trim();
    if (!secret || !propertyId) {
      return NextResponse.json(
        { ok: false, error: "CRON_SECRET dan SHEETS_PROPERTY_ID/MARKETING_PROPERTY_ID wajib diisi." },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }
    if (!isAuthorizedCronRequest(request, secret)) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
    }

    try {
      const runTrain = deps.train ?? trainAndPersistRevenueForecast;
      const { artifact, persisted } = await runTrain(propertyId);
      if (deps.invalidate) {
        deps.invalidate(propertyId);
      } else {
        invalidateForecastCaches(propertyId);
      }
      return NextResponse.json(
        {
          ok: true,
          version: artifact.version,
          propertyId,
          dataUntil: artifact.dataUntil,
          forecastFrom: artifact.payload.forecastFrom,
          forecastTo: artifact.payload.forecastTo,
          horizonDays: artifact.payload.horizonDays,
          winnerModel: artifact.payload.winnerModel,
          overallWapePct: artifact.payload.overallWapePct,
          trainedAt: artifact.trainedAt,
          persistedTarget: persisted.target,
          trainingDurationMs: artifact.diagnostics.trainingDurationMs,
        },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return NextResponse.json(
        { ok: false, error: `Pelatihan model prediksi gagal: ${message}` },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }
  };
}

export const GET = createCronTrainForecastHandler();
