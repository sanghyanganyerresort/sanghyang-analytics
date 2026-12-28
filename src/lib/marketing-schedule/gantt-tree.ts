/**
 * Mesin hierarki WBS (Work Breakdown Structure), grouping baris multi-level
 * (`Outlet -> Promo/Event -> Kategori Kampanye -> Item -> Sub-tugas`),
 * grouping kolom 4-tingkat (`Tahun -> Quarter -> Minggu -> Hari`), dan kalkulasi geometri Gantt Chart.
 * Modul murni deterministik (tanpa DOM/database).
 */
import { addIsoDays, diffIsoDays } from "@/lib/forecast/calendar-features";
import {
  EVENT_CAMPAIGN_CATEGORIES,
  PROMO_CAMPAIGN_CATEGORIES,
  campaignCategoryLabel,
  classifyCampaignCategory,
  resolveCampaignGroupKind,
  type CampaignCategoryKey,
  type CampaignGroupKind,
} from "./campaign-category";
import {
  SCHEDULE_OUTLET_MAP,
  SELECTABLE_SCHEDULE_OUTLETS,
  normalizeScheduleOutletKey,
  type MarketingScheduleItem,
  type ScheduleOutletKey,
  type ScheduleSourceType,
  type ScheduleStatus,
} from "./types";

export type GanttZoomLevel = "day" | "week" | "month";

export interface GanttFilterState {
  outlet: "all" | ScheduleOutletKey;
  status: "all" | ScheduleStatus;
  source: "all" | ScheduleSourceType;
  search: string;
  campaignKind?: "all" | CampaignGroupKind;
  campaignCategory?: "all" | CampaignCategoryKey;
  /** Jika true, sembunyikan promo/event yang sudah 100% selesai (masuk ke riwayat). */
  hideCompleted?: boolean;
}

export interface GanttTreeRow {
  item: MarketingScheduleItem;
  /** Penomoran hierarkis WBS, mis. "1", "1.1", "1.2.1". */
  wbs: string;
  /** Kedalaman 0-indexed (0 = akar/program/promo utama, 1 = breakdown tingkat 1, dst.). */
  depth: number;
  hasChildren: boolean;
  childCount: number;
  descendantCount: number;
  /** Tanggal mulai efektif: untuk induk yang punya anak, min(startDate anak & diri sendiri). */
  effectiveStart: string;
  /** Tanggal selesai efektif: untuk induk yang punya anak, max(endDate anak & diri sendiri). */
  effectiveEnd: string;
  /** Jumlah hari kalender inklusif (minimal 1 hari). */
  durationDays: number;
  /** Progres efektif (0..100): untuk induk dengan anak, rata-rata berbobot durasi seluruh anak langsung/daun. */
  effectiveProgress: number;
  /** True bila baris merupakan rangkuman induk (menampilkan bracket bar gelap khas Gantt). */
  isSummary: boolean;
  /** True bila baris sendiri cocok dengan filter (dibedakan dari induk konteks). */
  matchesFilter: boolean;
}

export type GroupedGanttRowType = "group-outlet" | "group-kind" | "group-category" | "item";

export interface GroupedGanttGroupRow {
  rowType: "group-outlet" | "group-kind" | "group-category";
  id: string;
  label: string;
  wbs: string;
  /** 0 = Outlet, 1 = Promo/Event, 2 = Kategori Kampanye. */
  depth: 0 | 1 | 2;
  outletKey: ScheduleOutletKey;
  campaignKind: CampaignGroupKind | null;
  campaignCategory: CampaignCategoryKey | null;
  hasChildren: true;
  childCount: number;
  /** Jumlah item akar (promo/event/program) yang lolos filter di dalam grup ini. */
  itemCount: number;
  /** Total seluruh item (akar + seluruh sub-tugas breakdown) di dalam grup ini. */
  descendantCount: number;
  effectiveStart: string;
  effectiveEnd: string;
  durationDays: number;
  effectiveProgress: number;
  isSummary: true;
}

export interface GroupedGanttItemRow extends GanttTreeRow {
  rowType: "item";
  id: string;
  outletKey: ScheduleOutletKey;
  campaignKind: CampaignGroupKind;
  campaignCategory: CampaignCategoryKey;
}

export type GroupedGanttRow = GroupedGanttGroupRow | GroupedGanttItemRow;

export interface GroupIdsByLevel {
  outletIds: string[];
  kindIds: string[];
  categoryIds: string[];
  itemParentIds: string[];
  allGroupIds: string[];
}

export interface TimelineColumn {
  key: string;
  label: string;
  subLabel: string;
  startIso: string;
  endIso: string;
  widthPx: number;
  leftPx: number;
  isWeekend: boolean;
}

export interface TimelineGroupHeader {
  key: string;
  label: string;
  startIso: string;
  endIso: string;
  leftPx: number;
  widthPx: number;
}

export interface GanttTimelineScale {
  zoom: GanttZoomLevel;
  rangeStart: string;
  rangeEnd: string;
  totalDays: number;
  pxPerDay: number;
  totalWidthPx: number;
  groups: TimelineGroupHeader[];
  columns: TimelineColumn[];
}

export type HierarchicalColumnLevel = "year" | "quarter" | "week" | "day";

export interface ColumnExpansionState {
  expandedYears: ReadonlySet<number>;
  expandedQuarters: ReadonlySet<string>;
  expandedWeeks: ReadonlySet<string>;
}

export interface HierarchicalHeaderCell {
  key: string;
  label: string;
  subLabel?: string;
  startIso: string;
  endIso: string;
  leftPx: number;
  widthPx: number;
  isExpanded: boolean;
  isExpandable: boolean;
  level: HierarchicalColumnLevel;
  toggleKey: string;
  toggleLevel: "year" | "quarter" | "week";
}

export interface HierarchicalLeafColumn {
  key: string;
  granularity: HierarchicalColumnLevel;
  leftPx: number;
  widthPx: number;
  startIso: string;
  endIso: string;
  totalDays: number;
  label: string;
  subLabel: string;
  isWeekend: boolean;
  year: number;
  quarterKey: string;
  weekKey: string | null;
}

export interface HierarchicalTimelineScale {
  startYear: number;
  endYear: number;
  rangeStart: string;
  rangeEnd: string;
  totalWidthPx: number;
  yearHeaders: HierarchicalHeaderCell[];
  quarterHeaders: HierarchicalHeaderCell[];
  weekHeaders: HierarchicalHeaderCell[];
  leafColumns: HierarchicalLeafColumn[];
}

export const HIERARCHICAL_YEAR_COLLAPSED_PX = 112;
export const HIERARCHICAL_QUARTER_COLLAPSED_PX = 96;
export const HIERARCHICAL_WEEK_COLLAPSED_PX = 76;
export const HIERARCHICAL_DAY_PX = 34;

export function inclusiveDurationDays(startIso: string, endIso: string): number {
  const diff = diffIsoDays(startIso, endIso);
  return Math.max(1, diff + 1);
}

function compareItems(a: MarketingScheduleItem, b: MarketingScheduleItem): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
  if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1;
  return a.title.localeCompare(b.title, "id");
}

function resolveItemCategory(item: MarketingScheduleItem): CampaignCategoryKey {
  return classifyCampaignCategory({
    itemKind: item.itemKind,
    campaignCategory: item.campaignCategory,
    title: item.title,
    description: item.description,
    channel: item.channel,
    outletKey: item.outletKey,
    sourcePlatform: item.sourcePlatform,
  });
}

