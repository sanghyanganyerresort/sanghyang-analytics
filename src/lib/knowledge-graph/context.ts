/**
 * Serializer konteks pengetahuan bisnis berbobot (Weighted Knowledge Graph context) untuk analis pasar
 * dan pelaporan lintas modul. Mengambil subgraf terstruktur per outlet Sanghyang (atau "all"), memadukan
 * skor & faktor relevansi holistik kompetitor, tipe kamar resmi, tarif OTA + status sarapan, fasilitas,
 * visual/galeri, menu, ulasan, promo/event terpisah, media sosial (IG & TikTok), strategi/target,
 * serta ringkasan sintesis berbobot lintas modul aplikasi.
 */
import crypto from "node:crypto";
import type { InternalOutletSignals } from "../analytics/internal-signals-types";
import type { OutletKey } from "../market/outlet-filters";
import {
  APP_MODULES,
  APP_MODULE_META,
  type AdsAndBookingsSummary,
  type AppModuleKey,
  type EngineeringGraphSummary,
  type ForecastGraphSummary,
  type GraphLinkFactor,
  type KnowledgeGraph,
  type NodeKind,
  type OutletPromoImpactSignal,
  type TikTokStudioGraphSummary,
  type VhpCloudLiveSummary,
  type VhpDeepOperationalSummary,
  type VhpGuestDemographicsGraphSummary,
  type VhpPnlNonRupiahSummary,
} from "./types";
import { OWN_TEAM_SOURCE } from "../market/own-promos";

export interface CitationItem {
  label: string;
  url: string | null;
  observedAt: string | null;
}

export interface SanghyangOutletProfile {
  outletKey: string;
  nodeId: string;
  label: string;
  ratingFact: string | null;
  pricing: {
    roomRates: string[];
    menuItemCount: number;
    sampleMenuItems: string[];
  };
  officialRoomTypes: string[];
  facilities: string[];
  visualStyle: {
    designStyle?: string;
    ambience?: string;
    elements?: string[];
  };
  activePromos: {
    id: string;
    title: string;
    kind: "promo" | "event";
    category: string;
    discount: string | null;
    source: string;
  }[];
  social: {
    accounts: string[];
    followersText: string | null;
    postsCount: number;
    likesText: string | null;
  };
  strategyNotes: string[];
  revenueNote: string | null;
  internalSignals: InternalOutletSignals | null;
  /** Sinyal pengaruh promo & event media sosial/situs resmi terhadap kasir VHP (100% bebas rupiah). */
  promoImpactSignals: OutletPromoImpactSignal[];
}

export interface CompetitorContextProfile {
  id: string;
  nodeId: string;
  name: string;
  role: "pesaing" | "acuan";
  category: string | null;
  starRating: string | null;
  roadKm: string | null;
  ratingFact: string | null;
  holisticScore: number | null;
  holisticFactors: GraphLinkFactor[];
  edgeWeight: number | null;
  facilities: string[];
  visualStyle: {
    designStyle?: string;
    ambience?: string;
    elements?: string[];
  };
  pricing: {
    roomRates: string[];
    menuItems: string[];
    perPersonRange: string | null;
  };
  activePromos: {
    title: string;
    kind: "promo" | "event";
    category: string;
    discount: string | null;
  }[];
  reviewThemes: {
    theme: string;
    total: number;
    negative: number;
  }[];
  reviewSentiment?: string | null;
  roomTypes?: string[];
  socialSummary?: string[];
}

export interface MacroIndicators {
  tpkPercent: number | null;
  tpkPeriod: string | null;
  marketCapMonthly: string | null;
}

export interface WeightedSynthesisSummary {
  averageHolisticScore: number | null;
  topWeightedCompetitors: {
    name: string;
    score: number;
    topFactors: string[];
  }[];
  moduleCoverage: {
    module: AppModuleKey;
    label: string;
    nodeCount: number;
    linkCount: number;
  }[];
  strongestSignals: {
    from: string;
    to: string;
    label: string;
    weight: number;
  }[];
  /** Jembatan langsung paling kuat antara data operasional internal VHP dan data pasar eksternal. */
  internalExternalBridges?: {
    from: string;
    to: string;
    label: string;
    weight: number;
  }[];
  breakfastSummary: string[];
}

