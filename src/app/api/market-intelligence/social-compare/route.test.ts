import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveComparePostThumbnailSrc } from "@/components/marketing/sn-competitor-social-panel";

vi.mock("@/lib/market/social-compare-data", () => ({
  loadSocialCompareData: vi.fn(async (outlet: string, fromDay: string, toDay: string) => ({
    outlet,
    outletLabel: "Semua Outlet",
    range: { from: fromDay, to: toDay, label: `${fromDay} - ${toDay}` },
    generatedAt: "2026-12-01T12:00:00.000Z",
    sanghyangRows: [],
    competitorRows: [],
    benchmarks: {
      competitorsWithIgData: 0,
      competitorsWithTikTokData: 0,
      competitorsTotal: 0,
      medianCompetitorIgFollowers: null,
      medianCompetitorIgPostsInPeriod: null,
      medianCompetitorIgAvgLikesPeriod: null,
      medianCompetitorIgErFollowersPeriodPct: null,
    },
  })),
}));

import { createSocialCompareGet } from "./route";

describe("GET /api/market-intelligence/social-compare", () => {
  it("menolak 401 saat sesi Marketing belum masuk", async () => {
    const GET = createSocialCompareGet(async () => new Response("Silakan login.", { status: 401 }));
    const res = await GET(new Request("http://localhost:3001/api/market-intelligence/social-compare?outlet=all"));
    expect(res.status).toBe(401);
  });

  it("menolak 400 untuk outlet tidak dikenal atau rentang tanggal tidak sah", async () => {
    const GET = createSocialCompareGet(async () => null);
    const badOutlet = await GET(
      new Request("http://localhost:3001/api/market-intelligence/social-compare?outlet=invalid-outlet"),
    );
    expect(badOutlet.status).toBe(400);

    const badDate = await GET(
      new Request("http://localhost:3001/api/market-intelligence/social-compare?outlet=resort&from=2026-12-10&to=2026-12-01"),
    );
    expect(badDate.status).toBe(400);
  });

  it("mengembalikan 200 JSON untuk outlet dan rentang tanggal sah", async () => {
    const GET = createSocialCompareGet(async () => null);
    const res = await GET(
      new Request("http://localhost:3001/api/market-intelligence/social-compare?outlet=all&from=2026-11-01&to=2026-12-01"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("private");
    const body = (await res.json()) as { outlet: string; range: { from: string; to: string } };
    expect(body.outlet).toBe("all");
    expect(body.range.from).toBe("2026-11-01");
    expect(body.range.to).toBe("2026-12-01");
  });
});

describe("resolveComparePostThumbnailSrc", () => {
  it("mengarahkan ID UUID DB ke proxy same-origin /api/market-intelligence/social-thumbnail", () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    expect(
      resolveComparePostThumbnailSrc({
        id: uuid,
        imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/expired.jpg?oe=6B0C161D",
        postUrl: "https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/",
      }),
    ).toBe(`/api/market-intelligence/social-thumbnail?id=${uuid}`);

    // Tetap bisa memuat lewat proxy bila imageUrl null namun postUrl publik tersedia
    expect(
      resolveComparePostThumbnailSrc({
        id: uuid,
        imageUrl: null,
        postUrl: "https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/",
      }),
    ).toBe(`/api/market-intelligence/social-thumbnail?id=${uuid}`);
  });

  it("memakai imageUrl HTTPS langsung untuk ID non-UUID dan menolak skema tidak aman", () => {
    expect(
      resolveComparePostThumbnailSrc({
        id: "p-safe",
        imageUrl: "https://scontent.cdninstagram.com/aston-safe.jpg",
        postUrl: "https://www.instagram.com/astonanyer/reel/DgSafe01/",
      }),
    ).toBe("https://scontent.cdninstagram.com/aston-safe.jpg");

    expect(
      resolveComparePostThumbnailSrc({
        id: "p-unsafe",
        imageUrl: "javascript:alert(1)",
        postUrl: "javascript:alert(1)",
      }),
    ).toBeNull();
  });
});