function matchesItemFilter(
  item: MarketingScheduleItem,
  filter: GanttFilterState,
  campaignRoot: MarketingScheduleItem = item,
): boolean {
  if (
    filter.outlet !== "all" &&
    normalizeScheduleOutletKey(item.outletKey) !== normalizeScheduleOutletKey(filter.outlet)
  ) {
    return false;
  }
  if (filter.status !== "all" && item.status !== filter.status) return false;
  if (filter.source !== "all" && item.sourceType !== filter.source) return false;
  // Sub-tugas (task/milestone) mewarisi jenis (Promo/Event) dan kategori dari kampanye akarnya
  // agar filter Event tidak membuang breakdown Event dan filter Promo tidak membocorkan Event.
  const effectiveKindSource =
    item.parentId && (item.itemKind === "task" || item.itemKind === "milestone") ? campaignRoot : item;
  if (filter.campaignKind && filter.campaignKind !== "all") {
    if (resolveCampaignGroupKind(effectiveKindSource.itemKind) !== filter.campaignKind) return false;
  }
  const resolvedCat = resolveItemCategory(effectiveKindSource);
  if (filter.campaignCategory && filter.campaignCategory !== "all") {
    if (resolvedCat !== filter.campaignCategory) return false;
  }
  const q = filter.search.trim().toLowerCase();
  if (q) {
    const catLabel = campaignCategoryLabel(resolvedCat);
    const vhpText =
      item.vhpTargets && item.vhpTargets.length > 0
        ? item.vhpTargets.map((t) => `${t.code} ${t.name} ${t.subgroupName} ${t.deptName}`).join(" ")
        : "";
    const hay = `${item.title} ${item.description} ${item.picName} ${item.channel} ${item.outletKey} ${catLabel} ${vhpText}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function hasAttributeFilter(filter: GanttFilterState): boolean {
  return (
    filter.outlet !== "all" ||
    filter.status !== "all" ||
    filter.source !== "all" ||
    Boolean(filter.campaignKind && filter.campaignKind !== "all") ||
    Boolean(filter.campaignCategory && filter.campaignCategory !== "all") ||
    filter.search.trim().length > 0
  );
}

function hasActiveFilter(filter: GanttFilterState): boolean {
  return hasAttributeFilter(filter) || Boolean(filter.hideCompleted);
}

interface InternalRollupInfo {
  effectiveStart: string;
  effectiveEnd: string;
  effectiveProgress: number;
  descendantCount: number;
  isCompleted: boolean;
  subtreeMatches: boolean;
  selfMatches: boolean;
}

function buildInternalTreeState(
  items: readonly MarketingScheduleItem[],
  filter: GanttFilterState,
): {
  childrenMap: Map<string | null, MarketingScheduleItem[]>;
  rollupCache: Map<string, InternalRollupInfo>;
  resolveRootAncestor: (item: MarketingScheduleItem) => MarketingScheduleItem;
  filtering: boolean;
} {
  const byId = new Map<string, MarketingScheduleItem>();
  for (const item of items) byId.set(item.id, item);

  // Petakan anak ke induknya; bila induk tidak ada di daftar atau membentuk siklus, naikkan ke akar agar tidak hilang.
  const childrenMap = new Map<string | null, MarketingScheduleItem[]>();
  const isCycleMember = (startId: string): boolean => {
    const visited = new Set<string>([startId]);
    let cur = byId.get(startId)?.parentId ?? null;
    while (cur) {
      if (visited.has(cur)) return true;
      visited.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
    return false;
  };

  const validParentById = new Map<string, string | null>();
  for (const item of items) {
    const validParent =
      item.parentId && item.parentId !== item.id && byId.has(item.parentId) && !isCycleMember(item.id)
        ? item.parentId
        : null;
    validParentById.set(item.id, validParent);
    const list = childrenMap.get(validParent) ?? [];
    list.push(item);
    childrenMap.set(validParent, list);
  }

  const rootAncestorById = new Map<string, MarketingScheduleItem>();
  const resolveRootAncestor = (item: MarketingScheduleItem): MarketingScheduleItem => {
    const cached = rootAncestorById.get(item.id);
    if (cached) return cached;
    let cur = item;
    let guard = 0;
    while (guard < 12) {
      const pid = validParentById.get(cur.id) ?? null;
      if (!pid) break;
      const parent = byId.get(pid);
      if (!parent) break;
      cur = parent;
      guard += 1;
    }
    rootAncestorById.set(item.id, cur);
    return cur;
  };

  for (const list of childrenMap.values()) {
    list.sort(compareItems);
  }

  const metricsCache = new Map<
    string,
    {
      effectiveStart: string;
      effectiveEnd: string;
      effectiveProgress: number;
      descendantCount: number;
      isCompleted: boolean;
    }
  >();

  const computeMetrics = (item: MarketingScheduleItem, depthGuard = 0) => {
    const cached = metricsCache.get(item.id);
    if (cached) return cached;
    const kids = depthGuard < 8 ? (childrenMap.get(item.id) ?? []) : [];
    const leafCompleted = item.progressPct >= 100 || item.status === "completed";
    const normalizedSelfProgress = item.status === "completed" ? 100 : item.progressPct;

    if (kids.length === 0) {
      const m = {
        effectiveStart: item.startDate,
        effectiveEnd: item.endDate,
        effectiveProgress: normalizedSelfProgress,
        descendantCount: 0,
        isCompleted: leafCompleted,
      };
      metricsCache.set(item.id, m);
      return m;
    }

    let minStart = item.startDate;
    let maxEnd = item.endDate;
    let weightedSum = 0;
    let weightTotal = 0;
    let descCount = 0;
    let allActiveKidsCompleted = true;

    const activeKids = kids.filter((c) => c.status !== "cancelled");
    const activeKidIds = new Set(activeKids.map((c) => c.id));

    for (const child of kids) {
      const cm = computeMetrics(child, depthGuard + 1);
      descCount += 1 + cm.descendantCount;
      if (!activeKidIds.has(child.id)) continue;
      if (!cm.isCompleted) allActiveKidsCompleted = false;
      if (cm.effectiveStart < minStart) minStart = cm.effectiveStart;
      if (cm.effectiveEnd > maxEnd) maxEnd = cm.effectiveEnd;
      const dur = inclusiveDurationDays(cm.effectiveStart, cm.effectiveEnd);
      weightedSum += cm.effectiveProgress * dur;
      weightTotal += dur;
    }

    const rawProgress = weightTotal > 0 ? Math.round(weightedSum / weightTotal) : normalizedSelfProgress;
    const effectiveProgress =
      activeKids.length > 0
        ? allActiveKidsCompleted
          ? 100
          : Math.min(99, rawProgress)
        : normalizedSelfProgress;
    const isCompleted = activeKids.length > 0 ? allActiveKidsCompleted : leafCompleted;

    const m = {
      effectiveStart: activeKids.length > 0 ? minStart : item.startDate,
      effectiveEnd: activeKids.length > 0 ? maxEnd : item.endDate,
      effectiveProgress,
      descendantCount: descCount,
      isCompleted,
    };
    metricsCache.set(item.id, m);
    return m;
  };

  for (const item of items) {
    computeMetrics(item);
  }

  const rollupCache = new Map<string, InternalRollupInfo>();
  const attrFiltering = hasAttributeFilter(filter);
  const filtering = hasActiveFilter(filter);

  const computeMatch = (item: MarketingScheduleItem, depthGuard = 0): InternalRollupInfo => {
    const cached = rollupCache.get(item.id);
    if (cached) return cached;
    const m = metricsCache.get(item.id)!;
    const kids = depthGuard < 8 ? (childrenMap.get(item.id) ?? []) : [];
    const campaignRoot = resolveRootAncestor(item);
    const rootMetrics = metricsCache.get(campaignRoot.id)!;

    // Jika filter riwayat menyembunyikan item 100% selesai, seluruh cabang kampanye yang sudah 100% selesai disembunyikan.
    if (filter.hideCompleted && rootMetrics.isCompleted) {
      for (const child of kids) {
        computeMatch(child, depthGuard + 1);
      }
      const hiddenInfo: InternalRollupInfo = {
        ...m,
        selfMatches: false,
        subtreeMatches: false,
      };
      rollupCache.set(item.id, hiddenInfo);
      return hiddenInfo;
    }

    const selfMatches = !attrFiltering || matchesItemFilter(item, filter, campaignRoot);
    let anyChildMatch = false;
    for (const child of kids) {
      const cInfo = computeMatch(child, depthGuard + 1);
      if (cInfo.subtreeMatches) anyChildMatch = true;
    }

    const info: InternalRollupInfo = {
      ...m,
      selfMatches,
      subtreeMatches: selfMatches || anyChildMatch,
    };
    rollupCache.set(item.id, info);
    return info;
  };

  for (const item of items) {
    computeMatch(item);
  }

  return { childrenMap, rollupCache, resolveRootAncestor, filtering };
}

export interface ScheduleCompletionSummary {
  totalRootCount: number;
  completedRootCount: number;
  incompleteRootCount: number;
  incompleteItemCount: number;
  allOutletCounts: Map<ScheduleOutletKey, number>;
  incompleteOutletCounts: Map<ScheduleOutletKey, number>;
}

/**
 * Menghitung ringkasan jumlah promo/event yang sudah 100% selesai (masuk riwayat) vs belum 100% selesai
 * serta hitungan per outlet (dengan normalisasi `"all-outlets"` -> `"resort"`) dari satu sumber kebenaran pohon.
 */
export function summarizeScheduleCompletion(
  items: readonly MarketingScheduleItem[],
): ScheduleCompletionSummary {
  const { childrenMap, rollupCache, resolveRootAncestor } = buildInternalTreeState(items, {
    outlet: "all",
    status: "all",
    source: "all",
    search: "",
  });
  const roots = childrenMap.get(null) ?? [];
  let completedRootCount = 0;
  let incompleteRootCount = 0;
  for (const root of roots) {
    if (rollupCache.get(root.id)?.isCompleted) completedRootCount += 1;
    else incompleteRootCount += 1;
  }

  const allOutletCounts = new Map<ScheduleOutletKey, number>();
  const incompleteOutletCounts = new Map<ScheduleOutletKey, number>();
  let incompleteItemCount = 0;

  for (const item of items) {
    const normalizedOutlet = normalizeScheduleOutletKey(item.outletKey);
    allOutletCounts.set(normalizedOutlet, (allOutletCounts.get(normalizedOutlet) ?? 0) + 1);
    const root = resolveRootAncestor(item);
    if (!rollupCache.get(root.id)?.isCompleted) {
      incompleteItemCount += 1;
      incompleteOutletCounts.set(normalizedOutlet, (incompleteOutletCounts.get(normalizedOutlet) ?? 0) + 1);
    }
  }

  return {
    totalRootCount: roots.length,
    completedRootCount,
    incompleteRootCount,
    incompleteItemCount,
    allOutletCounts,
    incompleteOutletCounts,
  };
}

/**
 * Membangun daftar baris Gantt terurut sesuai hierarki pohon, rollup induk, filter, dan status lipat (`collapsedIds`).
 */
export function buildGanttRows(
  items: readonly MarketingScheduleItem[],
  collapsedIds: ReadonlySet<string>,
  filter: GanttFilterState = { outlet: "all", status: "all", source: "all", search: "" },
): GanttTreeRow[] {
  const { childrenMap, rollupCache, filtering } = buildInternalTreeState(items, filter);
  const rows: GanttTreeRow[] = [];

  const walk = (parentId: string | null, depth: number, prefix: string) => {
    const siblings = childrenMap.get(parentId) ?? [];
    let visibleIdx = 0;
    for (const item of siblings) {
      const info = rollupCache.get(item.id)!;
      if (filtering && !info.subtreeMatches) continue;
      visibleIdx += 1;
      const wbs = prefix ? `${prefix}.${visibleIdx}` : String(visibleIdx);
      const kids = childrenMap.get(item.id) ?? [];
      const visibleKids = filtering ? kids.filter((k) => rollupCache.get(k.id)?.subtreeMatches) : kids;
      const hasChildren = visibleKids.length > 0;

      rows.push({
        item,
        wbs,
        depth,
        hasChildren,
        childCount: visibleKids.length,
        descendantCount: info.descendantCount,
        effectiveStart: info.effectiveStart,
        effectiveEnd: info.effectiveEnd,
        durationDays: inclusiveDurationDays(info.effectiveStart, info.effectiveEnd),
        effectiveProgress: info.effectiveProgress,
        isSummary: hasChildren || item.itemKind === "program",
        matchesFilter: info.selfMatches,
      });

      // Hormati tombol lipat/buka (+ / -) pengguna meskipun filter outlet/status/sumber sedang aktif.
      const isExpanded = !collapsedIds.has(item.id);
      if (hasChildren && isExpanded) {
        walk(item.id, depth + 1, wbs);
      }
    }
  };

  walk(null, 0, "");
  return rows;
}

interface GroupRollupAggregate {
  effectiveStart: string;
  effectiveEnd: string;
  durationDays: number;
  effectiveProgress: number;
  itemCount: number;
  descendantCount: number;
}

function computeGroupRollup(
  rootItems: readonly MarketingScheduleItem[],
  rollupCache: ReadonlyMap<string, InternalRollupInfo>,
): GroupRollupAggregate {
  const activeRoots = rootItems.filter((it) => it.status !== "cancelled");
  const basis = activeRoots.length > 0 ? activeRoots : rootItems;

  let minStart = "";
  let maxEnd = "";
  let weightedSum = 0;
  let weightTotal = 0;
  let allBasisCompleted = basis.length > 0;

  for (const item of basis) {
    const info = rollupCache.get(item.id)!;
    if (!info.isCompleted) allBasisCompleted = false;
    if (!minStart || info.effectiveStart < minStart) minStart = info.effectiveStart;
    if (!maxEnd || info.effectiveEnd > maxEnd) maxEnd = info.effectiveEnd;
    const dur = inclusiveDurationDays(info.effectiveStart, info.effectiveEnd);
    weightedSum += info.effectiveProgress * dur;
    weightTotal += dur;
  }

  let descendantCount = 0;
  for (const item of rootItems) {
    const info = rollupCache.get(item.id)!;
    descendantCount += 1 + info.descendantCount;
  }

  const rawProgress = weightTotal > 0 ? Math.round(weightedSum / weightTotal) : 0;
  const effectiveProgress = allBasisCompleted ? 100 : Math.min(99, rawProgress);

  return {
    effectiveStart: minStart,
    effectiveEnd: maxEnd,
    durationDays: minStart && maxEnd ? inclusiveDurationDays(minStart, maxEnd) : 1,
    effectiveProgress,
    itemCount: rootItems.length,
    descendantCount,
  };
}

const GROUP_KIND_ORDER: readonly CampaignGroupKind[] = ["promo", "event"];
const GROUP_KIND_LABELS: Readonly<Record<CampaignGroupKind, string>> = {
  promo: "Promo",
  event: "Event",
};

/**
 * Mengelompokkan baris Gantt Chart secara hierarkis 3 tingkat grup sebelum item & sub-tugas breakdown-nya:
 * Level 0: Outlet (`grp:outlet:<outletKey>`) sesuai urutan `SCHEDULE_OUTLETS` (hanya outlet yang memiliki >= 1 item lolos filter).
 * Level 1: Jenis (`grp:kind:<outletKey>:<promo|event>`) dengan urutan Promo lalu Event.
 * Level 2: Kategori Kampanye (`grp:cat:<outletKey>:<promo|event>:<categoryKey>`).
 * Level 3+: Item promo/event/program akar (`depth = 3`) diikuti sub-tugas breakdown (`depth = 4, 5, 6`).
 */
export function buildGroupedGanttRows(
  items: readonly MarketingScheduleItem[],
  collapsedIds: ReadonlySet<string>,
  filter: GanttFilterState = { outlet: "all", status: "all", source: "all", search: "" },
): GroupedGanttRow[] {
  const { childrenMap, rollupCache, filtering } = buildInternalTreeState(items, filter);
  const allRoots = childrenMap.get(null) ?? [];
  const visibleRoots = filtering ? allRoots.filter((r) => rollupCache.get(r.id)?.subtreeMatches) : allRoots;

  if (visibleRoots.length === 0) return [];

  // Indeks item akar: outletKey -> kind -> categoryKey -> MarketingScheduleItem[]
  const byOutlet = new Map<
    ScheduleOutletKey,
    Map<CampaignGroupKind, Map<CampaignCategoryKey, MarketingScheduleItem[]>>
  >();

  for (const root of visibleRoots) {
    const kind = resolveCampaignGroupKind(root.itemKind);
    const cat = resolveItemCategory(root);
    const normalizedRootOutlet = normalizeScheduleOutletKey(root.outletKey);

    let kindMap = byOutlet.get(normalizedRootOutlet);
    if (!kindMap) {
      kindMap = new Map();
      byOutlet.set(normalizedRootOutlet, kindMap);
    }
    let catMap = kindMap.get(kind);
    if (!catMap) {
      catMap = new Map();
      kindMap.set(kind, catMap);
    }
    let list = catMap.get(cat);
    if (!list) {
      list = [];
      catMap.set(cat, list);
    }
    list.push(root);
  }

  const rows: GroupedGanttRow[] = [];

  const emitItemSubtree = (
    item: MarketingScheduleItem,
    depth: number,
    wbs: string,
    rootKind: CampaignGroupKind,
    rootCategory: CampaignCategoryKey,
  ) => {
    const info = rollupCache.get(item.id)!;
    const kids = childrenMap.get(item.id) ?? [];
    const visibleKids = filtering ? kids.filter((k) => rollupCache.get(k.id)?.subtreeMatches) : kids;
    const hasChildren = visibleKids.length > 0;
    const itemKindGroup = depth === 3 ? rootKind : resolveCampaignGroupKind(item.itemKind);
    const itemCat = depth === 3 ? rootCategory : resolveItemCategory(item);
    const itemOutletKey = normalizeScheduleOutletKey(item.outletKey);

    rows.push({
      rowType: "item",
      id: item.id,
      item,
      wbs,
      depth,
      outletKey: itemOutletKey,
      campaignKind: itemKindGroup,
      campaignCategory: itemCat,
      hasChildren,
      childCount: visibleKids.length,
      descendantCount: info.descendantCount,
      effectiveStart: info.effectiveStart,
      effectiveEnd: info.effectiveEnd,
      durationDays: inclusiveDurationDays(info.effectiveStart, info.effectiveEnd),
      effectiveProgress: info.effectiveProgress,
      isSummary: hasChildren || item.itemKind === "program",
      matchesFilter: info.selfMatches,
    });

    if (hasChildren && !collapsedIds.has(item.id)) {
      visibleKids.forEach((child, idx) => {
        emitItemSubtree(child, depth + 1, `${wbs}.${idx + 1}`, rootKind, rootCategory);
      });
    }
  };

  let outletIdx = 0;
  for (const outletMeta of SELECTABLE_SCHEDULE_OUTLETS) {
    const kindMap = byOutlet.get(outletMeta.key);
    if (!kindMap || kindMap.size === 0) continue;

    const outletRoots: MarketingScheduleItem[] = [];
    const activeKinds = GROUP_KIND_ORDER.filter((k) => (kindMap.get(k)?.size ?? 0) > 0);
    for (const k of activeKinds) {
      const catMap = kindMap.get(k)!;
      for (const list of catMap.values()) outletRoots.push(...list);
    }
    if (outletRoots.length === 0) continue;

    outletIdx += 1;
    const outletWbs = String(outletIdx);
    const outletGroupId = `grp:outlet:${outletMeta.key}`;
    const outletRollup = computeGroupRollup(outletRoots, rollupCache);

    rows.push({
      rowType: "group-outlet",
      id: outletGroupId,
      label: SCHEDULE_OUTLET_MAP[outletMeta.key].label,
      wbs: outletWbs,
      depth: 0,
      outletKey: outletMeta.key,
      campaignKind: null,
      campaignCategory: null,
      hasChildren: true,
      childCount: activeKinds.length,
      itemCount: outletRollup.itemCount,
      descendantCount: outletRollup.descendantCount,
      effectiveStart: outletRollup.effectiveStart,
      effectiveEnd: outletRollup.effectiveEnd,
      durationDays: outletRollup.durationDays,
      effectiveProgress: outletRollup.effectiveProgress,
      isSummary: true,
    });

    if (collapsedIds.has(outletGroupId)) continue;

    let kindIdx = 0;
    for (const kind of activeKinds) {
      const catMap = kindMap.get(kind)!;
      const catOrder = kind === "event" ? EVENT_CAMPAIGN_CATEGORIES : PROMO_CAMPAIGN_CATEGORIES;
      const activeCats = catOrder.filter((c) => (catMap.get(c)?.length ?? 0) > 0);
      if (activeCats.length === 0) continue;

      const kindRoots: MarketingScheduleItem[] = [];
      for (const c of activeCats) kindRoots.push(...catMap.get(c)!);

      kindIdx += 1;
      const kindWbs = `${outletWbs}.${kindIdx}`;
      const kindGroupId = `grp:kind:${outletMeta.key}:${kind}`;
      const kindRollup = computeGroupRollup(kindRoots, rollupCache);

      rows.push({
        rowType: "group-kind",
        id: kindGroupId,
        label: GROUP_KIND_LABELS[kind],
        wbs: kindWbs,
        depth: 1,
        outletKey: outletMeta.key,
        campaignKind: kind,
        campaignCategory: null,
        hasChildren: true,
        childCount: activeCats.length,
        itemCount: kindRollup.itemCount,
        descendantCount: kindRollup.descendantCount,
        effectiveStart: kindRollup.effectiveStart,
        effectiveEnd: kindRollup.effectiveEnd,
        durationDays: kindRollup.durationDays,
        effectiveProgress: kindRollup.effectiveProgress,
        isSummary: true,
      });

      if (collapsedIds.has(kindGroupId)) continue;

      let catIdx = 0;
      for (const catKey of activeCats) {
        const catItems = catMap.get(catKey)!;
        catIdx += 1;
        const catWbs = `${kindWbs}.${catIdx}`;
        const catGroupId = `grp:cat:${outletMeta.key}:${kind}:${catKey}`;
        const catRollup = computeGroupRollup(catItems, rollupCache);

        rows.push({
          rowType: "group-category",
          id: catGroupId,
          label: campaignCategoryLabel(catKey),
          wbs: catWbs,
          depth: 2,
          outletKey: outletMeta.key,
          campaignKind: kind,
          campaignCategory: catKey,
          hasChildren: true,
          childCount: catItems.length,
          itemCount: catRollup.itemCount,
          descendantCount: catRollup.descendantCount,
          effectiveStart: catRollup.effectiveStart,
          effectiveEnd: catRollup.effectiveEnd,
          durationDays: catRollup.durationDays,
          effectiveProgress: catRollup.effectiveProgress,
          isSummary: true,
        });

        if (collapsedIds.has(catGroupId)) continue;

        catItems.forEach((rootItem, itemIdx) => {
          emitItemSubtree(rootItem, 3, `${catWbs}.${itemIdx + 1}`, kind, catKey);
        });
      }
    }
  }

  return rows;
}

function isGroupedRowArray(
  input: readonly MarketingScheduleItem[] | readonly GroupedGanttRow[],
): input is readonly GroupedGanttRow[] {
  return input.length > 0 && "rowType" in input[0];
}

/**
 * Mengumpulkan seluruh ID grup per level (`Outlet`, `Jenis`, `Kategori`, dan induk sub-tugas)
 * untuk tombol toolbar 1-klik (`Buka Semua`, `Ringkas ke Kategori`, `Ringkas ke Jenis`, `Ringkas ke Outlet`).
 * Menerima baik daftar mentah `MarketingScheduleItem[]` (menjamin semua level ditemukan meski sedang dilipat)
 * maupun daftar `GroupedGanttRow[]`.
 */
export function collectGroupIdsByLevel(
  input: readonly MarketingScheduleItem[] | readonly GroupedGanttRow[],
): GroupIdsByLevel {
  const rows: readonly GroupedGanttRow[] =
    input.length === 0
      ? []
      : isGroupedRowArray(input)
        ? input
        : buildGroupedGanttRows(input, new Set());

  const outletIds: string[] = [];
  const kindIds: string[] = [];
  const categoryIds: string[] = [];
  const itemParentIds: string[] = [];

  for (const row of rows) {
    if (row.rowType === "group-outlet") outletIds.push(row.id);
    else if (row.rowType === "group-kind") kindIds.push(row.id);
    else if (row.rowType === "group-category") categoryIds.push(row.id);
    else if (row.hasChildren) itemParentIds.push(row.id);
  }

  return {
    outletIds,
    kindIds,
    categoryIds,
    itemParentIds,
    allGroupIds: [...outletIds, ...kindIds, ...categoryIds],
  };
}

const MONTHS_ID_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"] as const;
const MONTHS_ID_FULL = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;
const DAY_LETTERS_ID = ["M", "S", "S", "R", "K", "J", "S"] as const;

export const ZOOM_PX_PER_DAY: Readonly<Record<GanttZoomLevel, number>> = {
  day: 32,
  week: 16,
  month: 5.5,
};

function daysInMonthUtc(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function weekMondayIso(iso: string): string {
  const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
  const offsetToMon = (dow + 6) % 7;
  return addIsoDays(iso, -offsetToMon);
}

/**
 * Membangun skala sumbu waktu Gantt Chart (2 tingkat header + kolom tanggal) untuk `[rangeStart, rangeEnd]`.
 */
export function buildTimelineScale(
  rangeStart: string,
  rangeEnd: string,
  zoom: GanttZoomLevel,
): GanttTimelineScale {
  const safeEnd = rangeEnd >= rangeStart ? rangeEnd : rangeStart;
  const totalDays = inclusiveDurationDays(rangeStart, safeEnd);
  const pxPerDay = ZOOM_PX_PER_DAY[zoom];
  const totalWidthPx = Math.round(totalDays * pxPerDay);

  const columns: TimelineColumn[] = [];
  const groups: TimelineGroupHeader[] = [];

  if (zoom === "day") {
    // Kelompok atas: pekan mulai Senin (format "16 Feb '26"), kolom bawah: huruf hari + tanggal (S 16).
    let groupStart: string | null = null;
    let groupLeft = 0;
    let groupWidth = 0;

    for (let i = 0; i < totalDays; i++) {
      const iso = addIsoDays(rangeStart, i);
      const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
      const dayNum = Number(iso.slice(8, 10));
      const leftPx = Math.round(i * pxPerDay);
      const nextLeftPx = Math.round((i + 1) * pxPerDay);
      const widthPx = nextLeftPx - leftPx;
      const mon = weekMondayIso(iso);

      if (groupStart === null) {
        groupStart = mon;
        groupLeft = leftPx;
        groupWidth = widthPx;
      } else if (mon !== groupStart) {
        const gm = Number(groupStart.slice(5, 7)) - 1;
        const gd = Number(groupStart.slice(8, 10));
        const gy = groupStart.slice(2, 4);
        groups.push({
          key: `wk:${groupStart}`,
          label: `${gd} ${MONTHS_ID_SHORT[gm]} '${gy}`,
          startIso: groupStart,
          endIso: addIsoDays(iso, -1),
          leftPx: groupLeft,
          widthPx: groupWidth,
        });
        groupStart = mon;
        groupLeft = leftPx;
        groupWidth = widthPx;
      } else {
        groupWidth += widthPx;
      }

      columns.push({
        key: iso,
        label: DAY_LETTERS_ID[dow],
        subLabel: String(dayNum),
        startIso: iso,
        endIso: iso,
        widthPx,
        leftPx,
        isWeekend: dow === 0 || dow === 6,
      });
    }

    if (groupStart !== null) {
      const gm = Number(groupStart.slice(5, 7)) - 1;
      const gd = Number(groupStart.slice(8, 10));
      const gy = groupStart.slice(2, 4);
      groups.push({
        key: `wk:${groupStart}`,
        label: `${gd} ${MONTHS_ID_SHORT[gm]} '${gy}`,
        startIso: groupStart,
        endIso: safeEnd,
        leftPx: groupLeft,
        widthPx: groupWidth,
      });
    }
  } else if (zoom === "week") {
    // Kelompok atas: Bulan Tahun ("Desember 2026"), kolom bawah: per pekan (Senin-Minggu).
    let cursor = rangeStart;
    while (cursor <= safeEnd) {
      const yr = Number(cursor.slice(0, 4));
      const mo = Number(cursor.slice(5, 7));
      const lastOfMonth = `${yr}-${String(mo).padStart(2, "0")}-${String(daysInMonthUtc(yr, mo)).padStart(2, "0")}`;
      const segEnd = lastOfMonth < safeEnd ? lastOfMonth : safeEnd;
      const startOffset = diffIsoDays(rangeStart, cursor);
      const segDays = inclusiveDurationDays(cursor, segEnd);
      const leftPx = Math.round(startOffset * pxPerDay);
      const rightPx = Math.round((startOffset + segDays) * pxPerDay);
      groups.push({
        key: `mo:${yr}-${String(mo).padStart(2, "0")}`,
        label: `${MONTHS_ID_FULL[mo - 1]} ${yr}`,
        startIso: cursor,
        endIso: segEnd,
        leftPx,
        widthPx: rightPx - leftPx,
      });
      cursor = addIsoDays(segEnd, 1);
    }

    let wCur = rangeStart;
    while (wCur <= safeEnd) {
      const dow = new Date(`${wCur}T00:00:00Z`).getUTCDay();
      const daysToSunday = dow === 0 ? 0 : 7 - dow;
      const rawEnd = addIsoDays(wCur, daysToSunday);
      const wEnd = rawEnd < safeEnd ? rawEnd : safeEnd;
      const startOffset = diffIsoDays(rangeStart, wCur);
      const spanDays = inclusiveDurationDays(wCur, wEnd);
      const leftPx = Math.round(startOffset * pxPerDay);
      const rightPx = Math.round((startOffset + spanDays) * pxPerDay);
      const d1 = Number(wCur.slice(8, 10));
      const d2 = Number(wEnd.slice(8, 10));
      const m1 = MONTHS_ID_SHORT[Number(wCur.slice(5, 7)) - 1];
      columns.push({
        key: `w:${wCur}`,
        label: d1 === d2 ? `${d1} ${m1}` : `${d1}-${d2}`,
        subLabel: m1,
        startIso: wCur,
        endIso: wEnd,
        leftPx,
        widthPx: rightPx - leftPx,
        isWeekend: false,
      });
      wCur = addIsoDays(wEnd, 1);
    }
  } else {
    // Zoom "month" (visi jangka panjang 12-36 bulan): Kelompok atas Tahun ("2026", "2027"), kolom bawah Bulan.
    let yCur = Number(rangeStart.slice(0, 4));
    const yEnd = Number(safeEnd.slice(0, 4));
    while (yCur <= yEnd) {
      const yStart = `${yCur}-01-01` < rangeStart ? rangeStart : `${yCur}-01-01`;
      const yFinish = `${yCur}-12-31` > safeEnd ? safeEnd : `${yCur}-12-31`;
      const startOffset = diffIsoDays(rangeStart, yStart);
      const spanDays = inclusiveDurationDays(yStart, yFinish);
      const leftPx = Math.round(startOffset * pxPerDay);
      const rightPx = Math.round((startOffset + spanDays) * pxPerDay);
      groups.push({
        key: `yr:${yCur}`,
        label: String(yCur),
        startIso: yStart,
        endIso: yFinish,
        leftPx,
        widthPx: rightPx - leftPx,
      });
      yCur += 1;
    }

    let mCur = rangeStart;
    while (mCur <= safeEnd) {
      const yr = Number(mCur.slice(0, 4));
      const mo = Number(mCur.slice(5, 7));
      const lastOfMonth = `${yr}-${String(mo).padStart(2, "0")}-${String(daysInMonthUtc(yr, mo)).padStart(2, "0")}`;
      const segEnd = lastOfMonth < safeEnd ? lastOfMonth : safeEnd;
      const startOffset = diffIsoDays(rangeStart, mCur);
      const segDays = inclusiveDurationDays(mCur, segEnd);
      const leftPx = Math.round(startOffset * pxPerDay);
      const rightPx = Math.round((startOffset + segDays) * pxPerDay);
      columns.push({
        key: `m:${yr}-${String(mo).padStart(2, "0")}`,
        label: MONTHS_ID_SHORT[mo - 1],
        subLabel: String(yr).slice(2),
        startIso: mCur,
        endIso: segEnd,
        leftPx,
        widthPx: rightPx - leftPx,
        isWeekend: false,
      });
      mCur = addIsoDays(segEnd, 1);
    }
  }

  return {
    zoom,
    rangeStart,
    rangeEnd: safeEnd,
    totalDays,
    pxPerDay,
    totalWidthPx,
    groups,
    columns,
  };
}

