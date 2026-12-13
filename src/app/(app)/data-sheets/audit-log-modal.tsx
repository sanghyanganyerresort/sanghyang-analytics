"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, ArrowRight, Lock, Search, ShieldCheck, X } from "lucide-react";
import { formatDateID, formatDateTimeID } from "@/lib/format-date";
import {
  auditActionMeta,
  buildAuditDiffs,
  type AuditActionTone,
  type SheetAuditLogsResult,
} from "@/lib/sheets/audit-log";

const TONE_BADGE: Record<AuditActionTone, string> = {
  emerald: "border-emerald-200 bg-emerald-50 text-emerald-800",
  blue: "border-blue-200 bg-blue-50 text-blue-800",
  amber: "border-amber-300 bg-amber-50 text-amber-900",
  rose: "border-rose-200 bg-rose-50 text-rose-800",
  slate: "border-slate-200 bg-slate-100 text-slate-700",
};

type AuditFilter = "all" | "item" | "movement" | "dml" | "system";

/**
 * Modal Log Audit Permanen (read-only / append-only) untuk 4 gudang stok dan DML.
 * Tidak menyediakan tombol edit atau hapus karena catatan dikunci di tingkat database.
 */
export function AuditLogModal({
  open,
  onClose,
  title,
  moduleKind,
  auditLogs,
  periodKey,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  moduleKind: "stock" | "dml";
  auditLogs?: SheetAuditLogsResult;
  periodKey?: string | null;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<AuditFilter>("all");
  const [onlyCurrentPeriod, setOnlyCurrentPeriod] = useState<boolean>(false);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const logs = useMemo(() => auditLogs?.logs ?? [], [auditLogs]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (onlyCurrentPeriod && periodKey && log.period_key !== periodKey) return false;
      const meta = auditActionMeta(log.action);
      if (category !== "all" && meta.category !== category) return false;
      if (!q) return true;
      return (
        log.summary.toLowerCase().includes(q) ||
        (log.item_name ?? "").toLowerCase().includes(q) ||
        (log.item_code ?? "").toLowerCase().includes(q) ||
        log.actor_username.toLowerCase().includes(q) ||
        (log.change_note ?? "").toLowerCase().includes(q) ||
        meta.label.toLowerCase().includes(q)
      );
    });
  }, [logs, onlyCurrentPeriod, periodKey, category, search]);

  if (!open) return null;

  const filterChips: { id: AuditFilter; label: string }[] =
    moduleKind === "stock"
      ? [
          { id: "all", label: `Semua (${logs.length})` },
          { id: "item", label: "Barang / Opname" },
          { id: "movement", label: "Transaksi Harian" },
          { id: "system", label: "Bulan / Sync" },
        ]
      : [
          { id: "all", label: `Semua (${logs.length})` },
          { id: "dml", label: "Lembar & Baris DML" },
        ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Log Perubahan Permanen ${title}`}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/55 p-4"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-navy-800" aria-hidden />
              <h3 className="text-xl font-bold text-slate-900">{`Log Perubahan Permanen (${title})`}</h3>
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                <Lock className="h-3 w-3" aria-hidden />
                Append-Only
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              Setiap penambahan, koreksi opname, input harian, ubah, dan hapus tercatat permanen di database dan tidak dapat diubah atau dihapus lewat aplikasi.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup log permanen"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-6 w-6" aria-hidden />
          </button>
        </div>

        {/* Peringatan jika migrasi 0092 belum dipasang */}
        {auditLogs && !auditLogs.schemaReady && (
          <div className="border-b border-amber-200 bg-amber-50 px-6 py-3.5 text-sm font-semibold text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden />
              <div>
                <p className="font-bold">Tabel log audit permanen belum aktif di database ini</p>
                <p className="mt-0.5 font-normal">
                  {auditLogs.schemaMessage ??
                    "Jalankan migrasi 0092_sheet_audit_logs_and_guards.sql terlebih dahulu agar seluruh perubahan tercatat permanen."}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Kontrol pencarian & filter */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {filterChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setCategory(chip.id)}
                aria-pressed={category === chip.id}
                className={`min-h-10 rounded-lg px-3 py-1.5 text-sm font-bold transition ${
                  category === chip.id
                    ? "bg-navy-800 text-white shadow-sm"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {chip.label}
              </button>
            ))}
            {periodKey && (
              <label className="ml-1 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={onlyCurrentPeriod}
                  onChange={(e) => setOnlyCurrentPeriod(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                Hanya periode aktif ({periodKey})
              </label>
            )}
          </div>

          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" aria-hidden />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari user, barang, alasan..."
              aria-label="Cari log audit permanen"
              className="min-h-10 w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Daftar log */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center">
              <p className="text-base font-semibold text-slate-700">
                Belum ada catatan log permanen yang cocok dengan filter saat ini.
              </p>
              <p className="mt-1 text-sm text-slate-500">
                Setiap perubahan yang disimpan mulai sekarang akan langsung tercatat otomatis di sini.
              </p>
            </div>
          ) : (
            <ol className="space-y-3">
              {filtered.map((log) => {
                const meta = auditActionMeta(log.action);
                const diffs = buildAuditDiffs(log.before_data, log.after_data);
                return (
                  <li
                    key={log.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-bold ${TONE_BADGE[meta.tone]}`}
                        >
                          {meta.label}
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                          {`@${log.actor_username}`}
                          <span className="ml-1 font-normal text-slate-500">{`(${log.actor_role})`}</span>
                        </span>
                        <span className="text-xs font-medium text-slate-500">
                          Periode {/^\d{4}-\d{2}-\d{2}$/.test(log.period_key) ? formatDateID(log.period_key) : log.period_key}
                        </span>
                      </div>
                      <time className="text-xs font-semibold tabular-nums text-slate-500">
                        {formatDateTimeID(log.created_at)}
                      </time>
                    </div>

                    {(log.item_name || log.item_code) && (
                      <p className="mt-2 text-base font-bold text-slate-900">
                        {log.item_name ?? log.item_code}
                        {log.item_code && log.item_name !== log.item_code ? (
                          <span className="ml-1.5 text-sm font-normal text-slate-500">({log.item_code})</span>
                        ) : null}
                      </p>
                    )}

                    <p className="mt-1 text-sm text-slate-700">{log.summary}</p>

                    {diffs.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {diffs.map((d) => (
                          <span
                            key={d.field}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700"
                          >
                            <strong className="text-slate-900">{d.label}:</strong>
                            <span className="line-through text-slate-500">{d.before}</span>
                            <ArrowRight className="h-3 w-3 text-slate-400" aria-hidden />
                            <span className="font-bold text-navy-900">{d.after}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {log.change_note && (
                      <div className="mt-2.5 rounded-lg border border-blue-100 bg-blue-50/70 px-3 py-2 text-sm text-navy-900">
                        <span className="font-bold">Catatan / Alasan: </span>
                        <span>{log.change_note}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Lock className="h-3.5 w-3.5 text-slate-500" aria-hidden />
            {auditLogs?.totalCount && auditLogs.totalCount > logs.length
              ? `Menampilkan ${filtered.length} dari ${logs.length} log terbaru (total ${auditLogs.totalCount} log permanen di PostgreSQL).`
              : `Menampilkan ${filtered.length} dari ${logs.length} log permanen terbaru (terkunci di PostgreSQL).`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 text-sm font-bold text-slate-800 hover:bg-slate-100"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
