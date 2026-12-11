"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  ChefHat,
  FileWarning,
  RefreshCw,
  Search,
  Tag,
  X,
} from "lucide-react";
import {
  getVhpInventoryAuditAlertsAction,
  getVhpPosDailyAuditAction,
  getVhpPosDailyConsumptionAction,
  recalculateVhpPosAuditAction,
} from "@/lib/actions/vhp-inventory";
import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import { isValidIsoDate, storeDisplayName } from "@/lib/sheets/hk-web-input";
import { listVhpStockDifferences, type VhpStockDifferenceRow } from "@/lib/sheets/inventory-audit-warnings";
import type {
  VhpInventoryAuditAlertRow,
  VhpPosDailyAuditRow,
  VhpPosDailyConsumptionRow,
} from "@/lib/sheets/vhp-master-queries";
import type { PosMenuConsumptionPart } from "@/lib/vhp-cloud/recipe-cogs";
import { formatMenuBreakdownSummary } from "./out-cogs-section";

type RangePreset = "today" | "7d" | "month" | "custom";
type ActiveSubTab = "missing_cogs" | "temp_codes" | "obsolete_ingredients" | "stock_differences";

export interface MissingCogsMenuEntry {
  dept_no: number;
  outlet_name: string;
  art_no: number;
  item_name: string;
  subgroup_name: string | null;
  qty_sold: number;
  sales_amount: number;
  sale_dates: string[];
  reason: "missing_recipe" | "zero_cost_recipe";
}

export interface MissingCogsDepartmentBucket {
  dept_no: number;
  outlet_name: string;
  menuCount: number;
  totalQty: number;
  totalSales: number;
  menus: MissingCogsMenuEntry[];
}

export interface MissingCogsSummary {
  departments: MissingCogsDepartmentBucket[];
  allMenus: MissingCogsMenuEntry[];
  totalMenuCount: number;
  totalSales: number;
  missingRecipeCount: number;
  zeroCostCount: number;
}

/**
 * Merangkum seluruh menu terjual yang belum memiliki COGS (`missing_recipe` atau `zero_cost_recipe`)
 * lintas semua departemen/outlet sekaligus, tanpa perlu membuka departemen satu per satu.
 */
export function summarizeMissingCogsByDepartment(
  rows: readonly VhpPosDailyAuditRow[],
): MissingCogsSummary {
  const byMenu = new Map<string, MissingCogsMenuEntry>();

  for (const r of rows) {
    if (r.cost_status !== "missing_recipe" && r.cost_status !== "zero_cost_recipe") continue;
    const key = `${r.dept_no}:${r.art_no}`;
    let entry = byMenu.get(key);
    if (!entry) {
      entry = {
        dept_no: r.dept_no,
        outlet_name: r.outlet_name.trim() || `Dept ${r.dept_no}`,
        art_no: r.art_no,
        item_name: r.item_name,
        subgroup_name: r.subgroup_name,
        qty_sold: 0,
        sales_amount: 0,
        sale_dates: [],
        reason: r.cost_status,
      };
      byMenu.set(key, entry);
    } else if (r.cost_status === "missing_recipe") {
      entry.reason = "missing_recipe";
    }
    entry.qty_sold += Number(r.qty_sold ?? 0);
    entry.sales_amount += Number(r.sales_amount ?? 0);
    if (r.sale_date && !entry.sale_dates.includes(r.sale_date)) {
      entry.sale_dates.push(r.sale_date);
    }
  }

  const allMenus = [...byMenu.values()]
    .map((m) => ({
      ...m,
      sale_dates: [...m.sale_dates].sort(),
    }))
    .sort(
      (a, b) =>
        b.sales_amount - a.sales_amount ||
        b.qty_sold - a.qty_sold ||
        a.outlet_name.localeCompare(b.outlet_name, "id") ||
        a.item_name.localeCompare(b.item_name, "id"),
    );

  const byDept = new Map<number, MissingCogsDepartmentBucket>();
  for (const m of allMenus) {
    let dept = byDept.get(m.dept_no);
    if (!dept) {
      dept = {
        dept_no: m.dept_no,
        outlet_name: m.outlet_name,
        menuCount: 0,
        totalQty: 0,
        totalSales: 0,
        menus: [],
      };
      byDept.set(m.dept_no, dept);
    }
    dept.menuCount += 1;
    dept.totalQty += m.qty_sold;
    dept.totalSales += m.sales_amount;
    dept.menus.push(m);
  }

  const departments = [...byDept.values()].sort(
    (a, b) =>
      b.menuCount - a.menuCount ||
      b.totalSales - a.totalSales ||
      a.outlet_name.localeCompare(b.outlet_name, "id"),
  );

  let missingRecipeCount = 0;
  let zeroCostCount = 0;
  let totalSales = 0;
  for (const m of allMenus) {
    totalSales += m.sales_amount;
    if (m.reason === "missing_recipe") missingRecipeCount += 1;
    else zeroCostCount += 1;
  }

  return {
    departments,
    allMenus,
    totalMenuCount: allMenus.length,
    totalSales,
    missingRecipeCount,
    zeroCostCount,
  };
}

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