export interface BarGeometry {
  visible: boolean;
  leftPx: number;
  widthPx: number;
  clippedLeft: boolean;
  clippedRight: boolean;
}

/** Menghitung posisi dan lebar batang Gantt (terpotong rapi di batas rentang tampilan). */
export function computeBarGeometry(
  startIso: string,
  endIso: string,
  scale: Pick<GanttTimelineScale, "rangeStart" | "rangeEnd" | "pxPerDay">,
): BarGeometry {
  if (endIso < scale.rangeStart || startIso > scale.rangeEnd) {
    return { visible: false, leftPx: 0, widthPx: 0, clippedLeft: false, clippedRight: false };
  }
  const clippedLeft = startIso < scale.rangeStart;
  const clippedRight = endIso > scale.rangeEnd;
  const drawStart = clippedLeft ? scale.rangeStart : startIso;
  const drawEnd = clippedRight ? scale.rangeEnd : endIso;
  const startOffset = diffIsoDays(scale.rangeStart, drawStart);
  const days = inclusiveDurationDays(drawStart, drawEnd);
  const leftPx = Math.round(startOffset * scale.pxPerDay);
  const rightPx = Math.round((startOffset + days) * scale.pxPerDay);
  const widthPx = Math.max(8, rightPx - leftPx);
  return { visible: true, leftPx, widthPx, clippedLeft, clippedRight };
}

