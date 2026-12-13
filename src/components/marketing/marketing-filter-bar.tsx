"use client";

import { useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarRange, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { Bars } from "@/components/ui/bars";
import { DateInputID } from "@/components/ui/date-input-id";
import { formatDateID } from "@/lib/format-date";
import { cn } from "@/lib/utils";

const FIELD =
  "h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-navy-600 focus:outline-none focus:ring-2 focus:ring-navy-100";

const COMPACT_FIELD =
  "h-9 w-full min-w-0 rounded-lg border border-cream-300 bg-white px-2 text-xs text-navy-900 focus:border-navy-600 focus:outline-none focus:ring-2 focus:ring-navy-100 sm:w-[132px]";

const SECTIONS_WITH_VIEW = new Set(["insight-pasar", "media-sosial", "iklan"]);
const SECTIONS_WITH_OUTLET = new Set(["insight-pasar", "strategy"]);
const SECTIONS_WITH_TAB = new Set(["media-sosial"]);

/**
 * Menyusun parameter URL filter periode Marketing.
 * Tab Google Ads lama (`bagian=google`) tidak menempelkan `lihat` lama seperti `lihat=chat`,
 * sedangkan tab Iklan terpadu (`bagian=iklan`) mempertahankan `lihat=google|tiktok` dan Media Sosial mempertahankan `tab`.
 */
export function buildMarketingFilterParams({
  section,
  view,
  outlet,
  tab,
  range,
}: {
  section: string;
  view?: string | null;
  outlet?: string | null;
  tab?: string | null;
  range?: { startDate: string; endDate: string } | null;
}): URLSearchParams {
  const params = new URLSearchParams();
  const normalizedSection = section || "insight-pasar";
  params.set("bagian", normalizedSection);
  if (view && SECTIONS_WITH_VIEW.has(normalizedSection)) {
    params.set("lihat", view);
  }
  if (outlet && SECTIONS_WITH_OUTLET.has(normalizedSection)) {
    params.set("outlet", outlet);
  }
  if (tab && SECTIONS_WITH_TAB.has(normalizedSection)) {
    params.set("tab", tab);
  }
  if (range) {
    params.set("startDate", range.startDate);
    params.set("endDate", range.endDate);
  }
  return params;
}

/** true bila nilai input tanggal diubah dan belum ditekan Terapkan. */
export function hasUnappliedDateRange(
  draftStart: string,
  draftEnd: string,
  activeStart: string,
  activeEnd: string,
): boolean {
  return draftStart !== activeStart || draftEnd !== activeEnd;
}

/**
 * Filter periode global halaman Marketing (gaya selaras DashboardFilterBar).
 * Membaca parameter URL aktif (`bagian`, `lihat`, `outlet`, `tab`) agar pilihan tab dan outlet
 * tetap dipertahankan saat filter tanggal diterapkan atau direset di seluruh tab.
 */
export function MarketingFilterBar({
  section,
  view,
  outlet,
  tab,
  activeStartDate,
  activeEndDate,
  isCustomRange,
  maxDate,
  compact = false,
}: {
  section: string;
  view?: string;
  outlet?: string;
  tab?: string;
  activeStartDate: string;
  activeEndDate: string;
  isCustomRange: boolean;
  maxDate: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const currentParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [startDate, setStartDate] = useState(activeStartDate);
  const [endDate, setEndDate] = useState(activeEndDate);
  const [error, setError] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const isDirty = hasUnappliedDateRange(startDate, endDate, activeStartDate, activeEndDate);

  const buildBaseParams = (range?: { startDate: string; endDate: string } | null) =>
    buildMarketingFilterParams({
      section: currentParams.get("bagian") ?? section,
      view: currentParams.get("lihat") ?? view,
      outlet: currentParams.get("outlet") ?? outlet,
      tab: currentParams.get("tab") ?? tab,
      range,
    });

  const navigate = (params: URLSearchParams) =>
    startTransition(() => {
      router.push(`/marketing?${params.toString()}`, { scroll: false });
    });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!startDate || !endDate) {
      setError("Isi tanggal awal dan tanggal akhir terlebih dahulu.");
      return;
    }
    if (startDate > endDate) {
      setError("Tanggal awal tidak boleh lebih besar dari tanggal akhir.");
      return;
    }
    setError(null);
    setMobileOpen(false);
    navigate(buildBaseParams({ startDate, endDate }));
  }

  function handleReset() {
    setError(null);
    setMobileOpen(false);
    navigate(buildBaseParams(null));
  }

  if (compact) {
    return (
      <div aria-busy={pending} className="min-w-0 max-w-full w-full space-y-1.5 sm:w-auto">
        <div className="flex items-center justify-between gap-2 sm:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-expanded={mobileOpen}
            className={cn(
              "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border bg-cream-50 px-3 py-1.5 text-xs font-semibold text-navy-800",
              isDirty
                ? "border-amber-400 ring-1 ring-amber-400"
                : isCustomRange
                  ? "border-navy-900"
                  : "border-cream-300",
            )}
          >
            <CalendarRange className="h-3.5 w-3.5 shrink-0 text-navy-700" aria-hidden />
            <span className="truncate">
              Periode: {formatDateID(activeStartDate)} - {formatDateID(activeEndDate)}
            </span>
            {mobileOpen ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-navy-600" aria-hidden />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-navy-600" aria-hidden />
            )}
          </button>
          {isCustomRange && (
            <button
              type="button"
              onClick={handleReset}
              className="skeuo-pill-light inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              Reset
            </button>
          )}
        </div>

        <form
          onSubmit={handleSubmit}
          className={cn(
            "min-w-0 max-w-full flex-wrap items-center gap-2 rounded-2xl border border-cream-300 bg-cream-50/90 p-2.5 sm:flex sm:rounded-full sm:px-3 sm:py-1.5 xl:flex-nowrap",
            mobileOpen ? "flex" : "hidden sm:flex",
          )}
        >
          <span className="hidden items-center gap-1.5 text-xs font-semibold text-navy-700 lg:inline-flex">
            <CalendarRange className="h-4 w-4 text-navy-700" aria-hidden />
            Periode
          </span>
          <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
            <DateInputID
              value={startDate}
              max={maxDate}
              onChange={(next) => setStartDate(next)}
              aria-label="Dari tanggal"
              wrapperClassName="min-w-0 flex-1 sm:flex-none"
              className={`${COMPACT_FIELD} w-full sm:w-36`}
            />
            <span className="text-xs text-navy-500">s.d.</span>
            <DateInputID
              value={endDate}
              max={maxDate}
              onChange={(next) => setEndDate(next)}
              aria-label="Sampai tanggal"
              wrapperClassName="min-w-0 flex-1 sm:flex-none"
              className={`${COMPACT_FIELD} w-full sm:w-36`}
            />
          </div>
          <div className="flex w-full items-center gap-1.5 sm:w-auto">
            <button
              type="submit"
              disabled={pending}
              className={cn(
                "skeuo-pill-dark inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold hover:brightness-125 disabled:opacity-70 sm:flex-none",
                isDirty && "ring-2 ring-amber-400 ring-offset-1",
              )}
            >
              {pending ? <Bars className="h-3.5 w-3.5" /> : null}
              {pending ? "Memuat…" : "Terapkan"}
            </button>
            {isCustomRange && (
              <button
                type="button"
                onClick={handleReset}
                className="skeuo-pill-light hidden h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold sm:inline-flex"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                Reset
              </button>
            )}
          </div>
        </form>

        {isDirty && (
          <p className="text-[11px] font-semibold text-amber-900 sm:text-right">
            Perubahan tanggal belum diterapkan · tekan Terapkan
          </p>
        )}

        {error && (
          <p role="alert" className="text-xs font-medium text-red-700 sm:text-right">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      aria-busy={pending}
      className="skeuo-card flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
    >
      <form onSubmit={handleSubmit} className="flex w-full flex-wrap items-center gap-3 lg:w-auto">
        <span className="inline-flex items-center gap-2 text-base font-semibold text-slate-800">
          <CalendarRange className="h-5 w-5 text-navy-700" aria-hidden />
          Periode
        </span>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <DateInputID
            value={startDate}
            max={maxDate}
            onChange={(next) => setStartDate(next)}
            aria-label="Dari tanggal"
            wrapperClassName="flex-1 sm:flex-none"
            className={`${FIELD} w-full sm:w-40`}
          />
          <span className="text-base text-slate-500">s.d.</span>
          <DateInputID
            value={endDate}
            max={maxDate}
            onChange={(next) => setEndDate(next)}
            aria-label="Sampai tanggal"
            wrapperClassName="flex-1 sm:flex-none"
            className={`${FIELD} w-full sm:w-40`}
          />
        </div>
        <button
          type="submit"
          disabled={pending}
          className={cn(
            "skeuo-pill-dark inline-flex h-11 min-w-28 items-center justify-center gap-2 rounded-full px-5 text-base font-semibold hover:brightness-125 disabled:opacity-70",
            isDirty && "ring-2 ring-amber-400 ring-offset-1",
          )}
        >
          {pending ? <Bars className="h-4 w-4" /> : null}
          {pending ? "Memuat…" : "Terapkan"}
        </button>
        {isCustomRange && (
          <button
            type="button"
            onClick={handleReset}
            className="skeuo-pill-light inline-flex h-11 items-center gap-2 rounded-full px-4 text-base font-semibold"
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
            Reset
          </button>
        )}
      </form>

      <div className="text-xs font-medium text-navy-600">
        {isDirty ? (
          <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-3 py-1 font-semibold text-amber-950">
            Perubahan tanggal belum diterapkan · tekan Terapkan
          </span>
        ) : isCustomRange ? (
          <span className="inline-flex items-center rounded-full border border-navy-200 bg-cream-100 px-3 py-1 font-semibold text-navy-900">
            Filter aktif: {formatDateID(activeStartDate)} – {formatDateID(activeEndDate)}
          </span>
        ) : (
          <span>Periode bawaan aktif di semua tab · tekan Terapkan untuk menyaring rentang tertentu</span>
        )}
      </div>

      {error && (
        <p role="alert" className="w-full text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
