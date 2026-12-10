"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, X } from "lucide-react";

export interface WarningGroup {
  title: string;
  items: string[];
}

/** Ikon lonceng notifikasi khusus selisih barang antara VHP dan Daily Inventory (/data-sheets). */
export function WarningsBell({ groups }: { groups: WarningGroup[] }) {
  const nonEmpty = groups.filter((g) => g.items.length > 0);
  const total = nonEmpty.reduce((sum, g) => sum + g.items.length, 0);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={total > 0 ? `Notifikasi selisih barang VHP (${total})` : "Notifikasi selisih barang VHP (0)"}
        className={`relative inline-flex min-h-11 items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition ${
          total > 0
            ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
        }`}
      >
        <Bell className="h-4 w-4" aria-hidden />
        <span className="hidden sm:inline">Peringatan</span>
        {total > 0 && (
          <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-600 px-1.5 py-0.5 text-xs font-bold leading-none text-white">
            {total}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Daftar selisih barang VHP dengan Daily Inventory"
          className="max-sm:fixed max-sm:left-3 max-sm:right-3 max-sm:top-20 max-sm:w-auto sm:absolute sm:right-0 sm:w-[min(92vw,28rem)] z-40 mt-2 rounded-2xl border border-amber-200 bg-white p-4 shadow-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
              <p className="text-sm font-bold text-slate-900">
                Selisih Barang VHP ({total})
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Tutup notifikasi"
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {nonEmpty.length === 0 ? (
            <p className="py-4 text-sm text-slate-600">
              Tidak ada selisih barang antara VHP dan Daily Inventory saat ini.
            </p>
          ) : (
            <div className="mt-3 max-h-80 space-y-3 overflow-y-auto pr-1">
              {nonEmpty.map((g) => (
                <div key={g.title} className="rounded-xl border border-amber-100 bg-amber-50/70 p-3">
                  <p className="text-xs font-bold text-amber-950">
                    {g.title} ({g.items.length})
                  </p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-amber-900">
                    {g.items.map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
