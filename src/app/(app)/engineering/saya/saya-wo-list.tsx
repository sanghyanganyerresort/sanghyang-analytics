"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { formatDisplayUsername } from "@/lib/auth/capabilities";
import {
  DEPARTMENTS,
  departmentLabel,
  isOverdue,
  requesterDueText,
  requesterStatusLabel,
  stepPosition,
} from "@/lib/engineering/model";
import type { EngJob } from "@/lib/engineering/queries";
import { formatDateTimeWIB } from "@/lib/format-date";
import { cn } from "@/lib/utils";
import { UrgentTag } from "../parts";

type WoFilterView = "semua" | "aktif" | "urgent" | "terlambat" | "selesai";

export function SayaWoList({
  jobs,
  today,
  showCreatorColumn,
  savedId,
  emptyText,
  ariaLabel,
}: {
  jobs: EngJob[];
  today: string;
  showCreatorColumn: boolean;
  savedId: string | null;
  emptyText: string;
  ariaLabel: string;
}) {
  const [view, setView] = useState<WoFilterView>("semua");
  const [dept, setDept] = useState("");
  const [query, setQuery] = useState("");

  const baseFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((j) => {
      if (dept && j.department !== dept) return false;
      if (q) {
        const haystacks = [
          j.number,
          j.title,
          j.location,
          j.department_other ?? "",
          departmentLabel(j.department, j.department_other),
          j.created_by,
          formatDisplayUsername(j.created_by),
          j.requested_by ?? "",
        ];
        if (!haystacks.some((h) => h.toLowerCase().includes(q))) return false;
      }
      return true;
    });
  }, [jobs, dept, query]);

  const counts = useMemo(
    () => ({
      semua: baseFiltered.length,
      aktif: baseFiltered.filter((j) => j.status !== "selesai").length,
      urgent: baseFiltered.filter((j) => j.classification === "urgent" && j.status !== "selesai").length,
      terlambat: baseFiltered.filter((j) => isOverdue(j, today)).length,
      selesai: baseFiltered.filter((j) => j.status === "selesai").length,
    }),
    [baseFiltered, today],
  );

  const visible = useMemo(() => {
    switch (view) {
      case "aktif":
        return baseFiltered.filter((j) => j.status !== "selesai");
      case "urgent":
        return baseFiltered.filter((j) => j.classification === "urgent" && j.status !== "selesai");
      case "terlambat":
        return baseFiltered.filter((j) => isOverdue(j, today));
      case "selesai":
        return baseFiltered.filter((j) => j.status === "selesai");
      default:
        return baseFiltered;
    }
  }, [baseFiltered, view, today]);

  const hasFilter = view !== "semua" || dept !== "" || query.trim() !== "";
  const resetFilters = () => {
    setView("semua");
    setDept("");
    setQuery("");
  };

  const chips: Array<{ id: WoFilterView; label: string; count: number; tone?: "red" }> = [
    { id: "semua", label: "Semua", count: counts.semua },
    { id: "aktif", label: "Aktif", count: counts.aktif },
    { id: "urgent", label: "Urgent", count: counts.urgent, tone: "red" },
    { id: "terlambat", label: "Terlambat", count: counts.terlambat, tone: "red" },
    { id: "selesai", label: "Selesai", count: counts.selesai },
  ];

  return (
    <section className="skeuo-card p-4 md:p-5" aria-label={ariaLabel}>
      {jobs.length === 0 ? (
        <p className="text-base text-navy-600">{emptyText}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Saring daftar WO">
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={view === c.id}
                onClick={() => setView(c.id)}
                className={cn(
                  "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors",
                  view === c.id
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                {c.label}
                <span
                  className={cn(
                    "min-w-6 rounded-full px-1.5 text-center text-xs tabular-nums",
                    view === c.id
                      ? "bg-white/20 text-white"
                      : c.tone === "red" && c.count > 0
                        ? "bg-ember-50 text-ember-700"
                        : "bg-cream-200 text-navy-600",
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
              <span className="sr-only">Cari nomor WO, lokasi, judul, atau pembuat</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari nomor WO, lokasi, masalah, atau pembuat"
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
              <p className="text-base text-navy-600">Tidak ada Work Order yang cocok dengan saringan ini.</p>
              {hasFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-700 hover:bg-cream-50"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  Tampilkan semua WO
                </button>
              )}
            </div>
          ) : (
            <div className="mt-5">
              {/* Ponsel: satu kartu per WO, seluruh kartu bisa disentuh untuk membuka detailnya. */}
              <ul data-wo-cards className="space-y-3 sm:hidden">
                {visible.map((j) => {
                  const pos = stepPosition(j.kind, j.status);
                  const late = isOverdue(j, today);
                  const dueLabel = requesterDueText(j, today);
                  return (
                    <li key={j.id}>
                      <Link
                        href={`/engineering/${j.id}`}
                        className={cn(
                          "block rounded-xl border border-cream-200 bg-white p-4 hover:bg-cream-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300",
                          j.id === savedId && "border-emerald-300 bg-emerald-50/60",
                        )}
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold tabular-nums text-navy-600">{j.number}</span>
                          {j.classification === "urgent" && <UrgentTag />}
                        </span>
                        <span className="mt-1 block text-base font-semibold text-navy-900">{j.title}</span>
                        <span className="block text-sm text-navy-500">
                          {departmentLabel(j.department, j.department_other)} · {j.location}
                        </span>
                        {showCreatorColumn && (
                          <span className="block text-sm text-navy-600">Dibuat oleh {formatDisplayUsername(j.created_by)}</span>
                        )}
                        <span className="mt-2 block text-sm font-semibold text-navy-800">{`Langkah ${pos.index} dari ${pos.total} · ${requesterStatusLabel(j.kind, j.status)}`}</span>
                        <span className="mt-1 block text-sm text-navy-600">Masuk {formatDateTimeWIB(j.created_at)}</span>
                        <span className={cn("block text-sm", late ? "font-bold text-ember-700" : "text-navy-600")}>
                          {j.status === "selesai" ? dueLabel : `Batas selesai ${dueLabel}`}
                        </span>
                        <span className="block text-sm text-navy-600">
                          Tgl Terima {j.received_at ? formatDateTimeWIB(j.received_at) : "Belum diterima"}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <div data-wo-table className="hidden overflow-x-auto sm:block">
                <table className="w-full min-w-[880px] text-left text-sm">
                  <thead className="bg-cream-100 text-xs font-semibold text-navy-600">
                    <tr>
                      <th className="px-3 py-2">No. WO</th>
                      <th className="px-3 py-2">Masuk</th>
                      <th className="px-3 py-2">Departemen</th>
                      {showCreatorColumn && <th className="px-3 py-2">Pembuat</th>}
                      <th className="px-3 py-2">Masalah</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Batas selesai</th>
                      <th className="px-3 py-2">Tgl Terima</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cream-200">
                    {visible.map((j) => {
                      const pos = stepPosition(j.kind, j.status);
                      const late = isOverdue(j, today);
                      return (
                        <tr key={j.id} className={cn("align-top text-navy-800", j.id === savedId && "bg-emerald-50/60")}>
                          <td className="whitespace-nowrap px-3 py-2.5 font-semibold tabular-nums text-navy-900">
                            <Link
                              href={`/engineering/${j.id}`}
                              className="underline underline-offset-4 hover:text-navy-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
                            >
                              {j.number}
                            </Link>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">{formatDateTimeWIB(j.created_at)}</td>
                          <td className="px-3 py-2.5">{departmentLabel(j.department, j.department_other)}</td>
                          {showCreatorColumn && (
                            <td className="whitespace-nowrap px-3 py-2.5 text-navy-700">{formatDisplayUsername(j.created_by)}</td>
                          )}
                          <td className="px-3 py-2.5">
                            {j.classification === "urgent" && (
                              <span className="mr-1.5">
                                <UrgentTag />
                              </span>
                            )}
                            <Link
                              href={`/engineering/${j.id}`}
                              className="font-semibold text-navy-900 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
                            >
                              {j.title}
                            </Link>
                            <span className="block text-xs text-navy-500">{j.location}</span>
                          </td>
                          <td className="px-3 py-2.5">{`Langkah ${pos.index} dari ${pos.total} · ${requesterStatusLabel(j.kind, j.status)}`}</td>
                          <td className={cn("whitespace-nowrap px-3 py-2.5", late && "font-bold text-ember-700")}>
                            {requesterDueText(j, today)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            {j.received_at ? formatDateTimeWIB(j.received_at) : "Belum diterima"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