/** Menghitung posisi garis vertikal satu tanggal (mis. garis "Hari Ini"). */
export function computeDateLineX(
  iso: string,
  scale: Pick<GanttTimelineScale, "rangeStart" | "rangeEnd" | "pxPerDay">,
): number | null {
  if (iso < scale.rangeStart || iso > scale.rangeEnd) return null;
  const offset = diffIsoDays(scale.rangeStart, iso);
  return Math.round((offset + 0.5) * scale.pxPerDay);
}

// ============================================================================
// 4-Level Expandable/Collapsible Column Grouping (Tahun -> Quarter -> Minggu -> Hari)
// ============================================================================

const QUARTER_DEFS = [
  { q: 1, startMmdd: "01-01", endMmdd: "03-31", subLabel: "Jan-Mar" },
  { q: 2, startMmdd: "04-01", endMmdd: "06-30", subLabel: "Apr-Jun" },
  { q: 3, startMmdd: "07-01", endMmdd: "09-30", subLabel: "Jul-Sep" },
  { q: 4, startMmdd: "10-01", endMmdd: "12-31", subLabel: "Okt-Des" },
] as const;

function quarterBounds(year: number, q: 1 | 2 | 3 | 4): {
  quarterKey: string;
  startIso: string;
  endIso: string;
  subLabel: string;
} {
  const def = QUARTER_DEFS[q - 1];
  return {
    quarterKey: `${year}-Q${q}`,
    startIso: `${year}-${def.startMmdd}`,
    endIso: `${year}-${def.endMmdd}`,
    subLabel: def.subLabel,
  };
}

