"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChefHat,
  ClipboardList,
  Copy,
  RefreshCw,
  Search,
  Utensils,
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
import { isValidIsoDate, storeDisplayName, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type {
  VhpInventoryAuditAlertRow,
  VhpPosDailyAuditRow,
  VhpPosDailyConsumptionRow,
} from "@/lib/sheets/vhp-master-queries";
import { isManualBreakfastOrBanquetMenu } from "@/lib/sheets/manual-menu-filter";
import type { PosMenuConsumptionPart } from "@/lib/vhp-cloud/recipe-cogs";

type RangePreset = "today" | "7d" | "month" | "custom";
type ActiveTable = "missing_recipe" | "obsolete_ingredients" | "consumption";

export interface MissingRecipeMenuGroup {
  dept_no: number;
  outlet_name: string;
  art_no: number;
  item_name: string;
  subgroup_name: string | null;
  qty_sold: number;
  sales_amount: number;
  sale_dates: string[];
}

/** Mengelompokkan baris audit `missing_recipe` atau `zero_cost_recipe` (di luar Breakfast FIT/Banquet manual) per menu unik `(dept_no, art_no)` agar sinkron 100% dengan CHECK COGS. */
export function groupMissingRecipeRows(rows: readonly VhpPosDailyAuditRow[]): MissingRecipeMenuGroup[] {
  const byMenu = new Map<string, MissingRecipeMenuGroup>();
  for (const r of rows) {
    if (r.cost_status !== "missing_recipe" && r.cost_status !== "zero_cost_recipe") continue;
    if (isManualBreakfastOrBanquetMenu(r.item_name)) continue;
    const key = `${r.dept_no}:${r.art_no}`;
    let grp = byMenu.get(key);
    if (!grp) {
      grp = {
        dept_no: r.dept_no,
        outlet_name: r.outlet_name,
        art_no: r.art_no,
        item_name: r.item_name,
        subgroup_name: r.subgroup_name,
        qty_sold: 0,
        sales_amount: 0,
        sale_dates: [],
      };
      byMenu.set(key, grp);
    }
    grp.qty_sold += Number(r.qty_sold ?? 0);
    grp.sales_amount += Number(r.sales_amount ?? 0);
    if (r.sale_date && !grp.sale_dates.includes(r.sale_date)) {
      grp.sale_dates.push(r.sale_date);
    }
  }
  return [...byMenu.values()]
    .map((g) => ({
      ...g,
      sale_dates: [...g.sale_dates].sort(),
    }))
    .sort(
      (a, b) =>
        b.sales_amount - a.sales_amount ||
        b.qty_sold - a.qty_sold ||
        a.outlet_name.localeCompare(b.outlet_name, "id") ||
        a.item_name.localeCompare(b.item_name, "id"),
    );
}

function formatGroupedSaleDates(dates: readonly string[]): { shortText: string; fullText: string } {
  if (dates.length === 0) return { shortText: "-", fullText: "" };
  const formatted = dates.map((d) => formatDateID(d));
  if (dates.length === 1) {
    return { shortText: formatted[0], fullText: formatted[0] };
  }
  return {
    shortText: `${dates.length} hari (${formatted[0]} s.d. ${formatted[formatted.length - 1]})`,
    fullText: formatted.join(", "),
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

/** Label preset awal bulan, mis. 2026-12-09 -> "Sejak 1 Desember", supaya staf tahu persis tanggal mulainya. */
export function monthStartPresetLabel(todayIso: string): string {
  const [y, m] = todayIso.split("-").map(Number);
  const monthName = new Date(Date.UTC(y, (m || 1) - 1, 1)).toLocaleString("id-ID", { month: "long", timeZone: "UTC" });
  return `Sejak 1 ${monthName}`;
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

export function consumptionStatusMeta(
  status: VhpPosDailyConsumptionRow["posted_status"],
  options?: { isObsolete?: boolean },
): {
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
      if (options?.isObsolete) {
        return { label: "Ditahan (Kode Lama)", badgeClass: "bg-amber-100 text-amber-900" };
      }
      return { label: "Pratinjau", badgeClass: "bg-slate-200 text-slate-800" };
  }
}

/** Menyaring peringatan `obsolete_recipe_ingredient` khusus ke satu departemen target bila tab dibuka di dalam departemen. */
export function filterObsoleteAlertsForStore(
  alerts: readonly VhpInventoryAuditAlertRow[],
  fixedStore: WebStockStore | undefined,
  consumptionItemCodes: ReadonlySet<string>,
  restrictToRangeHits = false,
): VhpInventoryAuditAlertRow[] {
  if (!fixedStore) return [...alerts];
  return alerts.filter((a) => {
    const hasConsumptionHit = Boolean(a.item_code && consumptionItemCodes.has(a.item_code));
    if (restrictToRangeHits) return hasConsumptionHit;
    if (hasConsumptionHit) return true;
    const rawStores = Array.isArray(a.details?.target_stores) ? a.details.target_stores : [];
    return rawStores.some((s) => String(s) === fixedStore);
  });
}

/** Tab OUT Kasir & COGS: ringkasan penjualan kasir, modal bahan, daftar menu tanpa resep, bahan kode lama, dan OUT bahan VHP. */
export function OutCogsSection({
  todayIso,
  canEdit = false,
  readOnly = false,
  autoPostOutEnabled,
  fixedStore,
}: {
  todayIso: string;
  canEdit?: boolean;
  readOnly?: boolean;
  autoPostOutEnabled?: boolean;
  /** Jika diisi, mengunci seluruh angka, menu tanpa resep, bahan ditahan, dan OUT kasir khusus ke departemen ini. */
  fixedStore?: WebStockStore;
}) {
  const router = useRouter();
  const [preset, setPreset] = useState<RangePreset>("month");
  const [customDate, setCustomDate] = useState<string>(todayIso);
  const [outletFilter, setOutletFilter] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [activeTable, setActiveTable] = useState<ActiveTable>("missing_recipe");
  const [userPickedTable, setUserPickedTable] = useState<boolean>(false);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [schemaReady, setSchemaReady] = useState<boolean>(true);
  const [auditRows, setAuditRows] = useState<VhpPosDailyAuditRow[]>([]);
  const [consumptionRows, setConsumptionRows] = useState<VhpPosDailyConsumptionRow[]>([]);
  const [obsoleteAlerts, setObsoleteAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [obsoleteMonthAlerts, setObsoleteMonthAlerts] = useState<VhpInventoryAuditAlertRow[]>([]);
  const [obsoleteEffectiveKeys, setObsoleteEffectiveKeys] = useState<string[]>([]);
  const [obsoleteEffectiveMonth, setObsoleteEffectiveMonth] = useState<string | null>(null);
  const [copiedWa, setCopiedWa] = useState<boolean>(false);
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
        const startMonth = monthStartIso(dateFrom);
        const auditMonth = monthStartIso(dateTo);
        const [auditRes, consRes, obsoleteRes, prevObsoleteRes] = await Promise.all([
          getVhpPosDailyAuditAction({ dateFrom, dateTo }),
          getVhpPosDailyConsumptionAction(fixedStore ? { store: fixedStore, dateFrom, dateTo } : { dateFrom, dateTo }),
          getVhpInventoryAuditAlertsAction({ periodMonth: auditMonth, category: "obsolete_recipe_ingredient" }).catch(
            () => ({ ok: false as const, error: "" }),
          ),
          startMonth !== auditMonth
            ? getVhpInventoryAuditAlertsAction({ periodMonth: startMonth, category: "obsolete_recipe_ingredient" }).catch(
                () => ({ ok: false as const, error: "" }),
              )
            : Promise.resolve(null),
        ]);
        if (!active) return;
        if (!auditRes.ok) {
          setError(auditRes.error);
          setAuditRows([]);
          setConsumptionRows([]);
          setObsoleteAlerts([]);
          setObsoleteMonthAlerts([]);
          setObsoleteEffectiveKeys([]);
          setObsoleteEffectiveMonth(null);
          setLoadedOnce(true);
          return;
        }
        if (!consRes.ok) {
          setError(consRes.error);
          setAuditRows([]);
          setConsumptionRows([]);
          setObsoleteAlerts([]);
          setObsoleteMonthAlerts([]);
          setObsoleteEffectiveKeys([]);
          setObsoleteEffectiveMonth(null);
          setLoadedOnce(true);
          return;
        }
        setError(null);
        setSchemaReady(auditRes.data.schemaReady && consRes.data.schemaReady);
        setAuditRows(auditRes.data.rows);
        setConsumptionRows(consRes.data.rows);
        const primaryAlerts = obsoleteRes.ok && obsoleteRes.data.schemaReady ? obsoleteRes.data.alerts : [];
        const secondaryAlerts =
          prevObsoleteRes && prevObsoleteRes.ok && prevObsoleteRes.data.schemaReady ? prevObsoleteRes.data.alerts : [];
        const primaryEffective =
          obsoleteRes.ok && obsoleteRes.data.schemaReady ? (obsoleteRes.data.effectivePeriodMonth ?? null) : null;
        const secondaryEffective =
          prevObsoleteRes && prevObsoleteRes.ok && prevObsoleteRes.data.schemaReady
            ? (prevObsoleteRes.data.effectivePeriodMonth ?? null)
            : null;
        // Selaraskan kunci penahanan dengan backend (loadObsoleteRecipeIngredientKeysTx):
        // bila bulan diminta memakai fallback audit bulan sebelumnya, daftarkan kunci untuk bulan diminta juga
        // agar baris konsumsi bulan berjalan tidak salah tampil sebagai "Pratinjau".
        const effectiveKeys: string[] = [];
        for (const a of primaryAlerts) {
          if (!a.item_code) continue;
          effectiveKeys.push(`${a.period_month.slice(0, 10)}|${a.item_code}`);
          if (primaryEffective && primaryEffective !== auditMonth) {
            effectiveKeys.push(`${auditMonth}|${a.item_code}`);
          } else if (a.period_month.slice(0, 10) !== auditMonth) {
            effectiveKeys.push(`${auditMonth}|${a.item_code}`);
          }
        }
        for (const a of secondaryAlerts) {
          if (!a.item_code) continue;
          effectiveKeys.push(`${a.period_month.slice(0, 10)}|${a.item_code}`);
          if (secondaryEffective && secondaryEffective !== startMonth) {
            effectiveKeys.push(`${startMonth}|${a.item_code}`);
          } else if (a.period_month.slice(0, 10) !== startMonth) {
            effectiveKeys.push(`${startMonth}|${a.item_code}`);
          }
        }
        setObsoleteAlerts(primaryAlerts);
        setObsoleteMonthAlerts(secondaryAlerts.length > 0 ? [...primaryAlerts, ...secondaryAlerts] : primaryAlerts);
        setObsoleteEffectiveKeys(effectiveKeys);
        setObsoleteEffectiveMonth(primaryEffective && primaryEffective !== auditMonth ? primaryEffective : null);
        setLoadedOnce(true);
      } catch {
        if (!active) return;
        setError("Gagal memuat data OUT Kasir & COGS. Coba muat ulang halaman.");
        setAuditRows([]);
        setConsumptionRows([]);
        setObsoleteAlerts([]);
        setObsoleteMonthAlerts([]);
        setObsoleteEffectiveKeys([]);
        setObsoleteEffectiveMonth(null);
        setLoadedOnce(true);
      }
    });
    return () => {
      active = false;
    };
  }, [dateFrom, dateTo, fixedStore, reloadTick]);

  const storeAuditRows = useMemo(() => {
    if (!fixedStore) return auditRows;
    return auditRows.filter((r) => r.target_store === fixedStore);
  }, [auditRows, fixedStore]);

  const storeConsumptionRows = useMemo(() => {
    if (!fixedStore) return consumptionRows;
    return consumptionRows.filter((c) => c.target_store === fixedStore);
  }, [consumptionRows, fixedStore]);

  const outletOptions = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of storeAuditRows) {
      if (!map.has(r.dept_no)) map.set(r.dept_no, r.outlet_name);
    }
    for (const c of storeConsumptionRows) {
      if (!map.has(c.dept_no)) map.set(c.dept_no, c.outlet_name);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a - b)
      .map(([deptNo, outletName]) => ({ deptNo, outletName }));
  }, [storeAuditRows, storeConsumptionRows]);

  const effectiveOutletFilter =
    outletFilter && outletOptions.some((o) => String(o.deptNo) === outletFilter) ? outletFilter : "";
  const selectedDeptNo = effectiveOutletFilter ? Number(effectiveOutletFilter) : null;

  const outletAuditRows = useMemo(() => {
    if (selectedDeptNo === null || !Number.isFinite(selectedDeptNo)) return storeAuditRows;
    return storeAuditRows.filter((r) => r.dept_no === selectedDeptNo);
  }, [storeAuditRows, selectedDeptNo]);

  const outletConsumptionRows = useMemo(() => {
    if (selectedDeptNo === null || !Number.isFinite(selectedDeptNo)) return storeConsumptionRows;
    return storeConsumptionRows.filter((c) => c.dept_no === selectedDeptNo);
  }, [storeConsumptionRows, selectedDeptNo]);

  const selectedOutletName = useMemo(() => {
    if (selectedDeptNo === null || !Number.isFinite(selectedDeptNo)) return null;
    return outletOptions.find((o) => o.deptNo === selectedDeptNo)?.outletName ?? null;
  }, [outletOptions, selectedDeptNo]);

  const missingMenuGroups = useMemo(() => groupMissingRecipeRows(outletAuditRows), [outletAuditRows]);

  const summary = useMemo(() => {
    let totalSales = 0;
    let totalCogs = 0;
    let missingRecipeRowCount = 0;
    let openItemCount = 0;

    for (const r of outletAuditRows) {
      totalSales += Number(r.sales_amount ?? 0);
      if (r.total_cogs !== null && r.total_cogs !== undefined) {
        totalCogs += Number(r.total_cogs);
      }
      if (
        (r.cost_status === "missing_recipe" || r.cost_status === "zero_cost_recipe") &&
        !isManualBreakfastOrBanquetMenu(r.item_name)
      ) {
        missingRecipeRowCount += 1;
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
      missingRecipeCount: missingMenuGroups.length,
      missingRecipeRowCount,
      openItemCount,
    };
  }, [outletAuditRows, missingMenuGroups]);

  const hasAutoPostedOut = useMemo(
    () => consumptionRows.some((c) => c.posted_status === "posted"),
    [consumptionRows],
  );
  const isAutoPostActive = autoPostOutEnabled === true || (autoPostOutEnabled !== false && hasAutoPostedOut);

  const obsoleteMonthCodeSet = useMemo(() => {
    const s = new Set<string>(obsoleteEffectiveKeys);
    for (const a of obsoleteMonthAlerts) {
      if (a.item_code) {
        s.add(`${a.period_month.slice(0, 10)}|${a.item_code}`);
      }
    }
    return s;
  }, [obsoleteMonthAlerts, obsoleteEffectiveKeys]);

  const menusByItemCode = useMemo(() => {
    const byCode = new Map<string, Map<string, PosMenuConsumptionPart>>();
    for (const c of outletConsumptionRows) {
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
  }, [outletConsumptionRows]);

  const queryTerms = useMemo(
    () =>
      search
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [search],
  );

  const filteredMissingGroups = useMemo(() => {
    if (queryTerms.length === 0) return missingMenuGroups;
    return missingMenuGroups.filter((r) => {
      const hay = `${r.item_name} ${r.art_no} ${r.outlet_name} ${r.subgroup_name ?? ""}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [missingMenuGroups, queryTerms]);

  const storeQtyByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of outletConsumptionRows) {
      map.set(c.item_code, (map.get(c.item_code) ?? 0) + Number(c.qty_consumed ?? 0));
    }
    return map;
  }, [outletConsumptionRows]);

  const storeConsumptionCodeSet = useMemo(() => new Set(storeQtyByCode.keys()), [storeQtyByCode]);

  const storeObsoleteAlerts = useMemo(
    () =>
      filterObsoleteAlertsForStore(
        obsoleteAlerts,
        fixedStore,
        storeConsumptionCodeSet,
        Boolean(fixedStore && preset !== "month"),
      ),
    [obsoleteAlerts, fixedStore, storeConsumptionCodeSet, preset],
  );

  const menusForObsoleteAlert = (alert: VhpInventoryAuditAlertRow): PosMenuConsumptionPart[] => {
    const rangeMenus = alert.item_code ? menusByItemCode.get(alert.item_code) ?? [] : [];
    if (rangeMenus.length > 0) return rangeMenus;
    if (!fixedStore && selectedDeptNo === null) {
      return extractAlertMenus(alert);
    }
    return [];
  };

  const filteredObsoleteAlerts = useMemo(() => {
    return storeObsoleteAlerts.filter((a) => {
      const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]) : [];
      if (selectedOutletName && !outlets.some((o) => o.toLowerCase() === selectedOutletName.toLowerCase())) {
        return false;
      }
      if (queryTerms.length === 0) return true;
      const rangeMenus = a.item_code ? menusByItemCode.get(a.item_code) ?? [] : [];
      const menus = rangeMenus.length > 0 ? rangeMenus : !fixedStore && selectedDeptNo === null ? extractAlertMenus(a) : [];
      const menusText = menus.map((m) => m.itemName).join(" ");
      const hay = `${a.item_code ?? ""} ${a.item_name ?? ""} ${outlets.join(" ")} ${menusText}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [storeObsoleteAlerts, selectedOutletName, selectedDeptNo, fixedStore, queryTerms, menusByItemCode]);

  const effectiveActiveTable: ActiveTable =
    fixedStore && !userPickedTable && loadedOnce
      ? missingMenuGroups.length > 0
        ? "missing_recipe"
        : storeObsoleteAlerts.length > 0
          ? "obsolete_ingredients"
          : "consumption"
      : activeTable;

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

  function buildWaSummaryText(): string {
    const scopeLabel = fixedStore ? storeDisplayName(fixedStore) : selectedOutletName ?? "Semua Outlet";
    const periodLabel = `${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}`;
    if (effectiveActiveTable === "obsolete_ingredients") {
      const header = `*OUT Kasir & COGS (${scopeLabel}) - Bahan Kode Lama* (${periodLabel})\nTotal: ${filteredObsoleteAlerts.length} bahan`;
      const lines = filteredObsoleteAlerts.map((a, idx) => {
        const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
        const displayQty = fixedStore
          ? a.item_code
            ? (storeQtyByCode.get(a.item_code) ?? 0)
            : 0
          : a.sheet_qty;
        const qtyTxt = displayQty !== null ? `${fmtQty(displayQty)}${unit ? ` ${unit}` : ""}` : "-";
        return `${idx + 1}. ${a.item_code ?? "-"} - ${a.item_name ?? "-"} (perkiraan ${qtyTxt})`;
      });
      return [header, ...lines].join("\n");
    }
    const header = `*OUT Kasir & COGS (${scopeLabel}) - Menu Belum Punya Resep* (${periodLabel})\nTotal: ${filteredMissingGroups.length} menu`;
    const lines = filteredMissingGroups.map(
      (r, idx) =>
        `${idx + 1}. [${r.outlet_name}] #${r.art_no} ${r.item_name} (${fmtQty(r.qty_sold)} porsi, ${formatRp(r.sales_amount)})`,
    );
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

  const showCopyWa = effectiveActiveTable === "missing_recipe" || effectiveActiveTable === "obsolete_ingredients";
  const canCopyWa =
    (effectiveActiveTable === "missing_recipe" && filteredMissingGroups.length > 0) ||
    (effectiveActiveTable === "obsolete_ingredients" && filteredObsoleteAlerts.length > 0);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-800 text-white">
              <Utensils className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                {fixedStore ? `OUT Kasir & COGS · ${storeDisplayName(fixedStore)}` : "OUT Kasir & COGS"}
              </h2>
              <p className="text-sm text-slate-600">
                {fixedStore
                  ? `Penjualan kasir, modal bahan, menu belum punya resep, dan bahan keluar yang ditahan khusus ${storeDisplayName(fixedStore)} (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`
                  : `Ringkasan penjualan kasir, modal bahan, daftar menu tanpa resep, dan perkiraan bahan keluar dari VHP (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center rounded-full px-3.5 py-1.5 text-xs font-bold ${
              isAutoPostActive
                ? "border border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border border-blue-200 bg-blue-50 text-blue-900"
            }`}
          >
            {isAutoPostActive ? "Potong OUT Otomatis Aktif" : "Mode Pratinjau · Selaras Alur VHP"}
          </span>
        </div>

        {/* Saringan waktu, outlet, pencarian, & Hitung Ulang */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "today", label: "Hari Ini" },
                { id: "7d", label: "7 Hari" },
                { id: "month", label: monthStartPresetLabel(todayIso) },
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
                if (next) {
                  setCustomDate(next);
                  setFeedback(null);
                }
              }}
              aria-label="Pilih tanggal OUT kasir"
              className="min-h-11 w-40 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          )}

          {(!fixedStore || outletOptions.length > 1) && (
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
            {summary.missingRecipeRowCount > summary.missingRecipeCount && (
              <p className="mt-0.5 text-xs font-medium text-amber-900">
                {`dari ${summary.missingRecipeRowCount.toLocaleString("id-ID")} catatan penjualan harian`}
              </p>
            )}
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

      {storeObsoleteAlerts.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/80 px-4 py-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-bold text-amber-950">
                  {`Bahan Resep Pakai Kode Lama / Stok 0 di VHP (${storeObsoleteAlerts.length} bahan)`}
                  {obsoleteEffectiveMonth && (
                    <span className="ml-2 inline-block rounded-full bg-amber-200/80 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                      {`Acuan audit VHP: ${formatAuditPeriodShort(obsoleteEffectiveMonth)}`}
                    </span>
                  )}
                </h3>
                <p className="mt-0.5 text-xs text-amber-900">
                  {readOnly
                    ? isAutoPostActive
                      ? "Potong stok otomatis untuk kode lama ini ditahan agar tidak membuat stok minus; perbarui kode bahan di resep VHP agar pemotongan stok bisa dihitung ulang oleh tim."
                      : "Stok bahan ini 0 di seluruh gudang VHP; perbarui kode bahan di resep VHP agar pemotongan stok bisa dihitung ulang oleh tim."
                    : isAutoPostActive
                      ? "Potong stok otomatis untuk kode lama ini ditahan agar tidak membuat stok minus; perbarui kode bahan di resep VHP lalu tekan Hitung Ulang."
                      : "Stok bahan ini 0 di seluruh gudang VHP; perbarui kode bahan di resep VHP lalu tekan Hitung Ulang."}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setUserPickedTable(true);
                setActiveTable("obsolete_ingredients");
              }}
              className="shrink-0 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
            >
              Lihat di Tab Bahan Kode Lama
            </button>
          </div>
        </div>
      )}

      {/* Pemilih 3 bagian: Menu Tanpa Resep, Bahan Kode Lama, & Pemakaian Bahan OUT */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setUserPickedTable(true);
              setActiveTable("missing_recipe");
            }}
            aria-pressed={effectiveActiveTable === "missing_recipe"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              effectiveActiveTable === "missing_recipe" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ChefHat className="h-4 w-4" aria-hidden="true" />
            {`Menu Belum Punya Resep (${filteredMissingGroups.length})`}
          </button>
          <button
            type="button"
            onClick={() => {
              setUserPickedTable(true);
              setActiveTable("obsolete_ingredients");
            }}
            aria-pressed={effectiveActiveTable === "obsolete_ingredients"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              effectiveActiveTable === "obsolete_ingredients"
                ? "bg-navy-800 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            {`Bahan Kode Lama (${filteredObsoleteAlerts.length})`}
          </button>
          <button
            type="button"
            onClick={() => {
              setUserPickedTable(true);
              setActiveTable("consumption");
            }}
            aria-pressed={effectiveActiveTable === "consumption"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              effectiveActiveTable === "consumption" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-4 w-4" aria-hidden="true" />
            {`Pemakaian Bahan dari Kasir (${filteredConsumptionRows.length})`}
          </button>
        </div>
        <div className="flex items-center gap-2">
          {showCopyWa && (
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
          )}
          {pending && <span className="text-xs font-semibold text-slate-500">Memuat data...</span>}
        </div>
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
      ) : effectiveActiveTable === "missing_recipe" ? (
        <div className="space-y-3">
          {filteredMissingGroups.length === 0 ? (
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
                      <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Tanggal Terjual</th>
                      <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Outlet</th>
                      <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Menu</th>
                      <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Porsi Terjual</th>
                      <th className="w-40 px-3 py-3 text-right text-sm font-bold text-slate-800">Nilai Penjualan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredMissingGroups.map((r, idx) => {
                      const dateLabel = formatGroupedSaleDates(r.sale_dates);
                      return (
                        <tr
                          key={`${r.dept_no}-${r.art_no}`}
                          className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                        >
                          <td
                            title={dateLabel.fullText}
                            className="whitespace-nowrap px-3 py-2.5 text-sm font-medium text-slate-700"
                          >
                            {dateLabel.shortText}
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
                      );
                    })}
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
      ) : effectiveActiveTable === "obsolete_ingredients" ? (
        filteredObsoleteAlerts.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
            Tidak ada bahan resep berkode lama (stok 0 di VHP) pada bulan dan saringan ini.
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse text-left">
                <thead className="border-b-2 border-slate-200 bg-slate-100">
                  <tr className="divide-x divide-slate-200">
                    <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                    <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Bahan di Resep</th>
                    <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Outlet Terkait</th>
                    <th className="w-60 px-3 py-3 text-sm font-bold text-slate-800">Dipakai di Menu Apa</th>
                    <th className="w-36 px-3 py-3 text-right text-sm font-bold text-slate-800">Perkiraan Terpakai</th>
                    <th className="w-40 px-3 py-3 text-center text-sm font-bold text-slate-800">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredObsoleteAlerts.map((a, idx) => {
                    const outlets = Array.isArray(a.details?.outlets) ? (a.details.outlets as string[]) : [];
                    const unit = typeof a.details?.unit === "string" ? a.details.unit : "";
                    const menuSummary = formatMenuBreakdownSummary(menusForObsoleteAlert(a));
                    const displayQty = fixedStore
                      ? (a.item_code ? (storeQtyByCode.get(a.item_code) ?? 0) : 0)
                      : a.sheet_qty;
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
                          {displayQty !== null ? `${fmtQty(displayQty)}${unit ? ` ${unit}` : ""}` : "-"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-center">
                          <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900">
                            {isAutoPostActive ? "Ditahan (Kode Lama)" : "Kode Lama (Stok 0)"}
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
                  const status = consumptionStatusMeta(c.posted_status, {
                    isObsolete: obsoleteMonthCodeSet.has(`${c.period_month.slice(0, 10)}|${c.item_code}`),
                  });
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
