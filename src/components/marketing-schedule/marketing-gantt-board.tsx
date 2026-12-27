"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  CalendarRange,
  Columns2,
  Crosshair,
  Database,
  Eye,
  GitBranch,
  LayoutList,
  Loader2,
  Minus,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/skeuo/ui";
import { addIsoDays } from "@/lib/forecast/calendar-features";
import { formatDateID, rangeText } from "@/lib/format-date";
import {
  buildGroupedGanttRows,
  buildHierarchicalTimeline,
  collapseAllYears,
  collectGroupIdsByLevel,
  computeHierarchicalBarGeometry,
  computeHierarchicalDateX,
  createDefaultColumnExpansion,
  expandAllYears,
  expandDateIntoView,
  expandQuarterWeeks,
  toggleExpandedQuarter,
  toggleExpandedWeek,
  toggleExpandedYear,
  type BarGeometry,
  type ColumnExpansionState,
  type GanttFilterState,
  type GroupedGanttRow,
  type HierarchicalTimelineScale,
} from "@/lib/marketing-schedule/gantt-tree";
import {
  buildCalendarDayMarkersMap,
  getIndonesiaCalendarEvents,
  getUpcomingIndonesiaMoments,
  isLongWeekendDay,
  type CalendarDayMarkers,
  type IndonesiaCalendarCategory,
  type IndonesiaCalendarEvent,
} from "@/lib/marketing-schedule/indonesia-calendar";
import {
  CAMPAIGN_CATEGORY_INFO,
  EVENT_CAMPAIGN_CATEGORIES,
  PROMO_CAMPAIGN_CATEGORIES,
  SCHEDULE_ITEM_KIND_LABELS,
  SCHEDULE_OUTLETS,
  SCHEDULE_OUTLET_MAP,
  SCHEDULE_STATUSES,
  SCHEDULE_STATUS_LABELS,
  campaignCategoriesForKind,
  type CampaignCategoryKey,
  type CampaignGroupKind,
  type MarketingScheduleItem,
  type MarketingSchedulePayload,
  type ScheduleOutletKey,
  type ScheduleSourceType,
  type ScheduleStatus,
  type VhpCampaignCatalog,
} from "@/lib/marketing-schedule/types";
import { cn } from "@/lib/utils";
import { HolidayStrip } from "./holiday-strip";
import {
  ScheduleItemModal,
  type ScheduleModalState,
  type SchedulePrefill,
} from "./schedule-item-modal";
import { VhpTargetBadges } from "./vhp-target-picker";

const START_YEAR = 2026;
const END_YEAR = 2036;
const HORIZON_START_ISO = `${START_YEAR}-01-01`;
const HORIZON_END_ISO = `${END_YEAR}-12-31`;
const HORIZON_YEARS: readonly number[] = Array.from(
  { length: END_YEAR - START_YEAR + 1 },
  (_, idx) => START_YEAR + idx,
);

const ROW_HEIGHT = 44;
const HEADER_YEAR_H = 28;
const HEADER_QUARTER_H = 26;
const HEADER_WEEK_H = 26;
const HEADER_DAY_H = 32;
const HEADER_CAL_H = 44;
const TOTAL_HEADER_H =
  HEADER_YEAR_H + HEADER_QUARTER_H + HEADER_WEEK_H + HEADER_DAY_H + HEADER_CAL_H;

const WBS_FULL_WIDTH = 640;
const WBS_COMPACT_WIDTH = 360;

const PILL_CATEGORY_PRIORITY: Readonly<Record<IndonesiaCalendarCategory, number>> = {
  national: 0,
  cuti: 1,
  commercial: 2,
  seasonal: 3,
};

const CALENDAR_CATEGORY_LABELS: Readonly<Record<IndonesiaCalendarCategory, string>> = {
  national: "Libur Nasional",
  cuti: "Cuti Bersama",
  commercial: "Momen Marketing",
  seasonal: "Musim Wisata",
};

interface PlacedCalendarPill {
  id: string;
  primary: IndonesiaCalendarEvent;
  events: IndonesiaCalendarEvent[];
  extraCount: number;
  leftPx: number;
  widthPx: number;
  lane: 0 | 1;
}

function estimateCalendarPillWidth(label: string, extraCount: number): number {
  const extraChars = extraCount > 0 ? String(extraCount).length + 2 : 0;
  return Math.min(130, Math.max(46, Math.ceil((label.length + extraChars) * 5.4) + 12));
}

function computeMilestoneCenterX(geo: BarGeometry): number {
  return Math.max(8, geo.leftPx + Math.min(geo.widthPx / 2, 16));
}

function prefillFromMoment(moment: IndonesiaCalendarEvent): SchedulePrefill {
  const leadDays = moment.category === "seasonal" ? 14 : moment.category === "commercial" ? 7 : 10;
  return {
    title: `Promo ${moment.name}`,
    description: moment.marketingHint,
    startDate: addIsoDays(moment.date, -leadDays),
    endDate: moment.endDate,
    itemKind: "promo",
    campaignCategory: "harga_spesial",
  };
}

function calendarPillTone(category: IndonesiaCalendarCategory): string {
  switch (category) {
    case "national":
      return "bg-ember-50 text-ember-700 border-ember-400/50 hover:bg-ember-100";
    case "cuti":
      return "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100";
    case "commercial":
      return "bg-teal-50 text-teal-900 border-teal-300 hover:bg-teal-100";
    default:
      return "bg-sky-50 text-sky-900 border-sky-200 hover:bg-sky-100";
  }
}

function statusBadgeTone(status: ScheduleStatus): string {
  switch (status) {
    case "active":
      return "bg-emerald-50 text-emerald-800";
    case "in_progress":
      return "bg-amber-50 text-amber-900";
    case "completed":
      return "bg-teal-50 text-teal-900";
    case "cancelled":
      return "bg-ember-50 text-ember-700";
    default:
      return "bg-cream-200 text-navy-700";
  }
}

function clampHorizonYear(iso: string): number {
  const yr = Number(iso.slice(0, 4));
  if (!Number.isFinite(yr)) return START_YEAR;
  return Math.min(END_YEAR, Math.max(START_YEAR, yr));
}

type VhpCatalogFetchResult =
  | { status: "ok"; catalog: VhpCampaignCatalog }
  | { status: "error"; error: string }
  | { status: "aborted" };

async function requestVhpCatalog(signal: AbortSignal): Promise<VhpCatalogFetchResult> {
  try {
    const res = await fetch("/api/marketing-schedule/vhp-catalog", {
      cache: "no-store",
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      data?: VhpCampaignCatalog;
      catalog?: VhpCampaignCatalog;
      error?: string;
    };
    if (signal.aborted) return { status: "aborted" };
    const resolved = body.data ?? body.catalog ?? null;
    if (!res.ok || !body.ok || !resolved || !Array.isArray(resolved.items)) {
      return {
        status: "error",
        error: body.error ?? "Gagal memuat katalog menu dan jenis kamar dari VHP Cloud.",
      };
    }
    return { status: "ok", catalog: resolved };
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return { status: "aborted" };
    }
    return {
      status: "error",
      error: "Koneksi terputus saat memuat katalog VHP Cloud (Baca-Saja).",
    };
  }
}

