import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { InternalOutletSignalsMap } from "../../src/lib/analytics/internal-signals-types";
import {
  buildOutletActionPlan,
  sanitizeStrategyText,
  type SnSummary,
} from "../../src/lib/marketing/market-intelligence-types";
import { parseGenerateContentPayload } from "../../src/lib/market/ai-content-generator";
import {
  extractVhpContentSeeds,
  SnVhpStrategyCharts,
} from "../../src/components/marketing/sn-vhp-strategy-charts";

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === "function") {
    return expandTree((el.type as (props: Record<string, unknown>) => ReactNode)(el.props));
  }
  const nextProps: Record<string, unknown> = { ...el.props };
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      nextProps[key] = expandTree(val as ReactNode);
    }
  }
  return { ...el, props: nextProps };
}

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (!isValidElement(node)) return "";
  const el = node as ReactElement<Record<string, unknown>>;
  const own = typeof el.props["aria-label"] === "string" ? ` ${el.props["aria-label"]} ` : "";
  return `${own}${collectText(el.props.children as ReactNode)}`;
}

function sampleInternalSignals(): InternalOutletSignalsMap {
  return {
    "sunset-grill": {
      outletKey: "sunset-grill",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: {
        month: "2026-11",
        dataThrough: "2026-11-30",
        momGrowthPct: 12.4,
        targetAchievementPct: 84.5,
        targetSource: "db",
        targetScope: "outlet",
        contributionSharePct: 18.2,
        openDays: 30,
        status: "on_track",
      },
      resortStay: null,
      menuHealth: {
        lastDataDay: "2026-11-30",
        topMenus: [
          { description: "Cumi Goreng Tepung", qty: 142, salesSharePct: 24.5 },
          { description: "Udang Bakar Madu", qty: 98, salesSharePct: 17.8 },
          { description: "Ikan Kakap Bakar", qty: 65, salesSharePct: 14.2 },
        ],
        slowMenuCount: 7,
        deadMenuCount: 3,
        slowestSamples: [
          { description: "Sup Asparagus Kepiting", windowQty: 2, lastSold: "2026-10-18", lastQty: 1 },
          { description: "Pasta Aglio Olio Seafood", windowQty: 3, lastSold: "2026-11-02", lastQty: 1 },
        ],
        deadSamples: [
          { description: "Salad Buah Dermaga", lastSold: "2026-07-14" },
          { description: "Steak Tuna Lada Hitam", lastSold: "2026-06-29" },
        ],
      },
      promoAudit: {
        totalAudited: 5,
        naikCount: 2,
        naikTipisCount: 1,
        tidakNaikCount: 1,
        sedikitCount: 1,
        menungguDataCount: 0,
        topLifts: [
          { title: "Paket Sunset Platter Berdua", keyword: "Sunset Platter", qtyPct: 48, postDate: "2026-11-12" },
        ],
        noLiftSamples: [
          { title: "Promo Mocktail Sore", keyword: "Mocktail", qtyPct: -12, postDate: "2026-11-05" },
        ],
      },
      acquisition: null,
      purchase: null,
      inventory: null,
    },
    resort: {
      outletKey: "resort",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: {
        month: "2026-11",
        dataThrough: "2026-11-30",
        momGrowthPct: 6.1,
        targetAchievementPct: 79.0,
        targetSource: "db",
        targetScope: "outlet",
        contributionSharePct: 46.0,
        openDays: 30,
        status: "on_track",
      },
      resortStay: {
        occPct: 58.4,
        prevOccPct: 52.1,
        occDeltaPts: 6.3,
        tpkGapPts: 9.2,
        nightsObserved: 30,
        retailSegmentsOccSharePct: 68.5,
        directVsOtaRatio: 0.72,
        segmentMixPct: {
          ota: 42.5,
          fit: 20.5,
          walkIn: 10.0,
          corp: 22.0,
          other: 5.0,
        },
        roomTypesByShare: [
          { code: "DLX", name: "Deluxe Garden", nightsSharePct: 38.4, revenueSharePct: 33.2 },
          { code: "SUP", name: "Superior Pool", nightsSharePct: 29.1, revenueSharePct: 25.0 },
          { code: "STE", name: "Executive Suite", nightsSharePct: 19.5, revenueSharePct: 24.8 },
          { code: "VLA", name: "Beachfront Villa", nightsSharePct: 13.0, revenueSharePct: 17.0 },
        ],
      },
      menuHealth: null,
      promoAudit: {
        totalAudited: 2,
        naikCount: 1,
        naikTipisCount: 0,
        tidakNaikCount: 1,
        sedikitCount: 0,
        menungguDataCount: 0,
        topLifts: [
          { title: "Paket Menginap Hot Spring Aquamedic", keyword: "Hot Spring", qtyPct: 35, postDate: "2026-11-10" },
        ],
        noLiftSamples: [
          { title: "Promo Weekday Hemat", keyword: "Weekday", qtyPct: -5, postDate: "2026-11-01" },
        ],
      },
      acquisition: null,
      purchase: null,
      inventory: null,
    },
    dbistro: {
      outletKey: "dbistro",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: null,
      resortStay: null,
      menuHealth: {
        lastDataDay: "2026-11-30",
        topMenus: [{ description: "Nasi Goreng Sanghyang", qty: 110, salesSharePct: 28.0 }],
        slowMenuCount: 4,
        deadMenuCount: 1,
        slowestSamples: [{ description: "Sop Buntut Bakar", windowQty: 3, lastSold: "2026-11-11" }],
        deadSamples: [{ description: "Club Sandwich Klasik", lastSold: "2026-07-02" }],
      },
      promoAudit: null,
      acquisition: null,
      purchase: null,
      inventory: null,
    },
    "dragon-beach-club": {
      outletKey: "dragon-beach-club",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: null,
      resortStay: null,
      menuHealth: null,
      promoAudit: null,
      acquisition: null,
      purchase: null,
      inventory: null,
    },
    dbar: {
      outletKey: "dbar",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: null,
      resortStay: null,
      menuHealth: null,
      promoAudit: null,
      acquisition: null,
      purchase: null,
      inventory: null,
    },
    dspa: {
      outletKey: "dspa",
      source: "vhp",
      dataThrough: "2026-11-30",
      performance: null,
      resortStay: null,
      menuHealth: null,
      promoAudit: null,
      acquisition: null,
      purchase: null,
      inventory: null,
    },
  };
}

