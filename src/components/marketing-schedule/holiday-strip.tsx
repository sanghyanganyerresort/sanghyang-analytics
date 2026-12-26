"use client";

import { useMemo, useState } from "react";
import { CalendarDays, ChevronDown, ChevronUp, Crosshair, Flag, Plus, Sun, Tag } from "lucide-react";
import { diffIsoDays } from "@/lib/forecast/calendar-features";
import { formatDateID, rangeText } from "@/lib/format-date";
import {
  isLongWeekendDay,
  type IndonesiaCalendarCategory,
  type IndonesiaCalendarEvent,
} from "@/lib/marketing-schedule/indonesia-calendar";
import { cn } from "@/lib/utils";

type StripCategoryFilter = "all" | "holiday" | "commercial" | "seasonal";

const ALL_YEARS_PAGE_SIZE = 24;

export interface HolidayStripProps {
  events: IndonesiaCalendarEvent[];
  todayIso: string;
  rangeLabel: string;
  canEdit: boolean;
  onPlanPromoFromMoment?: (moment: IndonesiaCalendarEvent) => void;
  onJumpToDate?: (dateIso: string, endDateIso?: string) => void;
}

const CATEGORY_META: Record<
  IndonesiaCalendarCategory,
  {
    label: string;
    badgeClass: string;
    accentBorder: string;
    Icon: typeof Flag;
  }
> = {
  national: {
    label: "Libur Nasional",
    badgeClass: "bg-ember-50 text-ember-700 border border-ember-400/40",
    accentBorder: "border-l-ember-500",
    Icon: Flag,
  },
  cuti: {
    label: "Cuti Bersama",
    badgeClass: "bg-amber-50 text-amber-900 border border-amber-300",
    accentBorder: "border-l-amber-500",
    Icon: CalendarDays,
  },
  commercial: {
    label: "Momen Marketing",
    badgeClass: "bg-teal-50 text-teal-900 border border-teal-200",
    accentBorder: "border-l-teal-600",
    Icon: Tag,
  },
  seasonal: {
    label: "Musim Wisata",
    badgeClass: "bg-sky-50 text-sky-900 border border-sky-200",
    accentBorder: "border-l-sky-600",
    Icon: Sun,
  },
};

function formatCountdown(ev: IndonesiaCalendarEvent, todayIso: string): {
  label: string;
  tone: "now" | "soon" | "upcoming" | "past";
} {
  if (todayIso >= ev.date && todayIso <= ev.endDate) {
    return { label: "Sedang berlangsung", tone: "now" };
  }
  const delta = diffIsoDays(todayIso, ev.date);
  if (delta === 0) return { label: "Hari ini", tone: "now" };
  if (delta > 0 && delta <= 14) return { label: `${delta} hari lagi`, tone: "soon" };
  if (delta > 14) return { label: `${delta} hari lagi`, tone: "upcoming" };
  const ago = Math.abs(diffIsoDays(todayIso, ev.endDate));
  return { label: `${ago} hari lalu`, tone: "past" };
}