export interface OutletKnowledgeContext {
  outletKey: string;
  rangeLabel: string;
  sanghyang: SanghyangOutletProfile | null;
  sanghyangProfiles: SanghyangOutletProfile[];
  competitors: CompetitorContextProfile[];
  citations: CitationItem[];
  macro: MacroIndicators;
  vhpCloudSync?: VhpCloudLiveSummary | null;
  vhpDeepSummary?: VhpDeepOperationalSummary | null;
  pnlSummary?: VhpPnlNonRupiahSummary | null;
  adsAndBookings?: AdsAndBookingsSummary | null;
  guestDemographics?: VhpGuestDemographicsGraphSummary | null;
  tiktokStudio?: TikTokStudioGraphSummary | null;
  engineeringSummary?: EngineeringGraphSummary | null;
  forecastSummary?: ForecastGraphSummary | null;
  internalExternalBridgeCount?: number;
  newsSignals?: {
    title: string;
    kind: string | null;
    publishedAt: string | null;
    summary: string | null;
    outlets: string[];
  }[];
  weightedSynthesis: WeightedSynthesisSummary;
  digestHash: string;
  summaryStats: {
    competitorCount: number;
    excludedCount: number;
    promoCount: number;
    eventCount: number;
    reviewTopicCount: number;
    connectedModulesCount: number;
  };
}

const OWN_OUTLET_KEYS = ["resort", "sunset-grill", "dragon-beach-club", "dbistro", "dspa", "dbar"] as const;
const EXTERNAL_BRIDGE_KINDS: ReadonlySet<NodeKind> = new Set([
  "pesaing",
  "acuan",
  "promo",
  "event",
  "tema",
  "berita",
  "statistik",
  "fasilitas",
  "visual",
  "menu",
  "sosmed",
  "kawasan",
]);

function extractProfileForOutlet(graph: KnowledgeGraph, key: string): SanghyangOutletProfile | null {
  const nodeId = `outlet:${key}`;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return null;

  const linkedTargetIds = new Set(graph.links.filter((l) => l.source === nodeId).map((l) => l.target));
  const linkedSourceIds = new Set(graph.links.filter((l) => l.target === nodeId).map((l) => l.source));
  const linkedIds = new Set([...linkedTargetIds, ...linkedSourceIds]);

  const fasilitasNode = graph.nodes.find((n) => n.id === `fasilitas:${nodeId}`);
  const visualNode = graph.nodes.find((n) => n.id === `visual:${nodeId}`);
  const menuNode = graph.nodes.find((n) => n.id === `menu:${nodeId}`);
  const rateNode = graph.nodes.find((n) => n.id === `statistik:tarif:${nodeId}`);
  const sosmedNode = graph.nodes.find((n) => n.id === `sosmed:${nodeId}`);
  const kinerjaNode = graph.nodes.find((n) => n.id === `operasional:kinerja:${key}`);
  const roomNodes = graph.nodes.filter(
    (n) => n.kind === "kamar" && !n.id.startsWith("kamar:tempat:") && (linkedIds.has(n.id) || n.outlets.includes(key)),
  );
  const strategyNodes = graph.nodes.filter((n) => n.kind === "strategi" && (linkedIds.has(n.id) || n.outlets.includes(key)));
  const internalSignals = graph.internalSignals?.[key as OutletKey] ?? null;
  const promoImpactSignals = (graph.outletPromoSignals ?? []).filter(
    (s) => s.outletKey === key && s.source !== OWN_TEAM_SOURCE,
  );

  let menuItemCount = 0;
  const sampleMenuItems: string[] = [];
  if (menuNode) {
    for (const d of menuNode.detail) {
      const m = d.match(/(\d+)\s+item\s+menu/);
      if (m) menuItemCount = Number(m[1]);
      else if (!d.startsWith("Rentang harga")) sampleMenuItems.push(d);
    }
  }

  const promoNodes = graph.nodes.filter(
    (n) => (n.kind === "promo-sanghyang" || n.kind === "event-sanghyang") && (linkedIds.has(n.id) || n.outlets.includes(key)),
  );

  const ratingFact = node.detail.find((d) => d.startsWith("Rating")) ?? null;

  return {
    outletKey: key,
    nodeId,
    label: node.label,
    ratingFact,
    pricing: {
      roomRates: rateNode?.detail ?? [],
      menuItemCount,
      sampleMenuItems,
    },
    officialRoomTypes: roomNodes.map((rn) => `${rn.label}: ${rn.detail.slice(0, 3).join("; ")}`),
    facilities: fasilitasNode?.detail ?? [],
    visualStyle: {
      designStyle: visualNode?.detail.find((d) => d.startsWith("Gaya:"))?.replace(/^Gaya:\s*/, ""),
      ambience: visualNode?.detail.find((d) => d.startsWith("Suasana:"))?.replace(/^Suasana:\s*/, ""),
      elements: visualNode?.detail.filter((d) => !d.startsWith("Gaya:") && !d.startsWith("Suasana:")),
    },
    activePromos: promoNodes.map((p) => ({
      id: p.id,
      title: p.label,
      kind: p.kind === "event-sanghyang" ? "event" : "promo",
      category: p.detail.find((d) => d.startsWith("Kategori"))?.replace(/^Kategori\s*/, "") ?? "",
      discount: p.detail.find((d) => d.startsWith("Diskon"))?.replace(/^Diskon\s*/, "") ?? null,
      source: p.sources[0]?.label ?? "",
    })),
    social: {
      accounts: sosmedNode?.detail.find((d) => d.startsWith("Akun resmi:"))?.replace(/^Akun resmi:\s*/, "").split(", ") ?? [],
      followersText: sosmedNode?.detail.find((d) => d.includes("pengikut")) ?? null,
      postsCount: Number(sosmedNode?.detail.find((d) => d.includes("postingan"))?.match(/(\d+)\s+postingan/)?.[1] ?? 0),
      likesText: sosmedNode?.detail.find((d) => d.includes("suka")) ?? null,
    },
    strategyNotes: strategyNodes.flatMap((sn) => [sn.label, ...sn.detail.slice(0, 2)]),
    revenueNote: kinerjaNode?.label ?? null,
    internalSignals,
    promoImpactSignals,
  };
}

