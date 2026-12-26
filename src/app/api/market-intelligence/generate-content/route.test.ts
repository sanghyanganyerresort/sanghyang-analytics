import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createGenerateContentPost } from "./route";

describe("POST /api/market-intelligence/generate-content", () => {
  it("menerjemahkan CreateInteractionClientError 403 ke Bahasa Indonesia dengan Cache-Control: no-store dan tanpa bocor pesan/URL mentah", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const sdk403 = Object.assign(new Error("The caller does not have permission"), {
        name: "CreateInteractionClientError",
        statusCode: 403,
        error: { code: "permission_denied", message: "The caller does not have permission" },
      });
      const handler = createGenerateContentPost({
        checkAccess: async () => null,
        generate: async () => {
          throw sdk403;
        },
      });
      const res = await handler(
        new Request("http://localhost:3001/api/market-intelligence/generate-content", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            outlet: "resort",
            promoTitle: "Promo Akhir Pekan",
            counterStrategy: "Tampilkan paket keluarga tepi pantai",
          }),
        }),
      );
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { error?: string };
      expect(body.error).toMatch(/ditolak|kunci API|izin/i);
      expect(body.error).not.toMatch(/caller does not have permission|aistudio|gemini/i);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("menyertakan Cache-Control: no-store pada 400 validasi dan 200 sukses", async () => {
    const handler = createGenerateContentPost({
      checkAccess: async () => null,
      generate: async () => ({
        competitorContext: { competitorName: "", promoTitle: "Promo", counterStrategy: "Strategi" },
        generatedAt: "2026-12-26T00:00:00.000Z",
        reels: {
          format: "reels",
          headline: "Liburan Anyer",
          hook3Sec: "Pantai tenang",
          visualDirection: "Drone sunrise",
          caption: "Nikmati suasana pantai Anyer.",
          audioRecommendation: "Akustik santai",
          callToAction: "Pesan langsung",
          hashtags: ["#Anyer"],
        },
        tiktok: {
          format: "tiktok",
          headline: "Staycation Anyer",
          hookPOV: "POV pagi di tepi laut",
          storyline: ["Buka tirai kamar"],
          caption: "Akhir pekan tenang di Anyer.",
          soundTrend: "Suara ombak",
          callToAction: "Cek tautan bio",
          hashtags: ["#StaycationAnyer"],
        },
      }),
    });

    const badRes = await handler(
      new Request("http://localhost:3001/api/market-intelligence/generate-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("cache-control")).toBe("no-store");

    const okRes = await handler(
      new Request("http://localhost:3001/api/market-intelligence/generate-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outlet: "resort",
          promoTitle: "Promo Akhir Pekan",
          counterStrategy: "Tampilkan paket keluarga tepi pantai",
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
  });
});
