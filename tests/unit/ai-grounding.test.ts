import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../src/lib/db";
import {
  clearKnowledgeGraphGroundingMemo,
  formatKnowledgeGraphGrounding,
  knowledgeGraphGrounding,
} from "../../src/lib/knowledge-graph/ai-grounding";
import { assembleGraph, type GraphInput } from "../../src/lib/knowledge-graph/assemble";
import { buildOutletKnowledgeContext } from "../../src/lib/knowledge-graph/context";

after(() => db.$disconnect());

test("ringkasan Knowledge Graph untuk semua panggilan AI memuat keenam unit bisnis, sinyal VHP, pengaruh promo/event sosmed, dan kompetitor, tanpa nominal rupiah", async () => {
  clearKnowledgeGraphGroundingMemo();
  const text = await knowledgeGraphGrounding(new Date("2026-11-27T05:00:00Z"));
  assert.match(text, /^KONTEKS KNOWLEDGE GRAPH SANGHYANG \(periode 29 Okt 2026 – 27 Nov 2026;/);
  assert.match(text, /jawaban tetap hanya berisi hal yang tertulis di sumber itu/, "tugas ekstraksi tetap memakai teks sumber saja");
  for (const outlet of ["Kamar & Resort", "Sunset Grill", "Dragon Beach Club", "D'Bistro", "D'Bar & Karaoke", "D'Spa & Hot Spring Aquamedic"]) {
    assert.ok(text.includes(`- ${outlet}:`), `${outlet} ada di ringkasan`);
  }
  assert.match(text, /kinerja VHP \d{4}-\d{2}:/, "sinyal operasional VHP hasil konsolidasi ikut");
  assert.match(text, /Pengaruh Promo & Event Media Sosial terhadap Penjualan/, "bagian pengaruh promo & event sosmed wajib tampil di grounding AI");
  assert.match(text, /Kompetitor inti per unit bisnis:/);
  assert.doesNotMatch(text, /\bRp\b|Rp\s?\d/i, "tanpa nominal rupiah atau string Rp (ADR-014)");
  assert.doesNotMatch(text, /—/, "tanpa em dash");
});

test("formatKnowledgeGraphGrounding merangkum pengaruh promo & event sosmed (% perubahan, porsi %, status konversi/0 terjual/menunggu) tanpa Rp dan tanpa em dash", () => {
  const graph = assembleGraph({
    now: new Date("2026-11-27T05:00:00Z"),
    range: { from: "2026-11-01", to: "2026-11-27", label: "1 Nov 2026 – 27 Nov 2026" },
    ownOutlets: [
      { outletKey: "sunset-grill", competitorName: "Sunset Grill Sanghyang", label: "Sunset Grill" },
      { outletKey: "dspa", competitorName: "D'Spa & Hot Spring", label: "D'Spa & Hot Spring" },
    ],
    competitors: [],
    promos: [],
    reviews: [],
    articles: [],
    tpk: null,
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-11-27",
    rates: [],
    outletPromoSignals: [
      {
        id: "p-lift",
        outletKey: "sunset-grill",
        outletLabel: "Sunset Grill",
        revenueOutlet: "Sunset Grill",
        entryKind: "promo",
        title: "Grill Sunset Rp 150.000 — Hemat 20%",
        source: "Instagram (Meta)",
        origin: "postingan",
        url: "https://instagram.com/p/LIFT1/",
        periodFrom: "2026-11-10",
        periodTo: "2026-11-20",
        periodText: "10–20 Nov 2026",
        lifecycle: "berakhir",
        comparisonFrom: "2026-10-05",
        comparisonTo: "2026-10-31",
        comparisonLabel: "5–31 Okt 2026",
        effectState: "dinilai",
        direction: "naik",
        changePct: 24.5,
        unitLabel: "porsi",
        activeDailyAvgQty: 3.2,
        beforeDailyAvgQty: 2.6,
        matchedSharePct: 16.4,
        matchedMenus: ["GRILL PLATTER"],
        dataUntil: "2026-11-24",
        verdictSummary: "Naik 24,5% dibanding 5–31 Okt 2026.",
      },
      {
        id: "p-zero",
        outletKey: "dspa",
        outletLabel: "D'Spa & Hot Spring",
        revenueOutlet: "d'Spa",
        entryKind: "promo",
        title: "Spa Relax Paket Pagi",
        source: "Instagram (Meta)",
        origin: "postingan",
        url: "https://instagram.com/p/ZERO1/",
        periodFrom: "2026-11-05",
        periodTo: "2026-11-15",
        periodText: "5–15 Nov 2026",
        lifecycle: "berakhir",
        comparisonFrom: "2026-10-05",
        comparisonTo: "2026-10-31",
        comparisonLabel: "5–31 Okt 2026",
        effectState: "belum-terjual",
        direction: null,
        changePct: null,
        unitLabel: "porsi",
        activeDailyAvgQty: 0,
        beforeDailyAvgQty: 0,
        matchedSharePct: 0,
        matchedMenus: ["SPA RELAX"],
        dataUntil: "2026-11-24",
        verdictSummary: "0 porsi terjual.",
      },
      {
        id: "e-wait",
        outletKey: "sunset-grill",
        outletLabel: "Sunset Grill",
        revenueOutlet: "Sunset Grill",
        entryKind: "event",
        title: "Acoustic Beach Night",
        source: "Instagram (Meta)",
        origin: "postingan",
        url: "https://instagram.com/p/WAIT1/",
        periodFrom: "2026-11-29",
        periodTo: "2026-11-29",
        periodText: "29 Nov 2026",
        lifecycle: "akan-datang",
        comparisonFrom: "2026-10-05",
        comparisonTo: "2026-10-31",
        comparisonLabel: "5–31 Okt 2026",
        effectState: "menunggu",
        direction: null,
        changePct: null,
        unitLabel: null,
        activeDailyAvgQty: null,
        beforeDailyAvgQty: null,
        matchedSharePct: null,
        matchedMenus: [],
        dataUntil: "2026-11-24",
        verdictSummary: "Menunggu data kasir VHP.",
      },
    ],
  });

  const contexts = ["sunset-grill", "dspa"].map((key) => buildOutletKnowledgeContext(graph, key, "1 Nov 2026 – 27 Nov 2026"));
  const text = formatKnowledgeGraphGrounding(contexts, "27 November 2026 12.00");
  assert.match(text, /Pengaruh Promo & Event Media Sosial terhadap Penjualan/);
  assert.match(text, /24,5%/);
  assert.match(text, /16,4%/);
  assert.match(text, /0 terjual/i);
  assert.match(text, /menunggu/i);
  assert.doesNotMatch(text, /\bRp\b|Rp\s?\d/i, "grounding promo impact tidak boleh memuat Rp");
  assert.doesNotMatch(text, /—/, "grounding tidak boleh memuat em dash");
  assert.doesNotMatch(text, /\b(gemini|flash-lite|claude|openai|chatgpt|llm)\b/i);
});
