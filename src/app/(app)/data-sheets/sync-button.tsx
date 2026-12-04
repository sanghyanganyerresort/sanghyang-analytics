"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { syncSheetsNow } from "@/lib/actions/sheets";
import type { SourceSyncResult } from "@/lib/sheets/sync";
import { cn } from "@/lib/utils";

const STATUS_TEXT: Record<SourceSyncResult["status"], string> = {
  changed: "diperbarui",
  unchanged: "tidak berubah",
  error: "gagal",
  not_configured: "belum diatur",
};

export function SyncButton() {
  const [pending, startTransition] = useTransition();
  const [results, setResults] = useState<SourceSyncResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hasPopover = Boolean(error || results);

  useEffect(() => {
    if (!hasPopover) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setResults(null);
        setError(null);
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setResults(null);
        setError(null);
      }
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [hasPopover]);

  function onClick() {
    setError(null);
    startTransition(async () => {
      try {
        const res = await syncSheetsNow();
        if (res.ok) {
          setError(null);
          setResults(res.results);
        } else {
          setResults(null);
          setError(res.error);
        }
      } catch (err) {
        setResults(null);
        setError(err instanceof Error ? err.message : "Gagal menghubungi server saat menarik data.");
      }
    });
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className="inline-flex min-h-11 items-center gap-2 rounded-full bg-navy-700 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60"
      >
        <RefreshCw className={cn("h-4 w-4", pending && "animate-spin")} aria-hidden />
        <span className="hidden sm:inline">{pending ? "Menarik data… (±20 detik)" : "Tarik Data Sekarang"}</span>
        <span className="sr-only sm:hidden">{pending ? "Menarik data" : "Tarik Data Sekarang"}</span>
      </button>
      {/* Results open under the button so the top bar keeps its height. */}
      <div aria-live="polite">
        {hasPopover && (
          <div className="max-sm:fixed max-sm:left-3 max-sm:right-3 max-sm:top-20 max-sm:w-auto sm:absolute sm:right-0 sm:w-[min(92vw,26rem)] z-40 mt-2 max-h-[75vh] max-sm:max-h-[min(75dvh,calc(100dvh-6.5rem))] overflow-y-auto space-y-1 rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xl">
            {error && <p className="text-rose-700">{error}</p>}
            {results?.map((r) => (
              <p key={r.source} className={r.status === "error" ? "text-rose-700" : "text-slate-600"}>
                <span className="font-semibold">{r.label}</span>: {STATUS_TEXT[r.status]} · {r.message}
              </p>
            ))}
            <button
              type="button"
              onClick={() => {
                setResults(null);
                setError(null);
              }}
              className="mt-2 rounded-lg px-3 py-1.5 text-sm font-semibold text-navy-800 hover:bg-slate-100"
            >
              Tutup
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