export function HolidayStrip({
  events,
  todayIso,
  rangeLabel,
  canEdit,
  onPlanPromoFromMoment,
  onJumpToDate,
}: HolidayStripProps) {
  const [expanded, setExpanded] = useState(true);
  const [selectedYear, setSelectedYear] = useState<string>(() => todayIso.slice(0, 4));
  const [catFilter, setCatFilter] = useState<StripCategoryFilter>("all");
  const [upcomingOnly, setUpcomingOnly] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(ALL_YEARS_PAGE_SIZE);

  const availableYears = useMemo(() => {
    const yearSet = new Set<string>();
    for (const ev of events) {
      const yStart = ev.date.slice(0, 4);
      if (/^\d{4}$/.test(yStart)) yearSet.add(yStart);
    }
    return Array.from(yearSet).sort();
  }, [events]);

  const effectiveYear = useMemo(() => {
    if (selectedYear === "all") return "all";
    if (availableYears.includes(selectedYear)) return selectedYear;
    const todayYear = todayIso.slice(0, 4);
    if (availableYears.includes(todayYear)) return todayYear;
    return availableYears[0] ?? "all";
  }, [selectedYear, availableYears, todayIso]);

  const yearScopedEvents = useMemo(() => {
    if (effectiveYear === "all") return events;
    return events.filter(
      (ev) => ev.date.slice(0, 4) === effectiveYear || ev.endDate.slice(0, 4) === effectiveYear,
    );
  }, [events, effectiveYear]);

  const hasUpcomingInScope = useMemo(
    () => yearScopedEvents.some((ev) => ev.endDate >= todayIso),
    [yearScopedEvents, todayIso],
  );

  // Jika tahun yang dipilih seluruhnya sudah berlalu, tampilkan semua momen di tahun itu agar tidak kosong.
  const effectiveUpcomingOnly = upcomingOnly && hasUpcomingInScope;

  const counts = useMemo(() => {
    let holiday = 0;
    let commercial = 0;
    let seasonal = 0;
    for (const ev of yearScopedEvents) {
      if (effectiveUpcomingOnly && ev.endDate < todayIso) continue;
      if (ev.category === "national" || ev.category === "cuti") holiday += 1;
      else if (ev.category === "commercial") commercial += 1;
      else seasonal += 1;
    }
    return { total: holiday + commercial + seasonal, holiday, commercial, seasonal };
  }, [yearScopedEvents, effectiveUpcomingOnly, todayIso]);

  const filteredEvents = useMemo(() => {
    return yearScopedEvents.filter((ev) => {
      if (effectiveUpcomingOnly && ev.endDate < todayIso) return false;
      if (catFilter === "holiday") return ev.category === "national" || ev.category === "cuti";
      if (catFilter === "commercial") return ev.category === "commercial";
      if (catFilter === "seasonal") return ev.category === "seasonal";
      return true;
    });
  }, [yearScopedEvents, effectiveUpcomingOnly, todayIso, catFilter]);

  const displayedEvents = useMemo(() => {
    if (effectiveYear !== "all") return filteredEvents;
    return filteredEvents.slice(0, visibleLimit);
  }, [effectiveYear, filteredEvents, visibleLimit]);

  const remainingAllYearsCount =
    effectiveYear === "all" ? Math.max(0, filteredEvents.length - displayedEvents.length) : 0;

  function handleSelectYear(nextYear: string) {
    setSelectedYear(nextYear);
    setVisibleLimit(ALL_YEARS_PAGE_SIZE);
  }

  function handleSelectCategory(nextCat: StripCategoryFilter) {
    setCatFilter(nextCat);
    setVisibleLimit(ALL_YEARS_PAGE_SIZE);
  }

  function handleToggleUpcoming() {
    setUpcomingOnly((prev) => !prev);
    setVisibleLimit(ALL_YEARS_PAGE_SIZE);
  }

  return (
    <section
      aria-label="Kalender Libur dan Momen Marketing Indonesia"
      className="skeuo-card overflow-hidden p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cream-200 text-navy-800 shadow-[inset_0_1px_0_#fff,0_2px_4px_rgba(40,46,54,0.12)]">
            <CalendarDays className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-navy-900">
                Kalender Libur &amp; Momen Marketing Indonesia
              </h2>
              <span className="rounded-full bg-cream-200 px-2.5 py-0.5 text-xs font-bold tabular-nums text-navy-700">
                {`${counts.total} momen`}
              </span>
              {effectiveYear !== "all" && (
                <span className="rounded-full border border-cream-300 bg-white px-2 py-0.5 text-[11px] font-bold tabular-nums text-navy-800">
                  {`Tahun ${effectiveYear}`}
                </span>
              )}
            </div>
            <p className="text-xs text-navy-600">
              {`Rentang ${rangeLabel} · Panduan tanggal libur nasional, cuti bersama, momen komersial, dan musim liburan.`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {expanded && hasUpcomingInScope && (
            <button
              type="button"
              onClick={handleToggleUpcoming}
              aria-pressed={effectiveUpcomingOnly}
              className={cn(
                "min-h-9 rounded-full px-3 text-xs font-semibold",
                effectiveUpcomingOnly
                  ? "bg-navy-900 text-white"
                  : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              {effectiveUpcomingOnly ? "Mendatang" : "Semua / Mendatang"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800 hover:bg-cream-100"
          >
            {expanded ? (
              <>
                <ChevronUp className="h-4 w-4" aria-hidden />
                <span>Lipat</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-4 w-4" aria-hidden />
                <span>Tampilkan</span>
              </>
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="mt-3.5 space-y-3 border-t border-cream-200 pt-3.5">
          {/* Baris Filter Tahun (kompak, default tahun berjalan agar DOM ringan) */}
          {availableYears.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Saring tahun kalender">
              <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-navy-500">
                Tahun:
              </span>
              <button
                type="button"
                onClick={() => handleSelectYear("all")}
                aria-pressed={effectiveYear === "all"}
                className={cn(
                  "min-h-8 rounded-full px-2.5 text-xs font-semibold",
                  effectiveYear === "all"
                    ? "skeuo-pill-dark"
                    : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                Semua Tahun
              </button>
              {availableYears.map((yr) => {
                const active = effectiveYear === yr;
                return (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => handleSelectYear(yr)}
                    aria-pressed={active}
                    className={cn(
                      "min-h-8 rounded-full px-2.5 text-xs font-semibold tabular-nums",
                      active
                        ? "bg-navy-900 text-lemon"
                        : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                    )}
                  >
                    {yr}
                  </button>
                );
              })}
            </div>
          )}

          {/* Baris Filter Kategori */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Saring kategori momen">
            {(
              [
                { id: "all", label: "Semua", count: counts.total },
                { id: "holiday", label: "Libur & Cuti", count: counts.holiday },
                { id: "commercial", label: "Momen Marketing", count: counts.commercial },
                { id: "seasonal", label: "Musim Wisata", count: counts.seasonal },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectCategory(tab.id)}
                aria-pressed={catFilter === tab.id}
                className={cn(
                  "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold",
                  catFilter === tab.id
                    ? "skeuo-pill-dark"
                    : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums",
                    catFilter === tab.id ? "bg-lemon text-navy-950" : "bg-cream-200 text-navy-700",
                  )}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {displayedEvents.length === 0 ? (
            <div className="rounded-xl border border-cream-300 bg-white/80 px-4 py-3 text-sm text-navy-600">
              {events.length === 0
                ? "Aktifkan penanda Kalender Indonesia pada bilah kontrol di bawah untuk menampilkan libur nasional dan momen marketing."
                : "Tidak ada momen pada kategori dan tahun yang dipilih."}
            </div>
          ) : (
            <div className="flex snap-x items-stretch gap-3 overflow-x-auto pb-1.5">
              {displayedEvents.map((ev) => {
                const meta = CATEGORY_META[ev.category];
                const Icon = meta.Icon;
                const countdown = formatCountdown(ev, todayIso);
                const isLongWeekend = ev.category !== "seasonal" && isLongWeekendDay(ev.date);
                const dateLabel =
                  ev.date === ev.endDate
                    ? formatDateID(ev.date)
                    : rangeText(ev.date, ev.endDate);
                return (
                  <article
                    key={ev.id}
                    className={cn(
                      "flex min-w-[265px] max-w-[300px] shrink-0 snap-start flex-col justify-between rounded-2xl border border-cream-300 border-l-4 bg-white p-3.5 shadow-[0_1px_2px_rgba(40,46,54,0.06)]",
                      meta.accentBorder,
                    )}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold",
                            meta.badgeClass,
                          )}
                        >
                          <Icon className="h-3 w-3 shrink-0" aria-hidden />
                          {meta.label}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums",
                            countdown.tone === "now"
                              ? "bg-lemon text-navy-950"
                              : countdown.tone === "soon"
                                ? "bg-ember-50 text-ember-700"
                                : countdown.tone === "upcoming"
                                  ? "bg-cream-200 text-navy-800"
                                  : "bg-cream-100 text-navy-500",
                          )}
                        >
                          {countdown.label}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-semibold tabular-nums text-navy-600">
                        <span>{dateLabel}</span>
                        {isLongWeekend && (
                          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            Long Weekend
                          </span>
                        )}
                        {ev.isProjection && (
                          <span className="rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-bold text-navy-700">
                            Estimasi
                          </span>
                        )}
                      </div>

                      <h3 className="mt-1 text-sm font-bold leading-snug text-navy-900">
                        {ev.name}
                      </h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-navy-600">
                        {ev.marketingHint}
                      </p>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-cream-200 pt-2.5">
                      {onJumpToDate ? (
                        <button
                          type="button"
                          onClick={() => onJumpToDate(ev.date, ev.endDate)}
                          className="inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-xs font-semibold text-navy-700 hover:bg-cream-100 hover:text-navy-900"
                        >
                          <Crosshair className="h-3.5 w-3.5" aria-hidden />
                          <span>Lihat di linimasa</span>
                        </button>
                      ) : (
                        <span />
                      )}

                      {canEdit && onPlanPromoFromMoment && (
                        <button
                          type="button"
                          onClick={() => onPlanPromoFromMoment(ev)}
                          className="inline-flex min-h-8 items-center gap-1 rounded-full bg-navy-900 px-3 text-xs font-semibold text-white hover:bg-navy-800"
                        >
                          <Plus className="h-3.5 w-3.5 text-lemon" aria-hidden />
                          <span>Rencanakan Promo</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}

              {remainingAllYearsCount > 0 && (
                <div className="flex min-w-[200px] shrink-0 snap-start flex-col items-center justify-center rounded-2xl border border-dashed border-cream-400 bg-cream-50/90 p-4 text-center">
                  <p className="text-xs font-semibold tabular-nums text-navy-600">
                    {`Menampilkan ${displayedEvents.length} dari ${filteredEvents.length} momen`}
                  </p>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + ALL_YEARS_PAGE_SIZE)}
                    className="mt-2.5 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-navy-900 px-3.5 text-xs font-semibold text-white hover:bg-navy-800"
                  >
                    <Plus className="h-3.5 w-3.5 text-lemon" aria-hidden />
                    <span>{`Tampilkan ${Math.min(ALL_YEARS_PAGE_SIZE, remainingAllYearsCount)} berikutnya`}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