function sampleSummary(signals: InternalOutletSignalsMap | null): SnSummary {
  return {
    title: "Market Intelligence Sanghyang",
    generatedAt: "2026-12-01T08:00:00Z",
    range: { from: "2026-11-01", to: "2026-11-30", label: "1 Nov - 30 Nov 2026", custom: false },
    outlets: [
      {
        id: "o-sg",
        key: "sunset-grill",
        name: "Sunset Grill",
        rating: 4.5,
        reviewCount: 240,
        sentimentDistribution: { positive: 18, neutral: 3, negative: 2, total: 23 },
        reviews: [],
        findings: [],
      },
      {
        id: "o-rs",
        key: "resort",
        name: "Kamar & Resort",
        rating: 4.3,
        reviewCount: 1850,
        sentimentDistribution: { positive: 30, neutral: 5, negative: 4, total: 39 },
        reviews: [],
        findings: [],
      },
    ],
    comparisons: [],
    internalSignals: signals,
    outletMarketShare: {
      resort: {
        marketSegmentName: "Hotel Bintang 4 Anyer",
        marketSharePercentage: 11.2,
        marketRank: "#4 dari 7 hotel bintang 4",
        pricePositioningIndex: 96,
        pricePositioningCategory: "Kompetitif",
        totalMarketSizeEstimated: 9800000000,
      },
    } as unknown as SnSummary["outletMarketShare"],
    competitorSocialRadar: [
      {
        id: "rival-1",
        competitorName: "Aston Anyer Beach Hotel",
        outlet: "sunset-grill",
        title: "BBQ Night Diskon 30%",
        category: "Promo F&B",
        status: "active",
        platform: "instagram",
        isOwn: false,
      },
    ] as unknown as SnSummary["competitorSocialRadar"],
    outletAnalyses: {
      "sunset-grill": {
        origin: "deterministic",
        generatedAt: "2026-12-01T07:00:00Z",
        rangeLabel: "1 Nov - 30 Nov 2026",
        periodRecommendations: [
          {
            factor: "Operasional",
            priority: "tinggi",
            finding: "Cumi Goreng Tepung menyumbang 24,5% porsi sementara 7 menu bergerak lambat.",
            action: "Paketkan menu kurang laku bersama Cumi Goreng Tepung untuk kunjungan sore hari biasa.",
            metricToWatch: "Porsi terjual menu paket 14 hari",
            evidenceSources: ["Kasir POS VHP", "Rilis BPS Banten TPK hotel bintang"],
          },
          {
            factor: "Harga",
            priority: "sedang",
            finding:
              "Okupansi VHP berada di 30,5% (selisih -25,2 poin vs TPK BPS) pada periode 2 Nov 2026 - 1 Des 2026; penetapan tarif menjaga batas bawah P25.",
            action: "Dorong paket nilai tambah untuk penguatan pangsa pasar akhir pekan.",
            metricToWatch: "Okupansi (OCC %) vs TPK BPS dan kepatuhan lantai harga P25",
            evidenceSources: ["Google Hotels", "Rilis BPS Banten TPK hotel bintang", "Operasional VHP"],
          },
        ],
      },
    },
  };
}

