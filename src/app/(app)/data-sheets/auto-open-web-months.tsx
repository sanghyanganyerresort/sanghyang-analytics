"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, RefreshCw } from "lucide-react";
import { createDmlWebSheet } from "@/lib/actions/dml-web";
import { ensureCurrentWebStockMonths } from "@/lib/actions/hk-stock";
import { storeDisplayName, type WebStockStore } from "@/lib/sheets/hk-web-input";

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

function monthLabel(periodMonth: string): string {
  const idx = Number(periodMonth.slice(5, 7)) - 1;
  return `${MONTHS[idx] ?? periodMonth.slice(5, 7)} ${periodMonth.slice(0, 4)}`;
}

/**
 * Menyiapkan bulan berjalan di mode web untuk semua divisi stok yang belum membukanya,
 * serta membuat lembar DML web pertama secara otomatis bila belum ada lembar DML web.
 */
export function AutoOpenWebMonths({
  targetMonth,
  stores,
  ensureDmlDate = null,
}: {
  targetMonth: string | null;
  stores: WebStockStore[];
  ensureDmlDate?: string | null;
}) {
  const router = useRouter();
  const routerRef = useRef(router);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<boolean>(false);
  const triggeredKeyRef = useRef<string | null>(null);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const storesKey = stores.join(",");
  const needsStock = Boolean(targetMonth && stores.length > 0);
  const needsDml = Boolean(ensureDmlDate);
  const runKey =
    needsStock || needsDml
      ? `${targetMonth ?? ""}|${storesKey}|dml:${ensureDmlDate ?? ""}`
      : null;

  useEffect(() => {
    if (!runKey) return;
    if (triggeredKeyRef.current === runKey) return;
    triggeredKeyRef.current = runKey;

    const storeList = storesKey ? (storesKey.split(",") as WebStockStore[]) : [];
    let active = true;
    let completed = false;
    void (async () => {
      try {
        if (targetMonth && storeList.length > 0) {
          const res = await ensureCurrentWebStockMonths(targetMonth, storeList);
          if (!active) return;
          if (!res.ok) {
            completed = true;
            setErrorMsg(res.error);
            return;
          }
        }
        if (ensureDmlDate) {
          const dmlRes = await createDmlWebSheet({
            listDate: ensureDmlDate,
            copyFromSheet: null,
            copyQty: false,
            changeNote: "Pembukaan otomatis lembar DML web harian",
          });
          if (!active) return;
          if (!dmlRes.ok) {
            completed = true;
            setErrorMsg(dmlRes.error);
            return;
          }
        }
        completed = true;
        setErrorMsg(null);
        routerRef.current.refresh();
      } catch (err) {
        if (!active) return;
        completed = true;
        setErrorMsg(err instanceof Error ? err.message : "Gagal menyiapkan lembar otomatis.");
      }
    })();

    return () => {
      active = false;
      // Pada siklus React Strict Mode (mount -> cleanup -> remount), bersihkan kunci bila proses belum selesai
      // agar remount langsung menjalankan ulang tanpa menggantung spinner selamanya.
      if (!completed && triggeredKeyRef.current === runKey) {
        triggeredKeyRef.current = null;
      }
    };
  }, [runKey, targetMonth, storesKey, ensureDmlDate]);

  function handleRetry() {
    if (!needsStock && !needsDml) return;
    setRetrying(true);
    setErrorMsg(null);
    void (async () => {
      try {
        if (targetMonth && stores.length > 0) {
          const res = await ensureCurrentWebStockMonths(targetMonth, stores);
          if (!res.ok) {
            setRetrying(false);
            setErrorMsg(res.error);
            return;
          }
        }
        if (ensureDmlDate) {
          const dmlRes = await createDmlWebSheet({
            listDate: ensureDmlDate,
            copyFromSheet: null,
            copyQty: false,
            changeNote: "Pembukaan otomatis lembar DML web harian",
          });
          if (!dmlRes.ok) {
            setRetrying(false);
            setErrorMsg(dmlRes.error);
            return;
          }
        }
        setRetrying(false);
        routerRef.current.refresh();
      } catch (err) {
        setRetrying(false);
        setErrorMsg(err instanceof Error ? err.message : "Gagal menyiapkan lembar otomatis.");
      }
    })();
  }

  if (!needsStock && !needsDml) return null;

  const targetSummary = [
    ...(needsStock && targetMonth ? [`${monthLabel(targetMonth)} (${stores.map(storeDisplayName).join(", ")})`] : []),
    ...(needsDml ? ["DML web baru"] : []),
  ].join(" dan ");

  if (errorMsg && !retrying) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-5 py-3.5 text-base font-semibold text-rose-800"
      >
        <span className="flex items-center gap-2">
          <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
          {`Gagal menyiapkan otomatis ${targetSummary}: ${errorMsg}`}
        </span>
        <button
          type="button"
          onClick={handleRetry}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-1.5 text-sm font-bold text-white hover:bg-rose-800"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Coba lagi
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-5 py-3.5 text-base font-bold text-navy-900"
    >
      <RefreshCw className="h-5 w-5 shrink-0 animate-spin text-blue-700" aria-hidden />
      <span>{`Menyiapkan lembar ${targetSummary} secara otomatis...`}</span>
    </div>
  );
}
