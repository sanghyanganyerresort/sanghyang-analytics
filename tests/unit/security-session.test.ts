/**
 * tests/unit/security-session.test.ts
 *
 * Verifikasi keamanan autentikasi & otorisasi Sanghyang Analytics:
 * 1. Perbandingan rahasia waktu konstan `timingSafeEqual` untuk `CRON_SECRET`.
 * 2. Validasi header `Authorization: Bearer <CRON_SECRET>` (`isAuthorizedCronRequest`).
 * 3. Penjaga akses API Marketing tunggal (`requireMarketingApiAccess` -> 401/403 JSON, 0 APP_PASSWORD/SESSION_SECRET).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { isAuthorizedCronRequest, timingSafeSecretMatch } from "../../src/lib/auth/cron-secret";
import { requireMarketingApiAccess } from "../../src/lib/marketing/api-auth";
import { createCronTrainForecastHandler } from "../../src/app/api/cron/train-forecast/route";

describe("Keamanan Cron Secret (timingSafeEqual)", () => {
  test("timingSafeSecretMatch membandingkan rahasia secara waktu konstan dan akurat", () => {
    assert.equal(timingSafeSecretMatch("sanghyang-cron-2026", "sanghyang-cron-2026"), true);
    assert.equal(timingSafeSecretMatch("salah-ketik", "sanghyang-cron-2026"), false);
    assert.equal(timingSafeSecretMatch("", "sanghyang-cron-2026"), false);
    assert.equal(timingSafeSecretMatch(null, "sanghyang-cron-2026"), false);
    assert.equal(timingSafeSecretMatch(12345, "sanghyang-cron-2026"), false);
    assert.equal(timingSafeSecretMatch("sanghyang-cron-2026", ""), false);
  });

  test("isAuthorizedCronRequest memvalidasi Bearer CRON_SECRET dan gagal tertutup saat kosong", () => {
    const okReq = new Request("http://localhost:3001/api/cron/scrape", {
      headers: { authorization: "Bearer rahasia-cron-valid" },
    });
    assert.equal(isAuthorizedCronRequest(okReq, "rahasia-cron-valid"), true);
    assert.equal(isAuthorizedCronRequest(okReq, "rahasia-berbeda"), false);
    assert.equal(isAuthorizedCronRequest(okReq, ""), false);

    const noPrefix = new Request("http://localhost:3001/api/cron/scrape", {
      headers: { authorization: "rahasia-cron-valid" },
    });
    assert.equal(isAuthorizedCronRequest(noPrefix, "rahasia-cron-valid"), false);

    const missingHeader = new Request("http://localhost:3001/api/cron/scrape");
    assert.equal(isAuthorizedCronRequest(missingHeader, "rahasia-cron-valid"), false);
  });
});

describe("Keamanan Penjaga Akses API Tunggal (Supabase Auth + MARKETING_PROPERTY_ID)", () => {
  test("requireMarketingApiAccess mengembalikan 401 JSON saat sesi tidak valid atau di luar request scope", async () => {
    const res401 = await requireMarketingApiAccess(async () => new Response("Silakan login.", { status: 401 }));
    assert.ok(res401);
    assert.equal(res401.status, 401);
    assert.deepEqual(await res401.json(), {
      ok: false,
      error: "Sesi login telah berakhir. Silakan login ulang.",
    });

    const resOutsideScope = await requireMarketingApiAccess(async () => {
      throw new Error("`cookies` was called outside a request scope.");
    });
    assert.ok(resOutsideScope);
    assert.equal(resOutsideScope.status, 401);
  });

  test("requireMarketingApiAccess mengembalikan 403 JSON saat properti tidak cocok dan null saat diizinkan", async () => {
    const res403 = await requireMarketingApiAccess(
      async () => new Response("Tidak ada akses ke Marketing properti ini.", { status: 403 }),
    );
    assert.ok(res403);
    assert.equal(res403.status, 403);
    assert.deepEqual(await res403.json(), {
      ok: false,
      error: "Tidak ada akses ke Marketing properti ini.",
    });

    const allowed = await requireMarketingApiAccess(async () => null);
    assert.equal(allowed, null);
  });
});

describe("Keamanan Endpoint Cron Pelatihan Prediksi (/api/cron/train-forecast)", () => {
  test("gagal tertutup 500 saat CRON_SECRET atau propertyId kosong, dan 401 saat Bearer tidak sah", async () => {
    let trainedCalls = 0;
    const fakeTrain = async () => {
      trainedCalls++;
      throw new Error("tidak boleh dipanggil tanpa otorisasi");
    };

    const handlerMissingSecret = createCronTrainForecastHandler({
      train: fakeTrain as never,
      invalidate: () => {},
      env: { SHEETS_PROPERTY_ID: "prop-1" },
    });
    const res500 = await handlerMissingSecret(new Request("http://localhost:3001/api/cron/train-forecast"));
    assert.equal(res500.status, 500);
    assert.equal(res500.headers.get("cache-control"), "no-store");
    assert.equal(trainedCalls, 0);

    const handlerAuth = createCronTrainForecastHandler({
      train: fakeTrain as never,
      invalidate: () => {},
      env: { CRON_SECRET: "rahasia-latih-2026", SHEETS_PROPERTY_ID: "prop-1" },
    });
    const resNoHeader = await handlerAuth(new Request("http://localhost:3001/api/cron/train-forecast"));
    assert.equal(resNoHeader.status, 401);
    assert.equal(resNoHeader.headers.get("cache-control"), "no-store");

    const resWrongToken = await handlerAuth(
      new Request("http://localhost:3001/api/cron/train-forecast", {
        headers: { authorization: "Bearer token-salah" },
      }),
    );
    assert.equal(resWrongToken.status, 401);
    assert.equal(trainedCalls, 0);
  });

  test("mengizinkan Bearer CRON_SECRET sah, menginvalidasi cache, dan mengembalikan Cache-Control no-store", async () => {
    let invalidatedProp: string | null = null;
    const handler = createCronTrainForecastHandler({
      env: { CRON_SECRET: "rahasia-latih-2026", SHEETS_PROPERTY_ID: "prop-1" },
      invalidate: (pid) => {
        invalidatedProp = pid;
      },
      train: async (pid) =>
        ({
          artifact: {
            version: 1,
            propertyId: pid,
            dataUntil: "2026-11-29",
            trainedAt: "2026-11-30T01:00:00.000Z",
            featureNames: [],
            payload: {
              version: 1,
              propertyId: pid,
              dataUntil: "2026-11-29",
              horizonDays: 14,
              forecastFrom: "2026-11-30",
              forecastTo: "2026-12-13",
              trainedAt: "2026-11-30T01:00:00.000Z",
              winnerModelId: "stacking_ensemble",
              winnerModel: "Kombinasi Multi-Faktor",
              overallWapePct: 18.5,
              overallMae: 0,
              leaderboard: [],
              totalByDay: {},
              outletsByDay: {},
              outletMeta: {},
            },
            diagnostics: {
              sampleDays: 333,
              cvFolds: 6,
              trainingDurationMs: 1200,
              featureCount: 58,
              hasNewsData: true,
              hasPromoData: true,
              hasAdsData: false,
              hasOccupancyData: true,
              hasCompetitorData: true,
              hasReviewData: true,
              hasTpkData: true,
            },
          },
          persisted: { target: "local-file", location: "data/forecast-cache/prop-1.json" },
        }) as never,
    });

    const res = await handler(
      new Request("http://localhost:3001/api/cron/train-forecast", {
        headers: { authorization: "Bearer rahasia-latih-2026" },
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(invalidatedProp, "prop-1");
    const body = (await res.json()) as { ok: boolean; horizonDays: number; overallWapePct: number };
    assert.equal(body.ok, true);
    assert.equal(body.horizonDays, 14);
    assert.equal(body.overallWapePct, 18.5);
  });
});
