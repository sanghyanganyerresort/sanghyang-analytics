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
  assert.doesNotMatch(text, /\bRp\b|\bRp\.?\s?\d/i, "tanpa nominal rupiah atau string Rp (ADR-014)");
  assert.doesNotMatch(text, /—/, "tanpa em dash");
  assert.doesNotMatch(
    text,
    /stok gudang:\s*3\s+unit\s+tersambung|belum tersambung:\s*Inventory Minuman/i,
    "grounding AI tidak boleh memancarkan teks gudang usang '3 unit tersambung' saat 19 gudang Daily Inventory aktif",
  );
  assert.doesNotMatch(
    text,
    /\(\s*median\s*\)|akhir\s+pekan\s*[;,]/i,
    "grounding AI tidak boleh menyisakan fragmen teks rusak '(median )' atau 'akhir pekan ;' akibat pembersihan Rp",
  );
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

test("Knowledge Graph bebas label lama 'Untuk Direksi'/rute mati dan memuat status aliran VHP Cloud live tanpa rupiah/PII", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-06T02:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-05", label: "1 Nov 2026 – 5 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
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
    ratesCapturedAt: "2026-12-05",
    rates: [],
    roomCorridors: [
      { kind: "deluxe", room: "Deluxe", weekdaySanghyang: 1_200_000, weekdayFloor: 1_050_000, weekdayMedian: 1_250_000, weekendSanghyang: 1_500_000, weekendFloor: 1_350_000, weekendMedian: 1_550_000, positionWeekday: "koridor", positionWeekend: "koridor" },
    ],
    vhpCloudSync: {
      status: "ok",
      lastSyncedAt: "2026-12-06T01:55:00Z",
      businessDate: "2026-12-06",
      latestAuditDate: "2026-12-04",
      occupancySummary: {
        businessDate: "2026-12-06",
        totalRoomsRegistered: 80,
        sleepingRooms: 69,
        inHouse: 34,
        reservedFuture: 43,
        activeReservations: 77,
      },
    },
  });

  // 1. Tidak boleh ada lagi label "Untuk Direksi" atau "(Direksi)" ataupun tautan pre-ADR-014 yang mati.
  const visibleLabels = [
    ...(graph.moduleSummary ?? []).map((m) => `${m.label} ${m.shortLabel}`),
    ...graph.nodes.map((n) => `${n.label} ${n.detail.join(" ")}`),
    ...graph.links.map((l) => l.label),
  ].join("\n");
  assert.doesNotMatch(visibleLabels, /Untuk Direksi|\(Direksi\)|setara direksi/i);
  for (const href of [...(graph.moduleSummary ?? []).map((m) => m.href), ...graph.nodes.map((n) => n.href).filter(Boolean)]) {
    assert.doesNotMatch(
      href as string,
      /^\/(?:direksi|dashboard|market-intelligence|galeri-kompetitor|marketing-sosmed)(?:\?|$)/,
      `tautan modul/simpul lama tidak boleh tersisa: ${href}`,
    );
  }

  // 2. Simpul VHP Cloud Live dan grounding AI memuat status aliran + okupansi tanpa Rp dan tanpa em dash.
  const vhpNode = graph.nodes.find((n) => n.id === "operasional:vhp-cloud-live");
  assert.ok(vhpNode, "simpul operasional:vhp-cloud-live wajib terbentuk saat vhpCloudSync tersedia");
  const contexts = [buildOutletKnowledgeContext(graph, "resort", "1 Nov 2026 – 5 Des 2026")];
  const grounding = formatKnowledgeGraphGrounding(contexts, "6 Desember 2026 09.00", graph.vhpCloudSync);
  assert.match(grounding, /Aliran Operasional VHP Cloud Real-Time:/);
  assert.match(grounding, /Night Audit terakhir 2026-12-04/);
  assert.match(grounding, /34\/69 kamar tidur/);
  assert.doesNotMatch(grounding, /\bRp\b|\bRp\.?\s?\d/i);
  assert.doesNotMatch(grounding, /—/);
  assert.doesNotMatch(grounding, /TPK BPS|BPS Banten/i);
});

