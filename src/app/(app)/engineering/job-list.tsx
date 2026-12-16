"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import {
  DEPARTMENTS,
  departmentLabel,
  dueText,
  formatTanggal,
  isCompletedInMonthWib,
  isoDateWib,
  isOverdue,
  scheduleBucket,
  SCHEDULE_LABEL,
  statusLabel,
  stepPosition,
  type ScheduleBucket,
} from "@/lib/engineering/model";
import type { EngJob } from "@/lib/engineering/queries";
import { formatDateTimeWIB } from "@/lib/format-date";
import { cn } from "@/lib/utils";
import { KindTag, MiniProgress, UrgentTag } from "./parts";

type View = "berjalan" | "urgent" | "belum_diterima" | "menunggu_acc_mr" | "terlambat" | "selesai" | "semua";

const BUCKET_ORDER: ScheduleBucket[] = ["terlambat", "hari_ini", "besok", "minggu_ini", "menunggu_mr", "nanti", "tanpa_batas", "selesai"];

/** Judul kelompok di daftar: menyebut "Batas" agar tidak terbaca sebagai tanggal masuk, dan memakai kata tahap MR yang sama. */
export const BUCKET_TITLE: Record<ScheduleBucket, string> = {
  ...SCHEDULE_LABEL,
  hari_ini: "Batas hari ini",
  besok: "Batas besok",
  menunggu_mr: "Menunggu ACC MR atau barang",
};

