"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Filter, X } from "lucide-react";
import {
  computePopoverPosition,
  isAnchorVisibleInViewport,
  type PopoverPosition,
} from "@/components/ui/date-input-id";
import {
  areAllOptionsChecked,
  isColumnFilterActive,
  resolveCheckedValuesForRule,
  type ColumnFilterRule,
  type ColumnValueOption,
  type DailyInputFilterCol,
  type DailyInputSort,
} from "@/lib/sheets/daily-input-filters";

const FILTER_POPOVER_WIDTH = 272;
const FILTER_POPOVER_HEIGHT = 380;

function fmtNum(n: number): string {
  return n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

export interface ExcelColumnFilterButtonProps {
  col: DailyInputFilterCol;
  label: string;
  allowNegative?: boolean;
  rule: ColumnFilterRule | undefined;
  sort: DailyInputSort | null;
  options: readonly ColumnValueOption[];
  onChangeRule: (col: DailyInputFilterCol, next: ColumnFilterRule | undefined) => void;
  onChangeSort: (next: DailyInputSort | null) => void;
}

/**
 * Tombol & popover filter kolom ala Excel (AutoFilter) pada header tabel Input Harian `/data-sheets`.
 * Mendukung 1-klik Sembunyikan 0 (> 0 / ≠ 0), checklist nilai unik dengan jumlah barang, dan pengurutan.
 */
export function ExcelColumnFilterButton({
  col,
  label,
  allowNegative = false,
  rule,
  sort,
  options,
  onChangeRule,
  onChangeSort,
}: ExcelColumnFilterButtonProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPosition | null>(null);
  const [valueSearch, setValueSearch] = useState("");
  const [checkedDraft, setCheckedDraft] = useState<Set<number>>(() => new Set());

  const active = isColumnFilterActive(rule);
  const isSortedAsc = sort !== null && sort.col === col && sort.dir === "asc";
  const isSortedDesc = sort !== null && sort.col === col && sort.dir === "desc";

  function measure() {
    const el = btnRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const popRect = popRef.current?.getBoundingClientRect();
    setPos(
      computePopoverPosition(
        { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        { width: window.innerWidth, height: window.innerHeight },
        {
          width: popRect && popRect.width > 0 ? popRect.width : FILTER_POPOVER_WIDTH,
          height: popRect && popRect.height > 0 ? popRect.height : FILTER_POPOVER_HEIGHT,
        },
      ),
    );
  }

  function openMenu() {
    setCheckedDraft(resolveCheckedValuesForRule(options, rule));
    setValueSearch("");
    setOpen(true);
    measure();
  }

  useEffect(() => {
    if (!open) return;
    const reposition = (event?: Event) => {
      if (event?.type === "scroll" && event.target instanceof Node && popRef.current?.contains(event.target)) {
        return;
      }
      const el = btnRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (!isAnchorVisibleInViewport(rect, viewport)) {
        setOpen(false);
        return;
      }
      const popRect = popRef.current?.getBoundingClientRect();
      setPos(
        computePopoverPosition(
          { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
          viewport,
          {
            width: popRect && popRect.width > 0 ? popRect.width : FILTER_POPOVER_WIDTH,
            height: popRect && popRect.height > 0 ? popRect.height : FILTER_POPOVER_HEIGHT,
          },
        ),
      );
    };
    const rafId = window.requestAnimationFrame(() => reposition());
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (btnRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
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
  }, [open]);

  const filteredOptions = useMemo(() => {
    const q = valueSearch.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => fmtNum(o.value).toLowerCase().includes(q) || String(o.value).includes(q));
  }, [options, valueSearch]);

  function applyQuickMode(mode: ColumnFilterRule["mode"]) {
    if (mode === "all") {
      onChangeRule(col, undefined);
    } else {
      onChangeRule(col, { mode });
    }
    setOpen(false);
  }

  function applyChecklist() {
    if (areAllOptionsChecked(options, checkedDraft)) {
      onChangeRule(col, undefined);
    } else {
      onChangeRule(col, { mode: "values", selectedValues: [...checkedDraft] });
    }
    setOpen(false);
  }

  function toggleValue(val: number) {
    setCheckedDraft((prev) => {
      const next = new Set(prev);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      return next;
    });
  }

  const popover =
    open && pos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label={`Filter kolom ${label}`}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              width: `${FILTER_POPOVER_WIDTH}px`,
              maxWidth: "calc(100vw - 16px)",
            }}
            className="z-[100] rounded-2xl border border-slate-200 bg-white p-3 text-left text-xs text-slate-800 shadow-2xl ring-1 ring-slate-900/5"
          >
            <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <span className="font-bold text-slate-900">{`Filter ${label}`}</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup filter kolom"
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>

            {/* Pengurutan */}
            <div className="mb-2.5 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onChangeSort(isSortedDesc ? null : { col, dir: "desc" });
                  setOpen(false);
                }}
                aria-pressed={isSortedDesc}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 font-semibold transition ${
                  isSortedDesc
                    ? "border-navy-800 bg-navy-800 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <ArrowDownWideNarrow className="h-3.5 w-3.5" aria-hidden />
                Terbesar
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeSort(isSortedAsc ? null : { col, dir: "asc" });
                  setOpen(false);
                }}
                aria-pressed={isSortedAsc}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 font-semibold transition ${
                  isSortedAsc
                    ? "border-navy-800 bg-navy-800 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <ArrowUpNarrowWide className="h-3.5 w-3.5" aria-hidden />
                Terkecil
              </button>
            </div>

            {/* Saringan cepat ala Excel */}
            <div className="mb-2.5 space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Saringan Cepat</p>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => applyQuickMode("all")}
                  className={`rounded-lg border px-2 py-1 font-semibold ${
                    !active
                      ? "border-navy-800 bg-navy-800 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Semua
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickMode("gt_zero")}
                  className={`rounded-lg border px-2 py-1 font-semibold ${
                    rule?.mode === "gt_zero"
                      ? "border-emerald-700 bg-emerald-700 text-white"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                  }`}
                >
                  Sembunyikan 0 (&gt; 0)
                </button>
                {allowNegative && (
                  <button
                    type="button"
                    onClick={() => applyQuickMode("non_zero")}
                    className={`rounded-lg border px-2 py-1 font-semibold ${
                      rule?.mode === "non_zero"
                        ? "border-navy-800 bg-navy-800 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    Tidak 0 (≠ 0)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => applyQuickMode("zero_only")}
                  className={`rounded-lg border px-2 py-1 font-semibold ${
                    rule?.mode === "zero_only"
                      ? "border-slate-800 bg-slate-800 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Hanya 0
                </button>
                {allowNegative && (
                  <button
                    type="button"
                    onClick={() => applyQuickMode("lt_zero")}
                    className={`rounded-lg border px-2 py-1 font-semibold ${
                      rule?.mode === "lt_zero"
                        ? "border-rose-700 bg-rose-700 text-white"
                        : "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100"
                    }`}
                  >
                    Minus (&lt; 0)
                  </button>
                )}
              </div>
            </div>

            {/* Checklist nilai ala Excel */}
            <div className="border-t border-slate-100 pt-2">
              <div className="mb-1.5 flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Pilih Nilai</span>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setCheckedDraft(new Set(options.map((o) => o.value)))}
                    className="text-navy-700 hover:underline"
                  >
                    Semua
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    onClick={() => setCheckedDraft(new Set(options.filter((o) => o.value !== 0).map((o) => o.value)))}
                    className="text-emerald-700 hover:underline"
                  >
                    Hapus 0
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    onClick={() => setCheckedDraft(new Set())}
                    className="text-slate-500 hover:underline"
                  >
                    Kosong
                  </button>
                </div>
              </div>

              {options.length > 6 && (
                <input
                  type="text"
                  value={valueSearch}
                  onChange={(e) => setValueSearch(e.target.value)}
                  placeholder="Cari angka..."
                  aria-label={`Cari angka di filter ${label}`}
                  className="mb-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-900 focus:border-navy-700 focus:bg-white focus:outline-none"
                />
              )}

              <div className="max-h-36 space-y-0.5 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50/70 p-1">
                {filteredOptions.length === 0 ? (
                  <p className="px-2 py-2 text-center text-slate-400">Tidak ada nilai cocok.</p>
                ) : (
                  filteredOptions.map((opt) => {
                    const checked = checkedDraft.has(opt.value);
                    return (
                      <label
                        key={opt.value}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-white"
                      >
                        <span className="inline-flex items-center gap-2 font-medium text-slate-800 tabular-nums">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleValue(opt.value)}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-navy-800 focus:ring-navy-700"
                          />
                          {fmtNum(opt.value)}
                        </span>
                        <span className="text-[11px] tabular-nums text-slate-400">{`${opt.count} brg`}</span>
                      </label>
                    );
                  })
                )}
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onChangeRule(col, undefined);
                    if (sort?.col === col) onChangeSort(null);
                    setOpen(false);
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={applyChecklist}
                  className="rounded-lg bg-navy-800 px-3 py-1.5 font-bold text-white hover:bg-navy-900"
                >
                  Terapkan
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <span className="inline-flex items-center">
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Filter kolom ${label}`}
        title={active ? `Filter ${label} aktif — klik untuk ubah` : `Filter & urutkan kolom ${label} (seperti Excel)`}
        className={`relative ml-1 inline-flex h-5 w-5 items-center justify-center rounded transition ${
          active || isSortedAsc || isSortedDesc
            ? "bg-blue-600 text-white shadow-sm hover:bg-blue-700"
            : "text-slate-400 hover:bg-slate-200 hover:text-slate-700"
        }`}
      >
        <Filter className="h-3 w-3" aria-hidden />
      </button>
      {popover}
    </span>
  );
}
