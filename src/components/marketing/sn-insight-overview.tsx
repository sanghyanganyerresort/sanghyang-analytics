"use client";

import Link from "next/link";
import { useMemo } from "react";
import { AlertTriangle, ArrowRight, ExternalLink, ThumbsUp } from "lucide-react";
import {
  MIN_REVIEWS_FOR_VERDICT,
  aspectHighlights,
  fmtDateShort,
  fmtRupiah,
  groupPromosByCompetitor,
  ownPromoMatchesOutletKey,
  promoMatchesOutletKey,
  sanitizePublicText,
  sentimentVerdict,
  type CompetitorSocialComparison,
  type OutletChoice,
  type SnNewsItem,
  type SnOutletInfo,
  type SnRadarPromo,
  type SnSummary,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import { SnCompetitorSocialPanel } from "./sn-competitor-social-panel";
import { SnPromoFeedList } from "./sn-promo-table";

export type OverviewTargetTab = "kata-tamu" | "kompetitor" | "sosmed" | "harga" | "promo" | "berita" | "langkah";

export interface SnInsightOverviewProps {
  summary: SnSummary;
  selectedOutlet: OutletChoice;
  selectedOutletLabel: string;
  startDate: string;
  endDate: string;
  onSelectTab: (tab: OverviewTargetTab) => void;
  tabHref?: (tab: OverviewTargetTab) => string;
  /** False bila tab Berita terbatas tidak tersedia bagi akun saat ini (menghilangkan tautan ke tab Berita). */
  allowBeritaTab?: boolean;
  /** Opsional untuk SSR / tes unit tanpa fetch social-compare. */
  socialCompareInitialData?: CompetitorSocialComparison | null;
  reloadTick?: number;
  className?: string;
}

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function cleanOverviewText(value: string | null | undefined, fallback = ""): string {
  const cleaned = sanitizePublicText(value ?? "").replace(/\u2014/g, "-").trim();
  return cleaned || fallback;
}

function fmtDateSafe(iso: string | null | undefined): string {
  const text = fmtDateShort(iso);
  if (!text || text === "—") return "Belum ada data";
  return text.replace(/\u2014/g, "-");
}

function fmtRupiahSafe(n: number | null | undefined): string {
  const text = fmtRupiah(n);
  if (!text || text === "—") return "Belum ada data";
  return text.replace(/\u2014/g, "-");
}

function OverviewBlockHeader({
  title,
  subtitle,
  targetTab,
  onSelectTab,
  tabHref,
}: {
  title: string;
  subtitle?: string;
  targetTab: OverviewTargetTab;
  onSelectTab: (tab: OverviewTargetTab) => void;
  tabHref?: (tab: OverviewTargetTab) => string;
}) {
  const href = tabHref?.(targetTab);
  const actionClass =
    "inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-navy-800 hover:text-navy-950 hover:underline";

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-navy-900">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-navy-600">{subtitle}</p>}
      </div>
      {href ? (
        <Link href={href} prefetch={false} className={actionClass}>
          <span>Lihat selengkapnya</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </Link>
      ) : (
        <button type="button" onClick={() => onSelectTab(targetTab)} className={actionClass}>
          <span>Lihat selengkapnya</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * Tab "Ringkasan" terkurasi ala Ringkasan Pluang (Tampilan A):
 * 5 blok ringkas dipisah garis halus border-cream-200, masing-masing bertautan "Lihat selengkapnya"
 * ke tab spesialisnya (Kata Tamu, Harga, Media Sosial Kompetitor, Promo & Event, Berita).
 */
export function SnInsightOverview({
  summary,
  selectedOutlet,
  selectedOutletLabel,
  startDate,
  endDate,
  onSelectTab,
  tabHref,
  allowBeritaTab = true,
  socialCompareInitialData,
  reloadTick = 0,
  className,
}: SnInsightOverviewProps) {
  const outlets = useMemo(() => summary.outlets ?? [], [summary.outlets]);
  const activeOutlet = useMemo(() => outlets.find((o) => o.key === selectedOutlet), [outlets, selectedOutlet]);
  const guestOutlets = useMemo(
    () => (selectedOutlet === "all" ? outlets : activeOutlet ? [activeOutlet] : []),
    [selectedOutlet, outlets, activeOutlet],
  );

  // 1. Kata Tamu (mendukung allTimeReviews saat periode terpilih kosong, mis. D'Spa)
  const periodReviews = useMemo(
    () =>
      selectedOutlet === "all"
        ? outlets.flatMap((o) => o.reviews.map((r) => ({ ...r, outletName: o.name })))
        : activeOutlet?.reviews ?? [],
    [selectedOutlet, outlets, activeOutlet],
  );
  const allTimeReviews = useMemo(() => {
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
  }, [selectedOutlet, outlets, activeOutlet]);

  const periodTotal = useMemo(
    () => guestOutlets.reduce((sum, o) => sum + o.sentimentDistribution.total, 0),
    [guestOutlets],
  );
  const usingAllTime = periodTotal === 0 && allTimeReviews.length > 0;

  const guestOverview = useMemo(() => {
    const distOf = (o: SnOutletInfo) =>
      usingAllTime && o.allTimeSentimentDistribution ? o.allTimeSentimentDistribution : o.sentimentDistribution;
    const positive = guestOutlets.reduce((s, o) => s + distOf(o).positive, 0);
    const neutral = guestOutlets.reduce((s, o) => s + distOf(o).neutral, 0);
    const negative = guestOutlets.reduce((s, o) => s + distOf(o).negative, 0);
    const total = guestOutlets.reduce((s, o) => s + distOf(o).total, 0);
    const denom = total || 1;
    const activeAspects = usingAllTime && activeOutlet?.allTimeTopAspects
      ? activeOutlet.allTimeTopAspects
      : activeOutlet?.topAspects;
    const { praised, complaints } = aspectHighlights(activeAspects, total);
    const verdict = sentimentVerdict(positive, total, negative);
    const latestReviews = (usingAllTime ? allTimeReviews : periodReviews).slice(0, 2);

    return {
      positive,
      neutral,
      negative,
      total,
      posPct: total > 0 ? Math.round((positive / denom) * 100) : 0,
      neuPct: total > 0 ? Math.round((neutral / denom) * 100) : 0,
      negPct: total > 0 ? Math.round((negative / denom) * 100) : 0,
      praised,
      complaints,
      verdict,
      latestReviews,
    };
  }, [guestOutlets, usingAllTime, activeOutlet, allTimeReviews, periodReviews]);

  // 2. Perbandingan Harga (tarif kamar atau kisaran menu nyata, bebas indeks/BPS)
  const activeMatrix = summary.competitorMatrix?.[selectedOutlet] ?? null;
  const priceLine = useMemo(() => {
    if (selectedOutlet === "resort" && activeMatrix?.cheapestComparison) {
      const wdOwn = activeMatrix.cheapestComparison.weekday?.sanghyang;
      const wdRival = activeMatrix.cheapestComparison.weekday?.cheapestCompetitor;
      const weOwn = activeMatrix.cheapestComparison.weekend?.sanghyang;
      const weRival = activeMatrix.cheapestComparison.weekend?.cheapestCompetitor;
      const parts: string[] = [];
      if (wdOwn || wdRival) {
        parts.push(
          `Hari biasa termurah: Sanghyang ${wdOwn ? fmtRupiahSafe(wdOwn.price) : "Belum ada data"} vs kompetitor ${
            wdRival ? `${fmtRupiahSafe(wdRival.price)} (${cleanOverviewText(wdRival.hotelName)})` : "Belum ada data"
          }`,
        );
      }
      if (weOwn || weRival) {
        parts.push(
          `Akhir pekan termurah: Sanghyang ${weOwn ? fmtRupiahSafe(weOwn.price) : "Belum ada data"} vs kompetitor ${
            weRival ? `${fmtRupiahSafe(weRival.price)} (${cleanOverviewText(weRival.hotelName)})` : "Belum ada data"
          }`,
        );
      }
      if (parts.length > 0) return parts.join(" · ");
    }
    if (activeMatrix?.kind === "fnb" && activeMatrix.fnbEntries?.length) {
      const own = activeMatrix.fnbEntries.find((e) => e.role === "sanghyang");
      const rivals = activeMatrix.fnbEntries.filter((e) => e.role !== "sanghyang" && e.menuPriceRange);
      if (own?.menuPriceRange || rivals.length > 0) {
        const ownText = own?.menuPriceRange
          ? `${fmtRupiahSafe(own.menuPriceRange.min)} - ${fmtRupiahSafe(own.menuPriceRange.max)}`
          : "Belum ada data";
        const rivalMin = rivals.length > 0 ? Math.min(...rivals.map((r) => r.menuPriceRange!.min)) : null;
        const rivalMax = rivals.length > 0 ? Math.max(...rivals.map((r) => r.menuPriceRange!.max)) : null;
        const rivalText =
          rivalMin !== null && rivalMax !== null
            ? `${fmtRupiahSafe(rivalMin)} - ${fmtRupiahSafe(rivalMax)} (${rivals.length} kompetitor)`
            : "Belum ada data";
        return `Kisaran menu resmi ${cleanOverviewText(selectedOutletLabel)}: ${ownText} · Kompetitor: ${rivalText}.`;
      }
    }
    return null;
  }, [selectedOutlet, activeMatrix, selectedOutletLabel]);

  // 4. Top 3 Promo & Event (gabungan Sanghyang + kompetitor)
  const topPromos = useMemo<SnRadarPromo[]>(() => {
    const custom = Boolean(summary.range?.custom);
    const own = (summary.ownPromos ?? [])
      .filter((p) => ownPromoMatchesOutletKey(p, selectedOutlet) && (custom || p.status !== "expired"))
      .map((p) => ({ ...p, isOwn: true }));
    const rivalsRaw = (summary.competitorSocialRadar ?? []).filter(
      (p) => !p.isOwn && promoMatchesOutletKey(p, selectedOutlet) && (custom || p.status !== "expired"),
    );
    const rivals = groupPromosByCompetitor(rivalsRaw).flatMap((g) => g.promos);
    const mixed: SnRadarPromo[] = [];
    if (own.length > 0) mixed.push(own[0]);
    for (const r of rivals) {
      if (mixed.length >= 3) break;
      mixed.push(r);
    }
    for (const o of own.slice(1)) {
      if (mixed.length >= 3) break;
      mixed.push(o);
    }
    return mixed.slice(0, 3);
  }, [summary.ownPromos, summary.competitorSocialRadar, summary.range?.custom, selectedOutlet]);

  // 5. Top 3 Berita Terbaru
  const latestNews = useMemo<SnNewsItem[]>(() => {
    const list = summary.news ?? [];
    const filtered = selectedOutlet === "all" ? list : list.filter((n) => n.outlets.includes(selectedOutlet));
    return filtered.slice(0, 3);
  }, [summary.news, selectedOutlet]);

  return (
    <div className={cn("min-w-0 space-y-6 pt-4", className)}>
      {/* 1. Kata Tamu */}
      <section className="space-y-3">
        <OverviewBlockHeader
          title="Kata Tamu"
          subtitle={
            usingAllTime
              ? `Semua tersimpan (${guestOverview.total.toLocaleString("id-ID")} ulasan karena periode terpilih belum ada ulasan baru)`
              : `${guestOverview.total.toLocaleString("id-ID")} ulasan tamu pada periode terpilih`
          }
          targetTab="kata-tamu"
          onSelectTab={onSelectTab}
          tabHref={tabHref}
        />

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-0.5 font-semibold",
              guestOverview.verdict.tone === "good"
                ? "bg-emerald-50 text-emerald-800"
                : guestOverview.verdict.tone === "warn"
                  ? "bg-amber-50 text-amber-900"
                  : guestOverview.verdict.tone === "bad"
                    ? "bg-ember-50 text-ember-600"
                    : "bg-cream-200 text-navy-700",
            )}
          >
            {guestOverview.verdict.label}
          </span>
          {usingAllTime && (
            <span className="rounded-full border border-cream-300 bg-cream-50 px-2.5 py-0.5 font-semibold text-navy-700">
              Semua tersimpan
            </span>
          )}
          <span className="text-navy-700">{cleanOverviewText(guestOverview.verdict.sentence)}</span>
        </div>

        {guestOverview.total > 0 && (
          <div className="space-y-1">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-cream-200">
              <div className="bg-emerald-700" style={{ width: `${guestOverview.posPct}%` }} />
              <div className="bg-navy-300" style={{ width: `${guestOverview.neuPct}%` }} />
              <div className="bg-ember-500" style={{ width: `${guestOverview.negPct}%` }} />
            </div>
            <div className="flex flex-wrap gap-3 text-[11px] text-navy-600 [font-variant-numeric:tabular-nums]">
              <span className="font-semibold text-emerald-800">Positif {guestOverview.posPct}%</span>
              <span>Netral {guestOverview.neuPct}%</span>
              <span className="font-semibold text-ember-600">Keluhan {guestOverview.negPct}%</span>
            </div>
          </div>
        )}

        {activeOutlet && (
          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="border-l-2 border-emerald-600 pl-3">
              <p className="font-semibold text-emerald-800">Paling dipuji</p>
              <p className="mt-0.5 text-navy-700">
                {guestOverview.praised.length > 0
                  ? guestOverview.praised.join(", ")
                  : "Belum cukup ulasan untuk disimpulkan."}
              </p>
            </div>
            <div className="border-l-2 border-ember-500 pl-3">
              <p className="font-semibold text-ember-600">Perlu perhatian</p>
              <p className="mt-0.5 text-navy-700">
                {guestOverview.complaints.length > 0
                  ? guestOverview.complaints.join(", ")
                  : guestOverview.total >= MIN_REVIEWS_FOR_VERDICT
                    ? "Belum ada keluhan berulang."
                    : "Belum cukup ulasan untuk disimpulkan."}
              </p>
            </div>
          </div>
        )}

        {guestOverview.latestReviews.length > 0 ? (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {guestOverview.latestReviews.map((rev) => {
              const isPos = rev.sentiment === "positive";
              const isNeg = rev.sentiment === "negative";
              const safeUrl = safeHttpsUrl(rev.sourceUrl);
              return (
                <article
                  key={rev.id}
                  className={cn(
                    "min-w-0 rounded-2xl border bg-white p-3.5 text-xs",
                    isNeg
                      ? "border-cream-300 border-l-[3px] border-l-ember-500"
                      : isPos
                        ? "border-cream-300 border-l-[3px] border-l-emerald-700"
                        : "border-cream-300",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span className="font-semibold text-navy-900">
                      {cleanOverviewText(rev.source)} · {fmtDateSafe(rev.reviewDate)}
                    </span>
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
                      {isPos && <ThumbsUp className="h-3 w-3" aria-hidden />}
                      {isNeg && <AlertTriangle className="h-3 w-3" aria-hidden />}
                      {rev.rating > 0 ? `${rev.rating} / 5` : isPos ? "Pujian" : isNeg ? "Perlu Atensi" : "Netral"}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-3 leading-relaxed text-navy-800">{cleanOverviewText(rev.text)}</p>
                  {safeUrl && (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 inline-flex items-center gap-1 font-semibold text-navy-800 underline hover:text-navy-950"
                    >
                      <span>Sumber Asli</span>
                      <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-navy-500">Belum ada ulasan tamu yang tersimpan untuk outlet ini.</p>
        )}
      </section>

      {/* 2. Perbandingan Harga */}
      <section className="space-y-3 border-t border-cream-200 pt-5">
        <OverviewBlockHeader
          title="Perbandingan Harga"
          subtitle="Perbandingan tarif kamar atau kisaran menu Sanghyang dibanding pembanding aktif"
          targetTab="harga"
          onSelectTab={onSelectTab}
          tabHref={tabHref}
        />

        {priceLine ? (
          <p className="text-xs leading-relaxed text-navy-700">{priceLine}</p>
        ) : (
          <p className="text-xs text-navy-500">
            Belum ada data perbandingan harga untuk {cleanOverviewText(selectedOutletLabel)}.
          </p>
        )}
      </section>

      {/* 3. Perbandingan Sosmed Kompetitor (mode ringkas) */}
      <section className="space-y-3 border-t border-cream-200 pt-5">
        <OverviewBlockHeader
          title="Perbandingan Sosmed Kompetitor"
          subtitle="Sanghyang dibanding 3 kompetitor aktif teratas di media sosial"
          targetTab="sosmed"
          onSelectTab={onSelectTab}
          tabHref={tabHref}
        />

        <SnCompetitorSocialPanel
          outlet={selectedOutlet}
          startDate={startDate}
          endDate={endDate}
          compactOverview
          onOpenFull={() => onSelectTab("sosmed")}
          initialData={socialCompareInitialData}
          reloadTick={reloadTick}
        />
      </section>

      {/* 4. Top 3 Promo & Event */}
      <section className="space-y-3 border-t border-cream-200 pt-5">
        <OverviewBlockHeader
          title="Top 3 Promo & Event"
          subtitle="Penawaran dan acara terbaru Sanghyang serta kompetitor"
          targetTab="promo"
          onSelectTab={onSelectTab}
          tabHref={tabHref}
        />

        <SnPromoFeedList
          items={topPromos}
          maxItems={3}
          emptyMessage="Belum ada promo atau event berjalan pada periode ini."
        />
      </section>

      {/* 5. Berita Terbaru (hanya tampil bila tab Berita terbuka bagi akun saat ini) */}
      {allowBeritaTab && (
        <section className="space-y-3 border-t border-cream-200 pt-5">
          <OverviewBlockHeader
            title="Berita Terbaru"
            subtitle="Kabar wilayah Anyer-Carita terbaru yang relevan"
            targetTab="berita"
            onSelectTab={onSelectTab}
            tabHref={tabHref}
          />

          {latestNews.length === 0 ? (
            <p className="text-xs text-navy-500">
              Belum ada berita terkait {cleanOverviewText(selectedOutletLabel)} pada periode ini.
            </p>
          ) : (
            <ul className="divide-y divide-cream-200">
              {latestNews.map((item, idx) => {
                const safeNewsUrl = safeHttpsUrl(item.url);
                const metaParts = [
                  cleanOverviewText(item.source),
                  fmtDateSafe(item.date),
                  item.location ? cleanOverviewText(item.location) : null,
                ].filter(Boolean);

                return (
                  <li key={`${item.date}-${item.title}-${idx}`} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h4 className="min-w-0 flex-1 text-sm font-semibold leading-snug text-navy-900">
                        {safeNewsUrl ? (
                          <a
                            href={safeNewsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-start gap-1 hover:underline"
                          >
                            <span>{cleanOverviewText(item.title)}</span>
                            <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-navy-500" aria-hidden />
                          </a>
                        ) : (
                          cleanOverviewText(item.title)
                        )}
                      </h4>
                      <span className="shrink-0 rounded-full bg-cream-200 px-2 py-0.5 text-[10px] font-semibold text-navy-700">
                        {cleanOverviewText(item.category, "Berita")}
                      </span>
                    </div>
                    {item.summary && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-navy-700">
                        {cleanOverviewText(item.summary)}
                      </p>
                    )}
                    <p className="text-[11px] text-navy-500">{metaParts.join(" · ")}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
