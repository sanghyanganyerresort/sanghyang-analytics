"use client";

import { useState, useTransition } from "react";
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

  function onClick() {
    setError(null);
    startTransition(async () => {
      const res = await syncSheetsNow();
      if (res.ok) setResults(res.results);
      else setError(res.error);
    });
  }

  return (
    <div className="relative">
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
        {(error || results) && (
          <div className="absolute right-0 z-40 mt-2 w-[min(92vw,26rem)] space-y-1 rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xl">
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
