"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileDown,
  Info,
  Loader2,
  MapPin,
  Newspaper,
  RefreshCw,
  ShieldCheck,
  ThumbsUp,
  X,
} from "lucide-react";
import { SkeuoCard } from "@/components/skeuo/ui";
import {
  MIN_REVIEWS_FOR_VERDICT,
  OUTLET_KEYS,
  OUTLET_TABS,
  aspectHighlights,
  channelFromSource,
  fmtDateShort,
  formatMarketingClientError,
  groupPromosByCompetitor,
  isPromoEvent,
  marketingApiErrorFromResponse,
  ownPromoMatchesOutletKey,
  ownPromoSourceSummary,
  promoMatchesOutletKey,
  sanitizePublicText,
  sentimentVerdict,
  type CompetitorSocialComparison,
  type OutletChoice,
  type SnNewsItem,
  type SnOutletInfo,
  type SnOutletMatrix,
  type SnRadarPromo,
  type SnSummary,
} from "@/lib/marketing/market-intelligence-types";
import {
  activeUnifiedMarketingTabKey,
  buildMarketingQueryHref,
  buildUnifiedMarketingTabs,
} from "@/lib/marketing/marketing-nav";
import { subscribeUnifiedRefreshEnded } from "@/lib/sync/client-poll";
import { cn } from "@/lib/utils";
import { SnEntityHeader, type SnEntityHeaderMetric, type SnEntityHeaderVerdict } from "./sn-entity-header";
import { SnExtensionPanel, useSocialExtensionSync, type UseSocialExtensionSyncResult } from "./sn-extension-panel";
import { SnInsightOverview, type OverviewTargetTab } from "./sn-insight-overview";
import {
  SnComparisonCard,
  SnFnbMatrixSection,
  SnResortMatrixSection,
} from "./sn-market-steps";
import { SnMethodologyView } from "./sn-methodology-view";
import { SnPromoFeedList } from "./sn-promo-table";
import { SnUnderlineTabs } from "./sn-underline-tabs";
import { SnLastUpdateDetails, SnUpdateAllButton } from "./sn-update-all";

export type InsightSubTab = "ringkasan" | "kata-tamu" | "kompetitor" | "harga" | "promo" | "berita" | "langkah";

const REVIEW_PAGE_SIZE = 15;
const NEWS_FIRST_PAGE = 8;

const NOOP_ASYNC = async () => {};
const NOOP_EXT_SYNC: UseSocialExtensionSyncResult = {
  checking: false,
  extensionInstalled: false,
  extensionVersion: null,
  requiredVersion: null,
  needsUpdate: false,
  assetsMissing: false,
  isIncognito: false,
  incognitoWarning: null,
  state: null,
  savingBatch: false,
  savedPostsTotal: 0,
  savedCommentsTotal: 0,
  error: null,
  refreshDetection: async () => false,
  startSync: NOOP_ASYNC,
  resumeSync: NOOP_ASYNC,
  skipTarget: NOOP_ASYNC,
  focusPausedTab: NOOP_ASYNC,
  cancelSync: NOOP_ASYNC,
  flushPending: NOOP_ASYNC,
};

