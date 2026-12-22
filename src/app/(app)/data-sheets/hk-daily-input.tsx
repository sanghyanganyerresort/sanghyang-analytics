"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  History,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  createWebStockTransfer,
  deleteHkMovement,
  deleteHkWebItem,
  openHkWebMonth,
  pullStoreSheetAndRefreshOpening,
  reconcileManualInWithVhp,
  recordHkDailyMovements,
  recordWipProductionAction,
  registerWipItemAction,
  saveHkWebItem,
  updateHkMovement,
  updateOrCancelWebStockTransfer,
} from "@/lib/actions/hk-stock";
import {
  addItemFromVhpMasterAction,
  getWipSubrecipesAction,
  reconcileManualOutWithVhpAction,
  reconcileManualTransferWithVhpAction,
  searchVhpMasterItemsAction,
  type WipSubrecipeOption,
} from "@/lib/actions/vhp-inventory";
import type { VhpMasterItemRow } from "@/lib/sheets/vhp-master-queries";
import { DateInputID } from "@/components/ui/date-input-id";
import {
  applyDailyInputFiltersAndSort,
  collectColumnValueOptions,
  countActiveColumnFilters,
  describeColumnFilter,
  isColumnFilterActive,
  type ColumnFilterRule,
  type DailyInputColumnFilters,
  type DailyInputFilterCol,
  type DailyInputRowMetrics,
  type DailyInputSort,
} from "@/lib/sheets/daily-input-filters";
import { ExcelColumnFilterButton } from "./excel-column-filter";
import { formatDateID } from "@/lib/format-date";
import { validateChangeNote, type SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import {
  buildItemAutoNotesForDate,
  cleanTransferNote,
  computeItemPreviewStock,
  computeStockPeriodWindow,
  findVhpInDuplicateCandidates,
  findVhpOutDuplicateCandidates,
  findVhpTransferDuplicateCandidates,
  formatLocationsSelection,
  formatStockActorLabel,
  getStoreLocations,
  getTransferDestinations,
  isOutletWebStore,
  isWebStockStore,
  paginateItems,
  parseLocationsSelection,
  previousMonthEndLabel,
  shiftDateWithinMonth,
  sortHkItemsForInput,
  stockDayView,
  storeDisplayName,
  suggestNextWebMonth,
  supportsManualInColumn,
  supportsManualOutColumn,
  supportsSemiFinishedSection,
  validateDailyMovementDateWindow,
  type AutoNoteMovementInput,
  type DailyMovementDraft,
  type StagedVhpTransferRow,
  type StoreTransferRow,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import type { HkItemRow, HkMovementRow, StoreWebMeta } from "@/lib/sheets/queries";
import { AuditLogModal } from "./audit-log-modal";

const PAGE_SIZE = 50;

const NON_POS_KASIR_STORES = new Set<WebStockStore>([
  "hk",
  "eng",
  "main",
  "laundry",
  "security",
  "front_office",
  "hrd",
  "admin",
  "sales",
  "sport",
  "souvenir",
]);

function buildPaginationItems(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const items: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push("ellipsis");
  for (let p = start; p <= end; p++) items.push(p);
  if (end < total - 1) items.push("ellipsis");
  items.push(total);
  return items;
}

const MONTHS = [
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
];

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function monthNameId(periodMonth: string): string {
  const idx = Number(periodMonth.slice(5, 7)) - 1;
  return `${MONTHS[idx] ?? periodMonth.slice(5, 7)} ${periodMonth.slice(0, 4)}`;
}

function monthShortId(periodMonth: string): string {
  const idx = Number(periodMonth.slice(5, 7)) - 1;
  return MONTHS_SHORT[idx] ?? periodMonth.slice(5, 7);
}

function monthBounds(periodMonth: string): { min: string; max: string } {
  const year = Number(periodMonth.slice(0, 4));
  const month = Number(periodMonth.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    min: `${periodMonth.slice(0, 7)}-01`,
    max: `${periodMonth.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`,
  };
}

const MORE_ITEM_CLASS =
  "inline-flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-base font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50";

function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined) return "0";
  return n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function fmtPreciseQty(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n === 0) return "0";
  const maxFrac = Math.abs(n) < 0.001 ? 8 : 6;
  return n.toLocaleString("id-ID", { maximumFractionDigits: maxFrac });
}

function formatScaledWipQty(qtyPerUnit: number, mult: number): string {
  if (!Number.isFinite(qtyPerUnit) || !Number.isFinite(mult) || mult <= 0 || qtyPerUnit <= 0) return "0";
  const raw = qtyPerUnit * mult;
  const decimals = raw < 0.001 ? 8 : 6;
  const fixed = raw.toFixed(decimals).replace(/\.?0+$/, "");
  return fixed || "0";
}

type RowPopupKind = "in" | "in_transfer" | "out" | "outgoing";

interface RowDraft {
  qtyIn: string;
  qtyOut: string;
  selectedLocations: string[];
  customLocation: string;
  note: string;
}

const EMPTY_DRAFT: RowDraft = {
  qtyIn: "",
  qtyOut: "",
  selectedLocations: [],
  customLocation: "",
  note: "",
};

function hasDraftInput(d: RowDraft | undefined): boolean {
  if (!d) return false;
  return Number(d.qtyIn || 0) > 0 || Number(d.qtyOut || 0) > 0;
}

interface EditMovementState {
  id: string;
  itemName: string;
  movementKind: HkMovementRow["movement_kind"] | null;
  movementDate: string;
  qtyIn: string;
  qtyOut: string;
  selectedLocations: string[];
  customLocation: string;
  note: string;
  changeNote: string;
}

interface ItemEditorState {
  mode: "create" | "update";
  itemCode: string;
  itemName: string;
  unit: string;
  stockAwal: string;
  averagePrice: string;
  changeNote: string;
  expectedVersion: number | null;
  currentClosing: number;
  deleteExpanded: boolean;
  deleteReason: string;
  deleteHasMovements: number | null;
  fromVhpMaster?: boolean;
  masterContent?: number;
}

function createEmptyAddItem(): ItemEditorState {
  return {
    mode: "create",
    itemCode: "",
    itemName: "",
    unit: "Pcs",
    stockAwal: "0",
    averagePrice: "",
    changeNote: "",
    expectedVersion: null,
    currentClosing: 0,
    deleteExpanded: false,
    deleteReason: "",
    deleteHasMovements: null,
  };
}

