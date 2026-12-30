"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bell, Check, Copy, X } from "lucide-react";
import { formatDateID } from "@/lib/format-date";
import {
  formatOutgoingActorNames,
  formatOutgoingMissingVhpSentence,
  storeDisplayName,
  type OutgoingDay1To8Discrepancy,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";

const DIALOG_TITLE_ID = "outgoing-discrepancy-dialog-title";
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), select:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function fmtQty(n: number): string {
  const r = Math.round(n * 1000) / 1000;
  return r.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function kindLabel(kind: OutgoingDay1To8Discrepancy["kind"]): { text: string; cls: string } {
  if (kind === "qty_mismatch") {
    return { text: "Selisih Jumlah", cls: "bg-orange-100 text-orange-950" };
  }
  return { text: "Belum Diinput di VHP", cls: "bg-amber-100 text-amber-950" };
}

/**
 * Lonceng notifikasi kondisional di sebelah kiri tombol "Tarik Data Sekarang" (ADR-015 §3.2).
 * Hanya muncul mulai tanggal 9 ke atas (atau 1–8 bulan baru untuk sisa bulan sebelumnya) DAN hanya
 * ketika ada Outgoing manual yang belum diinput di VHP Cloud (kategori terbalik "Hanya di VHP" dihapus total).
 * Murni baca-saja (tanpa nominal rupiah, tanpa tautan navigasi ke gudang lain, dan tanpa aksi mutasi).
 */
export function OutgoingDiscrepancyBell({
  discrepancies,
}: {
  discrepancies: readonly OutgoingDay1To8Discrepancy[];
}) {
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const [open, setOpen] = useState(false);
  const [deptFilter, setDeptFilter] = useState<string>("ALL");
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  // Guard defensif UI: jangan pernah menampilkan kategori terbalik "only_vhp".
  const visibleDiscrepancies = useMemo(
    () => discrepancies.filter((d) => d.kind !== "only_vhp"),
    [discrepancies],
  );
  const hasVisible = visibleDiscrepancies.length > 0;
  const [prevHasVisible, setPrevHasVisible] = useState(hasVisible);
  if (hasVisible !== prevHasVisible) {
    setPrevHasVisible(hasVisible);
    if (!hasVisible && open) {
      setOpen(false);
    }
  }
  const isDialogOpen = open && hasVisible;

  const deptOptions = useMemo(() => {
    const counts = new Map<WebStockStore, number>();
    for (const d of visibleDiscrepancies) {
      counts.set(d.fromStore, (counts.get(d.fromStore) ?? 0) + 1);
      if (d.toStore !== d.fromStore) {
        counts.set(d.toStore, (counts.get(d.toStore) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([store, count]) => ({ store, label: storeDisplayName(store), count }))
      .sort((a, b) => a.label.localeCompare(b.label, "id"));
  }, [visibleDiscrepancies]);

  const effectiveDeptFilter =
    deptFilter === "ALL" || deptOptions.some((o) => o.store === deptFilter) ? deptFilter : "ALL";

  const filteredDiscrepancies = useMemo(() => {
    if (effectiveDeptFilter === "ALL") return visibleDiscrepancies;
    return visibleDiscrepancies.filter(
      (d) => d.fromStore === effectiveDeptFilter || d.toStore === effectiveDeptFilter,
    );
  }, [visibleDiscrepancies, effectiveDeptFilter]);

  const groupedByDate = useMemo(() => {
    const map = new Map<string, OutgoingDay1To8Discrepancy[]>();
    for (const d of filteredDiscrepancies) {
      const list = map.get(d.transferDate) ?? [];
      list.push(d);
      map.set(d.transferDate, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredDiscrepancies]);

  useEffect(() => {
    if (!isDialogOpen || typeof document === "undefined") return;

    const prevOverflow = document.body?.style?.overflow;
    if (document.body?.style) {
      document.body.style.overflow = "hidden";
    }
    (closeBtnRef.current ?? dialogRef.current)?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault?.();
        setOpen(false);
        triggerBtnRef.current?.focus();
        return;
      }
      if (e.key === "Tab" && dialogRef.current && typeof dialogRef.current.querySelectorAll === "function") {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        const inside = active !== null && dialogRef.current.contains(active);
        if (e.shiftKey) {
          if (!inside || active === dialogRef.current || active === first) {
            e.preventDefault?.();
            last.focus();
          }
        } else if (!inside || active === last) {
          e.preventDefault?.();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (document.body?.style && prevOverflow !== undefined) {
        document.body.style.overflow = prevOverflow;
      }
    };
  }, [isDialogOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  function closeModal() {
    setOpen(false);
    triggerBtnRef.current?.focus();
  }

  function scheduleCopyReset() {
    if (copyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copyTimerRef.current);
    }
    if (typeof window !== "undefined") {
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopyStatus("idle");
      }, 2500);
    }
  }

  async function handleCopyWa() {
    const scopeLabel =
      effectiveDeptFilter === "ALL"
        ? "Semua Departemen"
        : storeDisplayName(effectiveDeptFilter as WebStockStore);
    const lines: string[] = [
      `*Outgoing Manual Belum Diinput di VHP (${scopeLabel})*`,
      `Total: ${filteredDiscrepancies.length} transaksi`,
    ];
    for (const [dateIso, rows] of groupedByDate) {
      lines.push(`\n*Tanggal ${formatDateID(dateIso)}* (${rows.length})`);
      for (const r of rows) {
        lines.push(`- ${formatOutgoingMissingVhpSentence(r)}`);
      }
    }
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setCopyStatus("failed");
      scheduleCopyReset();
      return;
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      if (!mountedRef.current) return;
      setCopyStatus("copied");
      scheduleCopyReset();
    } catch {
      if (!mountedRef.current) return;
      setCopyStatus("failed");
      scheduleCopyReset();
    }
  }

  if (!hasVisible) return null;

  return (
    <>
      <button
        ref={triggerBtnRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={isDialogOpen}
        aria-label={`Peringatan Outgoing manual belum masuk VHP (${visibleDiscrepancies.length} transaksi)`}
        title={`Ada ${visibleDiscrepancies.length} Outgoing manual yang belum diinput di VHP Cloud. Klik untuk rincian.`}
        className="relative inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-950 shadow-sm transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-600"
      >
        <Bell className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[11px] font-extrabold tabular-nums text-white">
          {visibleDiscrepancies.length}
        </span>
      </button>

      {isDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={DIALOG_TITLE_ID}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div
            ref={dialogRef}
            tabIndex={-1}
            className="flex max-h-[85vh] supports-[height:100dvh]:max-h-[85dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 bg-amber-50 px-5 py-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-600 text-white">
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 id={DIALOG_TITLE_ID} className="text-lg font-bold text-slate-900">
                    {`Outgoing Manual Belum Masuk VHP (${visibleDiscrepancies.length} transaksi)`}
                  </h2>
                  <p className="text-xs text-slate-700">
                    Daftar Outgoing yang dicatat manual oleh staf di aplikasi (bulan berjalan atau sisa bulan sebelumnya pada periode rekonsiliasi tanggal 1–8) tetapi belum diinput di VHP Cloud. Begitu staf menginput transfer di VHP dan sinkron berjalan, baris otomatis cocok dan hilang dari daftar ini.
                  </p>
                </div>
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                onClick={closeModal}
                aria-label="Tutup peringatan Outgoing manual"
                className="shrink-0 rounded-lg p-1.5 text-slate-600 transition hover:bg-amber-200/60 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-600"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-slate-50 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs font-bold text-slate-600" htmlFor="outgoing-discrepancy-dept-filter">
                  Departemen:
                </label>
                <select
                  id="outgoing-discrepancy-dept-filter"
                  value={effectiveDeptFilter}
                  onChange={(e) => {
                    setDeptFilter(e.target.value);
                    setCopyStatus("idle");
                  }}
                  aria-label="Saring departemen Outgoing belum masuk VHP"
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none focus:ring-2 focus:ring-amber-600/40"
                >
                  <option value="ALL">{`Semua Departemen (${visibleDiscrepancies.length})`}</option>
                  {deptOptions.map((opt) => (
                    <option key={opt.store} value={opt.store}>
                      {`${opt.label} (${opt.count})`}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={filteredDiscrepancies.length === 0}
                onClick={handleCopyWa}
                aria-live="polite"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copyStatus === "copied" ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    <span className="text-emerald-700">Tersalin!</span>
                  </>
                ) : copyStatus === "failed" ? (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-700" aria-hidden="true" />
                    <span className="text-rose-700">Gagal menyalin</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Salin untuk WA
                  </>
                )}
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
              {groupedByDate.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-600">
                  Tidak ada Outgoing manual yang belum masuk VHP untuk departemen pilihan ini.
                </p>
              ) : (
                groupedByDate.map(([dateIso, rows]) => (
                  <div key={dateIso} className="overflow-hidden rounded-xl border border-slate-200">
                    <div className="flex items-center justify-between bg-slate-100 px-4 py-2">
                      <span className="text-sm font-bold text-slate-900">
                        {`Tanggal ${formatDateID(dateIso)}`}
                      </span>
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-950">
                        {`${rows.length} transaksi`}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[700px] border-collapse text-left text-sm">
                        <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
                          <tr className="divide-x divide-slate-200">
                            <th className="px-3 py-2 font-bold">Penginput</th>
                            <th className="px-3 py-2 font-bold">Dari → Ke</th>
                            <th className="px-3 py-2 font-bold">Barang &amp; Ringkasan</th>
                            <th className="px-3 py-2 text-right font-bold">Qty Manual</th>
                            <th className="px-3 py-2 font-bold">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {rows.map((r) => {
                            const badge = kindLabel(r.kind);
                            const actor = formatOutgoingActorNames(r.actorUsernames);
                            const sentence = formatOutgoingMissingVhpSentence(r);
                            return (
                              <tr key={r.key} className="divide-x divide-slate-100">
                                <td className="whitespace-nowrap px-3 py-2 font-bold text-navy-900">
                                  {actor}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-800">
                                  {`${storeDisplayName(r.fromStore)} → ${storeDisplayName(r.toStore)}`}
                                </td>
                                <td className="px-3 py-2">
                                  <span className="font-semibold text-slate-900">{r.itemName}</span>
                                  <span className="block text-xs text-slate-600">{sentence}</span>
                                  <span className="block text-[11px] tabular-nums text-slate-500">
                                    {r.itemCode}
                                    {r.unit ? ` · ${r.unit}` : ""}
                                    {r.docNos.length > 0 ? ` · Bon: ${r.docNos.join(", ")}` : ""}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                                  {`${fmtQty(r.manualQty)}${r.unit ? ` ${r.unit}` : ""}`}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2">
                                  <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${badge.cls}`}>
                                    {badge.text}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex shrink-0 justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={closeModal}
                className="min-h-10 rounded-xl bg-navy-800 px-5 py-2 text-sm font-bold text-white transition hover:bg-navy-900 focus:outline-none focus:ring-2 focus:ring-amber-600"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