test("SnVhpStrategyCharts merender chart menu terlaris vs kurang laku/mati dan chart audit promo untuk outlet F&B", () => {
  const tree = expandTree(
    SnVhpStrategyCharts({
      selectedOutlet: "sunset-grill",
      outletLabel: "Sunset Grill",
      internalSignals: sampleInternalSignals(),
    }),
  );
  const text = collectText(tree);
  assert.match(text, /Cumi Goreng Tepung/);
  assert.match(text, /142\s*porsi/i);
  assert.match(text, /Sup Asparagus Kepiting/);
  assert.match(text, /Salad Buah Dermaga/);
  assert.match(text, /Paket Sunset Platter Berdua/);
  assert.match(text, /Promo Mocktail Sore/);
  assert.match(text, /Naik/);
  assert.match(text, /Tidak naik/);
  assert.equal(text.includes("—"), false, "chart VHP dilarang mengandung em dash");
  assert.doesNotMatch(text, /gemini|chatgpt|openai|claude|bps|market cap|pangsa pasar|indeks harga|rp\s*\d/i);
});

test("SnVhpStrategyCharts mode resort merender bar tipe kamar roomTypesByShare dan komposisi segmen tanpa TPK BPS", () => {
  const tree = expandTree(
    SnVhpStrategyCharts({
      selectedOutlet: "resort",
      outletLabel: "Kamar & Resort",
      internalSignals: sampleInternalSignals(),
    }),
  );
  const text = collectText(tree);
  assert.match(text, /Deluxe Garden/);
  assert.match(text, /Beachfront Villa/);
  assert.match(text, /OTA/);
  assert.match(text, /Walk-In/);
  assert.match(text, /FIT/);
  assert.match(text, /58,4%|58%/);
  assert.equal(text.includes("—"), false, "mode resort dilarang mengandung em dash");
  assert.doesNotMatch(text, /tpk|bps|market cap|pangsa pasar|indeks harga|gemini|rp\s*\d/i);
});