function quarterNumberForIso(iso: string): 1 | 2 | 3 | 4 {
  const month = Number(iso.slice(5, 7));
  if (month <= 3) return 1;
  if (month <= 6) return 2;
  if (month <= 9) return 3;
  return 4;
}

export function quarterKeyForIso(iso: string): string {
  const year = Number(iso.slice(0, 4));
  return `${year}-Q${quarterNumberForIso(iso)}`;
}

function splitQuarterIntoClampedWeeks(
  qStart: string,
  qEnd: string,
): Array<{ startIso: string; endIso: string; days: number }> {
  const weeks: Array<{ startIso: string; endIso: string; days: number }> = [];
  let cur = qStart;
  while (cur <= qEnd) {
    const dow = new Date(`${cur}T00:00:00Z`).getUTCDay();
    const daysToSunday = dow === 0 ? 0 : 7 - dow;
    const rawEnd = addIsoDays(cur, daysToSunday);
    const segEnd = rawEnd < qEnd ? rawEnd : qEnd;
    weeks.push({ startIso: cur, endIso: segEnd, days: inclusiveDurationDays(cur, segEnd) });
    cur = addIsoDays(segEnd, 1);
  }
  return weeks;
}

/** Mengembalikan kunci pekan terpotong-kuartal untuk satu tanggal, mis. `"2026-Q4:2026-12-21"`. */
export function weekKeyForIso(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const q = quarterNumberForIso(iso);
  const bounds = quarterBounds(year, q);
  const monday = weekMondayIso(iso);
  const clampedStart = monday < bounds.startIso ? bounds.startIso : monday;
  return `${bounds.quarterKey}:${clampedStart}`;
}

