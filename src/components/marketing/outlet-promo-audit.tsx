"use client";

import { useMemo, useState } from "react";
import { DailyColumns, type DailyPromoSplit, type DailyPromoSplitPoint } from "@/components/dashboard/hero-chart";
import { direction, type ChartPoint } from "@/lib/dashboard/day-series";
import { formatPct, formatRp, formatRpShort } from "@/lib/format-currency";
import { rangeText } from "@/lib/format-date";
import {
  effectSentence,
  type OutletPromoPanel,
  type PromoLane,
  type PromoLifecycle,
  type PromoOutletSalesGroup,
  type PromoSoldItem,
} from "@/lib/marketing/outlet-promo-audit";
import { cn } from "@/lib/utils";

const ORIGIN: Record<PromoLane["origin"], string> = { postingan: "postingan", situs: "situs resmi" };
const LIFECYCLE_BADGE: Record<PromoLifecycle, { text: string; tone: string }> = {
  aktif: { text: "Aktif", tone: "border border-emerald-300 bg-emerald-50 text-emerald-900" },
  berakhir: { text: "Berakhir", tone: "bg-cream-200 text-navy-700" },
  "akan-datang": { text: "Akan datang", tone: "border border-amber-300 bg-amber-50 text-amber-900" },
};
const NON_PROMO_VISIBLE_LIMIT = 12;

type SalesScopeMode = "target" | "all";
type MatchFilterMode = "all" | "matched" | "unmatched";

