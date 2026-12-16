"use client";

import { ExternalLink } from "lucide-react";
import {
  PROMOTION_TYPES,
  PROMOTION_TYPE_INFO,
  isPromoEvent,
  isPromotionType,
  ownPromoSourceSummary,
  promoPeriodText,
  promoPriceDiscountText,
  promotionTypeLabel,
  type SnRadarPromo,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import { sanitizePublicText } from "./sn-competitor-detail-modal";

export { ownPromoSourceSummary };
export { SnFnbDetailModal, SnHotelDetailModal, SnPhotoGalleryModal } from "./sn-competitor-detail-modal";

const SOURCE_LABEL: Record<string, string> = {
  website: "Situs resmi",
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
};

const STATUS_LABEL: Record<string, string> = {
  active: "Aktif",
  upcoming: "Segera datang",
  expired: "Berakhir",
};

const RAW_POST_TITLE_PREFIX = /^\[(REELS|FEED|CAROUSEL|TIKTOK_VIDEO|STORY)\]\s*/i;
const OUR_VERSION_SPLIT = "\nVersi kita: ";

/** Mengurai teks bersih judul dan isi promo (membuka JSON takarir sosmed & membuang usulan "Versi kita"). */
export function extractPromoPlainText(item: Pick<SnRadarPromo, "title" | "description">): { title: string; body: string } {
  const title = sanitizePublicText((item.title ?? "").replace(RAW_POST_TITLE_PREFIX, "").trim());
  let body = (item.description ?? "").trim();
  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as { caption?: unknown };
      if (typeof parsed.caption === "string") body = parsed.caption.trim();
    } catch {
      // Biarkan isi mentah bila bukan JSON takarir valid.
    }
  }
  body = sanitizePublicText((body.split(OUR_VERSION_SPLIT)[0] ?? "").trim());
  return { title, body };
}

/**
 * Tabel promo/event dengan kolom selaras laporan PDF:
 * Tempat | Judul Promo/Event | Kategori Promosi (untuk promo) | Periode | Harga / Diskon | Sumber.
 */
