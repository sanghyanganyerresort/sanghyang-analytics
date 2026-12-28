"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChefHat,
  Copy,
  FileWarning,
  Leaf,
  RefreshCw,
  Search,
  Tag,
  X,
} from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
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
import { isManualBreakfastOrBanquetMenu } from "@/lib/sheets/manual-menu-filter";
import { isFreshMarketDmlIngredient } from "@/lib/vhp-cloud/inventory-audit";
import type { PosMenuConsumptionPart } from "@/lib/vhp-cloud/recipe-cogs";
import { formatMenuBreakdownSummary } from "./out-cogs-section";

type RangePreset = "today" | "7d" | "month" | "custom";
type ActiveSubTab = "missing_cogs" | "temp_codes" | "obsolete_ingredients" | "fresh_dml";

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
  /** Jumlah menu unik Breakfast FIT & Banquet yang dikecualikan karena diisi manual di tab Breakfast FIT & Banquet. */
  manualBreakfastBanquetCount: number;
}

/**
 * Merangkum seluruh menu terjual yang belum memiliki COGS (`missing_recipe` atau `zero_cost_recipe`)
 * lintas semua departemen/outlet sekaligus, tanpa perlu membuka departemen satu per satu.
 * Menu Breakfast FIT & Banquet dikecualikan karena pemakaian bahannya diisi manual di tab khusus.
 */
export function summarizeMissingCogsByDepartment(
  rows: readonly VhpPosDailyAuditRow[],
): MissingCogsSummary {
  const byMenu = new Map<string, MissingCogsMenuEntry>();
  const manualKeys = new Set<string>();

  for (const r of rows) {
    if (r.cost_status !== "missing_recipe" && r.cost_status !== "zero_cost_recipe") continue;
    const key = `${r.dept_no}:${r.art_no}`;
    if (isManualBreakfastOrBanquetMenu(r.item_name)) {
      manualKeys.add(key);
      continue;
    }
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
    manualBreakfastBanquetCount: manualKeys.size,
  };
}

function shiftIsoDays(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

const AUDIT_SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
] as const;

function formatAuditPeriodShort(periodMonth: string): string {
  const m = Number(periodMonth.slice(5, 7));
  const y = periodMonth.slice(0, 4);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !/^\d{4}$/.test(y)) return periodMonth;
  return `${AUDIT_SHORT_MONTHS[m - 1]} ${y}`;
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
 * daftar barang berkode sementara (*W-*), dan bahan resep kode lama stok 0 di VHP.
 */
