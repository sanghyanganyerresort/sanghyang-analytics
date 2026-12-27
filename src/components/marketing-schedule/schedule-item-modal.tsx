"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  Database,
  ExternalLink,
  EyeOff,
  GitBranch,
  Link2,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { formatDateID, formatDateTimeWIB, rangeText } from "@/lib/format-date";
import { inclusiveDurationDays } from "@/lib/marketing-schedule/gantt-tree";
import {
  CAMPAIGN_CATEGORY_INFO,
  campaignCategoriesForKind,
  campaignCategoryLabel,
  classifyCampaignCategory,
  isCampaignCategory,
  isSafePublicHttpUrl,
  resolveCampaignGroupKind,
  SCHEDULE_CHANNEL_SUGGESTIONS,
  SCHEDULE_ITEM_KINDS,
  SCHEDULE_ITEM_KIND_LABELS,
  SCHEDULE_OUTLETS,
  SCHEDULE_OUTLET_MAP,
  SCHEDULE_STATUSES,
  SCHEDULE_STATUS_LABELS,
  type AdoptSocialParentInput,
  type CampaignCategoryKey,
  type CreateScheduleItemInput,
  type MarketingScheduleItem,
  type ScheduleItemKind,
  type ScheduleOutletKey,
  type ScheduleStatus,
  type ScheduleVhpTarget,
  type UpdateScheduleItemInput,
  type VhpCampaignCatalog,
} from "@/lib/marketing-schedule/types";
import {
  suggestVhpTargetsForScheduleItem,
  toScheduleVhpTarget,
} from "@/lib/marketing-schedule/vhp-catalog-core";
import { cn } from "@/lib/utils";
import { VhpTargetBadges, VhpTargetPicker } from "./vhp-target-picker";

export interface SchedulePrefill {
  title?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  outletKey?: ScheduleOutletKey;
  itemKind?: ScheduleItemKind;
  campaignCategory?: CampaignCategoryKey | "";
  channel?: string;
  vhpTargets?: ScheduleVhpTarget[];
}

export type ScheduleModalState =
  | { mode: "closed" }
  | {
      mode: "create";
      parentItem?: MarketingScheduleItem | null;
      prefill?: SchedulePrefill;
    }
  | {
      mode: "detail";
      item: MarketingScheduleItem;
    };

export interface ScheduleItemModalProps {
  modalState: ScheduleModalState;
  allItems: readonly MarketingScheduleItem[];
  canEdit: boolean;
  defaultOutletKey: ScheduleOutletKey;
  currentDisplayName: string;
  todayIso: string;
  reloading?: boolean;
  vhpCatalog?: VhpCampaignCatalog | null;
  vhpCatalogLoading?: boolean;
  vhpCatalogError?: string | null;
  onReloadVhpCatalog?: () => Promise<void> | void;
  onClose: () => void;
  onSaved: (message: string) => Promise<void> | void;
  onAdoptedForEdit: (
    savedItem: MarketingScheduleItem,
    message: string,
  ) => Promise<void> | void;
  onStartAddChild: (parent: MarketingScheduleItem) => void;
  onReloadRequested: () => Promise<boolean>;
}

const MAX_CHANNEL_LENGTH = 160;

function isSafeHttpUrl(url: string | null | undefined): url is string {
  return Boolean(url && isSafePublicHttpUrl(url.trim()));
}

function defaultCategoryForKind(kind: ScheduleItemKind): CampaignCategoryKey {
  return resolveCampaignGroupKind(kind) === "event" ? "acara_live_music" : "harga_spesial";
}

function resolveItemCampaignCategory(item: MarketingScheduleItem): CampaignCategoryKey {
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

function splitChannels(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function toggleChannelValue(
  raw: string,
  token: string,
): { value: string; limitExceeded: boolean } {
  const list = splitChannels(raw);
  const idx = list.findIndex((c) => c.toLowerCase() === token.toLowerCase());
  if (idx >= 0) {
    list.splice(idx, 1);
    return { value: list.join(", "), limitExceeded: false };
  }
  list.push(token);
  const next = list.join(", ");
  if (next.length > MAX_CHANNEL_LENGTH) {
    return { value: raw, limitExceeded: true };
  }
  return { value: next, limitExceeded: false };
}

/** Mengumpulkan seluruh ID keturunan (anak, cucu, dst.) untuk mencegah siklus pada pemilih induk. */
function collectDescendantIds(rootId: string, allItems: readonly MarketingScheduleItem[]): Set<string> {
  const byParent = new Map<string, string[]>();
  for (const it of allItems) {
    if (!it.parentId) continue;
    const list = byParent.get(it.parentId) ?? [];
    list.push(it.id);
    byParent.set(it.parentId, list);
  }
  const visited = new Set<string>([rootId]);
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const childId of byParent.get(cur) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        stack.push(childId);
      }
    }
  }
  return visited;
}

/** Mengumpulkan seluruh ID item yang secara langsung atau transitif bergantung pada `rootId` untuk mencegah siklus predecessor. */
function collectDependentIds(rootId: string, allItems: readonly MarketingScheduleItem[]): Set<string> {
  const byPredecessor = new Map<string, string[]>();
  for (const it of allItems) {
    if (!it.dependsOnId) continue;
    const list = byPredecessor.get(it.dependsOnId) ?? [];
    list.push(it.id);
    byPredecessor.set(it.dependsOnId, list);
  }
  const visited = new Set<string>([rootId]);
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const depId of byPredecessor.get(cur) ?? []) {
      if (!visited.has(depId)) {
        visited.add(depId);
        stack.push(depId);
      }
    }
  }
  return visited;
}

const MAX_HIERARCHY_LEVELS = 4;

/** Menghitung kedalaman 0-indexed sebuah item (0 = tingkat 1 / akar) dengan proteksi siklus. */
function computeNodeDepth(id: string, byId: ReadonlyMap<string, MarketingScheduleItem>): number {
  let depth = 0;
  const seen = new Set<string>([id]);
  let cur = byId.get(id)?.parentId ?? null;
  while (cur && !seen.has(cur) && depth < 12) {
    seen.add(cur);
    depth += 1;
    cur = byId.get(cur)?.parentId ?? null;
  }
  return depth;
}

/** Menghitung tinggi sub-pohon keturunan di bawah item (0 bila tidak punya anak). */
function computeSubtreeHeight(rootId: string, allItems: readonly MarketingScheduleItem[]): number {
  const byParent = new Map<string, string[]>();
  for (const it of allItems) {
    if (!it.parentId) continue;
    const list = byParent.get(it.parentId) ?? [];
    list.push(it.id);
    byParent.set(it.parentId, list);
  }
  const seen = new Set<string>([rootId]);
  const walk = (id: string, guard: number): number => {
    if (guard >= 12) return 0;
    let best = 0;
    for (const childId of byParent.get(id) ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      const h = 1 + walk(childId, guard + 1);
      if (h > best) best = h;
    }
    return best;
  };
  return walk(rootId, 0);
}

