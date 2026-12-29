"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowDownAZ, ArrowUpZA, ChevronDown, Filter, X } from "lucide-react";
import {
  computePopoverPosition,
  isAnchorVisibleInViewport,
  type PopoverPosition,
} from "@/components/ui/date-input-id";
import {
  areAllSuppliersChecked,
  describeDmlSupplierFilter,
  isDmlSupplierFilterActive,
  resolveCheckedSuppliersForRule,
  type DmlSupplierFilterRule,
  type DmlSupplierOption,
} from "@/lib/sheets/dml-table-export";

const POPOVER_WIDTH = 292;
const POPOVER_HEIGHT = 400;

export interface DmlSupplierFilterButtonProps {
  label?: string;
  /** "icon" untuk header kolom "Tanggal & Supplier VHP", "pill" untuk toolbar filter DML. */
  variant?: "icon" | "pill";
  rule: DmlSupplierFilterRule | undefined;
  options: readonly DmlSupplierOption[];
  supplierSortDir?: "asc" | "desc" | null;
  onChangeRule: (next: DmlSupplierFilterRule | undefined) => void;
  onChangeSupplierSort?: (dir: "asc" | "desc" | null) => void;
}

function measureAnchorPosition(
  anchorEl: HTMLElement | null,
  popEl: HTMLElement | null,
): PopoverPosition | null {
  if (!anchorEl || typeof window === "undefined") return null;
  const rect = anchorEl.getBoundingClientRect();
  const popRect = popEl?.getBoundingClientRect();
  return computePopoverPosition(
    { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
    { width: window.innerWidth, height: window.innerHeight },
    {
      width: popRect && popRect.width > 0 ? popRect.width : POPOVER_WIDTH,
      height: popRect && popRect.height > 0 ? popRect.height : POPOVER_HEIGHT,
    },
  );
}

export function DmlSupplierFilterPopover({
  anchorRef,
  initialPos,
  label,
  rule,
  options,
  supplierSortDir,
  onChangeRule,
  onChangeSupplierSort,
  onClose,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  initialPos: PopoverPosition | null;
  label: string;
  rule: DmlSupplierFilterRule | undefined;
  options: readonly DmlSupplierOption[];
  supplierSortDir: "asc" | "desc" | null;
  onChangeRule: (next: DmlSupplierFilterRule | undefined) => void;
  onChangeSupplierSort?: (dir: "asc" | "desc" | null) => void;
  onClose: () => void;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const [pos, setPos] = useState<PopoverPosition | null>(initialPos);
  const [valueSearch, setValueSearch] = useState("");
  const [checkedDraft, setCheckedDraft] = useState<Set<string>>(() =>
    resolveCheckedSuppliersForRule(options, rule),
  );

  const active = isDmlSupplierFilterActive(rule);
  const isSortedAsc = supplierSortDir === "asc";
  const isSortedDesc = supplierSortDir === "desc";
  const hasEmptyOption = useMemo(() => options.some((o) => o.isEmptyOption), [options]);
  const hasNamedSupplier = useMemo(() => options.some((o) => !o.isEmptyOption), [options]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const reposition = (event?: Event) => {
      if (event?.type === "scroll" && event.target instanceof Node && popRef.current?.contains(event.target)) {
        return;
      }
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (!isAnchorVisibleInViewport(rect, viewport)) {
        onCloseRef.current();
        return;
      }
      setPos(measureAnchorPosition(el, popRef.current));
    };
    const rafId = window.requestAnimationFrame(() => {
      reposition();
      if (searchInputRef.current) {
        searchInputRef.current.focus();
      } else {
        popRef.current?.focus();
      }
    });
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        anchorRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [anchorRef]);

  const trimmedSearch = valueSearch.trim().toLowerCase();
  const filteredOptions = useMemo(() => {
    if (!trimmedSearch) return options;
    return options.filter((o) => o.label.toLowerCase().includes(trimmedSearch));
  }, [options, trimmedSearch]);

  function applyQuickMode(mode: DmlSupplierFilterRule["mode"]) {
    if (mode === "all") {
      onChangeRule(undefined);
    } else {
      onChangeRule({ mode });
    }
    onClose();
  }

  function applyChecklist() {
    // Daftar kosong tidak boleh mengunci tabel ke 0 baris permanen.
    if (options.length === 0 || areAllSuppliersChecked(options, checkedDraft)) {
      onChangeRule(undefined);
    } else {
      onChangeRule({ mode: "values", selectedSuppliers: [...checkedDraft] });
    }
    onClose();
  }

  function toggleSupplier(val: string) {
    setCheckedDraft((prev) => {
      const next = new Set(prev);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      return next;
    });
  }

  function selectAllVisible() {
    if (!trimmedSearch) {
      setCheckedDraft(new Set(options.map((o) => o.value)));
      return;
    }
    setCheckedDraft(new Set(filteredOptions.map((o) => o.value)));
  }

  function clearVisible() {
    if (!trimmedSearch) {
      setCheckedDraft(new Set());
      return;
    }
    setCheckedDraft((prev) => {
      const next = new Set(prev);
      for (const opt of filteredOptions) next.delete(opt.value);
      return next;
    });
  }

  if (!pos || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      tabIndex={-1}
      aria-label={`Filter ${label}`}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: "fixed",
        top: `${pos.top}px`,
        left: `${pos.left}px`,
        width: `${POPOVER_WIDTH}px`,
        maxWidth: "calc(100vw - 16px)",
      }}
      className="z-[100] rounded-2xl border border-slate-200 bg-white p-3 text-left text-xs text-slate-800 shadow-2xl ring-1 ring-slate-900/5 focus:outline-none"
    >
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
        <span className="font-bold text-slate-900">{`Filter ${label}`}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label={`Tutup filter ${label}`}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {onChangeSupplierSort && (
        <div className="mb-2.5 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              onChangeSupplierSort(isSortedAsc ? null : "asc");
              onClose();
            }}
            aria-pressed={isSortedAsc}
            className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 font-semibold transition ${
              isSortedAsc
                ? "border-navy-800 bg-navy-800 text-white"
                : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
            }`}
          >
            <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
            Supplier A–Z
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeSupplierSort(isSortedDesc ? null : "desc");
              onClose();
            }}
            aria-pressed={isSortedDesc}
            className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 font-semibold transition ${
              isSortedDesc
                ? "border-navy-800 bg-navy-800 text-white"
                : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
            }`}
          >
            <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
            Supplier Z–A
          </button>
        </div>
      )}

      <div className="mb-2.5 space-y-1">
        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Saringan Cepat</p>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => applyQuickMode("all")}
            aria-pressed={!active}
            className={`rounded-lg border px-2 py-1 font-semibold ${
              !active
                ? "border-navy-800 bg-navy-800 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            Semua
          </button>
          {hasNamedSupplier && (
            <button
              type="button"
              onClick={() => applyQuickMode("with_supplier")}
              aria-pressed={rule?.mode === "with_supplier"}
              className={`rounded-lg border px-2 py-1 font-semibold ${
                rule?.mode === "with_supplier"
                  ? "border-emerald-700 bg-emerald-700 text-white"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
              }`}
            >
              Ada Supplier VHP
            </button>
          )}
          {hasEmptyOption && (
            <button
              type="button"
              onClick={() => applyQuickMode("without_supplier")}
              aria-pressed={rule?.mode === "without_supplier"}
              className={`rounded-lg border px-2 py-1 font-semibold ${
                rule?.mode === "without_supplier"
                  ? "border-slate-800 bg-slate-800 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              Belum Ada Supplier
            </button>
          )}
        </div>
      </div>

      <div className="border-t border-slate-100 pt-2">
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Pilih Supplier</span>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={selectAllVisible}
              className="text-navy-700 hover:underline"
            >
              {trimmedSearch ? "Hanya Hasil" : "Semua"}
            </button>
            {!trimmedSearch && hasNamedSupplier && hasEmptyOption && (
              <>
                <span className="text-slate-300">·</span>
                <button
                  type="button"
                  onClick={() =>
                    setCheckedDraft(new Set(options.filter((o) => !o.isEmptyOption).map((o) => o.value)))
                  }
                  className="text-emerald-700 hover:underline"
                >
                  Hanya Supplier
                </button>
              </>
            )}
            <span className="text-slate-300">·</span>
            <button
              type="button"
              onClick={clearVisible}
              className="text-slate-500 hover:underline"
            >
              {trimmedSearch ? "Hapus Hasil" : "Kosong"}
            </button>
          </div>
        </div>

        {options.length > 5 && (
          <input
            ref={searchInputRef}
            type="text"
            value={valueSearch}
            onChange={(e) => setValueSearch(e.target.value)}
            placeholder="Cari nama supplier VHP..."
            aria-label={`Cari nama di filter ${label}`}
            className="mb-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-900 focus:border-navy-700 focus:bg-white focus:outline-none"
          />
        )}

        <div className="max-h-44 space-y-0.5 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50/70 p-1">
          {filteredOptions.length === 0 ? (
            <p className="px-2 py-2 text-center text-slate-400">Tidak ada supplier cocok.</p>
          ) : (
            filteredOptions.map((opt) => {
              const checked = checkedDraft.has(opt.value);
              return (
                <label
                  key={opt.value}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-white"
                >
                  <span
                    className={`inline-flex min-w-0 items-center gap-2 font-medium ${
                      opt.isEmptyOption ? "italic text-slate-500" : "text-slate-800"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSupplier(opt.value)}
                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-navy-800 focus:ring-navy-700"
                    />
                    <span className="truncate" title={opt.label}>
                      {opt.label}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{`${opt.count} brg`}</span>
                </label>
              );
            })
          )}
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onChangeRule(undefined);
              if (onChangeSupplierSort && supplierSortDir !== null) onChangeSupplierSort(null);
              onClose();
            }}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
          >
            Reset
          </button>
          <button
            type="button"
            disabled={options.length === 0}
            onClick={applyChecklist}
            className="rounded-lg bg-navy-800 px-3 py-1.5 font-bold text-white hover:bg-navy-900 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
          >
            Terapkan
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Tombol & popover filter Supplier VHP ala Excel untuk tabel DML (`/data-sheets?tab=dml`).
 * Popover hanya dimount saat dibuka dan posisi awal dihitung di handler klik (tanpa baca ref saat render).
 */
export function DmlSupplierFilterButton({
  label = "Supplier VHP",
  variant = "icon",
  rule,
  options,
  supplierSortDir = null,
  onChangeRule,
  onChangeSupplierSort,
}: DmlSupplierFilterButtonProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [openState, setOpenState] = useState<{ open: boolean; pos: PopoverPosition | null }>({
    open: false,
    pos: null,
  });

  const isOpen = Boolean(openState && typeof openState === "object" && openState.open === true);
  const active = isDmlSupplierFilterActive(rule);
  const isSortedAsc = supplierSortDir === "asc";
  const isSortedDesc = supplierSortDir === "desc";
  const activeSummary = describeDmlSupplierFilter(rule);

  function toggleMenu() {
    if (isOpen) {
      setOpenState({ open: false, pos: null });
      return;
    }
    setOpenState({ open: true, pos: measureAnchorPosition(btnRef.current, null) });
  }

  const popover = isOpen ? (
    <DmlSupplierFilterPopover
      anchorRef={btnRef}
      initialPos={openState.pos}
      label={label}
      rule={rule}
      options={options}
      supplierSortDir={supplierSortDir}
      onChangeRule={onChangeRule}
      onChangeSupplierSort={onChangeSupplierSort}
      onClose={() => setOpenState({ open: false, pos: null })}
    />
  ) : null;

  if (variant === "pill") {
    return (
      <span className="inline-flex items-center">
        <button
          ref={btnRef}
          type="button"
          onClick={toggleMenu}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={`Saring ${label}`}
          className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition ${
            active || isSortedAsc || isSortedDesc
              ? "border-blue-600 bg-blue-50 text-blue-900 shadow-sm hover:bg-blue-100"
              : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
          }`}
        >
          <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="max-w-[180px] truncate">
            {activeSummary ? `Supplier: ${activeSummary}` : `Semua ${label}`}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        </button>
        {popover}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center">
      <button
        ref={btnRef}
        type="button"
        onClick={toggleMenu}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`Filter kolom ${label}`}
        title={
          active
            ? `Filter ${label} aktif (${activeSummary ?? ""}) — klik untuk ubah`
            : `Filter & urutkan ${label}`
        }
        className={`relative ml-0.5 inline-flex h-5 w-5 items-center justify-center rounded transition ${
          active || isSortedAsc || isSortedDesc
            ? "bg-blue-600 text-white shadow-sm hover:bg-blue-700"
            : "text-slate-400 hover:bg-slate-200 hover:text-slate-700"
        }`}
      >
        <Filter className="h-3 w-3" aria-hidden="true" />
      </button>
      {popover}
    </span>
  );
}