export function CheckCogsSection({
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
  const [selectedDeptNo, setSelectedDeptNo] = useState<number | null>(null);
  const [search, setSearch] = useState<string>("");
  const [activeSubTab, setActiveSubTab] = useState<ActiveSubTab>("missing_cogs");
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [schemaReady, setSchemaReady] = useState<boolean>(true);
  const [auditRows, setAuditRows] = useState<VhpPosDailyAuditRow[]>([]);
  const [consumptionRows, setConsumptionRows] = useState<VhpPosDailyConsumptionRow[]>([]);
  const [tempCodeAlerts, setTempCodeAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [obsoleteAlerts, setObsoleteAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [auditEffectiveMonth, setAuditEffectiveMonth] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [tempCodesError, setTempCodesError] = useState<string | null>(null);
  const [obsoleteError, setObsoleteError] = useState<string | null>(null);
  const [partialWarnings, setPartialWarnings] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [recalcPending, setRecalcPending] = useState<boolean>(false);
  const [copiedWa, setCopiedWa] = useState<boolean>(false);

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
        const startMonth = monthStartIso(dateFrom);
        const auditMonth = monthStartIso(dateTo);
        const spansTwoMonths = startMonth !== auditMonth;
        const [auditRes, consRes, tempRes, prevTempRes, obsoleteRes, prevObsoleteRes] = await Promise.all([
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
        ]);
        if (!active) return;
        if (!auditRes.ok) {
          setError(auditRes.error);
          setTempCodesError(null);
          setObsoleteError(null);
          setPartialWarnings([]);
          setAuditRows([]);
          setConsumptionRows([]);
          setTempCodeAlerts([]);
          setObsoleteAlerts([]);
          setAuditEffectiveMonth(null);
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
        if (!consRes.ok && consRes.error.trim()) auxErrors.push(consRes.error.trim());
        if (tempErrMsg) auxErrors.push(tempErrMsg);
        if (obsoleteErrMsg) auxErrors.push(obsoleteErrMsg);

        const mergedTempAlerts = mergeDeduplicatedAlerts(
          tempRes.ok && tempRes.data.schemaReady ? tempRes.data.alerts : [],
          prevTempRes && prevTempRes.ok && prevTempRes.data.schemaReady ? prevTempRes.data.alerts : [],
        );
        const mergedObsoleteAlerts = mergeDeduplicatedAlerts(
          obsoleteRes.ok && obsoleteRes.data.schemaReady ? obsoleteRes.data.alerts : [],
          prevObsoleteRes && prevObsoleteRes.ok && prevObsoleteRes.data.schemaReady ? prevObsoleteRes.data.alerts : [],
        );

        const resolvedEffective =
          (obsoleteRes.ok && obsoleteRes.data.schemaReady && obsoleteRes.data.effectivePeriodMonth
            ? obsoleteRes.data.effectivePeriodMonth
            : null) ??
          (tempRes.ok && tempRes.data.schemaReady && tempRes.data.effectivePeriodMonth
            ? tempRes.data.effectivePeriodMonth
            : null);

        setError(null);
        setTempCodesError(tempErrMsg);
        setObsoleteError(obsoleteErrMsg);
        setPartialWarnings(auxErrors);
        setSchemaReady(auditRes.data.schemaReady);
        setAuditRows(auditRes.data.rows);
        setConsumptionRows(consRes.ok && consRes.data.schemaReady ? consRes.data.rows : []);
        setTempCodeAlerts(mergedTempAlerts);
        setObsoleteAlerts(mergedObsoleteAlerts);
        setAuditEffectiveMonth(resolvedEffective && resolvedEffective !== auditMonth ? resolvedEffective : null);
        setLoadedOnce(true);
      } catch {
        if (!active) return;
        setError("Gagal memuat data CHECK COGS. Coba muat ulang halaman.");
        setTempCodesError(null);
        setObsoleteError(null);
        setPartialWarnings([]);
        setAuditRows([]);
        setConsumptionRows([]);
        setTempCodeAlerts([]);
        setObsoleteAlerts([]);
        setAuditEffectiveMonth(null);
        setLoadedOnce(true);
      }
    });
    return () => {
      active = false;
    };
  }, [dateFrom, dateTo, todayIso, reloadTick]);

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

  const { stockObsoleteAlerts, freshDmlAlerts } = useMemo(() => {
    const stockList: VhpInventoryAuditAlertRow[] = [];
    const dmlList: VhpInventoryAuditAlertRow[] = [];
    for (const a of obsoleteAlerts) {
      if (
        isFreshMarketDmlIngredient({
          itemCode: a.item_code,
          itemName: a.item_name,
          details: a.details,
        })
      ) {
        dmlList.push(a);
      } else {
        stockList.push(a);
      }
    }
    return { stockObsoleteAlerts: stockList, freshDmlAlerts: dmlList };
  }, [obsoleteAlerts]);

  const filterObsoleteList = (source: readonly VhpInventoryAuditAlertRow[]) => {
    const selectedOutletName =
      effectiveSelectedDeptNo !== null
        ? missingSummary.departments.find((d) => d.dept_no === effectiveSelectedDeptNo)?.outlet_name ?? null
        : null;
    return source.filter((a) => {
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
  };

  const filteredObsoleteAlerts = useMemo(
    () => filterObsoleteList(stockObsoleteAlerts),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stockObsoleteAlerts, effectiveSelectedDeptNo, missingSummary.departments, queryTerms, menusByItemCode],
  );

  const filteredFreshDmlAlerts = useMemo(
    () => filterObsoleteList(freshDmlAlerts),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [freshDmlAlerts, effectiveSelectedDeptNo, missingSummary.departments, queryTerms, menusByItemCode],
  );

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

  function buildWaSummaryText(): string {
    const periodLabel = `${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}`;
    if (activeSubTab === "missing_cogs") {
      const header = `*CHECK COGS - Menu Belum Ada Resep/COGS* (${periodLabel})\nTotal: ${filteredMissingMenus.length} menu`;
      const lines = filteredMissingMenus.map(
        (m, idx) =>
          `${idx + 1}. [${m.outlet_name}] #${m.art_no} ${m.item_name} (${fmtQty(m.qty_sold)} porsi, ${m.reason === "missing_recipe" ? "Belum Ada Resep" : "Resep COGS Rp 0"})`,
      );
      return [header, ...lines].join("\n");
    }
    if (activeSubTab === "temp_codes") {
      const header = `*CHECK COGS - Barang Kode Sementara* (${periodLabel})\nTotal: ${filteredTempCodes.length} barang`;
      const lines = filteredTempCodes.map(
        (a, idx) =>
          `${idx + 1}. [${a.store ? storeDisplayName(a.store) : "-"}] ${a.item_code ?? "-"} - ${a.item_name ?? "-"} (Qty: ${a.sheet_qty !== null ? fmtQty(a.sheet_qty) : "-"})`,
      );
      return [header, ...lines].join("\n");
    }
    if (activeSubTab === "fresh_dml") {
      const header = `*CHECK COGS - Bahan Segar Pasar (DML Non-Stok)* (${periodLabel})\nTotal: ${filteredFreshDmlAlerts.length} bahan`;
      const lines = filteredFreshDmlAlerts.map((a, idx) => {
        const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]).join(", ") : "-";
        const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
        const qtyTxt = a.sheet_qty !== null ? `${fmtQty(a.sheet_qty)}${unit ? ` ${unit}` : ""}` : "-";
        return `${idx + 1}. ${a.item_code ?? "-"} - ${a.item_name ?? "-"} (${outlets}, perkiraan ${qtyTxt})`;
      });
      return [header, ...lines].join("\n");
    }
    const header = `*CHECK COGS - Bahan Resep Belum Masuk Stok* (${periodLabel})\nTotal: ${filteredObsoleteAlerts.length} bahan`;
    const lines = filteredObsoleteAlerts.map((a, idx) => {
      const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]).join(", ") : "-";
      const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
      const qtyTxt = a.sheet_qty !== null ? `${fmtQty(a.sheet_qty)}${unit ? ` ${unit}` : ""}` : "-";
      return `${idx + 1}. ${a.item_code ?? "-"} - ${a.item_name ?? "-"} (${outlets}, perkiraan ${qtyTxt})`;
    });
    return [header, ...lines].join("\n");
  }

  async function handleCopyWa() {
    const text = buildWaSummaryText();
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedWa(true);
      window.setTimeout(() => setCopiedWa(false), 2000);
    } catch {
      setFeedback({ error: "Gagal menyalin teks ke clipboard." });
    }
  }

  const canCopyWa =
    (activeSubTab === "missing_cogs" && filteredMissingMenus.length > 0) ||
    (activeSubTab === "temp_codes" && !tempCodesError && filteredTempCodes.length > 0) ||
    (activeSubTab === "obsolete_ingredients" && !obsoleteError && filteredObsoleteAlerts.length > 0) ||
    (activeSubTab === "fresh_dml" && !obsoleteError && filteredFreshDmlAlerts.length > 0);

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
                {`Daftar lengkap menu terjual yang belum memiliki resep/COGS di VHP, barang berkode sementara, dan bahan resep yang stoknya belum masuk gudang VHP dari seluruh departemen (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`}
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
            <DateInputID
              value={customDate}
              max={todayIso}
              onChange={(next) => {
                setCustomDate(next);
                setFeedback(null);
              }}
              aria-label="Pilih tanggal cek COGS"
              className="w-[168px]"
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
                {missingSummary.manualBreakfastBanquetCount > 0
                  ? ` · ${missingSummary.manualBreakfastBanquetCount} menu Breakfast FIT/Banquet dikelola di tab khusus`
                  : ""}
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
              Kode Sementara &amp; Belum Masuk Stok
            </p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-blue-950">
              {!loadedOnce && pending
                ? "Memuat..."
                : `${tempCodesError ? "Gagal" : tempCodeAlerts.length.toLocaleString("id-ID")} / ${obsoleteError ? "Gagal" : stockObsoleteAlerts.length.toLocaleString("id-ID")}`}
            </p>
            <p className="mt-0.5 text-xs font-medium text-blue-900">
              {!loadedOnce && pending
                ? "Mengambil data audit kode barang..."
                : `${tempCodesError ? "kode sementara gagal dimuat" : `${tempCodeAlerts.length} barang kode sementara`} · ${obsoleteError ? "bahan kode lama gagal dimuat" : `${stockObsoleteAlerts.length} bahan resep stok 0${freshDmlAlerts.length > 0 ? ` (+${freshDmlAlerts.length} DML segar non-stok)` : ""}`}`}
            </p>
            {auditEffectiveMonth && (
              <p className="mt-1 text-[11px] font-semibold text-blue-800">
                {`Acuan audit VHP: ${formatAuditPeriodShort(auditEffectiveMonth)} (audit bulan berjalan belum selesai)`}
              </p>
            )}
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

      {/* Sub-tab: Menu Belum Ada COGS, Barang Kode Sementara, Bahan Resep Kode Lama */}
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
            {`Bahan Resep Belum Masuk Stok (${obsoleteError ? "Gagal" : filteredObsoleteAlerts.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("fresh_dml")}
            aria-pressed={activeSubTab === "fresh_dml"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              activeSubTab === "fresh_dml"
                ? "bg-navy-800 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Leaf className="h-4 w-4" aria-hidden="true" />
            {`Bahan Segar Pasar (DML) (${obsoleteError ? "Gagal" : filteredFreshDmlAlerts.length})`}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canCopyWa}
            onClick={handleCopyWa}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copiedWa ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                <span className="text-emerald-700">Tersalin!</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Salin untuk WA
              </>
            )}
          </button>
          {pending && <span className="text-xs font-semibold text-slate-500">Memuat data...</span>}
        </div>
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
                        {a.store ? (
                          <Link
                            href={`/data-sheets?tab=${encodeURIComponent(a.store)}`}
                            className="text-navy-800 underline decoration-navy-800/30 underline-offset-2 transition hover:text-navy-950 hover:decoration-navy-800"
                          >
                            {storeDisplayName(a.store)}
                          </Link>
                        ) : (
                          "-"
                        )}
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
      ) : activeSubTab === "fresh_dml" ? (
        obsoleteError ? (
          <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-sm font-semibold text-amber-950">
            {obsoleteError}
          </div>
        ) : filteredFreshDmlAlerts.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
            Tidak ada bahan segar belanja pasar (DML non-stok) pada bulan dan saringan ini.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs leading-relaxed text-emerald-950">
              Sub-tab informasi non-stok (ADR-015): bahan segar belanja pasar harian (sayur, buah, ikan/seafood, unggas) tidak disimpan di gudang VHP sehingga dipisahkan dari tugas perbaikan kode resep agar tidak memicu stok minus palsu. Tab ini terpisah dari tab utama <strong>DML</strong> Google Sheet.
            </div>
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] border-collapse text-left">
                  <thead className="border-b-2 border-slate-200 bg-slate-100">
                    <tr className="divide-x divide-slate-200">
                      <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                      <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Bahan Segar</th>
                      <th className="w-40 px-3 py-3 text-sm font-bold text-slate-800">Kategori</th>
                      <th className="w-40 px-3 py-3 text-sm font-bold text-slate-800">Outlet Terkait</th>
                      <th className="w-56 px-3 py-3 text-sm font-bold text-slate-800">Dipakai di Menu Apa</th>
                      <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Perkiraan Terpakai</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredFreshDmlAlerts.map((a, idx) => {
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
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                            <span className="inline-block rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-900">
                              Belanja Pasar (DML)
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-xs text-slate-700">
                            {outlets.length > 0 ? outlets.join(", ") : "-"}
                          </td>
                          <td title={menuSummary.fullText} className="px-3 py-2.5 text-xs text-slate-700">
                            {menuSummary.shortText}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-slate-800">
                            {a.sheet_qty !== null ? `${fmtQty(a.sheet_qty)}${unit ? ` ${unit}` : ""}` : "-"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )
      ) : obsoleteError ? (
        <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-sm font-semibold text-amber-950">
          {obsoleteError}
        </div>
      ) : filteredObsoleteAlerts.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          Tidak ada bahan resep yang belum masuk stok gudang VHP pada bulan dan saringan ini.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-700">
            Bahan di bawah ini terpakai di resep penjualan kasir, tetapi stok awal dan barang masuknya di seluruh gudang VHP masih 0. Sistem menahannya di sini agar stok Daily Inventory tidak minus palsu. Prioritaskan mengganti kode <strong>Minuman</strong> dan kode nonaktif <strong>(xxx)</strong> di resep VHP; bahan segar belanja pasar harian (DML) wajar bila tidak disimpan di gudang.
            {auditEffectiveMonth && (
              <span className="mt-1 block font-semibold text-blue-900">
                {`Acuan audit VHP: ${formatAuditPeriodShort(auditEffectiveMonth)} (menunggu tutup buku & audit bulan berjalan selesai di VHP).`}
              </span>
            )}
          </div>
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse text-left">
                <thead className="border-b-2 border-slate-200 bg-slate-100">
                  <tr className="divide-x divide-slate-200">
                    <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                    <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Bahan di Resep</th>
                    <th className="w-40 px-3 py-3 text-sm font-bold text-slate-800">Jenis</th>
                    <th className="w-40 px-3 py-3 text-sm font-bold text-slate-800">Outlet Terkait</th>
                    <th className="w-56 px-3 py-3 text-sm font-bold text-slate-800">Dipakai di Menu Apa</th>
                    <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Perkiraan Terpakai</th>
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
                    const isXxx = Boolean(a.item_name && /xxx/i.test(a.item_name));
                    const isBev = Boolean(a.item_code && a.item_code.startsWith("22"));
                    const kindBadge = isXxx
                      ? { label: "Kode nonaktif (xxx)", cls: "bg-amber-100 text-amber-950" }
                      : isBev
                        ? { label: "Minuman (prioritas)", cls: "bg-rose-100 text-rose-900" }
                        : { label: "Belum ada di stok VHP", cls: "bg-slate-100 text-slate-700" };
                    return (
                      <tr
                        key={a.id}
                        className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                      >
                        <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                          {a.item_code ?? "-"}
                        </td>
                        <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{a.item_name ?? "-"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                          <span className={`inline-block rounded-full px-2.5 py-0.5 font-bold ${kindBadge.cls}`}>
                            {kindBadge.label}
                          </span>
                        </td>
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
        </div>
      )}
    </div>
  );
}