function formatSaleDates(dates: readonly string[]): { shortText: string; fullText: string } {
  if (dates.length === 0) return { shortText: "-", fullText: "" };
  const formatted = dates.map((d) => formatDateID(d));
  if (dates.length === 1) return { shortText: formatted[0], fullText: formatted[0] };
  return {
    shortText: `${dates.length} hari (${formatted[0]} s.d. ${formatted[formatted.length - 1]})`,
    fullText: formatted.join(", "),
  };
}

function extractAlertMenus(alert: VhpInventoryAuditAlertRow): PosMenuConsumptionPart[] {
  const raw = alert.details?.menus;
  if (!Array.isArray(raw)) return [];
  const out: PosMenuConsumptionPart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.itemName !== "string" || !rec.itemName.trim()) continue;
    out.push({
      artNo: Number(rec.artNo) || 0,
      itemName: rec.itemName.trim(),
      recipeNo: Number(rec.recipeNo) || 0,
      qtySold: Number(rec.qtySold) || 0,
      qtyConsumed: Number(rec.qtyConsumed) || 0,
      cogs: Number(rec.cogs) || 0,
    });
  }
  return out;
}

function mergeDeduplicatedAlerts(
  primary: readonly VhpInventoryAuditAlertRow[],
  secondary: readonly VhpInventoryAuditAlertRow[],
): VhpInventoryAuditAlertRow[] {
  const seen = new Map<string, VhpInventoryAuditAlertRow>();
  for (const row of [...primary, ...secondary]) {
    const key = `${row.category}|${row.store ?? "global"}|${row.item_code ?? row.id}`;
    const prev = seen.get(key);
    if (!prev || row.audit_date > prev.audit_date) {
      seen.set(key, row);
    }
  }
  return [...seen.values()];
}

/**
 * Tab CHECK COGS lintas seluruh departemen:
 * menampilkan langsung departemen mana saja yang menunya belum punya resep / COGS,
 * daftar barang berkode sementara (*W-*), bahan resep kode lama stok 0 di VHP, dan selisih stok dengan VHP.
 * `stockDifferencesOnly` (akun khusus Daily Inventory) hanya memuat dan menampilkan selisih stok dengan VHP.
 */