function SocialExtensionSyncBridge({
  onSynced,
  onChange,
}: {
  onSynced: () => void;
  onChange: (sync: UseSocialExtensionSyncResult) => void;
}) {
  const sync = useSocialExtensionSync(onSynced);
  useEffect(() => {
    onChange(sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    onChange,
    sync.checking,
    sync.extensionInstalled,
    sync.extensionVersion,
    sync.requiredVersion,
    sync.needsUpdate,
    sync.assetsMissing,
    sync.isIncognito,
    sync.incognitoWarning,
    sync.state,
    sync.savingBatch,
    sync.savedPostsTotal,
    sync.savedCommentsTotal,
    sync.error,
  ]);
  return null;
}

const OUTLINE_PILL_BASE =
  "shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap";

function outlinePillClass(active: boolean): string {
  return cn(
    OUTLINE_PILL_BASE,
    active
      ? "border-navy-900 bg-navy-900 text-white"
      : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
  );
}

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function parseFileName(contentDisposition: string | null, fallback: string): string {
  const header = contentDisposition ?? "";
  const extended = header.match(/filename\*\s*=\s*([^;]+)/i)?.[1]?.trim().replace(/^"(.*)"$/, "$1");
  if (extended) {
    const parts = extended.match(/^([^']*)'[^']*'(.+)$/);
    if (parts && parts[1].toUpperCase() === "UTF-8") {
      try {
        return decodeURIComponent(parts[2]);
      } catch {
        return fallback;
      }
    }
  }
  const quoted = header.match(/(?:^|;)\s*filename\s*=\s*"((?:[^"\\]|\\.)*)"/i)?.[1];
  if (quoted) return quoted.replace(/\\(.)/g, "$1");
  const bare = header.match(/(?:^|;)\s*filename\s*=\s*([^;\s]+)/i)?.[1];
  return bare ?? fallback;
}

export function filterGuestReviews<
  T extends { source: string; sentiment: string; themes?: string[] },
>(
  reviews: readonly T[],
  filters: {
    selectedAspect: string | null;
    sentimentFilter: "all" | "positive" | "neutral" | "negative";
    channelFilter: "all" | "google" | "ota";
    otaProviders?: readonly string[];
  },
): T[] {
  return reviews.filter((r) => {
    if (filters.selectedAspect && !(r.themes ?? []).some((t) => t.toLowerCase() === filters.selectedAspect!.toLowerCase())) {
      return false;
    }
    if (filters.sentimentFilter !== "all" && r.sentiment !== filters.sentimentFilter) return false;
    if (filters.channelFilter !== "all" && channelFromSource(r.source, filters.otaProviders) !== filters.channelFilter) {
      return false;
    }
    return true;
  });
}

function readViaLabel(sourceUrl: string | null | undefined): string | null {
  return sourceUrl && /google\.[a-z.]+\/travel\//.test(sourceUrl) ? "dibaca lewat Google Travel" : null;
}

function newsEventDays(n: SnNewsItem): string | null {
  if (!n.eventStart) return null;
  const start = fmtDateShort(n.eventStart);
  const end = n.eventEnd ? fmtDateShort(n.eventEnd) : null;
  return end && end !== start ? `${start} - ${end}` : start;
}

function newsPlaceLabel(n: SnNewsItem): string | null {
  if (!n.location) return null;
  if (n.distanceKm === null || n.distanceKm === undefined) return n.location;
  return n.distanceKm === 0
    ? `${n.location} (wilayah Sanghyang)`
    : `${n.location} (${n.distanceKm.toLocaleString("id-ID")} km dari Sanghyang)`;
}

export function InsightPasarView({
  startDate,
  endDate,
  isCustomRange,
  activeSubTab,
  initialOutlet,
  socialCompareInitialData,
  allowRestrictedTabs = true,
  readOnly = false,
}: {
  startDate: string;
  endDate: string;
  isCustomRange: boolean;
  activeSubTab: InsightSubTab;
  initialOutlet?: string;
  /** Opsional untuk uji unit/SSR tab Ringkasan. */
  socialCompareInitialData?: CompetitorSocialComparison | null;
  /** False bagi pengguna non-farras: menghapus tab Kompetitor, Berita, Iklan, dan Strategy dari DOM. */
  allowRestrictedTabs?: boolean;
  /** True untuk akun baca-saja (gm/direksi): menyembunyikan aksi refresh/sync mutasi sambil mempertahankan Unduh PDF. */
  readOnly?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const baseSubTab = activeSubTab === "langkah" ? "berita" : activeSubTab;
  const normalizedSubTab =
    !allowRestrictedTabs && (baseSubTab === "kompetitor" || baseSubTab === "berita")
      ? "ringkasan"
      : baseSubTab;
  const [mainView, setMainView] = useState<"insight" | "methodology">("insight");
  const urlOutletRaw = searchParams.get("outlet") ?? initialOutlet;
  const urlOutlet: OutletChoice = OUTLET_TABS.some((t) => t.key === urlOutletRaw)
    ? (urlOutletRaw as OutletChoice)
    : "resort";
  const [outletOverride, setOutletOverride] = useState<{ base: OutletChoice; value: OutletChoice } | null>(null);
  const selectedOutlet: OutletChoice =
    outletOverride && outletOverride.base === urlOutlet ? outletOverride.value : urlOutlet;
  const [data, setData] = useState<SnSummary | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<"all" | "google" | "ota">("all");
  const [sentimentFilter, setSentimentFilter] = useState<"all" | "positive" | "neutral" | "negative">("all");
  const [reviewScopeOverride, setReviewScopeOverride] = useState<"auto" | "period" | "all-time">("auto");
  const [reviewLimit, setReviewLimit] = useState(REVIEW_PAGE_SIZE);
  const [selectedAspect, setSelectedAspect] = useState<string | null>(null);
  const [selectedCompetitorId, setSelectedCompetitorId] = useState<string>("all-competitors");
  const [promoKindFilter, setPromoKindFilter] = useState<"all" | "promo" | "event">("all");
  const [promoCompetitorFilter, setPromoCompetitorFilter] = useState<string>("all");
  const [showAllNews, setShowAllNews] = useState(false);
  const [syncPanelOpen, setSyncPanelOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const reloadData = useCallback(() => {
    setReloadTick((t) => t + 1);
    router.refresh?.();
  }, [router]);
  const [liveExtSync, setLiveExtSync] = useState<UseSocialExtensionSyncResult>(NOOP_EXT_SYNC);
  const extSync = readOnly ? NOOP_EXT_SYNC : liveExtSync;

  useEffect(() => {
    if (!readOnly) return;
    return subscribeUnifiedRefreshEnded(() => reloadData());
  }, [readOnly, reloadData]);

  const queryKey = isCustomRange
    ? `period=30d&from=${encodeURIComponent(startDate)}&to=${encodeURIComponent(endDate)}&t=${reloadTick}`
    : `period=30d&t=${reloadTick}`;
  const loading = loadedQuery !== queryKey;

  useEffect(() => {
    let live = true;
    const query = isCustomRange
      ? `period=30d&from=${encodeURIComponent(startDate)}&to=${encodeURIComponent(endDate)}`
      : "period=30d";
    fetch(`/api/market-intelligence/summary?${query}&segment=all`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (SnSummary & { error?: string }) | null;
        if (!res.ok || !json || !Array.isArray(json.outlets)) {
          throw marketingApiErrorFromResponse(res.status, json?.error);
        }
        return json;
      })
      .then((json) => {
        if (!live) return;
        setData(json);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setError(
          formatMarketingClientError(
            err,
            (detail) => `Data Insight Pasar tidak dapat dimuat (${detail}). Coba muat ulang halaman beberapa saat lagi.`,
          ),
        );
      })
      .finally(() => {
        if (live) setLoadedQuery(queryKey);
      });
    return () => {
      live = false;
    };
  }, [isCustomRange, startDate, endDate, queryKey]);

  const outlets = useMemo(() => data?.outlets ?? [], [data?.outlets]);
  const activeOutlet = useMemo(() => outlets.find((o) => o.key === selectedOutlet), [outlets, selectedOutlet]);
  const selectedOutletLabel = OUTLET_TABS.find((t) => t.key === selectedOutlet)?.label ?? "Semua Outlet";

  const insightSubTabHref = useCallback(
    (tab: OverviewTargetTab | InsightSubTab) => {
      const range = { isCustomRange, startDate, endDate };
      if (tab === "sosmed") {
        return buildMarketingQueryHref(
          { bagian: "media-sosial", lihat: selectedOutlet, tab: "kompetitor" },
          range,
        );
      }
      const normalized = tab === "langkah" ? "berita" : tab;
      const safeTarget =
        !allowRestrictedTabs && (normalized === "kompetitor" || normalized === "berita")
          ? "ringkasan"
          : normalized;
      return buildMarketingQueryHref(
        { bagian: "insight-pasar", lihat: safeTarget, outlet: selectedOutlet },
        range,
      );
    },
    [selectedOutlet, isCustomRange, startDate, endDate, allowRestrictedTabs],
  );

  const handleSelectSubTab = useCallback(
    (tab: OverviewTargetTab | InsightSubTab) => {
      router.push(insightSubTabHref(tab), { scroll: false });
    },
    [router, insightSubTabHref],
  );

  const handleSelectOutlet = (key: OutletChoice) => {
    setOutletOverride({ base: urlOutlet, value: key });
    setSelectedAspect(null);
    setReviewScopeOverride("auto");
    setSelectedCompetitorId("all-competitors");
    setPromoCompetitorFilter("all");
    setReviewLimit(REVIEW_PAGE_SIZE);
    setShowAllNews(false);

    const next = new URLSearchParams(searchParams.toString());
    next.set("bagian", "insight-pasar");
    next.set("lihat", normalizedSubTab);
    next.set("outlet", key);
    if (isCustomRange) {
      next.set("startDate", startDate);
      next.set("endDate", endDate);
    }
    router.replace(`/marketing?${next.toString()}`, { scroll: false });
  };

  const otaProviders = useMemo(
    () => data?.otaDirectory?.reviewProviders ?? data?.otaDirectory?.providers,
    [data?.otaDirectory],
  );

  const guestOutlets = useMemo(
    () => (selectedOutlet === "all" ? outlets : activeOutlet ? [activeOutlet] : []),
    [selectedOutlet, outlets, activeOutlet],
  );
  const periodReviewsRaw = useMemo(
    () =>
      selectedOutlet === "all"
        ? outlets.flatMap((o) => o.reviews.map((r) => ({ ...r, outletName: o.name })))
        : activeOutlet?.reviews ?? [],
    [outlets, activeOutlet, selectedOutlet],
  );
  const allTimeReviewsRaw = useMemo(() => {
    if (selectedOutlet !== "all") return activeOutlet?.allTimeReviews ?? [];
    const seen = new Set<string>();
    const combined: Array<SnOutletInfo["reviews"][number] & { outletName?: string }> = [];
    for (const o of outlets) {
      for (const r of o.allTimeReviews ?? []) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        combined.push({ ...r, outletName: o.name });
      }
    }
    return combined.sort((a, b) => Date.parse(b.reviewDate) - Date.parse(a.reviewDate));
  }, [outlets, activeOutlet, selectedOutlet]);

  const periodTotalCount = useMemo(
    () => guestOutlets.reduce((n, o) => n + o.sentimentDistribution.total, 0),
    [guestOutlets],
  );
  const usingAllTimeReviews =
    reviewScopeOverride === "all-time" ||
    (reviewScopeOverride === "auto" && periodTotalCount === 0 && allTimeReviewsRaw.length > 0);

  const activeChannelBreakdown = useMemo(() => {
    if (!activeOutlet) return undefined;
    return usingAllTimeReviews && activeOutlet.allTimeChannelBreakdown
      ? activeOutlet.allTimeChannelBreakdown
      : activeOutlet.channelBreakdown;
  }, [activeOutlet, usingAllTimeReviews]);

  const activeTopAspects = useMemo(() => {
    if (!activeOutlet) return undefined;
    return usingAllTimeReviews && activeOutlet.allTimeTopAspects
      ? activeOutlet.allTimeTopAspects
      : activeOutlet.topAspects;
  }, [activeOutlet, usingAllTimeReviews]);

  const guestSummary = useMemo(() => {
    const distOf = (o: SnOutletInfo) =>
      usingAllTimeReviews && o.allTimeSentimentDistribution ? o.allTimeSentimentDistribution : o.sentimentDistribution;
    const positive = guestOutlets.reduce((n, o) => n + distOf(o).positive, 0);
    const total = guestOutlets.reduce((n, o) => n + distOf(o).total, 0);
    const negative = guestOutlets.reduce((n, o) => n + distOf(o).negative, 0);
    const neutral = guestOutlets.reduce((n, o) => n + distOf(o).neutral, 0);
    const hasAllTime = guestOutlets.some((o) => typeof o.allTimeGuestReviewCount === "number");
    const allTimeTotal = hasAllTime
      ? guestOutlets.reduce((n, o) => n + (o.allTimeGuestReviewCount ?? o.sentimentDistribution.total), 0)
      : null;
    const verdict = sentimentVerdict(positive, total, negative);
    const single = guestOutlets.length === 1 ? guestOutlets[0] : null;
    const { praised, complaints } = aspectHighlights(activeTopAspects, total);
    const denom = total || 1;
    return {
      positive,
      neutral,
      negative,
      total,
      periodTotal: periodTotalCount,
      allTimeTotal,
      posPct: Math.round((positive / denom) * 100),
      neuPct: Math.round((neutral / denom) * 100),
      negPct: Math.round((negative / denom) * 100),
      verdict,
      single,
      praised,
      complaints,
    };
  }, [guestOutlets, usingAllTimeReviews, activeTopAspects, periodTotalCount]);

  const visibleReviews = useMemo(() => {
    const raw = usingAllTimeReviews ? allTimeReviewsRaw : periodReviewsRaw;
    return filterGuestReviews(raw, {
      selectedAspect,
      sentimentFilter,
      channelFilter,
      otaProviders,
    });
  }, [usingAllTimeReviews, allTimeReviewsRaw, periodReviewsRaw, selectedAspect, channelFilter, sentimentFilter, otaProviders]);

  const reviewTally = useMemo(
    () => ({
      positive: visibleReviews.filter((r) => r.sentiment === "positive").length,
      negative: visibleReviews.filter((r) => r.sentiment === "negative").length,
      neutral: visibleReviews.filter((r) => r.sentiment === "neutral").length,
    }),
    [visibleReviews],
  );

  const otaSourcePreview = useMemo(() => {
    if (!activeOutlet) return "Ulasan dari portal pemesanan daring";
    const reviewOtas = [
      ...new Set(activeOutlet.reviews.filter((r) => channelFromSource(r.source, otaProviders) === "ota").map((r) => r.source)),
    ];
    const hotelReviewOtas = selectedOutlet === "resort" ? (data?.otaDirectory?.reviewSourcesByHotel?.sanghyang ?? []) : [];
    const listed = reviewOtas.length > 0 ? reviewOtas : hotelReviewOtas;
    if (listed.length === 0) return "Ulasan dari portal pemesanan daring";
    const preview = listed.slice(0, 3).join(", ");
    return listed.length > 3 ? `${preview} +${listed.length - 3} OTA` : preview;
  }, [activeOutlet, otaProviders, selectedOutlet, data?.otaDirectory]);

  const outletComparisons = useMemo(() => {
    const all = data?.comparisons ?? [];
    if (selectedOutlet === "all") return all;
    return all.filter((c) => c.outlet === selectedOutlet);
  }, [data?.comparisons, selectedOutlet]);

  const activeComparisons = useMemo(() => {
    if (selectedCompetitorId === "all-competitors" || selectedOutlet === "all") return outletComparisons;
    return outletComparisons.filter((c) => c.id === selectedCompetitorId);
  }, [outletComparisons, selectedCompetitorId, selectedOutlet]);

  const comparisonGroups = useMemo(() => {
    if (selectedOutlet !== "all") {
      return [{ key: selectedOutlet, label: null as string | null, items: activeComparisons }];
    }
    return OUTLET_TABS.filter((t) => t.key !== "all")
      .map((t) => ({ key: t.key, label: t.label, items: activeComparisons.filter((c) => c.outlet === t.key) }))
      .filter((g) => g.items.length > 0);
  }, [selectedOutlet, activeComparisons]);

  const ownEvidence = selectedOutlet !== "all" ? data?.ownEvidence?.[selectedOutlet] ?? null : null;

  const roadKmByCompName = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of data?.compsetAudit?.[selectedOutlet]?.used ?? []) {
      if (typeof r.roadKm === "number" && Number.isFinite(r.roadKm)) {
        map.set(r.name, r.roadKm);
      }
    }
    return map;
  }, [data?.compsetAudit, selectedOutlet]);

  const ownPromos = useMemo(() => {
    const raw = (data?.ownPromos ?? [])
      .filter((p) => ownPromoMatchesOutletKey(p, selectedOutlet))
      .map((p) => ({ ...p, isOwn: true }));
    return {
      promos: raw.filter((p) => !isPromoEvent(p)),
      events: raw.filter((p) => isPromoEvent(p)),
    };
  }, [data?.ownPromos, selectedOutlet]);

  const rivalPromos = useMemo(() => {
    const raw = (data?.competitorSocialRadar ?? []).filter(
      (p) => !p.isOwn && promoMatchesOutletKey(p, selectedOutlet),
    );
    const ordered = (items: typeof raw) => groupPromosByCompetitor(items).flatMap((g) => g.promos);
    return {
      promos: ordered(raw.filter((p) => !isPromoEvent(p))),
      events: ordered(raw.filter((p) => isPromoEvent(p))),
    };
  }, [data?.competitorSocialRadar, selectedOutlet]);

  const ownPromosByKind = useMemo<SnRadarPromo[]>(() => {
    const items: SnRadarPromo[] = [];
    if (promoKindFilter !== "event") items.push(...ownPromos.promos);
    if (promoKindFilter !== "promo") items.push(...ownPromos.events);
    return items;
  }, [ownPromos, promoKindFilter]);

  const rivalPromosByKind = useMemo<SnRadarPromo[]>(() => {
    const items: SnRadarPromo[] = [];
    if (promoKindFilter !== "event") items.push(...rivalPromos.promos);
    if (promoKindFilter !== "promo") items.push(...rivalPromos.events);
    return items;
  }, [rivalPromos, promoKindFilter]);

  const rivalPromoCompetitors = useMemo(() => {
    const counts = new Map<string, { filtered: number; total: number }>();
    for (const p of [...rivalPromos.promos, ...rivalPromos.events]) {
      const name = p.competitorName?.trim();
      if (!name) continue;
      const entry = counts.get(name) ?? { filtered: 0, total: 0 };
      entry.total += 1;
      counts.set(name, entry);
    }
    for (const p of rivalPromosByKind) {
      const name = p.competitorName?.trim();
      if (!name) continue;
      const entry = counts.get(name) ?? { filtered: 0, total: 0 };
      entry.filtered += 1;
      counts.set(name, entry);
    }
    return [...counts.entries()]
      .map(([name, c]) => ({ name, count: c.filtered, totalCount: c.total }))
      .sort((a, b) => b.count - a.count || b.totalCount - a.totalCount || a.name.localeCompare(b.name, "id"));
  }, [rivalPromos, rivalPromosByKind]);

  const activePromoSelection =
    promoCompetitorFilter === "all" || promoCompetitorFilter === "own"
      ? promoCompetitorFilter
      : rivalPromoCompetitors.some((c) => c.name === promoCompetitorFilter)
        ? promoCompetitorFilter
        : "all";

  const isPromoCompareMode = activePromoSelection !== "all" && activePromoSelection !== "own";
  const compareCompetitorName = isPromoCompareMode ? activePromoSelection : null;

  const ownPromoTotal = ownPromos.promos.length + ownPromos.events.length;
  const rivalPromoTotal = rivalPromos.promos.length + rivalPromos.events.length;

  const filteredPromoFeed = useMemo<SnRadarPromo[]>(() => {
    if (activePromoSelection === "own") return ownPromosByKind;
    return [...ownPromosByKind, ...rivalPromosByKind];
  }, [activePromoSelection, ownPromosByKind, rivalPromosByKind]);

  const compareRivalItems = useMemo<SnRadarPromo[]>(() => {
    if (!compareCompetitorName) return [];
    return rivalPromosByKind.filter((p) => p.competitorName === compareCompetitorName);
  }, [rivalPromosByKind, compareCompetitorName]);

  const outletNews = useMemo(() => {
    const list = data?.news ?? [];
    if (selectedOutlet === "all") return list;
    return list.filter((n) => n.outlets.includes(selectedOutlet));
  }, [data?.news, selectedOutlet]);

  const visibleNews = showAllNews ? outletNews : outletNews.slice(0, NEWS_FIRST_PAGE);

  const handleDownloadPdf = async () => {
    if (!data) return;
    setExportingPdf(true);
    setActionMsg(null);
    try {
      const res = await fetch("/api/market-intelligence/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outlet: selectedOutlet,
          period: isCustomRange ? "custom" : "30d",
          from: isCustomRange ? startDate : undefined,
          to: isCustomRange ? endDate : undefined,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw marketingApiErrorFromResponse(res.status, body?.error);
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = parseFileName(res.headers.get("Content-Disposition"), `Laporan Insight Pasar: ${selectedOutletLabel}.pdf`);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setActionMsg(formatMarketingClientError(err, (detail) => `Gagal membuat PDF: ${detail}`));
    } finally {
      setExportingPdf(false);
    }
  };

  const activeMatrix = data?.competitorMatrix?.[selectedOutlet];
  const allMatrices: SnOutletMatrix[] =
    selectedOutlet === "all"
      ? OUTLET_KEYS.map((k) => data?.competitorMatrix?.[k]).filter((m): m is SnOutletMatrix => Boolean(m))
      : activeMatrix
        ? [activeMatrix]
        : [];

  if (mainView === "methodology" && data?.outletMarketShare) {
    return (
      <SnMethodologyView
        onBack={() => setMainView("insight")}
        marketShare={data.outletMarketShare}
        marketSize={data.marketSize}
        audit={data.compsetAudit}
      />
    );
  }

  const lastSyncText = data?.syncStatus?.lastSyncAt
    ? `${new Date(data.syncStatus.lastSyncAt).toLocaleString("id-ID", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Jakarta",
      })} WIB`
    : "Belum ada catatan";

  const totalReviewsText = data?.syncStatus
    ? `${data.syncStatus.totalReviews.toLocaleString("id-ID")} ulasan tercatat (${data.syncStatus.verifiedReviews.toLocaleString("id-ID")} bersumber)`
    : null;

  const headerRating =
    selectedOutlet === "all" ? data?.sanghyang?.rating ?? null : activeOutlet?.rating ?? null;
  const headerReviewCount =
    selectedOutlet === "all" ? data?.sanghyang?.reviewCount ?? null : activeOutlet?.reviewCount ?? null;
  const headerRatingCaption =
    headerReviewCount !== null ? `${headerReviewCount.toLocaleString("id-ID")} ulasan Google` : null;

  const headerVerdict: SnEntityHeaderVerdict | null = data
    ? {
        label: guestSummary.verdict.label,
        detail: guestSummary.verdict.pct !== null ? `${guestSummary.verdict.pct}% memuji` : undefined,
        tone: guestSummary.verdict.tone,
      }
    : null;

  const headerMetrics: SnEntityHeaderMetric[] = [
    { label: "Ulasan", value: data ? guestSummary.total.toLocaleString("id-ID") : "-" },
    { label: "Kompetitor", value: data ? outletComparisons.length.toLocaleString("id-ID") : "-" },
    {
      label: "Promo",
      value: data ? `${ownPromoTotal} / ${rivalPromoTotal}` : "-",
      hint: "Sanghyang / Kompetitor",
    },
    { label: "Berita", value: data ? outletNews.length.toLocaleString("id-ID") : "-" },
  ];

  const unifiedTabItems = buildUnifiedMarketingTabs({
    outlet: selectedOutlet,
    isCustomRange,
    startDate,
    endDate,
    allowRestrictedTabs,
  });
  const activeUnifiedTabKey = activeUnifiedMarketingTabKey("insight-pasar", normalizedSubTab);

  const periodDisplay =
    data?.range?.from && data?.range?.to
      ? `${fmtDateShort(data.range.from)} – ${fmtDateShort(data.range.to)}`
      : `${fmtDateShort(startDate)} – ${fmtDateShort(endDate)}`;

  const extActive =
    !readOnly &&
    (extSync.state?.status === "running" ||
      extSync.savingBatch ||
      extSync.state?.status === "needs_human_action");
  const showSyncPanel = syncPanelOpen || extActive;
  const cleanExecutiveSummary = data?.executiveSummary
    ? sanitizePublicText(data.executiveSummary).replace(/\u2014/g, "-").trim()
    : "";

  const headerActions = (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={() => setSyncPanelOpen((open) => !open)}
        aria-expanded={showSyncPanel}
        className={cn(
          "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors",
          showSyncPanel
            ? "border-navy-900 bg-navy-900 text-white"
            : "border-cream-300 bg-white text-navy-800 hover:border-navy-600",
        )}
      >
        {readOnly ? (
          <Info className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <RefreshCw className={cn("h-3.5 w-3.5", extActive && "animate-spin")} aria-hidden />
        )}
        <span>{readOnly ? "Status Data" : "Status & Sinkronisasi"}</span>
        {showSyncPanel ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
      </button>
      <button
        type="button"
        onClick={() => setMainView("methodology")}
        disabled={!data?.outletMarketShare}
        className="skeuo-pill-light inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
      >
        <ShieldCheck className="h-3.5 w-3.5 text-navy-700" aria-hidden />
        <span>Metodologi</span>
      </button>
      <button
        type="button"
        onClick={() => void handleDownloadPdf()}
        disabled={exportingPdf || !data}
        className="skeuo-pill-light inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
      >
        {exportingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileDown className="h-3.5 w-3.5" aria-hidden />}
        <span>{exportingPdf ? "Membuat..." : "Unduh PDF"}</span>
      </button>
      {!readOnly && <SnUpdateAllButton onFinished={reloadData} />}
    </div>
  );

  return (
    <div className="min-w-0 w-full">
      {!readOnly && <SocialExtensionSyncBridge onSynced={reloadData} onChange={setLiveExtSync} />}
      {/* Tata letak 1 kolom lebar penuh seragam dengan Media Sosial, Iklan, dan Strategy (pemilik, 16 Des 2026). */}
      <SkeuoCard className="min-w-0 space-y-5 p-4 sm:p-5">
        <SnEntityHeader
          selectedOutlet={selectedOutlet}
          sectionLabel="Insight Pasar"
          title={selectedOutletLabel}
          periodLabel={null}
          rating={headerRating}
          ratingCaption={headerRatingCaption}
          verdict={headerVerdict}
          metrics={headerMetrics}
          outlets={outlets}
          summary={data}
          onSelectOutlet={handleSelectOutlet}
          actionsSlot={headerActions}
          tabsSlot={
            <SnUnderlineTabs
              items={unifiedTabItems}
              activeKey={activeUnifiedTabKey}
              ariaLabel="Navigasi Marketing"
            />
          }
        />

        {actionMsg && (
          <p role="status" className="rounded-xl border border-cream-300 bg-cream-100 px-3.5 py-2.5 text-xs font-medium text-navy-800">
            {sanitizePublicText(actionMsg).replace(/\u2014/g, "-")}
          </p>
        )}

        {showSyncPanel && (
          <section
            aria-label={readOnly ? "Status data pasar" : "Status data dan sinkronisasi ekstensi"}
            className="min-w-0 space-y-3 rounded-2xl border border-cream-300 bg-cream-50/70 p-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cream-200 pb-2.5">
              <div className="space-y-0.5 text-navy-700">
                <p>
                  Diperbarui: <strong className="font-semibold text-navy-900">{lastSyncText}</strong>
                </p>
                {totalReviewsText && <p className="text-[11px] text-navy-600">{totalReviewsText}</p>}
              </div>
              {!extActive && (
                <button
                  type="button"
                  onClick={() => setSyncPanelOpen(false)}
                  className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-white px-2.5 py-1 text-xs font-semibold text-navy-700 hover:border-navy-600 hover:text-navy-900"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                  <span>Tutup</span>
                </button>
              )}
            </div>

            <SnLastUpdateDetails />

            {!readOnly && (
              <SnExtensionPanel
                sync={extSync}
                compact
                outletKey={selectedOutlet}
                outletLabel={selectedOutletLabel}
              />
            )}
          </section>
        )}

        {error && (
          <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-800">
            {error}
          </div>
        )}

        {loading && !data && (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-navy-600">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Memuat data Insight Pasar…
          </div>
        )}

        {data && (
          <div className="min-w-0">
            {/* SUB-TAB 1: RINGKASAN TERKURASI */}
            {normalizedSubTab === "ringkasan" && (
              <div className="min-w-0 space-y-5">
                {cleanExecutiveSummary && (
                  <section className="rounded-2xl border border-cream-200 bg-cream-50/70 px-4 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-navy-900">Ringkasan Eksekutif</h3>
                      <button
                        type="button"
                        onClick={() => setSummaryOpen((open) => !open)}
                        aria-expanded={summaryOpen}
                        className="inline-flex items-center gap-1 font-semibold text-navy-800 hover:underline"
                      >
                        <span>{summaryOpen ? "Tutup" : "Buka"}</span>
                        {summaryOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                      </button>
                    </div>
                    <p className={cn("mt-1.5 leading-relaxed text-navy-700", !summaryOpen && "line-clamp-2")}>
                      {cleanExecutiveSummary}
                    </p>
                  </section>
                )}

                <SnInsightOverview
                  summary={data}
                  selectedOutlet={selectedOutlet}
                  selectedOutletLabel={selectedOutletLabel}
                  startDate={startDate}
                  endDate={endDate}
                  onSelectTab={handleSelectSubTab}
                  tabHref={insightSubTabHref}
                  allowBeritaTab={allowRestrictedTabs}
                  socialCompareInitialData={socialCompareInitialData}
                  reloadTick={reloadTick}
                  className="pt-0"
                />
              </div>
            )}

            {/* SUB-TAB 2: KATA TAMU */}
            {normalizedSubTab === "kata-tamu" && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-lg font-semibold text-navy-900">Apa kata tamu ({selectedOutletLabel})</h3>
                  <p className="mt-0.5 text-xs text-navy-600">
                    Pendapat tamu menunjukkan kekuatan layanan yang perlu dijaga dan keluhan yang harus ditangani.
                  </p>
                </div>

                {usingAllTimeReviews && (
                  <div className="rounded-xl border border-cream-300 bg-cream-50 px-3.5 py-2.5 text-xs text-navy-800">
                    {guestSummary.periodTotal === 0
                      ? `Belum ada ulasan baru pada periode ${periodDisplay}. Menampilkan ${allTimeReviewsRaw.length.toLocaleString("id-ID")} ulasan tersimpan terakhir dari seluruh waktu agar pendapat tamu tetap terbaca.`
                      : `Menampilkan ${allTimeReviewsRaw.length.toLocaleString("id-ID")} ulasan tersimpan dari seluruh waktu (di luar batas periode ${periodDisplay}).`}
                  </div>
                )}

                {/* Dipuji vs Dikeluhkan (datar bertepi aksen) */}
                {guestSummary.single && (
                  <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
                    <div className="border-l-2 border-emerald-700 pl-3">
                      <p className="font-bold text-emerald-900">Yang paling dipuji</p>
                      {guestSummary.praised.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-navy-800">
                          {guestSummary.praised.map((a) => (
                            <li key={a}>{a}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-navy-600">Belum cukup ulasan untuk disimpulkan.</p>
                      )}
                    </div>
                    <div className="border-l-2 border-ember-500 pl-3">
                      <p className="font-bold text-ember-700">Yang paling dikeluhkan</p>
                      {guestSummary.complaints.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-navy-800">
                          {guestSummary.complaints.map((a) => (
                            <li key={a}>{a}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-navy-600">
                          {guestSummary.total >= MIN_REVIEWS_FOR_VERDICT
                            ? "Belum ada keluhan yang sering muncul."
                            : "Belum cukup ulasan untuk disimpulkan."}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Kanal ulasan datar Google Maps & OTA */}
                {activeChannelBreakdown && (
                  <div className="grid grid-cols-1 gap-3 border-t border-cream-200 pt-4 text-xs sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 border-b border-cream-200 pb-2.5 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-4">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 font-semibold text-navy-900">
                          <MapPin className="h-3.5 w-3.5 text-navy-700" aria-hidden /> Google Maps
                        </p>
                        <p className="mt-0.5 text-[11px] text-navy-500">Ulasan publik wisatawan dan keluarga</p>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <p className="text-base font-bold text-navy-900">
                          {activeChannelBreakdown.google.rating ?? "-"}/5
                        </p>
                        <p className="text-[11px] text-navy-600">{activeChannelBreakdown.google.count} ulasan</p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-3 sm:pl-1">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 font-semibold text-navy-900">
                          <Building2 className="h-3.5 w-3.5 text-navy-700" aria-hidden /> OTA
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-navy-500">{otaSourcePreview}</p>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <p className="text-base font-bold text-navy-900">
                          {activeChannelBreakdown.ota.rating ?? "-"}/5
                        </p>
                        <p className="text-[11px] text-navy-600">{activeChannelBreakdown.ota.count} ulasan</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Topik #aspek ringkas */}
                {activeTopAspects && activeTopAspects.length > 0 && (
                  <div className="space-y-2 border-t border-cream-200 pt-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-navy-800">Topik yang sering dibahas tamu:</span>
                      {selectedAspect && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedAspect(null);
                            setReviewLimit(REVIEW_PAGE_SIZE);
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-ember-600 hover:underline"
                        >
                          <X className="h-3 w-3" aria-hidden /> Hapus filter (#{selectedAspect})
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeTopAspects.map((a) => (
                        <button
                          key={a.aspect}
                          type="button"
                          onClick={() => {
                            setSelectedAspect(selectedAspect === a.aspect ? null : a.aspect);
                            setReviewLimit(REVIEW_PAGE_SIZE);
                          }}
                          className={outlinePillClass(selectedAspect === a.aspect)}
                        >
                          #{a.aspect} ({a.count})
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 1 baris filter pil outline tipis (Sentimen + Cakupan + Kanal) */}
                <div className="space-y-2 border-t border-cream-200 pt-4">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap">
                      {(
                        [
                          ["all", `Semua (${visibleReviews.length})`],
                          ["positive", "Pujian"],
                          ["negative", "Perlu Atensi"],
                          ["neutral", "Netral"],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          aria-pressed={sentimentFilter === k}
                          onClick={() => {
                            setSentimentFilter(k);
                            setReviewLimit(REVIEW_PAGE_SIZE);
                          }}
                          className={outlinePillClass(sentimentFilter === k)}
                        >
                          {lbl}
                        </button>
                      ))}

                      {allTimeReviewsRaw.length > 0 && (
                        <>
                          <span className="mx-1 h-4 w-px shrink-0 bg-cream-300" aria-hidden />
                          <button
                            type="button"
                            aria-pressed={!usingAllTimeReviews}
                            onClick={() => {
                              setReviewScopeOverride("period");
                              setSelectedAspect(null);
                              setReviewLimit(REVIEW_PAGE_SIZE);
                            }}
                            className={outlinePillClass(!usingAllTimeReviews)}
                          >
                            Periode terpilih ({guestSummary.periodTotal})
                          </button>
                          <button
                            type="button"
                            aria-pressed={usingAllTimeReviews}
                            onClick={() => {
                              setReviewScopeOverride("all-time");
                              setSelectedAspect(null);
                              setReviewLimit(REVIEW_PAGE_SIZE);
                            }}
                            className={outlinePillClass(usingAllTimeReviews)}
                          >
                            Semua tersimpan ({guestSummary.allTimeTotal ?? allTimeReviewsRaw.length})
                          </button>
                        </>
                      )}
                    </div>

                    <select
                      aria-label="Saring kanal ulasan"
                      value={channelFilter}
                      onChange={(e) => {
                        setChannelFilter(e.target.value as "all" | "google" | "ota");
                        setReviewLimit(REVIEW_PAGE_SIZE);
                      }}
                      className="rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-semibold text-navy-800"
                    >
                      <option value="all">Semua Kanal</option>
                      <option value="google">Google Maps</option>
                      <option value="ota">OTA</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-navy-600">
                    <span className="font-semibold text-emerald-800">{reviewTally.positive} pujian</span>
                    <span aria-hidden>·</span>
                    <span className="font-semibold text-ember-600">{reviewTally.negative} kritik</span>
                    <span aria-hidden>·</span>
                    <span>{reviewTally.neutral} netral</span>
                  </div>
                </div>

                {visibleReviews.length === 0 ? (
                  <p className="rounded-xl bg-cream-100 p-6 text-center text-sm text-navy-600">
                    Tidak ada ulasan pada periode dan saringan yang dipilih.
                  </p>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {visibleReviews.slice(0, reviewLimit).map((rev) => {
                        const isNeg = rev.sentiment === "negative";
                        const isPos = rev.sentiment === "positive";
                        const via = readViaLabel(rev.sourceUrl);
                        const safeRevUrl = safeHttpsUrl(rev.sourceUrl);
                        return (
                          <article
                            key={rev.id}
                            className={cn(
                              "rounded-2xl border bg-white p-4",
                              isNeg
                                ? "border-cream-300 border-l-[3px] border-l-ember-500"
                                : isPos
                                  ? "border-cream-300 border-l-[3px] border-l-emerald-700"
                                  : "border-cream-300",
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-navy-900">{rev.source}</span>
                                <span className="text-navy-500">
                                  · {fmtDateShort(rev.reviewDate)}
                                  {via ? ` · ${via}` : ""}
                                  {rev.outletName && selectedOutlet === "all" ? ` · ${rev.outletName}` : ""}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                                    isPos
                                      ? "bg-emerald-50 text-emerald-800"
                                      : isNeg
                                        ? "bg-ember-50 text-ember-600"
                                        : "bg-cream-200 text-navy-700",
                                  )}
                                >
                                  {isNeg && <AlertTriangle className="h-3 w-3" aria-hidden />}
                                  {isPos && <ThumbsUp className="h-3 w-3" aria-hidden />}
                                  {rev.rating > 0 ? `${rev.rating}/5 · ` : ""}
                                  {isPos ? "Pujian" : isNeg ? "Perlu Atensi" : "Netral"}
                                </span>
                              </div>
                            </div>
                            <p className="mt-2 text-sm leading-relaxed text-navy-900">{rev.text}</p>
                            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-cream-200 pt-2 text-xs text-navy-500">
                              <div className="flex flex-wrap gap-1">
                                {rev.themes.slice(0, 4).map((t) => (
                                  <span key={t} className="rounded bg-cream-100 px-1.5 py-0.5 text-[10px] text-navy-700">
                                    #{t}
                                  </span>
                                ))}
                              </div>
                              {safeRevUrl && (
                                <a
                                  href={safeRevUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-navy-800 underline"
                                >
                                  Sumber Asli <ExternalLink className="h-3 w-3" aria-hidden />
                                </a>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>

                    {visibleReviews.length > reviewLimit && (
                      <button
                        type="button"
                        onClick={() => setReviewLimit((n) => n + REVIEW_PAGE_SIZE)}
                        className="skeuo-pill-light w-full rounded-full py-2.5 text-xs font-semibold"
                      >
                        Tampilkan {Math.min(REVIEW_PAGE_SIZE, visibleReviews.length - reviewLimit)} ulasan lagi ({reviewLimit} dari{" "}
                        {visibleReviews.length})
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 3: KOMPETITOR */}
            {allowRestrictedTabs && normalizedSubTab === "kompetitor" && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-lg font-semibold text-navy-900">
                    Siapa kompetitor kita ({outletComparisons.length} kompetitor aktif)
                  </h3>
                  <p className="mt-0.5 text-xs text-navy-600">
                    Perbandingan fasilitas fisik, karakter visual, keunggulan, celah, dan peluang dalam jarak tempuh paling jauh 25 km.
                  </p>
                </div>

                {selectedOutlet !== "all" && outletComparisons.length > 0 && (
                  <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-cream-200 pb-3 text-xs whitespace-nowrap">
                    <span className="mr-1 shrink-0 font-semibold text-navy-600">Lawan Tanding:</span>
                    <button
                      type="button"
                      aria-pressed={selectedCompetitorId === "all-competitors"}
                      onClick={() => setSelectedCompetitorId("all-competitors")}
                      className={outlinePillClass(selectedCompetitorId === "all-competitors")}
                    >
                      Semua ({outletComparisons.length})
                    </button>
                    {outletComparisons.map((c) => {
                      const displayName = c.name ?? c.competitorName;
                      const km = c.specs?.roadKm ?? roadKmByCompName.get(displayName) ?? null;
                      const isActive = selectedCompetitorId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => setSelectedCompetitorId(c.id)}
                          className={outlinePillClass(isActive)}
                        >
                          {displayName}
                          {km != null && Number.isFinite(km) ? (
                            <span className={cn("font-normal", isActive ? "text-cream-200" : "text-navy-500")}>
                              {" "}· {km.toLocaleString("id-ID")} km
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )}

                {ownEvidence && selectedOutlet !== "all" && (
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-navy-500">
                      Profil Unit Bisnis Sanghyang
                    </p>
                    <SnComparisonCard comp={ownEvidence} />
                  </div>
                )}

                {activeComparisons.length === 0 ? (
                  <p className="rounded-xl bg-cream-100 p-6 text-center text-sm text-navy-600">
                    Belum ada profil kompetitor untuk unit bisnis ini.
                  </p>
                ) : (
                  <div className="space-y-5">
                    {comparisonGroups.map((group) => (
                      <div key={group.key} className="space-y-2.5">
                        {group.label && (
                          <h4 className="border-b border-cream-200 pb-1 text-sm font-bold text-navy-900">
                            {group.label} ({group.items.length})
                          </h4>
                        )}
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {group.items.map((c) => {
                            const ratingInfo = data.competitorRatings?.find((r) => r.name === (c.name ?? c.competitorName));
                            return <SnComparisonCard key={c.id} comp={c} ratingInfo={ratingInfo} />;
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 4: HARGA */}
            {normalizedSubTab === "harga" && (
              <div className="space-y-6">
                {allMatrices.length === 0 ? (
                  <p className="text-sm text-navy-600">
                    Matriks harga belum tersedia untuk unit bisnis ini.
                  </p>
                ) : (
                  <div className="space-y-6">
                    {allMatrices.map((mat) =>
                      mat.kind === "resort" ? (
                        <SnResortMatrixSection key={mat.outletKey} matrix={mat} />
                      ) : (
                        <SnFnbMatrixSection key={mat.outletKey} matrix={mat} />
                      ),
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 5: PROMO & EVENT (daftar terpadu + auto-bandingkan saat pilih kompetitor) */}
            {normalizedSubTab === "promo" && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-lg font-semibold text-navy-900">Promo &amp; Event ({selectedOutletLabel})</h3>
                  <p className="mt-0.5 text-xs text-navy-600">
                    Penawaran harga, paket, dan acara bertanggal Sanghyang maupun kompetitor aktif. Sumber Sanghyang:{" "}
                    {ownPromoSourceSummary([...ownPromos.promos, ...ownPromos.events])}.
                  </p>
                </div>

                {/* Satu baris kontrol ringkas: filter jenis di kiri, dropdown pembanding kompetitor di kanan */}
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-cream-200 pb-3">
                  <div
                    role="group"
                    aria-label="Saring jenis promo dan event"
                    className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap"
                  >
                    {(
                      [
                        ["all", "Semua"],
                        ["promo", "Promo"],
                        ["event", "Event"],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={promoKindFilter === k}
                        onClick={() => setPromoKindFilter(k)}
                        className={cn(outlinePillClass(promoKindFilter === k), "min-h-[34px] px-3.5 py-1.5")}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
                    <select
                      aria-label="Pilih kompetitor promo"
                      value={activePromoSelection}
                      onChange={(e) => setPromoCompetitorFilter(e.target.value)}
                      className={cn(
                        "min-h-[34px] w-full min-w-0 max-w-full rounded-full border bg-white px-3 py-1.5 text-xs font-semibold transition-colors focus:border-navy-600 focus:outline-none focus:ring-2 focus:ring-navy-100 sm:w-auto sm:max-w-[340px]",
                        isPromoCompareMode ? "border-navy-700 text-navy-900" : "border-cream-300 text-navy-800",
                      )}
                    >
                      <option value="all">
                        {rivalPromoCompetitors.length > 0
                          ? "Semua promo & event (Sanghyang & kompetitor)"
                          : "Semua promo & event"}
                      </option>
                      <option value="own">Hanya Sanghyang ({ownPromosByKind.length})</option>
                      {rivalPromoCompetitors.length > 0 ? (
                        rivalPromoCompetitors.map((comp) => (
                          <option key={comp.name} value={comp.name}>
                            Bandingkan vs {comp.name} ({comp.count})
                          </option>
                        ))
                      ) : (
                        <option value="" disabled>
                          Belum ada promo kompetitor di outlet ini
                        </option>
                      )}
                    </select>

                    {isPromoCompareMode && (
                      <button
                        type="button"
                        onClick={() => setPromoCompetitorFilter("all")}
                        className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border border-cream-300 bg-cream-50 px-3 py-1.5 text-xs font-semibold text-navy-800 transition-colors hover:border-navy-600 hover:bg-white hover:text-navy-900 focus:outline-none focus:ring-2 focus:ring-navy-100"
                      >
                        <X className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>Kembali ke semua</span>
                      </button>
                    )}
                  </div>
                </div>

                {isPromoCompareMode && compareCompetitorName ? (
                  <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
                    <section className="min-w-0 space-y-3 rounded-2xl border border-cream-300 bg-cream-50/50 p-3.5">
                      <div className="flex items-center justify-between gap-2 border-b border-cream-200 pb-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="inline-flex shrink-0 items-center rounded-full border border-navy-900/15 bg-lemon px-2 py-0.5 text-[10px] font-bold text-navy-900">
                            Sanghyang
                          </span>
                          <h4 className="truncate text-sm font-semibold text-navy-900" title={selectedOutletLabel}>
                            {selectedOutletLabel}
                          </h4>
                        </div>
                        <span className="shrink-0 text-xs font-semibold text-navy-600 tabular-nums">
                          {ownPromosByKind.length.toLocaleString("id-ID")} item
                        </span>
                      </div>
                      <SnPromoFeedList
                        items={ownPromosByKind}
                        showDescription
                        compact
                        emptyMessage={
                          promoKindFilter === "event"
                            ? "Belum ada event Sanghyang pada periode ini."
                            : promoKindFilter === "promo"
                              ? "Belum ada promo Sanghyang pada periode ini."
                              : "Belum ada promo atau event Sanghyang pada periode ini."
                        }
                      />
                    </section>

                    <section className="min-w-0 space-y-3 rounded-2xl border border-cream-300 bg-cream-50/50 p-3.5">
                      <div className="flex items-center justify-between gap-2 border-b border-cream-200 pb-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="inline-flex shrink-0 items-center rounded-full bg-cream-200 px-2 py-0.5 text-[10px] font-bold text-navy-700">
                            Kompetitor
                          </span>
                          <h4 className="truncate text-sm font-semibold text-navy-900" title={compareCompetitorName}>
                            {compareCompetitorName}
                          </h4>
                        </div>
                        <span className="shrink-0 text-xs font-semibold text-navy-600 tabular-nums">
                          {compareRivalItems.length.toLocaleString("id-ID")} item
                        </span>
                      </div>
                      <SnPromoFeedList
                        items={compareRivalItems}
                        showDescription
                        compact
                        emptyMessage={
                          promoKindFilter === "event"
                            ? `Belum ada event dari ${compareCompetitorName} pada periode ini.`
                            : promoKindFilter === "promo"
                              ? `Belum ada promo dari ${compareCompetitorName} pada periode ini.`
                              : `Belum ada promo atau event dari ${compareCompetitorName} pada periode ini.`
                        }
                      />
                    </section>
                  </div>
                ) : (
                  <SnPromoFeedList
                    items={filteredPromoFeed}
                    showDescription
                    emptyMessage={
                      activePromoSelection === "own"
                        ? "Belum ada promo atau event Sanghyang pada periode dan saringan ini."
                        : "Belum ada promo atau event pada periode dan saringan ini."
                    }
                  />
                )}
              </div>
            )}

            {/* SUB-TAB 6: BERITA TERBARU */}
            {allowRestrictedTabs && normalizedSubTab === "berita" && (
              <section className="space-y-3">
                <div>
                  <h3 className="flex items-center gap-2 text-lg font-semibold text-navy-900">
                    <Newspaper className="h-4 w-4 text-navy-800" aria-hidden />
                    Berita Terbaru ({selectedOutletLabel})
                  </h3>
                  <p className="mt-0.5 text-xs text-navy-600">
                    {outletNews.length} berita{" "}
                    {data?.range?.label ? `periode ${data.range.label}` : "di periode terpilih"}. Lokasinya dalam radius 25 km dari
                    Sanghyang, dan acara hanya yang berlangsung di periode ini atau paling lambat sebulan sesudahnya.
                  </p>
                </div>

                {outletNews.length === 0 ? (
                  <p className="text-sm text-navy-600">
                    Belum ada berita yang berkaitan dengan {selectedOutletLabel} di periode ini.
                  </p>
                ) : (
                  <>
                    <ul className="divide-y divide-cream-200">
                      {visibleNews.map((n, i) => {
                        const evtDays = newsEventDays(n);
                        const place = newsPlaceLabel(n);
                        const safeUrl = safeHttpsUrl(n.url);
                        return (
                          <li key={`${n.date}|${n.title}|${i}`} className="space-y-1.5 py-3.5 first:pt-0">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <h4 className="min-w-0 flex-1 font-semibold leading-snug text-navy-900">
                                {safeUrl ? (
                                  <a
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-start gap-1 hover:underline"
                                  >
                                    <span>{sanitizePublicText(n.title)}</span>
                                    <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-navy-500" aria-hidden />
                                  </a>
                                ) : (
                                  sanitizePublicText(n.title)
                                )}
                              </h4>
                              <span className="shrink-0 rounded-full bg-cream-200 px-2.5 py-0.5 text-[11px] font-semibold text-navy-700">
                                {n.category}
                              </span>
                            </div>
                            <p className="text-xs text-navy-500">
                              {sanitizePublicText(n.source)} · {fmtDateShort(n.date)}
                            </p>
                            {n.summary && (
                              <p className="line-clamp-3 text-sm leading-relaxed text-navy-800">
                                {sanitizePublicText(n.summary)}
                              </p>
                            )}
                            {(evtDays || place || n.reason) && (
                              <dl className="grid gap-x-4 gap-y-0.5 text-xs text-navy-600 sm:grid-cols-[auto_1fr]">
                                {evtDays && (
                                  <>
                                    <dt className="font-semibold text-navy-800">Tanggal acara</dt>
                                    <dd>{evtDays}</dd>
                                  </>
                                )}
                                {place && (
                                  <>
                                    <dt className="font-semibold text-navy-800">Lokasi</dt>
                                    <dd>{place}</dd>
                                  </>
                                )}
                                {n.reason && (
                                  <>
                                    <dt className="font-semibold text-navy-800">Kaitan</dt>
                                    <dd>{sanitizePublicText(n.reason)}</dd>
                                  </>
                                )}
                              </dl>
                            )}
                          </li>
                        );
                      })}
                    </ul>

                    {outletNews.length > NEWS_FIRST_PAGE && (
                      <button
                        type="button"
                        aria-expanded={showAllNews}
                        onClick={() => setShowAllNews((v) => !v)}
                        className="text-sm font-semibold text-navy-800 underline hover:text-navy-900"
                      >
                        {showAllNews ? "Tampilkan lebih sedikit" : `Tampilkan semua ${outletNews.length} berita`}
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
          </div>
        )}
      </SkeuoCard>
    </div>
  );
}