function buildAdoptParentPayload(
  parent: MarketingScheduleItem,
  vhpTargetsOverride?: ScheduleVhpTarget[],
): AdoptSocialParentInput {
  const adoptKind: AdoptSocialParentInput["itemKind"] =
    parent.itemKind === "program" || parent.itemKind === "event" ? parent.itemKind : "promo";
  const resolvedCategory = classifyCampaignCategory({
    itemKind: adoptKind,
    campaignCategory: parent.campaignCategory,
    title: parent.title,
    description: parent.description,
    channel: parent.channel,
    outletKey: parent.outletKey,
    sourcePlatform: parent.sourcePlatform,
  });
  return {
    sourceRef: (parent.sourceRef && parent.sourceRef.trim().length > 0 ? parent.sourceRef : parent.id).slice(0, 240),
    outletKey: parent.outletKey,
    itemKind: adoptKind,
    campaignCategory: resolvedCategory,
    vhpTargets: vhpTargetsOverride ?? (parent.vhpTargets ? [...parent.vhpTargets] : []),
    title: parent.title.slice(0, 200),
    description: parent.description.slice(0, 4000),
    startDate: parent.startDate,
    endDate: parent.endDate >= parent.startDate ? parent.endDate : parent.startDate,
    status: parent.status,
    channel: parent.channel.slice(0, 160),
    sourcePlatform: parent.sourcePlatform,
    sourceUrl: isSafeHttpUrl(parent.sourceUrl) ? parent.sourceUrl.trim() : null,
  };
}

