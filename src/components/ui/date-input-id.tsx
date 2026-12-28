"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { todayISO } from "@/lib/format-date";
import { cn } from "@/lib/utils";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ID_DATE_RE = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/;

const MONTH_NAMES_ID = [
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

const WEEKDAYS_ID = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"] as const;

const POPOVER_DEFAULT_WIDTH = 296;
const POPOVER_DEFAULT_HEIGHT = 344;
const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;

/** Mengonversi tanggal ISO (`YYYY-MM-DD`) menjadi string tampilan `DD/MM/YYYY`. */
export function isoToDisplayDateID(iso: string | null | undefined): string {
  if (!iso) return "";
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) return "";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** Mem-parsing input tanggal `DD/MM/YYYY` (atau `YYYY-MM-DD`) menjadi ISO `YYYY-MM-DD` valid; null bila tidak sah. */
export function parseDisplayDateID(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  let year: number;
  let month: number;
  let day: number;

  const idMatch = ID_DATE_RE.exec(trimmed);
  if (idMatch) {
    day = Number(idMatch[1]);
    month = Number(idMatch[2]);
    year = Number(idMatch[3]);
  } else {
    const isoMatch = ISO_DATE_RE.exec(trimmed);
    if (!isoMatch) return null;
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  }

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Membatasi tanggal ISO ke rentang `[min, max]` bila ditentukan. */
export function clampIsoDate(iso: string, min?: string, max?: string): string {
  if (!iso) return iso;
  let out = iso;
  if (min && ISO_DATE_RE.test(min) && out < min) out = min;
  if (max && ISO_DATE_RE.test(max) && out > max) out = max;
  return out;
}

export interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
  disabled: boolean;
}

function formatUtcIso(d: Date): string {
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Membangun kisi kalender 6 baris x 7 kolom (Senin–Minggu) untuk bulan tertentu dengan pengecekan min/max ISO. */
export function buildCalendarGrid(year: number, month: number, min?: string, max?: string): CalendarCell[] {
  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
  const mondayOffset = (firstOfMonth.getUTCDay() + 6) % 7;
  const gridStart = new Date(Date.UTC(year, month - 1, 1 - mondayOffset));
  const validMin = min && ISO_DATE_RE.test(min) ? min : undefined;
  const validMax = max && ISO_DATE_RE.test(max) ? max : undefined;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(gridStart.getTime() + i * 86_400_000);
    const iso = formatUtcIso(cur);
    const inMonth = cur.getUTCFullYear() === year && cur.getUTCMonth() === month - 1;
    const disabled = Boolean((validMin && iso < validMin) || (validMax && iso > validMax));
    cells.push({
      iso,
      day: cur.getUTCDate(),
      inMonth,
      disabled,
    });
  }
  return cells;
}

export interface PopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface PopoverPosition {
  top: number;
  left: number;
  placement: "bottom" | "top";
}

/** True bila kotak input jangkar masih terlihat (setidaknya sebagian) di dalam viewport aktif. */
export function isAnchorVisibleInViewport(
  anchor: PopoverAnchorRect,
  viewport: { width: number; height: number },
): boolean {
  return anchor.bottom > 0 && anchor.top < viewport.height && anchor.right > 0 && anchor.left < viewport.width;
}

/**
 * Menghitung posisi `position: fixed` popover kalender tepat di bawah (atau membalik ke atas) kotak input,
 * sambil menjaganya tetap di dalam viewport agar tidak pernah melompat ke pojok kiri atas (0,0) atau terpotong.
 */
export function computePopoverPosition(
  anchor: PopoverAnchorRect,
  viewport: { width: number; height: number },
  popoverSize: { width: number; height: number } = {
    width: POPOVER_DEFAULT_WIDTH,
    height: POPOVER_DEFAULT_HEIGHT,
  },
): PopoverPosition {
  const width = Math.min(popoverSize.width, Math.max(220, viewport.width - VIEWPORT_MARGIN * 2));
  const height = popoverSize.height;

  const spaceBelow = viewport.height - anchor.bottom - POPOVER_GAP - VIEWPORT_MARGIN;
  const spaceAbove = anchor.top - POPOVER_GAP - VIEWPORT_MARGIN;
  const placement: "bottom" | "top" = spaceBelow >= height || spaceBelow >= spaceAbove ? "bottom" : "top";

  const rawTop = placement === "bottom" ? anchor.bottom + POPOVER_GAP : anchor.top - POPOVER_GAP - height;
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - height - VIEWPORT_MARGIN);
  const top = Math.min(Math.max(VIEWPORT_MARGIN, rawTop), maxTop);

  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - width - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(VIEWPORT_MARGIN, anchor.left), maxLeft);

  return { top, left, placement };
}

