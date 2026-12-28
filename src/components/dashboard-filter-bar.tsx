"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarRange, RotateCcw } from "lucide-react";
import { Bars } from "@/components/ui/bars";
import { DateInputID } from "@/components/ui/date-input-id";
import { dashboardFilterKey, normalizeDashboardRange, type DashboardFilterMode } from "@/lib/dashboard/filter-range";

const FIELD = "h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-navy-600 focus:outline-none focus:ring-2 focus:ring-navy-100";

/** Date range only: uploads are daily, so a picker of upload sessions is no longer needed (user 2026-11-18). */
export function DashboardFilterBar({
  activeMode,
  activeStartDate,
  activeEndDate,
  showReset,
}: {
  activeMode: DashboardFilterMode;
  activeStartDate: string;
  activeEndDate: string;
  /** Override to show Reset for explicit non-range query filters (e.g. ?mode=month&month=...) that should return to `/`. */
  showReset?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const baseKey = dashboardFilterKey(activeMode, activeStartDate, activeEndDate);
  const [draft, setDraft] = useState<{ base: string; startDate: string; endDate: string } | null>(null);
  const startDate = draft && draft.base === baseKey ? draft.startDate : activeStartDate;
  const endDate = draft && draft.base === baseKey ? draft.endDate : activeEndDate;
  const canReset = showReset ?? activeMode === "range";

  const go = (href: string) => startTransition(() => router.push(href, { scroll: false }));

  function handleRangeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!startDate || !endDate) return;
    const normalized = normalizeDashboardRange(startDate, endDate);
    setDraft(
      normalized.startDate === activeStartDate && normalized.endDate === activeEndDate
        ? null
        : { base: baseKey, startDate: normalized.startDate, endDate: normalized.endDate },
    );
    go(`/?${new URLSearchParams({ mode: "range", startDate: normalized.startDate, endDate: normalized.endDate })}`);
  }

  return (
    <div
      aria-busy={pending}
      className="skeuo-card flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
    >
      <form onSubmit={handleRangeSubmit} className="flex w-full flex-wrap items-center gap-3 lg:w-auto">
        <span className="inline-flex items-center gap-2 text-base font-semibold text-slate-800">
          <CalendarRange className="h-5 w-5 text-navy-700" />
          Periode
        </span>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <DateInputID
            value={startDate}
            onChange={(next) => setDraft({ base: baseKey, startDate: next, endDate })}
            aria-label="Dari tanggal"
            wrapperClassName="flex-1 sm:flex-none"
            className={`${FIELD} w-full sm:w-40`}
          />
          <span className="text-base text-slate-500">s.d.</span>
          <DateInputID
            value={endDate}
            onChange={(next) => setDraft({ base: baseKey, startDate, endDate: next })}
            aria-label="Sampai tanggal"
            wrapperClassName="flex-1 sm:flex-none"
            className={`${FIELD} w-full sm:w-40`}
          />
        </div>
        <button
          type="submit"
          disabled={pending}
          className="skeuo-pill-dark inline-flex h-11 min-w-28 items-center justify-center gap-2 rounded-full px-5 text-base font-semibold hover:brightness-125 disabled:opacity-70"
        >
          {pending ? <Bars className="h-4 w-4" /> : null}
          {pending ? "Memuat…" : "Terapkan"}
        </button>
        {canReset && (
          <button
            type="button"
            onClick={() => {
              setDraft(null);
              go("/");
            }}
            className="skeuo-pill-light inline-flex h-11 items-center gap-2 rounded-full px-4 text-base font-semibold"
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </button>
        )}
      </form>

    </div>
  );
}