export function JobList({ jobs, today }: { jobs: EngJob[]; today: string }) {
  const [view, setView] = useState<View>("berjalan");
  const [kind, setKind] = useState<"semua" | "wo" | "rab">("semua");
  const [dept, setDept] = useState("");
  const [query, setQuery] = useState("");

  const monthPrefix = today.slice(0, 7);

  const baseFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((j) => {
      if (kind !== "semua" && j.kind !== kind) return false;
      if (dept && j.department !== dept) return false;
      if (
        q &&
        ![j.number, j.title, j.location, j.department_other ?? "", j.details ?? "", j.requested_by ?? ""].some((t) =>
          t.toLowerCase().includes(q),
        )
      ) {
        return false;
      }
      return true;
    });
  }, [jobs, kind, dept, query]);

  const counts = useMemo(
    () => ({
      berjalan: baseFiltered.filter((j) => j.status !== "selesai").length,
      urgent: baseFiltered.filter((j) => j.classification === "urgent" && j.status !== "selesai").length,
      belum_diterima: baseFiltered.filter((j) => j.kind === "wo" && j.status === "masuk").length,
      menunggu_acc_mr: baseFiltered.filter((j) => j.status === "menunggu_acc_mr").length,
      terlambat: baseFiltered.filter((j) => isOverdue(j, today)).length,
      selesai: baseFiltered.filter((j) => isCompletedInMonthWib(j, monthPrefix)).length,
      semua: baseFiltered.length,
    }),
    [baseFiltered, today, monthPrefix],
  );

  const visible = useMemo(() => {
    return baseFiltered.filter((j) => {
      if (view === "berjalan" && j.status === "selesai") return false;
      if (view === "urgent" && (j.classification !== "urgent" || j.status === "selesai")) return false;
      if (view === "belum_diterima" && !(j.kind === "wo" && j.status === "masuk")) return false;
      if (view === "menunggu_acc_mr" && j.status !== "menunggu_acc_mr") return false;
      if (view === "terlambat" && !isOverdue(j, today)) return false;
      if (view === "selesai" && !isCompletedInMonthWib(j, monthPrefix)) return false;
      return true;
    });
  }, [baseFiltered, view, today, monthPrefix]);

  const groups = useMemo(() => {
    const map = new Map<ScheduleBucket, EngJob[]>();
    for (const j of visible) {
      const b = scheduleBucket(j, today);
      map.set(b, [...(map.get(b) ?? []), j]);
    }
    for (const [bucket, list] of map.entries()) {
      if (bucket === "selesai") {
        list.sort(
          (a, b) =>
            (b.bapp_completed_date ?? isoDateWib(b.completed_at) ?? "").localeCompare(a.bapp_completed_date ?? isoDateWib(a.completed_at) ?? "") ||
            (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at),
        );
      } else {
        list.sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || b.created_at.localeCompare(a.created_at));
      }
    }
    return BUCKET_ORDER.filter((b) => map.has(b)).map((b) => ({ bucket: b, jobs: map.get(b)! }));
  }, [visible, today]);

  const hasFilter = view !== "berjalan" || kind !== "semua" || dept !== "" || query.trim() !== "";
  const resetFilters = () => {
    setView("berjalan");
    setKind("semua");
    setDept("");
    setQuery("");
  };

  const tabs: { id: View; label: string; count: number; tone?: "red" }[] = [
    { id: "berjalan", label: "Berjalan", count: counts.berjalan },
    { id: "urgent", label: "Urgent", count: counts.urgent, tone: "red" },
    { id: "belum_diterima", label: "Belum diterima", count: counts.belum_diterima },
    { id: "menunggu_acc_mr", label: "Menunggu ACC MR", count: counts.menunggu_acc_mr },
    { id: "terlambat", label: "Terlambat", count: counts.terlambat, tone: "red" },
    { id: "selesai", label: "Selesai bulan ini", count: counts.selesai },
    { id: "semua", label: "Semua", count: counts.semua },
  ];

  return (
    <section className="skeuo-card p-4 md:p-5">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Saring pekerjaan">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={view === t.id}
            onClick={() => setView(t.id)}
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors",
              view === t.id ? "border-navy-900 bg-navy-900 text-white" : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
            )}
          >
            {t.label}
            <span
              className={cn(
                "min-w-6 rounded-full px-1.5 text-center text-xs tabular-nums",
                view === t.id ? "bg-white/20" : t.tone === "red" && t.count > 0 ? "bg-ember-50 text-ember-700" : "bg-cream-200 text-navy-600",
              )}
            >
              {t.count}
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

      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Cari nomor, masalah, atau lokasi</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari nomor, masalah, atau lokasi"
            className="min-h-11 w-full rounded-xl border border-cream-300 bg-white pl-9 pr-3 text-base outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100"
          />
        </label>
        <label className="block">
          <span className="sr-only">Jenis dokumen</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
            className="min-h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-base outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100"
          >
            <option value="semua">WO dan RAB</option>
            <option value="wo">WO saja</option>
            <option value="rab">RAB saja</option>
          </select>
        </label>
        <label className="block">
          <span className="sr-only">Departemen</span>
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

      {groups.length === 0 ? (
        <div className="mt-6 rounded-xl bg-cream-100 px-4 py-6 text-center">
          <p className="text-base text-navy-600">
            {jobs.length === 0 ? "Belum ada WO atau RAB." : "Tidak ada pekerjaan yang cocok dengan saringan ini."}
          </p>
          {jobs.length > 0 && hasFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-700 hover:bg-cream-50"
            >
              <RotateCcw className="h-4 w-4" aria-hidden />
              Reset saringan
            </button>
          )}
        </div>
      ) : (
        <div className="mt-5 space-y-6">
          {groups.map(({ bucket, jobs: list }) => (
            <div key={bucket}>
              <h2 className={cn("mb-2 text-sm font-bold", bucket === "terlambat" ? "text-ember-700" : "text-navy-600")}>
                {BUCKET_TITLE[bucket]} <span className="font-normal text-navy-400">({list.length})</span>
              </h2>
              <ul className="divide-y divide-cream-200 overflow-hidden rounded-xl border border-cream-200 bg-white">
                {list.map((job) => (
                  <JobRow key={job.id} job={job} today={today} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function JobRow({ job, today }: { job: EngJob; today: string }) {
  const late = isOverdue(job, today);
  const pos = stepPosition(job.kind, job.status);
  return (
    <li>
      <Link
        href={`/engineering/${job.id}`}
        className="grid gap-3 px-4 py-3.5 hover:bg-cream-50 focus-visible:bg-cream-50 focus-visible:outline-none md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_9rem] md:items-center"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <KindTag kind={job.kind} />
            <span className="text-sm font-semibold tabular-nums text-navy-600">{job.number}</span>
            {job.classification === "urgent" && <UrgentTag />}
          </div>
          <p className="mt-1 truncate text-base font-semibold text-navy-900" title={job.title}>
            {job.title}
          </p>
          <p className="truncate text-sm text-navy-500">{job.location}</p>
          <p className="text-sm text-navy-600" data-job-origin>
            {job.department && (
              <>
                Dari <span className="font-semibold text-navy-800">{departmentLabel(job.department, job.department_other)}</span>
                {" · "}
              </>
            )}
            Masuk {formatDateTimeWIB(job.created_at)}
          </p>
        </div>
        <MiniProgress index={pos.index} total={pos.total} label={statusLabel(job.kind, job.status)} late={late} />
        <p className={cn("text-sm md:text-right", late ? "font-bold text-ember-700" : "text-navy-600")}>
          {job.status === "selesai" ? `Selesai ${formatTanggal(job.bapp_completed_date ?? isoDateWib(job.completed_at))}` : dueText(job, today)}
        </p>
      </Link>
    </li>
  );
}
