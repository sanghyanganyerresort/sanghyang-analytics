"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, ChefHat, ClipboardList, RefreshCw, Search, Utensils, X } from "lucide-react";
import {
  getVhpInventoryAuditAlertsAction,
  getVhpPosDailyAuditAction,
  getVhpPosDailyConsumptionAction,
  recalculateVhpPosAuditAction,
} from "@/lib/actions/vhp-inventory";
import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import { isValidIsoDate, storeDisplayName } from "@/lib/sheets/hk-web-input";
import type {
  VhpInventoryAuditAlertRow,
  VhpPosDailyAuditRow,
  VhpPosDailyConsumptionRow,
} from "@/lib/sheets/vhp-master-queries";
import type { PosMenuConsumptionPart } from "@/lib/vhp-cloud/recipe-cogs";

type RangePreset = "today" | "7d" | "month" | "custom";
type ActiveTable = "missing_recipe" | "consumption";

function shiftIsoDays(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function monthStartIso(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function fmtQty(n: number): string {
  return n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

export function formatMenuBreakdownSummary(parts: readonly PosMenuConsumptionPart[]): {
  shortText: string;
  fullText: string;
} {
  if (!parts || parts.length === 0) {
    return { shortText: "-", fullText: "" };
  }
  const ordered = [...parts].sort((a, b) => b.cogs - a.cogs || b.qtySold - a.qtySold);
  const formatPart = (p: PosMenuConsumptionPart) => `${p.itemName} (${fmtQty(p.qtySold)}x)`;
  const fullText = ordered.map(formatPart).join(", ");
  if (ordered.length <= 2) {
    return { shortText: fullText, fullText };
  }
  const head = ordered.slice(0, 2).map(formatPart).join(", ");
  return {
    shortText: `${head} +${ordered.length - 2} menu lain`,
    fullText,
  };
}

export function consumptionStatusMeta(status: VhpPosDailyConsumptionRow["posted_status"]): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case "posted":
      return { label: "Sudah Potong OUT", badgeClass: "bg-emerald-100 text-emerald-900" };
    case "skipped_month_readonly":
      return { label: "Bulan Terkunci", badgeClass: "bg-amber-100 text-amber-900" };
    case "skipped_store_unmapped":
      return { label: "Gudang Belum Dipetakan", badgeClass: "bg-rose-100 text-rose-900" };
    default:
      return { label: "Pratinjau", badgeClass: "bg-slate-200 text-slate-800" };
  }
}

/** Tab OUT Kasir & COGS: ringkasan penjualan kasir, modal bahan, daftar menu tanpa resep, dan perkiraan OUT bahan VHP. */
export function OutCogsSection({
  todayIso,
  canEdit = false,
  readOnly = false,
}: {
  todayIso: string;
  canEdit?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [preset, setPreset] = useState<RangePreset>("month");
  const [customDate, setCustomDate] = useState<string>(todayIso);
  const [outletFilter, setOutletFilter] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [activeTable, setActiveTable] = useState<ActiveTable>("missing_recipe");
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [schemaReady, setSchemaReady] = useState<boolean>(true);
  const [auditRows, setAuditRows] = useState<VhpPosDailyAuditRow[]>([]);
  const [consumptionRows, setConsumptionRows] = useState<VhpPosDailyConsumptionRow[]>([]);
  const [obsoleteAlerts, setObsoleteAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [showObsoleteList, setShowObsoleteList] = useState<boolean>(false);
  const [loadedOnce, setLoadedOnce] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [recalcPending, setRecalcPending] = useState<boolean>(false);

  const allowRecalculate = canEdit && !readOnly;

  const { dateFrom, dateTo } = useMemo(() => {
    if (preset === "today") return { dateFrom: todayIso, dateTo: todayIso };
    if (preset === "7d") return { dateFrom: shiftIsoDays(todayIso, -6), dateTo: todayIso };
    if (preset === "custom") {
      const target = isValidIsoDate(customDate) && customDate <= todayIso ? customDate : todayIso;
      return { dateFrom: target, dateTo: target };
    }
    return { dateFrom: monthStartIso(todayIso), dateTo: todayIso };
  }, [preset, customDate, todayIso]);

  useEffect(() => {
    let active = true;
    startTransition(async () => {
      try {
        const auditMonth = monthStartIso(dateTo);
        const [auditRes, consRes, obsoleteRes] = await Promise.all([
          getVhpPosDailyAuditAction({ dateFrom, dateTo }),
          getVhpPosDailyConsumptionAction({ dateFrom, dateTo }),
          getVhpInventoryAuditAlertsAction({ periodMonth: auditMonth, category: "obsolete_recipe_ingredient" }).catch(
            () => ({ ok: false as const, error: "" }),
          ),
        ]);
        if (!active) return;
        if (!auditRes.ok) {
          setError(auditRes.error);
          setAuditRows([]);
          setConsumptionRows([]);
          setObsoleteAlerts([]);
          setLoadedOnce(true);
          return;
        }
        if (!consRes.ok) {
          setError(consRes.error);
          setAuditRows([]);
          setConsumptionRows([]);
          setObsoleteAlerts([]);
          setLoadedOnce(true);
          return;
        }
        setError(null);
        setSchemaReady(auditRes.data.schemaReady && consRes.data.schemaReady);
        setAuditRows(auditRes.data.rows);
        setConsumptionRows(consRes.data.rows);
        setObsoleteAlerts(obsoleteRes.ok && obsoleteRes.data.schemaReady ? obsoleteRes.data.alerts : []);
        setLoadedOnce(true);
      } catch {
        if (!active) return;
        setError("Gagal memuat data OUT Kasir & COGS. Coba muat ulang halaman.");
        setAuditRows([]);
        setConsumptionRows([]);
        setObsoleteAlerts([]);
        setLoadedOnce(true);
      }
    });
    return () => {
      active = false;
    };
  }, [dateFrom, dateTo, reloadTick]);

  const outletOptions = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of auditRows) {
      if (!map.has(r.dept_no)) map.set(r.dept_no, r.outlet_name);
    }
    for (const c of consumptionRows) {
      if (!map.has(c.dept_no)) map.set(c.dept_no, c.outlet_name);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a - b)
      .map(([deptNo, outletName]) => ({ deptNo, outletName }));
  }, [auditRows, consumptionRows]);

  const effectiveOutletFilter =
    outletFilter && outletOptions.some((o) => String(o.deptNo) === outletFilter) ? outletFilter : "";
  const selectedDeptNo = effectiveOutletFilter ? Number(effectiveOutletFilter) : null;

  const outletAuditRows = useMemo(() => {
    if (selectedDeptNo === null || !Number.isFinite(selectedDeptNo)) return auditRows;
    return auditRows.filter((r) => r.dept_no === selectedDeptNo);
  }, [auditRows, selectedDeptNo]);

  const outletConsumptionRows = useMemo(() => {
    if (selectedDeptNo === null || !Number.isFinite(selectedDeptNo)) return consumptionRows;
    return consumptionRows.filter((c) => c.dept_no === selectedDeptNo);
  }, [consumptionRows, selectedDeptNo]);

  const summary = useMemo(() => {
    let totalSales = 0;
    let totalCogs = 0;
    let missingRecipeCount = 0;
    let openItemCount = 0;

    for (const r of outletAuditRows) {
      totalSales += Number(r.sales_amount ?? 0);
      if (r.total_cogs !== null && r.total_cogs !== undefined) {
        totalCogs += Number(r.total_cogs);
      }
      if (r.cost_status === "missing_recipe") {
        missingRecipeCount += 1;
      } else if (r.cost_status === "open_item_no_recipe") {
        openItemCount += 1;
      }
    }

    const cogsPct = totalSales > 0 ? (totalCogs / totalSales) * 100 : null;
    return {
      hasAuditData: outletAuditRows.length > 0,
      totalSales,
      totalCogs,
      cogsPct,
      missingRecipeCount,
      openItemCount,
    };
  }, [outletAuditRows]);

  const hasAutoPostedOut = useMemo(
    () => consumptionRows.some((c) => c.posted_status === "posted"),
    [consumptionRows],
  );

  const queryTerms = useMemo(
    () =>
      search
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [search],
  );

  const filteredMissingRows = useMemo(() => {
    const missingOnly = outletAuditRows.filter((r) => r.cost_status === "missing_recipe");
    if (queryTerms.length === 0) return missingOnly;
    return missingOnly.filter((r) => {
      const hay = `${r.item_name} ${r.art_no} ${r.outlet_name} ${r.subgroup_name ?? ""}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [outletAuditRows, queryTerms]);

  const filteredConsumptionRows = useMemo(() => {
    if (queryTerms.length === 0) return outletConsumptionRows;
    return outletConsumptionRows.filter((c) => {
      const menusText = c.menu_breakdown.map((m) => m.itemName).join(" ");
      const hay =
        `${c.item_code} ${c.item_name} ${storeDisplayName(c.target_store)} ${c.outlet_name} ${menusText}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [outletConsumptionRows, queryTerms]);

  function handleRecalculate() {
    if (!allowRecalculate || recalcPending) return;
    setFeedback(null);
    setRecalcPending(true);
    startTransition(async () => {
      try {
        const res = await recalculateVhpPosAuditAction({ dateFrom, dateTo });
        if (res.ok) {
          setFeedback({ ok: res.message });
          setReloadTick((t) => t + 1);
          router.refresh();
        } else {
          setFeedback({ error: res.error });
        }
      } catch {
        setFeedback({ error: "Gagal menjalankan Hitung Ulang. Periksa koneksi lalu coba lagi." });
      } finally {
        setRecalcPending(false);
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-800 text-white">
              <Utensils className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">OUT Kasir &amp; COGS</h2>
              <p className="text-sm text-slate-600">
                {`Ringkasan penjualan kasir, modal bahan, daftar menu tanpa resep, dan perkiraan bahan keluar dari VHP (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center rounded-full px-3.5 py-1.5 text-xs font-bold ${
              hasAutoPostedOut
                ? "border border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border border-blue-200 bg-blue-50 text-blue-900"
            }`}
          >
            {hasAutoPostedOut ? "Potong OUT Otomatis Aktif" : "Mode Pratinjau · Selaras Alur VHP"}
          </span>
        </div>

        {/* Saringan waktu, outlet, pencarian, & Hitung Ulang */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "today", label: "Hari Ini" },
                { id: "7d", label: "7 Hari" },
                { id: "month", label: "Bulan Ini" },
                { id: "custom", label: "Pilih Tanggal" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setPreset(opt.id);
                  setFeedback(null);
                }}
                aria-pressed={preset === opt.id}
                className={`rounded-lg px-3.5 py-2 text-sm font-bold transition ${
                  preset === opt.id ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {preset === "custom" && (
            <input
              type="date"
              value={customDate}
              max={todayIso}
              onChange={(e) => {
                if (e.target.value) {
                  setCustomDate(e.target.value);
                  setFeedback(null);
                }
              }}
              aria-label="Pilih tanggal OUT kasir"
              className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          )}

          <select
            value={effectiveOutletFilter}
            onChange={(e) => setOutletFilter(e.target.value)}
            aria-label="Saring outlet"
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none"
          >
            <option value="">Semua Outlet</option>
            {outletOptions.map((o) => (
              <option key={o.deptNo} value={String(o.deptNo)}>
                {o.outletName}
              </option>
            ))}
          </select>

          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari menu, kode, atau bahan..."
              aria-label="Cari menu, kode, atau bahan"
              className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>

          {allowRecalculate && (
            <button
              type="button"
              disabled={pending || recalcPending}
              onClick={handleRecalculate}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-navy-800 px-4 py-2 text-sm font-bold text-white transition hover:bg-navy-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${recalcPending ? "animate-spin" : ""}`} aria-hidden="true" />
              {recalcPending ? "Menghitung Ulang..." : "Hitung Ulang"}
            </button>
          )}
        </div>

        {/* 3 kartu ringkas */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">Penjualan Kasir</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
              {summary.hasAuditData ? formatRp(summary.totalSales) : "Belum ada data"}
            </p>
          </div>

          <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-blue-800">Modal Bahan (COGS)</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-blue-950">
              {summary.hasAuditData ? formatRp(summary.totalCogs) : "Belum ada data"}
            </p>
            {summary.hasAuditData && summary.cogsPct !== null && (
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-blue-800">
                {`${summary.cogsPct.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% Modal`}
              </p>
            )}
          </div>

          <div
            className={`rounded-xl border px-4 py-3 ${
              summary.missingRecipeCount > 0
                ? "border-amber-300 bg-amber-50/80"
                : "border-slate-200 bg-slate-50"
            }`}
          >
            <p
              className={`text-xs font-bold uppercase tracking-wide ${
                summary.missingRecipeCount > 0 ? "text-amber-900" : "text-slate-600"
              }`}
            >
              Menu Belum Punya Resep
            </p>
            <p
              className={`mt-1 text-2xl font-extrabold tabular-nums ${
                summary.missingRecipeCount > 0 ? "text-amber-950" : "text-slate-900"
              }`}
            >
              {summary.hasAuditData ? summary.missingRecipeCount.toLocaleString("id-ID") : "Belum ada data"}
            </p>
            {summary.openItemCount > 0 && (
              <p className="mt-0.5 text-xs font-medium text-slate-600">
                {`${summary.openItemCount.toLocaleString("id-ID")} menu input bebas (open item, di luar hitungan ini)`}
              </p>
            )}
          </div>
        </div>
      </div>

      {feedback?.ok && (
        <div
          role="status"
          className="flex items-center justify-between gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-900"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {feedback.ok}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {feedback?.error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-950"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            {feedback.error}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {obsoleteAlerts.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/80 p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <h3 className="text-base font-bold text-amber-950">
                  {`Bahan Resep Pakai Kode Lama / Stok 0 di VHP (${obsoleteAlerts.length} bahan)`}
                </h3>
                <p className="mt-0.5 text-sm text-amber-900">
                  Bahan berikut terpakai oleh resep menu terjual bulan ini, tetapi stoknya 0 di seluruh gudang VHP. Periksa dan perbarui kode bahan di resep VHP agar pemotongan stok tepat sasaran.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowObsoleteList((v) => !v)}
              className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
            >
              {showObsoleteList ? "Sembunyikan Daftar" : "Lihat Daftar Bahan"}
            </button>
          </div>
          {showObsoleteList && (
            <div className="mt-3 overflow-x-auto rounded-xl border border-amber-200 bg-white">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead className="border-b border-amber-200 bg-amber-50/60">
                  <tr className="divide-x divide-amber-100">
                    <th className="w-28 px-3 py-2 font-bold text-slate-800">Article No</th>
                    <th className="px-3 py-2 font-bold text-slate-800">Nama Bahan di Resep</th>
                    <th className="w-48 px-3 py-2 font-bold text-slate-800">Outlet Terkait</th>
                    <th className="w-36 px-3 py-2 text-right font-bold text-slate-800">Perkiraan Terpakai</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {obsoleteAlerts.map((a) => {
                    const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]) : [];
                    const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
                    return (
                      <tr key={a.id} className="divide-x divide-slate-100">
                        <td className="whitespace-nowrap px-3 py-2 font-bold tabular-nums text-slate-900">
                          {a.item_code ?? "-"}
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-900">{a.item_name ?? "-"}</td>
                        <td className="px-3 py-2 text-xs text-slate-700">
                          {outlets.length > 0 ? outlets.join(", ") : "-"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums text-amber-900">
                          {a.sheet_qty !== null ? `${fmtQty(a.sheet_qty)}${unit ? ` ${unit}` : ""}` : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Pemilih 2 tabel */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setActiveTable("missing_recipe")}
            aria-pressed={activeTable === "missing_recipe"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeTable === "missing_recipe" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ChefHat className="h-4 w-4" aria-hidden="true" />
            {`Menu Belum Punya Resep (${filteredMissingRows.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveTable("consumption")}
            aria-pressed={activeTable === "consumption"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeTable === "consumption" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-4 w-4" aria-hidden="true" />
            {`Pemakaian Bahan dari Kasir (${filteredConsumptionRows.length})`}
          </button>
        </div>
        {pending && <span className="text-xs font-semibold text-slate-500">Memuat data...</span>}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-800">
          {error}
        </div>
      )}

      {!schemaReady ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950">
          Tabel audit penjualan kasir dan resep VHP belum terpasang di database.
        </div>
      ) : !loadedOnce && pending ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
          Memuat data OUT Kasir &amp; COGS...
        </div>
      ) : activeTable === "missing_recipe" ? (
        <div className="space-y-3">
          {filteredMissingRows.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
              {!summary.hasAuditData
                ? "Belum ada data penjualan kasir dari VHP pada rentang tanggal ini."
                : "Semua menu terjual pada rentang tanggal dan saringan ini sudah memiliki resep."}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead className="border-b-2 border-slate-200 bg-slate-100">
                    <tr className="divide-x divide-slate-200">
                      <th className="w-32 px-3 py-3 text-sm font-bold text-slate-800">Tanggal</th>
                      <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Outlet</th>
                      <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Menu</th>
                      <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Porsi Terjual</th>
                      <th className="w-40 px-3 py-3 text-right text-sm font-bold text-slate-800">Nilai Penjualan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredMissingRows.map((r, idx) => (
                      <tr
                        key={`${r.sale_date}-${r.dept_no}-${r.art_no}`}
                        className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                      >
                        <td className="whitespace-nowrap px-3 py-2.5 text-sm font-medium text-slate-700">
                          {formatDateID(r.sale_date)}
                        </td>
                        <td className="px-3 py-2.5 text-sm font-semibold text-slate-800">{r.outlet_name}</td>
                        <td className="px-3 py-2.5 text-sm">
                          <span className="font-semibold text-slate-900">{r.item_name}</span>
                          <span className="ml-2 text-xs tabular-nums text-slate-500">{`#${r.art_no}`}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-amber-900">
                          {fmtQty(r.qty_sold)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-semibold tabular-nums text-slate-900">
                          {formatRp(r.sales_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {summary.openItemCount > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-medium text-slate-600">
              {`Info: terdapat ${summary.openItemCount.toLocaleString("id-ID")} baris menu input bebas (open item) pada periode ini. Menu input bebas memang tidak memiliki resep tetap sehingga tidak masuk daftar kurang resep.`}
            </div>
          )}
        </div>
      ) : filteredConsumptionRows.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          Belum ada perkiraan pemakaian bahan dari kasir pada rentang tanggal dan saringan ini.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] border-collapse text-left">
              <thead className="border-b-2 border-slate-200 bg-slate-100">
                <tr className="divide-x divide-slate-200">
                  <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Tanggal</th>
                  <th className="w-40 px-3 py-3 text-sm font-bold text-slate-800">Departemen Tujuan</th>
                  <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                  <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Barang</th>
                  <th className="w-36 px-3 py-3 text-right text-sm font-bold text-slate-800">Perkiraan Keluar</th>
                  <th className="w-36 px-3 py-3 text-right text-sm font-bold text-slate-800">Modal Bahan</th>
                  <th className="w-60 px-3 py-3 text-sm font-bold text-slate-800">Dari Menu Apa</th>
                  <th className="w-36 px-3 py-3 text-center text-sm font-bold text-slate-800">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredConsumptionRows.map((c, idx) => {
                  const breakdown = formatMenuBreakdownSummary(c.menu_breakdown);
                  const status = consumptionStatusMeta(c.posted_status);
                  return (
                    <tr
                      key={c.id}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-medium text-slate-700">
                        {formatDateID(c.sale_date)}
                      </td>
                      <td className="px-3 py-2.5 text-sm">
                        <span className="font-semibold text-slate-900">{storeDisplayName(c.target_store)}</span>
                        <span className="block text-xs text-slate-500">{c.outlet_name}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                        {c.item_code}
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{c.item_name}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-rose-800">
                        {`${fmtQty(c.qty_consumed)}${c.unit ? ` ${c.unit}` : ""}`}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-semibold tabular-nums text-slate-900">
                        {formatRp(c.total_cogs)}
                      </td>
                      <td title={breakdown.fullText} className="px-3 py-2.5 text-xs text-slate-700">
                        {breakdown.shortText}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-center">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${status.badgeClass}`}>
                          {status.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