test("formatKnowledgeGraphGrounding menyertakan ringkasan P&L non-rupiah, berita kawasan, dan iklan saat tersedia tanpa TPK BPS", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-09T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-09", label: "1 Nov 2026 – 9 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
    competitors: [],
    promos: [],
    reviews: [],
    articles: [
      {
        id: "art-1",
        title: "Kunjungan Wisatawan Pantai Anyer Meningkat Akhir Pekan - Radar Banten",
        url: "https://radarbanten.co.id/wisata-anyer",
        publisher: "Radar Banten",
        publishedAt: new Date("2026-12-07T00:00:00Z"),
        kind: "berita",
        location: "Anyer",
        distanceKm: 4.5,
        readSummary: "Arus wisatawan ke kawasan pantai Anyer naik menjelang libur akhir tahun.",
        outlets: ["resort"],
      },
    ],
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-12-09",
    rates: [],
    vhpCloudSync: {
      status: "ok",
      lastSyncedAt: "2026-12-09T02:55:00Z",
      businessDate: "2026-12-09",
      latestAuditDate: "2026-12-08",
      occupancySummary: {
        businessDate: "2026-12-09",
        totalRoomsRegistered: 80,
        sleepingRooms: 69,
        inHouse: 30,
        reservedFuture: 18,
        activeReservations: 48,
      },
      hkStatusCounts: { OC: 30, OD: 5, VC: 24, VD: 10, OOO: 2 },
      streams: [{ stream: "all", status: "ok", businessDate: "2026-12-09", periodEnd: "2026-12-08", lastSyncedAt: "2026-12-09T02:55:00Z" }],
      reportArchiveSummary: { daysArchived: 38, latestArchiveDate: "2026-12-08", bsAccountsCount: 911, glVouchersCount: 771, glMovementsCount: 3832 },
    },
    pnlSummary: {
      latestMonth: "2026-12",
      latestStatus: "live_provisional",
      dataThrough: "2026-12-08",
      closedMonthsCount: 11,
      totalMonthsCount: 12,
      hasCloseMonth: false,
      hasJvInv: false,
      hasOutToGl: true,
      hasRcvToGl: true,
      hasPayroll: false,
      divisionSharePct: { room: 62.5, fnb: 31.2, others: 6.3 },
      marginsPct: {
        grossMarginPct: 78.4,
        departmentalMarginPct: 48.1,
        gopMarginPct: 26.5,
        netMarginPct: 18.2,
        cogsPctOfRevenue: 21.6,
        undistributedPctOfRevenue: 21.6,
      },
      outletSharePct: [{ id: "room", name: "Room", division: "Room", revenueSharePct: 62.5, marginPct: 71.2 }],
      monthlyStatuses: [{ month: "2026-12", status: "live_provisional", gopMarginPct: 26.5 }],
    },
  });

  const ctx = buildOutletKnowledgeContext(graph, "resort", "1 Nov 2026 – 9 Des 2026");
  const grounding = formatKnowledgeGraphGrounding([ctx], "9 Desember 2026 10.00", graph.vhpCloudSync);
  assert.match(grounding, /Status Tutup Buku & Rasio P&L VHP/);
  assert.match(grounding, /GOP Margin 26,5%/);
  assert.match(grounding, /kontribusi outlet: Room 62,5% \(margin 71,2%\)/);
  assert.match(grounding, /tren GOP bulanan: 2026-12 26,5%/);
  assert.match(grounding, /status kamar HK: OC 30/);
  assert.match(grounding, /Berita Kawasan Terkini:/);
  assert.match(grounding, /Kunjungan Wisatawan Pantai Anyer/);
  assert.doesNotMatch(grounding, /TPK BPS|BPS Banten/i);
  assert.doesNotMatch(grounding, /\bRp\b|Rp\s?\d|—|\b(gemini|claude|openai|chatgpt|gpt-?\d|llm)\b/i);
});