export function buildOutletKnowledgeContext(graph: KnowledgeGraph, outletKey: string, rangeLabel: string): OutletKnowledgeContext {
  const isAll = outletKey === "all";
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  // 1. Profil Sanghyang
  const sanghyangProfiles: SanghyangOutletProfile[] = [];
  for (const key of OWN_OUTLET_KEYS) {
    const prof = extractProfileForOutlet(graph, key);
    if (prof) sanghyangProfiles.push(prof);
  }

  const primaryProfile = isAll
    ? sanghyangProfiles.find((p) => p.outletKey === "resort") ?? sanghyangProfiles[0] ?? null
    : sanghyangProfiles.find((p) => p.outletKey === outletKey) ?? null;

  // 2. Kompetitor aktif saja (diurutkan kompetitor inti dulu, lalu skor holistik tertinggi)
  const competitorNodes = graph.nodes
    .filter((n) => (n.kind === "pesaing" || n.kind === "acuan") && (isAll || n.outlets.includes(outletKey)))
    .sort((a, b) => {
      const roleDiff = (a.kind === "pesaing" ? 0 : 1) - (b.kind === "pesaing" ? 0 : 1);
      if (roleDiff !== 0) return roleDiff;
      return (b.holisticScore ?? 0) - (a.holisticScore ?? 0) || a.label.localeCompare(b.label, "id");
    });
  const excludedCount = graph.nodes.filter(
    (n) => n.kind === "dikeluarkan" && (isAll || n.outlets.includes(outletKey)),
  ).length;

  const competitors: CompetitorContextProfile[] = [];
  for (const cn of competitorNodes) {
    const cid = cn.id;
    const linkedTargetIds = new Set(graph.links.filter((l) => l.source === cid).map((l) => l.target));
    const linkedSourceIds = new Set(graph.links.filter((l) => l.target === cid).map((l) => l.source));
    const linkedIds = new Set([...linkedTargetIds, ...linkedSourceIds]);

    const outletLink = !isAll
      ? graph.links.find((l) => l.source === `outlet:${outletKey}` && l.target === cid)
      : graph.links.find((l) => l.source.startsWith("outlet:") && l.target === cid);

    const fasilitasNode = graph.nodes.find((n) => n.id === `fasilitas:${cid}`);
    const visualNode = graph.nodes.find((n) => n.id === `visual:${cid}`);
    const rateNode = graph.nodes.find((n) => n.id === `statistik:tarif:${cid}`);
    const menuNode = graph.nodes.find((n) => n.id === `menu:${cid}`);
    const roomTypeNode = graph.nodes.find((n) => n.id === `kamar:${cid}`);
    const compSocialNode = graph.nodes.find((n) => n.id === `sosmed:${cid}`);

    const promoNodes = graph.nodes.filter((n) => (n.kind === "promo" || n.kind === "event") && linkedIds.has(n.id));

    const reviewThemes: { theme: string; total: number; negative: number }[] = [];
    for (const l of graph.links) {
      if (l.source === cid && l.target.startsWith("tema:")) {
        const themeNode = nodeById.get(l.target);
        if (themeNode) {
          const match = l.label.match(/(\d+)\s+ulasan(?:,\s*(\d+)\s+negatif)?/);
          reviewThemes.push({
            theme: themeNode.label,
            total: match ? Number(match[1]) : 1,
            negative: match && match[2] ? Number(match[2]) : 0,
          });
        }
      }
    }

    const starRating = cn.detail.find((d) => d.startsWith("Bintang")) ?? null;
    const roadKm = cn.detail.find((d) => d.includes("km jarak tempuh")) ?? null;
    const ratingFact = cn.detail.find((d) => d.startsWith("Rating")) ?? null;
    const category = cn.detail.find((d) => d.startsWith("Kategori"))?.replace(/^Kategori\s*/, "") ?? null;

    const holisticScore = outletLink?.weight ?? cn.holisticScore ?? null;
    const holisticFactors = outletLink?.factors ?? cn.holisticFactors ?? [];

    competitors.push({
      id: cid.replace(/^tempat:/, ""),
      nodeId: cid,
      name: cn.label,
      role: cn.kind as "pesaing" | "acuan",
      category,
      starRating,
      roadKm,
      ratingFact,
      holisticScore,
      holisticFactors,
      edgeWeight: outletLink?.weight ?? null,
      facilities: fasilitasNode?.detail ?? [],
      visualStyle: {
        designStyle: visualNode?.detail.find((d) => d.startsWith("Gaya:"))?.replace(/^Gaya:\s*/, ""),
        ambience: visualNode?.detail.find((d) => d.startsWith("Suasana:"))?.replace(/^Suasana:\s*/, ""),
        elements: visualNode?.detail.filter((d) => !d.startsWith("Gaya:") && !d.startsWith("Suasana:")),
      },
      pricing: {
        roomRates: rateNode?.detail ?? [],
        menuItems: menuNode?.detail.filter((d) => !d.startsWith("Perkiraan per orang") && !d.includes("item menu")) ?? [],
        perPersonRange: menuNode?.detail.find((d) => d.startsWith("Perkiraan per orang")) ?? null,
      },
      activePromos: promoNodes.map((p) => ({
        title: p.label,
        kind: p.kind === "event" ? "event" : "promo",
        category: p.detail.find((d) => d.startsWith("Kategori"))?.replace(/^Kategori\s*/, "") ?? "",
        discount: p.detail.find((d) => d.startsWith("Diskon"))?.replace(/^Diskon\s*/, "") ?? null,
      })),
      reviewThemes,
      reviewSentiment: cn.detail.find((d) => d.startsWith("Sentimen ulasan")) ?? null,
      roomTypes: roomTypeNode?.detail ?? [],
      socialSummary: compSocialNode?.detail ?? [],
    });
  }

  // 3. Indikator makro (TPK BPS Banten sudah dihapus)
  const macro: MacroIndicators = {
    tpkPercent: null,
    tpkPeriod: null,
    marketCapMonthly: null,
  };

  // Berita kawasan relevan untuk konteks outlet atau keseluruhan resor
  const newsNodes = graph.nodes
    .filter((n) => n.kind === "berita" && (isAll || n.outlets.length === 0 || n.outlets.includes(outletKey)))
    .slice(0, 12);
  const newsSignals = newsNodes.map((n) => ({
    title: n.label,
    kind: n.detail.find((d) => d.startsWith("Jenis berita:"))?.replace(/^Jenis berita:\s*/, "") ?? null,
    publishedAt: n.observedAt ? n.observedAt.slice(0, 10) : null,
    summary: n.detail.find((d) => !d.startsWith("Terbit ") && !d.startsWith("Jenis berita:") && !d.startsWith("Lokasi:") && !d.startsWith("Kaitan outlet:")) ?? null,
    outlets: n.outlets,
  }));

  // 4. Ringkasan Sintesis Berbobot lintas modul
  const scoredCompetitors = competitors.filter((c): c is CompetitorContextProfile & { holisticScore: number } => c.holisticScore !== null);
  const averageHolisticScore = scoredCompetitors.length
    ? Math.round((scoredCompetitors.reduce((s, c) => s + c.holisticScore, 0) / scoredCompetitors.length) * 10) / 10
    : null;
  const topWeightedCompetitors = scoredCompetitors.slice(0, 5).map((c) => ({
    name: c.name,
    score: c.holisticScore,
    topFactors: [...c.holisticFactors]
      .sort((a, b) => b.score * b.weight - a.score * a.weight)
      .slice(0, 3)
      .map((f) => `${f.label} (${f.score})`),
  }));

  const relevantNodes = graph.nodes.filter(
    (n) => n.kind !== "dikeluarkan" && (isAll || n.outlets.includes(outletKey) || n.kind === "statistik" || n.kind === "kawasan"),
  );
  const relevantNodeIds = new Set(relevantNodes.map((n) => n.id));
  const relevantLinks = graph.links.filter((l) => relevantNodeIds.has(l.source) && relevantNodeIds.has(l.target));

  const moduleCoverage = APP_MODULES.map((mod) => {
    const modNodes = relevantNodes.filter((n) => n.modules?.includes(mod));
    const modLinks = relevantLinks.filter((l) => l.modules?.includes(mod));
    return {
      module: mod,
      label: APP_MODULE_META[mod].label,
      nodeCount: modNodes.length,
      linkCount: modLinks.length,
    };
  }).filter((m) => m.nodeCount > 0 || m.linkCount > 0);

  const strongestSignals = relevantLinks
    .filter((l) => typeof l.weight === "number")
    .sort(
      (a, b) =>
        (b.weight ?? 0) - (a.weight ?? 0) ||
        a.source.localeCompare(b.source, "id") ||
        a.target.localeCompare(b.target, "id") ||
        a.label.localeCompare(b.label, "id"),
    )
    .slice(0, 8)
    .map((l) => ({
      from: nodeById.get(l.source)?.label ?? l.source,
      to: nodeById.get(l.target)?.label ?? l.target,
      label: l.label,
      weight: l.weight ?? 0,
    }));

  const internalExternalBridges = relevantLinks
    .filter((l) => {
      const sk = nodeById.get(l.source)?.kind;
      const tk = nodeById.get(l.target)?.kind;
      return (
        (sk === "operasional" && tk !== undefined && EXTERNAL_BRIDGE_KINDS.has(tk)) ||
        (tk === "operasional" && sk !== undefined && EXTERNAL_BRIDGE_KINDS.has(sk))
      );
    })
    .sort(
      (a, b) =>
        (b.weight ?? 0) - (a.weight ?? 0) ||
        a.source.localeCompare(b.source, "id") ||
        a.target.localeCompare(b.target, "id") ||
        a.label.localeCompare(b.label, "id"),
    )
    .slice(0, 10)
    .map((l) => ({
      from: nodeById.get(l.source)?.label ?? l.source,
      to: nodeById.get(l.target)?.label ?? l.target,
      label: l.label,
      weight: l.weight ?? 0,
    }));

  const breakfastSummary = relevantNodes
    .filter((n) => n.id.startsWith("statistik:tarif:"))
    .flatMap((n) => n.detail.filter((d) => d.startsWith("Status sarapan")).map((d) => `${n.label}: ${d}`))
    .slice(0, 6);

  const weightedSynthesis: WeightedSynthesisSummary = {
    averageHolisticScore,
    topWeightedCompetitors,
    moduleCoverage,
    strongestSignals,
    ...(internalExternalBridges.length ? { internalExternalBridges } : {}),
    breakfastSummary,
  };

  // 5. Citations (provenans sumber lengkap)
  const citationMap = new Map<string, CitationItem>();
  const addSource = (s: { label: string; url: string | null }, observedAt: string | null) => {
    const key = `${s.label}|${s.url ?? ""}`;
    if (!citationMap.has(key)) {
      citationMap.set(key, { label: s.label, url: s.url, observedAt });
    }
  };
  for (const n of relevantNodes) {
    for (const s of n.sources) addSource(s, n.observedAt);
  }
  const citations = [...citationMap.values()];

  // 6. SHA-256 Digest Hash. Daftar judul promo diurutkan di sini karena urutan barisnya berasal dari ORDER BY basis data,
  // yang hasilnya bergantung pada collation (Postgres lokal dan Supabase berbeda); tanpa itu sidik jari narasi yang sama
  // berbeda antara localhost dan produksi.
  const titlesInOrder = (titles: string[]) => [...titles].sort((a, b) => a.localeCompare(b, "id"));
  const impactDigest = (items: readonly OutletPromoImpactSignal[]) =>
    [...items]
      .sort((a, b) => a.id.localeCompare(b.id, "id") || a.periodFrom.localeCompare(b.periodFrom))
      .map((s) => ({
        id: s.id,
        entryKind: s.entryKind,
        title: s.title,
        effectState: s.effectState,
        direction: s.direction,
        changePct: s.changePct,
        matchedSharePct: s.matchedSharePct,
        comparisonFrom: s.comparisonFrom,
        comparisonTo: s.comparisonTo,
      }));
  const hashPayload = {
    outletKey,
    rangeLabel,
    sanghyangName: primaryProfile?.label ?? null,
    sanghyangPricing: primaryProfile?.pricing ?? null,
    sanghyangPromos: titlesInOrder(primaryProfile?.activePromos.map((p) => p.title) ?? []),
    internalSignals: isAll
      ? sanghyangProfiles.map((p) => ({ outletKey: p.outletKey, signals: p.internalSignals }))
      : (primaryProfile?.internalSignals ?? null),
    promoImpactSignals: isAll
      ? sanghyangProfiles.map((p) => ({ outletKey: p.outletKey, signals: impactDigest(p.promoImpactSignals) }))
      : impactDigest(primaryProfile?.promoImpactSignals ?? []),
    competitors: competitors.map((c) => ({
      name: c.name,
      role: c.role,
      holisticScore: c.holisticScore,
      rating: c.ratingFact,
      rates: c.pricing.roomRates,
      promos: titlesInOrder(c.activePromos.map((p) => p.title)),
    })),
    macro,
    ...(graph.vhpCloudSync
      ? {
          vhpCloudSync: {
            status: graph.vhpCloudSync.status,
            businessDate: graph.vhpCloudSync.businessDate,
            latestAuditDate: graph.vhpCloudSync.latestAuditDate,
            occupancySummary: graph.vhpCloudSync.occupancySummary,
            hkStatusCounts: graph.vhpCloudSync.hkStatusCounts ?? null,
          },
        }
      : {}),
    ...(graph.vhpDeepSummary
      ? {
          vhpDeepSummary: {
            masterItems: graph.vhpDeepSummary.masterCatalog?.totalItems ?? null,
            storesCount: graph.vhpDeepSummary.masterCatalog?.storesCount ?? null,
            totalRecipes: graph.vhpDeepSummary.posRecipes?.totalRecipes ?? null,
            recipeCoveragePct: graph.vhpDeepSummary.posRecipes?.recipeCoveragePct ?? null,
            costedCoveragePct: graph.vhpDeepSummary.posAudit?.costedCoveragePct ?? null,
            inventoryAlerts: graph.vhpDeepSummary.inventoryAudit?.totalAlerts ?? null,
            dailyInventoryStores: graph.vhpDeepSummary.dailyInventory?.totalStores ?? null,
            dailyInventoryNegative: graph.vhpDeepSummary.dailyInventory?.totalNegativeItems ?? null,
            oooRooms: graph.vhpDeepSummary.outOfOrder?.totalRooms ?? null,
            futureRoomNights: graph.vhpDeepSummary.forwardReservationPlan?.totalFutureRoomNights ?? null,
            next30RoomNights: graph.vhpDeepSummary.forwardReservationPlan?.next30DaysRoomNights ?? null,
            arrangementsTotal: graph.vhpDeepSummary.domainCatalog?.arrangementsTotal ?? null,
            rateCodesCount: graph.vhpDeepSummary.domainCatalog?.rateCodesCount ?? null,
            marketSegmentsCount: graph.vhpDeepSummary.domainCatalog?.marketSegmentsCount ?? null,
          },
        }
      : {}),
    ...(graph.pnlSummary ? { pnlSummary: graph.pnlSummary } : {}),
    ...(graph.adsAndBookings ? { adsAndBookings: graph.adsAndBookings } : {}),
    ...(graph.guestDemographics
      ? {
          guestDemographics: {
            coveredFrom: graph.guestDemographics.coveredFrom,
            coveredTo: graph.guestDemographics.coveredTo,
            totalGuests: graph.guestDemographics.totalGuests,
            totalRoomStays: graph.guestDemographics.totalRoomStays,
            domesticPct: graph.guestDemographics.domesticPct,
            topCities: graph.guestDemographics.topCities.slice(0, 5),
          },
        }
      : {}),
    ...(graph.tiktokStudio
      ? {
          tiktokStudio: {
            accountsCount: graph.tiktokStudio.accountsCount,
            accounts: graph.tiktokStudio.accounts.map((a) => ({
              handle: a.handle,
              followers: a.followers,
              videoViews: a.videoViews,
            })),
          },
        }
      : {}),
    ...(graph.engineeringSummary
      ? {
          engineeringSummary: {
            totalJobs: graph.engineeringSummary.totalJobs,
            openJobs: graph.engineeringSummary.openJobs,
            overdueJobs: graph.engineeringSummary.overdueJobs,
            pendingMaterialRequests: graph.engineeringSummary.pendingMaterialRequests,
          },
        }
      : {}),
    ...(graph.forecastSummary
      ? {
          forecastSummary: {
            dataUntil: graph.forecastSummary.dataUntil,
            forecastFrom: graph.forecastSummary.forecastFrom,
            forecastTo: graph.forecastSummary.forecastTo,
            winnerModel: graph.forecastSummary.winnerModel,
            overallWapePct: graph.forecastSummary.overallWapePct,
            totalDirectionPct: graph.forecastSummary.totalDirectionPct,
          },
        }
      : {}),
    internalExternalBridgeCount: graph.internalExternalBridgeCount ?? 0,
    newsCount: newsSignals.length,
    moduleCoverage,
    citationsCount: citations.length,
  };

  const digestHash = crypto.createHash("sha256").update(JSON.stringify(hashPayload)).digest("hex");

  const allOffers = [...(primaryProfile?.activePromos ?? []), ...competitors.flatMap((c) => c.activePromos)];
  const eventCount = allOffers.filter((o) => o.kind === "event").length;

  return {
    outletKey,
    rangeLabel,
    sanghyang: primaryProfile,
    sanghyangProfiles,
    competitors,
    citations,
    macro,
    vhpCloudSync: graph.vhpCloudSync ?? null,
    vhpDeepSummary: graph.vhpDeepSummary ?? null,
    pnlSummary: graph.pnlSummary ?? null,
    adsAndBookings: graph.adsAndBookings ?? null,
    guestDemographics: graph.guestDemographics ?? null,
    tiktokStudio: graph.tiktokStudio ?? null,
    engineeringSummary: graph.engineeringSummary ?? null,
    forecastSummary: graph.forecastSummary ?? null,
    internalExternalBridgeCount: graph.internalExternalBridgeCount ?? 0,
    newsSignals,
    weightedSynthesis,
    digestHash,
    summaryStats: {
      competitorCount: competitors.length,
      excludedCount,
      promoCount: allOffers.length,
      eventCount,
      reviewTopicCount: competitors.reduce((acc, c) => acc + c.reviewThemes.length, 0),
      connectedModulesCount: moduleCoverage.length,
    },
  };
}
