"use client";

import { Building2, Fish, Headphones, Hotel, Mic2, Sparkles, Star, Utensils, type LucideIcon } from "lucide-react";
import { SkeuoCard } from "@/components/skeuo/ui";
import { OUTLET_TABS, type OutletChoice, type SnOutletInfo, type SnSummary } from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";

export const OUTLET_ICONS: Record<OutletChoice, LucideIcon> = {
  all: Building2,
  "sunset-grill": Fish,
  "dragon-beach-club": Headphones,
  resort: Hotel,
  dbistro: Utensils,
  dbar: Mic2,
  dspa: Sparkles,
};

export interface SnOutletSelectorProps {
  selectedOutlet: OutletChoice;
  outlets?: SnOutletInfo[];
  summary?: SnSummary | null;
  onSelectOutlet: (key: OutletChoice) => void;
  outletKeys?: OutletChoice[];
  /** "cards" (bawaan untuk StrategyView) atau "compact" (1 baris chip horizontal gaya Pluang). */
  variant?: "compact" | "cards";
  /** Label angka singkat per outlet opsional untuk mode "compact" (mis. jumlah postingan di Media Sosial). */
  badgeByOutlet?: Partial<Record<OutletChoice, string>>;
  ariaLabel?: string;
  eyebrow?: string;
  title?: string;
  description?: string;
  titleId?: string;
  gridClassName?: string;
}

/**
 * Pemilih unit bisnis Sanghyang: mode "cards" (grid 7 kartu) atau mode "compact" (1 baris chip horizontal ramping).
 */
export function SnOutletSelector({
  selectedOutlet,
  outlets = [],
  summary = null,
  onSelectOutlet,
  outletKeys,
  variant = "cards",
  badgeByOutlet,
  ariaLabel = "Pilih unit bisnis Sanghyang",
  eyebrow = "Unit Bisnis Sanghyang",
  title = "Pilih unit bisnis yang ingin dianalisis",
  description = "Klik salah satu outlet di bawah untuk menyesuaikan seluruh urutan analisis 5 langkah.",
  titleId,
  gridClassName = "grid-cols-2 sm:grid-cols-4 lg:grid-cols-7",
}: SnOutletSelectorProps) {
  const activeOutlet = outlets.find((o) => o.key === selectedOutlet);
  const tabs = outletKeys ? OUTLET_TABS.filter((t) => outletKeys.includes(t.key)) : OUTLET_TABS;

  if (variant === "compact") {
    return (
      <div
        role="group"
        aria-label={ariaLabel}
        className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap lg:flex-wrap lg:overflow-visible"
      >
        {tabs.map((ot) => {
          const isSelected = selectedOutlet === ot.key;
          const outletData = outlets.find((o) => o.key === ot.key);
          const Icon = OUTLET_ICONS[ot.key];
          const customBadge = badgeByOutlet?.[ot.key];

          let metricNode: React.ReactNode = null;
          if (customBadge) {
            metricNode = (
              <span className={cn("text-[11px] tabular-nums", isSelected ? "text-cream-200" : "text-navy-500")}>
                {customBadge}
              </span>
            );
          } else if (ot.key === "all") {
            if (summary?.syncStatus && summary.syncStatus.totalReviews > 0) {
              metricNode = (
                <span className={cn("text-[11px] tabular-nums", isSelected ? "text-cream-200" : "text-navy-500")}>
                  {summary.syncStatus.totalReviews.toLocaleString("id-ID")}
                </span>
              );
            }
          } else if (outletData && outletData.rating !== null) {
            metricNode = (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums",
                  isSelected ? "text-lemon" : "text-navy-600",
                )}
              >
                {outletData.rating.toLocaleString("id-ID", { maximumFractionDigits: 1 })}
                <Star className="h-3 w-3 fill-current" aria-hidden />
              </span>
            );
          } else if (outletData && outletData.reviewCount > 0) {
            metricNode = (
              <span className={cn("text-[11px] tabular-nums", isSelected ? "text-cream-200" : "text-navy-500")}>
                {outletData.reviewCount.toLocaleString("id-ID")}
              </span>
            );
          }

          return (
            <button
              key={ot.key}
              type="button"
              onClick={() => onSelectOutlet(ot.key)}
              aria-pressed={isSelected}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap",
                isSelected
                  ? "skeuo-pill-dark"
                  : "border border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:bg-cream-50",
              )}
            >
              {isSelected ? (
                <span className="h-2 w-2 shrink-0 rounded-full bg-lemon" aria-hidden />
              ) : (
                <Icon className="h-3.5 w-3.5 shrink-0 text-navy-500" aria-hidden />
              )}
              <span>{ot.label}</span>
              {metricNode}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <SkeuoCard className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cream-300 pb-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-navy-500">{eyebrow}</p>
          <h3 id={titleId} className="mt-0.5 text-lg font-semibold text-navy-900">
            {title}
          </h3>
          <p className="text-xs text-navy-600">{description}</p>
        </div>

        {activeOutlet && (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-cream-300 bg-cream-50 px-3.5 py-1.5 text-xs">
            <span className="font-medium text-navy-600">Sedang Aktif:</span>
            <span className="font-bold text-navy-900">{activeOutlet.name}</span>
            <span className="inline-flex items-center gap-1 rounded-lg border border-cream-300 bg-white px-2 py-0.5 font-bold text-navy-900">
              <Star className="h-3 w-3 fill-amber-500 text-amber-500" aria-hidden />
              <span className="tabular-nums">
                {activeOutlet.rating === null ? "—" : activeOutlet.rating.toLocaleString("id-ID")}/5 (
                {activeOutlet.reviewCount.toLocaleString("id-ID")} ulasan)
              </span>
            </span>
          </div>
        )}
      </div>

      <div className={cn("grid gap-2.5", gridClassName)}>
        {tabs.map((ot) => {
          const isSelected = selectedOutlet === ot.key;
          const outletData = outlets.find((o) => o.key === ot.key);
          const Icon = OUTLET_ICONS[ot.key];

          return (
            <button
              key={ot.key}
              type="button"
              onClick={() => onSelectOutlet(ot.key)}
              aria-pressed={isSelected}
              className={cn(
                "flex flex-col items-center justify-center rounded-2xl p-3 text-center transition-all",
                isSelected
                  ? "border-2 border-navy-900 bg-navy-900 text-cream-50 shadow-sm"
                  : "border border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:bg-cream-50",
              )}
            >
              <div
                className={cn(
                  "rounded-xl p-2",
                  isSelected ? "bg-white/15 text-cream-50" : "bg-cream-100 text-navy-800",
                )}
              >
                <Icon className="h-5 w-5" aria-hidden />
              </div>
              <span className={cn("mt-2 text-xs font-bold leading-tight", isSelected ? "text-white" : "text-navy-900")}>
                {ot.label}
              </span>
              <span className={cn("mt-1 text-[10px]", isSelected ? "text-cream-200" : "text-navy-500")}>
                {ot.key === "all"
                  ? summary?.syncStatus
                    ? `${summary.syncStatus.totalReviews.toLocaleString("id-ID")} Ulasan`
                    : "Semua"
                  : outletData
                    ? `${outletData.rating === null ? "—" : outletData.rating.toLocaleString("id-ID")} · ${outletData.reviewCount.toLocaleString("id-ID")} ulasan`
                    : "Unit"}
              </span>
            </button>
          );
        })}
      </div>
    </SkeuoCard>
  );
}
