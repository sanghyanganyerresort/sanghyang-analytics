import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateInsights } from "./insights";

describe("generateInsights", () => {
  it("judul dan ringkasan temuan yang ditulis model tampil tanpa em dash", async () => {
    const answer = JSON.stringify([
      {
        type: "opportunity",
        title: "Judul uji — temuan pasar",
        summary: "Ringkasan uji temuan pasar — ditulis dengan em dash.",
        evidence: ["Bukti uji"],
        sourceReferences: ["Sumber uji"],
        priority: 70,
        confidence: 60,
        status: "active",
      },
    ]);
    const [first] = await generateInsights({ rows: [], counts: {} }, async () => answer);
    expect(first?.title).toBe("Judul uji, temuan pasar");
    expect(first?.summary).toBe("Ringkasan uji temuan pasar, ditulis dengan em dash.");
  });

  it("egress guard: POST /api/market-intelligence/insights memakai select minimal, batas 90 hari, dan take aman tanpa SELECT *", () => {
    const src = readFileSync(path.resolve(process.cwd(), "src/app/api/market-intelligence/insights/route.ts"), "utf8");
    const findManyCalls = src.match(/\.findMany\(\{/g) ?? [];
    expect(findManyCalls.length).toBe(4);
    expect((src.match(/\bselect:\s*\{/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect((src.match(/\btake:\s*INSIGHTS_MAX_ROWS_PER_SOURCE\b/g) ?? []).length).toBe(4);
    expect(src).toContain("INSIGHTS_LOOKBACK_DAYS = 90");
    // Promosi hanya butuh capturedAt, source, title (dilarang menarik kolom description besar).
    expect(src).toMatch(/competitorPromotion\.findMany\(\{[\s\S]*?select:\s*\{\s*capturedAt:\s*true,\s*source:\s*true,\s*title:\s*true\s*\}/);
  });
});
