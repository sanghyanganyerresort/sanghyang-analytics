"use client";

import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Minus, Star } from "lucide-react";
import {
  OUTLET_TABS,
  type OutletChoice,
  type SnOutletInfo,
  type SnSummary,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import { OUTLET_ICONS, SnOutletSelector } from "./sn-outlet-selector";

export interface SnEntityHeaderMetric {
  label: string;
  value: string;
  hint?: string;
}

export interface SnEntityHeaderVerdict {
  label: string;
  detail?: string;
  tone: "good" | "warn" | "bad" | "neutral";
}

export interface SnEntityHeaderProps {
  selectedOutlet: OutletChoice;
  sectionLabel?: string;
  title?: string;
  subtitle?: string | null;
  periodLabel?: string | null;
  rating: number | null;
  /** Teks utama pengganti opsional (bila kosong menampilkan "<rating> / 5" atau "Belum ada data"). */
  ratingLabel?: string | null;
  ratingCaption?: string | null;
  verdict?: SnEntityHeaderVerdict | null;
  /** Paling banyak 4 angka kontekstual datar 2x2 tanpa kotak (Ulasan, Kompetitor, Promo, Berita). */
  metrics: readonly SnEntityHeaderMetric[];
  /** Bila diisi bersama outlets, merender SnOutletSelector variant="compact" langsung di header. */
  outlets?: SnOutletInfo[];
  summary?: SnSummary | null;
  onSelectOutlet?: (key: OutletChoice) => void;
  outletKeys?: OutletChoice[];
  /** Opsional untuk mengganti slot pemilih outlet bawaan. */
  outletSlot?: ReactNode;
  /** Slot tombol aksi ringkas di pojok kanan atas baris jejak lokasi (mis. Perbarui Data, Unduh PDF, Status). */
  actionsSlot?: ReactNode;
  /** Slot bilah tab bawah (SnUnderlineTabs). */
  tabsSlot?: ReactNode;
  className?: string;
}

const VERDICT_TONE: Record<SnEntityHeaderVerdict["tone"], string> = {
  good: "bg-emerald-50 text-emerald-800 border border-emerald-200",
  warn: "bg-amber-50 text-amber-900 border border-amber-200",
  bad: "bg-ember-50 text-ember-600 border border-ember-100",
  neutral: "bg-cream-200 text-navy-700 border border-cream-300",
};

function cleanDisplay(value: string | null | undefined, fallback = "-"): string {
  const text = (value ?? "").replace(/\u2014/g, "-").trim();
  return text || fallback;
}

/**
 * Header entitas ringkas gaya Pluang versi Tampilan A: breadcrumb, strip pemilih outlet,
 * judul entitas berikon, baris skor utama + grid 2x2 angka kontekstual datar, dan slot underline tab.
 */
export function SnEntityHeader({
  selectedOutlet,
  sectionLabel = "Insight Pasar",
  title,
  subtitle,
  periodLabel,
  rating,
  ratingLabel,
  ratingCaption,
  verdict,
  metrics,
  outlets = [],
  summary = null,
  onSelectOutlet,
  outletKeys,
  outletSlot,
  actionsSlot,
  tabsSlot,
  className,
}: SnEntityHeaderProps) {
  const tabMeta = OUTLET_TABS.find((t) => t.key === selectedOutlet);
  const entityTitle = cleanDisplay(title ?? tabMeta?.label, "Semua Outlet");
  const entitySubtitle = subtitle === undefined ? tabMeta?.desc : subtitle;
  const Icon = OUTLET_ICONS[selectedOutlet];
  const visibleMetrics = metrics.slice(0, 4);

  return (
    <header className={cn("min-w-0 space-y-3", className)}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-navy-500">
        <nav aria-label="Jejak lokasi" className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span>Marketing</span>
          <span aria-hidden>/</span>
          <span>{cleanDisplay(sectionLabel)}</span>
          <span aria-hidden>/</span>
          <span className="font-semibold text-navy-900">{entityTitle}</span>
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          {periodLabel && (
            <span className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-navy-700">
              Periode: <strong className="font-semibold text-navy-900">{cleanDisplay(periodLabel)}</strong>
            </span>
          )}
          {actionsSlot}
        </div>
      </div>

      {outletSlot ? (
        outletSlot
      ) : onSelectOutlet ? (
        <SnOutletSelector
          variant="compact"
          selectedOutlet={selectedOutlet}
          outlets={outlets}
          summary={summary}
          onSelectOutlet={onSelectOutlet}
          outletKeys={outletKeys}
        />
      ) : null}

      <div className="flex min-w-0 flex-col gap-3 border-t border-cream-200 pt-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-cream-300 bg-cream-100 text-navy-900 shadow-[inset_0_1px_0_#fff]">
              <Icon className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-xl font-semibold tracking-tight text-navy-900 sm:text-2xl">{entityTitle}</h2>
              {entitySubtitle && <p className="truncate text-xs text-navy-600">{cleanDisplay(entitySubtitle)}</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-baseline gap-1.5">
              {(rating !== null && Number.isFinite(rating)) || !ratingLabel ? (
                <Star className="h-5 w-5 shrink-0 self-center fill-amber-500 text-amber-500" aria-hidden />
              ) : null}
              <span className="text-2xl font-bold tracking-tight text-navy-900 sm:text-3xl [font-variant-numeric:tabular-nums]">
                {ratingLabel
                  ? cleanDisplay(ratingLabel)
                  : rating !== null && Number.isFinite(rating)
                    ? `${rating.toLocaleString("id-ID")} / 5`
                    : "Belum ada data"}
              </span>
              {ratingCaption && <span className="text-xs text-navy-500">{cleanDisplay(ratingCaption)}</span>}
            </div>

            {verdict && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                  VERDICT_TONE[verdict.tone],
                )}
              >
                {verdict.tone === "good" ? (
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
                ) : verdict.tone === "bad" ? (
                  <ArrowDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
                ) : (
                  <Minus className="h-3.5 w-3.5 shrink-0" aria-hidden />
                )}
                <span>{cleanDisplay(verdict.label)}</span>
                {verdict.detail && <span className="font-normal opacity-90">· {cleanDisplay(verdict.detail)}</span>}
              </span>
            )}
          </div>
        </div>

        {visibleMetrics.length > 0 && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-cream-200 pt-2.5 text-xs sm:gap-x-6 lg:min-w-[290px] lg:border-t-0 lg:pt-0">
            {visibleMetrics.map((m) => (
              <div
                key={m.label}
                className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2"
              >
                <dt className="text-navy-500 sm:shrink-0">{cleanDisplay(m.label)}</dt>
                <dd
                  className="min-w-0 break-words font-semibold text-navy-900 sm:text-right [font-variant-numeric:tabular-nums]"
                  title={m.hint}
                >
                  {cleanDisplay(m.value)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {tabsSlot && <div className="pt-1">{tabsSlot}</div>}
    </header>
  );
}
