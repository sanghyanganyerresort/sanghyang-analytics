"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, ImageOff, Loader2, MessageSquare, Users } from "lucide-react";
import {
  fmtDateShort,
  formatMarketingClientError,
  marketingApiErrorFromResponse,
  sanitizePublicText,
  socialPostTypeLabel,
  type CompetitorSocialComparison,
  type OutletChoice,
  type SocialCompareEntityRow,
  type SocialComparePlatform,
  type SocialComparePlatformMetrics,
  type SocialCompareSamplePost,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";

export interface SnCompetitorSocialPanelProps {
  outlet: OutletChoice;
  startDate: string;
  endDate: string;
  compactOverview?: boolean;
  onOpenFull?: () => void;
  /** Opsional untuk uji unit/SSR tanpa fetch otomatis. */
  initialData?: CompetitorSocialComparison | null;
  /** Pemicu muat ulang dari induk (mis. selesai Perbarui Semua Data). */
  reloadTick?: number;
  className?: string;
}

type PlatformFilter = "all" | SocialComparePlatform;
type MetricScope = "period" | "allTime";

const POSTS_INITIAL_LIMIT = 8;

const PLATFORM_LABEL: Record<SocialComparePlatform, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
};

const PROMOTION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THUMBNAIL_PROXY_PREFIX = "/api/market-intelligence/social-thumbnail?";
const THUMBNAIL_PROXY_RE = /^\/api\/market-intelligence\/social-thumbnail\?id=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function safeThumbnailSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (THUMBNAIL_PROXY_RE.test(trimmed)) return trimmed;
  return safeHttpsUrl(trimmed);
}

/**
 * Mengarahkan postingan DB (ber-UUID) ke proxy same-origin agar tautan CDN Instagram/TikTok
 * yang kedaluwarsa (`oe` / `x-expires`) disegarkan otomatis dan lolos kebijakan `CORP: same-origin`.
 */
export function resolveComparePostThumbnailSrc(
  post: Pick<SocialCompareSamplePost, "id" | "imageUrl" | "postUrl">,
): string | null {
  const safeImage = safeHttpsUrl(post.imageUrl);
  const safePost = safeHttpsUrl(post.postUrl);
  if (PROMOTION_UUID_RE.test(post.id) && (safeImage || safePost)) {
    return `${THUMBNAIL_PROXY_PREFIX}id=${encodeURIComponent(post.id)}`;
  }
  return safeImage;
}

function cleanText(value: string | null | undefined, fallback = "Belum ada data"): string {
  const cleaned = sanitizePublicText(value ?? "").replace(/\u2014/g, "-").trim();
  return cleaned || fallback;
}

function fmtInt(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Belum ada data";
  return Math.round(value).toLocaleString("id-ID");
}

function fmtDecimal(value: number | null | undefined, digits = 1): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Belum ada data";
  return value.toLocaleString("id-ID", { maximumFractionDigits: digits });
}

