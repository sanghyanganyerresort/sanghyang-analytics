import { afterEach, describe, expect, it } from "vitest";
import { formatMorningBriefingMessage, type MorningBriefingStats } from "./morning-briefing";

const SAMPLE_STATS: MorningBriefingStats = {
  dateStr: "Jumat, 4 Desember 2026",
  rates: [],
  activePromos: [],
  criticalReviews: [],
};

describe("formatMorningBriefingMessage", () => {
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  afterEach(() => {
    if (prevAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
  });

  it("memakai domain produksi analytics.sanghyang.com secara bawaan saat NEXT_PUBLIC_APP_URL kosong", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    const msg = formatMorningBriefingMessage(SAMPLE_STATS);
    expect(msg).toContain("https://analytics.sanghyang.com/marketing?bagian=insight-pasar");
    expect(msg).not.toContain("sanghyang-analytics.vercel.app");
  });

  it("mengikuti NEXT_PUBLIC_APP_URL dan membersihkan garis miring akhir", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://portal.sanghyang.com///";
    const msg = formatMorningBriefingMessage(SAMPLE_STATS);
    expect(msg).toContain("https://portal.sanghyang.com/marketing?bagian=insight-pasar");
  });
});
