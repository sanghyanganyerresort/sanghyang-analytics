"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  History,
  Lock,
  Maximize2,
  Minimize2,
  PackagePlus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteHkMovement,
  deleteHkWebItem,
  pullStoreSheetAndRefreshOpening,
  recordHkDailyMovements,
  saveHkWebItem,
  updateHkMovement,
} from "@/lib/actions/hk-stock";
import { formatDateID } from "@/lib/format-date";
import {
  computeItemPreviewStock,
  formatLocationsSelection,
  getStoreLocations,
  paginateItems,
  parseLocationsSelection,
  previousMonthEndLabel,
  shiftDateWithinMonth,
  sortHkItemsForInput,
  suggestNextWebMonth,
  type DailyMovementDraft,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import type { HkItemRow, HkMovementRow, StoreWebMeta } from "@/lib/sheets/queries";

const PAGE_SIZE = 50;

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

function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined) return "0";
  return n.toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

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
  movementDate: string;
  qtyIn: string;
  qtyOut: string;
  selectedLocations: string[];
  customLocation: string;
  note: string;
}

export function HkDailyInput({
  store = "hk",
  storeShort = "HK",
  tab,
  items,
  movements,
  months,
  activeMonth,
  webMeta,
  todayIso,
}: {
  store?: WebStockStore;
  storeShort?: string;
  tab?: string;
  items: HkItemRow[];
  movements: HkMovementRow[];
  months: string[];
  activeMonth: string | null;
  webMeta: StoreWebMeta;
  todayIso: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const activeTab = tab ?? store;
  const storeLocations = useMemo(() => getStoreLocations(store), [store]);

  const suggestedMonth = suggestNextWebMonth(months, todayIso);
  const activeMode: "sheet" | "web" = activeMonth ? (webMeta.monthModes[activeMonth] ?? "sheet") : "sheet";
  const isWebMonth = Boolean(activeMonth && activeMode === "web");
  const firstWebMonth = useMemo(
    () => months.find((m) => webMeta.monthModes[m] === "web") ?? null,
    [months, webMeta.monthModes],
  );
  const prevSheetMonth = useMemo(() => {
    if (!activeMonth) return null;
    if (!isWebMonth) return activeMonth;
    const older = months.filter((m) => m < activeMonth).sort().reverse();
    const prev = older[0] ?? null;
    return prev && webMeta.monthModes[prev] !== "web" ? prev : null;
  }, [activeMonth, isWebMonth, months, webMeta.monthModes]);
  const [pullingSheet, setPullingSheet] = useState<boolean>(false);

  const bounds = activeMonth ? monthBounds(activeMonth) : { min: todayIso, max: todayIso };
  const defaultDate =
    activeMonth && todayIso >= bounds.min && todayIso <= bounds.max ? todayIso : bounds.min;
  const prevEnd = activeMonth ? previousMonthEndLabel(activeMonth) : { full: "bulan sebelumnya", short: "Awal" };

  const [movementDate, setMovementDate] = useState<string>(defaultDate);
  const [search, setSearch] = useState<string>("");
  const [stockFilter, setStockFilter] = useState<"all" | "in_stock" | "filled">("all");
  const [page, setPage] = useState<number>(1);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [multiLocCode, setMultiLocCode] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Modal riwayat & modal kelola barang
  const [showHistoryModal, setShowHistoryModal] = useState<boolean>(false);
  const [historyScope, setHistoryScope] = useState<"day" | "month">("day");
  const [historySearch, setHistorySearch] = useState<string>("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditMovementState | null>(null);

  const [showItemModal, setShowItemModal] = useState<boolean>(false);
  const [itemMode, setItemMode] = useState<"new" | "edit" | "delete">("new");
  const [editItemCode, setEditItemCode] = useState<string>("");
  const [deleteItemCode, setDeleteItemCode] = useState<string>("");
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<boolean>(false);
  const [deleteHasMovements, setDeleteHasMovements] = useState<number | null>(null);
  const [itemCodeInput, setItemCodeInput] = useState<string>("");
  const [itemNameInput, setItemNameInput] = useState<string>("");
  const [itemUnitInput, setItemUnitInput] = useState<string>("Pcs");
  const [itemStockAwalInput, setItemStockAwalInput] = useState<string>("0");
  const [itemPriceInput, setItemPriceInput] = useState<string>("");

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (showItemModal) setShowItemModal(false);
        else if (showHistoryModal) setShowHistoryModal(false);
        else if (multiLocCode) setMultiLocCode(null);
        else setIsFullscreen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isFullscreen, showItemModal, showHistoryModal, multiLocCode]);

  const prevDate = shiftDateWithinMonth(movementDate, -1, bounds.min, bounds.max);
  const nextDate = shiftDateWithinMonth(movementDate, 1, bounds.min, bounds.max);

  const orderedItems = useMemo(() => sortHkItemsForInput(items), [items]);
  const itemsByName = useMemo(
    () => [...items].sort((a, b) => a.item_name.localeCompare(b.item_name, "id")),
    [items],
  );
  const itemByCode = useMemo(() => new Map(items.map((i) => [i.item_code, i])), [items]);

  const inStockCount = useMemo(
    () => orderedItems.filter((i) => (i.stock_akhir ?? 0) > 0).length,
    [orderedItems],
  );

  const savedDayTotalsByCode = useMemo(() => {
    const map = new Map<string, { qtyIn: number; qtyOut: number }>();
    for (const m of movements) {
      if (m.movement_date !== movementDate) continue;
      const cur = map.get(m.item_code) ?? { qtyIn: 0, qtyOut: 0 };
      cur.qtyIn += m.qty_in ?? 0;
      cur.qtyOut += m.qty_out ?? 0;
      map.set(m.item_code, cur);
    }
    return map;
  }, [movements, movementDate]);

  const filledEntries = useMemo(() => {
    const list: { itemCode: string; draft: RowDraft; missingLocation: boolean }[] = [];
    for (const item of orderedItems) {
      const d = drafts[item.item_code];
      if (!hasDraftInput(d)) continue;
      const qtyOut = Number(d.qtyOut || 0);
      const loc = formatLocationsSelection(d.selectedLocations, d.customLocation);
      list.push({
        itemCode: item.item_code,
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

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedItems.filter((item) => {
      if (stockFilter === "in_stock" && !((item.stock_akhir ?? 0) > 0)) return false;
      if (stockFilter === "filled" && !hasDraftInput(drafts[item.item_code])) return false;
      if (!q) return true;
      return item.item_name.toLowerCase().includes(q) || item.item_code.toLowerCase().includes(q);
    });
  }, [orderedItems, search, stockFilter, drafts]);

  const paged = useMemo(
    () => paginateItems(filteredItems, page, PAGE_SIZE),
    [filteredItems, page],
  );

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
        const note = m.id ? (webMeta.movementNotes[m.id]?.note ?? "").toLowerCase() : "";
        return name.includes(q) || m.item_code.toLowerCase().includes(q) || loc.includes(q) || note.includes(q);
      })
      .sort((a, b) => b.movement_date.localeCompare(a.movement_date) || (b.id ?? "").localeCompare(a.id ?? ""));
  }, [movements, historyScope, movementDate, historySearch, itemByCode, webMeta.movementNotes]);

  function goToPage(nextPage: number) {
    setPage(nextPage);
    if (typeof scrollRef.current?.scrollTo === "function") {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function patchDraft(itemCode: string, patch: Partial<RowDraft>) {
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
    setDrafts((prev) => {
      if (!(itemCode in prev)) return prev;
      const copy = { ...prev };
      delete copy[itemCode];
      return copy;
    });
    if (multiLocCode === itemCode) setMultiLocCode(null);
  }

  function toggleDraftLocation(itemCode: string, loc: string) {
    const cur = drafts[itemCode] ?? EMPTY_DRAFT;
    const exists = cur.selectedLocations.includes(loc);
    patchDraft(itemCode, {
      selectedLocations: exists
        ? cur.selectedLocations.filter((x) => x !== loc)
        : [...cur.selectedLocations, loc],
    });
  }

  function handleQuickSelectLocation(itemCode: string, value: string) {
    if (!value) {
      patchDraft(itemCode, { selectedLocations: [], customLocation: "" });
      return;
    }
    patchDraft(itemCode, { selectedLocations: [value], customLocation: "" });
  }

  function handlePullPreviousSheet() {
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

  function handleSaveAll() {
    setFeedback(null);
    if (filledEntries.length === 0) {
      setFeedback({ error: "Isi angka Masuk atau Keluar minimal pada 1 barang dulu." });
      return;
    }
    if (missingLocationCount > 0) {
      setFeedback({ error: `Ada ${missingLocationCount} barang keluar yang belum memilih lokasi pemakaian.` });
      return;
    }

    const entries: DailyMovementDraft[] = filledEntries.map(({ itemCode, draft }) => ({
      itemCode,
      qtyIn: Number(draft.qtyIn || 0),
      qtyOut: Number(draft.qtyOut || 0),
      location: formatLocationsSelection(draft.selectedLocations, draft.customLocation),
      note: draft.note.trim() || null,
    }));

    startTransition(async () => {
      const res = await recordHkDailyMovements({ store, movementDate, entries });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setDrafts({});
        setMultiLocCode(null);
        if (stockFilter === "filled") setStockFilter("all");
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function startEditMovement(m: HkMovementRow) {
    if (!m.id) return;
    const parsedLoc = parseLocationsSelection(m.location, storeLocations);
    const note = webMeta.movementNotes[m.id]?.note ?? "";
    setEditing({
      id: m.id,
      itemName: itemByCode.get(m.item_code)?.item_name ?? m.item_code,
      movementDate: m.movement_date,
      qtyIn: m.qty_in ? String(m.qty_in) : "",
      qtyOut: m.qty_out ? String(m.qty_out) : "",
      selectedLocations: parsedLoc.selected,
      customLocation: parsedLoc.custom,
      note,
    });
  }

  function handleSaveEdit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await updateHkMovement({
        id: editing.id,
        movementDate: editing.movementDate,
        qtyIn: Number(editing.qtyIn || 0),
        qtyOut: Number(editing.qtyOut || 0),
        location: formatLocationsSelection(editing.selectedLocations, editing.customLocation),
        note: editing.note.trim() || null,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setEditing(null);
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleDeleteMovement(id: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await deleteHkMovement(id);
      if (res.ok) {
        setFeedback({ ok: res.message });
        setConfirmDeleteId(null);
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function selectExistingItemForEdit(code: string) {
    setEditItemCode(code);
    const found = itemByCode.get(code);
    if (!found) return;
    setItemCodeInput(found.item_code);
    setItemNameInput(found.item_name);
    setItemUnitInput(found.unit ?? "");
    setItemStockAwalInput(String(found.stock_awal ?? 0));
    setItemPriceInput(found.average_price !== null ? String(found.average_price) : "");
  }

  function handleDeleteItem(forceWithMovements = false) {
    if (!activeMonth || !deleteItemCode) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await deleteHkWebItem({
        store,
        periodMonth: activeMonth,
        itemCode: deleteItemCode,
        forceWithMovements,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setDeleteItemCode("");
        setConfirmDeleteItem(false);
        setDeleteHasMovements(null);
        setShowItemModal(false);
        router.refresh();
      } else {
        if (res.hasMovementsCount && res.hasMovementsCount > 0) {
          setDeleteHasMovements(res.hasMovementsCount);
        }
        setFeedback({ error: res.error });
      }
    });
  }

  function handleSaveItem(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeMonth) return;
    setFeedback(null);

    const expectedVersion =
      itemMode === "edit" && editItemCode
        ? (webMeta.itemVersions[`${activeMonth}|${editItemCode}`] ?? null)
        : null;

    startTransition(async () => {
      const res = await saveHkWebItem({
        store,
        periodMonth: activeMonth,
        itemCode: itemMode === "edit" ? editItemCode : itemCodeInput,
        itemName: itemNameInput,
        unit: itemUnitInput,
        stockAwal: Number(itemStockAwalInput || 0),
        averagePrice: itemPriceInput.trim() === "" ? null : Number(itemPriceInput),
        expectedVersion,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        if (itemMode === "new") {
          setItemCodeInput("");
          setItemNameInput("");
          setItemUnitInput("Pcs");
          setItemStockAwalInput("0");
          setItemPriceInput("");
        }
        setShowItemModal(false);
        router.refresh();
      } else {
        setFeedback({ error: res.error });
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

      {suggestedMonth && webMeta.schemaReady && (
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
          className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-3.5 text-base font-bold text-emerald-800"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
          {feedback.ok}
        </div>
      )}
      {!isFullscreen && feedback?.error && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-5 py-3.5 text-base font-bold text-rose-800"
        >
          <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
          {feedback.error}
        </div>
      )}

      {!isWebMonth ? (
        suggestedMonth && webMeta.schemaReady ? null : (
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <Lock className="mt-1 h-6 w-6 shrink-0 text-slate-500" aria-hidden />
                <div>
                  <h3 className="text-xl font-bold text-slate-900">
                    {activeMonth ? `${monthNameId(activeMonth)} adalah arsip Google Sheet` : "Belum ada bulan stok web"}
                  </h3>
                  <p className="mt-1 text-base text-slate-600">
                    Data bulan arsip terkunci supaya angka akhir bulan sebelumnya tidak berubah. Untuk mencatat stok masuk
                    atau keluar lewat web, pindah ke bulan aktif.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {prevSheetMonth && (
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
                {firstWebMonth && (
                  <button
                    type="button"
                    onClick={() => router.push(`/data-sheets?tab=${activeTab}&hk=${firstWebMonth}`, { scroll: false })}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2.5 text-base font-bold text-white hover:bg-navy-900"
                  >
                    Pindah ke {monthNameId(firstWebMonth)}
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      ) : (
        <div
          className={
            isFullscreen
              ? "fixed inset-0 z-50 flex flex-col bg-slate-100"
              : "flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
          }
        >
          {/* Bilah kontrol atas */}
          <div className="shrink-0 border-b border-slate-200 bg-white px-5 py-4 shadow-sm">
            <div className="w-full space-y-3.5">
              {/* Baris 1: Judul besar, patokan stok akhir bulan lalu, dan tombol aksi */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="text-xl font-bold text-slate-900 sm:text-2xl">
                      {`Lembar Harian Stok ${storeShort} (${activeMonth ? monthNameId(activeMonth) : ""})`}
                    </h3>
                    <span className="rounded-full bg-emerald-100 px-3.5 py-1 text-sm font-bold text-emerald-800">
                      {orderedItems.length} barang
                    </span>
                  </div>
                  <p className="mt-1 text-base font-medium text-slate-600">
                    Stok awal diambil dari stok terakhir{" "}
                    <strong className="text-slate-900">{prevEnd.full}</strong>. Untuk input hari berikutnya, klik tombol
                    tanggal di bawah.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {prevSheetMonth && (
                    <button
                      type="button"
                      disabled={pending || pullingSheet}
                      onClick={handlePullPreviousSheet}
                      title={`Tarik ulang Google Sheet ${monthNameId(prevSheetMonth)} lalu perbarui Stok ${prevEnd.short} tanpa menghapus catatan harian bulan ini`}
                      className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-blue-300 bg-blue-50 px-4 py-2.5 text-base font-bold text-navy-900 hover:bg-blue-100 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-5 w-5 text-blue-700 ${pullingSheet ? "animate-spin" : ""}`} aria-hidden />
                      {pullingSheet
                        ? `Menarik ${monthShortId(prevSheetMonth)}...`
                        : `Tarik Final ${monthShortId(prevSheetMonth)}`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowItemModal(true)}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-100"
                  >
                    <PackagePlus className="h-5 w-5 text-navy-700" aria-hidden />
                    Barang / Opname
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHistoryModal(true)}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-100"
                  >
                    <History className="h-5 w-5 text-navy-700" aria-hidden />
                    {`Riwayat (${dayHistoryCount})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsFullscreen((v) => !v)}
                    className={`inline-flex min-h-12 items-center gap-2 rounded-xl px-5 py-2.5 text-base font-bold transition ${
                      isFullscreen
                        ? "bg-slate-900 text-white hover:bg-slate-800"
                        : "bg-navy-800 text-white hover:bg-navy-900"
                    }`}
                  >
                    {isFullscreen ? (
                      <>
                        <Minimize2 className="h-5 w-5" aria-hidden />
                        Tutup Layar Penuh
                      </>
                    ) : (
                      <>
                        <Maximize2 className="h-5 w-5" aria-hidden />
                        Layar Penuh
                      </>
                    )}
                  </button>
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

              {/* Baris 2: Pemilih tanggal besar, pencarian besar, dan filter */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/80 p-1.5">
                  <button
                    type="button"
                    disabled={!prevDate}
                    onClick={() => prevDate && setMovementDate(prevDate)}
                    aria-label="Tanggal sebelumnya"
                    title={prevDate ? `Pindah ke ${formatDateID(prevDate)}` : "Sudah di tanggal pertama bulan ini"}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-base font-bold text-slate-800 shadow-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-5 w-5" aria-hidden />
                    <span className="hidden sm:inline">Tgl Sebelumnya</span>
                  </button>
                  <label className="inline-flex items-center gap-2 px-2 text-base font-bold text-navy-900">
                    <CalendarDays className="h-5 w-5 text-blue-700" aria-hidden />
                    <input
                      type="date"
                      value={movementDate}
                      min={bounds.min}
                      max={bounds.max}
                      aria-label="Tanggal input stok"
                      onChange={(e) => setMovementDate(e.target.value)}
                      className="min-h-11 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-lg font-bold text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!nextDate}
                    onClick={() => nextDate && setMovementDate(nextDate)}
                    aria-label="Tanggal berikutnya"
                    title={nextDate ? `Pindah ke ${formatDateID(nextDate)}` : "Sudah di tanggal terakhir bulan ini"}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-base font-bold text-slate-800 shadow-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <span className="hidden sm:inline">Tgl Berikutnya</span>
                    <ChevronRight className="h-5 w-5" aria-hidden />
                  </button>
                </div>

                <div className="relative min-w-[240px] flex-1 max-w-lg">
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

                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
                  {(
                    [
                      { id: "all", label: `Semua (${orderedItems.length})` },
                      { id: "in_stock", label: `Ada stok (${inStockCount})` },
                      { id: "filled", label: `Diisi (${filledEntries.length})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setStockFilter(f.id);
                        setPage(1);
                      }}
                      aria-pressed={stockFilter === f.id}
                      className={`min-h-11 rounded-lg px-4 py-2 text-base font-bold transition ${
                        stockFilter === f.id
                          ? "bg-navy-800 text-white shadow-sm"
                          : f.id === "filled" && filledEntries.length > 0
                            ? "text-blue-700 hover:bg-blue-50"
                            : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Area tabel vertikal (maks 50 item per halaman, lebar penuh & huruf besar) */}
          <div
            ref={scrollRef}
            className={isFullscreen ? "flex-1 overflow-auto px-4 py-3" : "max-h-[72vh] overflow-auto"}
          >
            <div
              className={
                isFullscreen
                  ? "w-full overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm"
                  : "w-full overflow-x-auto"
              }
            >
              {paged.pageItems.length === 0 ? (
                <div className="p-12 text-center text-lg font-medium text-slate-600">
                  Tidak ada barang yang cocok dengan filter saat ini.
                </div>
              ) : (
                <>
                  {/* Tampilan Desktop: Tabel Vertikal Lebar Penuh & Huruf Besar */}
                  <table className="hidden w-full table-fixed border-collapse text-left md:table">
                    <thead className="sticky top-0 z-20 border-b-2 border-slate-200 bg-slate-100">
                      <tr className="divide-x divide-slate-200">
                        <th className="w-16 !px-3 !py-3.5 text-center !text-sm !font-bold">No</th>
                        <th className="w-[27%] !px-4 !py-3.5 !text-sm !font-bold">Nama Barang</th>
                        <th className="w-32 !px-3 !py-3.5 text-right !text-sm !font-bold">{`Stok ${prevEnd.short}`}</th>
                        <th className="w-32 !px-3 !py-3.5 text-right !text-sm !font-bold">Sisa Skrg</th>
                        <th className="w-32 !px-3 !py-3.5 text-center !text-sm !font-bold !text-emerald-800">Masuk</th>
                        <th className="w-32 !px-3 !py-3.5 text-center !text-sm !font-bold !text-rose-800">Keluar</th>
                        <th className="w-[260px] !px-3 !py-3.5 !text-sm !font-bold">Dipakai di mana</th>
                        <th className="w-28 !px-3 !py-3.5 text-right !text-sm !font-bold">Akhir</th>
                        <th className="hidden w-52 !px-3 !py-3.5 !text-sm !font-bold xl:table-cell">Catatan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {paged.pageItems.map((item, idx) => {
                        const globalNo = paged.startIndex + idx;
                        const d = drafts[item.item_code] ?? EMPTY_DRAFT;
                        const qtyInNum = Number(d.qtyIn || 0);
                        const qtyOutNum = Number(d.qtyOut || 0);
                        const isFilled = qtyInNum > 0 || qtyOutNum > 0;
                        const openingStock = item.stock_awal ?? 0;
                        const currentStock = item.stock_akhir ?? 0;
                        const preview = computeItemPreviewStock(currentStock, qtyInNum, qtyOutNum);
                        const combinedLoc = formatLocationsSelection(d.selectedLocations, d.customLocation);
                        const missingLoc = qtyOutNum > 0 && !combinedLoc;
                        const isSinglePreset =
                          d.selectedLocations.length === 1 &&
                          !d.customLocation &&
                          storeLocations.includes(d.selectedLocations[0]);
                        const multiOpen = multiLocCode === item.item_code;
                        const savedToday = savedDayTotalsByCode.get(item.item_code);

                        return (
                          <tr
                            key={item.item_code}
                            className={`divide-x divide-slate-100 ${
                              isFilled
                                ? "bg-blue-50/80"
                                : idx % 2 === 1
                                  ? "bg-slate-50/50 hover:bg-slate-100/60"
                                  : "bg-white hover:bg-slate-50"
                            }`}
                          >
                            <td className="px-3 py-3.5 text-center align-middle text-base font-bold tabular-nums text-slate-600">
                              {globalNo}
                            </td>
                            <td className="px-4 py-3.5 align-middle">
                              <p className="text-lg font-bold leading-snug text-slate-900">{item.item_name}</p>
                              <p className="mt-1 text-sm font-medium text-slate-600">
                                {item.item_code}
                                {item.unit ? ` · ${item.unit}` : ""}
                                {savedToday ? (
                                  <span className="ml-2 rounded bg-blue-100 px-2 py-0.5 text-sm font-bold text-blue-800">
                                    Tercatat {formatDateID(movementDate)}:
                                    {savedToday.qtyIn > 0 ? ` +${fmtQty(savedToday.qtyIn)}` : ""}
                                    {savedToday.qtyOut > 0 ? ` -${fmtQty(savedToday.qtyOut)}` : ""}
                                  </span>
                                ) : null}
                              </p>
                            </td>
                            <td className="px-3 py-3.5 text-right align-middle tabular-nums">
                              <span className="text-xl font-bold text-slate-700">{fmtQty(openingStock)}</span>
                              {item.unit ? <span className="block text-sm font-medium text-slate-500">{item.unit}</span> : null}
                            </td>
                            <td className="px-3 py-3.5 text-right align-middle tabular-nums">
                              <span
                                className={`text-xl font-extrabold ${
                                  currentStock < 0
                                    ? "text-rose-700"
                                    : currentStock === 0
                                      ? "text-slate-400"
                                      : "text-slate-900"
                                }`}
                              >
                                {fmtQty(currentStock)}
                              </span>
                              {item.unit ? <span className="block text-sm font-medium text-slate-500">{item.unit}</span> : null}
                            </td>
                            <td className="px-2.5 py-2.5 align-middle">
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={d.qtyIn}
                                onChange={(e) => patchDraft(item.item_code, { qtyIn: e.target.value })}
                                placeholder="0"
                                aria-label={`Masuk ${item.item_name}`}
                                className={`min-h-12 w-full rounded-xl border px-3.5 py-2 text-right text-xl font-bold tabular-nums focus:outline-none ${
                                  qtyInNum > 0
                                    ? "border-emerald-500 bg-emerald-50 text-emerald-900"
                                    : "border-slate-300 bg-white text-slate-900 focus:border-emerald-600"
                                }`}
                              />
                            </td>
                            <td className="px-2.5 py-2.5 align-middle">
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={d.qtyOut}
                                onChange={(e) => patchDraft(item.item_code, { qtyOut: e.target.value })}
                                placeholder="0"
                                aria-label={`Keluar ${item.item_name}`}
                                className={`min-h-12 w-full rounded-xl border px-3.5 py-2 text-right text-xl font-bold tabular-nums focus:outline-none ${
                                  qtyOutNum > 0
                                    ? "border-rose-500 bg-rose-50 text-rose-900"
                                    : "border-slate-300 bg-white text-slate-900 focus:border-rose-600"
                                }`}
                              />
                            </td>
                            <td className="px-2.5 py-2.5 align-middle">
                              {qtyOutNum <= 0 ? (
                                <span className="inline-block px-2 text-base font-medium text-slate-400">-</span>
                              ) : (
                                <div className="space-y-2">
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      value={isSinglePreset ? d.selectedLocations[0] : ""}
                                      onChange={(e) => handleQuickSelectLocation(item.item_code, e.target.value)}
                                      aria-label={`Lokasi pemakaian ${item.item_name}`}
                                      className={`min-h-12 min-w-0 flex-1 rounded-xl border px-3 py-2 text-base font-semibold focus:outline-none ${
                                        missingLoc
                                          ? "border-amber-500 bg-amber-50 text-amber-900"
                                          : "border-slate-300 bg-white text-slate-900 focus:border-blue-600"
                                      }`}
                                    >
                                      <option value="">
                                        {combinedLoc && !isSinglePreset ? combinedLoc : "Pilih lokasi..."}
                                      </option>
                                      {storeLocations.map((loc) => (
                                        <option key={loc} value={loc}>
                                          {loc}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      onClick={() => setMultiLocCode(multiOpen ? null : item.item_code)}
                                      className={`min-h-12 shrink-0 rounded-xl border px-3 text-sm font-bold ${
                                        multiOpen
                                          ? "border-navy-800 bg-navy-800 text-white"
                                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                      }`}
                                      title="Pilih beberapa lokasi atau ketik lokasi lain"
                                    >
                                      {multiOpen ? "Tutup" : "+ Lain"}
                                    </button>
                                  </div>
                                  {multiOpen && (
                                    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                                      <div className="flex flex-wrap gap-1.5">
                                        {storeLocations.map((loc) => {
                                          const active = d.selectedLocations.includes(loc);
                                          return (
                                            <button
                                              key={loc}
                                              type="button"
                                              onClick={() => toggleDraftLocation(item.item_code, loc)}
                                              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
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
                                        onChange={(e) => patchDraft(item.item_code, { customLocation: e.target.value })}
                                        placeholder="Ketik lokasi lain (opsional)"
                                        className="mt-2.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-base focus:border-blue-600 focus:outline-none"
                                      />
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3.5 text-right align-middle tabular-nums">
                              <span
                                className={`text-xl font-extrabold ${
                                  isFilled
                                    ? preview.willBeNegative
                                      ? "text-amber-700"
                                      : "text-blue-800"
                                    : "text-slate-700"
                                }`}
                              >
                                {fmtQty(preview.nextClosing)}
                              </span>
                              {isFilled && preview.willBeNegative && (
                                <span className="block text-sm font-bold text-amber-700">Minus</span>
                              )}
                            </td>
                            <td className="hidden px-2.5 py-2.5 align-middle xl:table-cell">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={d.note}
                                  onChange={(e) => patchDraft(item.item_code, { note: e.target.value })}
                                  placeholder="Catatan..."
                                  aria-label={`Catatan ${item.item_name}`}
                                  className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base text-slate-800 focus:border-blue-600 focus:outline-none"
                                />
                                {isFilled && (
                                  <button
                                    type="button"
                                    onClick={() => clearDraftRow(item.item_code)}
                                    aria-label={`Kosongkan baris ${item.item_name}`}
                                    className="rounded-lg p-2 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                  >
                                    <X className="h-5 w-5" aria-hidden />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {/* Tampilan Ponsel: Kartu Vertikal Besar */}
                  <div className="divide-y divide-slate-200 md:hidden">
                    {paged.pageItems.map((item, idx) => {
                      const globalNo = paged.startIndex + idx;
                      const d = drafts[item.item_code] ?? EMPTY_DRAFT;
                      const qtyInNum = Number(d.qtyIn || 0);
                      const qtyOutNum = Number(d.qtyOut || 0);
                      const isFilled = qtyInNum > 0 || qtyOutNum > 0;
                      const openingStock = item.stock_awal ?? 0;
                      const currentStock = item.stock_akhir ?? 0;
                      const preview = computeItemPreviewStock(currentStock, qtyInNum, qtyOutNum);
                      const combinedLoc = formatLocationsSelection(d.selectedLocations, d.customLocation);
                      const missingLoc = qtyOutNum > 0 && !combinedLoc;

                      return (
                        <div key={item.item_code} className={`p-4 ${isFilled ? "bg-blue-50/70" : "bg-white"}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-lg font-bold text-slate-900">
                                {globalNo}. {item.item_name}
                              </p>
                              <p className="text-sm text-slate-600">
                                {item.item_code}
                                {item.unit ? ` · ${item.unit}` : ""} · {`Stok ${prevEnd.short}: ${fmtQty(openingStock)}`}
                              </p>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <p className="text-sm text-slate-500">Sisa Skrg</p>
                              <p className="text-lg font-extrabold text-slate-900">
                                {fmtQty(currentStock)}
                                {isFilled ? ` -> ${fmtQty(preview.nextClosing)}` : ""}
                              </p>
                            </div>
                          </div>

                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <label className="text-base font-bold text-emerald-800">
                              Masuk
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={d.qtyIn}
                                onChange={(e) => patchDraft(item.item_code, { qtyIn: e.target.value })}
                                placeholder="0"
                                className="mt-1 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-lg font-bold tabular-nums"
                              />
                            </label>
                            <label className="text-base font-bold text-rose-800">
                              Keluar
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={d.qtyOut}
                                onChange={(e) => patchDraft(item.item_code, { qtyOut: e.target.value })}
                                placeholder="0"
                                className="mt-1 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-lg font-bold tabular-nums"
                              />
                            </label>
                          </div>

                          {qtyOutNum > 0 && (
                            <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3.5">
                              <p className={`text-sm font-bold ${missingLoc ? "text-amber-800" : "text-slate-700"}`}>
                                Dipakai di mana? {missingLoc ? "(wajib pilih)" : ""}
                              </p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                {storeLocations.map((loc) => {
                                  const active = d.selectedLocations.includes(loc);
                                  return (
                                    <button
                                      key={loc}
                                      type="button"
                                      onClick={() => toggleDraftLocation(item.item_code, loc)}
                                      className={`min-h-10 rounded-full border px-3.5 py-1.5 text-sm font-semibold ${
                                        active
                                          ? "border-navy-800 bg-navy-800 text-white"
                                          : "border-slate-300 bg-slate-50 text-slate-700"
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
                                onChange={(e) => patchDraft(item.item_code, { customLocation: e.target.value })}
                                placeholder="Lokasi lain (opsional)"
                                className="mt-2.5 min-h-11 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-base"
                              />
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

          {/* Bilah bawah: Pagination 50 item/halaman + tombol Simpan selalu terlihat */}
          <div className="shrink-0 border-t border-slate-200 bg-white px-5 py-3.5 shadow-sm">
            <div className="flex w-full flex-wrap items-center justify-between gap-3">
              {/* Pagination 50 barang per halaman */}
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
                    {Array.from({ length: paged.totalPages }, (_, i) => i + 1).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => goToPage(p)}
                        aria-current={paged.page === p ? "page" : undefined}
                        className={`min-h-11 min-w-11 rounded-lg border px-3 py-2 text-base font-bold ${
                          paged.page === p
                            ? "border-navy-800 bg-navy-800 text-white"
                            : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {p}
                      </button>
                    ))}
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

              {/* Status & tombol simpan */}
              <div className="flex flex-wrap items-center gap-3">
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
                      setDrafts({});
                      setMultiLocCode(null);
                    }}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RotateCcw className="h-5 w-5" aria-hidden />
                    Kosongkan
                  </button>
                )}
                <button
                  type="button"
                  disabled={pending || !webMeta.schemaReady || filledEntries.length === 0}
                  onClick={handleSaveAll}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-6 py-2.5 text-lg font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                >
                  <Save className="h-5 w-5" aria-hidden />
                  {pending
                    ? "Menyimpan..."
                    : filledEntries.length > 0
                      ? `Simpan ${filledEntries.length} Barang`
                      : "Simpan Catatan"}
                </button>
              </div>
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
                  Menampilkan {filteredHistory.length} transaksi. Salah ketik bisa langsung diubah atau dihapus.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                aria-label="Tutup riwayat"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-6 w-6" aria-hidden />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3.5">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
                <button
                  type="button"
                  onClick={() => setHistoryScope("day")}
                  className={`rounded-md px-3.5 py-2 text-base font-bold ${
                    historyScope === "day" ? "bg-navy-800 text-white" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Tanggal {formatDateID(movementDate)}
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryScope("month")}
                  className={`rounded-md px-3.5 py-2 text-base font-bold ${
                    historyScope === "month" ? "bg-navy-800 text-white" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Semua bulan ini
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
              {editing && (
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
                    <label className="text-sm font-bold text-slate-700">
                      Tanggal
                      <input
                        type="date"
                        value={editing.movementDate}
                        min={bounds.min}
                        max={bounds.max}
                        onChange={(e) => setEditing({ ...editing, movementDate: e.target.value })}
                        className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base"
                      />
                    </label>
                    <label className="text-sm font-bold text-emerald-800">
                      Masuk (IN)
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={editing.qtyIn}
                        onChange={(e) => setEditing({ ...editing, qtyIn: e.target.value })}
                        className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-bold"
                      />
                    </label>
                    <label className="text-sm font-bold text-rose-800">
                      Keluar (OUT)
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={editing.qtyOut}
                        onChange={(e) => setEditing({ ...editing, qtyOut: e.target.value })}
                        className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-bold"
                      />
                    </label>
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
                    value={editing.note}
                    onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                    placeholder="Catatan (opsional)"
                    className="mt-3 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base"
                  />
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
                    const note = m.id ? webMeta.movementNotes[m.id]?.note : null;
                    const rowKey = m.id ?? `${m.movement_date}-${m.item_code}-${idx}`;
                    return (
                      <div key={rowKey} className="flex flex-wrap items-center justify-between gap-3 py-3.5 text-base">
                        <div className="min-w-0">
                          <p className="text-lg font-bold text-slate-900">
                            {item?.item_name ?? m.item_code}{" "}
                            <span className="text-sm font-normal text-slate-500">({m.item_code})</span>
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
                            {note ? <span className="ml-2 text-slate-500">· {note}</span> : null}
                          </p>
                        </div>
                        {m.id && (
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
                            {confirmDeleteId === m.id ? (
                              <>
                                <button
                                  type="button"
                                  disabled={pending}
                                  onClick={() => handleDeleteMovement(m.id!)}
                                  className="inline-flex min-h-11 items-center rounded-lg bg-rose-700 px-3.5 py-2 text-base font-bold text-white hover:bg-rose-800"
                                >
                                  Yakin hapus?
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 px-3 py-2 text-base text-slate-600"
                                >
                                  Batal
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => setConfirmDeleteId(m.id!)}
                                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-rose-200 px-3.5 py-2 text-base font-semibold text-rose-700 hover:bg-rose-50"
                              >
                                <Trash2 className="h-4 w-4" aria-hidden />
                                Hapus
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
          </div>
        </div>
      )}

      {/* Modal Tambah Barang Baru & Koreksi Stok Awal (Opname) */}
      {showItemModal && isWebMonth && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Tambah Barang Baru atau Koreksi Stok Awal ${storeShort}`}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <h3 className="text-xl font-bold text-slate-900">{`Kelola Barang / Opname (${storeShort})`}</h3>
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
                aria-label="Tutup formulir barang"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-6 w-6" aria-hidden />
              </button>
            </div>

            <div className="space-y-4 p-6">
              <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setItemMode("new");
                    setEditItemCode("");
                    setItemCodeInput("");
                    setItemNameInput("");
                    setItemUnitInput("Pcs");
                    setItemStockAwalInput("0");
                    setItemPriceInput("");
                    setDeleteHasMovements(null);
                    setConfirmDeleteItem(false);
                  }}
                  className={`rounded-md px-4 py-2.5 text-base font-bold ${
                    itemMode === "new" ? "bg-navy-800 text-white" : "text-slate-600"
                  }`}
                >
                  Tambah Barang Baru
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setItemMode("edit");
                    setDeleteHasMovements(null);
                    setConfirmDeleteItem(false);
                  }}
                  className={`rounded-md px-4 py-2.5 text-base font-bold ${
                    itemMode === "edit" ? "bg-navy-800 text-white" : "text-slate-600"
                  }`}
                >
                  Koreksi Stok Awal / Harga
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setItemMode("delete");
                    setDeleteHasMovements(null);
                    setConfirmDeleteItem(false);
                  }}
                  className={`rounded-md px-4 py-2.5 text-base font-bold ${
                    itemMode === "delete" ? "bg-rose-700 text-white" : "text-rose-700 hover:bg-rose-50"
                  }`}
                >
                  Hapus Barang
                </button>
              </div>

              {itemMode === "delete" ? (
                <div className="space-y-4">
                  <div>
                    <label className="block text-base font-bold text-slate-700">Pilih barang yang mau dihapus</label>
                    <select
                      value={deleteItemCode}
                      onChange={(e) => {
                        setDeleteItemCode(e.target.value);
                        setConfirmDeleteItem(false);
                        setDeleteHasMovements(null);
                      }}
                      className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base"
                    >
                      <option value="">-- Pilih barang --</option>
                      {itemsByName.map((it) => (
                        <option key={it.item_code} value={it.item_code}>
                          {it.item_name} ({it.item_code}) · Sisa {fmtQty(it.stock_akhir)} {it.unit ?? ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {deleteItemCode && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-base text-rose-900">
                      <p className="font-bold">
                        Barang ini akan dihapus dari daftar {storeShort} bulan {activeMonth ? monthNameId(activeMonth) : "ini"}.
                      </p>
                      <p className="mt-1 text-sm text-rose-800">
                        Arsip bulan sebelumnya (misal November) tetap aman dan tidak berubah.
                      </p>
                    </div>
                  )}

                  {deleteHasMovements !== null && deleteHasMovements > 0 && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-base text-amber-950">
                      <p className="font-bold">
                        {`Barang ini sudah punya ${deleteHasMovements} catatan harian di bulan ini.`}
                      </p>
                      <p className="mt-1 text-sm">
                        Kalau dilanjutkan, barang ini beserta semua catatan masuk/keluarnya di bulan ini ikut terhapus.
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowItemModal(false)}
                      className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700"
                    >
                      Batal
                    </button>
                    {deleteHasMovements !== null && deleteHasMovements > 0 ? (
                      <button
                        type="button"
                        disabled={pending || !deleteItemCode}
                        onClick={() => handleDeleteItem(true)}
                        className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-rose-700 px-6 py-2.5 text-base font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                      >
                        <Trash2 className="h-5 w-5" aria-hidden />
                        {pending ? "Menghapus..." : "Hapus Beserta Catatannya"}
                      </button>
                    ) : confirmDeleteItem ? (
                      <button
                        type="button"
                        disabled={pending || !deleteItemCode}
                        onClick={() => handleDeleteItem(false)}
                        className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-rose-700 px-6 py-2.5 text-base font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                      >
                        <Trash2 className="h-5 w-5" aria-hidden />
                        {pending ? "Menghapus..." : "Ya, Hapus Barang Ini"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={pending || !deleteItemCode || !webMeta.schemaReady}
                        onClick={() => setConfirmDeleteItem(true)}
                        className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-rose-700 px-6 py-2.5 text-base font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                      >
                        <Trash2 className="h-5 w-5" aria-hidden />
                        Hapus Barang
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSaveItem} className="space-y-4">

              {itemMode === "edit" && (
                <div>
                  <label className="block text-base font-bold text-slate-700">Pilih barang yang mau dikoreksi</label>
                  <select
                    value={editItemCode}
                    onChange={(e) => selectExistingItemForEdit(e.target.value)}
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base"
                  >
                    <option value="">-- Pilih barang --</option>
                    {itemsByName.map((it) => (
                      <option key={it.item_code} value={it.item_code}>
                        {it.item_name} ({it.item_code}) · Awal {fmtQty(it.stock_awal)} · Akhir {fmtQty(it.stock_akhir)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-base font-bold text-slate-700 sm:col-span-2">
                  Nama Barang
                  <input
                    type="text"
                    required
                    value={itemNameInput}
                    onChange={(e) => setItemNameInput(e.target.value)}
                    placeholder="Contoh: Sabun Cair Kamar 500 ml"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                </label>
                <label className="text-base font-bold text-slate-700">
                  Kode Barang {itemMode === "new" ? "(opsional)" : ""}
                  <input
                    type="text"
                    disabled={itemMode === "edit"}
                    value={itemCodeInput}
                    onChange={(e) => setItemCodeInput(e.target.value)}
                    placeholder="Kosong = otomatis"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base disabled:bg-slate-100"
                  />
                </label>
                <label className="text-base font-bold text-slate-700">
                  Satuan
                  <input
                    type="text"
                    value={itemUnitInput}
                    onChange={(e) => setItemUnitInput(e.target.value)}
                    placeholder="Pcs / Pack / Carton"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                </label>
                <label className="text-base font-bold text-slate-700">
                  {`Stok Awal (${prevEnd.short})`}
                  <input
                    type="number"
                    step="any"
                    value={itemStockAwalInput}
                    onChange={(e) => setItemStockAwalInput(e.target.value)}
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>
                <label className="text-base font-bold text-slate-700">
                  Harga Rata-rata per Satuan (Rp, opsional)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={itemPriceInput}
                    onChange={(e) => setItemPriceInput(e.target.value)}
                    placeholder="Kosongkan jika belum ada harga"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowItemModal(false)}
                  className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={pending || !webMeta.schemaReady || (itemMode === "edit" && !editItemCode)}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-6 py-2.5 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                >
                  <Save className="h-5 w-5" aria-hidden />
                  {itemMode === "new" ? "Simpan Barang Baru" : "Simpan Koreksi Barang"}
                </button>
              </div>
            </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