function statusPillClass(status: ScheduleStatus): string {
  switch (status) {
    case "active":
      return "bg-emerald-50 text-emerald-800 border border-emerald-200";
    case "in_progress":
      return "bg-amber-50 text-amber-900 border border-amber-200";
    case "completed":
      return "bg-teal-50 text-teal-900 border border-teal-200";
    case "on_hold":
      return "bg-cream-200 text-navy-700 border border-cream-300";
    case "cancelled":
      return "bg-ember-50 text-ember-700 border border-ember-400/40";
    default:
      return "bg-cream-100 text-navy-800 border border-cream-300";
  }
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function ScheduleItemModal(props: ScheduleItemModalProps) {
  const isOpen = props.modalState.mode !== "closed";
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Gunakan layoutEffect agar elemen pemicu tertangkap sebelum efek fokus dialog anak dijalankan.
  useIsomorphicLayoutEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      const triggerEl = previousFocusRef.current;
      previousFocusRef.current = null;
      if (triggerEl && triggerEl.isConnected) {
        triggerEl.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  if (props.modalState.mode === "closed") return null;

  const modalKey =
    props.modalState.mode === "detail"
      ? `detail:${props.modalState.item.id}:v${props.modalState.item.version}:${props.modalState.item.isVirtualSocial ? "v" : "db"}`
      : `create:${props.modalState.parentItem?.id ?? "root"}:${props.modalState.prefill?.outletKey ?? ""}:${props.modalState.prefill?.itemKind ?? ""}:${props.modalState.prefill?.campaignCategory ?? ""}:${props.modalState.prefill?.title ?? ""}:${props.modalState.prefill?.startDate ?? ""}`;

  return <ScheduleItemModalInner key={modalKey} {...props} activeState={props.modalState} />;
}

type ActiveModalState = Exclude<ScheduleModalState, { mode: "closed" }>;

function ScheduleItemModalInner({
  activeState,
  allItems,
  canEdit,
  defaultOutletKey,
  currentDisplayName,
  todayIso,
  reloading = false,
  vhpCatalog = null,
  vhpCatalogLoading = false,
  vhpCatalogError = null,
  onReloadVhpCatalog,
  onClose,
  onSaved,
  onAdoptedForEdit,
  onStartAddChild,
  onReloadRequested,
}: ScheduleItemModalProps & { activeState: ActiveModalState }) {
  const isDetail = activeState.mode === "detail";
  const detailItem = isDetail ? activeState.item : null;
  const isVirtualSocial = Boolean(detailItem?.isVirtualSocial);
  const isPersistedSocialSync = Boolean(
    detailItem && !detailItem.isVirtualSocial && detailItem.sourceType === "social_sync",
  );
  const isReadOnlyView = isDetail && (!canEdit || isVirtualSocial);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const initialParent = activeState.mode === "create" ? (activeState.parentItem ?? null) : null;
  const initialPrefill = activeState.mode === "create" ? activeState.prefill : undefined;

  const initialItemKind: ScheduleItemKind = detailItem
    ? detailItem.itemKind
    : initialPrefill?.itemKind
      ? initialPrefill.itemKind
      : initialParent
        ? "task"
        : "promo";

  const itemById = useMemo(() => {
    const map = new Map<string, MarketingScheduleItem>();
    for (const it of allItems) map.set(it.id, it);
    return map;
  }, [allItems]);

  const resolveRootCampaignItem = (start: MarketingScheduleItem | null | undefined): MarketingScheduleItem | null => {
    if (!start) return null;
    let cur: MarketingScheduleItem = start;
    const seen = new Set<string>([cur.id]);
    while (cur.parentId && !seen.has(cur.parentId)) {
      const parent = itemById.get(cur.parentId);
      if (!parent) break;
      seen.add(parent.id);
      cur = parent;
    }
    return cur;
  };

  const initialRootParent = resolveRootCampaignItem(initialParent);
  const initialEffectiveGroupKind =
    (initialItemKind === "task" || initialItemKind === "milestone") && initialRootParent
      ? resolveCampaignGroupKind(initialRootParent.itemKind)
      : detailItem && (detailItem.itemKind === "task" || detailItem.itemKind === "milestone") && detailItem.parentId
        ? resolveCampaignGroupKind(resolveRootCampaignItem(detailItem)?.itemKind ?? detailItem.itemKind)
        : resolveCampaignGroupKind(initialItemKind);

  const [title, setTitle] = useState(() =>
    detailItem ? detailItem.title : (initialPrefill?.title ?? ""),
  );
  const [itemKind, setItemKind] = useState<ScheduleItemKind>(initialItemKind);
  const [campaignCategory, setCampaignCategory] = useState<CampaignCategoryKey>(() => {
    if (detailItem) {
      if (isCampaignCategory(detailItem.campaignCategory)) return detailItem.campaignCategory;
      const rootOfDetail = resolveRootCampaignItem(detailItem);
      if (rootOfDetail && rootOfDetail.id !== detailItem.id) {
        return resolveItemCampaignCategory(rootOfDetail);
      }
      return resolveItemCampaignCategory(detailItem);
    }
    const prefillCat = initialPrefill?.campaignCategory;
    if (
      prefillCat &&
      isCampaignCategory(prefillCat) &&
      CAMPAIGN_CATEGORY_INFO[prefillCat].kind === initialEffectiveGroupKind
    ) {
      return prefillCat;
    }
    if (initialRootParent) {
      const parentCat = resolveItemCampaignCategory(initialRootParent);
      if (CAMPAIGN_CATEGORY_INFO[parentCat].kind === initialEffectiveGroupKind) {
        return parentCat;
      }
    }
    return initialEffectiveGroupKind === "event" ? "acara_live_music" : defaultCategoryForKind(initialItemKind);
  });
  const [outletKey, setOutletKey] = useState<ScheduleOutletKey>(() => {
    if (detailItem) return detailItem.outletKey;
    if (initialParent) return initialParent.outletKey;
    return initialPrefill?.outletKey ?? defaultOutletKey;
  });
  const [startDate, setStartDate] = useState(() => {
    if (detailItem) return detailItem.startDate;
    if (initialPrefill?.startDate) return initialPrefill.startDate;
    if (initialParent) return initialParent.startDate;
    return todayIso;
  });
  const [endDate, setEndDate] = useState(() => {
    if (detailItem) return detailItem.endDate;
    if (initialPrefill?.endDate) return initialPrefill.endDate;
    if (initialParent) return initialParent.endDate;
    return todayIso;
  });
  const [status, setStatus] = useState<ScheduleStatus>(() =>
    detailItem ? detailItem.status : "planned",
  );
  const [progressPct, setProgressPct] = useState<number>(() =>
    detailItem ? detailItem.progressPct : 0,
  );
  const [vhpTargets, setVhpTargets] = useState<ScheduleVhpTarget[]>(() => {
    if (detailItem?.vhpTargets && detailItem.vhpTargets.length > 0) {
      return [...detailItem.vhpTargets];
    }
    if (initialPrefill?.vhpTargets && initialPrefill.vhpTargets.length > 0) {
      return [...initialPrefill.vhpTargets];
    }
    return [];
  });
  const [parentId, setParentId] = useState<string>(() => {
    if (detailItem) return detailItem.parentId ?? "";
    if (initialParent) return initialParent.id;
    return "";
  });
  const [adoptingVirtualParent, setAdoptingVirtualParent] = useState<MarketingScheduleItem | null>(
    () => (initialParent?.isVirtualSocial ? initialParent : null),
  );
  const [dependsOnId, setDependsOnId] = useState<string>(() =>
    detailItem ? (detailItem.dependsOnId ?? "") : "",
  );
  const [picName, setPicName] = useState<string>(() =>
    detailItem ? detailItem.picName : currentDisplayName,
  );
  const [channel, setChannel] = useState<string>(() =>
    detailItem ? detailItem.channel : (initialPrefill?.channel ?? ""),
  );
  const [sourceUrl, setSourceUrl] = useState<string>(() =>
    detailItem ? (detailItem.sourceUrl ?? "") : "",
  );
  const [description, setDescription] = useState<string>(() =>
    detailItem ? detailItem.description : (initialPrefill?.description ?? ""),
  );

  const [submitting, setSubmitting] = useState(false);
  const [adoptingDirect, setAdoptingDirect] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reloadingConflict, setReloadingConflict] = useState(false);
  const [channelLimitNote, setChannelLimitNote] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);

  const isReloading = reloading || reloadingConflict;
  const busy = submitting || adoptingDirect || deleting || isReloading;

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      // Jika kalender DateInputID sedang terbuka (terhitung sebagai dialog kedua), biarkan kalender menutup lebih dulu.
      const openDialogs = document.querySelectorAll('[role="dialog"]').length;
      if (openDialogs > 1) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const forbiddenParentIds = useMemo(() => {
    if (!detailItem) return new Set<string>();
    return collectDescendantIds(detailItem.id, allItems);
  }, [detailItem, allItems]);

  const descendantCount = useMemo(() => {
    if (!detailItem) return 0;
    return Math.max(0, forbiddenParentIds.size - 1);
  }, [detailItem, forbiddenParentIds]);

  const currentDetailDepth = useMemo(
    () => (detailItem ? computeNodeDepth(detailItem.id, itemById) : 0),
    [detailItem, itemById],
  );

  const currentSubtreeHeight = useMemo(
    () => (detailItem ? computeSubtreeHeight(detailItem.id, allItems) : 0),
    [detailItem, allItems],
  );

  const parentCandidates = useMemo(
    () =>
      allItems
        .filter((it) => {
          if (forbiddenParentIds.has(it.id)) return false;
          // Batas kedalaman hierarki basis data maksimal 4 tingkat (induk + item ini + tinggi sub-pohon <= 4).
          const candidateLevel = computeNodeDepth(it.id, itemById) + 1;
          return candidateLevel + 1 + currentSubtreeHeight <= MAX_HIERARCHY_LEVELS;
        })
        .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title, "id")),
    [allItems, forbiddenParentIds, itemById, currentSubtreeHeight],
  );

  const forbiddenPredecessorIds = useMemo(() => {
    if (!detailItem) return new Set<string>();
    return collectDependentIds(detailItem.id, allItems);
  }, [detailItem, allItems]);

  const activeParentSelectionId = adoptingVirtualParent?.id ?? parentId;

  const predecessorCandidates = useMemo(
    () =>
      allItems
        .filter((it) => !forbiddenPredecessorIds.has(it.id) && it.id !== activeParentSelectionId)
        .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title, "id")),
    [allItems, forbiddenPredecessorIds, activeParentSelectionId],
  );

  const selectedParentItem = useMemo(
    () => (parentId ? (itemById.get(parentId) ?? null) : null),
    [parentId, itemById],
  );
  const effectiveVirtualParent =
    adoptingVirtualParent ?? (selectedParentItem?.isVirtualSocial ? selectedParentItem : null);

  const selectedDependsOnItem = useMemo(
    () => (dependsOnId ? (itemById.get(dependsOnId) ?? null) : null),
    [dependsOnId, itemById],
  );
  const effectiveVirtualDependsOn = selectedDependsOnItem?.isVirtualSocial
    ? selectedDependsOnItem
    : null;

  const showVirtualAdoptionNote =
    (Boolean(selectedParentItem?.isVirtualSocial) && !adoptingVirtualParent) ||
    Boolean(effectiveVirtualDependsOn);

  const detailVhpTargets = useMemo(() => detailItem?.vhpTargets ?? [], [detailItem]);
  const suggestedDetailVhpTargets = useMemo(() => {
    if (!detailItem || detailVhpTargets.length > 0 || !vhpCatalog?.items.length) return [];
    return suggestVhpTargetsForScheduleItem(detailItem, vhpCatalog.items, 4).map(
      toScheduleVhpTarget,
    );
  }, [detailItem, detailVhpTargets.length, vhpCatalog]);

  const selectedChannels = useMemo(() => new Set(splitChannels(channel).map((c) => c.toLowerCase())), [channel]);

  const activeParentRoot = useMemo(() => {
    if (adoptingVirtualParent) return adoptingVirtualParent;
    if (!parentId) return null;
    const direct = itemById.get(parentId);
    if (!direct) return null;
    let cur = direct;
    const seen = new Set<string>([cur.id]);
    while (cur.parentId && !seen.has(cur.parentId)) {
      const next = itemById.get(cur.parentId);
      if (!next) break;
      seen.add(next.id);
      cur = next;
    }
    return cur;
  }, [adoptingVirtualParent, parentId, itemById]);

  const currentGroupKind =
    (itemKind === "task" || itemKind === "milestone") && activeParentRoot
      ? resolveCampaignGroupKind(activeParentRoot.itemKind)
      : resolveCampaignGroupKind(itemKind);
  const categoryOptions = useMemo(
    () => campaignCategoriesForKind(currentGroupKind),
    [currentGroupKind],
  );

  const resolvedDetailCategory = useMemo(() => {
    if (!detailItem) return null;
    if (isCampaignCategory(detailItem.campaignCategory)) return detailItem.campaignCategory;
    if ((detailItem.itemKind === "task" || detailItem.itemKind === "milestone") && detailItem.parentId) {
      let cur = detailItem;
      const seen = new Set<string>([cur.id]);
      while (cur.parentId && !seen.has(cur.parentId)) {
        const next = itemById.get(cur.parentId);
        if (!next) break;
        seen.add(next.id);
        cur = next;
      }
      if (cur.id !== detailItem.id) return resolveItemCampaignCategory(cur);
    }
    return resolveItemCampaignCategory(detailItem);
  }, [detailItem, itemById]);

  const computedDuration = useMemo(() => {
    if (!startDate || !endDate || endDate < startDate) return 0;
    return inclusiveDurationDays(startDate, endDate);
  }, [startDate, endDate]);

  function handleStartDateChange(nextStart: string) {
    setStartDate(nextStart);
    if (itemKind === "milestone" || (nextStart && (!endDate || endDate < nextStart))) {
      setEndDate(nextStart);
    }
  }

  function handleKindChange(nextKind: ScheduleItemKind) {
    setItemKind(nextKind);
    if (nextKind === "milestone" && startDate) {
      setEndDate(startDate);
    }
    const nextGroupKind =
      (nextKind === "task" || nextKind === "milestone") && activeParentRoot
        ? resolveCampaignGroupKind(activeParentRoot.itemKind)
        : resolveCampaignGroupKind(nextKind);
    const allowed = campaignCategoriesForKind(nextGroupKind);
    if (!allowed.includes(campaignCategory)) {
      setCampaignCategory(allowed[0]);
    }
  }

  function handleStatusChange(nextStatus: ScheduleStatus) {
    setStatus(nextStatus);
    if (nextStatus === "completed" && progressPct < 100) {
      setProgressPct(100);
    }
  }

  function handleParentChange(nextParentId: string) {
    setParentId(nextParentId);
    if (itemKind === "task" || itemKind === "milestone") {
      const nextParent = nextParentId ? (itemById.get(nextParentId) ?? null) : null;
      const nextRoot = resolveRootCampaignItem(nextParent);
      const nextGroupKind = nextRoot
        ? resolveCampaignGroupKind(nextRoot.itemKind)
        : resolveCampaignGroupKind(itemKind);
      const allowed = campaignCategoriesForKind(nextGroupKind);
      if (!allowed.includes(campaignCategory)) {
        setCampaignCategory(allowed[0]);
      }
    }
  }

  async function handleAdoptVirtualDirect() {
    if (!detailItem || !detailItem.isVirtualSocial || !canEdit || busy) return;
    setAdoptingDirect(true);
    setErrorMsg(null);
    setConflictError(null);
    try {
      const payload = buildAdoptParentPayload(
        detailItem,
        suggestedDetailVhpTargets.length > 0 ? suggestedDetailVhpTargets : undefined,
      );
      const res = await fetch("/api/marketing-schedule/adopt-social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        item?: MarketingScheduleItem;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.item) {
        setErrorMsg(body.error ?? "Gagal menyimpan promo media sosial ke Jadwal Marketing.");
        return;
      }
      await onAdoptedForEdit(
        body.item,
        `"${body.item.title}" berhasil disimpan ke Jadwal Marketing dan siap disunting.`,
      );
    } catch {
      setErrorMsg("Koneksi gagal saat menyimpan promo ke jadwal. Periksa jaringan lalu coba lagi.");
    } finally {
      setAdoptingDirect(false);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canEdit || busy) return;
    setErrorMsg(null);
    setConflictError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setErrorMsg("Judul promo, event, atau tugas wajib diisi.");
      return;
    }
    if (!startDate || !endDate) {
      setErrorMsg("Tanggal mulai dan tanggal selesai wajib diisi dalam format DD/MM/YYYY.");
      return;
    }
    if (endDate < startDate) {
      setErrorMsg("Tanggal selesai harus sama dengan atau setelah tanggal mulai.");
      return;
    }
    const effectiveParentRef = adoptingVirtualParent ? adoptingVirtualParent.id : parentId;
    if (effectiveParentRef && dependsOnId && effectiveParentRef === dependsOnId) {
      setErrorMsg("Induk / Program Utama dan Ketergantungan (Setelah Item) tidak boleh memilih item yang sama.");
      return;
    }
    if (
      effectiveVirtualParent &&
      effectiveVirtualDependsOn &&
      buildAdoptParentPayload(effectiveVirtualParent).sourceRef ===
        buildAdoptParentPayload(effectiveVirtualDependsOn).sourceRef
    ) {
      setErrorMsg("Induk / Program Utama dan Ketergantungan tidak boleh merujuk promo sosmed yang sama.");
      return;
    }
    const trimmedUrl = sourceUrl.trim();
    if (trimmedUrl && !isSafePublicHttpUrl(trimmedUrl)) {
      setErrorMsg(
        "Tautan sumber harus berupa URL publik http:// atau https:// yang valid (tidak boleh localhost, IP privat, atau kredensial).",
      );
      return;
    }

    setSubmitting(true);
    try {
      if (isDetail && detailItem && !detailItem.isVirtualSocial) {
        const patchBody: UpdateScheduleItemInput = {
          version: detailItem.version,
          parentId: effectiveVirtualParent ? null : parentId || null,
          dependsOnId: effectiveVirtualDependsOn ? null : dependsOnId || null,
          outletKey,
          itemKind,
          campaignCategory,
          vhpTargets,
          title: trimmedTitle,
          description: description.trim(),
          startDate,
          endDate,
          status,
          progressPct: Math.min(100, Math.max(0, Math.round(progressPct))),
          picName: picName.trim(),
          channel: channel.trim(),
          sourceUrl: trimmedUrl || null,
          ...(effectiveVirtualParent ? { adoptParent: buildAdoptParentPayload(effectiveVirtualParent) } : {}),
          ...(effectiveVirtualDependsOn
            ? { adoptDependsOn: buildAdoptParentPayload(effectiveVirtualDependsOn) }
            : {}),
        };
        const res = await fetch(`/api/marketing-schedule/${encodeURIComponent(detailItem.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchBody),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (res.status === 409) {
          setConflictError(
            body.error ??
              "Data jadwal ini baru saja diperbarui oleh pengguna lain. Muat ulang data terbaru sebelum menyimpan ulang.",
          );
          return;
        }
        if (!res.ok || !body.ok) {
          setErrorMsg(body.error ?? "Gagal menyimpan perubahan jadwal.");
          return;
        }
        await onSaved(`Perubahan "${trimmedTitle}" berhasil disimpan.`);
      } else {
        const createBody: CreateScheduleItemInput = {
          parentId: effectiveVirtualParent ? null : parentId || null,
          dependsOnId: effectiveVirtualDependsOn ? null : dependsOnId || null,
          outletKey,
          itemKind,
          campaignCategory,
          vhpTargets,
          title: trimmedTitle,
          description: description.trim(),
          startDate,
          endDate,
          status,
          progressPct: Math.min(100, Math.max(0, Math.round(progressPct))),
          picName: picName.trim(),
          channel: channel.trim(),
          sourceUrl: trimmedUrl || null,
          sortOrder: 0,
          ...(effectiveVirtualParent ? { adoptParent: buildAdoptParentPayload(effectiveVirtualParent) } : {}),
          ...(effectiveVirtualDependsOn
            ? { adoptDependsOn: buildAdoptParentPayload(effectiveVirtualDependsOn) }
            : {}),
        };
        const res = await fetch("/api/marketing-schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createBody),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (!res.ok || !body.ok) {
          setErrorMsg(body.error ?? "Gagal menambahkan jadwal baru.");
          return;
        }
        await onSaved(
          effectiveVirtualParent
            ? `Sub-tugas "${trimmedTitle}" ditambahkan di bawah "${effectiveVirtualParent.title}".`
            : `Jadwal "${trimmedTitle}" berhasil ditambahkan.`,
        );
      }
    } catch {
      setErrorMsg("Terjadi gangguan jaringan saat menghubungi server. Coba lagi.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteConfirmed() {
    if (!detailItem || detailItem.isVirtualSocial || !canEdit || busy) return;
    setDeleting(true);
    setErrorMsg(null);
    setConflictError(null);
    try {
      const res = await fetch(
        `/api/marketing-schedule/${encodeURIComponent(detailItem.id)}?version=${encodeURIComponent(String(detailItem.version))}`,
        { method: "DELETE" },
      );
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        deletedId?: string;
        archived?: boolean;
        error?: string;
      };
      if (res.status === 409) {
        setConflictError(
          body.error ??
            (isPersistedSocialSync
              ? "Jadwal ini baru diubah pengguna lain. Muat ulang data terbaru sebelum menyembunyikan."
              : "Jadwal ini baru diubah pengguna lain. Muat ulang data terbaru sebelum menghapus."),
        );
        setConfirmingDelete(false);
        return;
      }
      if (!res.ok || !body.ok) {
        setErrorMsg(
          body.error ??
            (isPersistedSocialSync
              ? "Gagal menyembunyikan promo sosmed dari Jadwal Marketing."
              : "Gagal menghapus item jadwal."),
        );
        setConfirmingDelete(false);
        return;
      }
      const isArchived =
        body.archived === true || (body.archived === undefined && isPersistedSocialSync);
      await onSaved(
        isArchived
          ? `"${detailItem.title}" telah disembunyikan dari Jadwal Marketing dan tidak akan muncul kembali saat sinkronisasi.`
          : `"${detailItem.title}" telah dihapus dari Jadwal Marketing.`,
      );
    } catch {
      setErrorMsg(
        isPersistedSocialSync
          ? "Gangguan jaringan saat menyembunyikan promo sosmed. Coba lagi."
          : "Gangguan jaringan saat menghapus item. Coba lagi.",
      );
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  const outletMeta = SCHEDULE_OUTLET_MAP[outletKey];
  const modalHeading =
    activeState.mode === "create"
      ? initialParent
        ? "Tambah Sub-Tugas Breakdown"
        : "Tambah Promo / Event / Program"
      : !canEdit
        ? "Detail Jadwal Marketing"
        : isVirtualSocial
          ? "Promo Terpantau dari Media Sosial"
          : "Sunting Jadwal Marketing";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/55 p-3 sm:p-5"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-modal-heading"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[22px] border border-cream-300 bg-cream-50 shadow-[0_24px_54px_-12px_rgba(14,16,18,0.45)] focus:outline-none"
      >
        {/* Header Modal */}
        <div className="flex items-start justify-between gap-3 border-b border-cream-300 bg-white px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold"
                style={{
                  backgroundColor: outletMeta.badgeBg,
                  color: outletMeta.badgeText,
                  borderColor: outletMeta.badgeBorder,
                }}
              >
                {outletMeta.shortLabel}
              </span>
              {detailItem && detailItem.sourceType === "social_sync" && (
                <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-bold text-teal-900">
                  <Radio className="h-3 w-3" aria-hidden />
                  {detailItem.isVirtualSocial ? "Deteksi Sosmed (Belum Disimpan)" : "Sinkron Sosmed"}
                </span>
              )}
              {detailItem && !detailItem.isVirtualSocial && (
                <span className="rounded-full bg-cream-200 px-2 py-0.5 text-[11px] font-bold tabular-nums text-navy-600">
                  {`v${detailItem.version}`}
                </span>
              )}
            </div>
            <h2 id="schedule-modal-heading" className="mt-1.5 text-lg font-bold text-navy-900">
              {modalHeading}
            </h2>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Tutup dialog"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-700 hover:bg-cream-100 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {/* Konten: Mode Baca-Saja / Promo Sosmed Virtual vs Mode Formulir */}
        {isReadOnlyView && detailItem ? (
          <>
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-ember-400/50 bg-ember-50 px-3.5 py-2.5 text-sm font-medium text-ember-700"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div>
                <h3 className="text-xl font-bold text-navy-900">{detailItem.title}</h3>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-cream-200 px-2.5 py-0.5 text-xs font-bold text-navy-800">
                    {SCHEDULE_ITEM_KIND_LABELS[detailItem.itemKind]}
                  </span>
                  {resolvedDetailCategory && (
                    <span className="rounded-full border border-navy-900/15 bg-white px-2.5 py-0.5 text-xs font-bold text-navy-800">
                      {campaignCategoryLabel(resolvedDetailCategory)}
                    </span>
                  )}
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-bold", statusPillClass(detailItem.status))}>
                    {SCHEDULE_STATUS_LABELS[detailItem.status]}
                  </span>
                </div>
              </div>

              {isVirtualSocial && canEdit && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-3.5 text-sm text-amber-950">
                  <p className="font-semibold">
                    Promo ini terdeteksi otomatis dari media sosial atau situs resmi dan belum tercatat di basis data lokal.
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-amber-900">
                    Simpan ke jadwal lokal untuk menyunting periode, progres, dan PIC, atau langsung tambahkan sub-tugas breakdown di bawah promo ini.
                  </p>
                </div>
              )}

              <dl className="grid gap-3 rounded-2xl border border-cream-300 bg-white p-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Outlet</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-navy-900">
                    {SCHEDULE_OUTLET_MAP[detailItem.outletKey].label}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Kategori Kampanye</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-navy-900">
                    {campaignCategoryLabel(resolvedDetailCategory)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Periode &amp; Durasi</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums text-navy-900">
                    {`${rangeText(detailItem.startDate, detailItem.endDate)} (${inclusiveDurationDays(detailItem.startDate, detailItem.endDate)} hari)`}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">PIC / Penanggung Jawab</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-navy-900">
                    {detailItem.picName || "Belum ditentukan"}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Progres</dt>
                  <dd className="mt-1 flex items-center gap-2.5">
                    <div className="skeuo-track h-2.5 flex-1 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-800"
                        style={{ width: `${Math.min(100, Math.max(0, detailItem.progressPct))}%` }}
                      />
                    </div>
                    <span className="text-sm font-bold tabular-nums text-navy-900">
                      {`${detailItem.progressPct}%`}
                    </span>
                  </dd>
                </div>
                {detailItem.parentId && itemById.get(detailItem.parentId) && (
                  <div>
                    <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Program / Induk</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-navy-900">
                      {itemById.get(detailItem.parentId)?.title}
                    </dd>
                  </div>
                )}
                {detailItem.dependsOnId && itemById.get(detailItem.dependsOnId) && (
                  <div>
                    <dt className="text-xs font-bold uppercase tracking-wide text-navy-500">Bergantung pada</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-navy-900">
                      {itemById.get(detailItem.dependsOnId)?.title}
                    </dd>
                  </div>
                )}
              </dl>

              {detailVhpTargets.length > 0 ? (
                <div className="space-y-2 rounded-2xl border border-cream-300 bg-cream-50/75 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-navy-700">
                      <Database className="h-3.5 w-3.5 text-emerald-700" aria-hidden />
                      <span>Target Menu / Jenis Kamar VHP</span>
                    </span>
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                      VHP Cloud · Baca-Saja
                    </span>
                  </div>
                  <VhpTargetBadges targets={detailVhpTargets} variant="detailed" />
                </div>
              ) : suggestedDetailVhpTargets.length > 0 ? (
                <div className="space-y-2 rounded-2xl border border-teal-200 bg-teal-50/55 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-teal-900">
                      <Database className="h-3.5 w-3.5 text-teal-700" aria-hidden />
                      <span>Deteksi Menu / Kamar VHP Terkait (Baca-Saja)</span>
                    </span>
                    <span className="rounded-full border border-teal-200 bg-white px-2 py-0.5 text-[11px] font-bold text-teal-900">
                      Pencocokan Otomatis
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-teal-900">
                    {isVirtualSocial && canEdit
                      ? "Pencocokan otomatis dari katalog VHP Cloud (belum dikunci manual). Klik Simpan ke Jadwal untuk Diedit agar saran ini dibawa ke formulir atau disesuaikan ulang."
                      : "Pencocokan otomatis dari katalog VHP Cloud (belum dikunci manual pada jadwal)."}
                  </p>
                  <VhpTargetBadges targets={suggestedDetailVhpTargets} variant="detailed" />
                </div>
              ) : null}

              {splitChannels(detailItem.channel).length > 0 && (
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-navy-500">Kanal Promosi</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {splitChannels(detailItem.channel).map((ch, idx) => (
                      <span
                        key={`${ch.toLowerCase()}:${idx}`}
                        className="rounded-full border border-cream-300 bg-white px-2.5 py-1 text-xs font-semibold text-navy-800"
                      >
                        {ch}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-navy-500">Catatan &amp; Rincian</p>
                <p className="mt-1 whitespace-pre-wrap rounded-xl border border-cream-200 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-navy-800">
                  {detailItem.description || "Belum ada catatan tambahan."}
                </p>
              </div>

              {isSafeHttpUrl(detailItem.sourceUrl) && (
                <a
                  href={detailItem.sourceUrl.trim()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-10 items-center gap-2 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-900 hover:bg-cream-100"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden />
                  <span>Buka Postingan / Sumber Asli</span>
                </a>
              )}

              {!detailItem.isVirtualSocial && (
                <p className="text-xs text-navy-500">
                  {`Terakhir diperbarui oleh ${detailItem.updatedBy || "-"} pada ${formatDateTimeWIB(detailItem.updatedAt)}.`}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-cream-300 bg-white px-5 py-3.5">
              {isVirtualSocial && canEdit ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleAdoptVirtualDirect}
                    className="btn-primary inline-flex items-center gap-2 text-sm"
                  >
                    {adoptingDirect ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    ) : (
                      <Save className="h-4 w-4" aria-hidden />
                    )}
                    <span>Simpan ke Jadwal untuk Diedit</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onStartAddChild(detailItem)}
                    className="btn-secondary inline-flex items-center gap-1.5 text-sm"
                  >
                    <Plus className="h-4 w-4" aria-hidden />
                    <span>Tambah Sub-Tugas Breakdown</span>
                  </button>
                </div>
              ) : (
                <span className="text-xs font-semibold text-navy-500">Mode Hanya Lihat</span>
              )}

              <button type="button" disabled={busy} onClick={onClose} className="btn-secondary text-sm">
                Tutup
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {conflictError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-amber-400 bg-amber-50 p-3.5 text-sm text-amber-950"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden />
                    <div className="flex-1">
                      <p className="font-bold">Konflik Pembaruan (Versi Tidak Cocok)</p>
                      <p className="mt-0.5 text-xs leading-relaxed">{conflictError}</p>
                      <button
                        type="button"
                        disabled={isReloading}
                        onClick={async () => {
                          if (isReloading) return;
                          setReloadingConflict(true);
                          setErrorMsg(null);
                          try {
                            const ok = await onReloadRequested();
                            if (ok) {
                              onClose();
                            } else {
                              setErrorMsg(
                                "Gagal memuat ulang data terbaru dari server. Periksa koneksi lalu coba lagi.",
                              );
                            }
                          } catch {
                            setErrorMsg(
                              "Terjadi gangguan jaringan saat memuat ulang data terbaru. Coba lagi.",
                            );
                          } finally {
                            setReloadingConflict(false);
                          }
                        }}
                        className="mt-2.5 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-navy-900 px-3.5 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-55"
                      >
                        <RefreshCw
                          className={cn("h-3.5 w-3.5", isReloading && "animate-spin")}
                          aria-hidden
                        />
                        <span>{isReloading ? "Memuat Ulang..." : "Muat Ulang Data Terbaru"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-ember-400/50 bg-ember-50 px-3.5 py-2.5 text-sm font-medium text-ember-700"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>{errorMsg}</span>
                </div>
              )}

              {adoptingVirtualParent && (
                <div className="flex items-start justify-between gap-2 rounded-2xl border border-teal-200 bg-teal-50 p-3 text-xs text-teal-950">
                  <div className="flex items-start gap-2">
                    <GitBranch className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" aria-hidden />
                    <div>
                      <p className="font-bold">
                        {`Sub-tugas di bawah: ${adoptingVirtualParent.title}`}
                      </p>
                      <p className="mt-0.5 text-teal-800">
                        Promo sosmed induk akan otomatis disimpan ke jadwal lokal saat sub-tugas ini disimpan.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAdoptingVirtualParent(null);
                      setParentId("");
                    }}
                    className="shrink-0 rounded-full px-2 py-1 font-semibold text-teal-800 hover:bg-teal-100"
                  >
                    Lepas Induk
                  </button>
                </div>
              )}

              {/* Judul */}
              <div>
                <label htmlFor="sched-title" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                  Nama Promo / Event / Tugas <span className="text-ember-600">*</span>
                </label>
                <input
                  id="sched-title"
                  type="text"
                  required
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Contoh: Promo Romantic Sunset Dinner Valentine"
                  className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3.5 text-sm font-medium text-navy-900 focus:border-navy-800 focus:outline-none"
                />
              </div>

              {/* Outlet, Jenis Item, dan Kategori Kampanye */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="sched-outlet" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                    Outlet
                  </label>
                  <select
                    id="sched-outlet"
                    value={outletKey}
                    onChange={(e) => setOutletKey(e.target.value as ScheduleOutletKey)}
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900 focus:border-navy-800 focus:outline-none"
                  >
                    {SCHEDULE_OUTLETS.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="sched-kind" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                    Jenis Item
                  </label>
                  <select
                    id="sched-kind"
                    value={itemKind}
                    onChange={(e) => handleKindChange(e.target.value as ScheduleItemKind)}
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900 focus:border-navy-800 focus:outline-none"
                  >
                    {SCHEDULE_ITEM_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {SCHEDULE_ITEM_KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="sched-category" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                      Kategori Kampanye
                    </label>
                    <span className="rounded-full bg-cream-200 px-2 py-0.5 text-[11px] font-bold text-navy-700">
                      {currentGroupKind === "event" ? "Kelompok Event" : "Kelompok Promo"}
                    </span>
                  </div>
                  <select
                    id="sched-category"
                    value={campaignCategory}
                    onChange={(e) => setCampaignCategory(e.target.value as CampaignCategoryKey)}
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900 focus:border-navy-800 focus:outline-none"
                  >
                    {categoryOptions.map((catKey) => (
                      <option key={catKey} value={catKey}>
                        {CAMPAIGN_CATEGORY_INFO[catKey].label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] leading-relaxed text-navy-600">
                    {CAMPAIGN_CATEGORY_INFO[campaignCategory].description}
                  </p>
                </div>
              </div>

              {/* Pemilih Target Menu POS / Jenis Kamar / Paket VHP Cloud (Baca-Saja) */}
              <VhpTargetPicker
                outletKey={outletKey}
                value={vhpTargets}
                onChange={setVhpTargets}
                catalog={vhpCatalog}
                loading={vhpCatalogLoading}
                error={vhpCatalogError}
                onReload={onReloadVhpCatalog}
                disabled={busy}
                onSuggestTitle={!title.trim() ? (suggested) => setTitle(suggested) : undefined}
              />

              {/* Tanggal Mulai & Selesai memakai DateInputID */}
              <div className="rounded-2xl border border-cream-300 bg-white p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-navy-700">
                    <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                    Periode Pelaksanaan (DD/MM/YYYY)
                  </span>
                  {computedDuration > 0 && (
                    <span className="rounded-full bg-cream-200 px-2.5 py-0.5 text-xs font-bold tabular-nums text-navy-800">
                      {itemKind === "milestone" ? "Tonggak 1 hari" : `Durasi: ${computedDuration} hari`}
                    </span>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sched-start" className="block text-xs font-semibold text-navy-600">
                      Tanggal Mulai <span className="text-ember-600">*</span>
                    </label>
                    <DateInputID
                      id="sched-start"
                      value={startDate}
                      onChange={handleStartDateChange}
                      required
                      aria-label="Tanggal Mulai"
                      wrapperClassName="mt-1 w-full"
                      className="h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="sched-end" className="block text-xs font-semibold text-navy-600">
                      Tanggal Selesai <span className="text-ember-600">*</span>
                    </label>
                    <DateInputID
                      id="sched-end"
                      value={endDate}
                      min={startDate || undefined}
                      onChange={(nextEnd) => setEndDate(nextEnd)}
                      required
                      disabled={itemKind === "milestone"}
                      aria-label="Tanggal Selesai"
                      wrapperClassName="mt-1 w-full"
                      className="h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900 disabled:bg-cream-100 disabled:text-navy-500"
                    />
                  </div>
                </div>
              </div>

              {/* Status & Progres */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="sched-status" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                    Status
                  </label>
                  <select
                    id="sched-status"
                    value={status}
                    onChange={(e) => handleStatusChange(e.target.value as ScheduleStatus)}
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm font-semibold text-navy-900 focus:border-navy-800 focus:outline-none"
                  >
                    {SCHEDULE_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {SCHEDULE_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="sched-progress-num" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                      Progres Penyelesaian
                    </label>
                    <span className="text-xs font-bold tabular-nums text-navy-900">{`${progressPct}%`}</span>
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      aria-label="Geser progres penyelesaian"
                      value={progressPct}
                      onChange={(e) => setProgressPct(Number(e.target.value))}
                      className="h-2 flex-1 cursor-pointer accent-navy-900"
                    />
                    <input
                      id="sched-progress-num"
                      type="number"
                      min={0}
                      max={100}
                      value={progressPct}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setProgressPct(Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0);
                      }}
                      className="h-10 w-18 rounded-xl border border-cream-300 bg-white px-2.5 text-right text-sm font-bold tabular-nums text-navy-900"
                    />
                  </div>
                  {isDetail && descendantCount > 0 && (
                    <p className="mt-1.5 text-[11px] leading-relaxed text-navy-600">
                      Progres baris induk di Gantt dihitung otomatis dari rata-rata berbobot sub-tugas aktif di bawahnya.
                    </p>
                  )}
                </div>
              </div>

              {/* Induk (WBS) & Ketergantungan (Predecessor) */}
              <div className="space-y-2">
                <div className="grid gap-3 sm:grid-cols-2">
                  {!adoptingVirtualParent && (
                    <div>
                      <label htmlFor="sched-parent" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                        Induk / Program Utama
                      </label>
                      <select
                        id="sched-parent"
                        value={parentId}
                        onChange={(e) => handleParentChange(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                      >
                        <option value="">Tanpa induk (item tingkat atas)</option>
                        {parentCandidates.map((cand) => (
                          <option key={cand.id} value={cand.id}>
                            {`${cand.isVirtualSocial ? "[Sosmed] " : ""}[${SCHEDULE_OUTLET_MAP[cand.outletKey].shortLabel}] ${cand.title} (${formatDateID(cand.startDate)})`}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className={adoptingVirtualParent ? "sm:col-span-2" : undefined}>
                    <label htmlFor="sched-depends" className="inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-navy-700">
                      <Link2 className="h-3.5 w-3.5" aria-hidden />
                      <span>Ketergantungan (Setelah Item)</span>
                    </label>
                    <select
                      id="sched-depends"
                      value={dependsOnId}
                      onChange={(e) => setDependsOnId(e.target.value)}
                      className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                    >
                      <option value="">Tanpa ketergantungan</option>
                      {predecessorCandidates.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          {`${cand.isVirtualSocial ? "[Sosmed] " : ""}[${SCHEDULE_OUTLET_MAP[cand.outletKey].shortLabel}] ${cand.title} (${formatDateID(cand.endDate)})`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {showVirtualAdoptionNote && (
                  <p
                    role="status"
                    className="rounded-xl border border-teal-200 bg-teal-50/75 px-3 py-2 text-xs leading-relaxed text-teal-900"
                  >
                    Promo bertanda [Sosmed] akan otomatis disimpan ke jadwal lokal saat formulir disimpan agar breakdown dan panah ketergantungan aktif.
                  </p>
                )}
              </div>

              {/* PIC & Tautan Sumber */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="sched-pic" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                    Penanggung Jawab (PIC)
                  </label>
                  <input
                    id="sched-pic"
                    type="text"
                    maxLength={100}
                    value={picName}
                    onChange={(e) => setPicName(e.target.value)}
                    placeholder="Nama PIC atau divisi"
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3.5 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="sched-url" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                    Tautan Sumber / Postingan (Opsional)
                  </label>
                  <input
                    id="sched-url"
                    type="url"
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    placeholder="https://instagram.com/..."
                    className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3.5 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                  />
                </div>
              </div>

              {/* Kanal Promosi Multi-Pilih */}
              <div>
                <label htmlFor="sched-channel" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                  Kanal Promosi
                </label>
                <input
                  id="sched-channel"
                  type="text"
                  maxLength={MAX_CHANNEL_LENGTH}
                  value={channel}
                  onChange={(e) => {
                    setChannel(e.target.value);
                    if (channelLimitNote) setChannelLimitNote(null);
                  }}
                  placeholder="Pilih cepat di bawah atau ketik dipisah koma"
                  className="mt-1.5 h-11 w-full rounded-xl border border-cream-300 bg-white px-3.5 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                />
                {channelLimitNote && (
                  <p role="status" className="mt-1 text-xs font-medium text-amber-800">
                    {channelLimitNote}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {SCHEDULE_CHANNEL_SUGGESTIONS.map((chip) => {
                    const active = selectedChannels.has(chip.toLowerCase());
                    return (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => {
                          const res = toggleChannelValue(channel, chip);
                          if (res.limitExceeded) {
                            setChannelLimitNote(
                              `Kanal promosi sudah mencapai batas maksimal ${MAX_CHANNEL_LENGTH} karakter. Hapus salah satu kanal dulu.`,
                            );
                            return;
                          }
                          setChannelLimitNote(null);
                          setChannel(res.value);
                        }}
                        aria-pressed={active}
                        className={cn(
                          "inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-xs font-semibold",
                          active
                            ? "bg-navy-900 text-white"
                            : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                        )}
                      >
                        {active && <Check className="h-3 w-3 text-lemon" aria-hidden />}
                        <span>{chip}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Deskripsi / Catatan */}
              <div>
                <label htmlFor="sched-desc" className="block text-xs font-bold uppercase tracking-wide text-navy-700">
                  Catatan / Rincian Pelaksanaan
                </label>
                <textarea
                  id="sched-desc"
                  rows={3}
                  maxLength={4000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Target audiens, mekanisme promo, kebutuhan dekorasi/desain, atau catatan koordinasi antar outlet."
                  className="mt-1.5 w-full rounded-xl border border-cream-300 bg-white px-3.5 py-2.5 text-sm text-navy-900 focus:border-navy-800 focus:outline-none"
                />
              </div>

              {/* Informasi Sumber & Link bila item tersimpan hasil sinkron sosmed */}
              {detailItem && !detailItem.isVirtualSocial && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cream-200 bg-white px-3.5 py-2.5 text-xs text-navy-600">
                  <span>
                    {`Diubah terakhir oleh ${detailItem.updatedBy || "-"} · ${formatDateTimeWIB(detailItem.updatedAt)}`}
                  </span>
                  {isSafeHttpUrl(detailItem.sourceUrl) && (
                    <a
                      href={detailItem.sourceUrl.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-navy-900 underline underline-offset-4"
                    >
                      <span>Lihat sumber</span>
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                </div>
              )}

              {/* Konfirmasi Hapus / Sembunyikan Inline */}
              {confirmingDelete && detailItem && !detailItem.isVirtualSocial && (
                <div
                  role="alertdialog"
                  aria-label={
                    isPersistedSocialSync
                      ? "Konfirmasi sembunyikan promo sosmed dari jadwal"
                      : "Konfirmasi hapus jadwal"
                  }
                  className="rounded-2xl border border-ember-400/60 bg-ember-50 p-4 text-sm text-ember-700"
                >
                  <p className="font-bold">
                    {isPersistedSocialSync
                      ? "Konfirmasi Sembunyikan dari Jadwal"
                      : "Konfirmasi Penghapusan"}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed">
                    {isPersistedSocialSync
                      ? descendantCount > 0
                        ? `Promo sosmed ini akan disembunyikan dari Jadwal Marketing beserta sub-tugas di bawahnya (${descendantCount} sub-tugas turunan) dan tidak akan muncul kembali saat sinkronisasi.`
                        : "Promo sosmed ini akan disembunyikan dari Jadwal Marketing beserta sub-tugas di bawahnya dan tidak akan muncul kembali saat sinkronisasi."
                      : descendantCount > 0
                        ? `Item ini memiliki ${descendantCount} sub-tugas turunan. Menghapus induk juga akan menghapus seluruh sub-tugas di bawahnya secara permanen.`
                        : `Hapus "${detailItem.title}" dari Jadwal Marketing? Tindakan ini tidak dapat dibatalkan.`}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={handleDeleteConfirmed}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-ember-600 px-4 text-xs font-bold text-white hover:bg-ember-700 disabled:opacity-55"
                    >
                      {deleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : isPersistedSocialSync ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      )}
                      <span>
                        {isPersistedSocialSync ? "Ya, Sembunyikan dari Jadwal" : "Ya, Hapus Permanen"}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmingDelete(false)}
                      className="inline-flex min-h-9 items-center rounded-full border border-cream-300 bg-white px-4 text-xs font-semibold text-navy-800 hover:bg-cream-100"
                    >
                      Batal
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Footer Aksi */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-cream-300 bg-white px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {isDetail && detailItem && !detailItem.isVirtualSocial && !confirmingDelete && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmingDelete(true)}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-ember-400/50 bg-ember-50 px-3.5 text-sm font-semibold text-ember-700 hover:bg-ember-100 disabled:opacity-50"
                    >
                      {isPersistedSocialSync ? (
                        <EyeOff className="h-4 w-4" aria-hidden />
                      ) : (
                        <Trash2 className="h-4 w-4" aria-hidden />
                      )}
                      <span>{isPersistedSocialSync ? "Sembunyikan dari Jadwal" : "Hapus"}</span>
                    </button>
                    {currentDetailDepth < MAX_HIERARCHY_LEVELS - 1 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onStartAddChild(detailItem)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100 disabled:opacity-50"
                      >
                        <Plus className="h-4 w-4" aria-hidden />
                        <span>Sub-Tugas</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="btn-secondary text-sm"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Save className="h-4 w-4" aria-hidden />
                  )}
                  <span>{isDetail ? "Simpan Perubahan" : "Simpan Jadwal"}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