export function initialViewYearMonth(
  value: string,
  min?: string,
  max?: string,
  todayOverride?: string,
): { year: number; month: number } {
  const today = todayOverride && ISO_DATE_RE.test(todayOverride) ? todayOverride : todayISO();
  const candidate = ISO_DATE_RE.test(value) ? value : clampIsoDate(today, min, max);
  const m = ISO_DATE_RE.exec(candidate);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  const fallback = ISO_DATE_RE.exec(today);
  if (fallback) return { year: Number(fallback[1]), month: Number(fallback[2]) };
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

/**
 * Menghitung daftar opsi tahun pada dropdown kalender secara dinamis terhadap tahun berjalan,
 * sehingga pemilih tanggal tetap menjangkau 10 tahun ke depan tanpa batas tahun statis.
 */
export function computeYearOptions(
  viewYear: number,
  todayIso: string = todayISO(),
  min?: string,
  max?: string,
): number[] {
  const validMin = min && ISO_DATE_RE.test(min) ? min : undefined;
  const validMax = max && ISO_DATE_RE.test(max) ? max : undefined;
  const parsedTodayYear = Number(todayIso.slice(0, 4));
  const currentYear =
    Number.isFinite(parsedTodayYear) && parsedTodayYear >= 1900
      ? parsedTodayYear
      : new Date().getUTCFullYear();
  const minY = validMin ? Number(validMin.slice(0, 4)) : Math.min(viewYear, 2024, currentYear - 3);
  const maxY = validMax ? Number(validMax.slice(0, 4)) : Math.max(viewYear, currentYear + 10);
  const lo = Math.min(minY, viewYear);
  const hi = Math.max(maxY, viewYear);
  const out: number[] = [];
  for (let y = lo; y <= hi; y++) out.push(y);
  return out;
}

export interface DateInputIDProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (isoDate: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  /** Tampilkan tombol "Hapus" di popover kalender khusus untuk bidang tanggal opsional yang memang boleh dikosongkan. */
  clearable?: boolean;
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}

/**
 * Input tanggal berformat baku `DD/MM/YYYY` lintas semua peramban (menghindari tampilan `MM/DD/YYYY` pada locale en-US
 * serta menghindari bug posisi native `showPicker()` Chromium yang melompat ke pojok kiri atas),
 * mendukung ketik manual `DD/MM/YYYY` maupun pemilih kalender portal terjangkar langsung pada kotak input.
 */
export function DateInputID({
  id,
  name,
  value,
  onChange,
  min,
  max,
  disabled = false,
  required = false,
  clearable = false,
  placeholder = "DD/MM/YYYY",
  className,
  wrapperClassName,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: DateInputIDProps) {
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [draft, setDraft] = useState<{ baseValue: string; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPosition | null>(null);
  const [viewYm, setViewYm] = useState<{ year: number; month: number }>(() =>
    initialViewYearMonth(value, min, max),
  );

  const displayValue = draft && draft.baseValue === value ? draft.text : isoToDisplayDateID(value);

  function measureAndPlace() {
    const anchorEl = wrapperRef.current;
    if (!anchorEl || typeof window === "undefined") return;
    const rect = anchorEl.getBoundingClientRect();
    const popRect = popoverRef.current?.getBoundingClientRect();
    setPos(
      computePopoverPosition(
        { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        { width: window.innerWidth, height: window.innerHeight },
        {
          width: popRect && popRect.width > 0 ? popRect.width : POPOVER_DEFAULT_WIDTH,
          height: popRect && popRect.height > 0 ? popRect.height : POPOVER_DEFAULT_HEIGHT,
        },
      ),
    );
  }

  function openCalendar() {
    if (disabled) return;
    setViewYm(initialViewYearMonth(value, min, max));
    setOpen(true);
    measureAndPlace();
  }

  function closeCalendar() {
    setOpen(false);
  }

  function toggleCalendar() {
    if (disabled) return;
    if (open) {
      closeCalendar();
    } else {
      openCalendar();
    }
  }

  useEffect(() => {
    if (!open) return;
    const reposition = (event?: Event) => {
      if (event?.type === "scroll" && event.target instanceof Node && popoverRef.current?.contains(event.target)) {
        return;
      }
      const anchorEl = wrapperRef.current;
      if (!anchorEl) return;
      const rect = anchorEl.getBoundingClientRect();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (!isAnchorVisibleInViewport(rect, viewport)) {
        setOpen(false);
        return;
      }
      const popRect = popoverRef.current?.getBoundingClientRect();
      setPos(
        computePopoverPosition(
          { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
          viewport,
          {
            width: popRect && popRect.width > 0 ? popRect.width : POPOVER_DEFAULT_WIDTH,
            height: popRect && popRect.height > 0 ? popRect.height : POPOVER_DEFAULT_HEIGHT,
          },
        ),
      );
    };
    const rafId = window.requestAnimationFrame(() => reposition());

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        inputRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  function commitText(raw: string): boolean {
    const parsed = parseDisplayDateID(raw);
    if (parsed === null) {
      setDraft(null);
      return false;
    }
    if (parsed === "") {
      setDraft(null);
      if (!required && value !== "") {
        onChange("");
        return true;
      }
      return false;
    }
    const clamped = clampIsoDate(parsed, min, max);
    setDraft(null);
    if (clamped !== value) {
      onChange(clamped);
      return true;
    }
    return false;
  }

  function handleTextChange(raw: string) {
    setDraft({ baseValue: value, text: raw });
    if (raw.trim().length === 10) {
      const parsed = parseDisplayDateID(raw);
      if (parsed && parsed !== "") {
        const clamped = clampIsoDate(parsed, min, max);
        setDraft(null);
        setViewYm({ year: Number(clamped.slice(0, 4)), month: Number(clamped.slice(5, 7)) });
        if (clamped !== value) onChange(clamped);
      }
    }
  }

  function selectDate(iso: string) {
    const clamped = clampIsoDate(iso, min, max);
    setDraft(null);
    setOpen(false);
    if (clamped !== value) onChange(clamped);
  }

  function shiftMonth(delta: number) {
    setViewYm((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month - 1 + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  }

  const cells = useMemo(
    () => buildCalendarGrid(viewYm.year, viewYm.month, min, max),
    [viewYm.year, viewYm.month, min, max],
  );

  const today = todayISO();
  const validMin = min && ISO_DATE_RE.test(min) ? min : undefined;
  const validMax = max && ISO_DATE_RE.test(max) ? max : undefined;
  const todayDisabled = Boolean((validMin && today < validMin) || (validMax && today > validMax));
  const prevMonthLastIso = formatUtcIso(new Date(Date.UTC(viewYm.year, viewYm.month - 1, 0)));
  const nextMonthFirstIso = formatUtcIso(new Date(Date.UTC(viewYm.year, viewYm.month, 1)));
  const prevMonthDisabled = Boolean(validMin && prevMonthLastIso < validMin);
  const nextMonthDisabled = Boolean(validMax && nextMonthFirstIso > validMax);

  const yearOptions = useMemo(
    () => computeYearOptions(viewYm.year, today, validMin, validMax),
    [viewYm.year, today, validMin, validMax],
  );

  const calendarPopover =
    open && pos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={ariaLabel ? `Kalender ${ariaLabel}` : "Pemilih tanggal"}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => {
              const tag = (e.target as HTMLElement | null)?.tagName;
              if (tag !== "SELECT" && tag !== "OPTION") e.preventDefault();
            }}
            style={{
              position: "fixed",
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              width: `${POPOVER_DEFAULT_WIDTH}px`,
              maxWidth: "calc(100vw - 16px)",
            }}
            className="z-[100] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl ring-1 ring-slate-900/5"
          >
            <div className="mb-2 flex items-center justify-between gap-1.5">
              <button
                type="button"
                disabled={prevMonthDisabled}
                onClick={() => shiftMonth(-1)}
                aria-label="Bulan sebelumnya"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>

              <div className="flex items-center gap-1">
                <select
                  aria-label="Pilih bulan"
                  value={viewYm.month}
                  onChange={(e) => setViewYm((prev) => ({ ...prev, month: Number(e.target.value) }))}
                  className="h-8 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-bold text-slate-900 focus:border-navy-800 focus:outline-none"
                >
                  {MONTH_NAMES_ID.map((label, idx) => (
                    <option key={label} value={idx + 1}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Pilih tahun"
                  value={viewYm.year}
                  onChange={(e) => setViewYm((prev) => ({ ...prev, year: Number(e.target.value) }))}
                  className="h-8 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-bold tabular-nums text-slate-900 focus:border-navy-800 focus:outline-none"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                disabled={nextMonthDisabled}
                onClick={() => shiftMonth(1)}
                aria-label="Bulan berikutnya"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mb-1 grid grid-cols-7 text-center text-[11px] font-bold text-slate-500">
              {WEEKDAYS_ID.map((w) => (
                <span key={w} className="py-1">
                  {w}
                </span>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-0.5">
              {cells.map((cell) => {
                const isSelected = value === cell.iso;
                const isToday = today === cell.iso;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    disabled={cell.disabled}
                    onClick={() => selectDate(cell.iso)}
                    aria-label={isoToDisplayDateID(cell.iso)}
                    aria-pressed={isSelected}
                    className={cn(
                      "flex h-9 w-full items-center justify-center rounded-lg text-xs font-semibold tabular-nums transition-colors",
                      cell.disabled
                        ? "cursor-not-allowed text-slate-300"
                        : isSelected
                          ? "bg-navy-800 font-bold text-white shadow-sm"
                          : cell.inMonth
                            ? "text-slate-800 hover:bg-slate-100"
                            : "text-slate-400 hover:bg-slate-50",
                      isToday && !isSelected && !cell.disabled && "ring-1 ring-inset ring-navy-600 font-bold text-navy-900",
                    )}
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-xs font-semibold">
              {clearable && !required ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setOpen(false);
                    if (value !== "") onChange("");
                  }}
                  className="rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  Hapus
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                disabled={todayDisabled}
                onClick={() => selectDate(today)}
                className="rounded-lg px-2.5 py-1 text-navy-800 hover:bg-navy-50 disabled:cursor-not-allowed disabled:text-slate-300"
              >
                Hari ini
              </button>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <span ref={wrapperRef} className={cn("relative inline-flex items-center", wrapperClassName)}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="numeric"
        value={displayValue}
        onClick={() => {
          if (!disabled && !open) openCalendar();
        }}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={(e) => commitText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const changed = commitText((e.target as HTMLInputElement).value);
            setOpen(false);
            if (changed) {
              // Tahan submit form sesaat agar hidden input ISO sempat menerima nilai baru dari React state.
              e.preventDefault();
            }
          } else if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            openCalendar();
          }
        }}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        maxLength={10}
        className={cn("pr-9 tabular-nums", className)}
      />
      {name && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        onClick={toggleCalendar}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel ? `Buka kalender ${ariaLabel}` : "Buka pemilih kalender"}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:pointer-events-none disabled:opacity-40"
      >
        <Calendar className="h-4 w-4" aria-hidden="true" />
      </button>
      {calendarPopover}
    </span>
  );
}