function formatWeekLabel(startIso: string, endIso: string): string {
  const d1 = Number(startIso.slice(8, 10));
  const d2 = Number(endIso.slice(8, 10));
  const m1 = MONTHS_ID_SHORT[Number(startIso.slice(5, 7)) - 1];
  const m2 = MONTHS_ID_SHORT[Number(endIso.slice(5, 7)) - 1];
  if (startIso === endIso) return `${d1} ${m1}`;
  if (m1 === m2) return `${d1}-${d2} ${m1}`;
  return `${d1} ${m1}-${d2} ${m2}`;
}

export interface ScheduleHorizonRange {
  startYear: number;
  endYear: number;
  years: number[];
  startIso: string;
  endIso: string;
}

const ISO_YEAR_RE = /^(\d{4})-\d{2}-\d{2}$/;

/**
 * Menghitung rentang tahun horizon linimasa Gantt Chart secara dinamis terhadap `todayIso` dan data item:
 * - `startYear = Math.min(currentYear, earliestItemYear ?? currentYear)` agar histori tahun lampau tetap
 *   tampil saat tombol "Promo/Event yang telah berlalu" dibuka, sementara default tahun aktif mulai `currentYear`.
 * - `endYear = Math.max(currentYear + 10, latestItemYear ?? currentYear + 10)` agar horizon selalu 10+ tahun
 *   tanpa batas keras 2026..2036.
 */
export function computeScheduleHorizonYears(
  todayIso: string,
  items?: ReadonlyArray<Pick<MarketingScheduleItem, "startDate" | "endDate">>,
): ScheduleHorizonRange {
  const parsedToday = ISO_YEAR_RE.exec(todayIso);
  const currentYear = parsedToday ? Number(parsedToday[1]) : new Date().getUTCFullYear();

  let earliestItemYear: number | null = null;
  let latestItemYear: number | null = null;

  if (items) {
    for (const item of items) {
      for (const raw of [item.startDate, item.endDate]) {
        const m = ISO_YEAR_RE.exec(raw);
        if (!m) continue;
        const y = Number(m[1]);
        if (y < 2000 || y > 2150) continue;
        if (earliestItemYear === null || y < earliestItemYear) earliestItemYear = y;
        if (latestItemYear === null || y > latestItemYear) latestItemYear = y;
      }
    }
  }

  const startYear = Math.min(currentYear, earliestItemYear ?? currentYear);
  const endYear = Math.max(currentYear + 10, latestItemYear ?? currentYear + 10);
  const years = Array.from({ length: endYear - startYear + 1 }, (_, idx) => startYear + idx);

  return {
    startYear,
    endYear,
    years,
    startIso: `${startYear}-01-01`,
    endIso: `${endYear}-12-31`,
  };
}

/**
 * State buka/lipat kolom bawaan saat halaman pertama dibuka:
 * - Membuka tahun berjalan & tahun berikutnya (`todayYear`, `todayYear + 1`), sisanya ringkas per tahun.
 * - Membuka kuartal berjalan & kuartal berikutnya menjadi daftar pekan.
 * - Membuka seluruh pekan pada rentang 1 pekan sebelum s.d. 2 pekan sesudah `todayIso` menjadi kolom harian (`34px/hari`).
 */
export function createDefaultColumnExpansion(
  todayIso: string,
  startYear?: number,
  endYear?: number,
): ColumnExpansionState {
  const rawTodayYear = Number(todayIso.slice(0, 4));
  const fallbackYear = Number.isFinite(rawTodayYear) && rawTodayYear >= 2000 ? rawTodayYear : new Date().getUTCFullYear();
  const resolvedStart = startYear ?? fallbackYear;
  const resolvedEnd = endYear ?? resolvedStart + 10;
  const safeStart = Math.min(resolvedStart, resolvedEnd);
  const safeEnd = Math.max(resolvedStart, resolvedEnd);
  const rangeStart = `${safeStart}-01-01`;
  const rangeEnd = `${safeEnd}-12-31`;

  const clampedTodayYear = Math.min(safeEnd, Math.max(safeStart, fallbackYear));
  const anchorIso = todayIso < rangeStart ? rangeStart : todayIso > rangeEnd ? rangeEnd : todayIso;

  const expandedYears = new Set<number>([clampedTodayYear]);
  if (clampedTodayYear + 1 <= safeEnd) expandedYears.add(clampedTodayYear + 1);

  const curQ = quarterNumberForIso(anchorIso);
  const curQKey = `${clampedTodayYear}-Q${curQ}`;
  const expandedQuarters = new Set<string>([curQKey]);

  const nextQYear = curQ === 4 ? clampedTodayYear + 1 : clampedTodayYear;
  const nextQNum = (curQ === 4 ? 1 : curQ + 1) as 1 | 2 | 3 | 4;
  if (nextQYear <= safeEnd) {
    expandedYears.add(nextQYear);
    expandedQuarters.add(`${nextQYear}-Q${nextQNum}`);
  }

  const expandedWeeks = new Set<string>();
  const winStartRaw = addIsoDays(anchorIso, -7);
  const winEndRaw = addIsoDays(anchorIso, 14);
  const winStart = winStartRaw < rangeStart ? rangeStart : winStartRaw;
  const winEnd = winEndRaw > rangeEnd ? rangeEnd : winEndRaw;

  for (let d = winStart; d <= winEnd; d = addIsoDays(d, 1)) {
    const yr = Number(d.slice(0, 4));
    if (yr < safeStart || yr > safeEnd) continue;
    expandedYears.add(yr);
    expandedQuarters.add(quarterKeyForIso(d));
    expandedWeeks.add(weekKeyForIso(d));
  }

  return { expandedYears, expandedQuarters, expandedWeeks };
}