export function MarketingGanttBoard({
  initialData,
  initialVhpCatalog = null,
}: {
  initialData: MarketingSchedulePayload;
  initialVhpCatalog?: VhpCampaignCatalog | null;
}) {
  const [data, setData] = useState<MarketingSchedulePayload>(initialData);
  const [vhpCatalog, setVhpCatalog] = useState<VhpCampaignCatalog | null>(initialVhpCatalog);
  const [vhpCatalogLoading, setVhpCatalogLoading] = useState(!initialVhpCatalog);
  const [vhpCatalogError, setVhpCatalogError] = useState<string | null>(null);
  const vhpAbortRef = useRef<AbortController | null>(null);
  const [columnExpansion, setColumnExpansion] = useState<ColumnExpansionState>(() =>
    createDefaultColumnExpansion(initialData.todayIso, START_YEAR, END_YEAR),
  );
  const [activeYear, setActiveYear] = useState<number>(() => clampHorizonYear(initialData.todayIso));
  const [compactWbs, setCompactWbs] = useState(false);
  const [mobileView, setMobileView] = useState<"list" | "gantt">("list");

  const [showNationalCuti, setShowNationalCuti] = useState(true);
  const [showCommercial, setShowCommercial] = useState(true);
  const [showSeasonal, setShowSeasonal] = useState(true);

  const [filterOutlet, setFilterOutlet] = useState<"all" | ScheduleOutletKey>("all");
  const [filterKind, setFilterKind] = useState<"all" | CampaignGroupKind>("all");
  const [filterCategory, setFilterCategory] = useState<"all" | CampaignCategoryKey>("all");
  const [filterStatus, setFilterStatus] = useState<"all" | ScheduleStatus>("all");
  const [filterSource, setFilterSource] = useState<"all" | ScheduleSourceType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [selectedMoments, setSelectedMoments] = useState<IndonesiaCalendarEvent[]>([]);

  const [modalState, setModalState] = useState<ScheduleModalState>({ mode: "closed" });
  const [syncingSocial, setSyncingSocial] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(null);

  const ganttScrollRef = useRef<HTMLDivElement | null>(null);
  const didAutoScrollRef = useRef(false);

  const scale: HierarchicalTimelineScale = useMemo(
    () => buildHierarchicalTimeline(START_YEAR, END_YEAR, columnExpansion),
    [columnExpansion],
  );

  const enabledCalendarCategories = useMemo(() => {
    const set = new Set<IndonesiaCalendarCategory>();
    if (showNationalCuti) {
      set.add("national");
      set.add("cuti");
    }
    if (showCommercial) set.add("commercial");
    if (showSeasonal) set.add("seasonal");
    return set;
  }, [showNationalCuti, showCommercial, showSeasonal]);

  const calendarEvents = useMemo(
    () => getIndonesiaCalendarEvents(HORIZON_START_ISO, HORIZON_END_ISO, enabledCalendarCategories),
    [enabledCalendarCategories],
  );

  // Hitung penanda harian hanya untuk segmen kolom `granularity === "day"` yang sedang terbuka agar 0 lag.
  const dayMarkersMap = useMemo(() => {
    const dayRanges: Array<{ start: string; end: string }> = [];
    for (const leaf of scale.leafColumns) {
      if (leaf.granularity !== "day") continue;
      const last = dayRanges[dayRanges.length - 1];
      if (last && addIsoDays(last.end, 1) === leaf.startIso) {
        last.end = leaf.startIso;
      } else {
        dayRanges.push({ start: leaf.startIso, end: leaf.startIso });
      }
    }
    if (dayRanges.length === 0) return null;

    const merged = new Map<string, CalendarDayMarkers>();
    for (const seg of dayRanges) {
      const part = buildCalendarDayMarkersMap(seg.start, seg.end, enabledCalendarCategories);
      for (const [k, v] of part.entries()) {
        merged.set(k, v);
      }
    }
    return merged;
  }, [scale.leafColumns, enabledCalendarCategories]);

  const visibleSelectedMoments = useMemo(
    () => selectedMoments.filter((m) => enabledCalendarCategories.has(m.category)),
    [selectedMoments, enabledCalendarCategories],
  );

  const upcoming30Days = useMemo(
    () => getUpcomingIndonesiaMoments(data.todayIso, 30),
    [data.todayIso],
  );

  const filterState: GanttFilterState = useMemo(
    () => ({
      outlet: filterOutlet,
      status: filterStatus,
      source: filterSource,
      search: searchQuery,
      campaignKind: filterKind,
      campaignCategory: filterCategory,
    }),
    [filterOutlet, filterStatus, filterSource, searchQuery, filterKind, filterCategory],
  );

  const rows: GroupedGanttRow[] = useMemo(
    () => buildGroupedGanttRows(data.items, collapsedIds, filterState),
    [data.items, collapsedIds, filterState],
  );

  const groupIdsByLevel = useMemo(
    () => collectGroupIdsByLevel(data.items),
    [data.items],
  );

  const summaryStats = useMemo(() => {
    let rootCount = 0;
    let subTaskCount = 0;
    let activeCount = 0;
    let inProgressCount = 0;
    let socialCount = 0;
    for (const item of data.items) {
      if (item.parentId) subTaskCount += 1;
      else rootCount += 1;
      if (item.status === "active") activeCount += 1;
      if (item.status === "in_progress") inProgressCount += 1;
      if (item.sourceType === "social_sync") socialCount += 1;
    }
    return {
      total: data.items.length,
      rootCount,
      subTaskCount,
      runningTotal: activeCount + inProgressCount,
      activeCount,
      inProgressCount,
      socialCount,
    };
  }, [data.items]);

  const outletCounts = useMemo(() => {
    const map = new Map<ScheduleOutletKey, number>();
    for (const item of data.items) {
      map.set(item.outletKey, (map.get(item.outletKey) ?? 0) + 1);
    }
    return map;
  }, [data.items]);

  const leftPaneWidth = compactWbs ? WBS_COMPACT_WIDTH : WBS_FULL_WIDTH;

  const todayX = useMemo(
    () => computeHierarchicalDateX(data.todayIso, scale, "center"),
    [data.todayIso, scale],
  );
  const hasVisibleRows = rows.length > 0;

  const scrollToDate = useCallback(
    (iso: string, customScale: HierarchicalTimelineScale = scale, revealIntoView = false): boolean => {
      const container = ganttScrollRef.current;
      if (!container || container.clientWidth <= 0) return false;
      const x = computeHierarchicalDateX(iso, customScale, "center");
      if (x === null) return false;
      const visibleTimelineW = Math.max(240, container.clientWidth - leftPaneWidth);
      const targetLeft = Math.max(0, x - visibleTimelineW * 0.28);
      const reducedMotion =
        typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
      if (revealIntoView) {
        container.scrollIntoView({ block: "nearest", behavior });
      }
      container.scrollTo({ left: targetLeft, behavior });
      return true;
    },
    [leftPaneWidth, scale],
  );

  // Gulir awal otomatis agar garis "Hari Ini" masuk bidang pandang hanya saat kontainer Gantt benar-benar terlihat.
  useEffect(() => {
    if (didAutoScrollRef.current || !hasVisibleRows) return;
    const rafId = window.requestAnimationFrame(() => {
      const container = ganttScrollRef.current;
      if (!container || container.clientWidth <= 0) return;
      if (scrollToDate(data.todayIso, scale)) {
        didAutoScrollRef.current = true;
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [data.todayIso, hasVisibleRows, mobileView, scale, scrollToDate]);

  function scheduleScrollToDate(iso: string, nextScale: HierarchicalTimelineScale, revealIntoView = true) {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        scrollToDate(iso, nextScale, revealIntoView);
      });
    });
  }

  function handleJumpToDate(iso: string) {
    didAutoScrollRef.current = true;
    setMobileView("gantt");
    const clampedIso =
      iso < HORIZON_START_ISO ? HORIZON_START_ISO : iso > HORIZON_END_ISO ? HORIZON_END_ISO : iso;
    const nextExp = expandDateIntoView(clampedIso, columnExpansion, START_YEAR, END_YEAR);
    const nextScale = buildHierarchicalTimeline(START_YEAR, END_YEAR, nextExp);
    setColumnExpansion(nextExp);
    setActiveYear(clampHorizonYear(clampedIso));
    scheduleScrollToDate(clampedIso, nextScale, true);
  }

  function handleFocusToday() {
    didAutoScrollRef.current = true;
    setMobileView("gantt");
    const nextExp = createDefaultColumnExpansion(data.todayIso, START_YEAR, END_YEAR);
    const nextScale = buildHierarchicalTimeline(START_YEAR, END_YEAR, nextExp);
    setColumnExpansion(nextExp);
    setActiveYear(clampHorizonYear(data.todayIso));
    scheduleScrollToDate(data.todayIso, nextScale, true);
  }

  function handleCollapseAllYears() {
    didAutoScrollRef.current = true;
    setColumnExpansion(collapseAllYears());
    setSelectedMoments([]);
  }

  function handleExpandAllQuarters() {
    didAutoScrollRef.current = true;
    setColumnExpansion(expandAllYears(START_YEAR, END_YEAR));
    setSelectedMoments([]);
  }

  function handleExpandActiveYearWeeks() {
    didAutoScrollRef.current = true;
    const nextExp = expandQuarterWeeks(activeYear, START_YEAR, END_YEAR);
    const nextScale = buildHierarchicalTimeline(START_YEAR, END_YEAR, nextExp);
    setColumnExpansion(nextExp);
    scheduleScrollToDate(`${activeYear}-01-01`, nextScale, false);
  }

  function handleJumpToYear(year: number) {
    didAutoScrollRef.current = true;
    setMobileView("gantt");
    setActiveYear(year);
    const nextExp: ColumnExpansionState = columnExpansion.expandedYears.has(year)
      ? columnExpansion
      : toggleExpandedYear(year, columnExpansion);
    const nextScale = buildHierarchicalTimeline(START_YEAR, END_YEAR, nextExp);
    if (nextExp !== columnExpansion) setColumnExpansion(nextExp);
    scheduleScrollToDate(`${year}-01-01`, nextScale, false);
  }

  function handleFilterKindChange(nextKind: "all" | CampaignGroupKind) {
    setFilterKind(nextKind);
    if (nextKind !== "all" && filterCategory !== "all") {
      const allowed = campaignCategoriesForKind(nextKind);
      if (!allowed.includes(filterCategory)) {
        setFilterCategory("all");
      }
    }
  }

  useEffect(() => {
    if (initialVhpCatalog) return;
    const controller = new AbortController();
    vhpAbortRef.current = controller;
    let active = true;
    void requestVhpCatalog(controller.signal).then((result) => {
      if (!active || result.status === "aborted") return;
      if (result.status === "ok") {
        setVhpCatalog(result.catalog);
        setVhpCatalogError(null);
      } else {
        setVhpCatalogError(result.error);
      }
      setVhpCatalogLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
      if (vhpAbortRef.current === controller) vhpAbortRef.current = null;
    };
  }, [initialVhpCatalog]);

  const reloadVhpCatalog = useCallback(async () => {
    vhpAbortRef.current?.abort();
    const controller = new AbortController();
    vhpAbortRef.current = controller;
    setVhpCatalogLoading(true);
    setVhpCatalogError(null);
    const result = await requestVhpCatalog(controller.signal);
    if (result.status === "aborted") return;
    if (result.status === "ok") {
      setVhpCatalog(result.catalog);
      setVhpCatalogError(null);
    } else {
      setVhpCatalogError(result.error);
    }
    setVhpCatalogLoading(false);
  }, []);

  const refreshFromServer = useCallback(
    async (successMessage?: string): Promise<MarketingSchedulePayload | null> => {
      setReloading(true);
      try {
        const res = await fetch("/api/marketing-schedule", { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          data?: MarketingSchedulePayload;
          error?: string;
        };
        if (!res.ok || !body.ok || !body.data) {
          setFeedback({ tone: "error", text: body.error ?? "Gagal memuat ulang Jadwal Marketing." });
          return null;
        }
        setData(body.data);
        if (successMessage) setFeedback({ tone: "ok", text: successMessage });
        return body.data;
      } catch {
        setFeedback({ tone: "error", text: "Gagal terhubung ke server saat memuat ulang jadwal." });
        return null;
      } finally {
        setReloading(false);
      }
    },
    [],
  );

  async function handleSyncSocial() {
    if (!data.canEdit || syncingSocial) return;
    setSyncingSocial(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/marketing-schedule/sync-social", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        created?: number;
        updated?: number;
        skipped?: number;
        metaNote?: string | null;
        data?: MarketingSchedulePayload;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.data) {
        setFeedback({
          tone: "error",
          text: body.error ?? "Sinkronisasi promo media sosial gagal dijalankan.",
        });
        return;
      }
      setData(body.data);
      const created = body.created ?? 0;
      const updated = body.updated ?? 0;
      const skipped = body.skipped ?? 0;
      const summary = `Sinkronisasi promo sosmed selesai: ${created} baru, ${updated} diperbarui, ${skipped} sudah sesuai.`;
      setFeedback({
        tone: "ok",
        text: body.metaNote ? `${summary} (${body.metaNote})` : summary,
      });
    } catch {
      setFeedback({
        tone: "error",
        text: "Koneksi terputus saat menyinkronkan promo media sosial.",
      });
    } finally {
      setSyncingSocial(false);
    }
  }

  function toggleCollapse(id: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openCreateModal(parentItem?: MarketingScheduleItem | null, prefill?: SchedulePrefill) {
    if (!data.canEdit) return;
    setModalState({ mode: "create", parentItem: parentItem ?? null, prefill });
  }

  function openDetailModal(item: MarketingScheduleItem) {
    setModalState({ mode: "detail", item });
  }

  // Pita Kalender 2 Lajur Anti-Tumpuk (`lane 0` top 2px, `lane 1` top 22px) + pita latar musim wisata + garis vertikal tipis.
  const { seasonalHeaderSpans, placedPointPills, nonDayMarkerLines } = useMemo(() => {
    const seasonal: Array<{ ev: IndonesiaCalendarEvent; geo: BarGeometry }> = [];
    const pointEvents: Array<{ ev: IndonesiaCalendarEvent; anchorX: number }> = [];

    for (const ev of calendarEvents) {
      if (ev.category === "seasonal") {
        const geo = computeHierarchicalBarGeometry(ev.date, ev.endDate, scale);
        if (geo.visible) seasonal.push({ ev, geo });
        continue;
      }
      const x = computeHierarchicalDateX(ev.date, scale, "start");
      if (x === null) continue;
      pointEvents.push({ ev, anchorX: x });
    }

    // Indeks cepat daun terlipat (`year` / `quarter`) agar pill di tahun/kuartal terlipat tidak bocor lintas batas kolomnya.
    const findCoarseLeaf = (iso: string) => {
      let lo = 0;
      let hi = scale.leafColumns.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const leaf = scale.leafColumns[mid];
        if (iso < leaf.startIso) hi = mid - 1;
        else if (iso > leaf.endIso) lo = mid + 1;
        else return leaf;
      }
      return null;
    };

    const pills: PlacedCalendarPill[] = [];
    const coarseBuckets = new Map<string, PlacedCalendarPill>();
    const finePointEvents: Array<{ ev: IndonesiaCalendarEvent; anchorX: number }> = [];

    for (const entry of pointEvents) {
      const leaf = findCoarseLeaf(entry.ev.date);
      if (leaf && (leaf.granularity === "year" || leaf.granularity === "quarter")) {
        // Pisahkan Libur & Cuti (lane 0) vs Momen Marketing (lane 1) tepat di dalam batas piksel kolom tahun/kuartal.
        const lane: 0 | 1 = entry.ev.category === "commercial" ? 1 : 0;
        const bucketKey = `${leaf.key}:${lane}`;
        const existing = coarseBuckets.get(bucketKey);
        const maxCellWidth = Math.max(40, leaf.widthPx - 4);
        if (!existing) {
          const pill: PlacedCalendarPill = {
            id: entry.ev.id,
            primary: entry.ev,
            events: [entry.ev],
            extraCount: 0,
            leftPx: leaf.leftPx + 2,
            widthPx: Math.min(maxCellWidth, estimateCalendarPillWidth(entry.ev.shortLabel, 0)),
            lane,
          };
          coarseBuckets.set(bucketKey, pill);
          pills.push(pill);
        } else {
          existing.events.push(entry.ev);
          existing.extraCount = existing.events.length - 1;
          existing.id = existing.events.map((e) => e.id).join("|");
          const candPrio = PILL_CATEGORY_PRIORITY[entry.ev.category];
          const curPrio = PILL_CATEGORY_PRIORITY[existing.primary.category];
          if (candPrio < curPrio || (candPrio === curPrio && entry.ev.date < existing.primary.date)) {
            existing.primary = entry.ev;
          }
          existing.widthPx = Math.min(
            maxCellWidth,
            estimateCalendarPillWidth(existing.primary.shortLabel, existing.extraCount),
          );
        }
      } else {
        finePointEvents.push(entry);
      }
    }

    const laneLastPill: [PlacedCalendarPill | null, PlacedCalendarPill | null] = [null, null];
    const lanePrevRightPx: [number, number] = [-Infinity, -Infinity];
    const laneRightPx: [number, number] = [-Infinity, -Infinity];
    const PILL_GAP_PX = 2;

    for (const { ev, anchorX } of finePointEvents) {
      const estW = estimateCalendarPillWidth(ev.shortLabel, 0);
      const desiredLeft = Math.max(2, Math.min(anchorX + 2, scale.totalWidthPx - estW - 2));

      let chosenLane: 0 | 1 | null = null;
      if (desiredLeft >= laneRightPx[0] + PILL_GAP_PX) {
        chosenLane = 0;
      } else if (desiredLeft >= laneRightPx[1] + PILL_GAP_PX) {
        chosenLane = 1;
      }

      if (chosenLane !== null) {
        const pill: PlacedCalendarPill = {
          id: ev.id,
          primary: ev,
          events: [ev],
          extraCount: 0,
          leftPx: desiredLeft,
          widthPx: estW,
          lane: chosenLane,
        };
        pills.push(pill);
        lanePrevRightPx[chosenLane] = laneRightPx[chosenLane];
        laneLastPill[chosenLane] = pill;
        laneRightPx[chosenLane] = desiredLeft + estW;
      } else {
        // Kedua lajur terisi pada posisi X ini -> gabungkan ke klaster lajur yang paling dekat (ujung kanan lebih kecil).
        const targetLane: 0 | 1 = laneRightPx[0] <= laneRightPx[1] ? 0 : 1;
        const target = laneLastPill[targetLane];
        if (target) {
          target.events.push(ev);
          target.extraCount = target.events.length - 1;
          target.id = target.events.map((e) => e.id).join("|");
          const candPrio = PILL_CATEGORY_PRIORITY[ev.category];
          const curPrio = PILL_CATEGORY_PRIORITY[target.primary.category];
          if (candPrio < curPrio || (candPrio === curPrio && ev.date < target.primary.date)) {
            target.primary = ev;
          }
          const updatedW = estimateCalendarPillWidth(target.primary.shortLabel, target.extraCount);
          const minLeft = Math.max(2, lanePrevRightPx[targetLane] + PILL_GAP_PX);
          const nextLeft = Math.max(minLeft, Math.min(target.leftPx, scale.totalWidthPx - updatedW - 2));
          const maxAvailW = Math.max(36, scale.totalWidthPx - nextLeft - 2);
          target.leftPx = nextLeft;
          target.widthPx = Math.min(updatedW, maxAvailW);
          laneRightPx[targetLane] = target.leftPx + target.widthPx;
        }
      }
    }

    // Garis penanda tipis di badan Gantt untuk Libur Nasional & Momen Komersial pada kolom minggu/kuartal (bukan tahun terlipat).
    const markerLines: Array<{ id: string; x: number; category: "national" | "commercial" }> = [];
    const seenBucket = new Set<string>();
    for (const { ev } of pointEvents) {
      if (ev.category !== "national" && ev.category !== "commercial") continue;
      if (dayMarkersMap?.has(ev.date)) continue;
      const leaf = findCoarseLeaf(ev.date);
      if (leaf?.granularity === "year") continue;
      const cx = computeHierarchicalDateX(ev.date, scale, "center");
      if (cx === null) continue;
      const bucket = `${ev.category}:${Math.round(cx / 4)}`;
      if (seenBucket.has(bucket)) continue;
      seenBucket.add(bucket);
      markerLines.push({ id: ev.id, x: cx, category: ev.category });
    }

    return {
      seasonalHeaderSpans: seasonal,
      placedPointPills: pills,
      nonDayMarkerLines: markerLines,
    };
  }, [calendarEvents, scale, dayMarkersMap]);

  // Geometri batang untuk seluruh baris terlihat + koordinat panah ketergantungan SVG.
  const { rowGeometries, dependencyPaths } = useMemo(() => {
    const geos = rows.map((row) =>
      computeHierarchicalBarGeometry(row.effectiveStart, row.effectiveEnd, scale),
    );
    const indexByItemId = new Map<string, number>();
    rows.forEach((r, idx) => {
      if (r.rowType === "item") indexByItemId.set(r.item.id, idx);
    });

    const paths: Array<{
      key: string;
      d: string;
      highlighted: boolean;
    }> = [];

    rows.forEach((row, toIdx) => {
      if (row.rowType !== "item") return;
      const depId = row.item.dependsOnId;
      if (!depId) return;
      const fromIdx = indexByItemId.get(depId);
      if (fromIdx === undefined) return;
      const fromRow = rows[fromIdx];
      if (fromRow.rowType !== "item") return;
      const fromGeo = geos[fromIdx];
      const toGeo = geos[toIdx];
      if (!fromGeo.visible || !toGeo.visible) return;

      const fromIsMilestone = fromRow.item.itemKind === "milestone" && !fromRow.isSummary;
      const toIsMilestone = row.item.itemKind === "milestone" && !row.isSummary;
      const x1 = fromIsMilestone
        ? computeMilestoneCenterX(fromGeo) + 8
        : fromGeo.leftPx + fromGeo.widthPx;
      const y1 = fromIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
      const x2 = toIsMilestone ? computeMilestoneCenterX(toGeo) - 8 : toGeo.leftPx;
      const y2 = toIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
      const endX = Math.max(0, x2 - 2);

      let d: string;
      if (endX >= x1 + 12) {
        const elbowX = x1 + 8;
        d = `M ${x1} ${y1} L ${elbowX} ${y1} L ${elbowX} ${y2} L ${endX} ${y2}`;
      } else {
        const midY = y1 < y2 ? y1 + ROW_HEIGHT / 2 : y1 - ROW_HEIGHT / 2;
        const outX = x1 + 10;
        const inX = Math.max(4, endX - 10);
        d = `M ${x1} ${y1} L ${outX} ${y1} L ${outX} ${midY} L ${inX} ${midY} L ${inX} ${y2} L ${endX} ${y2}`;
      }

      paths.push({
        key: `${depId}->${row.item.id}`,
        d,
        highlighted: hoveredRowId === depId || hoveredRowId === row.item.id,
      });
    });

    return { rowGeometries: geos, dependencyPaths: paths };
  }, [rows, scale, hoveredRowId]);

  const hasActiveFilter =
    filterOutlet !== "all" ||
    filterKind !== "all" ||
    filterCategory !== "all" ||
    filterStatus !== "all" ||
    filterSource !== "all" ||
    searchQuery.trim().length > 0;

  const hasAnyGroupOrParent =
    groupIdsByLevel.allGroupIds.length > 0 || groupIdsByLevel.itemParentIds.length > 0;

  const nearestMoment = upcoming30Days[0] ?? null;
  const nextUpcomingMoment = upcoming30Days.find((ev) => ev.date > data.todayIso) ?? null;

  return (
    <div className="w-full space-y-5">
      {/* Header Halaman */}
      <PageHeader
        title="Jadwal Marketing"
        subtitle="Perencanaan promo, event, dan program lintas outlet 2026 s.d. 2036 beserta pantauan promo media sosial."
        actions={
          <>
            {!data.canEdit && (
              <span className="inline-flex min-h-11 items-center gap-2 rounded-full border border-cream-300 bg-cream-200 px-4 text-sm font-bold text-navy-800">
                <Eye className="h-4 w-4" aria-hidden />
                <span>Mode Hanya Lihat</span>
              </span>
            )}
            {data.canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => openCreateModal()}
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                >
                  <Plus className="h-4 w-4 text-lemon" aria-hidden />
                  <span>Tambah Promo / Event</span>
                </button>
                <button
                  type="button"
                  disabled={syncingSocial}
                  onClick={handleSyncSocial}
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                >
                  {syncingSocial ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <RefreshCw className="h-4 w-4" aria-hidden />
                  )}
                  <span>{syncingSocial ? "Menyinkronkan..." : "Sinkron Promo Sosmed"}</span>
                </button>
              </>
            )}
            <button
              type="button"
              disabled={reloading}
              onClick={() => refreshFromServer("Data Jadwal Marketing diperbarui.")}
              className="btn-secondary inline-flex items-center gap-2 text-sm"
            >
              <RotateCw className={cn("h-4 w-4", reloading && "animate-spin")} aria-hidden />
              <span>Muat Ulang</span>
            </button>
          </>
        }
      />

      {/* Pesan Umpan Balik / Catatan Koneksi Sosmed */}
      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm font-medium",
            feedback.tone === "error"
              ? "border-ember-400/50 bg-ember-50 text-ember-700"
              : feedback.tone === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-cream-300 bg-white text-navy-800",
          )}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Tutup pemberitahuan"
            className="rounded-full p-1 hover:bg-black/5"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      {data.socialMeta.metaNote && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-cream-300 bg-white/80 px-4 py-2.5 text-xs text-navy-700">
          <Radio className="h-3.5 w-3.5 shrink-0 text-teal-700" aria-hidden />
          <span>{data.socialMeta.metaNote}</span>
        </div>
      )}

      {/* Pita Ringkasan 4 Metrik Non-Rupiah */}
      <section aria-label="Ringkasan jadwal marketing" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Total Jadwal Terdaftar"
          value={summaryStats.total.toLocaleString("id-ID")}
          suffix="item"
          detail={
            summaryStats.total > 0
              ? `${summaryStats.rootCount} program/promo induk · ${summaryStats.subTaskCount} sub-tugas`
              : "Belum ada jadwal tersimpan"
          }
          icon={CalendarRange}
        />
        <MetricCard
          label="Berjalan & Persiapan"
          value={summaryStats.runningTotal.toLocaleString("id-ID")}
          suffix="aktif"
          detail={`${summaryStats.activeCount} sedang berjalan · ${summaryStats.inProgressCount} dalam persiapan`}
          icon={GitBranch}
        />
        <MetricCard
          label="Terpantau dari Sosmed (2026+)"
          value={summaryStats.socialCount.toLocaleString("id-ID")}
          suffix="promo"
          detail={
            summaryStats.socialCount > 0
              ? `${data.socialMeta.persistedSocialCount} tersimpan · ${data.socialMeta.liveVirtualCount} deteksi langsung`
              : "Belum ada promo sosmed terdeteksi"
          }
          icon={Radio}
        />
        <MetricCard
          label="Momen Libur & Marketing (30 Hari)"
          value={upcoming30Days.length.toLocaleString("id-ID")}
          suffix="momen"
          detail={
            !nearestMoment
              ? "Tidak ada momen dalam 30 hari"
              : nearestMoment.date <= data.todayIso
                ? nextUpcomingMoment
                  ? `Sedang berlangsung: ${nearestMoment.shortLabel} · Berikutnya: ${nextUpcomingMoment.shortLabel} (${formatDateID(nextUpcomingMoment.date)})`
                  : `Sedang berlangsung: ${nearestMoment.shortLabel} (s.d. ${formatDateID(nearestMoment.endDate)})`
                : `Terdekat: ${nearestMoment.shortLabel} (${formatDateID(nearestMoment.date)})`
          }
          icon={CalendarDays}
        />
      </section>

      {/* Bar Status Koneksi Katalog VHP Cloud (Baca-Saja) */}
      <div
        role={vhpCatalogError ? "alert" : "status"}
        className={cn(
          "flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-4 py-2.5 text-xs",
          vhpCatalogError
            ? "border-ember-400/50 bg-ember-50/90 text-ember-700"
            : vhpCatalog
              ? "border-emerald-200 bg-emerald-50/70 text-emerald-950"
              : "border-cream-300 bg-white/85 text-navy-700",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {vhpCatalogError ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-ember-600" aria-hidden />
          ) : vhpCatalog ? (
            <Database className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden />
          ) : (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-navy-600" aria-hidden />
          )}

          {vhpCatalogError ? (
            <span className="font-medium">{`VHP Cloud (Baca-Saja): ${vhpCatalogError}`}</span>
          ) : vhpCatalog ? (
            <span className="font-semibold tabular-nums">
              {`VHP Cloud (Baca-Saja): ${vhpCatalog.roomCategoryCount.toLocaleString("id-ID")} tipe kamar · ${vhpCatalog.posMenuCount.toLocaleString("id-ID")} menu aktif`}
              {vhpCatalog.packageAndRateCount > 0
                ? ` · ${vhpCatalog.packageAndRateCount.toLocaleString("id-ID")} paket & rate`
                : ""}
              {vhpCatalog.businessDate
                ? ` · Data per ${formatDateID(vhpCatalog.businessDate)}`
                : vhpCatalog.syncedAt
                  ? ` · Sinkron ${formatDateID(vhpCatalog.syncedAt)}`
                  : ""}
            </span>
          ) : (
            <span className="font-medium">
              VHP Cloud (Baca-Saja): Memuat daftar tipe kamar dan menu aktif...
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={vhpCatalogLoading}
          onClick={() => void reloadVhpCatalog()}
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3 text-[11px] font-semibold text-navy-800 hover:bg-cream-100 disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3 w-3", vhpCatalogLoading && "animate-spin")} aria-hidden />
          <span>Muat Ulang VHP</span>
        </button>
      </div>

      {/* Strip Kalender Libur & Momen Marketing Indonesia (Horizon 2026 s.d. 2036) */}
      <HolidayStrip
        events={calendarEvents}
        todayIso={data.todayIso}
        rangeLabel={`${START_YEAR} s.d. ${END_YEAR}`}
        canEdit={data.canEdit}
        onJumpToDate={(iso) => handleJumpToDate(iso)}
        onPlanPromoFromMoment={(moment) => openCreateModal(null, prefillFromMoment(moment))}
      />

      {/* Workspace Utama Gantt Chart */}
      <section aria-label="Papan Gantt Chart Jadwal Marketing" className="skeuo-card space-y-4 p-4 md:p-5">
        {/* Baris Kontrol 1: Preset Grouping Kolom 4-Tingkat + Chip Lompat Cepat 2026..2036 */}
        <div className="space-y-2.5 border-b border-cream-200 pb-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Preset tampilan kolom linimasa"
            >
              <button
                type="button"
                onClick={handleFocusToday}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-navy-900/20 bg-lemon/80 px-3 text-xs font-bold text-navy-950 hover:bg-lemon"
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden />
                <span>Fokus Hari Ini</span>
              </button>
              <button
                type="button"
                onClick={handleCollapseAllYears}
                aria-pressed={columnExpansion.expandedYears.size === 0}
                className={cn(
                  "min-h-9 rounded-full px-3 text-xs font-semibold",
                  columnExpansion.expandedYears.size === 0
                    ? "skeuo-pill-dark"
                    : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                Semua Tahun
              </button>
              <button
                type="button"
                onClick={handleExpandAllQuarters}
                aria-pressed={
                  columnExpansion.expandedYears.size === HORIZON_YEARS.length &&
                  columnExpansion.expandedQuarters.size === 0
                }
                className={cn(
                  "min-h-9 rounded-full px-3 text-xs font-semibold",
                  columnExpansion.expandedYears.size === HORIZON_YEARS.length &&
                    columnExpansion.expandedQuarters.size === 0
                    ? "skeuo-pill-dark"
                    : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                Buka Quarter
              </button>
              <button
                type="button"
                onClick={handleExpandActiveYearWeeks}
                className="min-h-9 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-700 hover:bg-cream-100"
              >
                {`Buka Minggu (${activeYear})`}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Penanda Kalender Indonesia">
              <CalendarTogglePill
                label="Libur Nasional & Cuti"
                active={showNationalCuti}
                dotClass="bg-ember-500"
                onClick={() => setShowNationalCuti((v) => !v)}
              />
              <CalendarTogglePill
                label="Momen Marketing"
                active={showCommercial}
                dotClass="bg-teal-600"
                onClick={() => setShowCommercial((v) => !v)}
              />
              <CalendarTogglePill
                label="Musim Wisata & Ramadhan"
                active={showSeasonal}
                dotClass="bg-sky-600"
                onClick={() => setShowSeasonal((v) => !v)}
              />
            </div>
          </div>

          {/* Chip Lompat Cepat Tahun 2026 s.d. 2036 */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Lompat cepat ke tahun 2026 sampai 2036">
            <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-navy-500">
              Horizon 10 Tahun:
            </span>
            {HORIZON_YEARS.map((yr) => {
              const isExpanded = columnExpansion.expandedYears.has(yr);
              const isActive = activeYear === yr;
              return (
                <button
                  key={yr}
                  type="button"
                  onClick={() => handleJumpToYear(yr)}
                  aria-pressed={isExpanded}
                  title={isExpanded ? `Lompat ke tahun ${yr} (terbuka)` : `Buka dan lompat ke tahun ${yr}`}
                  className={cn(
                    "min-h-7 rounded-full px-2.5 text-xs font-semibold tabular-nums transition-colors",
                    isActive && isExpanded
                      ? "bg-navy-900 text-lemon"
                      : isExpanded
                        ? "border border-navy-900/30 bg-cream-200 text-navy-900 hover:bg-cream-300"
                        : "border border-cream-300 bg-white text-navy-600 hover:bg-cream-100 hover:text-navy-900",
                  )}
                >
                  {yr}
                </button>
              );
            })}
          </div>
        </div>

        {/* Baris Kontrol 2: Pencarian + Filter Jenis/Kategori/Status/Sumber + Kontrol Buka/Lipat Baris 1-Klik */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Pencarian */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-navy-400"
                aria-hidden
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  const next = e.target.value;
                  setSearchQuery(next);
                  if (next.trim().length > 0) {
                    setCollapsedIds((prev) => (prev.size > 0 ? new Set() : prev));
                  }
                }}
                aria-label="Cari judul, kategori, menu atau kamar VHP, PIC, atau kanal"
                placeholder="Cari judul, kategori, menu/kamar VHP, PIC..."
                className="h-9 w-56 rounded-full border border-cream-300 bg-white pl-8 pr-3 text-xs font-medium text-navy-900 focus:border-navy-800 focus:outline-none sm:w-64"
              />
            </div>

            {/* Filter Jenis Kampanye (Promo vs Event) */}
            <select
              aria-label="Saring jenis kampanye"
              value={filterKind}
              onChange={(e) => handleFilterKindChange(e.target.value as "all" | CampaignGroupKind)}
              className="h-9 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800"
            >
              <option value="all">Semua Jenis</option>
              <option value="promo">Promo</option>
              <option value="event">Event</option>
            </select>

            {/* Filter Kategori Kampanye */}
            <select
              aria-label="Saring kategori kampanye"
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value as "all" | CampaignCategoryKey)}
              className="h-9 max-w-[200px] rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800"
            >
              <option value="all">Semua Kategori</option>
              {filterKind === "promo" ? (
                PROMO_CAMPAIGN_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CAMPAIGN_CATEGORY_INFO[cat].label}
                  </option>
                ))
              ) : filterKind === "event" ? (
                EVENT_CAMPAIGN_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CAMPAIGN_CATEGORY_INFO[cat].label}
                  </option>
                ))
              ) : (
                <>
                  <optgroup label="Promo">
                    {PROMO_CAMPAIGN_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {CAMPAIGN_CATEGORY_INFO[cat].label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Event">
                    {EVENT_CAMPAIGN_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {CAMPAIGN_CATEGORY_INFO[cat].label}
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
            </select>

            {/* Filter Status */}
            <select
              aria-label="Saring status jadwal"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as "all" | ScheduleStatus)}
              className="h-9 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800"
            >
              <option value="all">Semua Status</option>
              {SCHEDULE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {SCHEDULE_STATUS_LABELS[st]}
                </option>
              ))}
            </select>

            {/* Filter Sumber */}
            <select
              aria-label="Saring sumber jadwal"
              value={filterSource}
              onChange={(e) => setFilterSource(e.target.value as "all" | ScheduleSourceType)}
              className="h-9 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800"
            >
              <option value="all">Semua Sumber</option>
              <option value="manual">Rencana Tim</option>
              <option value="social_sync">Promo Sosmed</option>
            </select>
          </div>

          {/* Kontrol Buka / Lipat Baris Multi-Level 1-Klik */}
          {hasAnyGroupOrParent && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Buka atau lipat hierarki baris">
              <button
                type="button"
                onClick={() => setCollapsedIds(new Set())}
                className="min-h-8 rounded-full border border-cream-300 bg-white px-2.5 text-xs font-semibold text-navy-700 hover:bg-cream-100"
              >
                Buka Semua
              </button>
              <button
                type="button"
                onClick={() =>
                  setCollapsedIds(
                    new Set([...groupIdsByLevel.categoryIds, ...groupIdsByLevel.itemParentIds]),
                  )
                }
                className="min-h-8 rounded-full border border-cream-300 bg-white px-2.5 text-xs font-semibold text-navy-700 hover:bg-cream-100"
              >
                Ke Kategori
              </button>
              <button
                type="button"
                onClick={() =>
                  setCollapsedIds(
                    new Set([
                      ...groupIdsByLevel.kindIds,
                      ...groupIdsByLevel.categoryIds,
                      ...groupIdsByLevel.itemParentIds,
                    ]),
                  )
                }
                className="min-h-8 rounded-full border border-cream-300 bg-white px-2.5 text-xs font-semibold text-navy-700 hover:bg-cream-100"
              >
                Ke Jenis
              </button>
              <button
                type="button"
                onClick={() =>
                  setCollapsedIds(
                    new Set([
                      ...groupIdsByLevel.outletIds,
                      ...groupIdsByLevel.kindIds,
                      ...groupIdsByLevel.categoryIds,
                      ...groupIdsByLevel.itemParentIds,
                    ]),
                  )
                }
                className="min-h-8 rounded-full border border-cream-300 bg-white px-2.5 text-xs font-semibold text-navy-700 hover:bg-cream-100"
              >
                Ke Outlet
              </button>
            </div>
          )}
        </div>

        {/* Baris Kontrol 3: Pill Filter Outlet (Semua 9 Outlet) */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Saring jadwal per outlet">
          <button
            type="button"
            onClick={() => setFilterOutlet("all")}
            aria-pressed={filterOutlet === "all"}
            className={cn(
              "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold",
              filterOutlet === "all"
                ? "skeuo-pill-dark"
                : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
            )}
          >
            <span>Semua Outlet</span>
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums",
                filterOutlet === "all" ? "bg-lemon text-navy-950" : "bg-cream-200 text-navy-700",
              )}
            >
              {data.items.length}
            </span>
          </button>

          {SCHEDULE_OUTLETS.map((outlet) => {
            const count = outletCounts.get(outlet.key) ?? 0;
            const active = filterOutlet === outlet.key;
            return (
              <button
                key={outlet.key}
                type="button"
                onClick={() => setFilterOutlet(outlet.key)}
                aria-pressed={active}
                className={cn(
                  "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold",
                  active
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: outlet.barColor }}
                />
                <span>{outlet.shortLabel}</span>
                {count > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums",
                      active ? "bg-lemon text-navy-950" : "bg-cream-200 text-navy-700",
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setFilterOutlet("all");
                setFilterKind("all");
                setFilterCategory("all");
                setFilterStatus("all");
                setFilterSource("all");
                setSearchQuery("");
              }}
              className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-ember-700 hover:bg-ember-50"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
              <span>Reset Filter</span>
            </button>
          )}
        </div>

        {/* Detail Popover Momen Kalender Indonesia (termasuk seluruh event dalam klaster +N) */}
        {visibleSelectedMoments.length > 0 && (
          <div className="rounded-2xl border border-navy-900/15 bg-white p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2 border-b border-cream-200 pb-2">
              <span className="text-xs font-bold uppercase tracking-wide text-navy-600">
                {visibleSelectedMoments.length > 1
                  ? `${visibleSelectedMoments.length} Momen Kalender dalam Rentang Berdekatan`
                  : "Detail Momen Kalender Indonesia"}
              </span>
              <button
                type="button"
                onClick={() => setSelectedMoments([])}
                aria-label="Tutup detail momen"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-700 hover:bg-cream-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            <div className="mt-2.5 divide-y divide-cream-200">
              {visibleSelectedMoments.map((ev) => {
                const evLongWeekend = showNationalCuti && ev.category !== "seasonal" && isLongWeekendDay(ev.date);
                return (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-cream-200 px-2 py-0.5 text-[11px] font-bold tabular-nums text-navy-800">
                          {ev.date === ev.endDate
                            ? formatDateID(ev.date)
                            : rangeText(ev.date, ev.endDate)}
                        </span>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[11px] font-bold",
                            calendarPillTone(ev.category),
                          )}
                        >
                          {CALENDAR_CATEGORY_LABELS[ev.category]}
                        </span>
                        {evLongWeekend && (
                          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            Long Weekend
                          </span>
                        )}
                        <span className="text-sm font-bold text-navy-900">{ev.name}</span>
                        {ev.isProjection && (
                          <span className="rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-bold text-navy-700">
                            Estimasi Kalender
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-navy-600">{ev.marketingHint}</p>
                    </div>
                    {data.canEdit && (
                      <button
                        type="button"
                        onClick={() => openCreateModal(null, prefillFromMoment(ev))}
                        className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-navy-900 px-3.5 text-xs font-semibold text-white hover:bg-navy-800"
                      >
                        <Plus className="h-3.5 w-3.5 text-lemon" aria-hidden />
                        <span>Rencanakan Promo</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Sakelar Tampilan Ponsel (< md): Daftar Ringkas vs Tabel & Gantt */}
        <div className="flex items-center justify-between gap-2 md:hidden">
          <div className="skeuo-inset inline-flex items-center p-1" role="group" aria-label="Mode tampilan ponsel">
            <button
              type="button"
              onClick={() => setMobileView("list")}
              aria-pressed={mobileView === "list"}
              className={cn(
                "inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold",
                mobileView === "list" ? "skeuo-pill-light text-navy-900" : "text-navy-600",
              )}
            >
              <LayoutList className="h-3.5 w-3.5" aria-hidden />
              <span>Daftar Ringkas</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileView("gantt")}
              aria-pressed={mobileView === "gantt"}
              className={cn(
                "inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold",
                mobileView === "gantt" ? "skeuo-pill-light text-navy-900" : "text-navy-600",
              )}
            >
              <Columns2 className="h-3.5 w-3.5" aria-hidden />
              <span>Tabel &amp; Gantt</span>
            </button>
          </div>
          <span className="text-xs font-semibold tabular-nums text-navy-600">
            {`${rows.length} baris`}
          </span>
        </div>

        {/* Keadaan Kosong (Zero Mock Data) */}
        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-cream-400 bg-white px-6 py-12 text-center">
            <CalendarDays className="h-10 w-10 text-navy-400" aria-hidden />
            <h3 className="mt-3 text-base font-bold text-navy-900">
              {hasActiveFilter
                ? "Tidak ada jadwal yang cocok dengan filter"
                : "Belum ada Jadwal Marketing terdaftar"}
            </h3>
            <p className="mt-1 max-w-md text-sm text-navy-600">
              {hasActiveFilter
                ? "Ubah pilihan outlet, jenis, kategori, status, sumber, atau kata kunci pencarian untuk melihat agenda lainnya."
                : data.canEdit
                  ? "Mulai dengan menambahkan promo, event, atau program baru, atau tarik promo yang sudah tayang dari media sosial."
                  : "Belum ada rencana promo atau event yang dicatat oleh tim."}
            </p>
            {data.canEdit && !hasActiveFilter && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openCreateModal()}
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                >
                  <Plus className="h-4 w-4 text-lemon" aria-hidden />
                  <span>Tambah Promo / Event</span>
                </button>
                <button
                  type="button"
                  disabled={syncingSocial}
                  onClick={handleSyncSocial}
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  <span>Sinkron Promo Sosmed</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Tampilan Daftar Ringkas Khusus Ponsel (< md) */}
            <div className={cn("space-y-2 md:hidden", mobileView !== "list" && "hidden")}>
              {rows.map((row) => {
                const outlet = SCHEDULE_OUTLET_MAP[row.outletKey];
                const isCollapsed = collapsedIds.has(row.id);

                if (row.rowType !== "item") {
                  const groupPrefill: SchedulePrefill =
                    row.rowType === "group-outlet"
                      ? { outletKey: row.outletKey }
                      : row.rowType === "group-kind"
                        ? { outletKey: row.outletKey, itemKind: row.campaignKind ?? "promo" }
                        : {
                            outletKey: row.outletKey,
                            itemKind: row.campaignKind ?? "promo",
                            campaignCategory: row.campaignCategory ?? undefined,
                          };
                  return (
                    <div
                      key={row.id}
                      style={{
                        marginLeft: `${row.depth * 10}px`,
                        borderLeftColor: row.rowType === "group-outlet" ? outlet.barColor : undefined,
                      }}
                      className={cn(
                        "rounded-2xl border border-cream-300 p-3",
                        row.rowType === "group-outlet"
                          ? "border-l-4 bg-cream-100"
                          : row.rowType === "group-kind"
                            ? "bg-cream-50"
                            : "bg-white",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleCollapse(row.id)}
                            aria-label={isCollapsed ? `Buka grup ${row.label}` : `Lipat grup ${row.label}`}
                            aria-expanded={!isCollapsed}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-cream-400 bg-white text-navy-800"
                          >
                            {isCollapsed ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                          </button>
                          {row.rowType === "group-outlet" && (
                            <span
                              aria-hidden
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: outlet.barColor }}
                            />
                          )}
                          <span className="truncate text-sm font-bold text-navy-900">{row.label}</span>
                          <span className="shrink-0 rounded-full bg-cream-200 px-2 py-0.5 text-[11px] font-bold tabular-nums text-navy-700">
                            {row.itemCount}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold tabular-nums text-navy-700">
                            {`${row.effectiveProgress}%`}
                          </span>
                          {data.canEdit && (
                            <button
                              type="button"
                              onClick={() => openCreateModal(null, groupPrefill)}
                              aria-label={`Tambah jadwal di ${row.label}`}
                              className="flex h-7 w-7 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-800"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="mt-1 pl-8 text-xs tabular-nums text-navy-600">
                        {`${rangeText(row.effectiveStart, row.effectiveEnd)} · ${row.durationDays} hr`}
                      </p>
                    </div>
                  );
                }

                return (
                  <div
                    key={row.id}
                    style={{ marginLeft: `${Math.min(row.depth, 5) * 10}px` }}
                    className={cn(
                      "rounded-2xl border border-cream-300 bg-white p-3.5 shadow-[0_1px_2px_rgba(40,46,54,0.06)]",
                      !row.matchesFilter && "opacity-75",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {row.hasChildren && (
                          <button
                            type="button"
                            onClick={() => toggleCollapse(row.item.id)}
                            aria-label={isCollapsed ? "Buka sub-tugas" : "Lipat sub-tugas"}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-cream-300 bg-cream-50 text-navy-800"
                          >
                            {isCollapsed ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                          </button>
                        )}
                        <span className="text-xs font-bold tabular-nums text-navy-500">{row.wbs}</span>
                        <span
                          className="rounded-full border px-2 py-0.5 text-[11px] font-bold"
                          style={{
                            backgroundColor: outlet.badgeBg,
                            color: outlet.badgeText,
                            borderColor: outlet.badgeBorder,
                          }}
                        >
                          {outlet.shortLabel}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold",
                          statusBadgeTone(row.item.status),
                        )}
                      >
                        {SCHEDULE_STATUS_LABELS[row.item.status]}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => openDetailModal(row.item)}
                      className="mt-2 block w-full text-left"
                    >
                      <p
                        className={cn(
                          "text-sm font-bold text-navy-900",
                          row.item.status === "cancelled" && "line-through text-navy-400",
                        )}
                      >
                        {row.item.title}
                      </p>
                      <p className="mt-1 text-xs tabular-nums text-navy-600">
                        {`${rangeText(row.effectiveStart, row.effectiveEnd)} · ${row.durationDays} hr`}
                        {row.item.picName ? ` · PIC: ${row.item.picName}` : ""}
                      </p>
                      {row.item.vhpTargets && row.item.vhpTargets.length > 0 && (
                        <VhpTargetBadges
                          targets={row.item.vhpTargets}
                          variant="compact"
                          maxVisible={3}
                          className="mt-1.5"
                        />
                      )}
                      <div className="mt-2 flex items-center gap-2">
                        <div className="skeuo-track h-2 flex-1 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${row.effectiveProgress}%`,
                              backgroundColor: row.isSummary ? "#17191c" : outlet.barColor,
                            }}
                          />
                        </div>
                        <span className="text-xs font-bold tabular-nums text-navy-800">
                          {`${row.effectiveProgress}%`}
                        </span>
                      </div>
                    </button>

                    {data.canEdit && row.depth < 6 && (
                      <div className="mt-2.5 flex items-center justify-end gap-2 border-t border-cream-200 pt-2">
                        <button
                          type="button"
                          onClick={() => openCreateModal(row.item)}
                          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-cream-300 bg-cream-50 px-2.5 text-xs font-semibold text-navy-800"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                          <span>Sub-Tugas</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Area Split-Pane Gantt Chart (Selalu tampil di >= md, atau saat dipilih di ponsel) */}
            <div className={cn(mobileView === "list" ? "hidden md:block" : "block")}>
              <div
                ref={ganttScrollRef}
                className="relative isolate max-h-[72vh] w-full overflow-auto rounded-2xl border border-cream-300 bg-white shadow-[inset_0_1px_0_#ffffff]"
              >
                <div
                  style={{
                    width: `${leftPaneWidth + scale.totalWidthPx}px`,
                    minWidth: "100%",
                  }}
                >
                  {/* STICKY HEADER (156px persis di kiri dan kanan, sejajar 0 px) */}
                  <div
                    className="sticky top-0 z-30 flex bg-cream-100"
                    style={{ height: `${TOTAL_HEADER_H}px` }}
                  >
                    {/* Header Panel Kiri (Sticky Kiri pada >= md agar tidak menutup layar ponsel < 768px) */}
                    <div
                      className="z-40 flex shrink-0 flex-col border-r border-cream-300 bg-cream-100 shadow-[3px_0_8px_-3px_rgba(23,25,28,0.14)] md:sticky md:left-0"
                      style={{ width: `${leftPaneWidth}px`, height: `${TOTAL_HEADER_H}px` }}
                    >
                      {/* Baris Atas Kiri: 54px (sejajar Tahun 28px + Quarter 26px) */}
                      <div
                        className="flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-cream-300 px-3"
                        style={{ height: `${HEADER_YEAR_H + HEADER_QUARTER_H}px` }}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-bold uppercase tracking-wide text-navy-800">
                            {`STRUKTUR JADWAL (${rows.length} BARIS)`}
                          </div>
                          <div className="truncate text-[10px] font-semibold text-navy-500">
                            Outlet · Jenis · Kategori · Item
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCompactWbs((prev) => !prev)}
                          title={compactWbs ? "Tampilkan kolom tanggal & durasi" : "Ringkas kolom tabel"}
                          className="shrink-0 rounded-full border border-cream-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-navy-700 hover:bg-cream-50"
                        >
                          {compactWbs ? "Lengkap" : "Ringkas"}
                        </button>
                      </div>

                      {/* Baris Tengah Kiri: 58px (sejajar Minggu 26px + Hari 32px) = Header Kolom WBS */}
                      <div
                        className="flex shrink-0 items-center overflow-hidden border-b border-cream-200 bg-white text-[11px] font-bold uppercase tracking-wide text-navy-600"
                        style={{ height: `${HEADER_WEEK_H + HEADER_DAY_H}px` }}
                      >
                        <div className="w-14 shrink-0 px-2 text-center">#</div>
                        <div className="min-w-0 flex-1 px-2">Nama Promo / Event / Tugas</div>
                        {!compactWbs && (
                          <>
                            <div className="w-14 shrink-0 px-1.5 text-right">Durasi</div>
                            <div className="w-[82px] shrink-0 px-1.5 text-center">Mulai</div>
                            <div className="w-[82px] shrink-0 px-1.5 text-center">Selesai</div>
                          </>
                        )}
                        <div className="w-11 shrink-0 px-1.5 text-right">%</div>
                      </div>

                      {/* Baris Bawah Kiri: 44px (sejajar Pita Kalender Indonesia 44px) */}
                      <div
                        className="flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-cream-300 bg-cream-50 px-3 text-[11px] text-navy-600"
                        style={{ height: `${HEADER_CAL_H}px` }}
                      >
                        <span className="inline-flex items-center gap-1.5 font-semibold text-navy-700">
                          <CalendarDays className="h-3.5 w-3.5 text-navy-500" aria-hidden />
                          <span>Kalender Indonesia</span>
                        </span>
                        <span className="truncate text-[10px] font-medium text-navy-500">
                          Klik Tahun / Quarter / Minggu untuk buka
                        </span>
                      </div>
                    </div>

                    {/* Header Panel Kanan (5 Tingkat: Tahun + Quarter + Minggu + Hari + Pita Kalender 2 Lajur = 156px) */}
                    <div
                      className="relative z-0 isolate shrink-0 select-none bg-cream-50"
                      style={{ width: `${scale.totalWidthPx}px`, height: `${TOTAL_HEADER_H}px` }}
                    >
                      {/* Baris 1 (28px): Tahun (2026..2036) */}
                      <div
                        className="relative border-b border-cream-300 bg-cream-100"
                        style={{ height: `${HEADER_YEAR_H}px` }}
                      >
                        {scale.yearHeaders.map((cell) => {
                          const yearNum = Number(cell.toggleKey);
                          return (
                            <button
                              key={cell.key}
                              type="button"
                              onClick={() => {
                                setColumnExpansion((prev) => toggleExpandedYear(yearNum, prev));
                                setActiveYear(yearNum);
                              }}
                              aria-expanded={cell.isExpanded}
                              aria-label={
                                cell.isExpanded
                                  ? `Lipat tahun ${cell.label}`
                                  : `Buka kuartal tahun ${cell.label}`
                              }
                              style={{ left: `${cell.leftPx}px`, width: `${cell.widthPx}px` }}
                              className={cn(
                                "absolute inset-y-0 flex items-center justify-center gap-1.5 overflow-hidden border-r border-cream-300 px-2 text-xs font-bold tabular-nums transition-colors",
                                cell.isExpanded
                                  ? "bg-navy-900 text-white hover:bg-navy-800"
                                  : "bg-cream-100 text-navy-800 hover:bg-cream-200",
                              )}
                            >
                              <span
                                aria-hidden
                                className={cn(
                                  "flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px]",
                                  cell.isExpanded
                                    ? "border-lemon/60 bg-lemon/20 text-lemon"
                                    : "border-cream-400 bg-white text-navy-700",
                                )}
                              >
                                {cell.isExpanded ? <Minus className="h-2.5 w-2.5" /> : <Plus className="h-2.5 w-2.5" />}
                              </span>
                              <span className="truncate">{cell.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Baris 2 (26px): Quarter (Q1-Q4 atau hint 4 Kuartal) */}
                      <div
                        className="relative border-b border-cream-300 bg-cream-50"
                        style={{ height: `${HEADER_QUARTER_H}px` }}
                      >
                        {scale.quarterHeaders.map((cell) => {
                          const isPlaceholder = cell.toggleLevel === "year";
                          return (
                            <button
                              key={cell.key}
                              type="button"
                              onClick={() => {
                                if (isPlaceholder) {
                                  const y = Number(cell.toggleKey);
                                  setColumnExpansion((prev) => toggleExpandedYear(y, prev));
                                  setActiveYear(y);
                                } else {
                                  setColumnExpansion((prev) => toggleExpandedQuarter(cell.toggleKey, prev));
                                }
                              }}
                              aria-expanded={cell.isExpanded}
                              aria-label={
                                isPlaceholder
                                  ? `Buka 4 kuartal tahun ${cell.toggleKey}`
                                  : cell.isExpanded
                                    ? `Lipat ${cell.label} (${cell.subLabel ?? ""})`
                                    : `Buka pekan ${cell.label} (${cell.subLabel ?? ""})`
                              }
                              style={{ left: `${cell.leftPx}px`, width: `${cell.widthPx}px` }}
                              className={cn(
                                "absolute inset-y-0 flex items-center justify-center gap-1 overflow-hidden border-r border-cream-300 px-1.5 text-[11px] transition-colors",
                                isPlaceholder
                                  ? "bg-cream-100/70 font-medium text-navy-500 hover:bg-cream-200 hover:text-navy-900"
                                  : cell.isExpanded
                                    ? "bg-cream-200/90 font-bold text-navy-900 hover:bg-cream-300/80"
                                    : "bg-white font-semibold text-navy-800 hover:bg-cream-100",
                              )}
                            >
                              {!isPlaceholder && (
                                <span
                                  aria-hidden
                                  className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-cream-400 bg-white text-navy-700"
                                >
                                  {cell.isExpanded ? <Minus className="h-2.5 w-2.5" /> : <Plus className="h-2.5 w-2.5" />}
                                </span>
                              )}
                              <span className="truncate">
                                {isPlaceholder
                                  ? cell.label
                                  : cell.subLabel && cell.widthPx >= 90
                                    ? `${cell.label} (${cell.subLabel})`
                                    : cell.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Baris 3 (26px): Minggu (rentang pekan atau hint 13 Pekan / 52 Pekan) */}
                      <div
                        className="relative border-b border-cream-200 bg-white"
                        style={{ height: `${HEADER_WEEK_H}px` }}
                      >
                        {scale.weekHeaders.map((cell) => {
                          const isWeekToggle = cell.toggleLevel === "week";
                          return (
                            <button
                              key={cell.key}
                              type="button"
                              onClick={() => {
                                if (cell.toggleLevel === "year") {
                                  const y = Number(cell.toggleKey);
                                  setColumnExpansion((prev) => toggleExpandedYear(y, prev));
                                  setActiveYear(y);
                                } else if (cell.toggleLevel === "quarter") {
                                  setColumnExpansion((prev) => toggleExpandedQuarter(cell.toggleKey, prev));
                                } else {
                                  setColumnExpansion((prev) => toggleExpandedWeek(cell.toggleKey, prev));
                                }
                              }}
                              aria-expanded={cell.isExpanded}
                              aria-label={
                                isWeekToggle
                                  ? cell.isExpanded
                                    ? `Lipat pekan ${cell.label}`
                                    : `Buka harian pekan ${cell.label}`
                                  : `Buka ${cell.label} pada ${cell.subLabel ?? cell.toggleKey}`
                              }
                              style={{ left: `${cell.leftPx}px`, width: `${cell.widthPx}px` }}
                              className={cn(
                                "absolute inset-y-0 flex items-center justify-center gap-1 overflow-hidden border-r border-cream-200 px-1 text-[10px] tabular-nums transition-colors",
                                !isWeekToggle
                                  ? "bg-cream-50/75 font-medium text-navy-500 hover:bg-cream-200/70 hover:text-navy-900"
                                  : cell.isExpanded
                                    ? "bg-lemon/30 font-bold text-navy-950 hover:bg-lemon/45"
                                    : "bg-white font-semibold text-navy-700 hover:bg-cream-100",
                              )}
                            >
                              {isWeekToggle && (
                                <span
                                  aria-hidden
                                  className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-cream-400 bg-white text-navy-700"
                                >
                                  {cell.isExpanded ? <Minus className="h-2.5 w-2.5" /> : <Plus className="h-2.5 w-2.5" />}
                                </span>
                              )}
                              <span className="truncate">{cell.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Baris 4 (32px): Hari / Kolom Daun */}
                      <div
                        className="relative border-b border-cream-200 bg-white"
                        style={{ height: `${HEADER_DAY_H}px` }}
                      >
                        {scale.leafColumns.map((col) => {
                          if (col.granularity !== "day") {
                            return (
                              <button
                                key={col.key}
                                type="button"
                                title={`Klik untuk memperluas ${col.label} (${rangeText(col.startIso, col.endIso)})`}
                                onClick={() => {
                                  if (col.granularity === "year") {
                                    setColumnExpansion((prev) => toggleExpandedYear(col.year, prev));
                                    setActiveYear(col.year);
                                  } else if (col.granularity === "quarter") {
                                    setColumnExpansion((prev) => toggleExpandedQuarter(col.quarterKey, prev));
                                  } else if (col.weekKey) {
                                    setColumnExpansion((prev) => toggleExpandedWeek(col.weekKey!, prev));
                                  }
                                }}
                                style={{ left: `${col.leftPx}px`, width: `${col.widthPx}px` }}
                                className="absolute inset-y-0 flex flex-col items-center justify-center overflow-hidden border-r border-cream-200 bg-cream-50/60 px-1 text-[10px] leading-tight tabular-nums text-navy-600 hover:bg-cream-200/70 hover:text-navy-900"
                              >
                                <span className="max-w-full truncate font-bold">{col.label}</span>
                                <span className="max-w-full truncate text-[9px] opacity-80">{col.subLabel}</span>
                              </button>
                            );
                          }

                          const dayMark = dayMarkersMap?.get(col.startIso);
                          const isTodayCol = col.startIso === data.todayIso;
                          const primaryCat = dayMark?.primaryEvent?.category ?? null;
                          const isLongWeekend = Boolean(dayMark?.isLongWeekend);
                          const colTooltip = [
                            formatDateID(col.startIso),
                            dayMark?.primaryEvent?.name ?? null,
                            isLongWeekend ? "Long Weekend" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ");

                          return (
                            <div
                              key={col.key}
                              title={colTooltip}
                              style={{ left: `${col.leftPx}px`, width: `${col.widthPx}px` }}
                              className={cn(
                                "absolute inset-y-0 flex flex-col items-center justify-center border-r border-cream-200 text-[10px] leading-tight tabular-nums",
                                isTodayCol
                                  ? "bg-lemon/65 font-bold text-navy-950"
                                  : primaryCat === "national"
                                    ? "bg-ember-50 font-bold text-ember-700"
                                    : primaryCat === "cuti"
                                      ? "bg-amber-50 font-bold text-amber-900"
                                      : primaryCat === "commercial"
                                        ? "bg-teal-50 font-bold text-teal-900"
                                        : isLongWeekend
                                          ? "bg-amber-50/75 font-semibold text-amber-900"
                                          : col.isWeekend
                                            ? "bg-cream-200/75 text-navy-600"
                                            : "text-navy-700",
                              )}
                            >
                              {isLongWeekend && (
                                <span
                                  aria-hidden
                                  className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px] bg-amber-400"
                                />
                              )}
                              <span className="font-bold">{col.label}</span>
                              <span className="text-[10px] opacity-85">{col.subLabel}</span>
                            </div>
                          );
                        })}
                      </div>

                      {/* Baris 5 (44px): Pita Kalender Indonesia 2 Lajur Bebas Bertumpuk (lane 0: 2px, lane 1: 22px) */}
                      <div
                        className="relative overflow-hidden border-b border-cream-300 bg-cream-50"
                        style={{ height: `${HEADER_CAL_H}px` }}
                      >
                        {/* Pita latar musim wisata (Ramadhan, Libur Lebaran, Libur Sekolah, Musim Nataru) */}
                        {seasonalHeaderSpans.map(({ ev, geo }) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => setSelectedMoments([ev])}
                            title={`${ev.name} (${rangeText(ev.date, ev.endDate)}): ${ev.marketingHint}`}
                            style={{ left: `${geo.leftPx}px`, width: `${geo.widthPx}px` }}
                            className="absolute inset-y-0.5 flex items-end overflow-hidden rounded border border-sky-200/80 bg-sky-50/80 px-1.5 pb-0.5 text-left text-[9px] font-semibold text-sky-900/90 hover:bg-sky-100"
                          >
                            <span className="truncate">{ev.shortLabel}</span>
                          </button>
                        ))}

                        {/* Pill momen harian 2 lajur anti-tumpuk */}
                        {placedPointPills.map((pill) => {
                          const pillTitle =
                            pill.extraCount > 0
                              ? pill.events.map((e) => `${formatDateID(e.date)} · ${e.name}`).join("\n")
                              : `${pill.primary.name} (${formatDateID(pill.primary.date)}): ${pill.primary.marketingHint}`;
                          const topPx = pill.lane === 0 ? 2 : 22;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              onClick={() => setSelectedMoments(pill.events)}
                              title={pillTitle}
                              style={{
                                left: `${pill.leftPx}px`,
                                top: `${topPx}px`,
                                maxWidth: `${pill.widthPx}px`,
                              }}
                              className={cn(
                                "absolute z-10 inline-flex h-[18px] items-center gap-0.5 rounded border px-1.5 text-[10px] font-bold leading-none shadow-[0_1px_2px_rgba(23,25,28,0.08)]",
                                calendarPillTone(pill.primary.category),
                              )}
                            >
                              <span className="truncate">{pill.primary.shortLabel}</span>
                              {pill.extraCount > 0 && (
                                <span className="shrink-0 tabular-nums opacity-85">{`+${pill.extraCount}`}</span>
                              )}
                            </button>
                          );
                        })}

                        {/* Penanda & lencana "Hari Ini" sticky di header kanan */}
                        {todayX !== null && (
                          <>
                            <div
                              aria-hidden
                              style={{ left: `${todayX}px` }}
                              className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-ember-500"
                            />
                            <span
                              aria-hidden
                              style={{
                                left: `${Math.max(4, Math.min(todayX - 24, scale.totalWidthPx - 56))}px`,
                              }}
                              className="pointer-events-none absolute bottom-0.5 z-20 rounded bg-navy-900 px-1.5 py-0.5 text-[9px] font-bold leading-none tracking-wide text-lemon shadow-sm"
                            >
                              Hari Ini
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* BADAN SPLIT-PANE (Tinggi persis rows.length * ROW_HEIGHT di kiri & kanan) */}
                  <div className="relative flex">
                    {/* Panel Kiri WBS Multi-Level (Sticky Kiri pada >= md agar layar ponsel dapat menggulir batang Gantt) */}
                    <div
                      className="z-20 shrink-0 border-r border-cream-300 bg-white shadow-[3px_0_8px_-3px_rgba(23,25,28,0.14)] md:sticky md:left-0"
                      style={{ width: `${leftPaneWidth}px` }}
                    >
                      {rows.map((row) => {
                        const outlet = SCHEDULE_OUTLET_MAP[row.outletKey];
                        const isCollapsed = collapsedIds.has(row.id);
                        const isHovered = hoveredRowId === row.id;

                        if (row.rowType !== "item") {
                          const groupPrefill: SchedulePrefill =
                            row.rowType === "group-outlet"
                              ? { outletKey: row.outletKey }
                              : row.rowType === "group-kind"
                                ? { outletKey: row.outletKey, itemKind: row.campaignKind ?? "promo" }
                                : {
                                    outletKey: row.outletKey,
                                    itemKind: row.campaignKind ?? "promo",
                                    campaignCategory: row.campaignCategory ?? undefined,
                                  };

                          const indentPx = 8 + row.depth * 14;
                          const rowBgClass = isHovered
                            ? "bg-cream-200/80"
                            : row.rowType === "group-outlet"
                              ? "bg-cream-100/95"
                              : row.rowType === "group-kind"
                                ? "bg-cream-50/90"
                                : "bg-cream-50/45";

                          return (
                            <div
                              key={row.id}
                              onMouseEnter={() => setHoveredRowId(row.id)}
                              onMouseLeave={() => setHoveredRowId(null)}
                              onClick={() => toggleCollapse(row.id)}
                              style={{
                                height: `${ROW_HEIGHT}px`,
                                boxShadow:
                                  row.rowType === "group-outlet"
                                    ? `inset 3px 0 0 ${outlet.barColor}`
                                    : undefined,
                              }}
                              className={cn(
                                "group flex cursor-pointer items-center border-b border-cream-200 text-xs transition-colors",
                                rowBgClass,
                              )}
                            >
                              {/* Kolom # WBS */}
                              <div className="w-14 shrink-0 truncate px-2 text-center font-bold tabular-nums text-navy-500">
                                {row.wbs}
                              </div>

                              {/* Kolom Nama Grup + Expand/Collapse + Badge Jumlah + Quick Add */}
                              <div
                                className="flex min-w-0 flex-1 items-center gap-1.5 pr-1.5"
                                style={{ paddingLeft: `${indentPx}px` }}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleCollapse(row.id);
                                  }}
                                  aria-label={
                                    isCollapsed
                                      ? `Buka grup ${row.label}`
                                      : `Lipat grup ${row.label}`
                                  }
                                  aria-expanded={!isCollapsed}
                                  className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border border-cream-400 bg-white text-navy-800 hover:border-navy-800 hover:bg-cream-100"
                                >
                                  {isCollapsed ? (
                                    <Plus className="h-3 w-3" aria-hidden />
                                  ) : (
                                    <Minus className="h-3 w-3" aria-hidden />
                                  )}
                                </button>

                                {row.rowType === "group-outlet" && (
                                  <span
                                    aria-hidden
                                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: outlet.barColor }}
                                  />
                                )}

                                {row.rowType === "group-kind" && (
                                  <span
                                    className={cn(
                                      "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold",
                                      row.campaignKind === "event"
                                        ? "border-teal-300 bg-teal-50 text-teal-900"
                                        : "border-amber-300 bg-amber-50 text-amber-900",
                                    )}
                                  >
                                    {row.label}
                                  </span>
                                )}

                                {row.rowType !== "group-kind" && (
                                  <span
                                    title={row.label}
                                    className={cn(
                                      "min-w-0 truncate",
                                      row.rowType === "group-outlet"
                                        ? "font-bold text-navy-950"
                                        : "font-semibold text-navy-800",
                                    )}
                                  >
                                    {row.label}
                                  </span>
                                )}

                                <span
                                  title={
                                    row.descendantCount > row.itemCount
                                      ? `${row.itemCount} item utama (${row.descendantCount} total termasuk sub-tugas)`
                                      : `${row.itemCount} item`
                                  }
                                  className="shrink-0 rounded-full bg-cream-200 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-navy-700"
                                >
                                  {row.itemCount}
                                </span>

                                <span className="flex-1" />

                                {data.canEdit && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openCreateModal(null, groupPrefill);
                                    }}
                                    title={`Tambah jadwal di ${row.label}`}
                                    aria-label={`Tambah jadwal di ${row.label}`}
                                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-700 transition-opacity hover:border-navy-900 hover:bg-navy-900 hover:text-white focus:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
                                  >
                                    <Plus className="h-3.5 w-3.5" aria-hidden />
                                  </button>
                                )}
                              </div>

                              {/* Kolom Durasi, Mulai, Selesai Rollup (mode penuh) */}
                              {!compactWbs && (
                                <>
                                  <div className="w-14 shrink-0 px-1.5 text-right font-semibold tabular-nums text-navy-600">
                                    {`${row.durationDays} hr`}
                                  </div>
                                  <div className="w-[82px] shrink-0 px-1.5 text-center tabular-nums text-navy-600">
                                    {formatDateID(row.effectiveStart)}
                                  </div>
                                  <div className="w-[82px] shrink-0 px-1.5 text-center tabular-nums text-navy-600">
                                    {formatDateID(row.effectiveEnd)}
                                  </div>
                                </>
                              )}

                              {/* Kolom % Rollup */}
                              <div
                                className={cn(
                                  "w-11 shrink-0 px-1.5 text-right font-bold tabular-nums",
                                  row.effectiveProgress >= 100
                                    ? "text-emerald-800"
                                    : "text-navy-800",
                                )}
                              >
                                {`${row.effectiveProgress}%`}
                              </div>
                            </div>
                          );
                        }

                        // Baris Item (Level 3+) & Sub-Tugas Breakdown (Level 4, 5, 6)
                        const itemIndentPx = 8 + Math.min(row.depth, 6) * 12;
                        return (
                          <div
                            key={row.id}
                            onMouseEnter={() => setHoveredRowId(row.id)}
                            onMouseLeave={() => setHoveredRowId(null)}
                            onClick={() => openDetailModal(row.item)}
                            style={{ height: `${ROW_HEIGHT}px` }}
                            className={cn(
                              "group flex cursor-pointer items-center border-b border-cream-200 text-xs transition-colors",
                              isHovered
                                ? "bg-cream-100"
                                : row.isSummary
                                  ? "bg-cream-50/60"
                                  : "bg-white",
                              !row.matchesFilter && "opacity-75",
                            )}
                          >
                            {/* Kolom # WBS */}
                            <div className="w-14 shrink-0 truncate px-2 text-center font-semibold tabular-nums text-navy-500">
                              {row.wbs}
                            </div>

                            {/* Kolom Nama + Hierarki + Expand/Collapse + Quick Add */}
                            <div
                              className="flex min-w-0 flex-1 items-center gap-1.5 pr-1.5"
                              style={{ paddingLeft: `${itemIndentPx}px` }}
                            >
                              {row.hasChildren ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleCollapse(row.item.id);
                                  }}
                                  aria-label={
                                    isCollapsed
                                      ? `Buka cabang ${row.item.title}`
                                      : `Lipat cabang ${row.item.title}`
                                  }
                                  aria-expanded={!isCollapsed}
                                  className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border border-cream-400 bg-white text-navy-800 hover:border-navy-800 hover:bg-cream-100"
                                >
                                  {isCollapsed ? (
                                    <Plus className="h-3 w-3" aria-hidden />
                                  ) : (
                                    <Minus className="h-3 w-3" aria-hidden />
                                  )}
                                </button>
                              ) : (
                                <span
                                  aria-hidden
                                  className="flex h-[18px] w-[18px] shrink-0 items-center justify-center text-navy-300"
                                >
                                  <span className="h-1.5 w-1.5 rounded-full bg-cream-400" />
                                </span>
                              )}

                              <span
                                aria-hidden
                                title={outlet.label}
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: outlet.barColor }}
                              />

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDetailModal(row.item);
                                }}
                                title={`${row.item.title} (${outlet.label})`}
                                className={cn(
                                  "min-w-0 flex-1 truncate text-left hover:underline",
                                  row.isSummary
                                    ? "font-bold text-navy-900"
                                    : "font-medium text-navy-800",
                                  row.item.status === "cancelled" && "line-through text-navy-400",
                                )}
                              >
                                {row.item.title}
                              </button>

                              {row.item.vhpTargets && row.item.vhpTargets.length > 0 && (
                                <VhpTargetBadges
                                  targets={row.item.vhpTargets}
                                  variant="compact"
                                  maxVisible={1}
                                />
                              )}

                              {row.item.sourceType === "social_sync" && (
                                <span
                                  title="Terpantau dari media sosial / situs resmi"
                                  className="shrink-0 rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold text-teal-800"
                                >
                                  Sosmed
                                </span>
                              )}

                              {data.canEdit && row.depth < 6 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCreateModal(row.item);
                                  }}
                                  title={`Tambah sub-tugas di bawah ${row.item.title}`}
                                  aria-label={`Tambah sub-tugas di bawah ${row.item.title}`}
                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-700 transition-opacity hover:border-navy-900 hover:bg-navy-900 hover:text-white focus:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
                                >
                                  <Plus className="h-3.5 w-3.5" aria-hidden />
                                </button>
                              )}
                            </div>

                            {/* Kolom Durasi, Mulai, Selesai (mode penuh) */}
                            {!compactWbs && (
                              <>
                                <div className="w-14 shrink-0 px-1.5 text-right tabular-nums text-navy-600">
                                  {`${row.durationDays} hr`}
                                </div>
                                <div className="w-[82px] shrink-0 px-1.5 text-center tabular-nums text-navy-600">
                                  {formatDateID(row.effectiveStart)}
                                </div>
                                <div className="w-[82px] shrink-0 px-1.5 text-center tabular-nums text-navy-600">
                                  {formatDateID(row.effectiveEnd)}
                                </div>
                              </>
                            )}

                            {/* Kolom % */}
                            <div
                              className={cn(
                                "w-11 shrink-0 px-1.5 text-right font-bold tabular-nums",
                                row.effectiveProgress >= 100
                                  ? "text-emerald-800"
                                  : "text-navy-700",
                              )}
                            >
                              {`${row.effectiveProgress}%`}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Panel Kanan Linimasa Gantt (terisolasi z-0 agar batang tidak pernah melintas di atas Panel Kiri z-20) */}
                    <div
                      className="relative z-0 isolate shrink-0 overflow-x-clip bg-white"
                      style={{
                        width: `${scale.totalWidthPx}px`,
                        height: `${rows.length * ROW_HEIGHT}px`,
                      }}
                    >
                      {/* Lapisan 1: Garis Vertikal & Shading Akhir Pekan / Libur Nasional / Long Weekend */}
                      <div className="pointer-events-none absolute inset-0 z-0">
                        {scale.leafColumns.map((col) => {
                          const dayMark = col.granularity === "day" ? dayMarkersMap?.get(col.startIso) : null;
                          const primaryCat = dayMark?.primaryEvent?.category ?? null;
                          const isLongWeekend = Boolean(dayMark?.isLongWeekend);
                          return (
                            <div
                              key={col.key}
                              style={{ left: `${col.leftPx}px`, width: `${col.widthPx}px` }}
                              className={cn(
                                "absolute inset-y-0 border-r border-cream-200/80",
                                col.granularity === "year"
                                  ? "border-r-cream-300 bg-cream-50/35"
                                  : primaryCat === "national"
                                    ? "bg-ember-50/45"
                                    : primaryCat === "cuti"
                                      ? "bg-amber-50/45"
                                      : isLongWeekend
                                        ? "bg-amber-50/35"
                                        : col.isWeekend
                                          ? "bg-cream-200/40"
                                          : undefined,
                                isLongWeekend && "shadow-[inset_0_2px_0_rgba(245,158,11,0.45)]",
                              )}
                            />
                          );
                        })}

                        {/* Lapisan tipis musim wisata */}
                        {seasonalHeaderSpans.map(({ ev, geo }) => (
                          <div
                            key={`bg:${ev.id}`}
                            style={{ left: `${geo.leftPx}px`, width: `${geo.widthPx}px` }}
                            className="absolute inset-y-0 bg-sky-50/25"
                          />
                        ))}

                        {/* Garis penanda vertikal tipis Libur Nasional & Momen Komersial di segmen non-hari */}
                        {nonDayMarkerLines.map((line) => (
                          <div
                            key={`cal-line:${line.id}`}
                            style={{ left: `${line.x}px` }}
                            className={cn(
                              "absolute inset-y-0 w-px",
                              line.category === "national" ? "bg-ember-400/45" : "bg-teal-500/35",
                            )}
                          />
                        ))}
                      </div>

                      {/* Lapisan 2: Garis Horizontal Baris & Sorotan Hover Tersinkron */}
                      <div className="pointer-events-none absolute inset-0 z-0">
                        {rows.map((row, idx) => (
                          <div
                            key={`line:${row.id}`}
                            style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                            className={cn(
                              "absolute inset-x-0 border-b border-cream-200 transition-colors",
                              hoveredRowId === row.id
                                ? "bg-cream-100/80"
                                : row.rowType === "group-outlet"
                                  ? "bg-cream-100/50"
                                  : row.rowType === "group-kind"
                                    ? "bg-cream-50/55"
                                    : row.isSummary
                                      ? "bg-cream-50/35"
                                      : undefined,
                            )}
                          />
                        ))}
                      </div>

                      {/* Lapisan 3: Panah Ketergantungan SVG (dependsOnId) */}
                      {dependencyPaths.length > 0 && (
                        <svg
                          aria-hidden
                          width={scale.totalWidthPx}
                          height={rows.length * ROW_HEIGHT}
                          className="pointer-events-none absolute inset-0 z-[5] overflow-visible"
                        >
                          <defs>
                            <marker
                              id="gantt-dep-arrow"
                              viewBox="0 0 8 8"
                              refX="7"
                              refY="4"
                              markerWidth="6"
                              markerHeight="6"
                              orient="auto"
                            >
                              <path d="M 0 1 L 7 4 L 0 7 z" fill="#6f777f" />
                            </marker>
                            <marker
                              id="gantt-dep-arrow-active"
                              viewBox="0 0 8 8"
                              refX="7"
                              refY="4"
                              markerWidth="6"
                              markerHeight="6"
                              orient="auto"
                            >
                              <path d="M 0 1 L 7 4 L 0 7 z" fill="#17191c" />
                            </marker>
                          </defs>
                          {dependencyPaths.map((dep) => (
                            <path
                              key={dep.key}
                              d={dep.d}
                              fill="none"
                              stroke={dep.highlighted ? "#17191c" : "#8b939b"}
                              strokeWidth={dep.highlighted ? 1.8 : 1.25}
                              markerEnd={
                                dep.highlighted
                                  ? "url(#gantt-dep-arrow-active)"
                                  : "url(#gantt-dep-arrow)"
                              }
                            />
                          ))}
                        </svg>
                      )}

                      {/* Lapisan 4: Garis Vertikal "Hari Ini" */}
                      {todayX !== null && (
                        <div
                          aria-hidden
                          style={{ left: `${todayX}px` }}
                          className="pointer-events-none absolute inset-y-0 z-[8] w-0.5 bg-ember-500/85"
                        />
                      )}

                      {/* Lapisan 5: Batang Gantt Interaktif (Grup Summary & Item) */}
                      {rows.map((row, idx) => {
                        const geo = rowGeometries[idx];
                        if (!geo.visible) return null;
                        const outlet = SCHEDULE_OUTLET_MAP[row.outletKey];

                        // 5G. Summary Bracket Bar untuk Grup Outlet / Jenis / Kategori
                        if (row.rowType !== "item") {
                          const showLabelOutside = geo.widthPx < 130;
                          const groupBarTitle = `${row.label} (${row.itemCount} item) · ${rangeText(row.effectiveStart, row.effectiveEnd)} (${row.durationDays} hari) · ${row.effectiveProgress}%`;
                          const barToneClass =
                            row.rowType === "group-outlet"
                              ? "h-[16px] bg-navy-900"
                              : row.rowType === "group-kind"
                                ? "h-[14px] bg-navy-800"
                                : "h-[12px] bg-navy-700";
                          const tipBorderClass =
                            row.rowType === "group-outlet"
                              ? "border-t-navy-900"
                              : row.rowType === "group-kind"
                                ? "border-t-navy-800"
                                : "border-t-navy-700";

                          return (
                            <div
                              key={`bar:${row.id}`}
                              style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                              className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                            >
                              <button
                                type="button"
                                title={groupBarTitle}
                                onMouseEnter={() => setHoveredRowId(row.id)}
                                onMouseLeave={() => setHoveredRowId(null)}
                                onClick={() => toggleCollapse(row.id)}
                                style={{
                                  left: `${geo.leftPx}px`,
                                  width: `${geo.widthPx}px`,
                                }}
                                className={cn(
                                  "pointer-events-auto relative rounded-t-[3px] text-left shadow-sm transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-navy-900 focus-visible:ring-offset-1",
                                  barToneClass,
                                )}
                              >
                                <span
                                  aria-hidden
                                  style={{
                                    width: `${row.effectiveProgress}%`,
                                    backgroundColor:
                                      row.rowType === "group-outlet" ? outlet.barColor : undefined,
                                  }}
                                  className={cn(
                                    "absolute inset-y-0 left-0 rounded-tl-[3px]",
                                    row.rowType !== "group-outlet" && "bg-navy-500/80",
                                  )}
                                />
                                {row.effectiveProgress > 0 && (
                                  <span
                                    aria-hidden
                                    style={{ width: `${row.effectiveProgress}%` }}
                                    className="absolute bottom-0 left-0 h-[2.5px] bg-lemon"
                                  />
                                )}
                                {!geo.clippedLeft && (
                                  <span
                                    aria-hidden
                                    className={cn(
                                      "absolute -bottom-[5px] left-0 h-0 w-0 border-r-[5px] border-t-[5px] border-r-transparent",
                                      tipBorderClass,
                                    )}
                                  />
                                )}
                                {!geo.clippedRight && (
                                  <span
                                    aria-hidden
                                    className={cn(
                                      "absolute -bottom-[5px] right-0 h-0 w-0 border-l-[5px] border-t-[5px] border-l-transparent",
                                      tipBorderClass,
                                    )}
                                  />
                                )}
                                {!showLabelOutside && (
                                  <span className="relative z-10 block truncate px-2 text-[10px] font-bold leading-tight text-white">
                                    {`${row.label} (${row.effectiveProgress}%)`}
                                  </span>
                                )}
                              </button>
                              {showLabelOutside && (
                                <span
                                  style={{ left: `${geo.leftPx + geo.widthPx + 8}px` }}
                                  className="pointer-events-none absolute whitespace-nowrap rounded bg-white/85 px-1 text-[10px] font-bold text-navy-800"
                                >
                                  {`${row.label} (${row.effectiveProgress}%)`}
                                </span>
                              )}
                            </div>
                          );
                        }

                        const isCancelled = row.item.status === "cancelled";
                        const isOnHold = row.item.status === "on_hold";
                        const barTitle = `${row.item.title} · ${outlet.label} · ${rangeText(row.effectiveStart, row.effectiveEnd)} (${row.durationDays} hari) · ${SCHEDULE_STATUS_LABELS[row.item.status]} · ${row.effectiveProgress}%`;

                        // 5A. Tonggak (Milestone): Penanda Berlian
                        if (row.item.itemKind === "milestone" && !row.isSummary) {
                          const diamondX = computeMilestoneCenterX(geo);
                          return (
                            <div
                              key={`bar:${row.item.id}`}
                              style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                              className={cn(
                                "pointer-events-none absolute inset-x-0 z-10 flex items-center",
                                !row.matchesFilter && "opacity-75",
                              )}
                            >
                              <button
                                type="button"
                                title={barTitle}
                                onMouseEnter={() => setHoveredRowId(row.item.id)}
                                onMouseLeave={() => setHoveredRowId(null)}
                                onClick={() => openDetailModal(row.item)}
                                style={{ left: `${diamondX - 8}px` }}
                                className="pointer-events-auto absolute flex items-center gap-2.5 rounded px-0.5 py-0.5 focus-visible:ring-2 focus-visible:ring-navy-900 focus-visible:ring-offset-1"
                              >
                                <span
                                  className="block h-4 w-4 rotate-45 rounded-[2px] border-2 border-white shadow-sm"
                                  style={{ backgroundColor: outlet.barColor }}
                                />
                                <span className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-bold text-navy-900 shadow-[0_1px_2px_rgba(23,25,28,0.08)]">
                                  {row.item.title}
                                </span>
                              </button>
                            </div>
                          );
                        }

                        // 5B. Batang Rangkuman Induk Item (Summary Bracket Bar Gelap berujung lancip bawah)
                        if (row.isSummary) {
                          const showLabelOutside = geo.widthPx < 130;
                          return (
                            <div
                              key={`bar:${row.item.id}`}
                              style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                              className={cn(
                                "pointer-events-none absolute inset-x-0 z-10 flex items-center",
                                !row.matchesFilter && "opacity-75",
                              )}
                            >
                              <button
                                type="button"
                                title={barTitle}
                                onMouseEnter={() => setHoveredRowId(row.item.id)}
                                onMouseLeave={() => setHoveredRowId(null)}
                                onClick={() => openDetailModal(row.item)}
                                style={{
                                  left: `${geo.leftPx}px`,
                                  width: `${geo.widthPx}px`,
                                }}
                                className={cn(
                                  "pointer-events-auto relative h-[16px] rounded-t-[3px] bg-navy-900 text-left shadow-sm transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-navy-900 focus-visible:ring-offset-1",
                                  isCancelled && "opacity-50",
                                )}
                              >
                                <span
                                  aria-hidden
                                  style={{ width: `${row.effectiveProgress}%` }}
                                  className="absolute inset-y-0 left-0 rounded-tl-[3px] bg-navy-600"
                                />
                                {row.effectiveProgress > 0 && (
                                  <span
                                    aria-hidden
                                    style={{ width: `${row.effectiveProgress}%` }}
                                    className="absolute bottom-0 left-0 h-[3px] bg-lemon"
                                  />
                                )}
                                {!geo.clippedLeft && (
                                  <span
                                    aria-hidden
                                    className="absolute -bottom-[6px] left-0 h-0 w-0 border-r-[6px] border-t-[6px] border-r-transparent border-t-navy-900"
                                  />
                                )}
                                {!geo.clippedRight && (
                                  <span
                                    aria-hidden
                                    className="absolute -bottom-[6px] right-0 h-0 w-0 border-l-[6px] border-t-[6px] border-l-transparent border-t-navy-900"
                                  />
                                )}
                                {!showLabelOutside && (
                                  <span className="relative z-10 block truncate px-2 text-[10px] font-bold leading-[16px] text-white">
                                    {`${row.item.title} (${row.effectiveProgress}%)`}
                                  </span>
                                )}
                              </button>
                              {showLabelOutside && (
                                <span
                                  style={{ left: `${geo.leftPx + geo.widthPx + 8}px` }}
                                  className="pointer-events-none absolute whitespace-nowrap rounded bg-white/85 px-1 text-[11px] font-bold text-navy-800"
                                >
                                  {`${row.item.title} (${row.effectiveProgress}%)`}
                                </span>
                              )}
                            </div>
                          );
                        }

                        // 5C. Batang Tugas / Promo / Event Berwarna per Outlet dengan Isian Progres
                        const labelInside = geo.widthPx >= 115;
                        return (
                          <div
                            key={`bar:${row.item.id}`}
                            style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                            className={cn(
                              "pointer-events-none absolute inset-x-0 z-10 flex items-center",
                              !row.matchesFilter && "opacity-75",
                            )}
                          >
                            <button
                              type="button"
                              title={barTitle}
                              onMouseEnter={() => setHoveredRowId(row.item.id)}
                              onMouseLeave={() => setHoveredRowId(null)}
                              onClick={() => openDetailModal(row.item)}
                              style={{
                                left: `${geo.leftPx}px`,
                                width: `${geo.widthPx}px`,
                                backgroundColor: outlet.barColor,
                              }}
                              className={cn(
                                "pointer-events-auto relative flex h-[24px] items-center overflow-hidden rounded-md text-left text-white shadow-[0_1px_3px_rgba(23,25,28,0.22)] transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-navy-900 focus-visible:ring-offset-1",
                                geo.clippedLeft && "rounded-l-none",
                                geo.clippedRight && "rounded-r-none",
                                row.item.isVirtualSocial && "border border-dashed border-white/85",
                                (isCancelled || isOnHold) && "opacity-60",
                              )}
                            >
                              <span
                                aria-hidden
                                style={{
                                  width: `${row.effectiveProgress}%`,
                                  backgroundColor: outlet.progressColor,
                                }}
                                className="absolute inset-y-0 left-0"
                              />
                              {labelInside && (
                                <span className="relative z-10 truncate px-2 text-[11px] font-semibold">
                                  {row.item.title}
                                </span>
                              )}
                            </button>

                            {!labelInside && (
                              <span
                                style={{ left: `${geo.leftPx + geo.widthPx + 7}px` }}
                                className={cn(
                                  "pointer-events-none absolute whitespace-nowrap rounded bg-white/85 px-1 text-[11px] font-semibold text-navy-800",
                                  isCancelled && "line-through text-navy-400",
                                )}
                              >
                                {row.item.title}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Legenda Ringkas Bawah Gantt */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-navy-600">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-6 rounded-t bg-navy-900" aria-hidden />
                    <span>Grup / Induk</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-3 w-5 rounded bg-[#1d5b79]" aria-hidden />
                    <span>Promo / Event / Tugas</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-3 w-3 rotate-45 rounded-[2px] bg-[#c2591a]" aria-hidden />
                    <span>{SCHEDULE_ITEM_KIND_LABELS.milestone}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-3 w-0.5 bg-ember-500" aria-hidden />
                    <span>Hari Ini ({formatDateID(data.todayIso)})</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-3 w-4 rounded-sm border border-amber-300 border-t-2 border-t-amber-500 bg-amber-50"
                      aria-hidden
                    />
                    <span>Long Weekend</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-3 w-4 rounded border border-dashed border-navy-600 bg-teal-600" aria-hidden />
                    <span>Deteksi Sosmed Belum Disimpan</span>
                  </span>
                </div>
                <span className="tabular-nums text-navy-500">
                  Klik batang atau baris untuk melihat detail{data.canEdit ? " / menyunting" : ""}.
                </span>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Modal Detail / Tambah / Sunting */}
      <ScheduleItemModal
        modalState={modalState}
        allItems={data.items}
        canEdit={data.canEdit}
        defaultOutletKey={data.defaultOutletKey}
        currentDisplayName={data.currentDisplayName}
        todayIso={data.todayIso}
        reloading={reloading}
        vhpCatalog={vhpCatalog}
        vhpCatalogLoading={vhpCatalogLoading}
        vhpCatalogError={vhpCatalogError}
        onReloadVhpCatalog={reloadVhpCatalog}
        onClose={() => setModalState({ mode: "closed" })}
        onSaved={async (message) => {
          setModalState({ mode: "closed" });
          await refreshFromServer(message);
        }}
        onAdoptedForEdit={async (savedItem, message) => {
          const latest = await refreshFromServer(message);
          if (latest) {
            const freshItem = latest.items.find((it) => it.id === savedItem.id) ?? savedItem;
            setModalState({ mode: "detail", item: freshItem });
            return;
          }
          setData((prev) => {
            let replaced = false;
            let replacedVirtual = false;
            const nextItems: MarketingScheduleItem[] = [];
            for (const it of prev.items) {
              const matchesId = it.id === savedItem.id;
              const matchesVirtualRef =
                Boolean(savedItem.sourceRef) &&
                Boolean(it.isVirtualSocial) &&
                it.sourceRef === savedItem.sourceRef;
              if (matchesId || matchesVirtualRef) {
                if (matchesVirtualRef) replacedVirtual = true;
                if (!replaced) {
                  nextItems.push(savedItem);
                  replaced = true;
                }
                continue;
              }
              nextItems.push(it);
            }
            if (!replaced) nextItems.push(savedItem);
            return {
              ...prev,
              items: nextItems,
              socialMeta: replacedVirtual
                ? {
                    ...prev.socialMeta,
                    persistedSocialCount: prev.socialMeta.persistedSocialCount + 1,
                    liveVirtualCount: Math.max(0, prev.socialMeta.liveVirtualCount - 1),
                  }
                : prev.socialMeta,
            };
          });
          setModalState({ mode: "detail", item: savedItem });
        }}
        onStartAddChild={(parent) => {
          setModalState({ mode: "create", parentItem: parent });
        }}
        onReloadRequested={async () =>
          Boolean(await refreshFromServer("Data jadwal terbaru berhasil dimuat ulang."))
        }
      />
    </div>
  );
}

function MetricCard({
  label,
  value,
  suffix,
  detail,
  icon: Icon,
}: {
  label: string;
  value: string;
  suffix: string;
  detail: string;
  icon: typeof CalendarDays;
}) {
  return (
    <div className="skeuo-card flex flex-col justify-between p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-bold text-navy-700">{label}</span>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cream-200 text-navy-800 shadow-[inset_0_1px_0_#fff,0_2px_4px_rgba(40,46,54,0.12)]">
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-3xl font-bold tracking-tight tabular-nums text-navy-900">{value}</span>
        <span className="text-sm font-semibold text-navy-600">{suffix}</span>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-navy-600">{detail}</p>
    </div>
  );
}

function CalendarTogglePill({
  label,
  active,
  dotClass,
  onClick,
}: {
  label: string;
  active: boolean;
  dotClass: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold",
        active
          ? "border-navy-800 bg-navy-900 text-white"
          : "border-cream-300 bg-white text-navy-500 hover:bg-cream-100 hover:text-navy-800",
      )}
    >
      <span
        aria-hidden
        className={cn("h-2 w-2 rounded-full", active ? dotClass : "bg-cream-400")}
      />
      <span>{label}</span>
    </button>
  );
}
