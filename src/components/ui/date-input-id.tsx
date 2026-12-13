"use client";

import { useRef, useState } from "react";
import { Calendar } from "lucide-react";
import { cn } from "@/lib/utils";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ID_DATE_RE = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/;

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

export interface DateInputIDProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (isoDate: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}

/**
 * Input tanggal berformat baku `DD/MM/YYYY` lintas semua peramban (menghindari tampilan `MM/DD/YYYY` pada locale en-US),
 * tetap mendukung ketik manual `DD/MM/YYYY` maupun pemilih kalender asli lewat tombol ikon kalender.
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
  placeholder = "DD/MM/YYYY",
  className,
  wrapperClassName,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: DateInputIDProps) {
  const nativePickerRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ baseValue: string; text: string } | null>(null);
  const displayValue = draft && draft.baseValue === value ? draft.text : isoToDisplayDateID(value);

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
        if (clamped !== value) onChange(clamped);
      }
    }
  }

  function openCalendarPicker() {
    if (disabled) return;
    const picker = nativePickerRef.current;
    if (!picker) return;
    if (typeof picker.showPicker === "function") {
      try {
        picker.showPicker();
        return;
      } catch {
        // Jatuh balik ke focus/click bila peramban menolak showPicker tanpa gestur langsung.
      }
    }
    picker.focus();
    picker.click();
  }

  return (
    <span className={cn("relative inline-flex items-center", wrapperClassName)}>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={displayValue}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={(e) => commitText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const changed = commitText((e.target as HTMLInputElement).value);
            if (changed) {
              // Tahan submit form sesaat agar hidden input ISO sempat menerima nilai baru dari React state.
              e.preventDefault();
            }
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
      <input
        ref={nativePickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={ISO_DATE_RE.test(value) ? value : ""}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(null);
          if (next) onChange(clampIsoDate(next, min, max));
        }}
        className="pointer-events-none absolute right-2 top-1/2 h-0 w-0 -translate-y-1/2 opacity-0"
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        onClick={openCalendarPicker}
        aria-label={ariaLabel ? `Buka kalender ${ariaLabel}` : "Buka pemilih kalender"}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:pointer-events-none disabled:opacity-40"
      >
        <Calendar className="h-4 w-4" aria-hidden="true" />
      </button>
    </span>
  );
}