function fmtPercent(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Belum ada data";
  return `${value.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function fmtCompactDash(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  return Math.round(value).toLocaleString("id-ID");
}

function formatHandle(handle: string | null | undefined): string | null {
  if (!handle) return null;
  const trimmed = handle.replace(/^@/, "").trim();
  return trimmed ? `@${trimmed}` : null;
}

function primaryPlatformMetrics(
  row: SocialCompareEntityRow,
  platformFilter: PlatformFilter,
): { primary: SocialComparePlatformMetrics; secondary: SocialComparePlatformMetrics | null } {
  if (platformFilter === "instagram") return { primary: row.instagram, secondary: null };
  if (platformFilter === "tiktok") return { primary: row.tiktok, secondary: null };
  const igHasData = Boolean(row.instagram.handle || row.instagram.followers !== null || row.instagram.syncedPostsTotal > 0);
  const ttHasData = Boolean(row.tiktok.handle || row.tiktok.followers !== null || row.tiktok.syncedPostsTotal > 0);
  if (!igHasData && ttHasData) return { primary: row.tiktok, secondary: null };
  return { primary: row.instagram, secondary: ttHasData ? row.tiktok : null };
}

function aggregateSanghyangIgSummary(
  rows: readonly SocialCompareEntityRow[],
  metricScope: MetricScope,
): {
  followers: number | null;
  postsInPeriod: number | null;
  avgLikes: number | null;
  erFollowersPct: number | null;
  multiOutlet: boolean;
} {
  if (rows.length === 0) {
    return { followers: null, postsInPeriod: null, avgLikes: null, erFollowersPct: null, multiOutlet: false };
  }
  if (rows.length === 1) {
    const ig = rows[0].instagram;
    const stats = metricScope === "period" ? ig.periodMetrics : ig.allTimeMetrics;
    return {
      followers: ig.followers,
      postsInPeriod: ig.postsInPeriod,
      avgLikes: stats.avgLikes,
      erFollowersPct: stats.engagementRateByFollowersPct,
      multiOutlet: false,
    };
  }

  // Pada tampilan "all", hindari hitung ganda pengikut akun induk yang dipakai beberapa outlet.
  const seenHandles = new Set<string>();
  let followersSum = 0;
  let hasFollowers = false;
  let postsSum = 0;
  let weightedLikesSum = 0;
  let likesCountedSum = 0;
  let erSum = 0;
  let erCount = 0;

  for (const row of rows) {
    const ig = row.instagram;
    postsSum += ig.postsInPeriod;
    const handleKey = (ig.handle ?? row.entityId).toLowerCase();
    if (ig.followers !== null && Number.isFinite(ig.followers) && !seenHandles.has(handleKey)) {
      seenHandles.add(handleKey);
      followersSum += ig.followers;
      hasFollowers = true;
    }
    const stats = metricScope === "period" ? ig.periodMetrics : ig.allTimeMetrics;
    if (stats.avgLikes !== null && Number.isFinite(stats.avgLikes) && stats.likesCounted > 0) {
      weightedLikesSum += stats.avgLikes * stats.likesCounted;
      likesCountedSum += stats.likesCounted;
    }
    if (stats.engagementRateByFollowersPct !== null && Number.isFinite(stats.engagementRateByFollowersPct)) {
      erSum += stats.engagementRateByFollowersPct;
      erCount += 1;
    }
  }

  return {
    followers: hasFollowers ? followersSum : null,
    postsInPeriod: postsSum,
    avgLikes: likesCountedSum > 0 ? weightedLikesSum / likesCountedSum : null,
    erFollowersPct: erCount > 0 ? erSum / erCount : null,
    multiOutlet: true,
  };
}

function ComparePostThumbnail({ src, alt }: { src: string | null; alt: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const safeSrc = safeThumbnailSrc(src);
  const failed = Boolean(safeSrc) && failedSrc === safeSrc;

  useEffect(() => {
    const img = imgRef.current;
    // Tangkap gambar yang sudah selesai dicoba muat (currentSrc terisi) namun gagal sebelum hidrasi React.
    if (safeSrc && img && img.complete && img.naturalWidth === 0 && Boolean(img.currentSrc)) {
      queueMicrotask(() => setFailedSrc(safeSrc));
    }
  }, [safeSrc]);

  if (!safeSrc || failed) {
    return (
      <div className="flex h-20 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-cream-300 bg-cream-100 px-1.5 text-center text-[10px] font-medium text-navy-500 sm:h-24 sm:w-24">
        <ImageOff className="h-4 w-4 text-navy-400" aria-hidden />
        <span className="leading-tight">{safeSrc ? "Foto tidak bisa dimuat" : "Tanpa foto"}</span>
      </div>
    );
  }

  return (
    // Thumbnail memakai proxy same-origin untuk postingan DB (menyegarkan URL CDN kadaluarsa & lolos CORP).
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      src={safeSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(safeSrc)}
      className="h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-cream-200 bg-cream-100 object-cover text-transparent sm:h-24 sm:w-24"
    />
  );
}

function ScopeBadges({ row }: { row: SocialCompareEntityRow }) {
  if (row.isSanghyang) {
    return (
      <div className="flex flex-wrap items-center gap-1">
        <span className="inline-flex items-center rounded-full border border-navy-900/15 bg-lemon px-2 py-0.5 text-[10px] font-bold text-navy-900">
          Sanghyang
        </span>
        {row.accountScope === "own_parent" && (
          <span className="inline-flex items-center rounded-full bg-cream-200 px-2 py-0.5 text-[10px] font-semibold text-navy-700">
            Akun induk Sanghyang
          </span>
        )}
      </div>
    );
  }

  if (row.accountScope !== "parent_hotel") return null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="inline-flex items-center rounded-full border border-cream-300 bg-cream-100 px-2 py-0.5 text-[10px] font-semibold text-navy-700">
        Via akun hotel induk
      </span>
    </div>
  );
}

/**
 * Panel Perbandingan Sosmed Kompetitor bergaya tabel Fundamental & linimasa Kabar Pluang
 * dengan 100% palet dan permukaan Tampilan A Sanghyang Analytics.
 */
export function SnCompetitorSocialPanel({
  outlet,
  startDate,
  endDate,
  compactOverview = false,
  initialData,
  reloadTick = 0,
  className,
}: SnCompetitorSocialPanelProps) {
  const requestKey = `${outlet}|${startDate}|${endDate}|${reloadTick}`;
  const skipFetch = Boolean(initialData) && reloadTick === 0;

  const [fetched, setFetched] = useState<{ key: string; data: CompetitorSocialComparison } | null>(null);
  const [fetchError, setFetchError] = useState<{ key: string; message: string } | null>(null);
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [metricScope, setMetricScope] = useState<MetricScope>("period");
  const [selectedCompetitorId, setSelectedCompetitorId] = useState<string>("all");
  const [showAllPosts, setShowAllPosts] = useState(false);

  useEffect(() => {
    if (skipFetch) return;
    let live = true;
    const params = new URLSearchParams({ outlet });
    if (startDate && endDate) {
      params.set("from", startDate);
      params.set("to", endDate);
    }

    fetch(`/api/market-intelligence/social-compare?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (Partial<CompetitorSocialComparison> & { error?: string; data?: CompetitorSocialComparison })
          | null;
        const candidate =
          json && Array.isArray(json.sanghyangRows) && Array.isArray(json.competitorRows)
            ? (json as CompetitorSocialComparison)
            : json?.data && Array.isArray(json.data.sanghyangRows) && Array.isArray(json.data.competitorRows)
              ? json.data
              : null;
        if (!res.ok || !candidate) {
          throw marketingApiErrorFromResponse(res.status, json?.error);
        }
        return candidate;
      })
      .then((payload) => {
        if (!live) return;
        setFetched({ key: requestKey, data: payload });
        setFetchError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setFetchError({
          key: requestKey,
          message: formatMarketingClientError(
            err,
            (detail) => `Data perbandingan sosmed kompetitor tidak dapat dimuat (${detail}). Coba muat ulang beberapa saat lagi.`,
          ),
        });
      });

    return () => {
      live = false;
    };
  }, [skipFetch, outlet, startDate, endDate, requestKey]);

  const data: CompetitorSocialComparison | null = skipFetch
    ? initialData ?? null
    : fetched?.key === requestKey
      ? fetched.data
      : null;
  const error: string | null = skipFetch
    ? null
    : fetchError?.key === requestKey
      ? fetchError.message
      : null;
  const loading = !skipFetch && !data && !error;

  const sanghyangRows = useMemo(() => data?.sanghyangRows ?? [], [data?.sanghyangRows]);
  const competitorRows = useMemo(() => data?.competitorRows ?? [], [data?.competitorRows]);

  const effectiveCompetitorId =
    selectedCompetitorId !== "all" && competitorRows.some((r) => r.entityId === selectedCompetitorId)
      ? selectedCompetitorId
      : "all";

  const visibleCompetitors = useMemo(() => {
    const filtered =
      effectiveCompetitorId === "all"
        ? competitorRows
        : competitorRows.filter((r) => r.entityId === effectiveCompetitorId);
    return compactOverview ? filtered.slice(0, 3) : filtered;
  }, [competitorRows, effectiveCompetitorId, compactOverview]);

  const visibleSanghyang = useMemo(
    () => (compactOverview && sanghyangRows.length > 2 ? sanghyangRows.slice(0, 2) : sanghyangRows),
    [sanghyangRows, compactOverview],
  );

  const tableRows = useMemo(
    () => [...visibleSanghyang, ...visibleCompetitors],
    [visibleSanghyang, visibleCompetitors],
  );

  const sanghyangIg = useMemo(
    () => aggregateSanghyangIgSummary(sanghyangRows, metricScope),
    [sanghyangRows, metricScope],
  );

  const parentHotelIgCount = useMemo(
    () =>
      competitorRows.filter(
        (r) =>
          r.accountScope === "parent_hotel" &&
          Boolean(r.instagram.handle || r.instagram.followers !== null || r.instagram.syncedPostsTotal > 0),
      ).length,
    [competitorRows],
  );

  const timelinePosts = useMemo(() => {
    if (compactOverview) return [];
    const collected: Array<{ row: SocialCompareEntityRow; post: SocialCompareSamplePost }> = [];
    for (const row of visibleCompetitors) {
      for (const post of row.latestPosts ?? []) {
        if (platformFilter !== "all" && post.platform !== platformFilter) continue;
        collected.push({ row, post });
      }
    }
    return collected.sort((a, b) => b.post.postedAt.localeCompare(a.post.postedAt));
  }, [compactOverview, visibleCompetitors, platformFilter]);

  const displayedPosts = showAllPosts ? timelinePosts : timelinePosts.slice(0, POSTS_INITIAL_LIMIT);

  if (loading) {
    return (
      <section className={cn("min-w-0 py-6", className)} aria-busy="true">
        <div className="flex items-center justify-center gap-2 text-xs font-medium text-navy-600">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          <span>Memuat perbandingan media sosial kompetitor...</span>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className={cn("min-w-0", className)}>
        <div role="alert" className="rounded-2xl border border-ember-100 bg-ember-50 px-4 py-3 text-xs font-medium text-ember-700">
          {error}
        </div>
      </section>
    );
  }

  if (!data) {
    return (
      <section className={cn("min-w-0", className)}>
        <p className="rounded-2xl border border-cream-200 bg-cream-50 px-4 py-6 text-center text-xs text-navy-600">
          Belum ada data perbandingan media sosial untuk outlet ini.
        </p>
      </section>
    );
  }

  const bench = data.benchmarks;
  const activeScopeLabel = metricScope === "period" ? "Periode terpilih" : "Semua tersinkron";

  return (
    <section className={cn("min-w-0 space-y-4", className)} aria-label="Perbandingan media sosial kompetitor">
      {/* Header bagian: disembunyikan saat compactOverview karena SnInsightOverview sudah merender header & tombol sendiri */}
      {!compactOverview && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-navy-900">
              Perbandingan Sosmed Kompetitor
            </h3>
            <p className="text-xs text-navy-600">
              {cleanText(data.outletLabel)} · {cleanText(data.range.label)} ·{" "}
              {parentHotelIgCount > 0 ? (
                <>
                  {bench.competitorsWithIgData.toLocaleString("id-ID")} dari {bench.competitorsTotal.toLocaleString("id-ID")} kompetitor punya akun Instagram sendiri ({parentHotelIgCount.toLocaleString("id-ID")} lewat akun hotel induk)
                </>
              ) : (
                <>
                  {bench.competitorsWithIgData.toLocaleString("id-ID")} dari {bench.competitorsTotal.toLocaleString("id-ID")} kompetitor punya data Instagram
                </>
              )}
              {bench.competitorsWithTikTokData > 0
                ? `, ${bench.competitorsWithTikTokData.toLocaleString("id-ID")} punya data TikTok`
                : ""}
            </p>
          </div>
        </div>
      )}

      {/* Mode penuh: baris filter pil outline tipis 1 baris */}
      {!compactOverview && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-cream-200 pb-3 text-xs">
          <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap">
            {(
              [
                ["all", "Semua Platform"],
                ["instagram", "Instagram"],
                ["tiktok", "TikTok"],
              ] as const
            ).map(([key, label]) => {
              const active = platformFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setPlatformFilter(key);
                    setShowAllPosts(false);
                  }}
                  aria-pressed={active}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1 font-semibold transition-colors",
                    active
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                  )}
                >
                  {label}
                </button>
              );
            })}

            <span className="mx-1 h-4 w-px shrink-0 bg-cream-300" aria-hidden />

            {(
              [
                ["period", "Periode terpilih"],
                ["allTime", "Semua tersinkron"],
              ] as const
            ).map(([key, label]) => {
              const active = metricScope === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMetricScope(key)}
                  aria-pressed={active}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1 font-semibold transition-colors",
                    active
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {competitorRows.length > 0 && (
            <label className="flex min-w-0 items-center gap-1.5 text-xs text-navy-600">
              <span className="shrink-0 font-medium">Kompetitor:</span>
              <select
                aria-label="Pilih kompetitor pembanding"
                value={effectiveCompetitorId}
                onChange={(e) => {
                  setSelectedCompetitorId(e.target.value);
                  setShowAllPosts(false);
                }}
                className="max-w-[220px] rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-semibold text-navy-900"
              >
                <option value="all">Semua kompetitor ({competitorRows.length})</option>
                {competitorRows.map((row) => (
                  <option key={row.entityId} value={row.entityId}>
                    {cleanText(row.name)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {/* Mode penuh: Strip 4 metrik posisi Sanghyang vs median kompetitor */}
      {!compactOverview && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-cream-200 pb-4 text-xs sm:gap-x-5 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-[11px] text-navy-500">Pengikut IG Sanghyang</dt>
            <dd className="mt-0.5 break-words text-lg font-bold leading-snug text-navy-900 [font-variant-numeric:tabular-nums]">
              {fmtInt(sanghyangIg.followers)}
            </dd>
            <p className="break-words text-[11px] leading-snug text-navy-600 [font-variant-numeric:tabular-nums]">
              Median kompetitor:{" "}
              <strong className="font-semibold text-navy-900">{fmtInt(bench.medianCompetitorIgFollowers)}</strong>
            </p>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] text-navy-500">Postingan IG Periode</dt>
            <dd className="mt-0.5 break-words text-lg font-bold leading-snug text-navy-900 [font-variant-numeric:tabular-nums]">
              {fmtInt(sanghyangIg.postsInPeriod)}
            </dd>
            <p className="break-words text-[11px] leading-snug text-navy-600 [font-variant-numeric:tabular-nums]">
              Median kompetitor:{" "}
              <strong className="font-semibold text-navy-900">{fmtDecimal(bench.medianCompetitorIgPostsInPeriod, 1)}</strong>
            </p>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] text-navy-500">Rata-rata Suka ({activeScopeLabel})</dt>
            <dd className="mt-0.5 break-words text-lg font-bold leading-snug text-navy-900 [font-variant-numeric:tabular-nums]">
              {fmtDecimal(sanghyangIg.avgLikes, 1)}
            </dd>
            <p className="break-words text-[11px] leading-snug text-navy-600 [font-variant-numeric:tabular-nums]">
              Median kompetitor (periode):{" "}
              <strong className="font-semibold text-navy-900">{fmtDecimal(bench.medianCompetitorIgAvgLikesPeriod, 1)}</strong>
            </p>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] text-navy-500">Interaksi / Pengikut</dt>
            <dd className="mt-0.5 break-words text-lg font-bold leading-snug text-navy-900 [font-variant-numeric:tabular-nums]">
              {fmtPercent(sanghyangIg.erFollowersPct)}
            </dd>
            <p className="break-words text-[11px] leading-snug text-navy-600 [font-variant-numeric:tabular-nums]">
              Median kompetitor (periode):{" "}
              <strong className="font-semibold text-navy-900">
                {fmtPercent(bench.medianCompetitorIgErFollowersPeriodPct)}
              </strong>
            </p>
          </div>
        </dl>
      )}

      {/* Tabel Perbandingan Datar gaya Fundamental Pluang */}
      {tableRows.length === 0 ? (
        <p className="rounded-2xl border border-cream-200 bg-cream-50 px-4 py-6 text-center text-xs text-navy-600">
          Belum ada data akun media sosial pada outlet dan filter ini.
        </p>
      ) : (
        <div className="min-w-0 max-w-full overflow-x-auto rounded-2xl border border-cream-200 bg-white">
          <table className={cn("table-compact w-full text-left text-xs", compactOverview ? "min-w-[540px]" : "min-w-[760px]")}>
            <caption className="sr-only">
              Perbandingan akun media sosial Sanghyang terhadap kompetitor aktif pada {cleanText(data.outletLabel)}
            </caption>
            <thead>
              <tr>
                <th scope="col">Usaha &amp; Akun</th>
                {!compactOverview && <th scope="col">Platform</th>}
                <th scope="col" className="text-right">
                  Pengikut
                </th>
                <th scope="col" className="text-right">
                  {compactOverview ? "Postingan" : "Postingan (Periode / Total)"}
                </th>
                <th scope="col" className="text-right">
                  Rata-rata Suka
                </th>
                {!compactOverview && (
                  <th scope="col" className="text-right">
                    Rata-rata Views
                  </th>
                )}
                <th scope="col" className="text-right">
                  Interaksi
                </th>
                {!compactOverview && <th scope="col">Sentimen Komentar</th>}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => {
                const { primary, secondary } = primaryPlatformMetrics(row, platformFilter);
                const stats = metricScope === "period" ? primary.periodMetrics : primary.allTimeMetrics;
                const secondaryStats = secondary
                  ? metricScope === "period"
                    ? secondary.periodMetrics
                    : secondary.allTimeMetrics
                  : null;
                const primaryHandle = formatHandle(primary.handle);
                const primaryUrl = safeHttpsUrl(primary.profileUrl);
                const secondaryHandle = formatHandle(secondary?.handle);
                const secondaryUrl = safeHttpsUrl(secondary?.profileUrl);
                const noAccount = row.accountScope === "none" && !primaryHandle && primary.syncedPostsTotal === 0;
                const sentiment = row.commentSentiment;
                const cleanThemes = (sentiment.topThemes ?? [])
                  .slice(0, 2)
                  .map((t) => ({ theme: cleanText(t.theme, ""), count: t.count }))
                  .filter((t) => Boolean(t.theme));

                return (
                  <tr
                    key={row.entityId}
                    className={cn(
                      row.isSanghyang ? "bg-cream-50/80" : "bg-white",
                      "last:[&>th]:border-b-0",
                    )}
                  >
                    <th
                      scope="row"
                      className={cn(
                        "!align-top border-b border-cream-200 px-3 py-2 text-left font-normal",
                        row.isSanghyang ? "border-l-4 border-l-lemon" : "",
                      )}
                    >
                      <div className="min-w-[160px] space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-navy-900">{cleanText(row.name)}</span>
                          {typeof row.roadKm === "number" && !row.isSanghyang && (
                            <span className="text-[10px] tabular-nums text-navy-500">
                              {row.roadKm.toLocaleString("id-ID", { maximumFractionDigits: 1 })} km
                            </span>
                          )}
                        </div>

                        <ScopeBadges row={row} />

                        {row.accountScope === "parent_hotel" && row.parentHotelName && (
                          <p className="text-[11px] text-navy-600">
                            Hotel induk: <span className="font-medium text-navy-800">{cleanText(row.parentHotelName)}</span>
                          </p>
                        )}

                        {noAccount ? (
                          <p className="text-[11px] text-navy-500">Belum ada data akun</p>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                            {primaryHandle ? (
                              primaryUrl ? (
                                <a
                                  href={primaryUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 font-medium text-navy-700 underline hover:text-navy-950"
                                >
                                  <span>{primaryHandle}</span>
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden />
                                </a>
                              ) : (
                                <span className="font-medium text-navy-700">{primaryHandle}</span>
                              )
                            ) : (
                              <span className="text-navy-500">Belum ada data</span>
                            )}
                            {secondaryHandle && (
                              secondaryUrl ? (
                                <a
                                  href={secondaryUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 text-navy-500 underline hover:text-navy-900"
                                >
                                  <span>TT {secondaryHandle}</span>
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden />
                                </a>
                              ) : (
                                <span className="text-navy-500">TT {secondaryHandle}</span>
                              )
                            )}
                          </div>
                        )}
                      </div>
                    </th>

                    {!compactOverview && (
                      <td className="!align-top whitespace-nowrap text-navy-700">
                        {noAccount ? (
                          <span className="text-navy-500">-</span>
                        ) : (
                          <div className="space-y-0.5">
                            <span className="block font-semibold text-navy-900">{PLATFORM_LABEL[primary.platform]}</span>
                            {secondary && (
                              <span className="block text-[11px] text-navy-500">{PLATFORM_LABEL[secondary.platform]}</span>
                            )}
                          </div>
                        )}
                      </td>
                    )}

                    <td className="!align-top text-right">
                      <span
                        className={cn(
                          "block tabular-nums",
                          primary.followers !== null ? "font-semibold text-navy-900" : "text-navy-500",
                        )}
                      >
                        {primary.followers !== null ? fmtInt(primary.followers) : "Belum ada data"}
                      </span>
                      {secondary && (
                        <span className="block text-[11px] tabular-nums text-navy-500">
                          TT: {fmtCompactDash(secondary.followers)}
                        </span>
                      )}
                    </td>

                    <td className="!align-top text-right">
                      {noAccount ? (
                        <span className="text-navy-500">Belum ada data</span>
                      ) : (
                        <div className="space-y-0.5 tabular-nums">
                          <span className="block font-semibold text-navy-900">
                            {primary.postsInPeriod.toLocaleString("id-ID")}
                            <span className="font-normal text-navy-500">
                              {" "}
                              / {primary.syncedPostsTotal.toLocaleString("id-ID")}
                            </span>
                          </span>
                          {!compactOverview && primary.latestPostDate && (
                            <span className="block text-[10px] text-navy-500">
                              Terbaru {fmtDateShort(primary.latestPostDate)}
                            </span>
                          )}
                          {secondary && (
                            <span className="block text-[11px] text-navy-500">
                              TT: {secondary.postsInPeriod.toLocaleString("id-ID")} /{" "}
                              {secondary.syncedPostsTotal.toLocaleString("id-ID")}
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="!align-top text-right">
                      <span
                        className={cn(
                          "block tabular-nums",
                          stats.avgLikes !== null ? "font-semibold text-navy-900" : "text-navy-500",
                        )}
                      >
                        {stats.avgLikes !== null ? fmtDecimal(stats.avgLikes, 1) : "Belum ada data"}
                      </span>
                      {secondaryStats && (
                        <span className="block text-[11px] tabular-nums text-navy-500">
                          TT: {secondaryStats.avgLikes !== null ? fmtDecimal(secondaryStats.avgLikes, 1) : "-"}
                        </span>
                      )}
                    </td>

                    {!compactOverview && (
                      <td className="!align-top text-right">
                        <span
                          className={cn(
                            "block tabular-nums",
                            stats.avgViews !== null ? "font-semibold text-navy-900" : "text-navy-500",
                          )}
                        >
                          {stats.avgViews !== null ? fmtInt(stats.avgViews) : "Belum ada data"}
                        </span>
                        {secondaryStats && (
                          <span className="block text-[11px] tabular-nums text-navy-500">
                            TT: {fmtCompactDash(secondaryStats.avgViews)}
                          </span>
                        )}
                      </td>
                    )}

                    <td className="!align-top text-right">
                      <span
                        className={cn(
                          "block tabular-nums",
                          stats.engagementRateByFollowersPct !== null ? "font-semibold text-navy-900" : "text-navy-500",
                        )}
                      >
                        {stats.engagementRateByFollowersPct !== null
                          ? fmtPercent(stats.engagementRateByFollowersPct)
                          : "Belum ada data"}
                      </span>
                      {secondaryStats && secondaryStats.engagementRateByFollowersPct !== null && (
                        <span className="block text-[11px] tabular-nums text-navy-500">
                          TT: {fmtPercent(secondaryStats.engagementRateByFollowersPct)}
                        </span>
                      )}
                    </td>

                    {!compactOverview && (
                      <td className="!align-top">
                        {sentiment.totalAllTime === 0 ? (
                          <span className="text-navy-500">Belum ada data</span>
                        ) : (
                          <div className="min-w-[130px] space-y-1">
                            <p className="tabular-nums text-navy-800">
                              <span className="font-semibold text-emerald-800">
                                {sentiment.positiveRatioPct !== null
                                  ? `${Math.round(sentiment.positiveRatioPct)}% positif`
                                  : "Belum ada data"}
                              </span>
                              <span className="block text-[10px] text-navy-500">
                                {sentiment.totalInPeriod.toLocaleString("id-ID")} periode /{" "}
                                {sentiment.totalAllTime.toLocaleString("id-ID")} total
                              </span>
                            </p>
                            {cleanThemes.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {cleanThemes.map((t) => (
                                  <span
                                    key={t.theme}
                                    className="rounded bg-cream-100 px-1.5 py-0.5 text-[10px] text-navy-700"
                                  >
                                    #{t.theme}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {compactOverview && competitorRows.length > 3 && (
        <p className="text-[11px] text-navy-500">
          Menampilkan 3 dari {competitorRows.length.toLocaleString("id-ID")} kompetitor aktif. Buka tab Media Sosial (sub-tab Kompetitor) untuk tabel lengkap dan linimasa postingan terbaru.
        </p>
      )}

      {/* Mode penuh: Linimasa Postingan Kompetitor Terbaru */}
      {!compactOverview && (
        <div className="space-y-3 border-t border-cream-200 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-navy-800" aria-hidden />
              <h4 className="text-sm font-semibold text-navy-900">
                Linimasa Postingan Kompetitor Terbaru ({timelinePosts.length.toLocaleString("id-ID")})
              </h4>
            </div>
            <span className="text-[11px] text-navy-500">Urut terbaru dari akun kompetitor aktif</span>
          </div>

          {timelinePosts.length === 0 ? (
            <p className="rounded-2xl border border-cream-200 bg-cream-50 px-4 py-6 text-center text-xs text-navy-600">
              Belum ada postingan kompetitor tersinkron pada platform dan filter ini.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {displayedPosts.map(({ row, post }) => {
                  const platformMetrics = post.platform === "tiktok" ? row.tiktok : row.instagram;
                  const handle = formatHandle(platformMetrics.handle);
                  const safePostUrl = safeHttpsUrl(post.postUrl);
                  const caption = cleanText(post.captionExcerpt, "Tanpa takarir");
                  const metricBits = [
                    post.likes !== null ? `${fmtInt(post.likes)} suka` : null,
                    post.views !== null ? `${fmtInt(post.views)} views` : null,
                    post.comments !== null ? `${fmtInt(post.comments)} komentar` : null,
                  ].filter((item): item is string => Boolean(item));

                  return (
                    <article
                      key={`${row.entityId}-${post.id}`}
                      className="flex min-w-0 gap-3 rounded-2xl border border-cream-300 bg-white p-3.5"
                    >
                      <ComparePostThumbnail
                        src={resolveComparePostThumbnailSrc(post)}
                        alt={`Pratinjau ${socialPostTypeLabel(post.postType)} ${cleanText(row.name)}`}
                      />
                      <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                            <span className="truncate font-semibold text-navy-900">{cleanText(row.name)}</span>
                            {handle && <span className="text-navy-500">{handle}</span>}
                            {row.accountScope === "parent_hotel" && (
                              <span className="rounded-full border border-cream-300 bg-cream-100 px-1.5 py-0.5 text-[10px] font-semibold text-navy-700">
                                Via akun hotel induk
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-navy-500">
                            <span className="rounded-full bg-cream-100 px-2 py-0.5 font-semibold text-navy-700">
                              {PLATFORM_LABEL[post.platform]}
                            </span>
                            <span>{socialPostTypeLabel(post.postType)}</span>
                            <span aria-hidden>·</span>
                            <span>{fmtDateShort(post.postedAt)}</span>
                          </div>
                          <p className="line-clamp-2 break-words text-xs leading-relaxed text-navy-700">{caption}</p>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cream-200 pt-2 text-[11px]">
                          <span className="inline-flex min-w-0 flex-wrap items-center gap-1 break-words text-navy-600 [font-variant-numeric:tabular-nums]">
                            <MessageSquare className="h-3 w-3 shrink-0 text-navy-400" aria-hidden />
                            {metricBits.length > 0 ? metricBits.join(" · ") : "Belum ada data metrik"}
                          </span>

                          {safePostUrl ? (
                            <a
                              href={safePostUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 font-semibold text-navy-900 underline hover:text-navy-700"
                            >
                              <span>Buka di {PLATFORM_LABEL[post.platform]}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                              <span className="sr-only">(membuka tab baru)</span>
                            </a>
                          ) : (
                            <span className="text-navy-500">Tautan tidak tersedia</span>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              {timelinePosts.length > POSTS_INITIAL_LIMIT && (
                <button
                  type="button"
                  aria-expanded={showAllPosts}
                  onClick={() => setShowAllPosts((v) => !v)}
                  className="skeuo-pill-light w-full rounded-full py-2 text-xs font-semibold"
                >
                  {showAllPosts
                    ? "Tampilkan lebih sedikit"
                    : `Tampilkan semua ${timelinePosts.length.toLocaleString("id-ID")} postingan`}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