export function HkDailyInput({
  store = "hk",
  storeShort = "HK",
  tab,
  partId,
  items,
  movements,
  transfers = [],
  stagedTransfers = [],
  transferSchemaReady = true,
  months,
  activeMonth,
  webMeta,
  auditLogs,
  todayIso,
  canEdit = false,
  readOnly = false,
}: {
  store?: WebStockStore;
  storeShort?: string;
  tab?: string;
  partId?: string;
  items: HkItemRow[];
  movements: HkMovementRow[];
  transfers?: StoreTransferRow[];
  stagedTransfers?: StagedVhpTransferRow[];
  transferSchemaReady?: boolean;
  months: string[];
  activeMonth: string | null;
  webMeta: StoreWebMeta;
  auditLogs?: SheetAuditLogsResult;
  todayIso: string;
  canEdit?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const closeMoreMenu = () => moreMenuRef.current?.removeAttribute("open");
  const activeTab = tab ?? store;
  const partQuery = partId ? `&part=${encodeURIComponent(partId)}` : "";
  const storeLocations = useMemo(() => getStoreLocations(store), [store]);
  const transferDestinations = useMemo(() => getTransferDestinations(store), [store]);
  const isOutlet = isOutletWebStore(store);
  const showInColumn = supportsManualInColumn(store);
  const canManualOut = supportsManualOutColumn(store);
  const isSemiFinishedPart = partId === "semi_finished" && supportsSemiFinishedSection(store);

  // Modal produksi & opname awal Barang Setengah Jadi (khusus departemen F&B Food & Beverage)
  const [wipModal, setWipModal] = useState<{
    mode: "produce" | "opname";
    recipeNo: number | null;
    itemName: string;
    unit: string;
    qty: string;
    note: string;
    ingredients: Array<{
      itemCode: string;
      itemName: string;
      unit: string | null;
      qtyPerUnit: number;
      qtyOut: string;
    }>;
  } | null>(null);
  const [wipCatalog, setWipCatalog] = useState<WipSubrecipeOption[]>([]);
  const [wipCatalogLoaded, setWipCatalogLoaded] = useState<boolean>(false);
  const [wipCatalogLoading, setWipCatalogLoading] = useState<boolean>(false);
  const [wipCatalogError, setWipCatalogError] = useState<string | null>(null);
  const [wipSearch, setWipSearch] = useState<string>("");
  const [wipModalError, setWipModalError] = useState<string | null>(null);

  // Popup per baris tabel saat mengklik sel IN, In Transfer, OUT, atau Outgoing
  const [rowPopup, setRowPopup] = useState<{ kind: RowPopupKind; itemCode: string } | null>(null);
  const [popupAllMonth, setPopupAllMonth] = useState<boolean>(false);

  // State formulir di dalam Popup Outgoing (Transfer Keluar)
  const [transferQty, setTransferQty] = useState<string>("");
  const [transferToStore, setTransferToStore] = useState<WebStockStore | "">("");
  const [transferDocNo, setTransferDocNo] = useState<string>("");
  const [transferNote, setTransferNote] = useState<string>("");
  const [editingTransfer, setEditingTransfer] = useState<{
    id: string;
    version: number;
    mode: "update" | "cancel";
    itemName: string;
    toStore: WebStockStore;
    qty: string;
    docNo: string;
    note: string;
    changeNote: string;
  } | null>(null);

  // State formulir di dalam Popup Masuk (IN): Receiving VHP & Masuk Manual + Anti-dobel
  const [manualInQty, setManualInQty] = useState<string>("");
  const [manualInNote, setManualInNote] = useState<string>("");

  const suggestedMonth = suggestNextWebMonth(months, todayIso);
  const activeMode: "sheet" | "web" = activeMonth ? (webMeta.monthModes[activeMonth] ?? "sheet") : "sheet";
  const isWebMonth = Boolean(activeMonth && activeMode === "web");
  const periodWindow = useMemo(
    () => (activeMonth ? computeStockPeriodWindow(activeMonth, todayIso) : null),
    [activeMonth, todayIso],
  );
  const isPeriodLocked = Boolean(isWebMonth && periodWindow?.periodLocked);
  const isFutureMonth = Boolean(isWebMonth && periodWindow?.isFutureMonth);
  const canModifyRecords = !readOnly && canEdit && isWebMonth && !isPeriodLocked && !isFutureMonth;
  const firstWebMonth = useMemo(() => {
    const openMonth = months.find((m) => {
      if (webMeta.monthModes[m] !== "web") return false;
      const win = computeStockPeriodWindow(m, todayIso);
      return !win.periodLocked && !win.isFutureMonth;
    });
    return openMonth ?? months.find((m) => webMeta.monthModes[m] === "web") ?? null;
  }, [months, webMeta.monthModes, todayIso]);
  const prevSheetMonth = useMemo(() => {
    if (!activeMonth) return null;
    if (!isWebMonth) return activeMonth;
    const older = months.filter((m) => m < activeMonth).sort().reverse();
    const prev = older[0] ?? null;
    return prev && webMeta.monthModes[prev] !== "web" ? prev : null;
  }, [activeMonth, isWebMonth, months, webMeta.monthModes]);
  const [pullingSheet, setPullingSheet] = useState<boolean>(false);

  const bounds = activeMonth ? monthBounds(activeMonth) : { min: todayIso, max: todayIso };
  const editMaxDate = periodWindow?.editMaxDate ?? bounds.max;
  const defaultDate = periodWindow?.defaultDate ?? bounds.min;
  const prevEnd = activeMonth ? previousMonthEndLabel(activeMonth) : { full: "bulan sebelumnya", short: "Awal" };

  const partScope = partId ?? "";
  const [movementDate, setMovementDate] = useState<string>(defaultDate);
  const [search, setSearch] = useState<string>("");
  const [quickFilter, setQuickFilter] = useState<"all" | "negative" | "active_today">("all");
  const [pageState, setPageState] = useState<{ scope: string; num: number }>({ scope: partScope, num: 1 });
  const page = pageState.scope === partScope ? pageState.num : 1;
  const setPage = (nextPage: number) => setPageState({ scope: partScope, num: nextPage });
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [multiLocCode, setMultiLocCode] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [prevPartScope, setPrevPartScope] = useState<string>(partScope);
  const [negativeConfirmScope, setNegativeConfirmScope] = useState<string | null>(null);
  const partScopeChanged = prevPartScope !== partScope;
  if (partScopeChanged) {
    setPrevPartScope(partScope);
    if (negativeConfirmScope !== null) setNegativeConfirmScope(null);
  }
  const pendingNegativeConfirm = !partScopeChanged && negativeConfirmScope === partScope;
  const setPendingNegativeConfirm = (next: boolean) => setNegativeConfirmScope(next ? partScope : null);
  const changeMovementDate = (nextDate: string) => {
    setMovementDate(nextDate);
    setNegativeConfirmScope(null);
    setMultiLocCode(null);
  };

  // Modal riwayat transaksi harian
  const [showHistoryModal, setShowHistoryModal] = useState<boolean>(false);
  const [historyScope, setHistoryScope] = useState<"day" | "month">("day");
  const [historySearch, setHistorySearch] = useState<string>("");
  const [historyModalError, setHistoryModalError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteMovementReason, setDeleteMovementReason] = useState<string>("");
  const [editing, setEditing] = useState<EditMovementState | null>(null);

  // Modal tambah barang baru / edit per-baris (klik ikon pensil)
  const [itemEditor, setItemEditor] = useState<ItemEditorState | null>(null);
  const [itemModalError, setItemModalError] = useState<string | null>(null);
  // Pemilih Master Barang VHP di dalam formulir Tambah Barang
  const [masterPickerOpen, setMasterPickerOpen] = useState<boolean>(false);
  const [masterQuery, setMasterQuery] = useState<string>("");
  const [masterGroup, setMasterGroup] = useState<string>("");
  const [masterResults, setMasterResults] = useState<VhpMasterItemRow[]>([]);
  const [masterTotal, setMasterTotal] = useState<number>(0);
  const [masterLoaded, setMasterLoaded] = useState<boolean>(false);
  const [masterError, setMasterError] = useState<string | null>(null);
  const [masterLoading, setMasterLoading] = useState<boolean>(false);

  // Modal log audit permanen
  const [showAuditModal, setShowAuditModal] = useState<boolean>(false);

  // Filter kolom & pengurutan ala Excel pada header tabel (Stok Awal, IN, In Transfer, OUT, Outgoing, Stok Akhir)
  const [columnFilters, setColumnFilters] = useState<DailyInputColumnFilters>({});
  const [columnSort, setColumnSort] = useState<DailyInputSort | null>(null);

  const itemByCode = useMemo(() => new Map(items.map((i) => [i.item_code, i])), [items]);
  const activeMultiLocCode = multiLocCode && itemByCode.has(multiLocCode) ? multiLocCode : null;
  const anyModalOpen = Boolean(
    itemEditor || wipModal || showHistoryModal || showAuditModal || activeMultiLocCode || rowPopup || isFullscreen,
  );

  useEffect(() => {
    function onDocPointerDown(e: MouseEvent) {
      const details = moreMenuRef.current;
      if (details?.open && !details.contains(e.target as Node)) {
        details.removeAttribute("open");
      }
    }
    function onDocKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && moreMenuRef.current?.open) {
        moreMenuRef.current.removeAttribute("open");
        // Consume Escape so closing the Lainnya menu does not also exit Fullscreen on the same keypress.
        e.stopPropagation();
      }
    }
    document.addEventListener("mousedown", onDocPointerDown);
    document.addEventListener("keydown", onDocKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocPointerDown);
      document.removeEventListener("keydown", onDocKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!anyModalOpen) return;
    const prevOverflow = document.body.style.overflow;
    if (isFullscreen) document.body.style.overflow = "hidden";
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (moreMenuRef.current?.open) {
          moreMenuRef.current.removeAttribute("open");
          return;
        }
        if (showAuditModal) setShowAuditModal(false);
        else if (wipModal) setWipModal(null);
        else if (itemEditor) setItemEditor(null);
        else if (showHistoryModal) setShowHistoryModal(false);
        else if (activeMultiLocCode) setMultiLocCode(null);
        else if (rowPopup) setRowPopup(null);
        else if (isFullscreen) setIsFullscreen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (isFullscreen) document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [anyModalOpen, isFullscreen, itemEditor, wipModal, showHistoryModal, showAuditModal, activeMultiLocCode, rowPopup]);

  // Pengisian backdate terbuka penuh di bulan berjalan maupun bulan lalu tanpa batas 3 hari.
  const dayView = periodWindow
    ? stockDayView(periodWindow, movementDate)
    : { viewMinDate: bounds.min, viewMaxDate: bounds.max, canInput: false };
  const dayCanInput = !readOnly && dayView.canInput;
  const prevDate = shiftDateWithinMonth(movementDate, -1, dayView.viewMinDate, dayView.viewMaxDate);
  const nextDate = shiftDateWithinMonth(movementDate, 1, dayView.viewMinDate, dayView.viewMaxDate);

  const sectionItems = useMemo(() => {
    if (isSemiFinishedPart) {
      return items.filter((i) => i.item_section === "semi_finished");
    }
    return items.filter((i) => (i.item_section ?? "standard") !== "semi_finished");
  }, [items, isSemiFinishedPart]);
  const orderedItems = useMemo(() => sortHkItemsForInput(sectionItems), [sectionItems]);
  const otherPartDraftCount = useMemo(
    () => Object.entries(drafts).filter(([code, d]) => !itemByCode.has(code) && hasDraftInput(d)).length,
    [drafts, itemByCode],
  );

  const savedDayTotalsByCode = useMemo(() => {
    const map = new Map<string, { qtyIn: number; qtyOut: number }>();
    for (const m of movements) {
      if (m.movement_date !== movementDate) continue;
      // OUT otomatis Kasir VHP tampil sendiri di sel OUT, transfer antar-divisi di kolomnya; dikecualikan agar tidak tampil ganda.
      if (m.movement_kind === "out_vhp" || m.movement_kind === "transfer_out" || m.movement_kind === "transfer_in") {
        continue;
      }
      const effIn = m.reconciled_by_movement_id ? 0 : (m.qty_in ?? 0);
      const effOut = m.reconciled_by_movement_id ? 0 : (m.qty_out ?? 0);
      if (effIn === 0 && effOut === 0) continue;
      const cur = map.get(m.item_code) ?? { qtyIn: 0, qtyOut: 0 };
      cur.qtyIn += effIn;
      cur.qtyOut += effOut;
      map.set(m.item_code, cur);
    }
    return map;
  }, [movements, movementDate]);

  const filledEntries = useMemo(() => {
    const list: {
      itemCode: string;
      itemName: string;
      unit: string | null;
      currentStock: number;
      nextClosing: number;
      willBeNegative: boolean;
      draft: RowDraft;
      missingLocation: boolean;
    }[] = [];
    for (const item of orderedItems) {
      const d = drafts[item.item_code];
      if (!hasDraftInput(d)) continue;
      const qtyIn = Number(d.qtyIn || 0);
      const qtyOut = Number(d.qtyOut || 0);
      const loc = formatLocationsSelection(d.selectedLocations, d.customLocation);
      const currentStock = item.stock_akhir ?? 0;
      const preview = computeItemPreviewStock(currentStock, qtyIn, qtyOut);
      list.push({
        itemCode: item.item_code,
        itemName: item.item_name,
        unit: item.unit,
        currentStock,
        nextClosing: preview.nextClosing,
        willBeNegative: preview.willBeNegative,
        draft: d,
        missingLocation: qtyOut > 0 && !loc,
      });
    }
    return list;
  }, [orderedItems, drafts]);

  const missingLocationCount = useMemo(
    () => filledEntries.filter((e) => e.missingLocation).length,
    [filledEntries],
  );

  const negativeEntries = useMemo(
    () => filledEntries.filter((e) => e.willBeNegative),
    [filledEntries],
  );

  const invalidNegativeInputs = useMemo(() => {
    const bad: string[] = [];
    for (const item of orderedItems) {
      const d = drafts[item.item_code];
      if (!d) continue;
      const inVal = d.qtyIn === "" ? 0 : Number(d.qtyIn);
      const outVal = d.qtyOut === "" ? 0 : Number(d.qtyOut);
      if (!Number.isFinite(inVal) || !Number.isFinite(outVal) || inVal < 0 || outVal < 0) {
        bad.push(item.item_name);
      }
    }
    return bad;
  }, [orderedItems, drafts]);

  const dayHistoryCount = useMemo(
    () => movements.filter((m) => m.movement_date === movementDate).length,
    [movements, movementDate],
  );

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return movements
      .filter((m) => (historyScope === "day" ? m.movement_date === movementDate : true))
      .filter((m) => {
        if (!q) return true;
        const item = itemByCode.get(m.item_code);
        const name = item?.item_name.toLowerCase() ?? "";
        const loc = (m.location ?? "").toLowerCase();
        const noteMeta = m.id ? webMeta.movementNotes[m.id] : undefined;
        const note = `${noteMeta?.note ?? ""} ${noteMeta?.pos_full_note ?? ""}`.toLowerCase();
        return name.includes(q) || m.item_code.toLowerCase().includes(q) || loc.includes(q) || note.includes(q);
      })
      .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? ""));
  }, [movements, historyScope, movementDate, historySearch, itemByCode, webMeta.movementNotes]);

  const auditCount = auditLogs?.totalCount ?? auditLogs?.logs.length ?? 0;

  // Data turunan per barang untuk kolom IN, In Transfer, TRANSFER OUT & popup masing-masing
  const outgoingTransfersAll = useMemo(
    () => transfers.filter((t) => t.from_store === store),
    [transfers, store],
  );
  const outgoingTransfersToday = useMemo(
    () => outgoingTransfersAll.filter((t) => t.transfer_date === movementDate),
    [outgoingTransfersAll, movementDate],
  );
  const outgoingTransfersTodayActive = useMemo(
    () => outgoingTransfersToday.filter((t) => t.status === "posted" && !t.reconciled_by_transfer_id),
    [outgoingTransfersToday],
  );
  const vhpTransferDuplicateMatches = useMemo(() => {
    const manual = outgoingTransfersAll.filter((t) => t.source === "web_manual");
    const vhp = outgoingTransfersAll.filter((t) => t.source === "vhp_sync");
    return findVhpTransferDuplicateCandidates(manual, vhp, stagedTransfers);
  }, [outgoingTransfersAll, stagedTransfers]);
  const transferDuplicateWarningCount = Object.keys(vhpTransferDuplicateMatches).length;
  const transferDuplicateItemCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const tr of outgoingTransfersAll) {
      if (vhpTransferDuplicateMatches[tr.id] && !tr.reconciled_by_transfer_id) {
        codes.add(tr.item_code);
      }
    }
    return codes;
  }, [outgoingTransfersAll, vhpTransferDuplicateMatches]);

  const ingoingTransfersAll = useMemo(
    () => transfers.filter((t) => t.to_store === store && t.status === "posted" && !t.reconciled_by_transfer_id),
    [transfers, store],
  );
  const ingoingTransfersToday = useMemo(
    () => ingoingTransfersAll.filter((t) => t.transfer_date === movementDate),
    [ingoingTransfersAll, movementDate],
  );

  const vhpInMovementsAll = useMemo(
    () =>
      movements
        .filter((m) => m.movement_kind === "in_vhp" && (m.qty_in ?? 0) > 0)
        .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? "")),
    [movements],
  );
  const manualInMovementsAll = useMemo(
    () =>
      movements
        .filter(
          (m) =>
            (m.movement_kind === "in_manual" || m.movement_kind === "legacy" || !m.movement_kind) &&
            (m.qty_in ?? 0) > 0 &&
            !(m.qty_out ?? 0),
        )
        .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? "")),
    [movements],
  );
  const vhpDuplicateMatches = useMemo(
    () => findVhpInDuplicateCandidates(manualInMovementsAll, vhpInMovementsAll),
    [manualInMovementsAll, vhpInMovementsAll],
  );
  const duplicateWarningCount = Object.keys(vhpDuplicateMatches).length;
  const duplicateItemCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const m of manualInMovementsAll) {
      if (m.id && vhpDuplicateMatches[m.id] && !m.reconciled_by_movement_id) {
        codes.add(m.item_code);
      }
    }
    return codes;
  }, [manualInMovementsAll, vhpDuplicateMatches]);

  const vhpOutMovementsAll = useMemo(
    () =>
      movements
        .filter((m) => m.movement_kind === "out_vhp" && (m.qty_out ?? 0) > 0)
        .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? "")),
    [movements],
  );
  const manualOutMovementsAll = useMemo(
    () =>
      movements
        .filter(
          (m) =>
            (m.movement_kind === "out_sales" ||
              m.movement_kind === "out_usage" ||
              m.movement_kind === "legacy" ||
              !m.movement_kind) &&
            (m.qty_out ?? 0) > 0 &&
            !(m.qty_in ?? 0),
        )
        .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? "")),
    [movements],
  );
  const vhpOutDuplicateMatches = useMemo(
    () => findVhpOutDuplicateCandidates(manualOutMovementsAll, vhpOutMovementsAll),
    [manualOutMovementsAll, vhpOutMovementsAll],
  );
  const outDuplicateWarningCount = Object.keys(vhpOutDuplicateMatches).length;

  const dayVhpOutByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of vhpOutMovementsAll) {
      if (m.movement_date !== movementDate) continue;
      map.set(m.item_code, (map.get(m.item_code) ?? 0) + (m.qty_out ?? 0));
    }
    return map;
  }, [vhpOutMovementsAll, movementDate]);

  // Total OUT harian di sel = kasir VHP + OUT manual tersimpan + draf belum disimpan; Stok Akhir tetap dihitung terpisah.
  function dayOutTotal(itemCode: string, savedOut: number, draftOut: number): number {
    return (dayVhpOutByCode.get(itemCode) ?? 0) + savedOut + (draftOut > 0 ? draftOut : 0);
  }

  const dayInByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of vhpInMovementsAll) {
      if (m.movement_date !== movementDate) continue;
      map.set(m.item_code, (map.get(m.item_code) ?? 0) + (m.qty_in ?? 0));
    }
    for (const m of manualInMovementsAll) {
      if (m.movement_date !== movementDate || m.reconciled_by_movement_id) continue;
      map.set(m.item_code, (map.get(m.item_code) ?? 0) + (m.qty_in ?? 0));
    }
    return map;
  }, [vhpInMovementsAll, manualInMovementsAll, movementDate]);

  const dayWipInByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of movements) {
      if (m.movement_date !== movementDate || m.movement_kind !== "wip_in" || m.reconciled_by_movement_id) continue;
      map.set(m.item_code, (map.get(m.item_code) ?? 0) + (m.qty_in ?? 0));
    }
    return map;
  }, [movements, movementDate]);

  const autoNotesByCode = useMemo(() => {
    const list: AutoNoteMovementInput[] = [];
    const seenTransferIds = new Set<string>();
    const transferById = new Map(transfers.map((tr) => [tr.id, tr]));
    for (const m of movements) {
      const linkedTr = m.transfer_id ? transferById.get(m.transfer_id) : undefined;
      if (m.transfer_id) seenTransferIds.add(m.transfer_id);
      const meta = m.id ? webMeta.movementNotes[m.id] : undefined;
      const isVhpTransfer = linkedTr?.source === "vhp_sync";
      const noteText = linkedTr ? cleanTransferNote(linkedTr.doc_no, linkedTr.note) : (meta?.note ?? null);
      const actorRaw = isVhpTransfer
        ? null
        : (linkedTr?.created_by_username ?? meta?.actor_username ?? null);
      list.push({
        item_code: m.item_code,
        movement_date: m.movement_date,
        movement_kind: m.movement_kind,
        qty_in: m.qty_in,
        qty_out: m.qty_out,
        location: m.location,
        note: noteText || null,
        counterparty_store:
          m.counterparty_store && isWebStockStore(m.counterparty_store) ? m.counterparty_store : null,
        created_at: linkedTr?.created_at ?? meta?.created_at ?? null,
        actor_name: actorRaw,
        reconciled_by_movement_id: m.reconciled_by_movement_id ?? null,
      });
    }
    for (const tr of transfers) {
      if (tr.status !== "posted" || tr.reconciled_by_transfer_id || seenTransferIds.has(tr.id)) continue;
      const cleanTrNote = cleanTransferNote(tr.doc_no, tr.note);
      const trActor = tr.source === "vhp_sync" ? null : tr.created_by_username;
      if (tr.from_store === store) {
        list.push({
          item_code: tr.item_code,
          movement_date: tr.transfer_date,
          movement_kind: "transfer_out",
          qty_out: tr.qty,
          counterparty_store: tr.to_store,
          note: cleanTrNote || null,
          created_at: tr.created_at,
          actor_name: trActor,
        });
      } else if (tr.to_store === store) {
        list.push({
          item_code: tr.item_code,
          movement_date: tr.transfer_date,
          movement_kind: "transfer_in",
          qty_in: tr.qty,
          counterparty_store: tr.from_store,
          note: cleanTrNote || null,
          created_at: tr.created_at,
          actor_name: trActor,
        });
      }
    }
    return buildItemAutoNotesForDate(list, movementDate);
  }, [movements, transfers, store, movementDate, webMeta.movementNotes]);

  const autoNoteTitlesByCode = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of movements) {
      if (m.movement_date !== movementDate || m.movement_kind !== "out_vhp" || m.reconciled_by_movement_id || !m.id) {
        continue;
      }
      const fullNote = webMeta.movementNotes[m.id]?.pos_full_note?.trim();
      if (!fullNote) continue;
      map[m.item_code] = map[m.item_code] ? `${map[m.item_code]}\n${fullNote}` : fullNote;
    }
    return map;
  }, [movements, movementDate, webMeta.movementNotes]);

  const dayInTransferByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const tr of ingoingTransfersToday) {
      map.set(tr.item_code, (map.get(tr.item_code) ?? 0) + tr.qty);
    }
    return map;
  }, [ingoingTransfersToday]);

  const dayOutgoingByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const tr of outgoingTransfersTodayActive) {
      map.set(tr.item_code, (map.get(tr.item_code) ?? 0) + tr.qty);
    }
    return map;
  }, [outgoingTransfersTodayActive]);

  const activeTodayCodes = useMemo(() => {
    const set = new Set<string>();
    for (const item of orderedItems) {
      const code = item.item_code;
      const saved = savedDayTotalsByCode.get(code);
      const draft = drafts[code];
      const draftOut = Number(draft?.qtyOut || 0);
      if (
        (dayInByCode.get(code) ?? 0) > 0 ||
        (dayWipInByCode.get(code) ?? 0) > 0 ||
        (dayInTransferByCode.get(code) ?? 0) > 0 ||
        (dayOutgoingByCode.get(code) ?? 0) > 0 ||
        (dayVhpOutByCode.get(code) ?? 0) > 0 ||
        (saved?.qtyIn ?? 0) > 0 ||
        (saved?.qtyOut ?? 0) > 0 ||
        draftOut > 0
      ) {
        set.add(code);
      }
    }
    return set;
  }, [orderedItems, savedDayTotalsByCode, drafts, dayInByCode, dayWipInByCode, dayInTransferByCode, dayOutgoingByCode, dayVhpOutByCode]);

  const negativeStockCount = useMemo(
    () => orderedItems.filter((item) => (item.stock_akhir ?? 0) < 0).length,
    [orderedItems],
  );
  const activeTodayCount = activeTodayCodes.size;

  const rowMetricsByCode = useMemo(() => {
    const map = new Map<string, DailyInputRowMetrics>();
    for (const item of orderedItems) {
      const code = item.item_code;
      const saved = savedDayTotalsByCode.get(code);
      const draft = drafts[code];
      const draftOut = Number(draft?.qtyOut || 0);
      const inVal = showInColumn
        ? (dayInByCode.get(code) ?? 0)
        : isSemiFinishedPart
          ? (dayWipInByCode.get(code) ?? 0)
          : 0;
      map.set(code, {
        stock_awal: item.stock_awal ?? 0,
        in: inVal,
        in_transfer: dayInTransferByCode.get(code) ?? 0,
        out: (saved?.qtyOut ?? 0) + (dayVhpOutByCode.get(code) ?? 0) + (Number.isFinite(draftOut) && draftOut > 0 ? draftOut : 0),
        outgoing: dayOutgoingByCode.get(code) ?? 0,
        stock_akhir: item.stock_akhir ?? 0,
      });
    }
    return map;
  }, [
    orderedItems,
    savedDayTotalsByCode,
    drafts,
    showInColumn,
    isSemiFinishedPart,
    dayInByCode,
    dayWipInByCode,
    dayInTransferByCode,
    dayVhpOutByCode,
    dayOutgoingByCode,
  ]);

  const colValueOptions = useMemo(() => {
    const allMetrics = orderedItems.map(
      (item) =>
        rowMetricsByCode.get(item.item_code) ?? {
          stock_awal: 0,
          in: 0,
          in_transfer: 0,
          out: 0,
          outgoing: 0,
          stock_akhir: 0,
        },
    );
    return {
      stock_awal: collectColumnValueOptions(allMetrics, "stock_awal"),
      in: collectColumnValueOptions(allMetrics, "in"),
      in_transfer: collectColumnValueOptions(allMetrics, "in_transfer"),
      out: collectColumnValueOptions(allMetrics, "out"),
      outgoing: collectColumnValueOptions(allMetrics, "outgoing"),
      stock_akhir: collectColumnValueOptions(allMetrics, "stock_akhir"),
    };
  }, [orderedItems, rowMetricsByCode]);

  const activeColumnFilterCount = countActiveColumnFilters(columnFilters);

  const colLabels: Record<DailyInputFilterCol, string> = {
    stock_awal: `Stok ${prevEnd.short}`,
    in: showInColumn ? "IN" : "Produksi",
    in_transfer: "In Transfer",
    out: "OUT",
    outgoing: "Outgoing",
    stock_akhir: "Stok Akhir",
  };

  function handleColumnFilterChange(col: DailyInputFilterCol, next: ColumnFilterRule | undefined) {
    setColumnFilters((prev) => {
      const copy = { ...prev };
      if (!next || next.mode === "all") delete copy[col];
      else copy[col] = next;
      return copy;
    });
    setPage(1);
  }

  function handleColumnSortChange(next: DailyInputSort | null) {
    setColumnSort(next);
    setPage(1);
  }

  function resetAllColumnFilters() {
    setColumnFilters({});
    setColumnSort(null);
    setPage(1);
  }

  const filteredItems = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const base = orderedItems.filter((item) => {
      if (quickFilter === "negative" && (item.stock_akhir ?? 0) >= 0) return false;
      if (quickFilter === "active_today" && !activeTodayCodes.has(item.item_code)) return false;
      if (tokens.length === 0) return true;
      const hay = `${item.item_name} ${item.item_code}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
    return applyDailyInputFiltersAndSort(
      base,
      (item) =>
        rowMetricsByCode.get(item.item_code) ?? {
          stock_awal: 0,
          in: 0,
          in_transfer: 0,
          out: 0,
          outgoing: 0,
          stock_akhir: 0,
        },
      columnFilters,
      columnSort,
    );
  }, [orderedItems, quickFilter, activeTodayCodes, search, rowMetricsByCode, columnFilters, columnSort]);

  const paged = useMemo(
    () => paginateItems(filteredItems, page, PAGE_SIZE),
    [filteredItems, page],
  );

  const popupItem = rowPopup ? (itemByCode.get(rowPopup.itemCode) ?? null) : null;

  function openRowPopup(kind: RowPopupKind, itemCode: string) {
    if (kind === "in" && !showInColumn) return;
    setRowPopup({ kind, itemCode });
    setPopupAllMonth(false);
    setFeedback(null);
    setMultiLocCode(null);
    if (kind === "outgoing") {
      setTransferQty("");
      setTransferToStore("");
      setTransferDocNo("");
      setTransferNote("");
      setEditingTransfer(null);
    } else if (kind === "in") {
      setManualInQty("");
      setManualInNote("");
    }
  }

  function buildScaledWipIngredients(opt: WipSubrecipeOption, qtyVal: number) {
    const mult = Number.isFinite(qtyVal) && qtyVal > 0 ? qtyVal : 1;
    return opt.ingredients.map((ing) => ({
      itemCode: ing.itemCode,
      itemName: ing.itemName,
      unit: ing.unit,
      qtyPerUnit: ing.qtyPerUnit,
      qtyOut: formatScaledWipQty(ing.qtyPerUnit, mult),
    }));
  }

  async function ensureWipCatalogLoaded(): Promise<WipSubrecipeOption[]> {
    if (wipCatalogLoaded) return wipCatalog;
    setWipCatalogLoading(true);
    setWipCatalogError(null);
    try {
      const res = await getWipSubrecipesAction(store);
      if (!res.ok) {
        setWipCatalogError(res.error);
        return [];
      }
      setWipCatalog(res.recipes);
      setWipCatalogLoaded(true);
      return res.recipes;
    } finally {
      setWipCatalogLoading(false);
    }
  }

  function openWipModal(mode: "produce" | "opname", presetRecipeNo?: number | null) {
    if (readOnly || !isSemiFinishedPart) return;
    setWipModalError(null);
    setWipSearch("");
    const existing = presetRecipeNo ? wipCatalog.find((r) => r.recipeNo === presetRecipeNo) : null;
    const defaultQty = mode === "produce" ? "1" : "0";
    setWipModal({
      mode,
      recipeNo: existing?.recipeNo ?? presetRecipeNo ?? null,
      itemName: existing?.recipeName ?? "",
      unit: "Porsi",
      qty: defaultQty,
      note: "",
      ingredients: existing ? buildScaledWipIngredients(existing, Number(defaultQty)) : [],
    });
    void ensureWipCatalogLoaded().then((recipes) => {
      if (!presetRecipeNo) return;
      const found = recipes.find((r) => r.recipeNo === presetRecipeNo);
      if (!found) return;
      setWipModal((prev) =>
        prev && prev.recipeNo === presetRecipeNo
          ? {
              ...prev,
              itemName: found.recipeName,
              ingredients: buildScaledWipIngredients(found, Number(prev.qty || 1)),
            }
          : prev,
      );
    });
  }

  function handleSelectWipRecipe(recipeNoStr: string) {
    const num = Number(recipeNoStr);
    const opt = wipCatalog.find((r) => r.recipeNo === num) ?? null;
    setWipModal((prev) => {
      if (!prev) return prev;
      if (!opt) {
        return { ...prev, recipeNo: null, itemName: "", ingredients: [] };
      }
      const q = Number(prev.qty || 1);
      return {
        ...prev,
        recipeNo: opt.recipeNo,
        itemName: opt.recipeName,
        ingredients: buildScaledWipIngredients(opt, q),
      };
    });
  }

  function handleChangeWipQty(nextQty: string) {
    const q = Number(nextQty);
    setWipModal((prev) => {
      if (!prev) return prev;
      const mult = Number.isFinite(q) && q > 0 ? q : 0;
      return {
        ...prev,
        qty: nextQty,
        ingredients:
          prev.mode === "produce"
            ? prev.ingredients.map((ing) => ({
                ...ing,
                qtyOut: mult > 0 ? formatScaledWipQty(ing.qtyPerUnit, mult) : "0",
              }))
            : prev.ingredients,
      };
    });
  }

  function handleSubmitWipModal(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || !wipModal || !activeMonth) return;
    setWipModalError(null);
    if (!wipModal.recipeNo) {
      setWipModalError("Pilih barang setengah jadi dari daftar resep VHP terlebih dahulu.");
      return;
    }
    const qtyNum = Number(wipModal.qty);
    if (wipModal.mode === "opname") {
      if (!Number.isFinite(qtyNum) || qtyNum < 0) {
        setWipModalError("Stok awal tidak boleh negatif.");
        return;
      }
      startTransition(async () => {
        const res = await registerWipItemAction({
          store,
          periodMonth: activeMonth,
          recipeNo: wipModal.recipeNo!,
          itemName: wipModal.itemName.trim(),
          unit: wipModal.unit.trim() || "Porsi",
          stockAwal: qtyNum,
          changeNote: wipModal.note.trim() || null,
        });
        if (res.ok) {
          setFeedback({ ok: res.message });
          setWipModal(null);
          router.refresh();
        } else {
          setWipModalError(res.error);
        }
      });
      return;
    }

    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setWipModalError("Jumlah produksi harus lebih dari 0.");
      return;
    }
    const parsedIngs = wipModal.ingredients
      .map((ing) => ({
        itemCode: ing.itemCode,
        itemName: ing.itemName,
        unit: ing.unit,
        qtyOut: Number(ing.qtyOut),
      }))
      .filter((ing) => Number.isFinite(ing.qtyOut) && ing.qtyOut > 0);
    if (parsedIngs.length === 0) {
      setWipModalError("Minimal 1 bahan baku penyusun harus memiliki jumlah keluar lebih dari 0.");
      return;
    }
    startTransition(async () => {
      const res = await recordWipProductionAction({
        store,
        movementDate,
        recipeNo: wipModal.recipeNo!,
        itemName: wipModal.itemName.trim(),
        unit: wipModal.unit.trim() || "Porsi",
        qtyProduced: qtyNum,
        ingredients: parsedIngs,
        note: wipModal.note.trim() || null,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setWipModal(null);
        router.refresh();
      } else {
        setWipModalError(res.error);
      }
    });
  }

  function goToPage(nextPage: number) {
    setPage(nextPage);
    if (isFullscreen) {
      if (typeof scrollRef.current?.scrollTo === "function") scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    } else if (typeof scrollRef.current?.scrollIntoView === "function") {
      scrollRef.current.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }

  function patchDraft(itemCode: string, patch: Partial<RowDraft>) {
    if (readOnly) return;
    setPendingNegativeConfirm(false);
    setDrafts((prev) => {
      const next = { ...(prev[itemCode] ?? EMPTY_DRAFT), ...patch };
      if (
        !next.qtyIn &&
        !next.qtyOut &&
        next.selectedLocations.length === 0 &&
        !next.customLocation &&
        !next.note
      ) {
        const copy = { ...prev };
        delete copy[itemCode];
        return copy;
      }
      return { ...prev, [itemCode]: next };
    });
  }

  function clearDraftRow(itemCode: string) {
    if (readOnly) return;
    setPendingNegativeConfirm(false);
    setDrafts((prev) => {
      if (!(itemCode in prev)) return prev;
      const copy = { ...prev };
      delete copy[itemCode];
      return copy;
    });
    if (multiLocCode === itemCode) setMultiLocCode(null);
  }

  function toggleDraftLocation(itemCode: string, loc: string) {
    if (readOnly) return;
    const cur = drafts[itemCode] ?? EMPTY_DRAFT;
    const exists = cur.selectedLocations.includes(loc);
    patchDraft(itemCode, {
      selectedLocations: exists
        ? cur.selectedLocations.filter((x) => x !== loc)
        : [...cur.selectedLocations, loc],
    });
  }

  function handleQuickSelectLocation(itemCode: string, value: string) {
    if (readOnly) return;
    if (!value) {
      patchDraft(itemCode, { selectedLocations: [], customLocation: "" });
      return;
    }
    patchDraft(itemCode, { selectedLocations: [value], customLocation: "" });
  }

  function openAddItemModal() {
    if (readOnly || isPeriodLocked || isFutureMonth) return;
    setItemModalError(null);
    setMasterPickerOpen(true);
    setMasterQuery("");
    setMasterGroup("");
    setMasterResults([]);
    setMasterTotal(0);
    setMasterLoaded(false);
    setMasterError(null);
    setItemEditor(createEmptyAddItem());
    void runMasterSearch("", "");
  }

  async function runMasterSearch(nextQuery: string, nextGroup: string) {
    setMasterLoading(true);
    setMasterError(null);
    try {
      const res = await searchVhpMasterItemsAction({
        query: nextQuery,
        mainGroupNo: nextGroup ? Number(nextGroup) : null,
        limit: 20,
        offset: 0,
      });
      if (!res.ok) {
        setMasterError(res.error);
        setMasterResults([]);
        setMasterTotal(0);
      } else {
        setMasterResults(res.data.items);
        setMasterTotal(res.data.total);
      }
      setMasterLoaded(true);
    } finally {
      setMasterLoading(false);
    }
  }

  function handlePickMasterItem(m: VhpMasterItemRow) {
    setItemEditor((prev) =>
      prev
        ? {
            ...prev,
            itemCode: m.item_code,
            itemName: m.item_name,
            unit: m.unit ?? "",
            averagePrice: "",
            fromVhpMaster: true,
            masterContent: m.content > 0 ? m.content : 1,
          }
        : prev,
    );
    setMasterPickerOpen(false);
  }

  function openEditItemModal(item: HkItemRow) {
    if (readOnly || !activeMonth || !canModifyRecords) return;
    setItemModalError(null);
    setItemEditor({
      mode: "update",
      itemCode: item.item_code,
      itemName: item.item_name,
      unit: item.unit ?? "",
      stockAwal: String(item.stock_awal ?? 0),
      averagePrice: item.average_price !== null ? String(item.average_price) : "",
      changeNote: "",
      expectedVersion: webMeta.itemVersions[`${activeMonth}|${item.item_code}`] ?? null,
      currentClosing: item.stock_akhir ?? 0,
      deleteExpanded: false,
      deleteReason: "",
      deleteHasMovements: null,
    });
  }

  const currentCalendarMonth = /^\d{4}-\d{2}-\d{2}$/.test(todayIso) ? `${todayIso.slice(0, 7)}-01` : null;

  function handleOpenEmptyStoreMonth() {
    if (readOnly || !currentCalendarMonth || !webMeta.schemaReady) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await openHkWebMonth(currentCalendarMonth, store);
      if (res.ok) {
        setFeedback({ ok: res.message });
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handlePullPreviousSheet() {
    if (readOnly || !canEdit) return;
    setFeedback(null);
    setPullingSheet(true);
    startTransition(async () => {
      try {
        const res = await pullStoreSheetAndRefreshOpening(store);
        if (res.ok) {
          setFeedback({ ok: res.message });
          router.refresh();
        } else {
          setFeedback({ error: res.error });
        }
      } finally {
        setPullingSheet(false);
      }
    });
  }

  function handleSaveAll(allowNegative = false) {
    if (readOnly) return;
    setFeedback(null);
    if (isFutureMonth) {
      setFeedback({
        error: `Periode ${activeMonth ? monthNameId(activeMonth) : "masa depan"} belum memasuki bulan berjalan sehingga belum dapat diisi.`,
      });
      return;
    }
    if (!movementDate || movementDate < bounds.min || movementDate > bounds.max) {
      setFeedback({
        error: `Tanggal input harus berada di dalam bulan aktif (${formatDateID(bounds.min)} s.d. ${formatDateID(bounds.max)}).`,
      });
      return;
    }
    if (!canManualOut) {
      setFeedback({
        error:
          "Input OUT manual untuk departemen ini dikunci karena terisi otomatis dari penjualan kasir VHP. Gunakan Outgoing untuk kirim barang ke departemen lain.",
      });
      return;
    }
    const graceErr = validateDailyMovementDateWindow(movementDate, todayIso);
    if (graceErr) {
      setFeedback({ error: graceErr });
      return;
    }
    if (invalidNegativeInputs.length > 0) {
      setFeedback({
        error: `Angka Masuk/Keluar tidak boleh negatif pada: ${invalidNegativeInputs.slice(0, 3).join(", ")}${invalidNegativeInputs.length > 3 ? ` (+${invalidNegativeInputs.length - 3} lainnya)` : ""}.`,
      });
      return;
    }
    if (filledEntries.length === 0) {
      setFeedback({ error: "Isi angka Masuk atau Keluar minimal pada 1 barang dulu." });
      return;
    }
    if (missingLocationCount > 0) {
      setFeedback({ error: `Ada ${missingLocationCount} barang keluar yang belum memilih lokasi pemakaian.` });
      return;
    }
    if (!allowNegative && negativeEntries.length > 0) {
      setPendingNegativeConfirm(true);
      return;
    }

    const outKind = isOutlet ? "out_sales" : "out_usage";
    const entries: DailyMovementDraft[] = filledEntries.map(({ itemCode, draft }) => ({
      itemCode,
      qtyIn: Number(draft.qtyIn || 0),
      qtyOut: Number(draft.qtyOut || 0),
      location: formatLocationsSelection(draft.selectedLocations, draft.customLocation),
      note: draft.note.trim() || null,
      movementKind: Number(draft.qtyIn || 0) === 0 && Number(draft.qtyOut || 0) > 0 ? outKind : undefined,
    }));

    startTransition(async () => {
      const res = await recordHkDailyMovements({ store, movementDate, entries });
      if (res.ok) {
        const savedCodes = new Set(entries.map((entry) => entry.itemCode));
        setFeedback({ ok: res.message });
        setDrafts((prev) => {
          const next = { ...prev };
          for (const code of savedCodes) delete next[code];
          return next;
        });
        setMultiLocCode(null);
        setPendingNegativeConfirm(false);
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleSendTransfer(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    if (!dayCanInput) {
      setFeedback({ error: `Tanggal ${formatDateID(movementDate)} tidak dapat diisi.` });
      return;
    }
    const targetItemCode = rowPopup?.kind === "outgoing" ? rowPopup.itemCode : "";
    if (!targetItemCode) {
      setFeedback({ error: "Pilih barang yang akan ditransfer terlebih dahulu." });
      return;
    }
    if (!transferToStore) {
      setFeedback({ error: "Pilih departemen tujuan transfer terlebih dahulu." });
      return;
    }
    const qtyNum = Number(transferQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setFeedback({ error: "Jumlah transfer harus lebih dari 0." });
      return;
    }
    const destStore = transferToStore;
    startTransition(async () => {
      const res = await createWebStockTransfer({
        fromStore: store,
        toStore: destStore,
        transferDate: movementDate,
        itemCode: targetItemCode,
        qty: qtyNum,
        docNo: transferDocNo.trim() || null,
        note: transferNote.trim() || null,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setTransferQty("");
        setTransferDocNo("");
        setTransferNote("");
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleSaveTransferAction(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || !editingTransfer || !canModifyRecords) return;
    setFeedback(null);
    const noteErr = validateChangeNote(
      editingTransfer.changeNote,
      editingTransfer.mode === "cancel" ? "Alasan pembatalan transfer" : "Alasan koreksi transfer",
    );
    if (noteErr) {
      setFeedback({ error: noteErr });
      return;
    }
    const qtyNum = editingTransfer.mode === "update" ? Number(editingTransfer.qty) : null;
    if (editingTransfer.mode === "update" && (!Number.isFinite(qtyNum) || (qtyNum ?? 0) <= 0)) {
      setFeedback({ error: "Jumlah transfer harus lebih dari 0." });
      return;
    }
    startTransition(async () => {
      const res = await updateOrCancelWebStockTransfer({
        transferId: editingTransfer.id,
        expectedVersion: editingTransfer.version,
        action: editingTransfer.mode,
        qty: qtyNum,
        docNo: editingTransfer.mode === "update" ? editingTransfer.docNo.trim() || null : null,
        note: editingTransfer.mode === "update" ? editingTransfer.note.trim() || null : null,
        changeNote: editingTransfer.changeNote.trim(),
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setEditingTransfer(null);
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleSaveManualIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    if (!dayCanInput) {
      setFeedback({ error: `Tanggal ${formatDateID(movementDate)} tidak dapat diisi.` });
      return;
    }
    const targetItemCode = rowPopup?.kind === "in" ? rowPopup.itemCode : "";
    if (!targetItemCode) {
      setFeedback({ error: "Pilih barang yang masuk terlebih dahulu." });
      return;
    }
    const qtyNum = Number(manualInQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setFeedback({ error: "Jumlah masuk harus lebih dari 0." });
      return;
    }
    startTransition(async () => {
      const res = await recordHkDailyMovements({
        store,
        movementDate,
        entries: [
          {
            itemCode: targetItemCode,
            qtyIn: qtyNum,
            qtyOut: 0,
            location: "",
            note: manualInNote.trim() || null,
            movementKind: "in_manual",
          },
        ],
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setManualInQty("");
        setManualInNote("");
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleReconcileWithVhp(manualMovementId: string, vhpMovementId: string) {
    if (readOnly || !canModifyRecords) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await reconcileManualInWithVhp({
        store,
        manualMovementId,
        vhpMovementId,
        changeNote: "Cocokkan masuk manual dengan data Receiving VHP",
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleReconcileOutWithVhp(manualMovementId: string, vhpMovementId: string) {
    if (readOnly || !canModifyRecords) return;
    setFeedback(null);
    setHistoryModalError(null);
    startTransition(async () => {
      try {
        const res = await reconcileManualOutWithVhpAction({
          store,
          manualMovementId,
          vhpMovementId,
          changeNote: "Cocokkan keluar manual dengan data OUT Kasir VHP",
        });
        if (res.ok) {
          if (editing?.id === manualMovementId) setEditing(null);
          if (confirmDeleteId === manualMovementId) {
            setConfirmDeleteId(null);
            setDeleteMovementReason("");
          }
          setFeedback({ ok: res.message });
          router.refresh();
        } else {
          setFeedback({ error: res.error });
          setHistoryModalError(res.error);
        }
      } catch {
        const msg = "Gagal mencocokkan catatan keluar manual dengan OUT Kasir VHP. Coba lagi.";
        setFeedback({ error: msg });
        setHistoryModalError(msg);
      }
    });
  }

  function handleReconcileTransferWithVhp(manualTransferId: string, vhpTransferId: string) {
    if (readOnly || !canModifyRecords) return;
    setFeedback(null);
    startTransition(async () => {
      try {
        const res = await reconcileManualTransferWithVhpAction({
          manualTransferId,
          vhpTransferId,
          changeNote: "Cocokkan transfer manual dengan transfer otomatis VHP",
        });
        if (res.ok) {
          if (editingTransfer?.id === manualTransferId) setEditingTransfer(null);
          setFeedback({ ok: res.message });
          router.refresh();
        } else {
          setFeedback({ error: res.error });
        }
      } catch {
        setFeedback({ error: "Gagal mencocokkan transfer manual dengan transfer VHP. Coba lagi." });
      }
    });
  }

  function startEditMovement(m: HkMovementRow) {
    if (readOnly || !m.id || !canModifyRecords) return;
    setHistoryModalError(null);
    setConfirmDeleteId(null);
    setDeleteMovementReason("");
    const parsedLoc = parseLocationsSelection(m.location, storeLocations);
    const note = webMeta.movementNotes[m.id]?.note ?? "";
    setEditing({
      id: m.id,
      itemName: itemByCode.get(m.item_code)?.item_name ?? m.item_code,
      movementKind: m.movement_kind ?? null,
      movementDate: m.movement_date,
      qtyIn: m.qty_in ? String(m.qty_in) : "",
      qtyOut: m.qty_out ? String(m.qty_out) : "",
      selectedLocations: parsedLoc.selected,
      customLocation: parsedLoc.custom,
      note,
      changeNote: "",
    });
  }

  function handleSaveEdit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || !editing || !canModifyRecords) return;
    setHistoryModalError(null);
    const noteErr = validateChangeNote(editing.changeNote, "Alasan perubahan transaksi");
    if (noteErr) {
      setHistoryModalError(noteErr);
      return;
    }
    const qtyInNum = Number(editing.qtyIn || 0);
    const qtyOutNum = Number(editing.qtyOut || 0);
    const formattedLocation = formatLocationsSelection(editing.selectedLocations, editing.customLocation);
    if (qtyOutNum > 0 && !formattedLocation) {
      setHistoryModalError("Lokasi tujuan wajib diisi bila jumlah barang keluar lebih dari 0.");
      return;
    }
    startTransition(async () => {
      const res = await updateHkMovement({
        id: editing.id,
        movementDate: editing.movementDate,
        qtyIn: qtyInNum,
        qtyOut: qtyOutNum,
        location: formattedLocation,
        note: editing.note.trim() || null,
        changeNote: editing.changeNote.trim(),
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setEditing(null);
        setHistoryModalError(null);
        router.refresh();
      } else {
        setHistoryModalError(res.error);
      }
    });
  }

  function handleDeleteMovement(id: string) {
    if (readOnly || !canModifyRecords) return;
    setHistoryModalError(null);
    const noteErr = validateChangeNote(deleteMovementReason, "Alasan penghapusan transaksi");
    if (noteErr) {
      setHistoryModalError(noteErr);
      return;
    }
    startTransition(async () => {
      const res = await deleteHkMovement(id, deleteMovementReason.trim());
      if (res.ok) {
        setFeedback({ ok: res.message });
        setConfirmDeleteId(null);
        setDeleteMovementReason("");
        setHistoryModalError(null);
        router.refresh();
      } else {
        setHistoryModalError(res.error);
      }
    });
  }

  function handleSaveItem(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || !activeMonth || !itemEditor || isPeriodLocked || isFutureMonth) return;
    if (itemEditor.mode === "update" && !canModifyRecords) return;
    setItemModalError(null);

    if (itemEditor.mode === "update") {
      const noteErr = validateChangeNote(itemEditor.changeNote, "Catatan / alasan perubahan");
      if (noteErr) {
        setItemModalError(noteErr);
        return;
      }
    } else {
      if (!itemEditor.fromVhpMaster || !itemEditor.itemCode.trim()) {
        setItemModalError(
          "Pilih barang dari Master Barang VHP terlebih dahulu. Jika belum ada, minta Pak Trian daftarkan dulu di VHP.",
        );
        return;
      }
      if (itemEditor.changeNote.trim().length > 300) {
        setItemModalError("Catatan penambahan barang maksimal 300 karakter.");
        return;
      }
    }

    startTransition(async () => {
      const useVhpMasterAction =
        itemEditor.mode === "create" && itemEditor.fromVhpMaster && itemEditor.averagePrice.trim() === "";
      const res = useVhpMasterAction
        ? await addItemFromVhpMasterAction({
            store,
            periodMonth: activeMonth,
            itemCode: itemEditor.itemCode,
            stockAwal: Number(itemEditor.stockAwal || 0),
            priceSource: "none",
            changeNote: itemEditor.changeNote.trim() || null,
          })
        : await saveHkWebItem({
            store,
            periodMonth: activeMonth,
            mode: itemEditor.mode,
            itemCode: itemEditor.itemCode,
            itemName: itemEditor.itemName,
            unit: itemEditor.unit,
            stockAwal: Number(itemEditor.stockAwal || 0),
            averagePrice: itemEditor.averagePrice.trim() === "" ? null : Number(itemEditor.averagePrice),
            expectedVersion: itemEditor.mode === "update" ? itemEditor.expectedVersion : null,
            changeNote: itemEditor.changeNote.trim() || null,
          });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setItemModalError(null);
        setItemEditor(null);
        router.refresh();
      } else {
        setItemModalError(res.error);
      }
    });
  }

  function handleDeleteEditedItem(forceWithMovements = false) {
    if (readOnly || !activeMonth || !itemEditor || itemEditor.mode !== "update" || !canModifyRecords) return;
    setItemModalError(null);
    const noteErr = validateChangeNote(itemEditor.deleteReason, "Alasan penghapusan barang");
    if (noteErr) {
      setItemModalError(noteErr);
      return;
    }

    startTransition(async () => {
      const res = await deleteHkWebItem({
        store,
        periodMonth: activeMonth,
        itemCode: itemEditor.itemCode,
        forceWithMovements,
        changeNote: itemEditor.deleteReason.trim(),
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setItemModalError(null);
        setItemEditor(null);
        router.refresh();
      } else {
        if (res.hasMovementsCount && res.hasMovementsCount > 0) {
          setItemEditor((prev) =>
            prev ? { ...prev, deleteHasMovements: res.hasMovementsCount ?? null } : prev,
          );
        }
        setItemModalError(res.error);
      }
    });
  }

  return (
    <div className="space-y-4">
      {!webMeta.schemaReady && webMeta.schemaMessage && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-amber-950">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-6 w-6 shrink-0 text-amber-700" aria-hidden />
            <div>
              <p className="text-lg font-bold">Fitur input stok web belum aktif di database</p>
              <p className="mt-1 text-base">{webMeta.schemaMessage}</p>
            </div>
          </div>
        </div>
      )}

      {!readOnly && suggestedMonth && webMeta.schemaReady && (
        <div
          role="status"
          className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-slate-900"
        >
          <div className="flex items-center gap-3">
            <RefreshCw className="h-6 w-6 shrink-0 animate-spin text-blue-700" aria-hidden />
            <div>
              <p className="text-xl font-bold text-navy-900">
                {`Menyiapkan bulan ${monthNameId(suggestedMonth)} otomatis (${storeShort})...`}
              </p>
              <p className="mt-1 text-base text-slate-700">
                Stok akhir {activeMonth ? monthNameId(activeMonth) : "bulan sebelumnya"} ({items.length} barang) sedang
                disalin otomatis menjadi stok awal {monthNameId(suggestedMonth)}. Tunggu sebentar, lembar input akan
                langsung muncul.
              </p>
            </div>
          </div>
        </div>
      )}

      {!isFullscreen && feedback?.ok && (
        <div
          role="status"
          className="flex items-center justify-between gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-3.5 text-base font-bold text-emerald-800"
        >
          <span className="flex items-center gap-2.5">
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
            {feedback.ok}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
      )}
      {!isFullscreen && feedback?.error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-5 py-3.5 text-base font-bold text-rose-800"
        >
          <span className="flex items-center gap-2.5">
            <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
            {feedback.error}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
      )}

      {!isWebMonth ? (
        !readOnly && suggestedMonth && webMeta.schemaReady ? null : (
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <Lock className="mt-1 h-6 w-6 shrink-0 text-slate-500" aria-hidden />
                <div>
                  <h3 className="text-xl font-bold text-slate-900">
                    {activeMonth ? `${monthNameId(activeMonth)} adalah arsip Google Sheet` : "Belum ada bulan stok web"}
                  </h3>
                  <p className="mt-1 text-base text-slate-600">
                    {activeMonth
                      ? "Data bulan arsip terkunci supaya angka akhir bulan sebelumnya tidak berubah. Untuk melihat catatan harian lewat web, pindah ke bulan aktif."
                      : readOnly
                        ? "Divisi ini belum memiliki bulan stok aktif di web."
                        : "Divisi ini belum memiliki bulan stok aktif di web. Tekan tombol buka bulan berjalan untuk mulai mencatat barang dan mutasi harian."}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {!readOnly && canEdit && prevSheetMonth && (
                  <button
                    type="button"
                    disabled={pending || pullingSheet}
                    onClick={handlePullPreviousSheet}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-5 w-5 ${pullingSheet ? "animate-spin" : ""}`} aria-hidden />
                    {pullingSheet ? `Menarik ${monthShortId(prevSheetMonth)}...` : `Tarik Final ${monthShortId(prevSheetMonth)}`}
                  </button>
                )}
                {!readOnly && months.length === 0 && webMeta.schemaReady && currentCalendarMonth && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={handleOpenEmptyStoreMonth}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2.5 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                  >
                    <Plus className="h-5 w-5" aria-hidden />
                    {pending ? "Membuka..." : `Buka ${monthNameId(currentCalendarMonth)}`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAuditModal(true)}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-100"
                >
                  <ShieldCheck className="h-5 w-5 text-navy-700" aria-hidden />
                  {`Log Permanen (${auditCount})`}
                </button>
                {firstWebMonth && (
                  <button
                    type="button"
                    onClick={() => router.push(`/data-sheets?tab=${activeTab}${partQuery}&hk=${firstWebMonth}`, { scroll: false })}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2.5 text-base font-bold text-white hover:bg-navy-900"
                  >
                    Pindah ke {monthNameId(firstWebMonth)}
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      ) : isFutureMonth && periodWindow ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <Lock className="mt-1 h-6 w-6 shrink-0 text-slate-600" aria-hidden />
              <div>
                <h3 className="text-xl font-bold text-slate-900">
                  {activeMonth ? `${monthNameId(activeMonth)} belum dimulai` : "Periode masa depan belum dimulai"}
                </h3>
                <p className="mt-1 text-base text-slate-600">
                  {`Input stok dan penambahan barang baru baru dibuka saat memasuki bulan berjalan (${formatDateID(periodWindow.monthStart)}).`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowAuditModal(true)}
                className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-100"
              >
                <ShieldCheck className="h-5 w-5 text-navy-700" aria-hidden />
                {`Log Permanen (${auditCount})`}
              </button>
              {firstWebMonth && firstWebMonth !== activeMonth && (
                <button
                  type="button"
                  onClick={() => router.push(`/data-sheets?tab=${activeTab}${partQuery}&hk=${firstWebMonth}`, { scroll: false })}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2.5 text-base font-bold text-white hover:bg-navy-900"
                >
                  Pindah ke {monthNameId(firstWebMonth)}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={
            isFullscreen
              ? "fixed inset-0 z-50 flex flex-col bg-slate-100"
              : "flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm"
          }
        >
          {/* Bilah kontrol atas */}
          <div className={`shrink-0 border-b border-slate-200 bg-white px-5 py-4 shadow-sm ${isFullscreen ? "" : "rounded-t-2xl"}`}>
            <div className="w-full space-y-3.5">
              {/* Baris 1: Judul besar, patokan stok akhir bulan lalu, dan tombol aksi */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="text-lg font-bold text-slate-900 sm:text-xl">
                      {`Lembar Harian Stok ${storeShort} (${activeMonth ? monthNameId(activeMonth) : ""})`}
                    </h3>
                    <span className="rounded-full bg-slate-100 px-3 py-0.5 text-sm font-bold text-slate-700">
                      {orderedItems.length} barang
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-slate-600">
                    Stok awal diambil dari stok terakhir{" "}
                    <strong className="text-slate-900">{prevEnd.full}</strong>.
                    {readOnly
                      ? " Mode baca-saja (hanya lihat data, tidak dapat mengisi atau mengubah)."
                      : periodWindow?.inputMinDate && periodWindow?.inputMaxDate
                        ? ` Bisa diisi untuk tanggal ${formatDateID(periodWindow.inputMinDate)} sampai ${formatDateID(periodWindow.inputMaxDate)}.`
                        : ""}
                    {!readOnly && canModifyRecords ? " Ikon pensil untuk koreksi atau opname." : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!readOnly && isSemiFinishedPart && (
                    <>
                      <button
                        type="button"
                        disabled={pending || !webMeta.schemaReady || !dayCanInput}
                        onClick={() => openWipModal("produce")}
                        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-navy-800 px-4 py-2 text-sm font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                      >
                        <Plus className="h-4 w-4" aria-hidden />
                        Catat Produksi Setengah Jadi
                      </button>
                      <button
                        type="button"
                        disabled={pending || !webMeta.schemaReady}
                        onClick={() => openWipModal("opname")}
                        className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-700 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <Package className="h-4 w-4" aria-hidden />
                        Opname Awal Setengah Jadi
                      </button>
                    </>
                  )}
                  {!readOnly && !isSemiFinishedPart && (
                    <button
                      type="button"
                      disabled={pending || !webMeta.schemaReady}
                      onClick={openAddItemModal}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <Plus className="h-5 w-5" aria-hidden />
                      Tambah Barang
                    </button>
                  )}
                  {/* Actions used now and then sit behind one button so the daily job (type, save) stands out. */}
                  <details ref={moreMenuRef} className="relative">
                    <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-base font-bold text-slate-800 hover:bg-slate-100 [&::-webkit-details-marker]:hidden">
                      <MoreHorizontal className="h-5 w-5" aria-hidden />
                      Lainnya
                    </summary>
                    <div className="max-sm:fixed max-sm:left-3 max-sm:right-3 max-sm:bottom-20 max-sm:w-auto sm:absolute sm:right-0 sm:w-64 z-40 mt-2 flex flex-col gap-1 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                      <button
                        type="button"
                        onClick={() => {
                          closeMoreMenu();
                          setHistoryModalError(null);
                          setShowHistoryModal(true);
                        }}
                        title={`Riwayat transaksi harian (${dayHistoryCount} di tanggal ini, ${movements.length} di bulan ini)`}
                        className={MORE_ITEM_CLASS}
                      >
                        <History className="h-5 w-5 text-navy-700" aria-hidden />
                        {`Riwayat (${dayHistoryCount})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMoreMenu();
                          setShowAuditModal(true);
                        }}
                        title="Lihat log audit permanen (tidak dapat dihapus lewat aplikasi)"
                        className={MORE_ITEM_CLASS}
                      >
                        <ShieldCheck className="h-5 w-5 text-navy-700" aria-hidden />
                        {`Log Permanen (${auditCount})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMoreMenu();
                          setIsFullscreen((v) => !v);
                        }}
                        className={MORE_ITEM_CLASS}
                      >
                        {isFullscreen ? (
                          <>
                            <Minimize2 className="h-5 w-5 text-navy-700" aria-hidden />
                            Tutup Layar Penuh
                          </>
                        ) : (
                          <>
                            <Maximize2 className="h-5 w-5 text-navy-700" aria-hidden />
                            Layar Penuh
                          </>
                        )}
                      </button>
                      {!readOnly && canEdit && prevSheetMonth && (
                        <button
                          type="button"
                          disabled={pending || pullingSheet}
                          onClick={() => {
                            closeMoreMenu();
                            handlePullPreviousSheet();
                          }}
                          title={`Tarik ulang Google Sheet ${monthNameId(prevSheetMonth)} lalu perbarui Stok ${prevEnd.short} untuk barang yang belum di-opname manual`}
                          className={MORE_ITEM_CLASS}
                        >
                          <RefreshCw className={`h-5 w-5 text-blue-700 ${pullingSheet ? "animate-spin" : ""}`} aria-hidden />
                          {pullingSheet
                            ? `Menarik ${monthShortId(prevSheetMonth)}...`
                            : `Tarik Final ${monthShortId(prevSheetMonth)}`}
                        </button>
                      )}
                    </div>
                  </details>
                </div>
              </div>

              {isFullscreen && feedback?.ok && (
                <div
                  role="status"
                  className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-base font-bold text-emerald-800"
                >
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
                    {feedback.ok}
                  </span>
                  <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
                    <X className="h-5 w-5" aria-hidden />
                  </button>
                </div>
              )}
              {isFullscreen && feedback?.error && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-base font-bold text-rose-800"
                >
                  <span className="flex items-center gap-2">
                    <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
                    {feedback.error}
                  </span>
                  <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
                    <X className="h-5 w-5" aria-hidden />
                  </button>
                </div>
              )}

              {!readOnly && isWebMonth && !dayCanInput && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-800"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden />
                  <span>
                    {periodWindow?.inputMinDate && periodWindow?.inputMaxDate
                      ? `Tanggal ${formatDateID(movementDate)} hanya bisa dilihat. Pengisian terbuka untuk ${formatDateID(periodWindow.inputMinDate)} sampai ${formatDateID(periodWindow.inputMaxDate)}.`
                      : `Tanggal ${formatDateID(movementDate)} hanya bisa dilihat.`}
                  </span>
                </div>
              )}

              {showInColumn && !readOnly && duplicateWarningCount > 0 && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950"
                >
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
                    {`Ada ${duplicateWarningCount} catatan Masuk Manual yang mirip dengan Receiving VHP. Klik angka IN pada barang bertanda kuning untuk mencocokkan.`}
                  </span>
                  {Array.from(duplicateItemCodes)[0] && (
                    <button
                      type="button"
                      onClick={() => openRowPopup("in", Array.from(duplicateItemCodes)[0])}
                      className="rounded-lg bg-amber-700 px-3 py-1 text-xs font-bold text-white hover:bg-amber-800"
                    >
                      Cek Sekarang
                    </button>
                  )}
                </div>
              )}

              {!readOnly && transferDuplicateWarningCount > 0 && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950"
                >
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
                    {`Ada ${transferDuplicateWarningCount} catatan Outgoing manual yang mirip dengan Transfer VHP. Klik angka Outgoing pada barang bertanda kuning untuk mencocokkan.`}
                  </span>
                  {Array.from(transferDuplicateItemCodes)[0] && (
                    <button
                      type="button"
                      onClick={() => openRowPopup("outgoing", Array.from(transferDuplicateItemCodes)[0])}
                      className="rounded-lg bg-amber-700 px-3 py-1 text-xs font-bold text-white hover:bg-amber-800"
                    >
                      Cek Outgoing
                    </button>
                  )}
                </div>
              )}

              {!readOnly && outDuplicateWarningCount > 0 && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950"
                >
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
                    {`Ada ${outDuplicateWarningCount} catatan Keluar Manual yang mirip dengan OUT Kasir VHP. Buka Riwayat untuk mencocokkan agar stok tidak terpotong ganda.`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryScope("month");
                      setHistorySearch("");
                      setHistoryModalError(null);
                      setShowHistoryModal(true);
                    }}
                    className="rounded-lg bg-amber-700 px-3 py-1 text-xs font-bold text-white hover:bg-amber-800"
                  >
                    Cek di Riwayat
                  </button>
                </div>
              )}

              {/* Baris 2: Pemilih tanggal besar, pencarian, & filter */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/80 p-1.5">
                  <button
                    type="button"
                    disabled={!prevDate}
                    onClick={() => prevDate && changeMovementDate(prevDate)}
                    aria-label="Tanggal sebelumnya"
                    title={
                      prevDate
                        ? `Pindah ke ${formatDateID(prevDate)}`
                        : `Sudah di tanggal pertama bulan ini (${formatDateID(dayView.viewMinDate)})`
                    }
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-base font-bold text-slate-800 shadow-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-5 w-5" aria-hidden />
                    <span className="hidden sm:inline">Tgl Sebelumnya</span>
                  </button>
                  <div className="inline-flex items-center gap-2 px-2 text-base font-bold text-navy-900">
                    <CalendarDays className="h-5 w-5 text-blue-700" aria-hidden />
                    <DateInputID
                      value={movementDate}
                      min={dayView.viewMinDate}
                      max={dayView.viewMaxDate}
                      aria-label="Tanggal input stok"
                      onChange={(nextIso) => {
                        if (nextIso) changeMovementDate(nextIso);
                      }}
                      className="w-[162px] border-blue-300 text-base font-bold"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!nextDate}
                    onClick={() => nextDate && changeMovementDate(nextDate)}
                    aria-label="Tanggal berikutnya"
                    title={
                      nextDate
                        ? `Pindah ke ${formatDateID(nextDate)}`
                        : `Sudah di batas tanggal terbaru (${formatDateID(dayView.viewMaxDate)})`
                    }
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-base font-bold text-slate-800 shadow-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <span className="hidden sm:inline">Tgl Berikutnya</span>
                    <ChevronRight className="h-5 w-5" aria-hidden />
                  </button>
                </div>

                {movementDate !== todayIso && todayIso >= dayView.viewMinDate && todayIso <= dayView.viewMaxDate && (
                  <button
                    type="button"
                    onClick={() => changeMovementDate(todayIso)}
                    className="min-h-11 rounded-xl border border-navy-800/30 bg-white px-3.5 py-2 text-sm font-bold text-navy-800 shadow-sm transition hover:bg-navy-50"
                  >
                    Hari Ini
                  </button>
                )}

                <div className="relative min-w-[220px] flex-1 max-w-md">
                  <Search className="pointer-events-none absolute left-3.5 top-3.5 h-5 w-5 text-slate-400" aria-hidden />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Cari nama atau kode barang..."
                    aria-label="Cari nama atau kode barang"
                    className="min-h-12 w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-11 pr-10 text-base font-medium focus:border-blue-600 focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setPage(1);
                      }}
                      aria-label="Hapus pencarian"
                      className="absolute right-3 top-3.5 rounded p-0.5 text-slate-400 hover:text-slate-700"
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Saringan cepat barang">
                  <button
                    type="button"
                    onClick={() => {
                      setQuickFilter("all");
                      setPage(1);
                    }}
                    aria-pressed={quickFilter === "all"}
                    className={`min-h-10 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      quickFilter === "all"
                        ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    Semua
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickFilter("negative");
                      setPage(1);
                    }}
                    aria-pressed={quickFilter === "negative"}
                    className={`min-h-10 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      quickFilter === "negative"
                        ? "border-rose-700 bg-rose-700 text-white shadow-sm"
                        : negativeStockCount > 0
                          ? "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {`Stok Minus (${negativeStockCount})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickFilter("active_today");
                      setPage(1);
                    }}
                    aria-pressed={quickFilter === "active_today"}
                    className={`min-h-10 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      quickFilter === "active_today"
                        ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {`Ada Transaksi Hari Ini (${activeTodayCount})`}
                  </button>
                </div>
              </div>

              {/* Chip filter kolom ala Excel (termasuk shortcut cepat untuk mobile & desktop) */}
              {(activeColumnFilterCount > 0 || columnSort !== null) && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs">
                  <span className="font-bold text-blue-900">Filter Kolom Aktif:</span>
                  {(Object.entries(columnFilters) as [DailyInputFilterCol, ColumnFilterRule | undefined][])
                    .filter(([, rule]) => isColumnFilterActive(rule))
                    .map(([col, rule]) => (
                      <span
                        key={col}
                        className="inline-flex items-center gap-1 rounded-full border border-blue-300 bg-white px-2.5 py-0.5 font-semibold text-blue-900"
                      >
                        {describeColumnFilter(colLabels[col], rule!)}
                        <button
                          type="button"
                          onClick={() => handleColumnFilterChange(col, undefined)}
                          aria-label={`Hapus filter ${colLabels[col]}`}
                          className="rounded-full p-0.5 text-blue-500 hover:bg-blue-100 hover:text-blue-900"
                        >
                          <X className="h-3 w-3" aria-hidden />
                        </button>
                      </span>
                    ))}
                  {columnSort && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 font-semibold text-slate-800">
                      {`Urut ${colLabels[columnSort.col]} (${columnSort.dir === "desc" ? "Terbesar" : "Terkecil"})`}
                      <button
                        type="button"
                        onClick={() => handleColumnSortChange(null)}
                        aria-label="Hapus pengurutan kolom"
                        className="rounded-full p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        <X className="h-3 w-3" aria-hidden />
                      </button>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={resetAllColumnFilters}
                    className="ml-auto rounded-lg border border-blue-300 bg-white px-2.5 py-1 font-bold text-blue-800 hover:bg-blue-100"
                  >
                    Reset Filter Kolom
                  </button>
                </div>
              )}

              {/* Kontrol filter kolom cepat untuk layar ponsel (saat header tabel desktop tersembunyi) */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 md:hidden" aria-label="Filter kolom cepat ponsel">
                {(showInColumn || isSemiFinishedPart) && (
                  <button
                    type="button"
                    onClick={() =>
                      handleColumnFilterChange("in", columnFilters.in?.mode === "gt_zero" ? undefined : { mode: "gt_zero" })
                    }
                    aria-pressed={columnFilters.in?.mode === "gt_zero"}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                      columnFilters.in?.mode === "gt_zero"
                        ? "border-emerald-700 bg-emerald-700 text-white"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    {showInColumn ? "IN > 0" : "Produksi > 0"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    handleColumnFilterChange(
                      "in_transfer",
                      columnFilters.in_transfer?.mode === "gt_zero" ? undefined : { mode: "gt_zero" },
                    )
                  }
                  aria-pressed={columnFilters.in_transfer?.mode === "gt_zero"}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                    columnFilters.in_transfer?.mode === "gt_zero"
                      ? "border-blue-700 bg-blue-700 text-white"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  In Transfer &gt; 0
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleColumnFilterChange("out", columnFilters.out?.mode === "gt_zero" ? undefined : { mode: "gt_zero" })
                  }
                  aria-pressed={columnFilters.out?.mode === "gt_zero"}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                    columnFilters.out?.mode === "gt_zero"
                      ? "border-rose-700 bg-rose-700 text-white"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  OUT &gt; 0
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleColumnFilterChange(
                      "outgoing",
                      columnFilters.outgoing?.mode === "gt_zero" ? undefined : { mode: "gt_zero" },
                    )
                  }
                  aria-pressed={columnFilters.outgoing?.mode === "gt_zero"}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                    columnFilters.outgoing?.mode === "gt_zero"
                      ? "border-blue-700 bg-blue-700 text-white"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  Outgoing &gt; 0
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleColumnFilterChange(
                      "stock_akhir",
                      columnFilters.stock_akhir?.mode === "non_zero" ? undefined : { mode: "non_zero" },
                    )
                  }
                  aria-pressed={columnFilters.stock_akhir?.mode === "non_zero"}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                    columnFilters.stock_akhir?.mode === "non_zero"
                      ? "border-navy-800 bg-navy-800 text-white"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  Stok ≠ 0
                </button>
              </div>
            </div>
          </div>

          {/* Area tabel harian tunggal (Stok Awal | IN | In Transfer | OUT | TRANSFER OUT | Stok Akhir | Catatan) */}
          <div
            ref={scrollRef}
            className={isFullscreen ? "flex-1 overflow-auto px-4 py-3" : "scroll-mt-4"}
          >
            <div
              className={
                isFullscreen
                  ? "min-w-full w-fit rounded-2xl border border-slate-200 bg-white shadow-sm"
                  : "w-full overflow-x-auto min-[1440px]:overflow-visible"
              }
            >
              {paged.pageItems.length === 0 ? (
                <div className="p-12 text-center text-lg font-medium text-slate-600">
                  {isSemiFinishedPart && orderedItems.length === 0
                    ? readOnly
                      ? "Belum ada Barang Setengah Jadi di bulan ini."
                      : "Belum ada Barang Setengah Jadi di bulan ini. Klik 'Opname Awal Setengah Jadi' atau 'Catat Produksi Setengah Jadi' untuk mulai mencatat (contoh: Dough Pizza)."
                    : "Tidak ada barang yang cocok dengan filter saat ini."}
                </div>
              ) : (
                <>
                  {/* Tampilan Desktop: Tabel Harian Tunggal */}
                  <table className="table-daily-input hidden min-w-[980px] w-full border-collapse text-left md:table">
                    <thead className="sticky top-0 z-20 border-b-2 border-slate-200 bg-slate-100">
                      <tr className="divide-x divide-slate-200">
                        <th className="w-10 text-center !text-xs !font-bold">No</th>
                        <th className="w-28 max-w-[120px] !text-xs !font-bold">Article No</th>
                        <th className="min-w-[180px] !text-xs !font-bold">Nama Barang</th>
                        <th className="w-20 whitespace-nowrap !text-xs !font-bold">Satuan</th>
                        <th className="w-24 text-right !text-xs !font-bold">
                          <span className="inline-flex items-center justify-end">
                            {`Stok ${prevEnd.short}`}
                            <ExcelColumnFilterButton
                              col="stock_awal"
                              label={`Stok ${prevEnd.short}`}
                              allowNegative
                              rule={columnFilters.stock_awal}
                              sort={columnSort}
                              options={colValueOptions.stock_awal}
                              onChangeRule={handleColumnFilterChange}
                              onChangeSort={handleColumnSortChange}
                            />
                          </span>
                        </th>
                        {showInColumn && (
                          <th className="w-24 text-center !text-xs !font-bold !text-emerald-800">
                            <span className="inline-flex items-center justify-center">
                              IN
                              <ExcelColumnFilterButton
                                col="in"
                                label="IN"
                                rule={columnFilters.in}
                                sort={columnSort}
                                options={colValueOptions.in}
                                onChangeRule={handleColumnFilterChange}
                                onChangeSort={handleColumnSortChange}
                              />
                            </span>
                          </th>
                        )}
                        {!showInColumn && isSemiFinishedPart && (
                          <th className="w-28 text-center !text-xs !font-bold !text-emerald-800">
                            <span className="inline-flex items-center justify-center">
                              Produksi
                              <ExcelColumnFilterButton
                                col="in"
                                label="Produksi"
                                rule={columnFilters.in}
                                sort={columnSort}
                                options={colValueOptions.in}
                                onChangeRule={handleColumnFilterChange}
                                onChangeSort={handleColumnSortChange}
                              />
                            </span>
                          </th>
                        )}
                        <th className="w-28 text-center !text-xs !font-bold !text-blue-800">
                          <span className="inline-flex items-center justify-center">
                            In Transfer
                            <ExcelColumnFilterButton
                              col="in_transfer"
                              label="In Transfer"
                              rule={columnFilters.in_transfer}
                              sort={columnSort}
                              options={colValueOptions.in_transfer}
                              onChangeRule={handleColumnFilterChange}
                              onChangeSort={handleColumnSortChange}
                            />
                          </span>
                        </th>
                        <th className="w-24 text-center !text-xs !font-bold !text-rose-800">
                          <span className="inline-flex items-center justify-center">
                            OUT
                            <ExcelColumnFilterButton
                              col="out"
                              label="OUT"
                              rule={columnFilters.out}
                              sort={columnSort}
                              options={colValueOptions.out}
                              onChangeRule={handleColumnFilterChange}
                              onChangeSort={handleColumnSortChange}
                            />
                          </span>
                        </th>
                        <th className="w-28 text-center !text-xs !font-bold !text-blue-800">
                          <span className="inline-flex items-center justify-center">
                            Outgoing
                            <ExcelColumnFilterButton
                              col="outgoing"
                              label="Outgoing"
                              rule={columnFilters.outgoing}
                              sort={columnSort}
                              options={colValueOptions.outgoing}
                              onChangeRule={handleColumnFilterChange}
                              onChangeSort={handleColumnSortChange}
                            />
                          </span>
                        </th>
                        <th className="w-28 text-right !text-xs !font-bold">
                          <span className="inline-flex items-center justify-end">
                            Stok Akhir
                            <ExcelColumnFilterButton
                              col="stock_akhir"
                              label="Stok Akhir"
                              allowNegative
                              rule={columnFilters.stock_akhir}
                              sort={columnSort}
                              options={colValueOptions.stock_akhir}
                              onChangeRule={handleColumnFilterChange}
                              onChangeSort={handleColumnSortChange}
                            />
                          </span>
                        </th>
                        <th className="min-w-[150px] !text-xs !font-bold">Catatan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {paged.pageItems.map((item, idx) => {
                        const globalNo = paged.startIndex + idx;
                        const d = drafts[item.item_code] ?? EMPTY_DRAFT;
                        const qtyInNum = Number(d.qtyIn || 0);
                        const qtyOutNum = Number(d.qtyOut || 0);
                        const hasInvalidOut = d.qtyOut.trim() !== "" && (!Number.isFinite(qtyOutNum) || qtyOutNum < 0);
                        const isFilled = qtyInNum > 0 || qtyOutNum > 0;
                        const openingStock = item.stock_awal ?? 0;
                        const currentStock = item.stock_akhir ?? 0;
                        const preview = computeItemPreviewStock(
                          currentStock,
                          qtyInNum > 0 ? qtyInNum : 0,
                          qtyOutNum > 0 ? qtyOutNum : 0,
                        );
                        const combinedLoc = formatLocationsSelection(d.selectedLocations, d.customLocation);
                        const missingLoc = qtyOutNum > 0 && !combinedLoc;
                        const savedToday = savedDayTotalsByCode.get(item.item_code);
                        const dayInVal = dayInByCode.get(item.item_code) ?? 0;
                        const dayInTrVal = dayInTransferByCode.get(item.item_code) ?? 0;
                        const dayOutTrVal = dayOutgoingByCode.get(item.item_code) ?? 0;
                        const dayOutVal = dayOutTotal(item.item_code, savedToday?.qtyOut ?? 0, qtyOutNum);
                        const hasDupWarn = !readOnly && duplicateItemCodes.has(item.item_code);
                        const hasTransferDupWarn = !readOnly && transferDuplicateItemCodes.has(item.item_code);
                        const isLockedOpname = Boolean(
                          activeMonth && webMeta.lockedItems?.[`${activeMonth}|${item.item_code}`],
                        );
                        const isLockedPrice = Boolean(
                          activeMonth && webMeta.lockedPrices?.[`${activeMonth}|${item.item_code}`],
                        );
                        const lockBadgeLabel =
                          isLockedOpname && isLockedPrice
                            ? "Opname & Harga"
                            : isLockedOpname
                              ? "Opname"
                              : isLockedPrice
                                ? "Harga"
                                : null;

                        return (
                          <tr
                            key={item.item_code}
                            className={`divide-x divide-slate-100 ${
                              hasInvalidOut
                                ? "bg-rose-50/70"
                                : isFilled
                                  ? "bg-amber-50/70 ring-1 ring-inset ring-amber-200/70"
                                  : idx % 2 === 1
                                    ? "bg-slate-50/50 hover:bg-slate-100/60"
                                    : "bg-white hover:bg-slate-50"
                            }`}
                          >
                            <td className="px-2 py-2 text-center align-middle text-sm font-medium tabular-nums text-slate-500">
                              {globalNo}
                            </td>
                            <td className="code-wrap break-words max-w-[120px] px-2 py-2 align-middle font-mono text-xs font-bold leading-snug text-slate-900">
                              {item.item_code}
                            </td>
                            <td className="px-3 py-2 align-middle">
                              <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p title={item.item_name} className="text-sm font-semibold leading-snug text-slate-900">
                                    {item.item_name}
                                  </p>
                                  {lockBadgeLabel && (
                                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-600">
                                      <span
                                        title="Nilai yang dikoreksi manual di web terlindungi dari timpaan sinkronisasi otomatis"
                                        className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-900"
                                      >
                                        <Lock className="h-3 w-3" aria-hidden />
                                        {lockBadgeLabel}
                                      </span>
                                    </p>
                                  )}
                                </div>
                                {canModifyRecords && (
                                  <button
                                    type="button"
                                    disabled={pending || !webMeta.schemaReady}
                                    onClick={() => openEditItemModal(item)}
                                    aria-label={`Edit barang ${item.item_name}`}
                                    title="Edit data / opname barang ini"
                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-navy-700 hover:bg-navy-50 hover:text-navy-800 disabled:opacity-40"
                                  >
                                    <Pencil className="h-4 w-4" aria-hidden />
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 align-middle text-sm font-medium text-slate-700">
                              {item.unit || "-"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right align-middle tabular-nums">
                              <span className="text-lg font-bold text-slate-700">{fmtQty(openingStock)}</span>
                            </td>
                            {showInColumn && (
                              <td className="px-2 py-1.5 text-center align-middle">
                                <button
                                  type="button"
                                  disabled={readOnly && dayInVal === 0}
                                  onClick={() => openRowPopup("in", item.item_code)}
                                  aria-label={`Masuk IN ${item.item_name}`}
                                  title={
                                    readOnly
                                      ? dayInVal > 0
                                        ? "Klik untuk lihat rincian barang masuk hari ini"
                                        : "Belum ada transaksi IN hari ini"
                                      : "Klik untuk lihat Receiving VHP atau tambah Masuk Manual"
                                  }
                                  className={`relative inline-flex min-h-11 w-full items-center justify-end rounded-xl border px-3 py-1.5 text-base font-bold tabular-nums transition disabled:cursor-default ${
                                    hasDupWarn
                                      ? "border-amber-400 bg-amber-50 text-amber-900 enabled:hover:bg-amber-100"
                                      : dayInVal > 0
                                        ? "border-emerald-300 bg-emerald-50 text-emerald-800 enabled:hover:bg-emerald-100"
                                        : "border-slate-300 bg-white text-emerald-700 enabled:hover:border-emerald-400 enabled:hover:bg-emerald-50/50"
                                  }`}
                                >
                                  {hasDupWarn && (
                                    <span
                                      title="Ada catatan Masuk Manual mirip Receiving VHP"
                                      className="mr-auto inline-block h-2.5 w-2.5 rounded-full bg-amber-500"
                                    />
                                  )}
                                  {fmtQty(dayInVal)}
                                </button>
                              </td>
                            )}
                            {!showInColumn && isSemiFinishedPart && (
                              <td className="px-2 py-1.5 text-center align-middle">
                                <button
                                  type="button"
                                  disabled={readOnly || !dayCanInput}
                                  onClick={() => openWipModal("produce", item.wip_recipe_no ?? null)}
                                  aria-label={`Produksi ${item.item_name}`}
                                  title={readOnly ? "Mode baca-saja" : "Klik untuk mencatat produksi barang setengah jadi dan memotong bahan baku"}
                                  className={`relative inline-flex min-h-11 w-full items-center justify-end rounded-xl border px-3 py-1.5 text-base font-bold tabular-nums transition disabled:cursor-default ${
                                    (dayWipInByCode.get(item.item_code) ?? 0) > 0
                                      ? "border-emerald-300 bg-emerald-50 text-emerald-800 enabled:hover:bg-emerald-100"
                                      : "border-slate-300 bg-white text-emerald-700 enabled:hover:border-emerald-400 enabled:hover:bg-emerald-50/50"
                                  }`}
                                >
                                  {fmtQty(dayWipInByCode.get(item.item_code) ?? 0)}
                                </button>
                              </td>
                            )}
                            <td className="px-2 py-1.5 text-center align-middle">
                              <button
                                type="button"
                                disabled={readOnly && dayInTrVal === 0}
                                onClick={() => openRowPopup("in_transfer", item.item_code)}
                                aria-label={`In Transfer ${item.item_name}`}
                                title={
                                  readOnly
                                    ? dayInTrVal > 0
                                      ? "Klik untuk lihat rincian transfer masuk hari ini"
                                      : "Belum ada transfer masuk hari ini"
                                    : "Klik untuk lihat rincian transfer masuk dari departemen lain"
                                }
                                className={`inline-flex min-h-11 w-full items-center justify-end rounded-xl border px-3 py-1.5 text-base font-bold tabular-nums transition disabled:cursor-default ${
                                  dayInTrVal > 0
                                    ? "border-blue-300 bg-blue-50 text-blue-800 enabled:hover:bg-blue-100"
                                    : "border-slate-300 bg-white text-blue-700 enabled:hover:border-blue-400 enabled:hover:bg-blue-50/50"
                                }`}
                              >
                                {fmtQty(dayInTrVal)}
                              </button>
                            </td>
                            <td className="px-2 py-1.5 text-center align-middle">
                              <button
                                type="button"
                                disabled={readOnly && dayOutVal === 0}
                                onClick={() => openRowPopup("out", item.item_code)}
                                aria-label={`OUT ${item.item_name}`}
                                data-out-invalid={hasInvalidOut ? "true" : undefined}
                                title={
                                  readOnly
                                    ? dayOutVal > 0
                                      ? "Klik untuk lihat rincian transaksi OUT hari ini"
                                      : "Belum ada transaksi OUT hari ini"
                                    : !canManualOut
                                      ? "Klik untuk lihat rincian OUT otomatis dari kasir VHP (OUT manual dikunci)"
                                      : hasInvalidOut
                                        ? "Angka OUT tidak boleh negatif. Klik untuk perbaiki"
                                        : missingLoc
                                          ? "OUT belum pilih lokasi. Klik untuk lengkapi"
                                          : "Klik untuk lihat OUT dari kasir VHP atau tambah OUT manual"
                                }
                                className={`relative inline-flex min-h-11 w-full items-center justify-end rounded-xl border px-3 py-1.5 text-base font-bold tabular-nums transition disabled:cursor-default ${
                                  hasInvalidOut
                                    ? "border-rose-600 bg-rose-100 text-rose-900 ring-1 ring-rose-500 enabled:hover:bg-rose-200/80"
                                    : dayOutVal > 0
                                      ? "border-rose-300 bg-rose-50 text-rose-800 enabled:hover:bg-rose-100"
                                      : "border-slate-300 bg-white text-rose-700 enabled:hover:border-rose-400 enabled:hover:bg-rose-50/50"
                                }`}
                              >
                                {hasInvalidOut ? (
                                  <>
                                    <AlertCircle className="mr-auto h-4 w-4 shrink-0 text-rose-700" aria-hidden />
                                    {Number.isFinite(qtyOutNum) ? fmtQty(qtyOutNum) : "Tidak valid"}
                                  </>
                                ) : (
                                  <>
                                    {missingLoc && (
                                      <span
                                        title="OUT belum pilih lokasi"
                                        className="mr-auto inline-block h-2.5 w-2.5 rounded-full bg-amber-500"
                                      />
                                    )}
                                    {fmtQty(dayOutVal)}
                                  </>
                                )}
                              </button>
                            </td>
                            <td className="px-2 py-1.5 text-center align-middle">
                              <button
                                type="button"
                                disabled={readOnly && dayOutTrVal === 0}
                                onClick={() => openRowPopup("outgoing", item.item_code)}
                                aria-label={`Outgoing ${item.item_name}`}
                                title={
                                  readOnly
                                    ? dayOutTrVal > 0
                                      ? "Klik untuk lihat rincian Outgoing hari ini"
                                      : "Belum ada Outgoing hari ini"
                                    : "Klik untuk lihat Outgoing VHP atau kirim Outgoing ke departemen lain"
                                }
                                className={`relative inline-flex min-h-11 w-full items-center justify-end rounded-xl border px-3 py-1.5 text-base font-bold tabular-nums transition disabled:cursor-default ${
                                  hasTransferDupWarn
                                    ? "border-amber-400 bg-amber-50 text-amber-900 enabled:hover:bg-amber-100"
                                    : dayOutTrVal > 0
                                      ? "border-blue-300 bg-blue-50 text-blue-800 enabled:hover:bg-blue-100"
                                      : "border-slate-300 bg-white text-blue-700 enabled:hover:border-blue-400 enabled:hover:bg-blue-50/50"
                                }`}
                              >
                                {hasTransferDupWarn ? (
                                  <>
                                    <span
                                      title="Ada catatan Outgoing manual mirip Transfer VHP"
                                      className="mr-auto inline-block h-2.5 w-2.5 rounded-full bg-amber-500"
                                    />
                                    {fmtQty(dayOutTrVal)}
                                  </>
                                ) : (
                                  fmtQty(dayOutTrVal)
                                )}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right align-middle tabular-nums">
                              <span
                                className={`text-lg font-extrabold ${
                                  isFilled
                                    ? preview.willBeNegative
                                      ? "text-amber-700"
                                      : "text-blue-800"
                                    : currentStock < 0
                                      ? "text-rose-700"
                                      : "text-slate-900"
                                }`}
                              >
                                {fmtQty(preview.nextClosing)}
                              </span>
                              {isFilled && preview.willBeNegative ? (
                                <span className="block text-xs font-bold text-amber-700">Minus</span>
                              ) : !isFilled && currentStock < 0 ? (
                                <span className="block text-xs font-bold text-rose-700">Minus</span>
                              ) : null}
                            </td>
                            <td className="px-2 py-1.5 align-middle">
                              {(autoNotesByCode[item.item_code]?.length ?? 0) > 0 && (
                                <ul
                                  data-auto-notes={item.item_code}
                                  className="mb-1.5 space-y-1 text-[11px] leading-snug text-slate-700"
                                >
                                  {autoNotesByCode[item.item_code]!.map((entry, nIdx) => (
                                    <li
                                      key={`${item.item_code}-an-${nIdx}`}
                                      title={entry.startsWith("OUT Kasir ") ? autoNoteTitlesByCode[item.item_code] : undefined}
                                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium"
                                    >
                                      {entry}
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {canManualOut && (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    maxLength={200}
                                    value={d.note}
                                    disabled={readOnly || !dayCanInput}
                                    onChange={(e) => patchDraft(item.item_code, { note: e.target.value })}
                                    placeholder="Catatan..."
                                    aria-label={`Catatan ${item.item_name}`}
                                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-blue-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                                  />
                                  {!readOnly && (isFilled || hasInvalidOut) && (
                                    <button
                                      type="button"
                                      onClick={() => clearDraftRow(item.item_code)}
                                      aria-label={`Kosongkan baris ${item.item_name}`}
                                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                    >
                                      <X className="h-4 w-4" aria-hidden />
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {/* Tampilan Ponsel: Kartu Vertikal Harian */}
                  <div className="divide-y divide-slate-200 md:hidden">
                    {paged.pageItems.map((item, idx) => {
                      const globalNo = paged.startIndex + idx;
                      const d = drafts[item.item_code] ?? EMPTY_DRAFT;
                      const qtyInNum = Number(d.qtyIn || 0);
                      const qtyOutNum = Number(d.qtyOut || 0);
                      const hasInvalidOut = d.qtyOut.trim() !== "" && (!Number.isFinite(qtyOutNum) || qtyOutNum < 0);
                      const isFilled = qtyInNum > 0 || qtyOutNum > 0;
                      const openingStock = item.stock_awal ?? 0;
                      const currentStock = item.stock_akhir ?? 0;
                      const preview = computeItemPreviewStock(
                        currentStock,
                        qtyInNum > 0 ? qtyInNum : 0,
                        qtyOutNum > 0 ? qtyOutNum : 0,
                      );
                      const combinedLoc = formatLocationsSelection(d.selectedLocations, d.customLocation);
                      const missingLoc = qtyOutNum > 0 && !combinedLoc;
                      const savedToday = savedDayTotalsByCode.get(item.item_code);
                      const dayInVal = dayInByCode.get(item.item_code) ?? 0;
                      const dayInTrVal = dayInTransferByCode.get(item.item_code) ?? 0;
                      const dayOutTrVal = dayOutgoingByCode.get(item.item_code) ?? 0;
                      const dayOutVal = dayOutTotal(item.item_code, savedToday?.qtyOut ?? 0, qtyOutNum);
                      const hasDupWarn = !readOnly && duplicateItemCodes.has(item.item_code);
                      const hasTransferDupWarn = !readOnly && transferDuplicateItemCodes.has(item.item_code);
                      const isLockedOpname = Boolean(
                        activeMonth && webMeta.lockedItems?.[`${activeMonth}|${item.item_code}`],
                      );
                      const isLockedPrice = Boolean(
                        activeMonth && webMeta.lockedPrices?.[`${activeMonth}|${item.item_code}`],
                      );
                      const lockBadgeLabel =
                        isLockedOpname && isLockedPrice
                          ? "Opname & Harga"
                          : isLockedOpname
                            ? "Opname"
                            : isLockedPrice
                              ? "Harga"
                              : null;

                      return (
                        <div key={item.item_code} className={`p-4 ${hasInvalidOut ? "bg-rose-50/70" : isFilled ? "bg-amber-50/70 ring-1 ring-inset ring-amber-200/70" : "bg-white"}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <p className="text-lg font-bold text-slate-900">
                                  {globalNo}. {item.item_name}
                                </p>
                                {canModifyRecords && (
                                  <button
                                    type="button"
                                    disabled={pending || !webMeta.schemaReady}
                                    onClick={() => openEditItemModal(item)}
                                    aria-label={`Edit barang ${item.item_name}`}
                                    title="Edit data / opname barang ini"
                                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-navy-700 hover:text-navy-800 disabled:opacity-40"
                                  >
                                    <Pencil className="h-4 w-4" aria-hidden />
                                  </button>
                                )}
                              </div>
                              <p className="flex flex-wrap items-center gap-1.5 text-sm text-slate-600">
                                <span>
                                  {item.item_code}
                                  {item.unit ? ` · ${item.unit}` : ""} · {`Stok ${prevEnd.short}: ${fmtQty(openingStock)}`}
                                </span>
                                {lockBadgeLabel && (
                                  <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-900">
                                    <Lock className="h-3 w-3" aria-hidden />
                                    {lockBadgeLabel}
                                  </span>
                                )}
                              </p>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <p className="text-xs font-semibold text-slate-500">Stok Akhir</p>
                              <p
                                className={`text-lg font-extrabold ${
                                  isFilled
                                    ? preview.willBeNegative
                                      ? "text-amber-700"
                                      : "text-blue-800"
                                    : currentStock < 0
                                      ? "text-rose-700"
                                      : "text-slate-900"
                                }`}
                              >
                                {fmtQty(preview.nextClosing)}
                              </p>
                              {isFilled && preview.willBeNegative ? (
                                <span className="block text-xs font-bold text-amber-700">Minus</span>
                              ) : !isFilled && currentStock < 0 ? (
                                <span className="block text-xs font-bold text-rose-700">Minus</span>
                              ) : null}
                            </div>
                          </div>

                          <div className={`mt-3 grid gap-2 ${showInColumn || isSemiFinishedPart ? "grid-cols-2" : "grid-cols-3"}`}>
                            {showInColumn && (
                              <button
                                type="button"
                                disabled={readOnly && dayInVal === 0}
                                onClick={() => openRowPopup("in", item.item_code)}
                                className={`min-h-11 rounded-xl border px-2 py-1.5 text-center text-xs font-bold disabled:cursor-default ${
                                  hasDupWarn
                                    ? "border-amber-400 bg-amber-50 text-amber-900"
                                    : "border-emerald-200 bg-emerald-50/70 text-emerald-800"
                                }`}
                              >
                                <span className="block text-[11px] font-semibold">IN</span>
                                <span className="text-base tabular-nums">{fmtQty(dayInVal)}</span>
                              </button>
                            )}
                            {!showInColumn && isSemiFinishedPart && (
                              <button
                                type="button"
                                disabled={readOnly || !dayCanInput}
                                onClick={() => openWipModal("produce", item.wip_recipe_no ?? null)}
                                className="min-h-11 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2 py-1.5 text-center text-xs font-bold text-emerald-800 disabled:cursor-default"
                              >
                                <span className="block text-[11px] font-semibold">Produksi</span>
                                <span className="text-base tabular-nums">{fmtQty(dayWipInByCode.get(item.item_code) ?? 0)}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={readOnly && dayInTrVal === 0}
                              onClick={() => openRowPopup("in_transfer", item.item_code)}
                              className="min-h-11 rounded-xl border border-blue-200 bg-blue-50/70 px-2 py-1.5 text-center text-xs font-bold text-blue-800 disabled:cursor-default"
                            >
                              <span className="block text-[11px] font-semibold">In Transfer</span>
                              <span className="text-base tabular-nums">{fmtQty(dayInTrVal)}</span>
                            </button>
                            <button
                              type="button"
                              disabled={readOnly && dayOutVal === 0}
                              onClick={() => openRowPopup("out", item.item_code)}
                              aria-label={`OUT ${item.item_name}`}
                              data-out-invalid={hasInvalidOut ? "true" : undefined}
                              className={`min-h-11 rounded-xl border px-2 py-1.5 text-center text-xs font-bold disabled:cursor-default ${
                                hasInvalidOut
                                  ? "border-rose-600 bg-rose-100 text-rose-900 ring-1 ring-rose-500"
                                  : missingLoc
                                    ? "border-amber-400 bg-amber-50 text-amber-900"
                                    : dayOutVal > 0
                                      ? "border-rose-300 bg-rose-50 text-rose-800"
                                      : "border-slate-300 bg-white text-rose-700"
                              }`}
                            >
                              <span className="block text-[11px] font-semibold">
                                {hasInvalidOut ? "OUT (tidak valid)" : missingLoc ? "OUT (pilih lokasi)" : "OUT"}
                              </span>
                              <span className="text-base tabular-nums">
                                {hasInvalidOut ? (Number.isFinite(qtyOutNum) ? fmtQty(qtyOutNum) : "Tidak valid") : fmtQty(dayOutVal)}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={readOnly && dayOutTrVal === 0}
                              onClick={() => openRowPopup("outgoing", item.item_code)}
                              className={`min-h-11 rounded-xl border px-2 py-1.5 text-center text-xs font-bold disabled:cursor-default ${
                                hasTransferDupWarn
                                  ? "border-amber-400 bg-amber-50 text-amber-900"
                                  : "border-blue-200 bg-blue-50/70 text-blue-800"
                              }`}
                            >
                              <span className="block text-[11px] font-semibold">Outgoing</span>
                              <span className="text-base tabular-nums">{fmtQty(dayOutTrVal)}</span>
                            </button>
                          </div>

                          {(autoNotesByCode[item.item_code]?.length ?? 0) > 0 && (
                            <ul className="mt-2.5 space-y-1 text-xs text-slate-700">
                              {autoNotesByCode[item.item_code]!.map((entry, nIdx) => (
                                <li
                                  key={`${item.item_code}-mob-an-${nIdx}`}
                                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium"
                                >
                                  {entry}
                                </li>
                              ))}
                            </ul>
                          )}
                          {canManualOut && (
                            <div className="mt-2.5 flex items-center gap-2">
                              <input
                                type="text"
                                maxLength={200}
                                value={d.note}
                                disabled={readOnly || !dayCanInput}
                                onChange={(e) => patchDraft(item.item_code, { note: e.target.value })}
                                placeholder="Catatan transaksi (opsional)..."
                                aria-label={`Catatan ${item.item_name}`}
                                className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base text-slate-800 focus:border-blue-600 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                              />
                              {!readOnly && (isFilled || hasInvalidOut) && (
                                <button
                                  type="button"
                                  onClick={() => clearDraftRow(item.item_code)}
                                  aria-label={`Kosongkan baris ${item.item_name}`}
                                  className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-slate-300 bg-white px-3 text-slate-600"
                                >
                                  <X className="h-5 w-5" aria-hidden />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Bilah bawah menempel untuk simpan OUT */}
              <div
                className={`shrink-0 ${
                  isFullscreen
                    ? ""
                    : "sticky bottom-0 z-30 rounded-b-2xl shadow-[0_-6px_16px_-8px_rgba(15,23,42,0.25)]"
                }`}
              >
                {!readOnly && pendingNegativeConfirm && negativeEntries.length > 0 && (
                  <div
                    role="alert"
                    className="border-t-2 border-amber-300 bg-amber-50 px-5 py-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 text-amber-950">
                        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden />
                        <div>
                          <p className="text-base font-bold">
                            {`Perhatian: ${negativeEntries.length} barang akan menjadi stok MINUS setelah disimpan`}
                          </p>
                          <p className="mt-1 text-sm text-amber-900">
                            {negativeEntries
                              .slice(0, 5)
                              .map((e) => `${e.itemName} (${fmtQty(e.currentStock)} -> ${fmtQty(e.nextClosing)} ${e.unit ?? ""})`)
                              .join(", ")}
                            {negativeEntries.length > 5 ? `, dan ${negativeEntries.length - 5} barang lain` : ""}. Periksa apakah salah ketik angka Keluar.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPendingNegativeConfirm(false)}
                          className="min-h-11 rounded-xl border border-amber-400 bg-white px-4 py-2 text-sm font-bold text-amber-950 hover:bg-amber-100"
                        >
                          Periksa Kembali
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => handleSaveAll(true)}
                          className="min-h-11 rounded-xl bg-amber-700 px-4 py-2 text-sm font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                        >
                          {pending ? "Menyimpan..." : "Tetap Simpan (Stok Minus)"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div
                  className={`border-t border-slate-200 bg-white px-5 py-3.5 shadow-sm ${isFullscreen ? "" : "rounded-b-2xl"}`}
                >
                  <div className="flex w-full flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-base font-semibold text-slate-700">
                        {`Menampilkan ${paged.startIndex}-${paged.endIndex} dari ${filteredItems.length} barang`}
                      </span>
                      {paged.totalPages > 1 && (
                        <div className="inline-flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={paged.page <= 1}
                            onClick={() => goToPage(paged.page - 1)}
                            aria-label="Halaman sebelumnya"
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <ChevronLeft className="h-5 w-5" aria-hidden />
                            Sebelumnya
                          </button>
                          {buildPaginationItems(paged.page, paged.totalPages).map((entry, idx) =>
                            entry === "ellipsis" ? (
                              <span
                                key={`ellipsis-${idx}`}
                                aria-hidden="true"
                                className="inline-flex min-h-11 min-w-8 items-center justify-center px-1 text-base font-bold text-slate-400"
                              >
                                ...
                              </span>
                            ) : (
                              <button
                                key={entry}
                                type="button"
                                onClick={() => goToPage(entry)}
                                aria-current={paged.page === entry ? "page" : undefined}
                                className={`min-h-11 min-w-11 rounded-lg border px-3 py-2 text-base font-bold ${
                                  paged.page === entry
                                    ? "border-navy-800 bg-navy-800 text-white"
                                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                                }`}
                              >
                                {entry}
                              </button>
                            ),
                          )}
                          <button
                            type="button"
                            disabled={paged.page >= paged.totalPages}
                            onClick={() => goToPage(paged.page + 1)}
                            aria-label="Halaman berikutnya"
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Berikutnya
                            <ChevronRight className="h-5 w-5" aria-hidden />
                          </button>
                        </div>
                      )}
                    </div>

                    {!readOnly && canManualOut && (
                      <div className="flex flex-wrap items-center gap-3">
                        {otherPartDraftCount > 0 && (
                          <span className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-sm font-semibold text-amber-900">
                            {`+${otherPartDraftCount} draf di bagian lain (pindah ke "Semua" untuk simpan sekaligus)`}
                          </span>
                        )}
                        {filledEntries.length > 0 && (
                          <span className="text-base font-bold text-slate-900">
                            {`${filledEntries.length} barang siap disimpan (${formatDateID(movementDate)})`}
                            {missingLocationCount > 0 && (
                              <span className="ml-2 text-amber-800">
                                {`· ${missingLocationCount} keluar belum pilih lokasi`}
                              </span>
                            )}
                          </span>
                        )}
                        {filledEntries.length > 0 && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => {
                              const visibleCodes = new Set(orderedItems.map((i) => i.item_code));
                              setDrafts((prev) => {
                                const next = { ...prev };
                                for (const code of visibleCodes) delete next[code];
                                return next;
                              });
                              setMultiLocCode(null);
                              setPendingNegativeConfirm(false);
                            }}
                            className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-5 w-5" aria-hidden />
                            Kosongkan
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={pending || !webMeta.schemaReady || !dayCanInput || (filledEntries.length === 0 && invalidNegativeInputs.length === 0)}
                          onClick={() => handleSaveAll(false)}
                          className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-6 py-2.5 text-lg font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                        >
                          <Save className="h-5 w-5" aria-hidden />
                          {pending
                            ? "Menyimpan..."
                            : filledEntries.length > 0
                              ? `Simpan Keluar (${filledEntries.length} Barang)`
                              : "Simpan Keluar"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
        </div>
      )}

      {/* Popup Outgoing / In Transfer / IN saat mengklik sel angka pada baris barang */}
      {rowPopup && popupItem && isWebMonth && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            rowPopup.kind === "outgoing"
              ? `Outgoing ${popupItem.item_name}`
              : rowPopup.kind === "in_transfer"
                ? `Transfer masuk ${popupItem.item_name}`
                : rowPopup.kind === "out"
                  ? `OUT ${popupItem.item_name}`
                  : `Barang masuk ${popupItem.item_name}`
          }
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setRowPopup(null)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-slate-200 px-6 py-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-xl font-bold text-slate-900">
                    {rowPopup.kind === "out"
                      ? `OUT ${popupItem.item_name}`
                      : rowPopup.kind === "outgoing"
                        ? `Outgoing ${popupItem.item_name}`
                        : popupItem.item_name}
                  </h3>
                  <p className="mt-0.5 text-sm text-slate-600">
                    {rowPopup.kind === "outgoing"
                      ? `${formatDateID(movementDate)} · Outgoing dari ${storeShort}`
                      : rowPopup.kind === "in_transfer"
                        ? `${formatDateID(movementDate)} · Transfer masuk ke ${storeShort}`
                        : rowPopup.kind === "out"
                          ? `${formatDateID(movementDate)} · ${isOutlet ? "Penjualan / pemakaian" : "Pemakaian"} dari ${storeShort}`
                          : `${formatDateID(movementDate)} · Barang masuk ke ${storeShort}`}
                    {readOnly ? " · Mode lihat saja" : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRowPopup(null)}
                  aria-label="Tutup popup"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {feedback?.ok && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-bold text-emerald-800">
                  {feedback.ok}
                </div>
              )}
              {feedback?.error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-bold text-rose-800">
                  {feedback.error}
                </div>
              )}

              {/* === POPUP 1: TRANSFER OUT (TRANSFER KELUAR) === */}
              {rowPopup.kind === "outgoing" && (() => {
                const itemTransfersAll = outgoingTransfersAll.filter((tr) => tr.item_code === popupItem.item_code);
                const itemTransfersPrimary = popupAllMonth
                  ? itemTransfersAll
                  : itemTransfersAll.filter((tr) => tr.transfer_date === movementDate);
                const itemTransfersOtherDateWarnings = popupAllMonth
                  ? []
                  : itemTransfersAll.filter(
                      (tr) =>
                        tr.transfer_date !== movementDate &&
                        Boolean(vhpTransferDuplicateMatches[tr.id] && !tr.reconciled_by_transfer_id),
                    );
                const renderTransferRow = (tr: StoreTransferRow) => {
                  const isVhpSync = tr.source === "vhp_sync";
                  const isReconciled = Boolean(tr.reconciled_by_transfer_id);
                  const dupMatch = !isVhpSync && !isReconciled ? vhpTransferDuplicateMatches[tr.id] : undefined;
                  return (
                    <div key={tr.id} className="space-y-2 px-3.5 py-2.5 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p
                            className={`flex flex-wrap items-center gap-1.5 font-bold ${
                              tr.status === "cancelled" || isReconciled
                                ? "line-through text-slate-400"
                                : "text-slate-900"
                            }`}
                          >
                            <span>
                              {`Ke ${storeDisplayName(tr.to_store)} · ${fmtQty(tr.qty)} ${tr.unit ?? popupItem.unit ?? ""}`.trim()}
                            </span>
                            {isVhpSync && (
                              <span
                                title="Transfer otomatis dari VHP (baca-saja)"
                                className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900 no-underline"
                              >
                                VHP
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-slate-500">
                            {[
                              formatDateID(tr.transfer_date),
                              !isVhpSync && formatStockActorLabel(tr.created_by_username)
                                ? `Oleh: ${formatStockActorLabel(tr.created_by_username)}`
                                : null,
                              cleanTransferNote(tr.doc_no, tr.note) || null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                            {tr.status === "cancelled" ? " · Dibatalkan" : ""}
                          </p>
                          {isReconciled && (
                            <p className="text-xs font-semibold text-slate-500">
                              Sudah dicocokkan (Pakai Data VHP)
                            </p>
                          )}
                        </div>
                        {canModifyRecords && tr.status === "posted" && !isVhpSync && !isReconciled && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setEditingTransfer({
                                  id: tr.id,
                                  version: tr.version,
                                  mode: "update",
                                  itemName: tr.item_name,
                                  toStore: tr.to_store,
                                  qty: String(tr.qty),
                                  docNo: tr.doc_no ?? "",
                                  note: tr.note ?? "",
                                  changeNote: "",
                                })
                              }
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                            >
                              Ubah
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setEditingTransfer({
                                  id: tr.id,
                                  version: tr.version,
                                  mode: "cancel",
                                  itemName: tr.item_name,
                                  toStore: tr.to_store,
                                  qty: String(tr.qty),
                                  docNo: tr.doc_no ?? "",
                                  note: tr.note ?? "",
                                  changeNote: "",
                                })
                              }
                              className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-50"
                            >
                              Batalkan
                            </button>
                          </div>
                        )}
                      </div>
                      {dupMatch && (
                        <div
                          role="alert"
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                            dupMatch.matchKind === "exact"
                              ? "border-rose-300 bg-rose-50 text-rose-950"
                              : "border-amber-300 bg-amber-50 text-amber-950"
                          }`}
                        >
                          <div>
                            <p className="font-bold">
                              {dupMatch.matchKind === "exact"
                                ? "Sama persis dengan Transfer VHP"
                                : "Ada Transfer VHP yang mirip untuk barang ini"}
                            </p>
                            <p>
                              {`VHP: ${formatDateID(dupMatch.vhpDate)} · ${fmtQty(dupMatch.vhpQty)}${dupMatch.vhpDocNo ? ` · ${dupMatch.vhpDocNo}` : ""}`}
                            </p>
                          </div>
                          {canModifyRecords && (
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => handleReconcileTransferWithVhp(tr.id, dupMatch.vhpTransferId)}
                              className="rounded-lg bg-navy-800 px-3 py-1.5 font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                            >
                              Cocokkan (Pakai Data VHP)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                };
                return (
                  <>
                    {!transferSchemaReady && (
                      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm font-semibold text-amber-950">
                        Fitur transfer antar-departemen belum aktif di database. Pasang pembaruan database terlebih dahulu agar simpan transfer berjalan.
                      </div>
                    )}

                    <div className="space-y-2">
                      {store === "main" && (
                        <p className="rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs font-medium text-blue-950">
                          Alur standar F&amp;B: kirim Outgoing dari Main Store ke <strong>Main Kitchen</strong> dulu, lalu dari Kitchen Outgoing ke departemen lain. Jika nomor artikel belum ada di departemen tujuan, sistem otomatis membuatnya.
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-600">
                          {itemTransfersPrimary.length === 0
                            ? popupAllMonth
                              ? "Belum ada Outgoing untuk barang ini pada bulan ini."
                              : `Belum ada Outgoing tanggal ${formatDateID(movementDate)}.`
                            : popupAllMonth
                              ? `Daftar Outgoing bulan ini (${itemTransfersPrimary.length})`
                              : `Outgoing tanggal ${formatDateID(movementDate)} (${itemTransfersPrimary.length})`}
                        </p>
                        <button
                          type="button"
                          onClick={() => setPopupAllMonth((v) => !v)}
                          className="text-xs font-bold text-blue-700 hover:underline"
                        >
                          {popupAllMonth ? "Lihat hari ini saja" : "Lihat seluruh bulan"}
                        </button>
                      </div>

                      {itemTransfersPrimary.length > 0 && (
                        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70">
                          {itemTransfersPrimary.map(renderTransferRow)}
                        </div>
                      )}

                      {itemTransfersOtherDateWarnings.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <p className="text-xs font-bold uppercase tracking-wide text-amber-900">
                            {`Peringatan duplikat dari tanggal lain (${itemTransfersOtherDateWarnings.length})`}
                          </p>
                          <div className="divide-y divide-amber-200/70 rounded-xl border border-amber-300 bg-amber-50/50">
                            {itemTransfersOtherDateWarnings.map(renderTransferRow)}
                          </div>
                        </div>
                      )}
                    </div>

                    {editingTransfer && canModifyRecords && (
                      <form
                        onSubmit={handleSaveTransferAction}
                        className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/70 p-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-bold text-slate-900">
                            {editingTransfer.mode === "cancel"
                              ? `Batalkan Outgoing ke ${storeDisplayName(editingTransfer.toStore)}`
                              : `Ubah Outgoing ke ${storeDisplayName(editingTransfer.toStore)}`}
                          </p>
                          <button
                            type="button"
                            onClick={() => setEditingTransfer(null)}
                            className="text-xs font-bold text-slate-600 hover:underline"
                          >
                            Batal
                          </button>
                        </div>
                        {editingTransfer.mode === "update" && (
                          <div className="grid gap-2 sm:grid-cols-2">
                            <label className="text-xs font-bold text-slate-700">
                              Jumlah Baru
                              <input
                                type="number"
                                min="0"
                                step="any"
                                required
                                value={editingTransfer.qty}
                                onChange={(e) => setEditingTransfer({ ...editingTransfer, qty: e.target.value })}
                                className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-base font-bold"
                              />
                            </label>
                            <label className="text-xs font-bold text-slate-700">
                              Catatan (opsional)
                              <input
                                type="text"
                                maxLength={300}
                                value={editingTransfer.note}
                                onChange={(e) => setEditingTransfer({ ...editingTransfer, note: e.target.value })}
                                className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                              />
                            </label>
                          </div>
                        )}
                        <label className="block text-xs font-bold text-slate-900">
                          Alasan (Wajib, min. 3 karakter)
                          <input
                            type="text"
                            required
                            minLength={3}
                            maxLength={300}
                            value={editingTransfer.changeNote}
                            onChange={(e) => setEditingTransfer({ ...editingTransfer, changeNote: e.target.value })}
                            placeholder="Contoh: Salah jumlah sesuai bon"
                            className="mt-1 min-h-10 w-full rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-sm"
                          />
                        </label>
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={pending}
                            className={`min-h-10 rounded-lg px-4 py-1.5 text-sm font-bold text-white disabled:opacity-50 ${
                              editingTransfer.mode === "cancel" ? "bg-rose-700 hover:bg-rose-800" : "bg-navy-800 hover:bg-navy-900"
                            }`}
                          >
                            {pending
                              ? "Memproses..."
                              : editingTransfer.mode === "cancel"
                                ? "Yakin Batalkan"
                                : "Simpan Perubahan"}
                          </button>
                        </div>
                      </form>
                    )}

                    {!readOnly && (
                      <form onSubmit={handleSendTransfer} className="space-y-3 border-t border-slate-200 pt-4">
                        <div className="grid gap-3 sm:grid-cols-[1fr_110px_auto] sm:items-end">
                          <label className="block text-sm font-bold text-slate-800">
                            Ke Departemen
                            <select
                              required
                              disabled={!dayCanInput}
                              value={transferToStore}
                              onChange={(e) => setTransferToStore(e.target.value as WebStockStore | "")}
                              aria-label="Ke Departemen"
                              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-slate-900 focus:border-blue-600 focus:outline-none disabled:opacity-50"
                            >
                              <option value="">Pilih departemen...</option>
                              {transferDestinations.map((dest) => (
                                <option key={dest} value={dest}>
                                  {storeDisplayName(dest)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block text-sm font-bold text-slate-800">
                            Qty
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              required
                              disabled={!dayCanInput}
                              value={transferQty}
                              onChange={(e) => setTransferQty(e.target.value)}
                              placeholder="0"
                              aria-label="Qty outgoing"
                              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right text-base font-bold tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none disabled:opacity-50"
                            />
                          </label>
                          <button
                            type="submit"
                            disabled={pending || !dayCanInput || !transferSchemaReady}
                            className="min-h-11 rounded-xl bg-navy-800 px-5 py-2 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                          >
                            {pending ? "Menyimpan..." : "Simpan"}
                          </button>
                        </div>
                        <input
                          type="text"
                          maxLength={300}
                          disabled={!dayCanInput}
                          value={transferNote}
                          onChange={(e) => setTransferNote(e.target.value)}
                          placeholder="Catatan / No Bon (opsional)..."
                          aria-label="Catatan outgoing"
                          className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-blue-600 focus:outline-none disabled:opacity-50"
                        />
                      </form>
                    )}
                  </>
                );
              })()}

              {/* === POPUP 2: IN TRANSFER (TERIMA TRANSFER OTOMATIS) === */}
              {rowPopup.kind === "in_transfer" && (() => {
                const itemIngoing = (popupAllMonth ? ingoingTransfersAll : ingoingTransfersToday).filter(
                  (tr) => tr.item_code === popupItem.item_code,
                );
                return (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm text-slate-600">
                        Terisi otomatis saat departemen lain mengirim Outgoing ke {storeShort}.
                      </p>
                      <button
                        type="button"
                        onClick={() => setPopupAllMonth((v) => !v)}
                        className="shrink-0 text-xs font-bold text-blue-700 hover:underline"
                      >
                        {popupAllMonth ? "Lihat hari ini saja" : "Lihat seluruh bulan"}
                      </button>
                    </div>
                    {itemIngoing.length === 0 ? (
                      <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-600">
                        Belum ada transfer masuk untuk barang ini pada periode pilihan.
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                        {itemIngoing.map((tr) => (
                          <div key={tr.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                            <div>
                              <p className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                                <span>{`Dari ${storeDisplayName(tr.from_store)}`}</span>
                                {tr.source === "vhp_sync" && (
                                  <span
                                    title="Transfer otomatis dari VHP (baca-saja)"
                                    className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900"
                                  >
                                    VHP
                                  </span>
                                )}
                              </p>
                              <p className="text-xs text-slate-500">
                                {[
                                  formatDateID(tr.transfer_date),
                                  tr.source !== "vhp_sync" && formatStockActorLabel(tr.created_by_username)
                                    ? `Oleh: ${formatStockActorLabel(tr.created_by_username)}`
                                    : null,
                                  cleanTransferNote(tr.doc_no, tr.note) || null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                            <span className="font-bold tabular-nums text-blue-800">
                              {`+${fmtQty(tr.qty)} ${tr.unit ?? popupItem.unit ?? ""}`.trim()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* === POPUP 4: OUT (KASIR VHP + OUT MANUAL TERSIMPAN + TAMBAH OUT MANUAL LEWAT DRAF) === */}
              {rowPopup.kind === "out" && (() => {
                const code = popupItem.item_code;
                const unit = popupItem.unit ?? "";
                const kasirRows = vhpOutMovementsAll.filter(
                  (m) => m.movement_date === movementDate && m.item_code === code,
                );
                // Sama dengan aturan savedDayTotalsByCode agar daftar ini cocok dengan angka "Tercatat".
                const savedRows = movements.filter(
                  (m) =>
                    m.movement_date === movementDate &&
                    m.item_code === code &&
                    m.movement_kind !== "out_vhp" &&
                    m.movement_kind !== "transfer_out" &&
                    m.movement_kind !== "transfer_in" &&
                    !m.reconciled_by_movement_id &&
                    (m.qty_out ?? 0) > 0,
                );
                const d = drafts[code] ?? EMPTY_DRAFT;
                const draftOut = Number(d.qtyOut || 0);
                const hasInvalidOut = d.qtyOut.trim() !== "" && (!Number.isFinite(draftOut) || draftOut < 0);
                const combinedLoc = formatLocationsSelection(d.selectedLocations, d.customLocation);
                const missingLoc = draftOut > 0 && !combinedLoc;
                const isSinglePreset =
                  d.selectedLocations.length === 1 && !d.customLocation && storeLocations.includes(d.selectedLocations[0]);
                const multiOpen = activeMultiLocCode === code;
                const total = dayOutTotal(code, savedDayTotalsByCode.get(code)?.qtyOut ?? 0, draftOut);
                return (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/60 px-3.5 py-2.5">
                      <p className="text-sm font-bold text-rose-900">Total OUT hari ini</p>
                      <span data-out-popup-total={code} className="text-lg font-extrabold tabular-nums text-rose-800">
                        {hasInvalidOut ? "Tidak valid" : `${fmtQty(total)} ${unit}`.trim()}
                      </span>
                    </div>

                    {(!NON_POS_KASIR_STORES.has(store) || kasirRows.length > 0) && (
                      <div className="space-y-2">
                        <p className="text-sm font-bold text-emerald-800">Dari kasir VHP</p>
                        <p className="text-xs text-slate-600">Otomatis dari resep kasir, tidak bisa diubah di sini.</p>
                        {kasirRows.length === 0 ? (
                          <p className="rounded-xl bg-slate-50 p-3.5 text-sm text-slate-600">
                            Belum ada OUT dari kasir VHP untuk barang ini pada tanggal ini.
                          </p>
                        ) : (
                          <div className="divide-y divide-slate-100 rounded-xl border border-emerald-200 bg-emerald-50/40">
                            {kasirRows.map((m, i) => {
                              const meta = m.id ? webMeta.movementNotes[m.id] : undefined;
                              const noteText = meta?.pos_full_note?.trim() || meta?.note?.trim() || "";
                              return (
                                <div
                                  key={m.id ?? `kasir-${i}`}
                                  data-out-kasir-row={code}
                                  className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-sm"
                                >
                                  <div className="min-w-0">
                                    <p className="font-bold text-slate-900">{m.location || "Kasir VHP"}</p>
                                    <p className="text-xs text-slate-600">{formatDateID(m.movement_date)}</p>
                                    {noteText && (
                                      <p className="mt-0.5 text-xs text-slate-700">{noteText}</p>
                                    )}
                                  </div>
                                  <span className="shrink-0 font-bold tabular-nums text-rose-800">
                                    {`-${fmtQty(m.qty_out)} ${unit}`.trim()}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {(canManualOut || savedRows.length > 0) && (
                      <div className="space-y-2">
                        <p className="text-sm font-bold text-slate-800">OUT manual tersimpan</p>
                        {savedRows.length === 0 ? (
                          <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                            Belum ada OUT manual tersimpan untuk barang ini pada tanggal ini.
                          </p>
                        ) : (
                          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                            {savedRows.map((m, i) => {
                              const meta = m.id ? webMeta.movementNotes[m.id] : undefined;
                              const note = meta?.note ?? null;
                              const actor = formatStockActorLabel(meta?.actor_username);
                              return (
                                <div
                                  key={m.id ?? `out-man-${i}`}
                                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                                >
                                  <div>
                                    <p className="font-bold text-slate-900">{m.location || "Tanpa lokasi"}</p>
                                    {(actor || note) && (
                                      <p className="text-xs text-slate-600">
                                        {[actor ? `Oleh: ${actor}` : null, note].filter(Boolean).join(" · ")}
                                      </p>
                                    )}
                                  </div>
                                  <span className="font-bold tabular-nums text-rose-800">
                                    {`-${fmtQty(m.qty_out)} ${unit}`.trim()}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {readOnly ? (
                      <p className="rounded-xl bg-slate-50 p-3 text-xs font-medium text-slate-600">
                        Mode lihat saja: menampilkan rincian transaksi pada tanggal ini.
                      </p>
                    ) : !canManualOut ? (
                      <div
                        data-out-locked={code}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-700"
                      >
                        <p className="font-bold text-slate-900">OUT manual dikunci untuk departemen ini</p>
                        <p className="mt-1 text-xs text-slate-600">
                          Pemotongan stok OUT terisi otomatis dari penjualan kasir VHP. Untuk kirim barang ke departemen lain, gunakan kolom{" "}
                          <span className="font-semibold text-blue-800">Outgoing</span>.
                        </p>
                      </div>
                    ) : dayCanInput ? (
                      <div className="space-y-3 border-t border-slate-200 pt-4">
                        <p className="text-sm font-bold text-slate-900">Tambah OUT manual</p>
                        <label className="block text-sm font-bold text-slate-700">
                          Qty
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            value={d.qtyOut}
                            aria-invalid={hasInvalidOut || undefined}
                            onKeyDown={(e) => {
                              if (e.key === "-") e.preventDefault();
                            }}
                            onChange={(e) => patchDraft(code, { qtyOut: e.target.value })}
                            onFocus={(e) => e.currentTarget.select()}
                            onWheel={(e) => e.currentTarget.blur()}
                            placeholder="0"
                            aria-label={`Keluar ${popupItem.item_name}`}
                            className={`mt-1 min-h-11 w-full rounded-xl border px-3 py-2 text-right text-lg font-bold tabular-nums focus:outline-none ${
                              hasInvalidOut
                                ? "border-rose-600 bg-rose-50 text-rose-900 ring-1 ring-rose-500"
                                : draftOut > 0
                                  ? "border-rose-500 bg-rose-50 text-rose-900"
                                  : "border-slate-300 bg-white text-slate-900 focus:border-rose-600"
                            }`}
                          />
                        </label>
                        {hasInvalidOut && (
                          <p role="alert" className="text-xs font-bold text-rose-700">
                            Angka keluar tidak boleh negatif.
                          </p>
                        )}
                        {draftOut > 0 && (
                          <div className="space-y-1.5">
                            <p className={`text-sm font-bold ${missingLoc ? "text-amber-800" : "text-slate-700"}`}>
                              {isOutlet ? "Penjualan / Pemakaian" : "Dipakai di mana?"} {missingLoc ? "(wajib pilih)" : ""}
                            </p>
                            <div className="flex items-center gap-1">
                              <select
                                value={isSinglePreset ? d.selectedLocations[0] : ""}
                                onChange={(e) => handleQuickSelectLocation(code, e.target.value)}
                                aria-label={`Lokasi pemakaian ${popupItem.item_name}`}
                                className={`min-h-11 min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm font-semibold focus:outline-none ${
                                  missingLoc
                                    ? "border-amber-500 bg-amber-50 text-amber-900"
                                    : "border-slate-300 bg-white text-slate-900 focus:border-blue-600"
                                }`}
                              >
                                <option value="">
                                  {combinedLoc && !isSinglePreset
                                    ? combinedLoc
                                    : isOutlet
                                      ? "Penjualan / pakai..."
                                      : "Dipakai di mana..."}
                                </option>
                                {storeLocations.map((loc) => (
                                  <option key={loc} value={loc}>
                                    {loc}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => setMultiLocCode(multiOpen ? null : code)}
                                aria-expanded={multiOpen}
                                className={`min-h-11 shrink-0 rounded-lg border px-3 text-sm font-bold ${
                                  multiOpen
                                    ? "border-navy-800 bg-navy-800 text-white"
                                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                }`}
                                title="Pilih beberapa lokasi atau ketik lokasi lain"
                              >
                                {multiOpen ? "Tutup" : "+"}
                              </button>
                            </div>
                            {multiOpen && (
                              <div className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm">
                                <div className="flex flex-wrap gap-1.5">
                                  {storeLocations.map((loc) => {
                                    const active = d.selectedLocations.includes(loc);
                                    return (
                                      <button
                                        key={loc}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => toggleDraftLocation(code, loc)}
                                        className={`min-h-9 rounded-full border px-3 py-1 text-sm font-semibold ${
                                          active
                                            ? "border-navy-800 bg-navy-800 text-white"
                                            : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
                                        }`}
                                      >
                                        {loc}
                                      </button>
                                    );
                                  })}
                                </div>
                                <input
                                  type="text"
                                  value={d.customLocation}
                                  onChange={(e) => patchDraft(code, { customLocation: e.target.value })}
                                  placeholder="Ketik lokasi lain (opsional)"
                                  aria-label={`Lokasi lain ${popupItem.item_name}`}
                                  className="mt-2 min-h-10 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-blue-600 focus:outline-none"
                                />
                              </div>
                            )}
                          </div>
                        )}
                        <label className="block text-sm font-bold text-slate-700">
                          Keterangan / Catatan (opsional)
                          <input
                            type="text"
                            maxLength={200}
                            value={d.note}
                            onChange={(e) => patchDraft(code, { note: e.target.value })}
                            placeholder={
                              store === "eng"
                                ? "Contoh: Ganti lampu kamar 204 / WO-..."
                                : "Ketik keterangan pemakaian (opsional)..."
                            }
                            aria-label={`Keterangan OUT ${popupItem.item_name}`}
                            className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                          />
                        </label>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <p className="text-xs text-slate-600">
                            Keterangan langsung terhubung ke kolom Catatan di samping Stok Akhir. Tekan Simpan Keluar di bawah tabel untuk menyimpan.
                          </p>
                          <button
                            type="button"
                            onClick={() => setRowPopup(null)}
                            className="min-h-10 shrink-0 rounded-xl bg-navy-800 px-4 py-2 text-sm font-bold text-white hover:bg-navy-900"
                          >
                            Terapkan ke Draf
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                        OUT manual tidak bisa ditambah untuk tanggal ini.
                      </p>
                    )}
                  </div>
                );
              })()}

              {/* === POPUP 3: IN (RECEIVING VHP & MASUK MANUAL + ANTI-DOBEL, KHUSUS MAIN STORE) === */}
              {rowPopup.kind === "in" && showInColumn && (() => {
                const itemVhp = (popupAllMonth
                  ? vhpInMovementsAll
                  : vhpInMovementsAll.filter((m) => m.movement_date === movementDate)
                ).filter((m) => m.item_code === popupItem.item_code);
                const itemManual = (popupAllMonth
                  ? manualInMovementsAll
                  : manualInMovementsAll.filter((m) => m.movement_date === movementDate || Boolean(m.id && vhpDuplicateMatches[m.id]))
                ).filter((m) => m.item_code === popupItem.item_code);
                return (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-bold text-emerald-800">Otomatis dari Receiving VHP</p>
                      <button
                        type="button"
                        onClick={() => setPopupAllMonth((v) => !v)}
                        className="text-xs font-bold text-blue-700 hover:underline"
                      >
                        {popupAllMonth ? "Lihat hari ini saja" : "Lihat seluruh bulan"}
                      </button>
                    </div>
                    {itemVhp.length === 0 ? (
                      <p className="rounded-xl bg-slate-50 p-3.5 text-sm text-slate-600">
                        Belum ada data Receiving VHP untuk barang ini pada periode pilihan.
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 rounded-xl border border-emerald-200 bg-emerald-50/40">
                        {itemVhp.map((m, idx) => (
                          <div key={m.id ?? `vhp-${idx}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                            <div>
                              <p className="font-bold text-slate-900">{m.vhp_supplier || "Receiving VHP"}</p>
                              <p className="text-xs text-slate-600">
                                {[formatDateID(m.movement_date), m.vhp_doc_no, m.vhp_delivery_note].filter(Boolean).join(" · ")}
                              </p>
                            </div>
                            <span className="font-bold tabular-nums text-emerald-800">
                              {`+${fmtQty(m.qty_in)} ${popupItem.unit ?? ""}`.trim()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="space-y-2">
                      <p className="text-sm font-bold text-slate-800">Masuk Manual (Nota Belum Masuk VHP)</p>
                      {itemManual.length === 0 ? (
                        <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                          Belum ada catatan masuk manual untuk barang ini.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                          {itemManual.map((m, idx) => {
                            const meta = m.id ? webMeta.movementNotes[m.id] : undefined;
                            const note = meta?.note ?? null;
                            const actor = formatStockActorLabel(meta?.actor_username);
                            const match = m.id ? vhpDuplicateMatches[m.id] : undefined;
                            const isReconciled = Boolean(m.reconciled_by_movement_id);
                            return (
                              <div key={m.id ?? `man-${idx}`} className="space-y-2 px-3.5 py-2.5 text-sm">
                                <div className="flex items-center justify-between gap-2">
                                  <div>
                                    <p className={`font-bold ${isReconciled ? "line-through text-slate-400" : "text-slate-900"}`}>
                                      {`${formatDateID(m.movement_date)}${note ? ` · ${note}` : ""}`}
                                    </p>
                                    {actor && (
                                      <p className="text-xs text-slate-600">{`Oleh: ${actor}`}</p>
                                    )}
                                    {isReconciled && (
                                      <p className="text-xs font-semibold text-slate-500">Sudah dicocokkan (Pakai Data VHP)</p>
                                    )}
                                  </div>
                                  <span className={`font-bold tabular-nums ${isReconciled ? "line-through text-slate-400" : "text-emerald-800"}`}>
                                    {`+${fmtQty(m.qty_in)} ${popupItem.unit ?? ""}`.trim()}
                                  </span>
                                </div>
                                {match && !isReconciled && m.id && (
                                  <div
                                    role="alert"
                                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                                      match.matchKind === "exact"
                                        ? "border-rose-300 bg-rose-50 text-rose-950"
                                        : "border-amber-300 bg-amber-50 text-amber-950"
                                    }`}
                                  >
                                    <div>
                                      <p className="font-bold">
                                        {match.matchKind === "exact"
                                          ? "Sama persis dengan Receiving VHP"
                                          : "Ada kiriman VHP untuk barang ini"}
                                      </p>
                                      <p>
                                        {`VHP: ${formatDateID(match.vhpDate)} · +${fmtQty(match.vhpQty)}${match.vhpDocNo ? ` · ${match.vhpDocNo}` : ""}`}
                                      </p>
                                    </div>
                                    {!readOnly && canModifyRecords && (
                                      <button
                                        type="button"
                                        disabled={pending}
                                        onClick={() => handleReconcileWithVhp(m.id!, match.vhpMovementId)}
                                        className="rounded-lg bg-navy-800 px-3 py-1.5 font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                                      >
                                        Cocokkan (Pakai Data VHP)
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {dayCanInput && (
                      <form onSubmit={handleSaveManualIn} className="space-y-3 border-t border-slate-200 pt-4">
                        <p className="text-sm font-bold text-slate-900">Tambah Masuk Manual</p>
                        <div className="grid gap-3 sm:grid-cols-[110px_1fr_auto] sm:items-end">
                          <label className="block text-sm font-bold text-slate-700">
                            Qty
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              required
                              value={manualInQty}
                              onChange={(e) => setManualInQty(e.target.value)}
                              placeholder="0"
                              aria-label="Jumlah masuk manual"
                              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right text-base font-bold tabular-nums"
                            />
                          </label>
                          <label className="block text-sm font-bold text-slate-700">
                            No Nota / Catatan (opsional)
                            <input
                              type="text"
                              maxLength={200}
                              value={manualInNote}
                              onChange={(e) => setManualInNote(e.target.value)}
                              placeholder="Contoh: Nota supplier / pasar"
                              aria-label="Catatan masuk manual"
                              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                            />
                          </label>
                          <button
                            type="submit"
                            disabled={pending || !webMeta.schemaReady}
                            className="min-h-11 rounded-xl bg-emerald-700 px-5 py-2 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            {pending ? "Menyimpan..." : "Simpan"}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="flex justify-end border-t border-slate-200 px-6 py-3">
              <button
                type="button"
                onClick={() => setRowPopup(null)}
                className="min-h-10 rounded-xl px-4 py-1.5 text-sm font-bold text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal Riwayat Catatan Harian */}
      {showHistoryModal && isWebMonth && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Riwayat Catatan Harian Stok ${storeShort}`}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-xl font-bold text-slate-900">{`Riwayat Catatan Harian (${storeShort})`}</h3>
                <p className="text-base text-slate-600">
                  {readOnly
                    ? `Menampilkan ${filteredHistory.length} transaksi tersimpan (mode baca-saja).`
                    : canModifyRecords
                      ? `Menampilkan ${filteredHistory.length} transaksi. Setiap ubah atau hapus wajib menyertakan alasan dan tersimpan ke Log Permanen.`
                      : `Menampilkan ${filteredHistory.length} transaksi tersimpan (baca saja; perubahan atau penghapusan khusus akun pengelola data).`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowHistoryModal(false);
                  setHistoryModalError(null);
                  setEditing(null);
                  setConfirmDeleteId(null);
                  setDeleteMovementReason("");
                }}
                aria-label="Tutup riwayat"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-6 w-6" aria-hidden />
              </button>
            </div>

            {historyModalError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-6 py-3 text-sm font-bold text-rose-800"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                  {historyModalError}
                </span>
                <button type="button" onClick={() => setHistoryModalError(null)} aria-label="Tutup galat">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3.5">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
                <button
                  type="button"
                  onClick={() => setHistoryScope("day")}
                  className={`rounded-md px-3.5 py-2 text-base font-bold ${
                    historyScope === "day" ? "bg-navy-800 text-white" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Tanggal {formatDateID(movementDate)} ({dayHistoryCount})
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryScope("month")}
                  className={`rounded-md px-3.5 py-2 text-base font-bold ${
                    historyScope === "month" ? "bg-navy-800 text-white" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Semua bulan ini ({movements.length})
                </button>
              </div>
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Cari barang / lokasi..."
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4">
              {editing && canModifyRecords && (
                <form onSubmit={handleSaveEdit} className="mb-4 rounded-xl border border-blue-200 bg-blue-50/70 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-lg font-bold text-navy-900">Ubah catatan: {editing.itemName}</p>
                    <button
                      type="button"
                      onClick={() => setEditing(null)}
                      className="rounded-lg p-1.5 text-slate-600 hover:bg-white"
                      aria-label="Tutup edit"
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <div className="text-sm font-bold text-slate-700">
                      <span className="mb-1 block">Tanggal</span>
                      <DateInputID
                        value={editing.movementDate}
                        min={bounds.min}
                        max={editMaxDate}
                        aria-label="Tanggal transaksi"
                        onChange={(nextIso) => setEditing({ ...editing, movementDate: nextIso })}
                        className="w-full"
                      />
                    </div>
                    {(showInColumn || Number(editing.qtyIn || 0) > 0) && (
                      <label className="text-sm font-bold text-emerald-800">
                        Masuk (IN)
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={editing.qtyIn}
                          disabled={!showInColumn}
                          onChange={(e) => setEditing({ ...editing, qtyIn: e.target.value })}
                          className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-bold disabled:bg-slate-100"
                        />
                      </label>
                    )}
                    {(canManualOut || editing.movementKind === "wip_out" || Number(editing.qtyOut || 0) > 0) && (
                      <label className="text-sm font-bold text-rose-800">
                        Keluar (OUT)
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={editing.qtyOut}
                          disabled={!canManualOut && editing.movementKind !== "wip_out"}
                          onChange={(e) => setEditing({ ...editing, qtyOut: e.target.value })}
                          className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-bold disabled:bg-slate-100"
                        />
                      </label>
                    )}
                  </div>
                  {Number(editing.qtyOut || 0) > 0 && (
                    <div className="mt-3">
                      <p className="text-sm font-bold text-slate-700">Lokasi pemakaian</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {storeLocations.map((loc) => {
                          const active = editing.selectedLocations.includes(loc);
                          return (
                            <button
                              key={loc}
                              type="button"
                              onClick={() =>
                                setEditing({
                                  ...editing,
                                  selectedLocations: active
                                    ? editing.selectedLocations.filter((x) => x !== loc)
                                    : [...editing.selectedLocations, loc],
                                })
                              }
                              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                                active ? "border-navy-800 bg-navy-800 text-white" : "border-slate-300 bg-white text-slate-700"
                              }`}
                            >
                              {loc}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        type="text"
                        value={editing.customLocation}
                        onChange={(e) => setEditing({ ...editing, customLocation: e.target.value })}
                        placeholder="Lokasi lain (opsional)"
                        className="mt-2.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base"
                      />
                    </div>
                  )}
                  <input
                    type="text"
                    maxLength={200}
                    value={editing.note}
                    onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                    placeholder="Catatan baris transaksi (opsional)"
                    className="mt-3 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base"
                  />
                  <label className="mt-3 block text-sm font-bold text-navy-900">
                    Alasan / Catatan Perubahan (Wajib untuk Log Permanen)
                    <input
                      type="text"
                      required
                      minLength={3}
                      maxLength={300}
                      value={editing.changeNote}
                      onChange={(e) => setEditing({ ...editing, changeNote: e.target.value })}
                      placeholder="Contoh: Koreksi jumlah keluar sesuai bon gudang"
                      className="mt-1 min-h-11 w-full rounded-lg border border-blue-300 bg-white px-3.5 py-2 text-base"
                    />
                  </label>
                  <div className="mt-3 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing(null)}
                      className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-base font-semibold text-slate-700"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={pending}
                      className="rounded-lg bg-navy-800 px-5 py-2 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                    >
                      Simpan perubahan
                    </button>
                  </div>
                </form>
              )}

              {filteredHistory.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-6 text-center text-lg text-slate-600">
                  Belum ada catatan transaksi untuk pilihan ini.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {filteredHistory.map((m, idx) => {
                    const item = itemByCode.get(m.item_code);
                    const meta = m.id ? webMeta.movementNotes[m.id] : undefined;
                    const note = meta?.note ?? null;
                    const linkedTr = m.transfer_id ? transfers.find((t) => t.id === m.transfer_id) : undefined;
                    const rowKey = m.id ?? `${m.movement_date}-${m.item_code}-${idx}`;
                    const isTransferMov = m.movement_kind === "transfer_in" || m.movement_kind === "transfer_out";
                    const isVhpMov = m.movement_kind === "in_vhp" || m.movement_kind === "out_vhp" || linkedTr?.source === "vhp_sync";
                    const actorName = isVhpMov
                      ? null
                      : formatStockActorLabel(linkedTr?.created_by_username ?? meta?.actor_username ?? null);
                    const isManualMenuMov = m.movement_kind === "out_manual_menu";
                    const isReconciledMov = Boolean(m.reconciled_by_movement_id);
                    const outDupMatch = m.id && !isReconciledMov ? vhpOutDuplicateMatches[m.id] : undefined;
                    const canDirectlyEdit = Boolean(
                      m.id && canModifyRecords && !isTransferMov && !isVhpMov && !isManualMenuMov && !isReconciledMov,
                    );
                    const kindLabel =
                      m.movement_kind === "in_vhp"
                        ? "Receiving VHP"
                        : m.movement_kind === "out_vhp"
                          ? "Otomatis Kasir VHP"
                          : m.movement_kind === "out_manual_menu"
                            ? "Manual Breakfast/Banquet"
                            : m.movement_kind === "wip_in"
                              ? "Produksi Setengah Jadi"
                              : m.movement_kind === "wip_out"
                                ? "Bahan Produksi WIP"
                                : m.movement_kind === "transfer_in"
                                  ? "Ingoing"
                                  : m.movement_kind === "transfer_out"
                                    ? "Outgoing"
                                    : m.movement_kind === "in_manual"
                                      ? "Masuk Manual"
                                      : null;
                    return (
                      <div key={rowKey} className="space-y-2 py-3.5 text-base">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 text-lg font-bold text-slate-900">
                              <span>
                                {item?.item_name ?? m.item_code}{" "}
                                <span className="text-sm font-normal text-slate-500">({m.item_code})</span>
                              </span>
                              {kindLabel && (
                                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                                  {kindLabel}
                                </span>
                              )}
                              {m.reconciled_by_movement_id && (
                                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                                  Cocok VHP
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 text-base text-slate-600">
                              {formatDateID(m.movement_date)}
                              {m.qty_in ? (
                                <span className="ml-2 font-bold text-emerald-700">
                                  +{fmtQty(m.qty_in)} {item?.unit ?? ""} masuk
                                </span>
                              ) : null}
                              {m.qty_out ? (
                                <span className="ml-2 font-bold text-rose-700">
                                  -{fmtQty(m.qty_out)} {item?.unit ?? ""} keluar ({m.location ?? "Lokasi tidak diisi"})
                                </span>
                              ) : null}
                              {actorName ? (
                                <span className="ml-2 font-medium text-slate-600">· oleh {actorName}</span>
                              ) : null}
                              {note ? <span className="ml-2 text-slate-500">· {note}</span> : null}
                            </p>
                          </div>
                          {canDirectlyEdit ? (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => startEditMovement(m)}
                                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-base font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                <Edit3 className="h-4 w-4" aria-hidden />
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => {
                                  setConfirmDeleteId(confirmDeleteId === m.id ? null : m.id!);
                                  setDeleteMovementReason("");
                                  setHistoryModalError(null);
                                }}
                                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-rose-200 px-3.5 py-2 text-base font-semibold text-rose-700 hover:bg-rose-50"
                              >
                                <Trash2 className="h-4 w-4" aria-hidden />
                                Hapus
                              </button>
                            </div>
                          ) : isTransferMov ? (
                            <span className="text-xs font-semibold text-slate-500">
                              {readOnly ? "Outgoing antar-divisi" : "Ubah lewat Outgoing"}
                            </span>
                          ) : isManualMenuMov ? (
                            <span className="text-xs font-semibold text-emerald-700">
                              {readOnly ? "Manual Breakfast/Banquet" : "Ubah lewat Breakfast FIT & Banquet"}
                            </span>
                          ) : isVhpMov ? (
                            <span className="text-xs font-semibold text-emerald-700">Otomatis VHP</span>
                          ) : isReconciledMov ? (
                            <span className="text-xs font-semibold text-slate-500">Terkunci (Cocok VHP)</span>
                          ) : null}
                        </div>

                        {outDupMatch && !isReconciledMov && m.id && (
                          <div
                            role="alert"
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                              outDupMatch.matchKind === "exact"
                                ? "border-rose-300 bg-rose-50 text-rose-950"
                                : "border-amber-300 bg-amber-50 text-amber-950"
                            }`}
                          >
                            <div>
                              <p className="font-bold">
                                {outDupMatch.matchKind === "exact"
                                  ? "Sama persis dengan OUT Kasir VHP"
                                  : "Mirip dengan OUT Kasir VHP"}
                              </p>
                              <p>
                                {`Kasir VHP: ${formatDateID(outDupMatch.vhpDate)} · -${fmtQty(outDupMatch.vhpQty)}${outDupMatch.vhpLocation ? ` · ${outDupMatch.vhpLocation}` : ""}`}
                              </p>
                            </div>
                            {!readOnly && canModifyRecords && (
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => handleReconcileOutWithVhp(m.id!, outDupMatch.vhpMovementId)}
                                className="rounded-lg bg-navy-800 px-3 py-1.5 font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                              >
                                Cocokkan (Pakai Data VHP)
                              </button>
                            )}
                          </div>
                        )}

                        {canDirectlyEdit && confirmDeleteId === m.id && (
                          <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5">
                            <label className="block text-sm font-bold text-rose-900">
                              Alasan penghapusan transaksi (Wajib untuk Log Permanen)
                              <input
                                type="text"
                                required
                                minLength={3}
                                maxLength={300}
                                value={deleteMovementReason}
                                onChange={(e) => setDeleteMovementReason(e.target.value)}
                                placeholder="Contoh: Input ganda / salah pilih tanggal"
                                className="mt-1.5 min-h-10 w-full rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                              />
                            </label>
                            <div className="mt-2.5 flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setDeleteMovementReason("");
                                }}
                                className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700"
                              >
                                Batal
                              </button>
                              <button
                                type="button"
                                disabled={pending || deleteMovementReason.trim().length < 3}
                                onClick={() => handleDeleteMovement(m.id!)}
                                className="min-h-10 rounded-lg bg-rose-700 px-4 py-1.5 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                              >
                                {pending ? "Menghapus..." : "Yakin Hapus Transaksi"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Tambah Barang Baru atau Edit / Opname Barang (dibuka langsung dari tombol + Tambah Barang atau ikon pensil pada baris) */}
      {!readOnly && itemEditor && isWebMonth && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            itemEditor.mode === "create"
              ? `Tambah Barang Baru (${storeShort})`
              : `Edit Barang / Opname (${storeShort})`
          }
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-xl font-bold text-slate-900">
                  {itemEditor.mode === "create"
                    ? `Tambah Barang Baru (${storeShort})`
                    : `Edit Barang / Opname (${storeShort})`}
                </h3>
                {itemEditor.mode === "update" && (
                  <p className="mt-0.5 text-sm text-slate-600">
                    {`Kode ${itemEditor.itemCode} · Sisa stok saat ini: ${fmtQty(itemEditor.currentClosing)} ${itemEditor.unit || ""}`.trim()}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setItemEditor(null);
                  setItemModalError(null);
                }}
                aria-label="Tutup formulir barang"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-6 w-6" aria-hidden />
              </button>
            </div>

            {itemModalError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-6 py-3 text-sm font-bold text-rose-800"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                  {itemModalError}
                </span>
                <button type="button" onClick={() => setItemModalError(null)} aria-label="Tutup galat">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            )}

            <form onSubmit={handleSaveItem} className="space-y-4 p-6">
              {itemEditor.mode === "create" && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
                      <Package className="h-4 w-4 text-navy-800" aria-hidden />
                      <span>
                        {itemEditor.fromVhpMaster
                          ? `Terhubung ke Master Barang VHP (${itemEditor.itemCode})`
                          : "Wajib Pilih dari Master Barang VHP"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const nextOpen = !masterPickerOpen;
                          setMasterPickerOpen(nextOpen);
                          if (nextOpen && !masterLoaded) {
                            void runMasterSearch(masterQuery, masterGroup);
                          }
                        }}
                        className="rounded-lg bg-navy-800 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-navy-900"
                      >
                        {masterPickerOpen
                          ? "Tutup Pencarian"
                          : itemEditor.fromVhpMaster
                            ? "Ganti Barang VHP"
                            : "Pilih dari Master Barang VHP"}
                      </button>
                    </div>
                  </div>
                  {itemEditor.fromVhpMaster && (
                    <p className="mt-1.5 text-xs text-slate-600">
                      {`Nomor artikel, nama, dan satuan mengikuti Master Barang VHP${itemEditor.masterContent && itemEditor.masterContent > 1 ? ` (isi kemasan ${itemEditor.masterContent.toLocaleString("id-ID")})` : ""}.`}
                    </p>
                  )}
                  {masterPickerOpen && (
                    <div className="mt-3 space-y-2.5 border-t border-slate-200 pt-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="search"
                          value={masterQuery}
                          onChange={(e) => setMasterQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void runMasterSearch(masterQuery, masterGroup);
                            }
                          }}
                          placeholder="Ketik nama atau kode artikel VHP..."
                          aria-label="Cari di Master Barang VHP"
                          className="min-h-10 min-w-[180px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
                        />
                        <select
                          value={masterGroup}
                          onChange={(e) => {
                            const nextG = e.target.value;
                            setMasterGroup(nextG);
                            void runMasterSearch(masterQuery, nextG);
                          }}
                          aria-label="Kelompok Master Barang VHP"
                          className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-semibold text-slate-800"
                        >
                          <option value="">Semua Kelompok</option>
                          <option value="1">Makanan</option>
                          <option value="2">Minuman</option>
                          <option value="3">Material</option>
                          <option value="4">Engineering</option>
                          <option value="5">Proyek</option>
                          <option value="9">Aset Tetap</option>
                        </select>
                        <button
                          type="button"
                          disabled={masterLoading}
                          onClick={() => void runMasterSearch(masterQuery, masterGroup)}
                          className="min-h-10 rounded-lg border border-navy-800 bg-white px-3.5 text-sm font-bold text-navy-800 hover:bg-navy-50 disabled:opacity-50"
                        >
                          {masterLoading ? "Mencari..." : "Cari"}
                        </button>
                      </div>
                      {masterError && (
                        <p className="text-xs font-semibold text-rose-700">{masterError}</p>
                      )}
                      {masterLoaded && !masterLoading && masterResults.length === 0 ? (
                        <p className="rounded-lg border border-slate-200 bg-white p-3 text-center text-xs text-slate-600">
                          {masterQuery || masterGroup
                            ? "Barang belum terdaftar di Master Barang VHP. Minta Pak Trian daftarkan dulu di VHP; setelah masuk VHP, otomatis tampil di sini."
                            : "Data Master Barang VHP belum terisi. Tunggu sinkronisasi VHP Cloud atau hubungi Pak Trian."}
                        </p>
                      ) : masterResults.length > 0 ? (
                        <div className="max-h-52 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                          {masterResults.map((m) => (
                            <button
                              key={m.item_code}
                              type="button"
                              onClick={() => handlePickMasterItem(m)}
                              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm transition hover:bg-blue-50"
                            >
                              <div className="min-w-0">
                                <span className="font-bold tabular-nums text-navy-900">{m.item_code}</span>
                                <span className="ml-2 font-semibold text-slate-900">{m.item_name}</span>
                              </div>
                              <span className="shrink-0 text-xs font-semibold text-slate-600">
                                {m.unit || "-"}
                                {m.content > 1 ? ` · isi ${m.content.toLocaleString("id-ID")}` : ""}
                              </span>
                            </button>
                          ))}
                          {masterTotal > masterResults.length && (
                            <p className="bg-slate-50 px-3 py-1.5 text-center text-xs text-slate-500">
                              {`Menampilkan ${masterResults.length} dari ${masterTotal.toLocaleString("id-ID")} barang — ketik lebih rinci untuk mempersempit.`}
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-base font-bold text-slate-700 sm:col-span-2">
                  Nama Barang
                  <input
                    type="text"
                    required
                    minLength={2}
                    readOnly={itemEditor.mode === "create" || Boolean(itemEditor.fromVhpMaster)}
                    value={itemEditor.itemName}
                    onChange={(e) => setItemEditor({ ...itemEditor, itemName: e.target.value })}
                    placeholder={
                      itemEditor.mode === "create"
                        ? "Pilih barang dari Master Barang VHP di atas"
                        : "Contoh: Sabun Cair Kamar 500 ml"
                    }
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base font-medium read-only:bg-slate-100 read-only:text-slate-700"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  Kode Barang (otomatis dari VHP)
                  <input
                    type="text"
                    disabled
                    value={itemEditor.itemCode}
                    onChange={(e) => setItemEditor({ ...itemEditor, itemCode: e.target.value })}
                    placeholder="Otomatis dari Master Barang VHP"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base disabled:bg-slate-100 disabled:text-slate-600"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  Satuan
                  <input
                    type="text"
                    readOnly={itemEditor.mode === "create"}
                    value={itemEditor.unit}
                    onChange={(e) => setItemEditor({ ...itemEditor, unit: e.target.value })}
                    placeholder={itemEditor.mode === "create" ? "Otomatis dari VHP" : "Pcs / Pack / Carton"}
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base read-only:bg-slate-100 read-only:text-slate-700"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  {`Stok Awal (${prevEnd.short})`}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={itemEditor.stockAwal}
                    onChange={(e) => setItemEditor({ ...itemEditor, stockAwal: e.target.value })}
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  Harga Rata-rata per Satuan (Rp)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={itemEditor.averagePrice}
                    onChange={(e) => setItemEditor({ ...itemEditor, averagePrice: e.target.value })}
                    placeholder="Opsional (Rp)"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>

                <label className="text-base font-bold text-navy-900 sm:col-span-2">
                  {itemEditor.mode === "update"
                    ? "Catatan / Alasan Perubahan (Wajib untuk Log Permanen)"
                    : "Catatan Penambahan (opsional, tercatat di Log Permanen)"}
                  <input
                    type="text"
                    required={itemEditor.mode === "update"}
                    minLength={itemEditor.mode === "update" ? 3 : undefined}
                    maxLength={300}
                    value={itemEditor.changeNote}
                    onChange={(e) => setItemEditor({ ...itemEditor, changeNote: e.target.value })}
                    placeholder={
                      itemEditor.mode === "update"
                        ? "Contoh: Koreksi hasil stock opname fisik 2 Des / update harga beli terbaru"
                        : "Contoh: Barang baru dari pengadaan Desember"
                    }
                    className={`mt-1.5 min-h-12 w-full rounded-xl border px-3.5 py-2 text-base focus:outline-none ${
                      itemEditor.mode === "update"
                        ? "border-blue-300 bg-blue-50/40 focus:border-blue-600"
                        : "border-slate-300 bg-white focus:border-blue-600"
                    }`}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                {itemEditor.mode === "update" ? (
                  <button
                    type="button"
                    onClick={() =>
                      setItemEditor((prev) =>
                        prev ? { ...prev, deleteExpanded: !prev.deleteExpanded, deleteHasMovements: null } : prev,
                      )
                    }
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-4 py-2 text-sm font-bold text-rose-700 hover:bg-rose-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                    {itemEditor.deleteExpanded ? "Tutup Opsi Hapus" : "Hapus Barang Ini"}
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setItemEditor(null);
                      setItemModalError(null);
                    }}
                    className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={
                      pending ||
                      !webMeta.schemaReady ||
                      (itemEditor.mode === "create" && !itemEditor.fromVhpMaster)
                    }
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-6 py-2.5 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                  >
                    <Save className="h-5 w-5" aria-hidden />
                    {pending
                      ? "Menyimpan..."
                      : itemEditor.mode === "create"
                        ? "Simpan Barang Baru"
                        : "Simpan Perubahan"}
                  </button>
                </div>
              </div>
            </form>

            {/* Drawer Hapus Barang diletakkan di luar <form> edit agar menekan Enter pada alasan hapus tidak mengirim form simpan edit */}
            {itemEditor.mode === "update" && itemEditor.deleteExpanded && (
              <div className="border-t border-rose-200 px-6 pb-6 pt-4">
                <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/70 p-4">
                  <p className="text-sm font-bold text-rose-900">
                    {`Hapus "${itemEditor.itemName}" (${itemEditor.itemCode}) dari ${storeShort} bulan ${activeMonth ? monthNameId(activeMonth) : "ini"}?`}
                  </p>
                  <p className="text-xs text-rose-800">
                    Arsip bulan sebelumnya tetap aman, barang yang dihapus tidak akan muncul kembali saat sinkronisasi otomatis, dan penghapusan ini tercatat permanen di Log Audit.
                  </p>

                  {itemEditor.deleteHasMovements !== null && itemEditor.deleteHasMovements > 0 && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                      <p className="font-bold">
                        {`Barang ini sudah punya ${itemEditor.deleteHasMovements} catatan harian di bulan ini.`}
                      </p>
                      <p className="mt-0.5 text-xs">
                        Jika dilanjutkan, barang beserta seluruh catatan masuk/keluarnya di bulan ini ikut terhapus (dan tetap tersimpan rekam jejaknya di Log Permanen).
                      </p>
                    </div>
                  )}

                  <label className="block text-sm font-bold text-rose-900">
                    Alasan Penghapusan Barang (Wajib untuk Log Permanen)
                    <input
                      type="text"
                      minLength={3}
                      maxLength={300}
                      value={itemEditor.deleteReason}
                      onChange={(e) => setItemEditor({ ...itemEditor, deleteReason: e.target.value })}
                      placeholder="Contoh: Barang sudah tidak dipakai / duplikat kode"
                      className="mt-1.5 min-h-11 w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm text-slate-900"
                    />
                  </label>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setItemEditor((prev) =>
                          prev ? { ...prev, deleteExpanded: false, deleteHasMovements: null } : prev,
                        )
                      }
                      className="min-h-10 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700"
                    >
                      Batal
                    </button>
                    {itemEditor.deleteHasMovements !== null && itemEditor.deleteHasMovements > 0 ? (
                      <button
                        type="button"
                        disabled={pending || itemEditor.deleteReason.trim().length < 3}
                        onClick={() => handleDeleteEditedItem(true)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-1.5 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                        {pending ? "Menghapus..." : "Hapus Beserta Catatannya"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={pending || itemEditor.deleteReason.trim().length < 3}
                        onClick={() => handleDeleteEditedItem(false)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-1.5 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                        {pending ? "Menghapus..." : "Ya, Hapus Barang Ini"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal Produksi & Opname Awal Barang Setengah Jadi (F&B) */}
      {!readOnly && wipModal && isSemiFinishedPart && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={wipModal.mode === "produce" ? "Catat Produksi Barang Setengah Jadi" : "Opname Awal Barang Setengah Jadi"}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setWipModal(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-xl font-bold text-slate-900">
                  {wipModal.mode === "produce"
                    ? `Catat Produksi Barang Setengah Jadi (${storeShort})`
                    : `Opname Awal Barang Setengah Jadi (${storeShort})`}
                </h3>
                <p className="mt-0.5 text-sm text-slate-600">
                  {wipModal.mode === "produce"
                    ? `Tanggal ${formatDateID(movementDate)} · Menambah stok barang setengah jadi & memotong bahan baku penyusun otomatis.`
                    : `Periode ${activeMonth ? monthNameId(activeMonth) : ""} · Masukkan hasil opname awal agar penjualan kasir langsung memotong stok setengah jadi ini.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWipModal(null)}
                aria-label="Tutup modal barang setengah jadi"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>

            <form onSubmit={handleSubmitWipModal} className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {wipCatalogError && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-800">
                  {wipCatalogError}
                </div>
              )}
              {wipModalError && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-bold text-rose-800">
                  {wipModalError}
                </div>
              )}

              <div className="space-y-2">
                <label className="block text-sm font-bold text-slate-800">
                  Pilih Barang Setengah Jadi (dari Sub-Resep VHP)
                  <input
                    type="search"
                    value={wipSearch}
                    onChange={(e) => setWipSearch(e.target.value)}
                    placeholder="Saring resep (contoh: Dough Pizza, Simple Syrup, Kimchi)..."
                    className="mt-1 min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                </label>
                <select
                  required
                  value={wipModal.recipeNo ?? ""}
                  disabled={wipCatalogLoading}
                  onChange={(e) => handleSelectWipRecipe(e.target.value)}
                  aria-label="Dropdown barang setengah jadi VHP"
                  className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="">
                    {wipCatalogLoading ? "Memuat daftar sub-resep VHP..." : "Pilih barang setengah jadi..."}
                  </option>
                  {wipCatalog
                    .filter((r) => {
                      const q = wipSearch.trim().toLowerCase();
                      return !q || r.recipeName.toLowerCase().includes(q) || String(r.recipeNo).includes(q);
                    })
                    .map((r) => (
                      <option key={r.recipeNo} value={r.recipeNo}>
                        {`${r.recipeName} (#${r.recipeNo} · dipakai ${r.usedByCount} menu)`}
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-sm font-bold text-slate-800 sm:col-span-1">
                  {wipModal.mode === "produce" ? "Jumlah Produksi" : "Stok Awal Opname"}
                  <input
                    type="number"
                    min={wipModal.mode === "produce" ? "0.001" : "0"}
                    step="any"
                    required
                    value={wipModal.qty}
                    onChange={(e) => handleChangeWipQty(e.target.value)}
                    aria-label={wipModal.mode === "produce" ? "Jumlah produksi setengah jadi" : "Stok awal setengah jadi"}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right text-base font-bold tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </label>
                <label className="block text-sm font-bold text-slate-800">
                  Satuan
                  <input
                    type="text"
                    maxLength={24}
                    value={wipModal.unit}
                    onChange={(e) => setWipModal({ ...wipModal, unit: e.target.value })}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-slate-900"
                  />
                </label>
                <label className="block text-sm font-bold text-slate-800">
                  Catatan (opsional)
                  <input
                    type="text"
                    maxLength={200}
                    value={wipModal.note}
                    onChange={(e) => setWipModal({ ...wipModal, note: e.target.value })}
                    placeholder="Contoh: Batch pagi"
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                </label>
              </div>

              {wipModal.mode === "produce" && (
                <div className="space-y-2">
                  <p className="text-sm font-bold text-slate-800">
                    Bahan Baku yang Dipotong dari Stok ({wipModal.ingredients.length} bahan dari resep VHP)
                  </p>
                  {wipModal.ingredients.length === 0 ? (
                    <p className="rounded-xl bg-slate-50 p-3.5 text-sm text-slate-600">
                      Pilih barang setengah jadi di atas untuk melihat rincian tepung dan bahan baku penyusunnya.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70">
                      {wipModal.ingredients.map((ing, idx) => (
                        <div key={ing.itemCode} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-slate-900">{ing.itemName}</p>
                            <p className="text-xs tabular-nums text-slate-500">
                              {`${ing.itemCode} · standar ${fmtPreciseQty(ing.qtyPerUnit)} ${ing.unit ?? ""}/satuan`}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={ing.qtyOut}
                              onChange={(e) => {
                                const val = e.target.value;
                                setWipModal((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        ingredients: prev.ingredients.map((row, i) =>
                                          i === idx ? { ...row, qtyOut: val } : row,
                                        ),
                                      }
                                    : prev,
                                );
                              }}
                              aria-label={`Qty bahan ${ing.itemName}`}
                              className="min-h-10 w-28 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-right text-sm font-bold tabular-nums text-rose-800"
                            />
                            <span className="w-12 text-xs font-semibold text-slate-600">{ing.unit ?? ""}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setWipModal(null)}
                  className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={pending || !wipModal.recipeNo}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2 text-sm font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" aria-hidden />
                  {pending
                    ? "Menyimpan..."
                    : wipModal.mode === "produce"
                      ? "Simpan Produksi & Potong Bahan"
                      : "Simpan Opname Awal"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Log Perubahan Permanen */}
      <AuditLogModal
        open={showAuditModal}
        onClose={() => setShowAuditModal(false)}
        title={storeShort}
        moduleKind="stock"
        auditLogs={auditLogs}
        periodKey={activeMonth}
      />
    </div>
  );
}