export function expandAllYears(startYear: number, endYear: number): ColumnExpansionState {
  const safeStart = Math.min(startYear, endYear);
  const safeEnd = Math.max(startYear, endYear);
  const expandedYears = new Set<number>();
  for (let y = safeStart; y <= safeEnd; y++) expandedYears.add(y);
  return {
    expandedYears,
    expandedQuarters: new Set<string>(),
    expandedWeeks: new Set<string>(),
  };
}

export function collapseAllYears(): ColumnExpansionState {
  return {
    expandedYears: new Set<number>(),
    expandedQuarters: new Set<string>(),
    expandedWeeks: new Set<string>(),
  };
}

export function expandQuarterWeeks(
  year: number,
  startYear?: number,
  endYear?: number,
): ColumnExpansionState {
  const resolvedStart = startYear ?? year;
  const resolvedEnd = endYear ?? resolvedStart + 10;
  const safeStart = Math.min(resolvedStart, resolvedEnd);
  const safeEnd = Math.max(resolvedStart, resolvedEnd);
  const targetYear = Math.min(safeEnd, Math.max(safeStart, year));
  return {
    expandedYears: new Set<number>([targetYear]),
    expandedQuarters: new Set<string>([
      `${targetYear}-Q1`,
      `${targetYear}-Q2`,
      `${targetYear}-Q3`,
      `${targetYear}-Q4`,
    ]),
    expandedWeeks: new Set<string>(),
  };
}

/**
 * Memastikan tahun, kuartal, dan pekan yang memuat `iso` dalam keadaan terbuka (tanpa menutup cabang lain)
 * agar tombol "Hari Ini" atau klik momen kalender tahun jauh langsung menampilkan kolom harian tanggal target.
 */
export function expandDateIntoView(
  iso: string,
  expansion: ColumnExpansionState,
  startYear?: number,
  endYear?: number,
): ColumnExpansionState {
  const year = Number(iso.slice(0, 4));
  const resolvedStart = startYear ?? (Number.isFinite(year) && year >= 2000 ? year : new Date().getUTCFullYear());
  const resolvedEnd = endYear ?? resolvedStart + 10;
  const safeStart = Math.min(resolvedStart, resolvedEnd);
  const safeEnd = Math.max(resolvedStart, resolvedEnd);
  if (!Number.isFinite(year) || year < safeStart || year > safeEnd) {
    return expansion;
  }
  const qKey = quarterKeyForIso(iso);
  const wKey = weekKeyForIso(iso);
  if (
    expansion.expandedYears.has(year) &&
    expansion.expandedQuarters.has(qKey) &&
    expansion.expandedWeeks.has(wKey)
  ) {
    return expansion;
  }
  const expandedYears = new Set<number>(expansion.expandedYears);
  const expandedQuarters = new Set<string>(expansion.expandedQuarters);
  const expandedWeeks = new Set<string>(expansion.expandedWeeks);
  expandedYears.add(year);
  expandedQuarters.add(qKey);
  expandedWeeks.add(wKey);
  return { expandedYears, expandedQuarters, expandedWeeks };
}

export function toggleExpandedYear(year: number, expansion: ColumnExpansionState): ColumnExpansionState {
  const expandedYears = new Set<number>(expansion.expandedYears);
  if (expandedYears.has(year)) expandedYears.delete(year);
  else expandedYears.add(year);
  return {
    expandedYears,
    expandedQuarters: new Set<string>(expansion.expandedQuarters),
    expandedWeeks: new Set<string>(expansion.expandedWeeks),
  };
}

export function toggleExpandedQuarter(quarterKey: string, expansion: ColumnExpansionState): ColumnExpansionState {
  const expandedYears = new Set<number>(expansion.expandedYears);
  const expandedQuarters = new Set<string>(expansion.expandedQuarters);
  const year = Number(quarterKey.slice(0, 4));
  if (expandedQuarters.has(quarterKey)) {
    expandedQuarters.delete(quarterKey);
  } else {
    if (Number.isFinite(year)) expandedYears.add(year);
    expandedQuarters.add(quarterKey);
  }
  return {
    expandedYears,
    expandedQuarters,
    expandedWeeks: new Set<string>(expansion.expandedWeeks),
  };
}

export function toggleExpandedWeek(weekKey: string, expansion: ColumnExpansionState): ColumnExpansionState {
  const expandedYears = new Set<number>(expansion.expandedYears);
  const expandedQuarters = new Set<string>(expansion.expandedQuarters);
  const expandedWeeks = new Set<string>(expansion.expandedWeeks);
  const [quarterKey] = weekKey.split(":");
  const year = Number((quarterKey ?? "").slice(0, 4));
  if (expandedWeeks.has(weekKey)) {
    expandedWeeks.delete(weekKey);
  } else {
    if (Number.isFinite(year)) expandedYears.add(year);
    if (quarterKey) expandedQuarters.add(quarterKey);
    expandedWeeks.add(weekKey);
  }
  return { expandedYears, expandedQuarters, expandedWeeks };
}

/**
 * Membangun skala waktu 4-tingkat sinkron (`Tahun -> Quarter -> Minggu -> Hari`) untuk `[startYear..endYear]`.
 * Seluruh 4 baris header dan `leafColumns` kontigu 100% secara kalender dan piksel tanpa celah 1 piksel pun.
 */