test("SnVhpStrategyCharts mode all merender perbandingan 6 outlet dan mode kosong menampilkan Belum ada data", () => {
  const allTree = expandTree(
    SnVhpStrategyCharts({
      selectedOutlet: "all",
      outletLabel: "Semua Outlet",
      internalSignals: sampleInternalSignals(),
    }),
  );
  const allText = collectText(allTree);
  assert.match(allText, /Sunset Grill/);
  assert.match(allText, /Kamar & Resort/);
  assert.match(allText, /D'Bistro/);
  assert.equal(allText.includes("—"), false);
  assert.doesNotMatch(allText, /tpk|bps|market cap|pangsa pasar|gemini|rp\s*\d/i);

  const emptyTree = expandTree(
    SnVhpStrategyCharts({
      selectedOutlet: "dspa",
      outletLabel: "D'Spa & Hot Spring",
      internalSignals: null,
    }),
  );
  const emptyText = collectText(emptyTree);
  assert.match(emptyText, /Belum ada data/);
  assert.equal(emptyText.includes("—"), false);
});

test("extractVhpContentSeeds menghasilkan chip data VHP nyata bebas rupiah", () => {
  const seeds = extractVhpContentSeeds(sampleInternalSignals(), "sunset-grill");
  assert.ok(seeds.length >= 3, "harus menghasilkan minimal chip menu lambat, menu terlaris, dan promo berhasil");
  assert.ok(seeds.some((s) => s.focusKind === "menu-lambat" && s.itemName === "Sup Asparagus Kepiting"));
  assert.ok(seeds.some((s) => s.focusKind === "menu-terlaris" && s.itemName === "Cumi Goreng Tepung"));
  assert.ok(seeds.some((s) => s.focusKind === "promo-berhasil"));
  assert.doesNotMatch(JSON.stringify(seeds), /—|rp\s*\d|gemini/i);

  const resortSeeds = extractVhpContentSeeds(sampleInternalSignals(), "resort");
  assert.ok(resortSeeds.some((s) => s.focusKind === "kamar-sepi" && s.itemName === "Beachfront Villa"));
});

test("sanitizeStrategyText membersihkan TPK BPS, Rilis BPS, pangsa pasar, dan tidak menyisakan tanda baca ganda", () => {
  const finding = sanitizeStrategyText(
    "Okupansi VHP berada di 30,5% (selisih -25,2 poin vs TPK BPS) pada periode 2 Nov 2026 – 1 Des 2026.",
  );
  assert.equal(finding, "Okupansi VHP berada di 30,5% pada periode 2 Nov 2026 – 1 Des 2026.");
  assert.doesNotMatch(finding, /TPK|BPS/i);

  const findingWithComma = sanitizeStrategyText(
    "Okupansi kamar VHP 30,5% (30 malam, selisih -25,2 poin terhadap TPK BPS), dengan segmen OTA 42%.",
  );
  assert.equal(findingWithComma, "Okupansi kamar VHP 30,5% (30 malam), dengan segmen OTA 42%.");

  const metric = sanitizeStrategyText("Okupansi (OCC %) vs TPK BPS dan kepatuhan lantai harga P25");
  assert.equal(metric, "Okupansi (OCC %) dan kepatuhan lantai harga P25");

  const bpsSource = sanitizeStrategyText("Rilis BPS Banten TPK hotel bintang");
  assert.equal(bpsSource, "");
});

test("buildOutletActionPlan bersih dari TPK BPS dan factor Pasar / Pangsa Pasar", () => {
  const summary = sampleSummary(sampleInternalSignals());
  const plan = buildOutletActionPlan(summary, "resort");
  assert.equal(
    plan.some((item) => item.factor === "Pasar"),
    false,
    "buildOutletActionPlan dilarang lagi memunculkan factor Pasar",
  );
  const joined = plan.map((i) => `${i.factor} ${i.finding} ${i.action}`).join(" ");
  assert.doesNotMatch(joined, /TPK\s*BPS|pangsa pasar|market cap/i);
  assert.match(joined, /Okupansi VHP 58%/);
});

test("parseGenerateContentPayload mendukung mode VHP internal opsional kompetitor dan menolak kebocoran rupiah", () => {
  const internalOk = parseGenerateContentPayload({
    promoTitle: "Paket Bundling Sore Sunset Grill",
    promoCategory: "Dorong menu kurang laku",
    counterStrategy: "Gabungkan Sup Asparagus Kepiting dengan Cumi Goreng Tepung untuk tamu sore.",
    outletName: "Sunset Grill",
    vhpContext: {
      focusKind: "menu-lambat",
      itemName: "Sup Asparagus Kepiting",
      insight: "Baru terjual 2 porsi dalam 90 hari terakhir.",
    },
  });
  assert.equal(internalOk.ok, true);
  if (internalOk.ok) {
    assert.equal(internalOk.input.competitorName, undefined);
    assert.equal(internalOk.input.vhpContext?.itemName, "Sup Asparagus Kepiting");
  }

  const legacyOk = parseGenerateContentPayload({
    competitorName: "Aston Anyer Beach Hotel",
    promoTitle: "Year-End Staycation",
    promoCategory: "Promo kamar",
    counterStrategy: "Tonjolkan Hot Spring Aquamedic tanpa potongan tarif kamar.",
  });
  assert.equal(legacyOk.ok, true);

  const rupiahBlocked = parseGenerateContentPayload({
    promoTitle: "Kejar target omset",
    counterStrategy: "Dorong penjualan sore hari",
    vhpContext: {
      focusKind: "menu-lambat",
      itemName: "Ikan Bakar",
      insight: "Omset baru Rp 15.000.000 bulan ini",
    },
  });
  assert.equal(rupiahBlocked.ok, false);
  if (!rupiahBlocked.ok) {
    assert.equal(rupiahBlocked.status, 400);
    assert.match(rupiahBlocked.error, /rupiah|omset/i);
  }
});

test("StrategyView merender SnVhpStrategyCharts, SocialPromoAuditView, SnKnowledgeRecommendations, dan panel generator konten internal tanpa counter-card kompetitor atau Market Cap/BPS", () => {
  // Jalankan renderToStaticMarkup di proses tsx tanpa --conditions=react-server agar klien React + next/link + lucide-react teruji nyata.
  // Batas Server Action Next.js ("server-only" pada @/lib/actions/social-promo) di-stub di test harness layaknya vi.mock di marketing-views.test.ts.
  const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
  const script = `
    const serverOnlyId = require.resolve("server-only");
    require.cache[serverOnlyId] = { id: serverOnlyId, filename: serverOnlyId, loaded: true, exports: {} };

    const React = require("react");
    const { renderToStaticMarkup } = require("react-dom/server");
    const { StrategyViewContent } = require("./src/components/marketing/strategy-view.tsx");

    const summary = ${JSON.stringify(sampleSummary(sampleInternalSignals()))};
    const outletPromo = {
      dataUntil: "2026-11-30",
      problem: null,
      panels: [
        {
          id: "sunset-grill",
          label: "Sunset Grill",
          revenueOutlet: "Sunset Grill",
          note: null,
          comparison: {
            from: "2026-10-01",
            to: "2026-10-31",
            days: 31,
            activeDays: 30,
            title: "Bulan Sebelumnya",
            label: "1-31 Okt 2026 (31 hari)",
          },
          unit: "hari",
          points: [
            { key: "2026-11-29", label: "29 Nov", short: "29", amount: 1500000, prev: 1200000 },
            { key: "2026-11-30", label: "30 Nov", short: "30", amount: 2100000, prev: 1400000 },
          ],
          lastIndex: 1,
          total: 3600000,
          dataUntil: "2026-11-30",
          isCurrentPeriod: true,
          lanes: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(StrategyViewContent, {
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        selectedOutlet: "sunset-grill",
        outletLabel: "Sunset Grill",
        summary,
        loading: false,
        error: null,
        outletPromo,
        onSelectOutlet: () => {},
        selectedSeedId: "sunset-grill-slow-Sup Asparagus Kepiting",
        promoTitle: "Paket Sore Dermaga Sunset Grill",
        promoCategory: "Dorong menu kurang laku",
        promoAngle: "Paketkan Sup Asparagus Kepiting dengan Cumi Goreng Tepung",
        competitorContextId: "",
        preferredFormat: "reels",
        generating: false,
        draftError: null,
        draftModal: null,
        draftTab: "reels",
        copiedId: null,
        onPickSeed: () => {},
        onClearSeed: () => {},
        onChangePromoTitle: () => {},
        onChangePromoAngle: () => {},
        onChangeCompetitorContextId: () => {},
        onChangePreferredFormat: () => {},
        onSubmitGenerate: () => {},
        onCloseModal: () => {},
        onChangeDraftTab: () => {},
        onCopyText: () => {},
      }),
    );
    process.stdout.write(html);
  `;

  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const html = execFileSync(process.execPath, [tsxCli, "-e", script], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  });

  // Harus merender chart VHP, Audit Promo Outlet (SocialPromoAuditView), Rekomendasi, dan Panel Buat Konten Promo Sanghyang
  assert.match(html, /Cumi Goreng Tepung/);
  assert.match(html, /Sup Asparagus Kepiting/);
  assert.match(html, /Audit Promo Outlet/);
  assert.match(html, /Rekomendasi Sunset Grill/);
  assert.match(html, /Buat Konten Promo Sanghyang/);
  assert.match(html, /Instagram Reels/);
  assert.match(html, /TikTok Video/);
  assert.doesNotMatch(html, /Carousel/i);

  // Dilarang merender bagian bloated "Menu promo dari postingan Instagram", counter-card promo kompetitor satu-per-satu, 5 pilar generik, atau Market Cap/Pangsa Pasar/TPK BPS/Rilis BPS
  assert.doesNotMatch(html, /Menu promo dari postingan Instagram/i);
  assert.doesNotMatch(html, /Strategi tanggapan Sanghyang/i);
  assert.doesNotMatch(html, /Promo &amp; event kompetitor/i);
  assert.doesNotMatch(html, /Pilar 1:|Pilar 2:|Pilar 3:|Pilar 4:|Pilar 5:/i);
  assert.doesNotMatch(html, /Market Cap|Pangsa Pasar|Indeks Harga|TPK BPS|Rilis BPS|\bBPS\b/i);
  assert.doesNotMatch(html, /·\s*·/, "evidenceSources tersaring tidak boleh menyisakan pemisah ganda kosong");
  assert.match(html, /Google Hotels · Operasional VHP/);
  assert.doesNotMatch(html, /gemini|chatgpt|openai|claude/i);
  assert.equal(html.includes("—"), false, "HTML StrategyView dilarang mengandung em dash");
});