test("formatKnowledgeGraphGrounding menggabungkan berita spesifik outlet non-resort tanpa duplikasi", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-09T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-09", label: "1 Nov 2026 – 9 Des 2026" },
    ownOutlets: [
      { outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" },
      { outletKey: "sunset-grill", competitorName: "Sunset Grill", label: "Sunset Grill" },
    ],
    competitors: [],
    promos: [],
    reviews: [],
    articles: [
      {
        id: "art-umum",
        title: "Festival Kuliner Pesisir Anyer Digelar Desember",
        url: "https://radarbanten.co.id/festival-kuliner",
        publisher: "Radar Banten",
        publishedAt: new Date("2026-12-08T00:00:00Z"),
        kind: "event",
        outlets: [],
      },
      {
        id: "art-grill",
        title: "Tren Restoran Seafood Tepi Pantai Anyer Ramai Akhir Tahun",
        url: "https://radarbanten.co.id/seafood-anyer",
        publisher: "Radar Banten",
        publishedAt: new Date("2026-12-07T00:00:00Z"),
        kind: "berita",
        outlets: ["sunset-grill"],
      },
    ],
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-12-09",
    rates: [],
  });

  const contexts = [
    buildOutletKnowledgeContext(graph, "resort", "1 Nov 2026 – 9 Des 2026"),
    buildOutletKnowledgeContext(graph, "sunset-grill", "1 Nov 2026 – 9 Des 2026"),
  ];
  const grounding = formatKnowledgeGraphGrounding(contexts, "9 Desember 2026 10.00");
  assert.match(grounding, /Tren Restoran Seafood Tepi Pantai Anyer/);
  assert.equal(grounding.match(/Festival Kuliner Pesisir Anyer/g)?.length, 1, "berita umum muncul tepat sekali");
});

test("formatKnowledgeGraphGrounding membersihkan parenthetical AI '(dibaca Gemini)' dan menampilkan kamar kompetitor tanpa header generik", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-09T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-09", label: "1 Nov 2026 – 9 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
    competitors: [
      {
        id: "c-aston",
        name: "Aston Anyer Beach Hotel",
        category: "resort",
        outlets: ["resort"],
        placeId: "aston-anyer",
        roadKm: 3.1,
        starRating: 4,
        rating: 4.5,
        reviewCount: 2400,
        ratingSource: "Google Maps",
        ratingSourceUrl: "https://maps.google.com/?cid=999",
        websiteUrl: "https://aston.example.test",
        mapsUrl: "https://maps.google.com/?cid=999",
        compsetRole: "inti",
        active: true,
        retiredReason: null,
        observedAt: new Date("2026-12-08T00:00:00Z"),
        parentId: null,
        parentMapsUrl: null,
      },
    ],
    promos: [],
    reviews: [],
    articles: [],
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-12-09",
    rates: [],
    competitorRoomTypes: [
      {
        placeId: "aston-anyer",
        hotelName: "Aston Anyer Beach Hotel",
        officialWebsiteUrl: "https://aston.example.test/rooms",
        sourceSummary: "Spesifikasi situs resmi & OTA (dibaca Gemini)",
        observedAt: "2026-12-08",
        roomTypes: [
          {
            name: "Studio Room",
            category: "standard",
            areaLabel: "32 m²",
            smartTv: true,
            bathtub: false,
            weekdayPrice: 1200000,
            weekendPrice: 1500000,
            sourceUrl: "https://aston.example.test/rooms",
            observedAt: "2026-12-08",
          },
          {
            name: "Ocean Suite",
            category: "suite",
            areaLabel: "54 m²",
            smartTv: true,
            bathtub: true,
            weekdayPrice: 2100000,
            weekendPrice: 2500000,
            sourceUrl: "https://aston.example.test/rooms",
            observedAt: "2026-12-08",
          },
        ],
      },
    ],
  });

  const ctx = buildOutletKnowledgeContext(graph, "resort", "1 Nov 2026 – 9 Des 2026");
  const grounding = formatKnowledgeGraphGrounding([ctx], "9 Desember 2026 10.00");
  assert.match(grounding, /kamar: Studio Room/);
  assert.match(grounding, /Ocean Suite/);
  assert.doesNotMatch(grounding, /dibaca\s*\)|gemini|Spesifikasi situs resmi & OTA/i);
});

