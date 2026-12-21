import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { createCronRevalidateCacheHandler } from "./route";

describe("POST /api/cron/revalidate-cache", () => {
  const baseEnv = {
    CRON_SECRET: "secret-cron-test-123",
    SHEETS_PROPERTY_ID: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
  };

  it("gagal tertutup 500 saat CRON_SECRET kosong dan 401 saat Bearer salah/tidak ada", async () => {
    const missingSecret = createCronRevalidateCacheHandler({ env: {} });
    const r500 = await missingSecret(new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", { method: "POST" }));
    expect(r500.status).toBe(500);
    expect(r500.headers.get("cache-control")).toBe("no-store");

    const handler = createCronRevalidateCacheHandler({ env: baseEnv });
    const r401a = await handler(new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", { method: "POST" }));
    expect(r401a.status).toBe(401);

    const r401b = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      }),
    );
    expect(r401b.status).toBe(401);
  });

  it("menolak JSON rusak atau scope tidak dikenal dengan HTTP 400", async () => {
    const handler = createCronRevalidateCacheHandler({
      env: baseEnv,
      invalidateMarket: vi.fn(),
      invalidateForecast: vi.fn(),
    });
    const rBadJson = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: `Bearer ${baseEnv.CRON_SECRET}`, "content-type": "application/json" },
        body: "{bad",
      }),
    );
    expect(rBadJson.status).toBe(400);

    const rBadScope = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: `Bearer ${baseEnv.CRON_SECRET}`, "content-type": "application/json" },
        body: JSON.stringify({ scope: "unknown" }),
      }),
    );
    expect(rBadScope.status).toBe(400);
  });

  it("membilas cache market, forecast, atau keduanya sesuai scope dengan Cache-Control: no-store", async () => {
    const invalidateMarket = vi.fn();
    const invalidateForecast = vi.fn();
    const handler = createCronRevalidateCacheHandler({
      env: baseEnv,
      invalidateMarket,
      invalidateForecast,
    });

    const rMarket = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: `Bearer ${baseEnv.CRON_SECRET}`, "content-type": "application/json" },
        body: JSON.stringify({ scope: "market" }),
      }),
    );
    expect(rMarket.status).toBe(200);
    expect(rMarket.headers.get("cache-control")).toBe("no-store");
    expect(invalidateMarket).toHaveBeenCalledWith(baseEnv.SHEETS_PROPERTY_ID);
    expect(invalidateForecast).not.toHaveBeenCalled();

    invalidateMarket.mockClear();
    const rForecast = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: `Bearer ${baseEnv.CRON_SECRET}`, "content-type": "application/json" },
        body: JSON.stringify({ scope: "forecast" }),
      }),
    );
    expect(rForecast.status).toBe(200);
    expect(invalidateForecast).toHaveBeenCalledWith(baseEnv.SHEETS_PROPERTY_ID);
    expect(invalidateMarket).not.toHaveBeenCalled();

    invalidateForecast.mockClear();
    const rAll = await handler(
      new Request("http://127.0.0.1:3001/api/cron/revalidate-cache", {
        method: "POST",
        headers: { authorization: `Bearer ${baseEnv.CRON_SECRET}` },
      }),
    );
    expect(rAll.status).toBe(200);
    expect(invalidateMarket).toHaveBeenCalledTimes(1);
    expect(invalidateForecast).toHaveBeenCalledTimes(1);
  });
});
