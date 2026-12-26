import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: vi.fn(),
}));

import { createInsightsGet, createInsightsPost } from "./route";

describe("GET /api/market-intelligence/insights", () => {
  it("mengembalikan 500 tersanitasi dengan Cache-Control: no-store bila basis data gagal saat GET", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const handler = createInsightsGet(
        async () => null,
        {
          list: async () => {
            throw new Error("postgresql://secret:pass@db.internal:5432/prod timeout");
          },
        } as never,
      );
      const res = await handler(new Request("http://localhost:3001/api/market-intelligence/insights"));
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe("Gagal memuat wawasan pasar.");
      expect(JSON.stringify(body)).not.toContain("postgresql://");
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe("POST /api/market-intelligence/insights", () => {
  it("mengembalikan 500 tersanitasi dengan Cache-Control: no-store bila basis data gagal, tanpa membocorkan galat mentah", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const res = await createInsightsPost(new Request("http://localhost:3001/api/market-intelligence/insights", { method: "POST" }), {
        checkAccess: async () => null,
        findData: async () => {
          throw new Error("postgresql://secret:pass@db.internal:5432/prod relation missing");
        },
        generate: async () => [],
        repository: { list: async () => [], create: async () => ({}) } as never,
      });

      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe("Gagal menyusun wawasan pasar.");
      expect(JSON.stringify(body)).not.toContain("postgresql://");
      expect(JSON.stringify(body)).not.toContain("secret");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("menyertakan Cache-Control: no-store pada respons 201 saat berhasil", async () => {
    const res = await createInsightsPost(new Request("http://localhost:3001/api/market-intelligence/insights", { method: "POST" }), {
      checkAccess: async () => null,
      findData: async () => ({ items: [], prices: [], promotions: [], reviews: [] }),
      generate: async () => [],
      repository: { list: async () => [], create: async () => ({}) } as never,
    });

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
