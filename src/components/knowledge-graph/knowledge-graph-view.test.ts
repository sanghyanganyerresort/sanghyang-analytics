import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { assembleGraph, type GraphInput } from "@/lib/knowledge-graph/assemble";

vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    children,
    ...props
  }: {
    href: string;
    prefetch?: boolean;
    children?: ReactNode;
    [k: string]: unknown;
  }) => {
    void _prefetch;
    return createElement("a", { href, ...props }, children);
  },
}));

import { KnowledgeGraphView } from "./knowledge-graph-view";
import { NodePanel } from "./node-panel";

const KgView = KnowledgeGraphView as ComponentType<{
  canAccessRestrictedMarketing?: boolean;
  canAccessSettings?: boolean;
  canViewDashboard?: boolean;
  canAccessDataSheets?: boolean;
  canViewDailyMonitor?: boolean;
  canViewForecast?: boolean;
}>;

function sampleGraph() {
  return assembleGraph({
    now: new Date("2026-12-09T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-09", label: "1 Nov 2026 – 9 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Sanghyang Resort" }],
    competitors: [
      {
        id: "comp-1",
        name: "Aston Anyer Beach Hotel",
        category: "resort",
        outlets: ["resort"],
        placeId: "aston-anyer",
        roadKm: 3.2,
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
    competitorMenus: {
      "Aston Anyer Beach Hotel": {
        items: [{ name: "Seafood Platter", price: 250000, unit: "porsi" }],
        perPerson: null,
        sources: [
          { label: "Foto Menu (dibaca Gemini)", url: "https://maps.google.com/?cid=999" },
          { label: "Foto Menu (dibaca Gemini)", url: "https://maps.google.com/?cid=999" },
        ],
      },
    },
    competitorRoomTypes: [
      {
        placeId: "aston-anyer",
        hotelName: "Aston Anyer Beach Hotel",
        officialWebsiteUrl: "https://aston.example.test/rooms",
        sourceSummary: "Spesifikasi situs resmi & OTA",
        observedAt: "2026-12-08",
        roomTypes: [
          {
            name: "Ocean Front Suite",
            category: "suite",
            areaLabel: "48 m²",
            smartTv: true,
            bathtub: true,
            weekdayPrice: 1850000,
            weekendPrice: 2200000,
            sourceUrl: "https://aston.example.test/rooms",
            observedAt: "2026-12-08",
          },
        ],
      },
    ],
    competitorSocial: [
      {
        competitorId: "comp-1",
        platform: "instagram",
        handle: "astonanyer",
        followers: 18500,
        postsInPeriod: 12,
        postsTotal: 90,
        avgLikes: 120,
        avgViews: 1400,
        avgComments: 8,
        erFollowersPct: 0.69,
        latestPostDate: "2026-12-08",
        commentPositive: 14,
        commentNeutral: 3,
        commentNegative: 1,
        topCommentThemes: ["pemandangan"],
      },
    ],
    vhpCloudSync: {
      status: "ok",
      lastSyncedAt: "2026-12-09T02:55:00Z",
      businessDate: "2026-12-09",
      latestAuditDate: "2026-12-08",
      occupancySummary: {
        businessDate: "2026-12-09",
        totalRoomsRegistered: 61,
        sleepingRooms: 61,
        inHouse: 30,
        reservedFuture: 12,
        activeReservations: 42,
      },
      streams: [{ stream: "all", status: "ok", businessDate: "2026-12-09", periodEnd: "2026-12-08", lastSyncedAt: "2026-12-09T02:55:00Z" }],
    },
    pnlSummary: {
      latestMonth: "2026-12",
      latestStatus: "gl_with_inv",
      dataThrough: "2026-12-08",
      closedMonthsCount: 10,
      totalMonthsCount: 12,
      hasCloseMonth: false,
      hasJvInv: true,
      hasOutToGl: true,
      hasRcvToGl: true,
      hasPayroll: false,
      divisionSharePct: { room: 62, fnb: 35, others: 3 },
      marginsPct: {
        grossMarginPct: 68.4,
        departmentalMarginPct: 44.1,
        gopMarginPct: 26.5,
        netMarginPct: 18.2,
        cogsPctOfRevenue: 31.6,
        undistributedPctOfRevenue: 17.6,
      },
      outletSharePct: [{ id: "resort", name: "Kamar & Resort", division: "Room", revenueSharePct: 62, marginPct: 58 }],
      monthlyStatuses: [{ month: "2026-12", status: "gl_with_inv", gopMarginPct: 26.5 }],
    },
    adsAndBookings: {
      tiktokAds: {
        schemaReady: true,
        apiConfigured: true,
        advertiserName: "Sanghyang Resort Official",
        activeCampaigns: 1,
        totalCampaigns: 2,
        impressions: 12000,
        reach: 9000,
        clicks: 420,
        conversions: 10,
        videoViews: 6000,
        ctrPct: 3.5,
        latestDataDay: "2026-12-08",
        campaigns: [{ name: "Liburan Anyer", objective: "TRAFFIC", status: "ENABLE" }],
      },
      waBookings: {
        totalBookings: 15,
        totalNights: 22,
        latestCheckIn: "2026-12-08",
        channels: [{ channel: "WhatsApp CS", bookings: 15 }],
      },
      googleAds: {
        activeCampaigns: 2,
        impressions: 8400,
        clicks: 510,
        ctrPct: 6.07,
        conversions: 24,
        contacts: 19,
        ga4WaClicks: 33,
        latestWindow: "2026-11-10 s.d. 2026-12-09",
        campaigns: ["Brand Search"],
      },
    },
    goals: [
      {
        outletKey: "resort",
        month: "2026-12-01",
        targetRevenueGrowthPct: 12,
        targetRating: 4.6,
        strategy: "Paket menginap akhir tahun",
        decisions: "Pertahankan P25",
        filledBy: "farras",
        evaluation: null,
        updatedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ],
  });
}

describe("KnowledgeGraphView & NodePanel rendering serta RBAC lintas akun", () => {
  it("KnowledgeGraphView merender kartu modul dan menyembunyikan tautan terbatas untuk awi/gm", () => {
    const farrasHtml = renderToStaticMarkup(
      createElement(KgView, { canAccessRestrictedMarketing: true, canAccessSettings: true, canViewForecast: true }),
    );
    expect(farrasHtml).toContain("Knowledge Graph");
    expect(farrasHtml).toContain("prediksi");
    expect(farrasHtml).toContain('href="/marketing?bagian=strategy"');
    expect(farrasHtml).toContain('href="/marketing?bagian=insight-pasar&amp;lihat=kompetitor"');
    expect(farrasHtml).toContain('href="/marketing?bagian=media-sosial"');
    expect(farrasHtml).toContain('href="/marketing?bagian=insight-pasar&amp;lihat=harga"');

    const awiHtml = renderToStaticMarkup(
      createElement(KgView, { canAccessRestrictedMarketing: false, canAccessSettings: false, canViewForecast: false }),
    );
    expect(awiHtml).not.toContain("prediksi");
    expect(awiHtml).not.toContain('href="/marketing?bagian=strategy"');
    expect(awiHtml).not.toContain('href="/marketing?bagian=insight-pasar&amp;lihat=kompetitor"');
    expect(awiHtml).not.toContain('href="/pengaturan"');
    expect(awiHtml).toContain('href="/marketing?bagian=media-sosial"');
    expect(awiHtml).toContain('href="/marketing?bagian=insight-pasar&amp;lihat=harga"');
    expect(awiHtml).toContain('href="/"');
    expect(awiHtml).toContain('href="/laporan-resort"');

    const gmHtml = renderToStaticMarkup(
      createElement(KgView, {
        canAccessRestrictedMarketing: true,
        canAccessSettings: false,
        canViewDashboard: false,
      }),
    );
    expect(gmHtml).not.toContain('href="/"');
    expect(gmHtml).toContain('href="/laporan-resort"');
    expect(gmHtml).toContain('href="/marketing?bagian=strategy"');
    expect(gmHtml).toContain('href="/data-sheets"');
    expect(gmHtml).toContain('href="/pantauan-harian"');

    // fadil (marketing): melihat kartu modul, tetapi tautan /data-sheets dan /pantauan-harian disembunyikan sesuai RBAC
    const fadilHtml = renderToStaticMarkup(
      createElement(KgView, {
        canAccessRestrictedMarketing: true,
        canAccessSettings: false,
        canViewDashboard: true,
        canAccessDataSheets: false,
        canViewDailyMonitor: false,
      }),
    );
    expect(fadilHtml).not.toContain('href="/data-sheets"');
    expect(fadilHtml).not.toContain('href="/pantauan-harian"');
    expect(fadilHtml).toContain("Daily Inventory");
    expect(fadilHtml).toContain("Pantauan Harian");
    expect(fadilHtml).toContain('href="/marketing?bagian=strategy"');
  });

  it("NodePanel merender simpul VHP Cloud, P&L non-rupiah, tipe kamar, sosmed, iklan, & target dengan tautan sesuai RBAC tanpa Gemini/TPK BPS", () => {
    const graph = sampleGraph();
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));

    // 1. Pastikan sanitasi parenthetical "(dibaca Gemini)" bersih total
    const menuNode = byId.get("menu:tempat:comp-1");
    expect(menuNode).toBeDefined();
    expect(menuNode!.sources.map((s) => s.label)).toEqual(["Foto Menu", "Foto Menu"]);
    const menuHtml = renderToStaticMarkup(
      createElement(NodePanel, {
        node: menuNode!,
        links: graph.links,
        byId,
        onSelect: () => {},
        onClose: () => {},
        access: { canAccessRestrictedMarketing: true, canAccessSettings: true },
      }),
    );
    expect(menuHtml).not.toMatch(/gemini|dibaca\s*\)|tpk\s*bps|bps\s*banten/i);

    // 2. Simpul VHP Cloud & P&L bebas rupiah dan tetap tampil untuk akun non-admin (awi)
    for (const id of [
      "operasional:vhp-cloud-live",
      "operasional:pnl:resort",
      "kamar:tempat:comp-1",
      "sosmed:tempat:comp-1",
      "operasional:iklan:google",
      "operasional:iklan:tiktok",
      "operasional:iklan:wa-bookings",
      "strategi:target:resort",
    ]) {
      const node = byId.get(id);
      expect(node, id).toBeDefined();
      const awiPanel = renderToStaticMarkup(
        createElement(NodePanel, {
          node: node!,
          links: graph.links,
          byId,
          onSelect: () => {},
          onClose: () => {},
          access: { canAccessRestrictedMarketing: false, canAccessSettings: false },
        }),
      );
      expect(awiPanel).not.toContain('href="/pengaturan"');
      expect(awiPanel).not.toContain('href="/marketing?bagian=strategy"');
      expect(awiPanel).not.toContain('href="/marketing?bagian=iklan');
      expect(awiPanel).not.toMatch(/gemini|tpk\s*bps|bps\s*banten/i);
      if (node!.kind === "operasional" || node!.kind === "dampak-promo") {
        expect(awiPanel).not.toMatch(/\bRp\b|Rp\s?\d/i);
      }

      const farrasPanel = renderToStaticMarkup(
        createElement(NodePanel, {
          node: node!,
          links: graph.links,
          byId,
          onSelect: () => {},
          onClose: () => {},
          access: { canAccessRestrictedMarketing: true, canAccessSettings: true },
        }),
      );
      expect(farrasPanel).not.toMatch(/gemini|tpk\s*bps|bps\s*banten/i);
    }

    const targetNode = byId.get("strategi:target:resort")!;
    const gmPanel = renderToStaticMarkup(
      createElement(NodePanel, {
        node: targetNode,
        links: graph.links,
        byId,
        onSelect: () => {},
        onClose: () => {},
        access: { canAccessRestrictedMarketing: true, canAccessSettings: false },
      }),
    );
    expect(gmPanel).not.toContain('href="/pengaturan"');
    expect(gmPanel).toContain('href="/marketing?bagian=strategy"');
  });
});