export function buildHierarchicalTimeline(
  startYear: number,
  endYear: number,
  expansion: ColumnExpansionState,
): HierarchicalTimelineScale {
  const safeStart = Math.min(startYear, endYear);
  const safeEnd = Math.max(startYear, endYear);

  const yearHeaders: HierarchicalHeaderCell[] = [];
  const quarterHeaders: HierarchicalHeaderCell[] = [];
  const weekHeaders: HierarchicalHeaderCell[] = [];
  const leafColumns: HierarchicalLeafColumn[] = [];

  let cursorX = 0;

  for (let year = safeStart; year <= safeEnd; year++) {
    const yStart = `${year}-01-01`;
    const yEnd = `${year}-12-31`;
    const yLeft = cursorX;
    const isYearExpanded = expansion.expandedYears.has(year);

    if (!isYearExpanded) {
      const width = HIERARCHICAL_YEAR_COLLAPSED_PX;
      const totalDays = inclusiveDurationDays(yStart, yEnd);
      const weeksApprox = Math.round(totalDays / 7);

      yearHeaders.push({
        key: `y:${year}`,
        label: String(year),
        subLabel: "Ringkas",
        startIso: yStart,
        endIso: yEnd,
        leftPx: yLeft,
        widthPx: width,
        isExpanded: false,
        isExpandable: true,
        level: "year",
        toggleKey: String(year),
        toggleLevel: "year",
      });

      quarterHeaders.push({
        key: `ph:q:${year}`,
        label: "4 Kuartal",
        subLabel: String(year),
        startIso: yStart,
        endIso: yEnd,
        leftPx: yLeft,
        widthPx: width,
        isExpanded: false,
        isExpandable: true,
        level: "quarter",
        toggleKey: String(year),
        toggleLevel: "year",
      });

      weekHeaders.push({
        key: `ph:w:${year}`,
        label: `${weeksApprox} Pekan`,
        subLabel: String(year),
        startIso: yStart,
        endIso: yEnd,
        leftPx: yLeft,
        widthPx: width,
        isExpanded: false,
        isExpandable: true,
        level: "week",
        toggleKey: String(year),
        toggleLevel: "year",
      });

      leafColumns.push({
        key: `leaf:y:${year}`,
        granularity: "year",
        leftPx: yLeft,
        widthPx: width,
        startIso: yStart,
        endIso: yEnd,
        totalDays,
        label: String(year),
        subLabel: "1 Tahun",
        isWeekend: false,
        year,
        quarterKey: `${year}-Q1`,
        weekKey: null,
      });

      cursorX += width;
      continue;
    }

    for (const qDef of QUARTER_DEFS) {
      const qBounds = quarterBounds(year, qDef.q);
      const qKey = qBounds.quarterKey;
      const qLeft = cursorX;
      const isQuarterExpanded = expansion.expandedQuarters.has(qKey);
      const weeks = splitQuarterIntoClampedWeeks(qBounds.startIso, qBounds.endIso);

      if (!isQuarterExpanded) {
        const width = HIERARCHICAL_QUARTER_COLLAPSED_PX;
        const totalDays = inclusiveDurationDays(qBounds.startIso, qBounds.endIso);

        quarterHeaders.push({
          key: `q:${qKey}`,
          label: `Q${qDef.q}`,
          subLabel: qBounds.subLabel,
          startIso: qBounds.startIso,
          endIso: qBounds.endIso,
          leftPx: qLeft,
          widthPx: width,
          isExpanded: false,
          isExpandable: true,
          level: "quarter",
          toggleKey: qKey,
          toggleLevel: "quarter",
        });

        weekHeaders.push({
          key: `ph:w:${qKey}`,
          label: `${weeks.length} Pekan`,
          subLabel: `Q${qDef.q} ${year}`,
          startIso: qBounds.startIso,
          endIso: qBounds.endIso,
          leftPx: qLeft,
          widthPx: width,
          isExpanded: false,
          isExpandable: true,
          level: "week",
          toggleKey: qKey,
          toggleLevel: "quarter",
        });

        leafColumns.push({
          key: `leaf:q:${qKey}`,
          granularity: "quarter",
          leftPx: qLeft,
          widthPx: width,
          startIso: qBounds.startIso,
          endIso: qBounds.endIso,
          totalDays,
          label: `Q${qDef.q}`,
          subLabel: qBounds.subLabel,
          isWeekend: false,
          year,
          quarterKey: qKey,
          weekKey: null,
        });

        cursorX += width;
        continue;
      }

      for (const wk of weeks) {
        const wKey = `${qKey}:${wk.startIso}`;
        const wLeft = cursorX;
        const wLabel = formatWeekLabel(wk.startIso, wk.endIso);
        const isWeekExpanded = expansion.expandedWeeks.has(wKey);

        if (!isWeekExpanded) {
          const width = HIERARCHICAL_WEEK_COLLAPSED_PX;
          weekHeaders.push({
            key: `w:${wKey}`,
            label: wLabel,
            subLabel: `${wk.days} hari`,
            startIso: wk.startIso,
            endIso: wk.endIso,
            leftPx: wLeft,
            widthPx: width,
            isExpanded: false,
            isExpandable: true,
            level: "week",
            toggleKey: wKey,
            toggleLevel: "week",
          });

          leafColumns.push({
            key: `leaf:w:${wKey}`,
            granularity: "week",
            leftPx: wLeft,
            widthPx: width,
            startIso: wk.startIso,
            endIso: wk.endIso,
            totalDays: wk.days,
            label: wLabel,
            subLabel: `${wk.days} hr`,
            isWeekend: false,
            year,
            quarterKey: qKey,
            weekKey: wKey,
          });

          cursorX += width;
        } else {
          for (let dIdx = 0; dIdx < wk.days; dIdx++) {
            const dIso = addIsoDays(wk.startIso, dIdx);
            const dow = new Date(`${dIso}T00:00:00Z`).getUTCDay();
            const dLeft = cursorX;
            leafColumns.push({
              key: `leaf:d:${dIso}`,
              granularity: "day",
              leftPx: dLeft,
              widthPx: HIERARCHICAL_DAY_PX,
              startIso: dIso,
              endIso: dIso,
              totalDays: 1,
              label: DAY_LETTERS_ID[dow],
              subLabel: String(Number(dIso.slice(8, 10))),
              isWeekend: dow === 0 || dow === 6,
              year,
              quarterKey: qKey,
              weekKey: wKey,
            });
            cursorX += HIERARCHICAL_DAY_PX;
          }

          weekHeaders.push({
            key: `w:${wKey}`,
            label: wLabel,
            subLabel: `${wk.days} hari`,
            startIso: wk.startIso,
            endIso: wk.endIso,
            leftPx: wLeft,
            widthPx: cursorX - wLeft,
            isExpanded: true,
            isExpandable: true,
            level: "week",
            toggleKey: wKey,
            toggleLevel: "week",
          });
        }
      }

      quarterHeaders.push({
        key: `q:${qKey}`,
        label: `Q${qDef.q}`,
        subLabel: qBounds.subLabel,
        startIso: qBounds.startIso,
        endIso: qBounds.endIso,
        leftPx: qLeft,
        widthPx: cursorX - qLeft,
        isExpanded: true,
        isExpandable: true,
        level: "quarter",
        toggleKey: qKey,
        toggleLevel: "quarter",
      });
    }

    yearHeaders.push({
      key: `y:${year}`,
      label: String(year),
      subLabel: "4 Kuartal",
      startIso: yStart,
      endIso: yEnd,
      leftPx: yLeft,
      widthPx: cursorX - yLeft,
      isExpanded: true,
      isExpandable: true,
      level: "year",
      toggleKey: String(year),
      toggleLevel: "year",
    });
  }

  return {
    startYear: safeStart,
    endYear: safeEnd,
    rangeStart: `${safeStart}-01-01`,
    rangeEnd: `${safeEnd}-12-31`,
    totalWidthPx: cursorX,
    yearHeaders,
    quarterHeaders,
    weekHeaders,
    leafColumns,
  };
}

function findLeafColumnForIso(
  iso: string,
  leafColumns: readonly HierarchicalLeafColumn[],
): HierarchicalLeafColumn | null {
  let lo = 0;
  let hi = leafColumns.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const leaf = leafColumns[mid];
    if (iso < leaf.startIso) {
      hi = mid - 1;
    } else if (iso > leaf.endIso) {
      lo = mid + 1;
    } else {
      return leaf;
    }
  }
  return null;
}

function interpolateLeafX(
  iso: string,
  leaf: HierarchicalLeafColumn,
  anchor: "start" | "center" | "end",
): number {
  const dayIndex = diffIsoDays(leaf.startIso, iso);
  const offset = anchor === "start" ? dayIndex : anchor === "end" ? dayIndex + 1 : dayIndex + 0.5;
  return leaf.leftPx + (offset / leaf.totalDays) * leaf.widthPx;
}

/**
 * Menghitung posisi piksel X akurat (piecewise linear, binary search O(log N)) untuk satu tanggal pada skala hierarkis 4-tingkat.
 */
export function computeHierarchicalDateX(
  iso: string,
  scale: HierarchicalTimelineScale,
  anchor: "start" | "center" | "end" = "center",
): number | null {
  if (iso < scale.rangeStart || iso > scale.rangeEnd) return null;
  const leaf = findLeafColumnForIso(iso, scale.leafColumns);
  if (!leaf) return null;
  return Math.round(interpolateLeafX(iso, leaf, anchor));
}

/**
 * Menghitung geometri batang Gantt (piecewise linear) yang sejajar piksel baik saat melewati
 * tahun terlipat, kuartal terlipat, pekan terlipat, maupun kolom harian terbuka.
 */
export function computeHierarchicalBarGeometry(
  startIso: string,
  endIso: string,
  scale: HierarchicalTimelineScale,
): BarGeometry {
  if (endIso < scale.rangeStart || startIso > scale.rangeEnd) {
    return { visible: false, leftPx: 0, widthPx: 0, clippedLeft: false, clippedRight: false };
  }
  const clippedLeft = startIso < scale.rangeStart;
  const clippedRight = endIso > scale.rangeEnd;
  const drawStart = clippedLeft ? scale.rangeStart : startIso;
  const drawEnd = clippedRight ? scale.rangeEnd : endIso;

  const startLeaf = findLeafColumnForIso(drawStart, scale.leafColumns);
  const endLeaf = findLeafColumnForIso(drawEnd, scale.leafColumns);
  if (!startLeaf || !endLeaf) {
    return { visible: false, leftPx: 0, widthPx: 0, clippedLeft: false, clippedRight: false };
  }

  let leftPx = Math.round(interpolateLeafX(drawStart, startLeaf, "start"));
  const rightPx = Math.round(interpolateLeafX(drawEnd, endLeaf, "end"));
  const widthPx = Math.max(8, rightPx - leftPx);

  if (leftPx + widthPx > scale.totalWidthPx) {
    leftPx = Math.max(0, scale.totalWidthPx - widthPx);
  }

  return { visible: true, leftPx, widthPx, clippedLeft, clippedRight };
}