export function SnPromoTable({
  items,
  kind,
  caption,
  showDescription = false,
}: {
  items: SnRadarPromo[];
  kind: "promo" | "event";
  caption: string;
  showDescription?: boolean;
}) {
  const shownTypes =
    kind === "promo" ? PROMOTION_TYPES.filter((t) => items.some((p) => p.promotionType === t)) : [];
  const showPriceCol = kind === "promo" || items.some((p) => feedPriceLabel(p) !== null);

  return (
    <div>
      <div className="relative overflow-x-auto">
        <table className="table-compact w-full min-w-[42rem] text-left text-xs">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Tempat</th>
              <th scope="col">{kind === "promo" ? "Judul Promo" : "Judul Event"}</th>
              {kind === "promo" && <th scope="col">Kategori Promosi</th>}
              <th scope="col">Periode</th>
              {showPriceCol && <th scope="col">Harga / Diskon</th>}
              <th scope="col">Sumber</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {items.map((p) => {
              const { title, body } = extractPromoPlainText(p);
              const sources = p.sources?.length
                ? p.sources
                : p.sourceUrl
                  ? [{ platform: p.platform, url: p.sourceUrl, label: p.source }]
                  : [];
              const views = p.metrics?.views ?? 0;
              const likes = p.metrics?.likes ?? 0;
              return (
                <tr key={p.id}>
                  <td className="!align-top font-semibold text-navy-900">{p.competitorName}</td>
                  <td className="!align-top">
                    <span className="font-medium text-navy-900">{title}</span>
                    {showDescription && body && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-navy-600">{body}</p>
                    )}
                  </td>
                  {kind === "promo" && (
                    <td className="!align-top text-navy-800">
                      <span title={isPromotionType(p.promotionType) ? PROMOTION_TYPE_INFO[p.promotionType].definition : undefined}>
                        {promotionTypeLabel(p.promotionType)}
                      </span>
                    </td>
                  )}
                  <td className="!align-top text-navy-600">
                    {STATUS_LABEL[p.status] ?? p.status} · {promoPeriodText(p)}
                  </td>
                  {showPriceCol && (
                    <td className="!align-top whitespace-nowrap font-semibold text-navy-900">
                      <span className="tabular-nums">{feedPriceLabel(p) ?? "-"}</span>
                    </td>
                  )}
                  <td className="!align-top">
                    {sources.length > 0 ? (
                      <span className="flex flex-col gap-0.5">
                        {sources.map((s) => (
                          <a
                            key={s.url}
                            href={s.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex max-w-full items-center gap-0.5 font-semibold text-navy-800 underline hover:text-navy-950"
                          >
                            {SOURCE_LABEL[s.platform] ?? s.label ?? s.platform}
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                            <span className="sr-only">(membuka tab baru)</span>
                          </a>
                        ))}
                      </span>
                    ) : (
                      <span className="text-navy-500">{p.source || "Tanpa tautan sumber"}</span>
                    )}
                    {(views > 0 || likes > 0) && (
                      <span className="mt-0.5 block text-[11px] text-navy-500">
                        {[
                          views > 0 ? `${views.toLocaleString("id-ID")} tayangan` : null,
                          likes > 0 ? `${likes.toLocaleString("id-ID")} suka` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shownTypes.length > 0 && (
        <dl className="mt-2.5 space-y-0.5 border-t border-cream-200 pt-2 text-[11px] text-navy-600">
          {shownTypes.map((t) => (
            <div key={t}>
              <dt className="inline font-semibold text-navy-900">{PROMOTION_TYPE_INFO[t].label}:</dt>{" "}
              <dd className="inline">{PROMOTION_TYPE_INFO[t].definition}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function cleanFeedText(value: string | null | undefined, fallback = "Belum ada data"): string {
  const cleaned = sanitizePublicText(value ?? "").replace(/\u2014/g, "-").trim();
  return cleaned && cleaned !== "-" ? cleaned : fallback;
}

function feedPriceLabel(item: Pick<SnRadarPromo, "price" | "discount" | "discountText">): string | null {
  const raw = promoPriceDiscountText(item);
  if (!raw || raw === "—") return null;
  const cleaned = sanitizePublicText(raw).replace(/\u2014/g, "-").trim();
  if (!cleaned || cleaned === "-" || /^belum ada data$/i.test(cleaned)) return null;
  return cleaned;
}

function feedCategoryLabel(item: SnRadarPromo): string {
  if (isPromoEvent(item)) {
    const rawCat = sanitizePublicText(item.category ?? "").replace(/\u2014/g, "-").trim();
    if (rawCat && !/^(event|promo|lainnya|umum|general|-)$/i.test(rawCat)) return rawCat;
    return "Acara terjadwal";
  }
  if (isPromotionType(item.promotionType)) return PROMOTION_TYPE_INFO[item.promotionType].label;
  return "Penawaran umum";
}

export interface SnPromoFeedListProps {
  items: readonly SnRadarPromo[];
  showDescription?: boolean;
  maxItems?: number;
  compact?: boolean;
  emptyMessage?: string;
  className?: string;
}

/**
 * Daftar baris kronologis promo & event bergaya "Aksi Korporasi" Pluang dengan warna Tampilan A:
 * desktop 2 zona (kiri lencana + judul + harga/diskon bila ada, kanan 4 kolom metadata label-di-atas);
 * ponsel 390px atau mode compact (perbandingan 2 kolom) bertumpuk menjadi header baris + grid 2x2.
 */
export function SnPromoFeedList({
  items,
  showDescription = false,
  maxItems,
  compact = false,
  emptyMessage = "Belum ada promo atau event pada periode dan saringan ini.",
  className,
}: SnPromoFeedListProps) {
  const visibleItems = typeof maxItems === "number" ? items.slice(0, maxItems) : items;

  if (visibleItems.length === 0) {
    return (
      <p className={cn("rounded-2xl border border-cream-200 bg-cream-50 px-4 py-6 text-center text-xs text-navy-600", className)}>
        {cleanFeedText(emptyMessage)}
      </p>
    );
  }

  return (
    <div className={cn("min-w-0 space-y-2.5", className)}>
      {visibleItems.map((p) => {
        const { title, body } = extractPromoPlainText(p);
        const isOwn = Boolean(p.isOwn || /^sanghyang\b/i.test(p.competitorName));
        const eventItem = isPromoEvent(p);
        const rawSources = p.sources?.length
          ? p.sources
          : p.sourceUrl
            ? [{ platform: p.platform, url: p.sourceUrl, label: p.source }]
            : [];
        const safeSources = rawSources
          .map((s) => ({ ...s, safeUrl: safeHttpsUrl(s.url) }))
          .filter((s): s is typeof s & { safeUrl: string } => Boolean(s.safeUrl));

        const views = typeof p.metrics?.views === "number" && p.metrics.views > 0 ? p.metrics.views : 0;
        const likes = typeof p.metrics?.likes === "number" && p.metrics.likes > 0 ? p.metrics.likes : 0;
        const statusText = STATUS_LABEL[p.status] ?? cleanFeedText(p.status, "Aktif");
        const periodText = cleanFeedText(promoPeriodText(p), "Belum ada data");
        const priceText = feedPriceLabel(p);
        const categoryText = feedCategoryLabel(p);
        const categoryTitle =
          !eventItem && isPromotionType(p.promotionType) ? PROMOTION_TYPE_INFO[p.promotionType].definition : undefined;

        return (
          <article
            key={p.id}
            className="min-w-0 rounded-2xl border border-cream-300 bg-white px-4 py-3"
          >
            <div
              className={cn(
                "grid min-w-0 grid-cols-1 gap-3",
                !compact && "xl:grid-cols-[minmax(0,36%)_minmax(0,64%)] xl:items-center xl:gap-5",
              )}
            >
              {/* Zona kiri: lencana pihak + judul promo/event + harga/diskon (disembunyikan bila kosong) */}
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold",
                      isOwn
                        ? "border border-navy-900/15 bg-lemon text-navy-900"
                        : "bg-cream-200 text-navy-700",
                    )}
                  >
                    {isOwn ? "Sanghyang" : "Kompetitor"}
                  </span>
                  <span className="inline-flex items-center rounded-full border border-cream-300 bg-cream-50 px-2 py-0.5 text-[10px] font-semibold text-navy-700">
                    {eventItem ? "Event" : "Promo"}
                  </span>
                </div>

                <h4 className="break-words text-sm font-semibold leading-snug text-navy-900">
                  {cleanFeedText(title, "Tanpa judul")}
                </h4>

                {showDescription && body && (
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-navy-600">{body}</p>
                )}

                {priceText && (
                  <p className="break-words pt-0.5 text-sm font-bold text-navy-900 [font-variant-numeric:tabular-nums]">
                    {priceText}
                  </p>
                )}
              </div>

              {/* Zona kanan: 4 kolom metadata label-di-atas (2x2 di layar sedang/ponsel atau mode compact) */}
              <dl
                className={cn(
                  "grid min-w-0 grid-cols-2 gap-x-4 gap-y-2.5 border-t border-cream-200 pt-2.5 text-xs",
                  !compact && "xl:grid-cols-4 xl:border-t-0 xl:pt-0",
                )}
              >
                <div className="min-w-0">
                  <dt className="text-[11px] text-navy-500 underline decoration-dotted decoration-cream-400 underline-offset-4">
                    Tempat
                  </dt>
                  <dd className="mt-1 break-words font-semibold text-navy-900">
                    {cleanFeedText(p.competitorName)}
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11px] text-navy-500 underline decoration-dotted decoration-cream-400 underline-offset-4">
                    Kategori
                  </dt>
                  <dd className="mt-1 break-words font-semibold text-navy-800" title={categoryTitle}>
                    {categoryText}
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11px] text-navy-500 underline decoration-dotted decoration-cream-400 underline-offset-4">
                    Status &amp; Periode
                  </dt>
                  <dd className="mt-1 break-words text-navy-700">
                    <span className="font-semibold text-navy-900">{statusText}</span>
                    <span className="block text-[11px] text-navy-600">{periodText}</span>
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11px] text-navy-500 underline decoration-dotted decoration-cream-400 underline-offset-4">
                    Sumber
                  </dt>
                  <dd className="mt-1 min-w-0 space-y-0.5">
                    {safeSources.length > 0 ? (
                      <div className="flex flex-col gap-0.5">
                        {safeSources.map((s) => (
                          <a
                            key={s.safeUrl}
                            href={s.safeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex max-w-full items-center gap-0.5 font-semibold text-navy-800 underline hover:text-navy-950"
                          >
                            <span className="truncate">{SOURCE_LABEL[s.platform] ?? cleanFeedText(s.label ?? s.platform)}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                            <span className="sr-only">(membuka tab baru)</span>
                          </a>
                        ))}
                      </div>
                    ) : (
                      <span className="block break-words text-navy-600">
                        {cleanFeedText(p.source || SOURCE_LABEL[p.platform] || "Tanpa tautan sumber")}
                      </span>
                    )}
                    {(views > 0 || likes > 0) && (
                      <span className="block break-words text-[11px] text-navy-500 [font-variant-numeric:tabular-nums]">
                        {[
                          views > 0 ? `${views.toLocaleString("id-ID")} tayangan` : null,
                          likes > 0 ? `${likes.toLocaleString("id-ID")} suka` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </div>
          </article>
        );
      })}
    </div>
  );
}
