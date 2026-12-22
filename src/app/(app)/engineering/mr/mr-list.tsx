"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Loader2, PackageCheck, Printer, RotateCcw, Search } from "lucide-react";
import { approveDeptMr, markDeptMrArrived } from "@/lib/actions/engineering";
import { formatDisplayUsername } from "@/lib/auth/capabilities";
import { DEPARTMENTS, departmentLabel, formatTanggal, MR_STATUS_LABEL } from "@/lib/engineering/model";
import type { DeptMaterialRequest } from "@/lib/engineering/queries";
import { formatDateTimeWIB } from "@/lib/format-date";
import { cn } from "@/lib/utils";

type MrKindFilter = "semua" | "departemen" | "wo_rab";

const PRINT_LINK =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

const ACTION_BUTTON =
  "skeuo-pill-dark inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

export function MrList({
  items,
  showCreator,
  canViewJobDetail,
  canManageDeptMr = false,
  highlightNumber,
  emptyText,
}: {
  items: DeptMaterialRequest[];
  showCreator: boolean;
  canViewJobDetail: boolean;
  canManageDeptMr?: boolean;
  highlightNumber: string | null;
  emptyText: string;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<MrKindFilter>("semua");
  const [dept, setDept] = useState("");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    if (highlightNumber) {
      const matched = items.find((m) => m.number === highlightNumber);
      if (matched) initial[matched.id] = true;
    }
    return initial;
  });

  const baseFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((m) => {
      if (dept && m.department !== dept) return false;
      if (q) {
        const haystacks = [
          m.number,
          m.requested_by,
          m.checked_by ?? "",
          m.created_by,
          formatDisplayUsername(m.created_by),
          departmentLabel(m.department, m.department_other),
          m.location ?? "",
          m.purpose ?? "",
          m.job_number ?? "",
          m.job_title ?? "",
          ...m.lines.flatMap((l) => [l.description, l.art_no ?? ""]),
        ];
        if (!haystacks.some((h) => h.toLowerCase().includes(q))) return false;
      }
      return true;
    });
  }, [items, dept, query]);

  const counts = useMemo(
    () => ({
      semua: baseFiltered.length,
      departemen: baseFiltered.filter((m) => m.job_id === null).length,
      wo_rab: baseFiltered.filter((m) => m.job_id !== null).length,
    }),
    [baseFiltered],
  );

  const visible = useMemo(() => {
    if (kind === "departemen") return baseFiltered.filter((m) => m.job_id === null);
    if (kind === "wo_rab") return baseFiltered.filter((m) => m.job_id !== null);
    return baseFiltered;
  }, [baseFiltered, kind]);

  const hasFilter = kind !== "semua" || dept !== "" || query.trim() !== "";
  const resetFilters = () => {
    setKind("semua");
    setDept("");
    setQuery("");
  };

  const chips: Array<{ id: MrKindFilter; label: string; count: number }> = [
    { id: "semua", label: "Semua", count: counts.semua },
    { id: "departemen", label: "MR Departemen", count: counts.departemen },
    { id: "wo_rab", label: "MR WO/RAB", count: counts.wo_rab },
  ];

  const handleDeptMrStep = async (mrId: string, step: "approve" | "arrived") => {
    if (!canManageDeptMr || busyId !== null) return;
    setBusyId(mrId);
    setFeedback(null);
    try {
      const res = step === "approve" ? await approveDeptMr(mrId) : await markDeptMrArrived(mrId);
      if (res.ok) {
        setFeedback({ ok: true, text: res.message });
        router.refresh();
      } else {
        setFeedback({ ok: false, text: res.error });
      }
    } catch {
      setFeedback({ ok: false, text: "Status MR gagal diperbarui. Muat ulang halaman lalu coba lagi." });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="skeuo-card p-4 md:p-5" aria-label="Daftar Material Request">
      {feedback && (
        <div
          role={feedback.ok ? "status" : "alert"}
          className={cn(
            "mb-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-medium",
            feedback.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900",
          )}
        >
          {feedback.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          )}
          <span>{feedback.text}</span>
        </div>
      )}
      {items.length === 0 ? (
        <p className="text-base text-navy-600">{emptyText}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Saring jenis MR">
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={kind === c.id}
                onClick={() => setKind(c.id)}
                className={cn(
                  "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors",
                  kind === c.id
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                {c.label}
                <span
                  className={cn(
                    "min-w-6 rounded-full px-1.5 text-center text-xs tabular-nums",
                    kind === c.id ? "bg-white/20 text-white" : "bg-cream-200 text-navy-600",
                  )}
                >
                  {c.count}
                </span>
              </button>
            ))}
            {hasFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-navy-600 hover:bg-cream-100 hover:text-navy-900"
              >
                <RotateCcw className="h-4 w-4" aria-hidden />
                Reset saringan
              </button>
            )}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label className="relative block">
              <span className="sr-only">Cari nomor MR, nama barang, peminta, atau keperluan</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari nomor MR, barang, peminta, atau keperluan"
                className="min-h-11 w-full rounded-xl border border-cream-300 bg-white pl-9 pr-3 text-base outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100"
              />
            </label>
            <label className="block">
              <span className="sr-only">Saring departemen</span>
              <select
                value={dept}
                onChange={(e) => setDept(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-base outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100"
              >
                <option value="">Semua departemen</option>
                {DEPARTMENTS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {visible.length === 0 ? (
            <div className="mt-5 rounded-xl bg-cream-100 px-4 py-6 text-center">
              <p className="text-base text-navy-600">Tidak ada Material Request yang cocok dengan saringan ini.</p>
              {hasFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-700 hover:bg-cream-50"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  Tampilkan semua MR
                </button>
              )}
            </div>
          ) : (
            <ul className="mt-5 space-y-3" data-mr-list>
              {visible.map((mr) => {
                const isStandalone = mr.job_id === null;
                const isOpen = Boolean(expanded[mr.id]);
                const printHref = isStandalone
                  ? `/cetak/engineering/mr/${mr.id}`
                  : canViewJobDetail
                    ? `/cetak/engineering/mr/${mr.job_id}?mr=${mr.id}`
                    : `/cetak/engineering/mr/${mr.id}`;
                return (
                  <li
                    key={mr.id}
                    className={cn(
                      "rounded-xl border border-cream-200 bg-white p-4",
                      highlightNumber && mr.number === highlightNumber && "border-emerald-300 bg-emerald-50/50",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              "inline-flex h-6 items-center rounded-md px-2 text-xs font-bold tracking-wide",
                              isStandalone ? "bg-navy-900 text-white" : "bg-amber-100 text-amber-900",
                            )}
                          >
                            {isStandalone ? "MR Departemen" : "MR WO/RAB"}
                          </span>
                          <span className="text-base font-bold tabular-nums text-navy-900">{mr.number}</span>
                          <span
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-xs font-semibold",
                              mr.status === "menunggu_acc"
                                ? "bg-amber-50 text-amber-800"
                                : mr.status === "acc"
                                  ? "bg-cream-200 text-navy-700"
                                  : "bg-emerald-50 text-emerald-700",
                            )}
                          >
                            {MR_STATUS_LABEL[mr.status]}
                          </span>
                        </div>
                        <p className="text-sm text-navy-700">
                          <span className="font-semibold text-navy-900">
                            {departmentLabel(mr.department, mr.department_other)}
                          </span>
                          {mr.location ? ` · ${mr.location}` : ""}
                          {" · "}
                          {formatTanggal(mr.mr_date)}
                        </p>
                        <p className="text-sm text-navy-600">
                          Diminta {mr.requested_by}
                          {mr.checked_by ? ` · Diperiksa ${mr.checked_by}` : ""}
                          {showCreator ? ` · Dibuat ${formatDisplayUsername(mr.created_by)}` : ""}
                          {" · "}
                          {formatDateTimeWIB(mr.created_at)}
                        </p>
                        {isStandalone && (mr.approved_at || mr.arrived_at) && (
                          <p className="text-xs text-navy-600">
                            {mr.approved_at ? `Di-ACC ${formatDateTimeWIB(mr.approved_at)}` : ""}
                            {mr.approved_at && mr.arrived_at ? " · " : ""}
                            {mr.arrived_at ? `Barang datang ${formatDateTimeWIB(mr.arrived_at)}` : ""}
                          </p>
                        )}
                        {mr.purpose && <p className="text-sm text-navy-700">Keperluan: {mr.purpose}</p>}
                        {!isStandalone && mr.job_number && (
                          <p className="text-sm text-navy-600">
                            Terhubung ke{" "}
                            {canViewJobDetail ? (
                              <Link
                                href={`/engineering/${mr.job_id}`}
                                className="inline-flex items-center gap-1 font-semibold text-navy-900 underline underline-offset-4 hover:text-navy-700"
                              >
                                {mr.job_number}
                                {mr.job_title ? ` — ${mr.job_title}` : ""}
                                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                              </Link>
                            ) : (
                              <span className="font-semibold text-navy-800">
                                {mr.job_number}
                                {mr.job_title ? ` — ${mr.job_title}` : ""}
                              </span>
                            )}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isStandalone && canManageDeptMr && mr.status === "menunggu_acc" && (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => handleDeptMrStep(mr.id, "approve")}
                            className={ACTION_BUTTON}
                          >
                            {busyId === mr.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                            ) : (
                              <CheckCircle2 className="h-4 w-4" aria-hidden />
                            )}
                            Tandai Sudah di-ACC
                          </button>
                        )}
                        {isStandalone && canManageDeptMr && mr.status === "acc" && (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => handleDeptMrStep(mr.id, "arrived")}
                            className={ACTION_BUTTON}
                          >
                            {busyId === mr.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                            ) : (
                              <PackageCheck className="h-4 w-4" aria-hidden />
                            )}
                            Tandai Barang Datang
                          </button>
                        )}
                        {!isStandalone && canViewJobDetail && mr.job_id && (
                          <Link href={`/engineering/${mr.job_id}`} className={PRINT_LINK}>
                            Lihat WO/RAB
                          </Link>
                        )}
                        <Link href={printHref} target="_blank" className={PRINT_LINK}>
                          <Printer className="h-4 w-4" aria-hidden />
                          Cetak A4
                        </Link>
                      </div>
                    </div>

                    <div className="mt-3 border-t border-cream-200 pt-2.5">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded((prev) => ({ ...prev, [mr.id]: !prev[mr.id] }))}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
                      >
                        {isOpen ? <ChevronUp className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
                        {isOpen ? `Tutup rincian (${mr.lines.length} barang)` : `Lihat rincian (${mr.lines.length} barang)`}
                      </button>

                      {isOpen && (
                        <div className="mt-2 overflow-x-auto rounded-xl border border-cream-200 bg-cream-50/60">
                          {mr.lines.length === 0 ? (
                            <p className="px-3 py-2 text-sm text-navy-500">Tidak ada rincian barang.</p>
                          ) : (
                            <table className="w-full min-w-[420px] text-left text-sm">
                              <thead className="bg-cream-100 text-xs font-semibold text-navy-600">
                                <tr>
                                  <th className="w-10 px-3 py-2 text-center">No</th>
                                  <th className="px-3 py-2">Nama barang</th>
                                  <th className="px-3 py-2">No. Art</th>
                                  <th className="px-3 py-2 text-right">Jumlah</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-cream-200 bg-white">
                                {mr.lines.map((l) => (
                                  <tr key={l.id || l.line_no} className="text-navy-800">
                                    <td className="px-3 py-2 text-center tabular-nums text-navy-500">{l.line_no}</td>
                                    <td className="px-3 py-2 font-medium text-navy-900">{l.description}</td>
                                    <td className="px-3 py-2 tabular-nums text-navy-600">{l.art_no ?? "-"}</td>
                                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-navy-900">
                                      {l.quantity.toLocaleString("id-ID")} {l.unit}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