const fmtQty = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 1 });
const fmtRate = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: v > 0 && v < 1 ? 2 : 1 });
const safeHttpUrl = (url: string | null | undefined): string | null => (url && /^https?:\/\//i.test(url) ? url : null);
const isEventLane = (lane: PromoLane) => lane.entryKind === "event";
const fmtPctSafe = (v: number | null | undefined): string =>
  v !== null && v !== undefined && Number.isFinite(v) ? formatPct(v) : "-";

function titleWithPeriod(title: string): string {
  const clean = title.trim();
  if (!clean) return "";
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

function itemUnit(item: PromoSoldItem, fallback: "porsi" | "malam"): "porsi" | "malam" {
  return item.vhpOutlet === "Front Office" ? "malam" : fallback;
}

function formatSoldQty(item: PromoSoldItem, unitLabel: "porsi" | "malam", showDailyRate: boolean): string {
  const rateSuffix =
    showDailyRate &&
    item.qty > 0 &&
    item.dailyAvgQty !== null &&
    item.dailyAvgQty !== undefined &&
    Number.isFinite(item.dailyAvgQty)
      ? ` (${fmtRate(item.dailyAvgQty)}/hari)`
      : "";
  return `${fmtQty(item.qty)} ${unitLabel}${rateSuffix}`;
}

function formatComparison(
  item: PromoSoldItem,
  unitLabel: "porsi" | "malam",
  showDailyRate: boolean,
): { qtyText: string; salesText: string } | null {
  if (item.beforeQty === null && item.beforeSales === null) return null;
  const qty = item.beforeQty ?? 0;
  const rateSuffix =
    showDailyRate &&
    qty > 0 &&
    item.beforeDailyAvgQty !== null &&
    item.beforeDailyAvgQty !== undefined &&
    Number.isFinite(item.beforeDailyAvgQty)
      ? ` (${fmtRate(item.beforeDailyAvgQty)}/hari)`
      : "";
  return {
    qtyText: `${fmtQty(qty)} ${unitLabel}${rateSuffix}`,
    salesText: formatRp(item.beforeSales ?? 0),
  };
}

function eventDateLabel(lane: PromoLane, points: readonly ChartPoint[]): string {
  const startLabel = points[lane.from]?.short;
  const endLabel = points[lane.to]?.short;
  if (startLabel && endLabel && startLabel !== endLabel) return `${startLabel}–${endLabel}`;
  if (startLabel) return startLabel;
  return lane.periodText.replace(/\s+\d{4}$/, "");
}

/** Label singkat efek promo atau event berdasarkan penjualan menu kasir VHP atau revenue harian outlet. */
export function effectChip(lane: PromoLane): { text: string; tone: string } {
  const e = lane.effect;
  const isEventEffect = e.scope === "event" || isEventLane(lane);

  if (e.state === "menu-tidak-cocok") return { text: "Menu belum cocok", tone: "bg-cream-200 text-navy-700" };
  if (e.state === "menunggu") return { text: "Menunggu data", tone: "bg-cream-200 text-navy-700" };
  if (e.state === "belum-terjual") {
    const base = isEventEffect ? "Rp 0" : `0 ${e.unitLabel} terjual`;
    return { text: e.isPartial ? `${base}, sementara` : base, tone: "bg-amber-100 text-amber-900" };
  }
  if (e.state === "baru-terjual") {
    const base = isEventEffect ? `Rp ${formatRpShort(e.promoAmount ?? 0)}` : `Terjual ${fmtQty(e.promoQty ?? 0)} ${e.unitLabel}`;
    return { text: e.isPartial ? `${base}, sementara` : base, tone: "bg-emerald-100 text-emerald-900" };
  }
  if (e.changePct !== null) {
    const d = direction(e.changePct);
    const text = d === "sama" ? "Sama" : `${d === "naik" ? "Naik" : "Turun"} ${formatPct(Math.abs(e.changePct))}`;
    const tone = d === "naik" ? "bg-emerald-100 text-emerald-900" : d === "turun" ? "bg-rose-100 text-rose-900" : "bg-cream-200 text-navy-700";
    return { text: e.isPartial ? `${text}, sementara` : text, tone };
  }
  if (e.state === "tanpa-pembanding" || e.beforeDataDays === 0) {
    return { text: "Tanpa pembanding", tone: "bg-cream-200 text-navy-700" };
  }
  if (isEventEffect && e.promoAmount !== null) {
    return { text: `Rp ${formatRpShort(e.promoAmount)}`, tone: "bg-cream-200 text-navy-700" };
  }
  if (e.promoQty !== null) {
    const base = e.promoQty > 0 ? `Terjual ${fmtQty(e.promoQty)} ${e.unitLabel}` : `0 ${e.unitLabel} terjual`;
    return { text: e.isPartial ? `${base}, sementara` : base, tone: e.promoQty > 0 ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900" };
  }
  return { text: "Menunggu data", tone: "bg-cream-200 text-navy-700" };
}

/** Penanda titik tanggal event tepat di bawah sumbu grafik, sejajar kolom batang harian. */
function EventAxisPins({
  events,
  points,
  n,
  activeId,
  pickedId,
  onPick,
  onHover,
}: {
  events: PromoLane[];
  points: readonly ChartPoint[];
  n: number;
  activeId: string | null;
  pickedId: string | null;
  onPick: (id: string | null) => void;
  onHover: (id: string | null) => void;
}) {
  if (events.length === 0 || n <= 0) return null;
  return (
    <div className="relative mt-1 h-4 overflow-hidden" role="group" aria-label="Penanda tanggal event di sumbu grafik">
      {events.map((ev) => {
        const active = ev.id === activeId;
        const picked = ev.id === pickedId;
        const center = ((ev.from + ev.to + 1) / 2 / n) * 100;
        const shortDate = eventDateLabel(ev, points);
        return (
          <button
            key={ev.id}
            type="button"
            aria-pressed={picked}
            aria-expanded={picked}
            aria-label={`Event ${ev.title} pada ${ev.periodText}`}
            title={`Event: ${ev.title} (${shortDate})`}
            onClick={() => onPick(picked ? null : ev.id)}
            onMouseEnter={() => onHover(ev.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(ev.id)}
            onBlur={() => onHover(null)}
            className="absolute top-1/2 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-sm"
            style={{ left: `${center}%` }}
          >
            <span
              aria-hidden
              className={cn(
                "block h-2.5 w-2.5 rotate-45 rounded-[2px] border-2 border-navy-900",
                active ? "bg-navy-900 ring-2 ring-lemon" : "bg-lemon",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

/** Jalur promo dan event di bawah sumbu tanggal, sejajar dengan kolom grafik: satu baris per item. */
function Lanes({
  lanes,
  points,
  n,
  activeId,
  pickedId,
  onPick,
  onHover,
}: {
  lanes: PromoLane[];
  points: readonly ChartPoint[];
  n: number;
  /** Promo atau event yang sedang ditunjuk atau dipilih: diarsir di grafik. */
  activeId: string | null;
  /** Promo atau event yang dipilih dengan klik atau Enter; klik sekali lagi membatalkannya. */
  pickedId: string | null;
  onPick: (id: string | null) => void;
  onHover: (id: string | null) => void;
}) {
  const safeN = Math.max(1, n);
  return (
    <ul className="mt-2 space-y-2" aria-label="Promo dan event pada periode ini">
      {lanes.map((lane) => {
        const chip = effectChip(lane);
        const status = LIFECYCLE_BADGE[lane.lifecycle];
        const eventItem = isEventLane(lane);
        const active = lane.id === activeId;
        const picked = lane.id === pickedId;
        const ended = lane.lifecycle === "berakhir";
        const left = (lane.from / safeN) * 100;
        const width = ((lane.to - lane.from + 1) / safeN) * 100;
        const center = ((lane.from + lane.to + 1) / 2 / safeN) * 100;
        const markerLabel = eventItem ? eventDateLabel(lane, points) : null;
        const originLabel = ORIGIN[lane.origin];
        const placeLabelLeft = center > 72;

        return (
          <li key={lane.id}>
            <button
              type="button"
              aria-pressed={picked}
              aria-expanded={picked}
              onClick={() => onPick(picked ? null : lane.id)}
              onMouseEnter={() => onHover(lane.id)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(lane.id)}
              onBlur={() => onHover(null)}
              className={cn(
                "block w-full rounded-lg border px-2 py-1.5 text-left",
                picked
                  ? "border-navy-900/30 bg-navy-900/5"
                  : active
                    ? "border-transparent bg-navy-900/5"
                    : "border-transparent hover:bg-navy-900/5",
              )}
            >
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                <span
                  data-entry-kind={eventItem ? "event" : "promo"}
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs",
                    eventItem
                      ? "border border-navy-900 bg-lemon font-bold text-navy-950"
                      : "border border-cream-400 bg-cream-100 font-semibold text-navy-700",
                  )}
                >
                  {eventItem ? "Event" : "Promo"}
                </span>
                <span
                  data-lifecycle={lane.lifecycle}
                  className={cn("rounded-full px-2 py-0.5 text-xs font-medium", status.tone)}
                >
                  {status.text}
                </span>
                <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", chip.tone)}>{chip.text}</span>
                <span className="break-words font-semibold text-navy-900">{lane.title}</span>
                <span className="text-navy-600">
                  {lane.periodText} · {lane.outletLabel} · {originLabel}
                </span>
              </span>
              {eventItem ? (
                <span aria-hidden className="relative mt-1.5 block h-5 overflow-hidden">
                  <span className="absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-full bg-cream-200" />
                  {lane.to > lane.from && (
                    <span
                      className={cn(
                        "absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full border border-navy-900",
                        active ? "bg-navy-900" : "bg-lemon",
                      )}
                      style={{ left: `${left}%`, width: `${width}%` }}
                    />
                  )}
                  <span
                    className={cn(
                      "absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border-2 border-navy-900",
                      active ? "bg-navy-900 ring-2 ring-lemon" : "bg-lemon",
                    )}
                    style={{ left: `${center}%` }}
                  />
                  {markerLabel && (
                    <span
                      data-event-marker={markerLabel}
                      className={cn(
                        "absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums",
                        active ? "bg-navy-900 text-lemon" : "border border-navy-900/20 bg-cream-50 text-navy-900",
                      )}
                      style={
                        placeLabelLeft
                          ? { right: `${Math.min(82, Math.max(0, 100 - center + 2.5))}%` }
                          : { left: `${Math.min(82, Math.max(0, center + 2.5))}%` }
                      }
                    >
                      {markerLabel}
                    </span>
                  )}
                </span>
              ) : (
                <span aria-hidden className="relative mt-1.5 block h-2.5 rounded-full bg-cream-200">
                  <span
                    className={cn(
                      "absolute inset-y-0",
                      lane.span.basis === "tayang" ? "border-2 border-dashed bg-transparent" : "",
                      lane.span.basis === "tayang"
                        ? active
                          ? "border-navy-900"
                          : ended
                            ? "border-navy-400"
                            : "border-navy-600"
                        : active
                          ? "bg-navy-900"
                          : ended
                            ? "bg-navy-400"
                            : "bg-navy-600",
                      lane.continuesBefore ? "rounded-r-full" : lane.continuesAfter ? "rounded-l-full" : "rounded-full",
                      lane.continuesBefore && lane.continuesAfter && "rounded-none",
                    )}
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                  {lane.span.basis === "tayang" && (
                    <span
                      className={cn(
                        "absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white",
                        active ? "bg-navy-900" : ended ? "bg-navy-400" : "bg-navy-600",
                      )}
                      style={{ left: `${((lane.from + 0.5) / safeN) * 100}%` }}
                    />
                  )}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function summaryCountText(lanes: readonly PromoLane[]): string {
  const promoCount = lanes.filter((l) => !isEventLane(l)).length;
  const eventCount = lanes.length - promoCount;
  if (promoCount > 0 && eventCount > 0) return `Menampilkan semua ${promoCount} promo dan ${eventCount} event pada periode ini`;
  if (eventCount > 0) return `Menampilkan semua ${eventCount} event pada periode ini`;
  return `Menampilkan semua ${promoCount} promo pada periode ini`;
}

interface SalesItemRow {
  item: PromoSoldItem;
  unitLabel: "porsi" | "malam";
  displaySharePct: number | null;
}

/** Panel rincian penjualan barang kasir VHP yang terbuka saat pemilik mengklik salah satu promo atau event. */
function PromoSalesBreakdown({
  lane,
  panelLabel,
  scopeMode,
  selectedVhpOutlet,
  matchFilter,
  showAllNonPromo,
  onScopeMode,
  onSelectVhpOutlet,
  onMatchFilter,
  onToggleExpand,
  onClose,
}: {
  lane: PromoLane;
  panelLabel: string;
  scopeMode: SalesScopeMode;
  selectedVhpOutlet: string;
  matchFilter: MatchFilterMode;
  showAllNonPromo: boolean;
  onScopeMode: (mode: SalesScopeMode) => void;
  onSelectVhpOutlet: (vhpOutlet: string) => void;
  onMatchFilter: (mode: MatchFilterMode) => void;
  onToggleExpand: () => void;
  onClose: () => void;
}) {
  const detail = lane.salesDetail;
  const eventItem = isEventLane(lane);
  const windowLabel =
    detail && detail.windowTo >= detail.windowFrom ? rangeText(detail.windowFrom, detail.windowTo) : lane.periodText;

  if (!detail || !detail.hasData) {
    return (
      <section
        aria-label={`Data Penjualan Kasir VHP untuk ${lane.title}`}
        className="mt-3 rounded-xl border border-cream-300 bg-cream-50 p-3 sm:p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-300 pb-2.5">
          <div className="min-w-0">
            <h5 className="text-sm font-semibold text-navy-900">{`Data Penjualan Kasir VHP (${windowLabel})`}</h5>
            <p className="mt-0.5 break-words text-xs text-navy-600">{lane.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-semibold text-navy-800 hover:bg-cream-200"
          >
            Tutup rincian
          </button>
        </div>
        <p className="mt-3 text-sm text-navy-700">
          Belum ada data penjualan barang kasir VHP pada rentang tanggal {eventItem ? "event" : "promo"} ini.
        </p>
      </section>
    );
  }

  const outletGroups = detail.outletSales;
  const allOutletsTotalSales = outletGroups.reduce((s, g) => s + g.totalSales, 0);
  const selectedGroup: PromoOutletSalesGroup | null =
    scopeMode === "all" && selectedVhpOutlet !== "ALL"
      ? outletGroups.find((g) => g.vhpOutlet === selectedVhpOutlet) ?? null
      : null;

  let rows: SalesItemRow[];
  let unitLabel: string = detail.unitLabel;
  let totalQty = detail.totalQty;
  let totalSales = detail.totalSales;
  let matchedQty = detail.matchedQty;
  let matchedSales = detail.matchedSales;
  let unmatchedQty = detail.unmatchedQty;
  let unmatchedSales = detail.unmatchedSales;
  let matchedSharePct = detail.matchedSharePct;
  let showPromoSplit = !eventItem;
  let showOutletColumn = false;

  const canMeasurePromoShare =
    !eventItem && lane.effect.state !== "menu-tidak-cocok" && lane.effect.state !== "menunggu";

  if (scopeMode === "target") {
    rows = detail.items.map((item) => ({
      item,
      unitLabel: itemUnit(item, detail.unitLabel),
      displaySharePct: item.sharePct,
    }));
    showOutletColumn = new Set(detail.items.map((i) => i.vhpOutlet)).size > 1;
  } else if (selectedGroup) {
    unitLabel = selectedGroup.unitLabel;
    totalQty = selectedGroup.totalQty;
    totalSales = selectedGroup.totalSales;
    matchedQty = selectedGroup.matchedQty;
    matchedSales = selectedGroup.matchedSales;
    unmatchedQty = Math.max(0, totalQty - matchedQty);
    unmatchedSales = Math.max(0, totalSales - matchedSales);
    matchedSharePct =
      canMeasurePromoShare && selectedGroup.isTargetOutlet && totalSales > 0
        ? Number(((matchedSales / totalSales) * 100).toFixed(1))
        : null;
    showPromoSplit = !eventItem && selectedGroup.isTargetOutlet;
    showOutletColumn = false;
    rows = selectedGroup.items.map((item) => ({
      item,
      unitLabel: itemUnit(item, selectedGroup.unitLabel),
      displaySharePct: item.sharePct,
    }));
  } else {
    const combined = outletGroups.flatMap((group) =>
      group.items.map((item) => ({
        item,
        unitLabel: itemUnit(item, group.unitLabel),
        displaySharePct: allOutletsTotalSales > 0 ? Number(((item.sales / allOutletsTotalSales) * 100).toFixed(1)) : null,
      })),
    );
    combined.sort(
      (a, b) =>
        Number(b.item.matchedPromo) - Number(a.item.matchedPromo) ||
        b.item.sales - a.item.sales ||
        b.item.qty - a.item.qty ||
        a.item.menuName.localeCompare(b.item.menuName, "id"),
    );
    const distinctUnits = new Set(outletGroups.map((g) => g.unitLabel));
    unitLabel = distinctUnits.size > 1 ? "porsi/malam" : detail.unitLabel;
    rows = combined;
    totalQty = outletGroups.reduce((s, g) => s + g.totalQty, 0);
    totalSales = allOutletsTotalSales;
    matchedQty = outletGroups.reduce((s, g) => s + g.matchedQty, 0);
    matchedSales = outletGroups.reduce((s, g) => s + g.matchedSales, 0);
    unmatchedQty = Math.max(0, totalQty - matchedQty);
    unmatchedSales = Math.max(0, totalSales - matchedSales);
    matchedSharePct = canMeasurePromoShare && totalSales > 0 ? Number(((matchedSales / totalSales) * 100).toFixed(1)) : null;
    showPromoSplit = !eventItem;
    showOutletColumn = true;
  }

  const matchedRows = rows.filter((r) => r.item.matchedPromo);
  const nonPromoRows = rows.filter((r) => !r.item.matchedPromo);
  const effectiveFilter: MatchFilterMode = showPromoSplit ? matchFilter : "all";
  const unmatchedSharePct =
    canMeasurePromoShare && showPromoSplit && totalSales > 0 ? Number(((unmatchedSales / totalSales) * 100).toFixed(1)) : null;

  let visibleRows: SalesItemRow[];
  let totalFilteredCount: number;
  if (effectiveFilter === "matched") {
    visibleRows = matchedRows;
    totalFilteredCount = matchedRows.length;
  } else if (effectiveFilter === "unmatched") {
    visibleRows = showAllNonPromo ? nonPromoRows : nonPromoRows.slice(0, NON_PROMO_VISIBLE_LIMIT);
    totalFilteredCount = nonPromoRows.length;
  } else {
    const nonPromoSlice = showAllNonPromo ? nonPromoRows : nonPromoRows.slice(0, NON_PROMO_VISIBLE_LIMIT);
    visibleRows = [...matchedRows, ...nonPromoSlice];
    totalFilteredCount = rows.length;
  }

  const canExpand = effectiveFilter !== "matched" && nonPromoRows.length > NON_PROMO_VISIBLE_LIMIT;
  const hiddenCount = Math.max(0, totalFilteredCount - visibleRows.length);
  const showDailyRate =
    !eventItem &&
    detail.windowDataDays > 0 &&
    detail.beforeDataDays > 0 &&
    detail.windowDataDays !== detail.beforeDataDays;

  return (
    <section
      aria-label={`Data Penjualan Kasir VHP untuk ${lane.title}`}
      className="mt-3 space-y-3 rounded-xl border border-cream-300 bg-cream-50 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-300 pb-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-sm font-semibold text-navy-900">Data Penjualan Kasir VHP</h5>
            <span className="rounded-full bg-cream-200 px-2 py-0.5 text-xs font-medium text-navy-800">{windowLabel}</span>
            {lane.effect.isPartial && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Sementara</span>
            )}
          </div>
          <p className="mt-0.5 break-words text-xs text-navy-600">{lane.title}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-semibold text-navy-800 hover:bg-cream-200"
        >
          Tutup rincian
        </button>
      </div>

      {/* Tab cakupan outlet: outlet utama vs semua outlet VHP */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Cakupan outlet penjualan kasir VHP">
          <button
            type="button"
            aria-pressed={scopeMode === "target"}
            onClick={() => onScopeMode("target")}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-semibold",
              scopeMode === "target"
                ? "border-navy-900 bg-navy-900 text-white"
                : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
            )}
          >
            {`Outlet ini (${panelLabel})`}
          </button>
          {outletGroups.length > 0 && (
            <button
              type="button"
              aria-pressed={scopeMode === "all"}
              onClick={() => onScopeMode("all")}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-semibold",
                scopeMode === "all"
                  ? "border-navy-900 bg-navy-900 text-white"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              {`Semua outlet (${outletGroups.length} outlet)`}
            </button>
          )}
        </div>

        {scopeMode === "all" && outletGroups.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pilih outlet kasir VHP">
            <button
              type="button"
              aria-pressed={selectedVhpOutlet === "ALL"}
              onClick={() => onSelectVhpOutlet("ALL")}
              className={cn(
                "rounded-lg border px-2.5 py-1 text-xs font-medium",
                selectedVhpOutlet === "ALL"
                  ? "border-navy-900 bg-lemon font-semibold text-navy-950"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              {`Semua (${outletGroups.length}) · Rp ${formatRpShort(allOutletsTotalSales)}`}
            </button>
            {outletGroups.map((group) => {
              const selected = selectedVhpOutlet === group.vhpOutlet;
              return (
                <button
                  key={group.vhpOutlet}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectVhpOutlet(group.vhpOutlet)}
                  className={cn(
                    "max-w-full rounded-lg border px-2.5 py-1 text-left text-xs font-medium",
                    selected
                      ? "border-navy-900 bg-lemon font-semibold text-navy-950"
                      : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                  )}
                >
                  <span className="break-words">{group.label}</span>
                  <span className="ml-1 tabular-nums text-navy-600">{`· Rp ${formatRpShort(group.totalSales)}`}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Ringkasan keterkaitan promo atau ringkasan penjualan hari event */}
      {showPromoSplit ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-emerald-300 bg-emerald-50/70 p-2.5">
            <p className="text-xs font-semibold text-emerald-950">Terkait promo</p>
            <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">{formatRp(matchedSales)}</p>
            <p className="mt-0.5 text-xs text-navy-700">
              {fmtQty(matchedQty)} {unitLabel} · {matchedRows.length} barang
              {matchedSharePct !== null ? ` · ${fmtPctSafe(matchedSharePct)} dari omset` : ""}
            </p>
          </div>
          <div className="rounded-lg border border-cream-300 bg-white p-2.5">
            <p className="text-xs font-semibold text-navy-700">Di luar promo</p>
            <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">{formatRp(unmatchedSales)}</p>
            <p className="mt-0.5 text-xs text-navy-600">
              {fmtQty(unmatchedQty)} {unitLabel} · {nonPromoRows.length} barang
              {unmatchedSharePct !== null ? ` · ${fmtPctSafe(unmatchedSharePct)} dari omset` : ""}
            </p>
          </div>
          <div className="rounded-lg border border-cream-300 bg-white p-2.5">
            <p className="text-xs font-semibold text-navy-700">Total terjual</p>
            <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">{formatRp(totalSales)}</p>
            <p className="mt-0.5 text-xs text-navy-600">
              {rows.length} barang · {fmtQty(totalQty)} {unitLabel}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-cream-300 bg-white p-2.5">
              <p className="text-xs font-semibold text-navy-700">Total barang terjual</p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">{rows.length} barang</p>
            </div>
            <div className="rounded-lg border border-cream-300 bg-white p-2.5">
              <p className="text-xs font-semibold text-navy-700">Total kuantitas</p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">
                {fmtQty(totalQty)} {unitLabel}
              </p>
            </div>
            <div className="rounded-lg border border-cream-300 bg-white p-2.5">
              <p className="text-xs font-semibold text-navy-700">Total nilai penjualan</p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-navy-900">{formatRp(totalSales)}</p>
            </div>
          </div>
          {!eventItem && selectedGroup && !selectedGroup.isTargetOutlet && (
            <p className="text-xs text-navy-600">
              {selectedGroup.label} berada di luar cakupan outlet target promo {lane.outletLabel}, ditampilkan untuk membandingkan penjualan lintas outlet pada periode promo.
            </p>
          )}
        </div>
      )}

      {/* Filter cepat khusus promo */}
      {showPromoSplit && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter barang terjual">
            <button
              type="button"
              aria-pressed={effectiveFilter === "all"}
              onClick={() => onMatchFilter("all")}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-semibold",
                effectiveFilter === "all"
                  ? "border-navy-900 bg-navy-900 text-white"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              {`Semua terjual (${rows.length})`}
            </button>
            <button
              type="button"
              aria-pressed={effectiveFilter === "matched"}
              onClick={() => onMatchFilter("matched")}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-semibold",
                effectiveFilter === "matched"
                  ? "border-emerald-900 bg-emerald-800 text-white"
                  : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100",
              )}
            >
              {`Terkait promo (${matchedRows.length})`}
            </button>
            <button
              type="button"
              aria-pressed={effectiveFilter === "unmatched"}
              onClick={() => onMatchFilter("unmatched")}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-semibold",
                effectiveFilter === "unmatched"
                  ? "border-navy-900 bg-navy-900 text-white"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              {`Di luar promo (${nonPromoRows.length})`}
            </button>
          </div>
          {detail.comparisonLabel && (
            <span className="text-xs text-navy-600">Pembanding: {detail.comparisonLabel}</span>
          )}
        </div>
      )}

      {!showPromoSplit && detail.comparisonLabel && (
        <p className="text-xs text-navy-600">Pembanding: {detail.comparisonLabel}</p>
      )}

      {/* Daftar barang terjual: tabel ringkas desktop + kartu tumpuk ponsel agar 0px overflow */}
      {visibleRows.length === 0 ? (
        <p className="rounded-lg border border-cream-300 bg-white px-3 py-3 text-sm text-navy-700">
          {effectiveFilter === "matched"
            ? "Belum ada barang terjual yang cocok dengan promo ini pada rentang tanggal tersebut."
            : "Belum ada transaksi barang kasir VHP pada cakupan ini."}
        </p>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-cream-300 bg-white sm:block">
            <table className="table-compact w-full text-left text-xs">
              <thead>
                <tr>
                  <th scope="col">Barang / Menu</th>
                  <th scope="col" className="text-right">
                    Terjual
                  </th>
                  <th scope="col" className="text-right">
                    Nilai (Rp)
                  </th>
                  <th scope="col" className="text-right">
                    Pembanding
                  </th>
                  <th scope="col" className="text-right">
                    Kontribusi
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const cmp = formatComparison(row.item, row.unitLabel, showDailyRate);
                  const soldQtyText = formatSoldQty(row.item, row.unitLabel, showDailyRate);
                  const zeroMatched = row.item.matchedPromo && row.item.qty === 0;
                  return (
                    <tr
                      key={`${row.item.vhpOutlet}|${row.item.menuName}`}
                      className={cn(row.item.matchedPromo && "bg-emerald-50/70")}
                    >
                      <td className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-navy-900">{row.item.menuName}</span>
                          {showPromoSplit && (
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                                row.item.matchedPromo
                                  ? "border border-emerald-300 bg-emerald-100 text-emerald-950"
                                  : "bg-cream-200 text-navy-700",
                              )}
                            >
                              {row.item.matchedPromo ? "Terkait promo" : "Di luar promo"}
                            </span>
                          )}
                          {showOutletColumn && (
                            <span className="rounded bg-cream-100 px-1.5 py-0.5 text-[11px] text-navy-700">
                              {row.item.vhpOutlet}
                            </span>
                          )}
                        </div>
                        {zeroMatched && (
                          <p className="mt-0.5 text-[11px] text-amber-900">Tidak terjual pada rentang promo (ada penjualan di pembanding)</p>
                        )}
                      </td>
                      <td className={cn("text-right tabular-nums", zeroMatched ? "font-semibold text-amber-900" : "text-navy-900")}>
                        {soldQtyText}
                      </td>
                      <td className="text-right font-semibold tabular-nums text-navy-900">{formatRp(row.item.sales)}</td>
                      <td className="text-right text-navy-700">
                        {cmp ? (
                          <span className="inline-flex flex-col items-end tabular-nums">
                            <span>{cmp.qtyText}</span>
                            <span className="text-[11px] text-navy-500">{cmp.salesText}</span>
                          </span>
                        ) : (
                          <span className="text-navy-500">Belum ada</span>
                        )}
                      </td>
                      <td className="text-right tabular-nums text-navy-800">{fmtPctSafe(row.displaySharePct)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-cream-200 rounded-lg border border-cream-300 bg-white sm:hidden">
            {visibleRows.map((row) => {
              const cmp = formatComparison(row.item, row.unitLabel, showDailyRate);
              const soldQtyText = formatSoldQty(row.item, row.unitLabel, showDailyRate);
              const zeroMatched = row.item.matchedPromo && row.item.qty === 0;
              return (
                <li
                  key={`${row.item.vhpOutlet}|${row.item.menuName}`}
                  className={cn("space-y-1.5 p-2.5 text-xs", row.item.matchedPromo && "bg-emerald-50/70")}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-words font-semibold text-navy-900">{row.item.menuName}</span>
                    {showPromoSplit && (
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                          row.item.matchedPromo
                            ? "border border-emerald-300 bg-emerald-100 text-emerald-950"
                            : "bg-cream-200 text-navy-700",
                        )}
                      >
                        {row.item.matchedPromo ? "Terkait promo" : "Di luar promo"}
                      </span>
                    )}
                    {showOutletColumn && (
                      <span className="rounded bg-cream-100 px-1.5 py-0.5 text-[11px] text-navy-700">
                        {row.item.vhpOutlet}
                      </span>
                    )}
                  </div>
                  {zeroMatched && (
                    <p className="text-[11px] text-amber-900">Tidak terjual pada rentang promo (ada penjualan di pembanding)</p>
                  )}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-navy-700">
                    <div className="min-w-0">
                      <span className="text-navy-500">Terjual: </span>
                      <b className={cn("tabular-nums", zeroMatched ? "text-amber-900" : "text-navy-900")}>
                        {soldQtyText}
                      </b>
                    </div>
                    <div className="min-w-0 text-right">
                      <span className="text-navy-500">Nilai: </span>
                      <b className="tabular-nums text-navy-900">{formatRp(row.item.sales)}</b>
                    </div>
                    <div className="col-span-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <div className="min-w-0">
                        <span className="text-navy-500">Pembanding: </span>
                        {cmp ? (
                          <span className="inline-flex flex-wrap gap-x-1">
                            <span className="tabular-nums">{cmp.qtyText}</span>
                            <span className="tabular-nums text-navy-600">{`(${cmp.salesText})`}</span>
                          </span>
                        ) : (
                          <span>Belum ada</span>
                        )}
                      </div>
                      <div className="shrink-0">
                        <span className="text-navy-500">Kontribusi: </span>
                        <span className="font-semibold tabular-nums text-navy-900">{fmtPctSafe(row.displaySharePct)}</span>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {canExpand && (
        <div className="flex justify-center pt-0.5">
          <button
            type="button"
            aria-expanded={showAllNonPromo}
            onClick={onToggleExpand}
            className="rounded-full border border-cream-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-navy-800 hover:bg-cream-100"
          >
            {hiddenCount > 0 ? `Tampilkan semua ${totalFilteredCount} barang` : "Ringkas daftar"}
          </button>
        </div>
      )}
    </section>
  );
}

function Panel({ panel, range }: { panel: OutletPromoPanel; range: string }) {
  // Tanpa pilihan bawaan: promo sebulan penuh akan mengarsir seluruh grafik. Label di tiap jalur sudah memuat efeknya.
  const [picked, setPicked] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<SalesScopeMode>("target");
  const [selectedVhpOutlet, setSelectedVhpOutlet] = useState<string>("ALL");
  const [matchFilter, setMatchFilter] = useState<MatchFilterMode>("all");
  const [showAllNonPromo, setShowAllNonPromo] = useState(false);

  const handlePick = (nextId: string | null) => {
    setPicked(nextId);
    setScopeMode("target");
    setSelectedVhpOutlet("ALL");
    setMatchFilter("all");
    setShowAllNonPromo(false);
  };

  const handleScopeMode = (mode: SalesScopeMode) => {
    setScopeMode(mode);
    setSelectedVhpOutlet("ALL");
    setMatchFilter("all");
    setShowAllNonPromo(false);
  };

  const handleSelectVhpOutlet = (vhpOutlet: string) => {
    setSelectedVhpOutlet(vhpOutlet);
    setMatchFilter("all");
    setShowAllNonPromo(false);
  };

  const visibleLanes = panel.lanes;
  const visibleEvents = visibleLanes.filter(isEventLane);

  const activeId = hovered ?? picked;
  const active = visibleLanes.find((l) => l.id === activeId) ?? null;
  const pickedLane = visibleLanes.find((l) => l.id === picked) ?? null;
  const activeSafeUrl = safeHttpUrl(active?.url);
  const isHoverPreview = Boolean(hovered && hovered !== picked);
  const n = panel.points.length;
  const dataDays = panel.points.filter((p) => p.value !== null).length;

  const promoSplit = useMemo<DailyPromoSplit | null>(() => {
    if (!active || isEventLane(active)) return null;
    if (active.effect.state === "menu-tidak-cocok" || active.effect.state === "menunggu") return null;
    const detail = active.salesDetail;
    const rows = detail?.dailySplit;
    if (!detail?.hasData || !rows || rows.length === 0) return null;

    const byIndex = new Map<number, DailyPromoSplitPoint>();
    for (let i = 0; i < panel.points.length; i += 1) {
      const pt = panel.points[i];
      let matchedSales = 0;
      let unmatchedSales = 0;
      for (const entry of rows) {
        if (entry.day >= pt.start && entry.day <= pt.end) {
          matchedSales += entry.matchedSales;
          unmatchedSales += entry.unmatchedSales;
        }
      }
      const totalSales = matchedSales + unmatchedSales;
      if (totalSales > 0) {
        byIndex.set(i, {
          matchedSales: Math.round(matchedSales),
          unmatchedSales: Math.round(unmatchedSales),
          totalSales: Math.round(totalSales),
          matchedSharePct: Math.round((matchedSales / totalSales) * 1000) / 10,
        });
      }
    }
    if (byIndex.size === 0) return null;

    return {
      byIndex,
      matchedSalesTotal: detail.matchedSales,
      unmatchedSalesTotal: detail.unmatchedSales,
      overallSharePct: detail.matchedSharePct,
    };
  }, [active, panel.points]);

  const dayNote = (i: number): string | null => {
    const onDay = visibleLanes.filter((l) => l.from <= i && i <= l.to);
    if (!onDay.length) return null;
    const events = onDay.filter(isEventLane).map((l) => l.title);
    const promos = onDay.filter((l) => !isEventLane(l)).map((l) => l.title);
    const parts: string[] = [];
    if (events.length) {
      parts.push(`event: ${events.length > 2 ? `${events.slice(0, 2).join(", ")}, dan ${events.length - 2} event lain` : events.join(", ")}`);
    }
    if (promos.length) {
      parts.push(`promo: ${promos.length > 2 ? `${promos.slice(0, 2).join(", ")}, dan ${promos.length - 2} promo lain` : promos.join(", ")}`);
    }
    return parts.join(" · ");
  };

  return (
    <article className="rounded-xl border border-cream-300 bg-white p-4" aria-label={`Audit promo dan event ${panel.label}`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h4 className="text-lg font-semibold text-navy-900">{panel.label}</h4>
          {panel.comparison && (
            <p className="text-xs text-navy-600">Pembanding seragam: {panel.comparison.label}</p>
          )}
        </div>
        <p className="text-sm text-navy-700">
          {panel.total === null ? (
            `Belum ada data kasir pada ${range}`
          ) : (
            <>
              Revenue {range}: <b className="tabular-nums text-navy-900">{formatRpShort(panel.total)}</b>
              {panel.unit === "hari" && dataDays > 0 && <> · rata-rata {formatRpShort(panel.total / dataDays)} per hari</>}
            </>
          )}
          <span className="text-navy-500"> · kasir VHP {panel.revenueOutlet}</span>
        </p>
      </div>
      {panel.note && <p className="mb-3 rounded-lg bg-cream-100 px-3 py-2 text-sm text-navy-700">{panel.note}</p>}
      <DailyColumns
        points={panel.points}
        unit={panel.unit}
        lastIndex={panel.lastIndex}
        shape="batang"
        label={`Revenue ${panel.label} per ${panel.unit}`}
        shade={active && n > 0 ? { from: active.from, to: active.to } : null}
        promoSplit={promoSplit}
        headline={
          active
            ? promoSplit && promoSplit.overallSharePct !== null
              ? `${active.title}: ${active.periodText} · Dominasi promo ${formatPct(promoSplit.overallSharePct)}`
              : `${isEventLane(active) ? "Event " : ""}${active.title}: ${active.periodText}`
            : null
        }
        dayNote={dayNote}
        below={
          visibleLanes.length > 0 ? (
            <div>
              <EventAxisPins
                events={visibleEvents}
                points={panel.points}
                n={n}
                activeId={activeId}
                pickedId={picked}
                onPick={handlePick}
                onHover={setHovered}
              />
              <p className="mt-2 text-xs text-navy-600">{summaryCountText(visibleLanes)}</p>
              <Lanes
                lanes={visibleLanes}
                points={panel.points}
                n={n}
                activeId={activeId}
                pickedId={picked}
                onPick={handlePick}
                onHover={setHovered}
              />
            </div>
          ) : null
        }
      />
      {panel.lanes.length === 0 ? (
        <p className="mt-3 rounded-lg bg-cream-100 px-3 py-2 text-sm text-navy-700">
          Belum ada promo atau event Sanghyang yang tercatat di outlet ini pada {range}.
        </p>
      ) : (
        <>
          <div className="mt-3 min-h-12 space-y-1 rounded-lg bg-cream-100 px-3 py-2 text-sm text-navy-800" aria-live="polite">
            {active ? (
              <>
                <p className="break-words">
                  {isEventLane(active) && (
                    <span className="mr-1.5 inline-block rounded-full border border-navy-900 bg-lemon px-2 py-0.5 align-middle text-[11px] font-bold text-navy-950">
                      Event
                    </span>
                  )}
                  <b className="text-navy-900">{titleWithPeriod(active.title)}</b> {effectSentence(active.effect, panel.dataUntil)}
                  {activeSafeUrl && (
                    <>
                      {" "}
                      <a
                        href={activeSafeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-navy-900 underline"
                      >
                        Buka sumber
                      </a>
                    </>
                  )}
                </p>
                {active.effect.matchedMenus.length > 0 && (
                  <p className="text-xs text-navy-600">
                    Menu kasir VHP yang dihitung: {active.effect.matchedMenus.slice(0, 8).join(", ")}
                    {active.effect.matchedMenus.length > 8 ? `, dan ${active.effect.matchedMenus.length - 8} lainnya` : ""}.
                  </p>
                )}
                {isEventLane(active) && (
                  <p className="text-xs text-navy-600">
                    Basis penilaian event: revenue harian kasir VHP {panel.revenueOutlet} pada tanggal event dibanding{" "}
                    {active.effect.comparisonBasis === "hari-sama" ? "rata-rata hari yang sama" : "rata-rata harian"} dalam periode pembanding{" "}
                    {rangeText(active.effect.beforeFrom, active.effect.beforeTo)}.
                  </p>
                )}
                {isHoverPreview && (
                  <p className="text-xs font-medium text-navy-700">
                    Klik untuk membuka rincian barang terjual di kasir VHP.
                  </p>
                )}
              </>
            ) : (
              <p>
                Klik salah satu promo atau event untuk mengarsir harinya di grafik dan membuka rincian penjualan barang di kasir VHP.
              </p>
            )}
          </div>
          {pickedLane && (
            <PromoSalesBreakdown
              lane={pickedLane}
              panelLabel={panel.label}
              scopeMode={scopeMode}
              selectedVhpOutlet={selectedVhpOutlet}
              matchFilter={matchFilter}
              showAllNonPromo={showAllNonPromo}
              onScopeMode={handleScopeMode}
              onSelectVhpOutlet={handleSelectVhpOutlet}
              onMatchFilter={setMatchFilter}
              onToggleExpand={() => setShowAllNonPromo((v) => !v)}
              onClose={() => handlePick(null)}
            />
          )}
        </>
      )}
    </article>
  );
}

/** Bagian atas kartu Audit Promo Outlet: revenue harian per outlet dengan penanda seluruh promo dan event pada periode terpilih. */
export function OutletPromoAudit({ panels, problem, range }: { panels: OutletPromoPanel[]; problem: string | null; range: string }) {
  return (
    <div className="space-y-3">
      {problem && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-base text-red-800">
          {problem}
        </p>
      )}
      {panels.map((panel) => (
        <Panel key={`${panel.id}|${panel.points[0]?.start ?? ""}|${panel.points.length}`} panel={panel} range={range} />
      ))}
      {panels.length > 0 && (
        <p className="text-sm text-navy-600">
          Batang hijau naik dan merah turun dibanding hari yang sama pekan lalu; saat promo dipilih, setiap batang terbagi dua lapis antara hijau (penjualan menu dipromosikan)
          dan abu-abu dual-tone (menu terjual non-promo) agar porsi dominasi promo langsung terlihat. Seluruh promo dan event yang berjalan pada periode terpilih ditampilkan
          langsung beserta statusnya (Aktif, Berakhir, atau Akan datang). Seluruh outlet memakai satu periode pembanding seragam sesuai aturan laporan Insight Pasar. Efek promo
          membandingkan rata-rata harian penjualan menu kasir VHP yang cocok selama promo terhadap rata-rata harian periode pembanding agar adil lintas durasi. Efek event
          membandingkan revenue harian outlet pada tanggal event terhadap rata-rata hari yang sama dalam periode pembanding. Klik promo atau event untuk membuka rincian barang
          terjual di kasir VHP pada outlet terkait maupun seluruh outlet. Postingan promo tanpa tanggal berakhir dinilai 7 hari sejak tayang. Naik atau turunnya belum tentu karena
          promo atau event: cek juga hari libur, tamu rombongan, dan cuaca.
        </p>
      )}
    </div>
  );
}
