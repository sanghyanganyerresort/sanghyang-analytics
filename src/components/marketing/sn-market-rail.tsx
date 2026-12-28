"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, FileDown, Loader2, ShieldCheck } from "lucide-react";
import { SkeuoCard } from "@/components/skeuo/ui";
import {
  sanitizePublicText,
  type OutletChoice,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import { SnExtensionPanel, type UseSocialExtensionSyncResult } from "./sn-extension-panel";
import { SnLastUpdateDetails, SnUpdateAllButton } from "./sn-update-all";

export interface SnMarketRailProps {
  selectedOutlet: OutletChoice;
  selectedOutletLabel: string;
  rating: number | null;
  reviewCount: number | null;
  competitorCount: number | null;
  ownPromoCount: number | null;
  rivalPromoCount: number | null;
  newsCount: number | null;
  sentiment: {
    positive: number;
    neutral: number;
    negative: number;
    total: number;
  };
  executiveSummary?: string | null;
  lastSyncText: string;
  totalReviewsText?: string | null;
  extSync?: UseSocialExtensionSyncResult;
  onReloadData: () => void;
  onDownloadPdf: () => void;
  exportingPdf?: boolean;
  canDownloadPdf?: boolean;
  onOpenMethodology: () => void;
  canOpenMethodology?: boolean;
  actionMsg?: string | null;
  /** True untuk akun baca-saja (gm/direksi): menyembunyikan panel ekstensi & tombol Perbarui Semua Data. */
  readOnly?: boolean;
  className?: string;
}

function cleanText(value: string | null | undefined, fallback = "-"): string {
  const cleaned = sanitizePublicText(value ?? "").replace(/\u2014/g, "-").trim();
  return cleaned || fallback;
}

/**
 * Panel kanan sticky ala "Statistik Pasar" Pluang dalam 1 permukaan .skeuo-card Tampilan A:
 * 4 statistik nyata non-BPS (Rating, Kompetitor, Promo Aktif, Berita), spektrum sentimen tamu,
 * ringkasan eksekutif terlipat, status data + 1 panel ekstensi terpusat, dan tombol aksi cepat.
 */
export function SnMarketRail({
  selectedOutlet,
  selectedOutletLabel,
  rating,
  reviewCount,
  competitorCount,
  ownPromoCount,
  rivalPromoCount,
  newsCount,
  sentiment,
  executiveSummary,
  lastSyncText,
  totalReviewsText,
  extSync,
  onReloadData,
  onDownloadPdf,
  exportingPdf = false,
  canDownloadPdf = true,
  onOpenMethodology,
  canOpenMethodology = true,
  actionMsg,
  readOnly = false,
  className,
}: SnMarketRailProps) {
  const [summaryOpen, setSummaryOpen] = useState(false);

  const hasSentiment = sentiment.total > 0;
  const denom = sentiment.total || 1;
  const posPct = hasSentiment ? Math.round((sentiment.positive / denom) * 100) : 0;
  const negPct = hasSentiment ? Math.round((sentiment.negative / denom) * 100) : 0;
  const neuPct = hasSentiment ? Math.max(0, 100 - posPct - negPct) : 0;

  const hasPromoCounts = ownPromoCount !== null || rivalPromoCount !== null;
  const totalPromoCount = (ownPromoCount ?? 0) + (rivalPromoCount ?? 0);
  const cleanSummary = executiveSummary ? cleanText(executiveSummary, "") : "";

  return (
    <aside
      aria-label="Statistik pasar dan aksi cepat"
      className={cn("min-w-0 w-full xl:sticky xl:top-4 xl:w-[320px] xl:shrink-0", className)}
    >
      <SkeuoCard className="min-w-0 space-y-4 p-4">
        {/* 1. Statistik Pasar 2 kolom datar (4 metrik nyata non-BPS) */}
        <section className="space-y-3 border-b border-cream-200 pb-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-navy-900">Statistik Pasar</h3>
            <span className="truncate text-[11px] font-medium text-navy-500">{cleanText(selectedOutletLabel)}</span>
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
            <div className="min-w-0 border-b border-cream-200/80 pb-2">
              <dt className="text-[11px] text-navy-500">Rating</dt>
              <dd className="mt-0.5 break-words font-bold text-navy-900 [font-variant-numeric:tabular-nums]">
                {rating !== null && Number.isFinite(rating) ? `${rating.toLocaleString("id-ID")} / 5` : "Belum ada data"}
              </dd>
              {reviewCount !== null && Number.isFinite(reviewCount) && (
                <p className="break-words text-[10px] text-navy-500 [font-variant-numeric:tabular-nums]">
                  {reviewCount.toLocaleString("id-ID")} ulasan
                </p>
              )}
            </div>

            <div className="min-w-0 border-b border-cream-200/80 pb-2">
              <dt className="text-[11px] text-navy-500">Kompetitor</dt>
              <dd className="mt-0.5 break-words font-bold text-navy-900 [font-variant-numeric:tabular-nums]">
                {competitorCount !== null && Number.isFinite(competitorCount)
                  ? `${competitorCount.toLocaleString("id-ID")} aktif`
                  : "Belum ada data"}
              </dd>
              {competitorCount !== null && Number.isFinite(competitorCount) && (
                <p className="truncate text-[10px] text-navy-500">radius maks. 25 km</p>
              )}
            </div>

            <div className="min-w-0">
              <dt className="text-[11px] text-navy-500">Promo Aktif</dt>
              <dd className="mt-0.5 break-words font-bold text-navy-900 [font-variant-numeric:tabular-nums]">
                {hasPromoCounts ? totalPromoCount.toLocaleString("id-ID") : "Belum ada data"}
              </dd>
              {hasPromoCounts && (
                <p className="truncate text-[10px] text-navy-500 [font-variant-numeric:tabular-nums]">
                  Kita {(ownPromoCount ?? 0).toLocaleString("id-ID")} · Pesaing {(rivalPromoCount ?? 0).toLocaleString("id-ID")}
                </p>
              )}
            </div>

            <div className="min-w-0">
              <dt className="text-[11px] text-navy-500">Berita</dt>
              <dd className="mt-0.5 break-words font-bold text-navy-900 [font-variant-numeric:tabular-nums]">
                {newsCount !== null && Number.isFinite(newsCount)
                  ? `${newsCount.toLocaleString("id-ID")} kabar`
                  : "Belum ada data"}
              </dd>
              {newsCount !== null && Number.isFinite(newsCount) && (
                <p className="truncate text-[10px] text-navy-500">periode terpilih</p>
              )}
            </div>
          </dl>
        </section>

        {/* 2. Spektrum Sentimen Tamu */}
        <section className="space-y-1.5 border-b border-cream-200 pb-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-navy-800">Sentimen Tamu</span>
            {hasSentiment ? (
              <span className="break-words text-right text-[11px] font-semibold [font-variant-numeric:tabular-nums]">
                <span className="text-emerald-800">{posPct}% Pujian</span>
                <span className="mx-1 text-navy-400">·</span>
                <span className="text-ember-600">{negPct}% Keluhan</span>
              </span>
            ) : (
              <span className="text-[11px] text-navy-500">Belum ada data</span>
            )}
          </div>
          <div
            className="flex h-2 w-full overflow-hidden rounded-full bg-cream-200"
            role="img"
            aria-label={
              hasSentiment
                ? `Sentimen tamu: ${posPct}% positif, ${neuPct}% netral, ${negPct}% keluhan`
                : "Sentimen tamu belum ada data"
            }
          >
            {hasSentiment && (
              <>
                <div className="bg-emerald-700" style={{ width: `${posPct}%` }} />
                <div className="bg-navy-300" style={{ width: `${neuPct}%` }} />
                <div className="bg-ember-500" style={{ width: `${negPct}%` }} />
              </>
            )}
          </div>
          {hasSentiment && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-navy-500 [font-variant-numeric:tabular-nums]">
              <span>Positif {sentiment.positive.toLocaleString("id-ID")}</span>
              <span>Netral {sentiment.neutral.toLocaleString("id-ID")}</span>
              <span>Keluhan {sentiment.negative.toLocaleString("id-ID")}</span>
            </div>
          )}
        </section>

        {/* 3. Ringkasan Eksekutif terlipat */}
        <section className="space-y-2 border-b border-cream-200 pb-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-navy-900">Ringkasan Eksekutif</h4>
            {cleanSummary && (
              <button
                type="button"
                onClick={() => setSummaryOpen((open) => !open)}
                aria-expanded={summaryOpen}
                className="inline-flex items-center gap-1 font-semibold text-navy-800 hover:underline"
              >
                <span>{summaryOpen ? "Tutup" : "Buka"}</span>
                {summaryOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
              </button>
            )}
          </div>
          {cleanSummary ? (
            summaryOpen ? (
              <p className="leading-relaxed text-navy-700">{cleanSummary}</p>
            ) : (
              <p className="line-clamp-3 leading-relaxed text-navy-600">{cleanSummary}</p>
            )
          ) : (
            <p className="text-navy-500">Belum ada ringkasan pasar pada periode ini.</p>
          )}
        </section>

        {/* 4. Status Data & Ekstensi (1 lokasi terpusat) */}
        <section className="min-w-0 space-y-2.5 border-b border-cream-200 pb-3.5 text-xs">
          <h4 className="font-semibold text-navy-900">{readOnly ? "Status Data" : "Status Data & Ekstensi"}</h4>
          <div className="space-y-0.5 text-[11px] text-navy-600">
            <p>
              Diperbarui: <strong className="font-semibold text-navy-900">{cleanText(lastSyncText, "Belum ada catatan")}</strong>
            </p>
            {totalReviewsText && <p>{cleanText(totalReviewsText)}</p>}
          </div>
          <SnLastUpdateDetails />
          {!readOnly && extSync && (
            <SnExtensionPanel
              sync={extSync}
              compact
              outletKey={selectedOutlet}
              outletLabel={selectedOutletLabel}
            />
          )}
        </section>

        {/* 5. Aksi Cepat */}
        <section className="space-y-2">
          {!readOnly && (
            <div className="[&>div]:w-full [&>div>button]:w-full [&>div>button]:justify-center">
              <SnUpdateAllButton onFinished={onReloadData} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onDownloadPdf}
              disabled={exportingPdf || !canDownloadPdf}
              className="skeuo-pill-light inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
            >
              {exportingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileDown className="h-3.5 w-3.5" aria-hidden />}
              <span>{exportingPdf ? "Membuat..." : "Unduh PDF"}</span>
            </button>
            <button
              type="button"
              onClick={onOpenMethodology}
              disabled={!canOpenMethodology}
              className="skeuo-pill-light inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-navy-700" aria-hidden />
              <span>Metodologi</span>
            </button>
          </div>

          {actionMsg && (
            <p role="status" className="rounded-xl bg-cream-100 px-3 py-2 text-[11px] font-medium text-navy-800">
              {cleanText(actionMsg)}
            </p>
          )}
        </section>
      </SkeuoCard>
    </aside>
  );
}