export function CheckCogsSection({
  todayIso,
  canEdit = false,
  readOnly = false,
  stockDifferencesOnly = false,
}: {
  todayIso: string;
  canEdit?: boolean;
  readOnly?: boolean;
  stockDifferencesOnly?: boolean;
}) {
  const router = useRouter();
  const [preset, setPreset] = useState<RangePreset>("month");
  const [customDate, setCustomDate] = useState<string>(todayIso);
  const [selectedDeptNo, setSelectedDeptNo] = useState<number | null>(null);
  const [search, setSearch] = useState<string>("");
  const [activeSubTab, setActiveSubTab] = useState<ActiveSubTab>(stockDifferencesOnly ? "stock_differences" : "missing_cogs");
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [schemaReady, setSchemaReady] = useState<boolean>(true);
  const [auditRows, setAuditRows] = useState<VhpPosDailyAuditRow[]>([]);
  const [consumptionRows, setConsumptionRows] = useState<VhpPosDailyConsumptionRow[]>([]);
  const [tempCodeAlerts, setTempCodeAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [obsoleteAlerts, setObsoleteAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [stockDifferences, setStockDifferences] = useState<VhpStockDifferenceRow[]>([]);
  const [loadedOnce, setLoadedOnce] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [tempCodesError, setTempCodesError] = useState<string | null>(null);
  const [obsoleteError, setObsoleteError] = useState<string | null>(null);
  const [stockDifferencesError, setStockDifferencesError] = useState<string | null>(null);
  const [partialWarnings, setPartialWarnings] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [recalcPending, setRecalcPending] = useState<boolean>(false);

  const allowRecalculate = canEdit && !readOnly && !stockDifferencesOnly;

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
        if (stockDifferencesOnly) {
          // Akun ini tidak berhak atas audit kasir/COGS: hanya selisih stok gudangnya yang diminta ke server.
          const stockOnlyRes = await getVhpInventoryAuditAlertsAction({ periodMonth: monthStartIso(todayIso) }).catch(() => ({
            ok: false as const,
            error: "Gagal memuat daftar selisih dengan VHP.",
          }));
          if (!active) return;
          setError(null);
          setSchemaReady(stockOnlyRes.ok ? stockOnlyRes.data.schemaReady : true);
          setStockDifferencesError(stockOnlyRes.ok ? null : stockOnlyRes.error.trim() || "Gagal memuat daftar selisih dengan VHP.");
          setStockDifferences(
            stockOnlyRes.ok && stockOnlyRes.data.schemaReady ? listVhpStockDifferences(stockOnlyRes.data.alerts) : [],
          );
          setLoadedOnce(true);
          return;
        }
        const startMonth = monthStartIso(dateFrom);
        const auditMonth = monthStartIso(dateTo);
        const spansTwoMonths = startMonth !== auditMonth;
        const [auditRes, consRes, tempRes, prevTempRes, obsoleteRes, prevObsoleteRes, stockDiffRes] = await Promise.all([
          getVhpPosDailyAuditAction({ dateFrom, dateTo }),
          getVhpPosDailyConsumptionAction({ dateFrom, dateTo }).catch(() => ({
            ok: false as const,
            error: "Gagal memuat rincian pemakaian bahan resep.",
          })),
          getVhpInventoryAuditAlertsAction({ periodMonth: auditMonth, category: "unmatched_code" }).catch(() => ({
            ok: false as const,
            error: "Gagal memuat daftar barang berkode sementara.",
          })),
          spansTwoMonths
            ? getVhpInventoryAuditAlertsAction({ periodMonth: startMonth, category: "unmatched_code" }).catch(() => ({
                ok: false as const,
                error: "Gagal memuat daftar barang berkode sementara bulan sebelumnya.",
              }))
            : Promise.resolve(null),
          getVhpInventoryAuditAlertsAction({
            periodMonth: auditMonth,
            category: "obsolete_recipe_ingredient",
          }).catch(() => ({
            ok: false as const,
            error: "Gagal memuat daftar bahan resep berkode lama.",
          })),
          spansTwoMonths
            ? getVhpInventoryAuditAlertsAction({
                periodMonth: startMonth,
                category: "obsolete_recipe_ingredient",
              }).catch(() => ({
                ok: false as const,
                error: "Gagal memuat daftar bahan resep berkode lama bulan sebelumnya.",
              }))
            : Promise.resolve(null),
          // Audit malam menulis ulang seluruh selisih stok bulan berjalan setiap kali jalan, jadi isi bulan ini
          // adalah selisih yang masih terbuka, terlepas dari rentang tanggal penjualan yang dipilih.
          // Tanpa kategori: server menyaring gudang sesuai hak akses akun, lalu kategori disaring di sini.
          getVhpInventoryAuditAlertsAction({ periodMonth: monthStartIso(todayIso) }).catch(() => ({
            ok: false as const,
            error: "Gagal memuat daftar selisih dengan VHP.",
          })),
        ]);
        if (!active) return;
        if (!auditRes.ok) {
          setError(auditRes.error);
          setTempCodesError(null);
          setObsoleteError(null);
          setStockDifferencesError(null);
          setPartialWarnings([]);
          setAuditRows([]);
          setConsumptionRows([]);
          setTempCodeAlerts([]);
          setObsoleteAlerts([]);
          setStockDifferences([]);
          setLoadedOnce(true);
          return;
        }
        const auxErrors: string[] = [];
        const tempErrMsg = !tempRes.ok
          ? tempRes.error.trim() || "Gagal memuat daftar barang berkode sementara."
          : prevTempRes && !prevTempRes.ok
            ? prevTempRes.error.trim() || "Gagal memuat daftar barang berkode sementara bulan sebelumnya."
            : null;
        const obsoleteErrMsg = !obsoleteRes.ok
          ? obsoleteRes.error.trim() || "Gagal memuat daftar bahan resep berkode lama."
          : prevObsoleteRes && !prevObsoleteRes.ok
            ? prevObsoleteRes.error.trim() || "Gagal memuat daftar bahan resep berkode lama bulan sebelumnya."
            : null;
        const stockDiffErrMsg = !stockDiffRes.ok
          ? stockDiffRes.error.trim() || "Gagal memuat daftar selisih dengan VHP."
          : null;
        if (!consRes.ok && consRes.error.trim()) auxErrors.push(consRes.error.trim());
        if (tempErrMsg) auxErrors.push(tempErrMsg);
        if (obsoleteErrMsg) auxErrors.push(obsoleteErrMsg);
        if (stockDiffErrMsg) auxErrors.push(stockDiffErrMsg);

        const mergedTempAlerts = mergeDeduplicatedAlerts(
          tempRes.ok && tempRes.data.schemaReady ? tempRes.data.alerts : [],
          prevTempRes && prevTempRes.ok && prevTempRes.data.schemaReady ? prevTempRes.data.alerts : [],
        );
        const mergedObsoleteAlerts = mergeDeduplicatedAlerts(
          obsoleteRes.ok && obsoleteRes.data.schemaReady ? obsoleteRes.data.alerts : [],
          prevObsoleteRes && prevObsoleteRes.ok && prevObsoleteRes.data.schemaReady ? prevObsoleteRes.data.alerts : [],
        );

        setError(null);
        setTempCodesError(tempErrMsg);
        setObsoleteError(obsoleteErrMsg);
        setStockDifferencesError(stockDiffErrMsg);
        setPartialWarnings(auxErrors);
        setSchemaReady(auditRes.data.schemaReady);
        setAuditRows(auditRes.data.rows);
        setConsumptionRows(consRes.ok && consRes.data.schemaReady ? consRes.data.rows : []);
        setTempCodeAlerts(mergedTempAlerts);
        setObsoleteAlerts(mergedObsoleteAlerts);
        setStockDifferences(
          stockDiffRes.ok && stockDiffRes.data.schemaReady ? listVhpStockDifferences(stockDiffRes.data.alerts) : [],
        );
        setLoadedOnce(true);
      } catch {
        if (!active) return;
        setError("Gagal memuat data CHECK COGS. Coba muat ulang halaman.");
        setTempCodesError(null);
        setObsoleteError(null);
        setStockDifferencesError(null);
        setPartialWarnings([]);
        setAuditRows([]);
        setConsumptionRows([]);
        setTempCodeAlerts([]);
        setObsoleteAlerts([]);
        setStockDifferences([]);
        setLoadedOnce(true);
      }
    });
    return () => {
      active = false;
    };
  }, [dateFrom, dateTo, todayIso, reloadTick, stockDifferencesOnly]);

  const missingSummary = useMemo(() => summarizeMissingCogsByDepartment(auditRows), [auditRows]);

  const effectiveSelectedDeptNo =
    selectedDeptNo !== null && missingSummary.departments.some((d) => d.dept_no === selectedDeptNo)
      ? selectedDeptNo
      : null;

  const queryTerms = useMemo(
    () =>
      search
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [search],
  );

  const filteredMissingMenus = useMemo(() => {
    const base =
      effectiveSelectedDeptNo === null
        ? missingSummary.allMenus
        : missingSummary.allMenus.filter((m) => m.dept_no === effectiveSelectedDeptNo);
    if (queryTerms.length === 0) return base;
    return base.filter((m) => {
      const hay = `${m.outlet_name} ${m.art_no} ${m.item_name} ${m.subgroup_name ?? ""}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [missingSummary.allMenus, effectiveSelectedDeptNo, queryTerms]);

  const filteredTempCodes = useMemo(() => {
    const sorted = [...tempCodeAlerts].sort((a, b) => {
      const aStore = a.store ? storeDisplayName(a.store) : "";
      const bStore = b.store ? storeDisplayName(b.store) : "";
      return (
        aStore.localeCompare(bStore, "id") ||
        (a.item_code ?? "").localeCompare(b.item_code ?? "", "id")
      );
    });
    if (queryTerms.length === 0) return sorted;
    return sorted.filter((a) => {
      const storeLabel = a.store ? storeDisplayName(a.store) : "";
      const hay = `${storeLabel} ${a.item_code ?? ""} ${a.item_name ?? ""}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [tempCodeAlerts, queryTerms]);

  const filteredStockDifferences = useMemo(() => {
    if (queryTerms.length === 0) return stockDifferences;
    return stockDifferences.filter((r) => {
      const hay = `${r.storeLabel} ${r.itemCode ?? ""} ${r.itemName ?? ""} ${r.categoryLabel}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [stockDifferences, queryTerms]);

  const menusByItemCode = useMemo(() => {
    const byCode = new Map<string, Map<string, PosMenuConsumptionPart>>();
    for (const c of consumptionRows) {
      let partMap = byCode.get(c.item_code);
      if (!partMap) {
        partMap = new Map();
        byCode.set(c.item_code, partMap);
      }
      for (const m of c.menu_breakdown) {
        const mk = `${m.artNo}:${m.recipeNo}`;
        const prev = partMap.get(mk);
        if (prev) {
          prev.qtySold += m.qtySold;
          prev.qtyConsumed += m.qtyConsumed;
          prev.cogs += m.cogs;
        } else {
          partMap.set(mk, { ...m });
        }
      }
    }
    const result = new Map<string, PosMenuConsumptionPart[]>();
    for (const [code, partMap] of byCode.entries()) {
      result.set(code, [...partMap.values()]);
    }
    return result;
  }, [consumptionRows]);

  const filteredObsoleteAlerts = useMemo(() => {
    const selectedOutletName =
      effectiveSelectedDeptNo !== null
        ? missingSummary.departments.find((d) => d.dept_no === effectiveSelectedDeptNo)?.outlet_name ?? null
        : null;
    return obsoleteAlerts.filter((a) => {
      const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]) : [];
      if (selectedOutletName && !outlets.some((o) => o.toLowerCase() === selectedOutletName.toLowerCase())) {
        return false;
      }
      if (queryTerms.length === 0) return true;
      const menus = a.item_code ? (menusByItemCode.get(a.item_code) ?? extractAlertMenus(a)) : extractAlertMenus(a);
      const menusText = menus.map((m) => m.itemName).join(" ");
      const hay = `${a.item_code ?? ""} ${a.item_name ?? ""} ${outlets.join(" ")} ${menusText}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [obsoleteAlerts, effectiveSelectedDeptNo, missingSummary.departments, queryTerms, menusByItemCode]);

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

  const stockDifferencesContent =
    stockDifferencesError ? (
      <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-sm font-semibold text-amber-950">
        {stockDifferencesError}
      </div>
    ) : filteredStockDifferences.length === 0 ? (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        Tidak ada selisih dengan VHP.
      </div>
    ) : (
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left">
            <thead className="border-b-2 border-slate-200 bg-slate-100">
              <tr className="divide-x divide-slate-200">
                <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Gudang</th>
                <th className="w-32 px-3 py-3 text-sm font-bold text-slate-800">Kode</th>
                <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama barang</th>
                <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Jenis selisih</th>
                <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Jumlah di aplikasi</th>
                <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Jumlah di VHP</th>
                <th className="w-28 px-3 py-3 text-right text-sm font-bold text-slate-800">Selisih</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredStockDifferences.map((r, idx) => (
                <tr
                  key={r.id}
                  className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                >
                  <td className="px-3 py-2.5 text-sm font-bold text-slate-900">{r.storeLabel}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-sm font-semibold tabular-nums text-slate-700">
                    {r.itemCode ?? "-"}
                  </td>
                  <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{r.itemName ?? "-"}</td>
                  <td className="px-3 py-2.5 text-sm text-slate-700">{r.categoryLabel}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm tabular-nums text-slate-900">
                    {r.appQty !== null ? fmtQty(r.appQty) : "-"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm tabular-nums text-slate-900">
                    {r.vhpQty !== null ? fmtQty(r.vhpQty) : "-"}
                  </td>
                  <td
                    className={`whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums ${
                      r.severity === "error" ? "text-rose-700" : "text-amber-900"
                    }`}
                  >
                    {r.deltaQty !== null ? `${r.deltaQty > 0 ? "+" : ""}${fmtQty(r.deltaQty)}` : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );

  if (stockDifferencesOnly) {
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-600 text-white">
              <ArrowLeftRight className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">Selisih dengan VHP</h2>
              <p className="text-sm text-slate-600">
                Barang di gudang Anda yang jumlahnya berbeda dengan VHP bulan ini, dari pengecekan otomatis tiap malam.
              </p>
            </div>
          </div>
          <div className="relative mt-4 max-w-xl">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari gudang, kode, atau nama barang..."
              aria-label="Cari barang yang berbeda dengan VHP"
              className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>
        </div>
        {!loadedOnce && pending ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
            Memuat daftar selisih dengan VHP...
          </div>
        ) : stockDifferencesError ? (
          stockDifferencesContent
        ) : !schemaReady ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950">
            Tabel audit stok vs VHP belum terpasang di database.
          </div>
        ) : (
          stockDifferencesContent
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-600 text-white">
              <FileWarning className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">CHECK COGS Semua Departemen</h2>
              <p className="text-sm text-slate-600">
                {`Daftar lengkap menu terjual yang belum memiliki resep/COGS di VHP, barang berkode sementara, bahan resep kode lama, dan barang yang jumlahnya berbeda dengan VHP dari seluruh departemen sekaligus (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center rounded-full px-3.5 py-1.5 text-xs font-bold ${
              !loadedOnce && pending
                ? "border border-slate-200 bg-slate-100 text-slate-700"
                : error
                  ? "border border-rose-200 bg-rose-50 text-rose-800"
                  : auditRows.length === 0
                    ? "border border-slate-200 bg-slate-100 text-slate-700"
                    : missingSummary.totalMenuCount > 0
                      ? "border border-amber-300 bg-amber-50 text-amber-950"
                      : "border border-emerald-200 bg-emerald-50 text-emerald-900"
            }`}
          >
            {!loadedOnce && pending
              ? "Memuat data..."
              : error
                ? "Gagal memuat data"
                : auditRows.length === 0
                  ? "Belum ada data penjualan kasir"
                  : missingSummary.totalMenuCount > 0
                    ? `${missingSummary.totalMenuCount} menu belum ada COGS di ${missingSummary.departments.length} departemen`
                    : "Semua menu terjual sudah punya COGS"}
          </span>
        </div>

        {/* Saringan waktu, pencarian, dan Hitung Ulang */}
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
              aria-label="Pilih tanggal cek COGS"
              className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          )}

          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari departemen, nama menu, kode menu, atau barang..."
              aria-label="Cari departemen, menu, atau barang belum ada COGS"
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
          <div
            className={`rounded-xl border px-4 py-3 ${
              missingSummary.totalMenuCount > 0
                ? "border-amber-300 bg-amber-50/80"
                : "border-emerald-200 bg-emerald-50/60"
            }`}
          >
            <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Menu Belum Ada COGS</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-950">
              {auditRows.length > 0 ? missingSummary.totalMenuCount.toLocaleString("id-ID") : "Belum ada data"}
            </p>
            {auditRows.length > 0 && (
              <p className="mt-0.5 text-xs font-medium text-slate-700">
                {missingSummary.departments.length > 0
                  ? `Tersebar di ${missingSummary.departments.length} departemen`
                  : "Tidak ada menu tanpa resep"}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">Omzet Belum Terhitung COGS</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
              {auditRows.length > 0 ? formatRp(missingSummary.totalSales) : "Belum ada data"}
            </p>
            {auditRows.length > 0 && missingSummary.zeroCostCount > 0 && (
              <p className="mt-0.5 text-xs font-medium text-slate-600">
                {`${missingSummary.missingRecipeCount} tanpa resep · ${missingSummary.zeroCostCount} resep COGS Rp 0`}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-blue-900">
              Kode Sementara &amp; Bahan Kode Lama
            </p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-blue-950">
              {!loadedOnce && pending
                ? "Memuat..."
                : `${tempCodesError ? "Gagal" : tempCodeAlerts.length.toLocaleString("id-ID")} / ${obsoleteError ? "Gagal" : obsoleteAlerts.length.toLocaleString("id-ID")}`}
            </p>
            <p className="mt-0.5 text-xs font-medium text-blue-900">
              {!loadedOnce && pending
                ? "Mengambil data audit kode barang..."
                : `${tempCodesError ? "kode sementara gagal dimuat" : `${tempCodeAlerts.length} barang kode sementara`} · ${obsoleteError ? "bahan kode lama gagal dimuat" : `${obsoleteAlerts.length} bahan resep stok 0`}`}
            </p>
          </div>
        </div>

        {/* Ringkasan per Departemen: langsung terlihat departemen apa saja yang belum punya COGS */}
        {missingSummary.departments.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-4">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-600">
              <Building2 className="h-4 w-4 text-amber-700" aria-hidden="true" />
              <span>Departemen yang Belum Ada COGS (klik untuk saring)</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSelectedDeptNo(null)}
                aria-pressed={effectiveSelectedDeptNo === null}
                className={`rounded-xl border px-3.5 py-2 text-left text-xs font-bold transition ${
                  effectiveSelectedDeptNo === null
                    ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:border-navy-800/40"
                }`}
              >
                <span className="block">{`Semua Departemen (${missingSummary.totalMenuCount})`}</span>
                <span
                  className={`block text-[11px] font-medium tabular-nums ${
                    effectiveSelectedDeptNo === null ? "text-white/80" : "text-slate-500"
                  }`}
                >
                  {formatRp(missingSummary.totalSales)}
                </span>
              </button>
              {missingSummary.departments.map((dept) => {
                const active = effectiveSelectedDeptNo === dept.dept_no;
                return (
                  <button
                    key={dept.dept_no}
                    type="button"
                    onClick={() => setSelectedDeptNo(dept.dept_no)}
                    aria-pressed={active}
                    className={`rounded-xl border px-3.5 py-2 text-left text-xs font-bold transition ${
                      active
                        ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                        : "border-amber-200 bg-amber-50/80 text-amber-950 hover:border-amber-400"
                    }`}
                  >
                    <span className="block">{`${dept.outlet_name} (${dept.menuCount})`}</span>
                    <span
                      className={`block text-[11px] font-medium tabular-nums ${
                        active ? "text-white/80" : "text-amber-800"
                      }`}
                    >
                      {formatRp(dept.totalSales)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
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

      {/* Sub-tab: Menu Belum Ada COGS, Barang Kode Sementara, Bahan Resep Kode Lama, Selisih dengan VHP */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setActiveSubTab("missing_cogs")}
            aria-pressed={activeSubTab === "missing_cogs"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeSubTab === "missing_cogs" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ChefHat className="h-4 w-4" aria-hidden="true" />
            {`Menu Belum Ada COGS (${filteredMissingMenus.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("temp_codes")}
            aria-pressed={activeSubTab === "temp_codes"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeSubTab === "temp_codes" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Tag className="h-4 w-4" aria-hidden="true" />
            {`Barang Kode Sementara (${tempCodesError ? "Gagal" : filteredTempCodes.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("obsolete_ingredients")}
            aria-pressed={activeSubTab === "obsolete_ingredients"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeSubTab === "obsolete_ingredients"
                ? "bg-navy-800 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            {`Bahan Resep Kode Lama (${obsoleteError ? "Gagal" : filteredObsoleteAlerts.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("stock_differences")}
            aria-pressed={activeSubTab === "stock_differences"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeSubTab === "stock_differences"
                ? "bg-navy-800 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
            {`Selisih dengan VHP (${stockDifferencesError ? "Gagal" : filteredStockDifferences.length})`}
          </button>
        </div>
        {pending && <span className="text-xs font-semibold text-slate-500">Memuat data...</span>}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-800">
          {error}
        </div>
      )}

      {!error && partialWarnings.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950">
          <p>Sebagian data pendukung CHECK COGS gagal dimuat:</p>
          <ul className="mt-1 list-disc pl-5 text-xs font-medium">
            {partialWarnings.map((msg, i) => (
              <li key={i}>{msg}</li>
            ))}
          </ul>
        </div>
      )}

      {!schemaReady ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950">
          Tabel audit penjualan kasir dan resep VHP belum terpasang di database.
        </div>
      ) : !loadedOnce && pending ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
          Memuat daftar CHECK COGS seluruh departemen...
        </div>
      ) : activeSubTab === "missing_cogs" ? (
        filteredMissingMenus.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
            {auditRows.length === 0
              ? "Belum ada data penjualan kasir dari VHP pada rentang tanggal ini."
              : "Semua menu terjual pada rentang tanggal dan saringan ini sudah memiliki COGS."}
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left">
                <thead className="border-b-2 border-slate-200 bg-slate-100">
                  <tr className="divide-x divide-slate-200">
                    <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Departemen / Outlet</th>
                    <th className="w-24 px-3 py-3 text-sm font-bold text-slate-800">No Menu</th>
                    <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Menu di Kasir</th>
                    <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Tanggal Terjual</th>
                    <th className="w-28 px-3 py-3 text-right text-sm font-bold text-slate-800">Qty Terjual</th>
                    <th className="w-36 px-3 py-3 text-right text-sm font-bold text-slate-800">Omzet</th>
                    <th className="w-40 px-3 py-3 text-center text-sm font-bold text-slate-800">Status COGS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredMissingMenus.map((m, idx) => {
                    const dates = formatSaleDates(m.sale_dates);
                    return (
                      <tr
                        key={`${m.dept_no}-${m.art_no}`}
                        className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                      >
                        <td className="px-3 py-2.5 text-sm font-bold text-slate-900">{m.outlet_name}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-sm font-semibold tabular-nums text-slate-700">
                          {`#${m.art_no}`}
                        </td>
                        <td className="px-3 py-2.5 text-sm">
                          <span className="font-semibold text-slate-900">{m.item_name}</span>
                          {m.subgroup_name && (
                            <span className="block text-xs text-slate-500">{m.subgroup_name}</span>
                          )}
                        </td>
                        <td title={dates.fullText} className="whitespace-nowrap px-3 py-2.5 text-sm text-slate-700">
                          {dates.shortText}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-amber-900">
                          {fmtQty(m.qty_sold)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-semibold tabular-nums text-slate-900">
                          {formatRp(m.sales_amount)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          <span
                            className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${
                              m.reason === "missing_recipe"
                                ? "bg-amber-100 text-amber-950"
                                : "bg-rose-100 text-rose-900"
                            }`}
                          >
                            {m.reason === "missing_recipe" ? "Belum Ada Resep" : "Resep COGS Rp 0"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : activeSubTab === "temp_codes" ? (
        tempCodesError ? (
          <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-sm font-semibold text-amber-950">
            {tempCodesError}
          </div>
        ) : filteredTempCodes.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
            Tidak ada barang berkode sementara (belum cocok Master Barang VHP) pada bulan ini.
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead className="border-b-2 border-slate-200 bg-slate-100">
                  <tr className="divide-x divide-slate-200">
                    <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Departemen</th>
                    <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Kode Sementara</th>
                    <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Barang</th>
                    <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Qty di Aplikasi</th>
                    <th className="w-56 px-3 py-3 text-sm font-bold text-slate-800">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredTempCodes.map((a, idx) => (
                    <tr
                      key={a.id}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="px-3 py-2.5 text-sm font-bold text-slate-900">
                        {a.store ? storeDisplayName(a.store) : "-"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-amber-950">
                        {a.item_code ?? "-"}
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{a.item_name ?? "-"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-slate-900">
                        {a.sheet_qty !== null ? fmtQty(a.sheet_qty) : "-"}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700">
                        Belum punya nomor artikel resmi di Master Barang VHP
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : activeSubTab === "stock_differences" ? (
        stockDifferencesContent
      ) : obsoleteError ? (
        <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-sm font-semibold text-amber-950">
          {obsoleteError}
        </div>
      ) : filteredObsoleteAlerts.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          Tidak ada bahan resep berkode lama (stok 0 di VHP) pada bulan dan saringan ini.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-left">
              <thead className="border-b-2 border-slate-200 bg-slate-100">
                <tr className="divide-x divide-slate-200">
                  <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                  <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Bahan di Resep</th>
                  <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Outlet Terkait</th>
                  <th className="w-60 px-3 py-3 text-sm font-bold text-slate-800">Dipakai di Menu Apa</th>
                  <th className="w-36 px-3 py-3 text-right text-sm font-bold text-slate-800">Perkiraan Terpakai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredObsoleteAlerts.map((a, idx) => {
                  const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]) : [];
                  const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
                  const menus = a.item_code
                    ? (menusByItemCode.get(a.item_code) ?? extractAlertMenus(a))
                    : extractAlertMenus(a);
                  const menuSummary = formatMenuBreakdownSummary(menus);
                  return (
                    <tr
                      key={a.id}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                        {a.item_code ?? "-"}
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{a.item_name ?? "-"}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-700">
                        {outlets.length > 0 ? outlets.join(", ") : "-"}
                      </td>
                      <td title={menuSummary.fullText} className="px-3 py-2.5 text-xs text-slate-700">
                        {menuSummary.shortText}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-amber-900">
                        {a.sheet_qty !== null ? `${fmtQty(a.sheet_qty)}${unit ? ` ${unit}` : ""}` : "-"}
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