test("formatKnowledgeGraphGrounding mencakup seluruh domain VHP mendalam, demografi tamu, TikTok Studio, Engineering, prediksi, & jembatan internal-eksternal tanpa Rp/em-dash/panah/PII", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-24T10:00:00Z"),
    range: { from: "2026-11-25", to: "2026-12-24", label: "25 Nov 2026 – 24 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
    competitors: [],
    promos: [],
    reviews: [],
    articles: [],
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-12-24",
    rates: [
      { competitorId: null, price: 1_250_000, currency: "IDR", guests: 2, checkIn: new Date("2026-12-26T00:00:00Z"), sourceUrl: "https://google.com/travel/hotels", observedAt: new Date("2026-12-24T00:00:00Z") },
    ],
    vhpDeepSummary: {
      masterCatalog: { totalItems: 8810, activeItems: 8810, storesCount: 24, mappedStoresCount: 17, subgroupsCount: 67, mainGroups: [{ name: "FOOD", count: 1512 }], stores: [] },
      posRecipes: { totalArticles: 7444, activeArticles: 2372, articlesWithRecipe: 1320, recipeCoveragePct: 55.6, totalRecipes: 2267, totalRecipeLines: 15784, zeroCostRecipes: 14, maxNestingDepth: 3, departments: [] },
      posAudit: { dateFrom: "2026-12-01", dateTo: "2026-12-24", totalRows: 716, costedRows: 670, missingRecipeRows: 42, zeroCostRecipeRows: 4, openItemRows: 0, discountRows: 0, costedCoveragePct: 93.6, byOutlet: [], dailyConsumptionLines: 2158, consumptionStores: [] },
      inventoryAudit: { latestAuditDate: "2026-12-24", periodMonth: "2026-12", totalAlerts: 368, byCategory: [], topStores: [], obsoleteRecipeIngredientsCount: 72, tempCodeCount: 10 },
      dailyInventory: { activeMonth: "2026-12", totalStores: 19, totalItems: 2651, totalMovements: 9400, totalNegativeItems: 130, negativeStores: [], stores: [], transfersTotal: 383, vhpSyncTransfers: 383, manualTransfers: 0, topTransferRoutes: [], latestDmlDate: "2026-12-24", latestDmlSheetName: "DML", latestDmlLineCount: 44 },
      glAndArchive: { businessDate: "2026-12-24", accountingCloseDate: "2026-11-30", hotelName: "Sanghyang", hotelCity: "Anyer", daysArchived: 38, latestArchiveDate: "2026-12-23", nightAuditReportTypesCount: 18, coaAccountsTotal: 911, coaByFsType: [], glDepartmentsCount: 12, glDepartmentNames: ["Room"], glVouchersTotal: 771, glVouchersByJtype: [], glMovementsTotal: 3832, suppliersCount: 866, topSupplierCities: [], fixedAssetAdditionsCount: 21, openBillsCount: 14, financeGlMainGroupsCount: 90, financeArGroupLines: 12, financeArTransferredLines: 4, financeArReportDate: "2026-12-23" },
      outOfOrder: { reportDate: "2026-12-24", totalRooms: 15, nonSaleableCount: 4, maintenanceCount: 11, topReasons: [{ reason: "Perawatan AC", count: 5 }] },
      forwardReservationPlan: { totalMonths: 4, totalFutureRoomNights: 210, next30DaysRoomNights: 95, byMonth: [{ month: "2026-12", roomNights: 95 }], byCategory: [{ zikatnr: 1, code: "SRD", description: "Standard", roomNights: 110, sharePct: 52.4 }] },
      domainCatalog: {
        syncedAt: "2026-12-24T10:00:00Z",
        hotelDepartments: ["Front Office", "Sunset Grill"],
        marketSegmentsCount: 20,
        marketSegments: ["FIT-TA", "Walk-In", "Corporate"],
        segmentGroups: ["Retail", "Group"],
        bookingSources: ["Traveloka", "Direct Website"],
        rateCodesCount: 25,
        rateCodesSample: [{ code: "BAR", description: "Best Available Rp 1.500.000", segmentHint: "Retail" }],
        arrangementsTotal: 153,
        arrangementsByCategory: [{ category: "Paket Kamar & Reguler", count: 73 }],
        arrangementsSample: [{ code: "PKG", description: "Paket Promo Rp 900.000", category: "Paket Kamar & Reguler" }],
        foBillingArticlesTotal: 42,
        foBillingArticlesSample: ["Extra Bed"],
        paymentMethods: ["Cash", "QRIS"],
        foDivisionsCount: 20,
        foDivisionsSample: ["Front Office"],
        glMainGroupsTotal: 90,
        glMainGroupsSample: ["Room Revenue"],
        nightAuditCatalogCount: 30,
        currencies: ["IDR (RUPIAH)", "USD (AMERICAN DOLLAR)"],
      },
    },
    guestDemographics: {
      coveredFrom: "2026-12-01",
      coveredTo: "2026-12-24",
      daysWithData: 24,
      totalGuests: 1420,
      totalRoomStays: 640,
      femalePct: 54.2,
      malePct: 45.8,
      domesticPct: 96.5,
      internationalPct: 3.5,
      topAges: [{ label: "25-34", pct: 38.4 }],
      topCities: [{ label: "Jakarta", pct: 44.1 }],
      topProvinces: [{ label: "DKI Jakarta", pct: 44.1 }],
      topNationalities: [{ label: "Indonesia", pct: 96.5 }],
      syncedAt: "2026-12-24T09:00:00Z",
    },
    tiktokStudio: {
      accountsCount: 1,
      accounts: [{ handle: "sanghyangresort", outletKey: "resort", followers: 410, videoViews: 98000, profileViews: 4200, topCities: ["Jakarta 38%"], femalePct: 61, malePct: 39, observedAt: "2026-12-24T00:00:00Z" }],
    },
    engineeringSummary: {
      totalJobs: 18,
      openJobs: 5,
      overdueJobs: 2,
      urgentJobs: 1,
      completedJobs: 13,
      topDepartments: [{ department: "Housekeeping", count: 8 }],
      totalMaterialRequests: 9,
      pendingMaterialRequests: 3,
      latestJobDate: "2026-12-24",
    },
    forecastSummary: {
      dataUntil: "2026-12-23",
      forecastFrom: "2026-12-24",
      forecastTo: "2027-01-22",
      horizonDays: 30,
      trainedAt: "2026-12-24T02:00:00Z",
      winnerModel: "GBDT",
      overallWapePct: 21.4,
      totalDirectionPct: 8.6,
      topFutureDrivers: ["Libur tahun baru"],
      outlets: [{ outletKey: "resort", outletName: "Kamar & Resort", winnerModel: "GBDT", wapePct: 19.2, directionPct: 11.4, topDrivers: ["Libur"] }],
    },
  });

  const ctx = buildOutletKnowledgeContext(graph, "resort", "25 Nov 2026 – 24 Des 2026");
  const grounding = formatKnowledgeGraphGrounding([ctx], "24 Desember 2026 17.00");
  assert.match(grounding, /Cakupan Menyeluruh VHP Cloud & Daily Inventory/);
  assert.match(grounding, /Katalog Komersial & Konfigurasi VHP Cloud: 153 paket\/arrangement/);
  assert.match(grounding, /Rencana Reservasi 12 Bulan VHP: 210 malam kamar/);
  assert.match(grounding, /Kamar Out-of-Order \(OOO\) VHP: 15 unit/);
  assert.match(grounding, /Demografi Tamu VHP & Audiens Media Sosial/);
  assert.match(grounding, /Engineering & Prediksi Multi-Faktor/);
  assert.match(grounding, /Keterhubungan Data Internal VHP dengan Pasar Eksternal/);
  assert.doesNotMatch(grounding, /\bRp\b|\bRp\.?\s?\d/i);
  assert.doesNotMatch(grounding, /—|→/);
  assert.doesNotMatch(grounding, /\b(gemini|flash-lite|claude|openai|chatgpt|llm|crawl4ai|playwright)\b/i);
});
