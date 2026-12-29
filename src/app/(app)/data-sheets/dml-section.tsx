"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  Search,
  X,
} from "lucide-react";
import { DataTable, type Column, type DataTableSort } from "@/components/ui/data-table";
import { buildClientXlsxBytes, downloadClientXlsx } from "@/lib/export/client-xlsx";
import { formatRp } from "@/lib/format-currency";
import { formatDateID, formatDateTimeID, rangeText, todayISO } from "@/lib/format-date";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import {
  buildDmlOutletDetailSheet,
  buildDmlOutletsSummarySheet,
  buildDmlOutsideSheet,
  buildDmlReconcileSheet,
  collectDmlSupplierOptions,
  describeDmlSupplierFilter,
  dmlItemStatusRank,
  formatDmlStatusLabel,
  getDmlOutsideSortValue,
  getDmlReconcileSortValue,
  getOutsideItemVhpSuppliers,
  getReconcileItemVhpSuppliers,
  isDmlSupplierFilterActive,
  matchesDmlSupplierFilter,
  sortDmlOutsideItems,
  sortDmlReconcileItems,
  type DmlOutsideSort,
  type DmlReconcileSort,
  type DmlSupplierFilterRule,
} from "@/lib/sheets/dml-table-export";
import {
  computeDmlVhpWindow,
  DML_GOOGLE_SHEET_MIN_DATE,
  dmlMatchStatusLabel,
  isDmlOnlinePurchaseChannel,
  reconcileDmlWithVhpPurchases,
  type DmlLateTrackedPurchase,
  type DmlOutsidePurchaseItem,
  type DmlReconciledItem,
  type DmlVhpMatchStatus,
  type DmlVhpWindowData,
} from "@/lib/sheets/dml-vhp-compare";
import type { DmlLineRow, DmlSheetSummary } from "@/lib/sheets/queries";
import { DmlSupplierFilterButton } from "./dml-supplier-filter";

type ActiveDmlView = "reconcile" | "outside" | "outlets";
type StatusFilter = "all" | DmlVhpMatchStatus | "late_tracked";
type OutletDetailStatusFilter = "all" | "purchased" | "unpurchased";

interface OutletDetailItemRow {
  rowKey: string;
  itemCode: string | null;
  itemName: string;
  dmlUnit: string | null;
  outletQtyReq: number | null;
  outletTotal: number | null;
  channel: string | null;
  note: string | null;
  isOnline: boolean;
  totalDmlQty: number | null;
  sharedOutletCount: number;
  vhpQty: number;
  vhpUnit: string | null;
  vhpClosedAmount: number | null;
  vhpLiveRowsWithoutAmount: number;
  vhpDates: string[];
  vhpSuppliers: string[];
  status: DmlVhpMatchStatus;
  unitMismatch: boolean;
  lateTracked: DmlLateTrackedPurchase | null;
}

const PILL = "min-h-10 rounded-lg px-3.5 py-2 text-sm font-bold transition";
const pill = (on: boolean) =>
  `${PILL} ${on ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:bg-white/70 hover:text-slate-900"}`;

function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function statusBadgeClass(status: DmlVhpMatchStatus, lateTracked?: DmlLateTrackedPurchase | null): string {
  if (status === "unpurchased" && lateTracked) {
    return "bg-indigo-100 text-indigo-900";
  }
  switch (status) {
    case "matched_exact":
      return "bg-emerald-100 text-emerald-900";
    case "matched_less":
      return "bg-amber-100 text-amber-900";
    case "matched_more":
      return "bg-sky-100 text-sky-900";
    case "unpurchased":
      return "bg-slate-100 text-slate-700";
  }
}

/**
 * DML (Daily Market List) berbasis Google Sheet (mulai 13/12/2026) yang dicocokkan langsung
 * terhadap pembelian sistem VHP pada jendela H+1 s.d. H+5 hari (mis. DML 13/12 -> VHP 14–18/12).
 */
export function DmlSection({
  sheets,
  selected,
  lines,
  vhpPurchases = null,
  syncedAt,
  todayIso,
  canEdit = false,
  readOnly = false,
}: {
  sheets: DmlSheetSummary[];
  selected: DmlSheetSummary | undefined;
  lines: DmlLineRow[];
  vhpPurchases?: DmlVhpWindowData | null;
  syncedAt?: string | null;
  auditLogs?: SheetAuditLogsResult;
  todayIso?: string;
  canEdit?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [activeView, setActiveView] = useState<ActiveDmlView>("reconcile");
  const [statusFilterSelection, setStatusFilterSelection] = useState<{ sheet: string; status: StatusFilter }>({
    sheet: "",
    status: "all",
  });
  const [onlineOnlySelection, setOnlineOnlySelection] = useState<{ sheet: string; enabled: boolean }>({
    sheet: "",
    enabled: false,
  });
  const [outletFilterSelection, setOutletFilterSelection] = useState<{ sheet: string; outlet: string }>({
    sheet: "",
    outlet: "ALL",
  });
  const [supplierFilterSelection, setSupplierFilterSelection] = useState<{
    sheet: string;
    rule: DmlSupplierFilterRule | undefined;
  }>({
    sheet: "",
    rule: undefined,
  });
  const [reconcileSortSelection, setReconcileSortSelection] = useState<{
    sheet: string;
    sort: DmlReconcileSort | null;
  }>({
    sheet: "",
    sort: null,
  });
  const [outsideSupplierFilterSelection, setOutsideSupplierFilterSelection] = useState<{
    sheet: string;
    rule: DmlSupplierFilterRule | undefined;
  }>({
    sheet: "",
    rule: undefined,
  });
  const [outsideSortSelection, setOutsideSortSelection] = useState<{
    sheet: string;
    sort: DmlOutsideSort | null;
  }>({
    sheet: "",
    sort: null,
  });
  const [outletDetailSupplierFilterSelection, setOutletDetailSupplierFilterSelection] = useState<{
    sheet: string;
    outlet: string;
    rule: DmlSupplierFilterRule | undefined;
  }>({
    sheet: "",
    outlet: "",
    rule: undefined,
  });
  const [expandedOutletSelection, setExpandedOutletSelection] = useState<{ sheet: string; outlet: string | null }>({
    sheet: "",
    outlet: null,
  });
  const [outletDetailFilter, setOutletDetailFilter] = useState<OutletDetailStatusFilter>("all");
  const [search, setSearch] = useState("");
  const [outsideSearch, setOutsideSearch] = useState("");
  const [compareName, setCompareName] = useState("");
  const [copiedWa, setCopiedWa] = useState(false);

  const effectiveToday = todayIso ?? todayISO();
  const currentSheetKey = selected?.sheet_name ?? "";
  const statusFilter: StatusFilter =
    statusFilterSelection.sheet === currentSheetKey ? statusFilterSelection.status : "all";
  const setStatusFilter = (status: StatusFilter) =>
    setStatusFilterSelection({ sheet: currentSheetKey, status });
  const onlineOnly: boolean =
    onlineOnlySelection.sheet === currentSheetKey ? onlineOnlySelection.enabled : false;
  const toggleOnlineOnly = () =>
    setOnlineOnlySelection((prev) => ({
      sheet: currentSheetKey,
      enabled: prev.sheet === currentSheetKey ? !prev.enabled : true,
    }));

  const pickSheet = (name: string) =>
    startTransition(() => router.push(`/data-sheets?dml=${encodeURIComponent(name)}&tab=dml`, { scroll: false }));

  const vhpWindow = useMemo(() => {
    if (!selected) return null;
    if (vhpPurchases) return { dateFrom: vhpPurchases.dateFrom, dateTo: vhpPurchases.dateTo };
    return computeDmlVhpWindow(selected.list_date);
  }, [selected, vhpPurchases]);

  const reconciliation = useMemo(() => {
    if (!selected) return null;
    return reconcileDmlWithVhpPurchases({
      listDate: selected.list_date,
      dmlLines: lines,
      vhpPurchases: vhpPurchases?.rows ?? [],
      windowOverride: vhpWindow ?? undefined,
      lateVhpPurchases: vhpPurchases?.lateRows ?? [],
      lateWindowOverride:
        vhpPurchases?.lateTrackingFrom && vhpPurchases?.lateTrackingTo
          ? { dateFrom: vhpPurchases.lateTrackingFrom, dateTo: vhpPurchases.lateTrackingTo }
          : undefined,
    });
  }, [selected, lines, vhpPurchases, vhpWindow]);

  const outletNames = useMemo(() => {
    if (!reconciliation) return [];
    return reconciliation.outlets.map((o) => o.outlet);
  }, [reconciliation]);

  const activeOutletFilter =
    outletFilterSelection.sheet === currentSheetKey &&
    (outletFilterSelection.outlet === "ALL" || outletNames.includes(outletFilterSelection.outlet))
      ? outletFilterSelection.outlet
      : "ALL";
  const setOutletFilter = (outlet: string) => setOutletFilterSelection({ sheet: currentSheetKey, outlet });

  const activeSupplierFilter: DmlSupplierFilterRule | undefined =
    supplierFilterSelection.sheet === currentSheetKey ? supplierFilterSelection.rule : undefined;
  const setSupplierFilter = (rule: DmlSupplierFilterRule | undefined) =>
    setSupplierFilterSelection({ sheet: currentSheetKey, rule });

  const activeReconcileSort: DmlReconcileSort | null =
    reconcileSortSelection.sheet === currentSheetKey ? reconcileSortSelection.sort : null;
  const setReconcileSort = (sort: DmlReconcileSort | null) =>
    setReconcileSortSelection({ sheet: currentSheetKey, sort });

  const activeOutsideSupplierFilter: DmlSupplierFilterRule | undefined =
    outsideSupplierFilterSelection.sheet === currentSheetKey ? outsideSupplierFilterSelection.rule : undefined;
  const setOutsideSupplierFilter = (rule: DmlSupplierFilterRule | undefined) =>
    setOutsideSupplierFilterSelection({ sheet: currentSheetKey, rule });

  const activeOutsideSort: DmlOutsideSort | null =
    outsideSortSelection.sheet === currentSheetKey ? outsideSortSelection.sort : null;
  const setOutsideSort = (sort: DmlOutsideSort | null) =>
    setOutsideSortSelection({ sheet: currentSheetKey, sort });

  const compareSheet = useMemo(
    () => sheets.find((s) => s.sheet_name === compareName && s.sheet_name !== selected?.sheet_name) ?? null,
    [sheets, compareName, selected],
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

  // Hitung jumlah per status mengikuti filter outlet + pencarian agar angka di tombol saringan selalu jujur.
  const outletAndSearchItems = useMemo(() => {
    if (!reconciliation) return [];
    return reconciliation.items.filter((item) => {
      if (activeOutletFilter !== "ALL" && !item.outletNames.includes(activeOutletFilter)) {
        return false;
      }
      if (queryTerms.length === 0) return true;
      const hay = [
        item.itemCode ?? "",
        item.itemName,
        item.vhpDescription ?? "",
        ...item.outletNames,
        ...item.dmlChannels,
        ...item.vhpSuppliers,
        ...(item.lateTracked?.suppliers ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [reconciliation, activeOutletFilter, queryTerms]);

  const onlineItemCount = useMemo(
    () => outletAndSearchItems.filter((item) => item.isOnline).length,
    [outletAndSearchItems],
  );

  const channelScopedItems = useMemo(
    () => (onlineOnly ? outletAndSearchItems.filter((item) => item.isOnline) : outletAndSearchItems),
    [outletAndSearchItems, onlineOnly],
  );

  const reconcileSupplierOptions = useMemo(
    () => collectDmlSupplierOptions(channelScopedItems.map(getReconcileItemVhpSuppliers)),
    [channelScopedItems],
  );

  const supplierScopedItems = useMemo(() => {
    if (!isDmlSupplierFilterActive(activeSupplierFilter)) return channelScopedItems;
    return channelScopedItems.filter((item) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(item), activeSupplierFilter),
    );
  }, [channelScopedItems, activeSupplierFilter]);

  const statusCounts = useMemo(() => {
    const counts = {
      all: supplierScopedItems.length,
      matched_exact: 0,
      matched_less: 0,
      matched_more: 0,
      unpurchased: 0,
      late_tracked: 0,
    };
    for (const item of supplierScopedItems) {
      counts[item.status] += 1;
      if (item.status === "unpurchased" && item.lateTracked) {
        counts.late_tracked += 1;
      }
    }
    return counts;
  }, [supplierScopedItems]);

  const filteredReconcileItems = useMemo(() => {
    const scoped =
      statusFilter === "all"
        ? supplierScopedItems
        : statusFilter === "late_tracked"
          ? supplierScopedItems.filter((item) => item.status === "unpurchased" && item.lateTracked !== null)
          : supplierScopedItems.filter((item) => item.status === statusFilter);
    return [...scoped].sort(
      (a, b) =>
        dmlItemStatusRank(a.status, a.lateTracked) - dmlItemStatusRank(b.status, b.lateTracked) ||
        b.dmlTotal - a.dmlTotal ||
        a.itemName.localeCompare(b.itemName, "id"),
    );
  }, [supplierScopedItems, statusFilter]);

  const sortedReconcileItems = useMemo(
    () => sortDmlReconcileItems(filteredReconcileItems, activeReconcileSort),
    [filteredReconcileItems, activeReconcileSort],
  );

  const outsideQueryTerms = useMemo(
    () =>
      outsideSearch
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [outsideSearch],
  );

  const outsideSearchItems = useMemo(() => {
    if (!reconciliation) return [];
    if (outsideQueryTerms.length === 0) return reconciliation.outsideDml;
    return reconciliation.outsideDml.filter((item) => {
      const hay = [item.artNo, item.description, ...item.suppliers, ...item.docs].join(" ").toLowerCase();
      return outsideQueryTerms.every((t) => hay.includes(t));
    });
  }, [reconciliation, outsideQueryTerms]);

  const outsideSupplierOptions = useMemo(
    () => collectDmlSupplierOptions(outsideSearchItems.map(getOutsideItemVhpSuppliers)),
    [outsideSearchItems],
  );

  const filteredOutsideItems = useMemo(() => {
    if (!isDmlSupplierFilterActive(activeOutsideSupplierFilter)) return outsideSearchItems;
    return outsideSearchItems.filter((item) =>
      matchesDmlSupplierFilter(getOutsideItemVhpSuppliers(item), activeOutsideSupplierFilter),
    );
  }, [outsideSearchItems, activeOutsideSupplierFilter]);

  const sortedOutsideItems = useMemo(
    () => sortDmlOutsideItems(filteredOutsideItems, activeOutsideSort),
    [filteredOutsideItems, activeOutsideSort],
  );

  // Hari ke-5 (T+5, mis. tgl 18) belum tutup hari VHP, sehingga periode baru selesai setelah melewati T+5.
  const isWindowInProgress = Boolean(vhpWindow && effectiveToday <= vhpWindow.dateTo);

  const expandedOutlet =
    expandedOutletSelection.sheet === currentSheetKey &&
    expandedOutletSelection.outlet &&
    outletNames.includes(expandedOutletSelection.outlet)
      ? expandedOutletSelection.outlet
      : null;

  const toggleOutletExpand = (outlet: string) => {
    setOutletDetailFilter("all");
    setOutletDetailSupplierFilterSelection({ sheet: currentSheetKey, outlet, rule: undefined });
    setExpandedOutletSelection((prev) => ({
      sheet: currentSheetKey,
      outlet: prev.sheet === currentSheetKey && prev.outlet === outlet ? null : outlet,
    }));
  };

  const activeOutletDetailSupplierFilter: DmlSupplierFilterRule | undefined =
    expandedOutlet &&
    outletDetailSupplierFilterSelection.sheet === currentSheetKey &&
    outletDetailSupplierFilterSelection.outlet === expandedOutlet
      ? outletDetailSupplierFilterSelection.rule
      : undefined;
  const setOutletDetailSupplierFilter = (outlet: string, rule: DmlSupplierFilterRule | undefined) =>
    setOutletDetailSupplierFilterSelection({ sheet: currentSheetKey, outlet, rule });

  const itemsByOutlet = useMemo(() => {
    const map = new Map<string, OutletDetailItemRow[]>();
    if (!reconciliation) return map;
    for (const item of reconciliation.items) {
      for (const share of item.outlets) {
        const list = map.get(share.outlet) ?? [];
        list.push({
          rowKey: `${item.key}#${share.rowNo}`,
          itemCode: item.itemCode,
          itemName: item.itemName,
          dmlUnit: item.dmlUnit,
          outletQtyReq: share.qtyReq,
          outletTotal: share.total,
          channel: share.channel,
          note: share.note,
          isOnline: isDmlOnlinePurchaseChannel([share.channel]),
          totalDmlQty: item.dmlQty,
          sharedOutletCount: item.outlets.length,
          vhpQty: item.vhpQty,
          vhpUnit: item.vhpUnit,
          vhpClosedAmount: item.vhpClosedAmount,
          vhpLiveRowsWithoutAmount: item.vhpLiveRowsWithoutAmount,
          vhpDates: item.vhpDates,
          vhpSuppliers: item.vhpSuppliers,
          status: item.status,
          unitMismatch: item.unitMismatch,
          lateTracked: item.lateTracked,
        });
        map.set(share.outlet, list);
      }
    }
    for (const [outlet, list] of map.entries()) {
      list.sort(
        (a, b) =>
          dmlItemStatusRank(a.status, a.lateTracked) - dmlItemStatusRank(b.status, b.lateTracked) ||
          (b.outletTotal ?? 0) - (a.outletTotal ?? 0) ||
          a.itemName.localeCompare(b.itemName, "id"),
      );
      map.set(outlet, list);
    }
    return map;
  }, [reconciliation]);

  const reconcileColumns = useMemo<Column<DmlReconciledItem>[]>(
    () => [
      {
        key: "item",
        header: "Barang & Outlet",
        sort: (r) => getDmlReconcileSortValue(r, "item"),
        render: (r) => {
          const isShared = r.outlets.length > 1;
          return (
            <div className="min-w-[230px] space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-900">{r.itemName}</span>
                {r.itemCode ? (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
                    {r.itemCode}
                  </span>
                ) : (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">
                    Tanpa kode VHP
                  </span>
                )}
                {r.isOnline && (
                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs font-semibold text-sky-900">
                    Online
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                <span>
                  {r.outlets.map((o) => `${o.outlet} (${fmtQty(o.qtyReq)})`).join(" · ")}
                </span>
                {r.dmlChannels.length > 0 && (
                  <span className="text-slate-500">· {r.dmlChannels.join(", ")}</span>
                )}
              </div>
              {r.dmlNotes.length > 0 && (
                <p className="max-w-[340px] truncate text-xs text-slate-500" title={r.dmlNotes.join(" · ")}>
                  {`Ket.: ${r.dmlNotes.join(" · ")}`}
                </p>
              )}
              {activeOutletFilter !== "ALL" && isShared && (
                <p className="text-xs font-medium text-sky-800">
                  Pembelian VHP digabung lintas {r.outlets.length} outlet peminta.
                </p>
              )}
            </div>
          );
        },
      },
      {
        key: "dmlQty",
        header: "Diminta DML",
        align: "right",
        sort: (r) => getDmlReconcileSortValue(r, "dmlQty"),
        render: (r) => (
          <div className="whitespace-nowrap">
            <div className="font-bold tabular-nums text-slate-900">
              {`${fmtQty(r.dmlQty)}${r.dmlUnit ? ` ${r.dmlUnit}` : ""}`}
            </div>
            <div className="text-xs tabular-nums text-slate-500">
              {formatRp(Math.round(r.dmlTotal))}
            </div>
          </div>
        ),
      },
      {
        key: "vhpQty",
        header: "Dibeli VHP",
        align: "right",
        sort: (r) => getDmlReconcileSortValue(r, "vhpQty"),
        render: (r) =>
          r.vhpQty > 0 ? (
            <div className="whitespace-nowrap">
              <div className="font-bold tabular-nums text-emerald-900">
                {`${fmtQty(r.vhpQty)}${r.vhpUnit ? ` ${r.vhpUnit}` : r.dmlUnit ? ` ${r.dmlUnit}` : ""}`}
              </div>
              {r.unitMismatch && r.dmlUnit && (
                <div className="text-xs font-medium text-amber-800">
                  {`Satuan sheet: ${r.dmlUnit}`}
                </div>
              )}
              <div className="text-xs tabular-nums text-slate-500">
                {r.vhpClosedAmount !== null
                  ? r.vhpLiveRowsWithoutAmount > 0
                    ? `${formatRp(Math.round(r.vhpClosedAmount))} + berjalan`
                    : formatRp(Math.round(r.vhpClosedAmount))
                  : "Menunggu tutup hari"}
              </div>
            </div>
          ) : (
            <span className="text-slate-400">-</span>
          ),
      },
      {
        key: "diff",
        header: "Selisih",
        align: "right",
        sort: (r) => getDmlReconcileSortValue(r, "diff"),
        render: (r) => {
          if (r.status === "unpurchased") {
            return <span className="tabular-nums text-slate-400">-</span>;
          }
          if (r.status === "matched_exact") {
            return <span className="font-bold tabular-nums text-emerald-700">0</span>;
          }
          if (r.qtyDiff === null) return <span className="text-slate-400">-</span>;
          const sign = r.qtyDiff > 0 ? "+" : "-";
          const tone = r.qtyDiff > 0 ? "text-sky-800" : "text-amber-800";
          return (
            <span className={`whitespace-nowrap font-bold tabular-nums ${tone}`}>
              {`${sign}${fmtQty(Math.abs(r.qtyDiff))}`}
            </span>
          );
        },
      },
      {
        key: "vhpInfo",
        header: "Tanggal & Supplier VHP",
        headerAction: (
          <DmlSupplierFilterButton
            label="Supplier VHP"
            variant="icon"
            rule={activeSupplierFilter}
            options={reconcileSupplierOptions}
            supplierSortDir={activeReconcileSort?.key === "vhpSupplier" ? activeReconcileSort.dir : null}
            onChangeRule={setSupplierFilter}
            onChangeSupplierSort={(dir) =>
              setReconcileSort(dir ? { key: "vhpSupplier", dir } : null)
            }
          />
        ),
        sort: (r) => getDmlReconcileSortValue(r, "vhpInfo"),
        render: (r) =>
          r.vhpDates.length > 0 ? (
            <div className="min-w-[160px] space-y-0.5">
              <div className="text-sm font-semibold tabular-nums text-slate-800">
                {r.vhpDates.map((d) => formatDateID(d)).join(", ")}
              </div>
              <div className="text-xs text-slate-600">
                {r.vhpSuppliers.length > 0 ? r.vhpSuppliers.join(", ") : "-"}
              </div>
            </div>
          ) : r.lateTracked ? (
            <div className="min-w-[175px] space-y-0.5">
              <div className="text-sm font-semibold tabular-nums text-indigo-900">
                {`Masuk ${formatDateID(r.lateTracked.firstDate)}`}
              </div>
              <div className="text-xs text-slate-600">
                {`${fmtQty(r.lateTracked.qty)}${r.lateTracked.unit ? ` ${r.lateTracked.unit}` : r.dmlUnit ? ` ${r.dmlUnit}` : ""}${r.lateTracked.suppliers.length > 0 ? ` · ${r.lateTracked.suppliers.join(", ")}` : ""}`}
              </div>
              {r.lateTracked.dates.length > 1 && (
                <div className="text-[11px] text-slate-500">
                  {`+${r.lateTracked.dates.length - 1} tgl susulan lain`}
                </div>
              )}
            </div>
          ) : (
            <span className="text-sm text-slate-400">Belum ada transaksi</span>
          ),
      },
      {
        key: "status",
        header: "Status",
        sort: (r) => getDmlReconcileSortValue(r, "status"),
        render: (r) => (
          <span
            className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${statusBadgeClass(r.status, r.lateTracked)}`}
          >
            {formatDmlStatusLabel(r.status, r.lateTracked, selected?.list_date)}
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeOutletFilter, selected?.list_date, activeSupplierFilter, reconcileSupplierOptions, activeReconcileSort, currentSheetKey],
  );

  const outsideColumns = useMemo<Column<DmlOutsidePurchaseItem>[]>(
    () => [
      {
        key: "code",
        header: "Kode VHP",
        sort: (r) => getDmlOutsideSortValue(r, "code"),
        render: (r) => <span className="font-mono text-sm font-bold text-slate-900">{r.artNo}</span>,
      },
      {
        key: "desc",
        header: "Nama Barang",
        sort: (r) => getDmlOutsideSortValue(r, "desc"),
        render: (r) => <span className="font-semibold text-slate-900">{r.description}</span>,
      },
      {
        key: "dates",
        header: "Tanggal Beli",
        sort: (r) => getDmlOutsideSortValue(r, "dates"),
        render: (r) => (
          <span className="whitespace-nowrap text-sm tabular-nums text-slate-700">
            {r.dates.map((d) => formatDateID(d)).join(", ")}
          </span>
        ),
      },
      {
        key: "supplier",
        header: "Supplier VHP",
        headerAction: (
          <DmlSupplierFilterButton
            label="Supplier VHP"
            variant="icon"
            rule={activeOutsideSupplierFilter}
            options={outsideSupplierOptions}
            supplierSortDir={activeOutsideSort?.key === "supplier" ? activeOutsideSort.dir : null}
            onChangeRule={setOutsideSupplierFilter}
            onChangeSupplierSort={(dir) =>
              setOutsideSort(dir ? { key: "supplier", dir } : null)
            }
          />
        ),
        sort: (r) => getDmlOutsideSortValue(r, "supplier"),
        render: (r) => <span className="text-sm text-slate-700">{r.suppliers.join(", ") || "-"}</span>,
      },
      {
        key: "qty",
        header: "Jumlah Dibeli",
        align: "right",
        sort: (r) => getDmlOutsideSortValue(r, "qty"),
        render: (r) => (
          <span className="whitespace-nowrap font-bold tabular-nums text-slate-900">
            {`${fmtQty(r.vhpQty)}${r.unit ? ` ${r.unit}` : ""}`}
          </span>
        ),
      },
      {
        key: "amount",
        header: "Nilai VHP",
        align: "right",
        sort: (r) => getDmlOutsideSortValue(r, "amount"),
        render: (r) =>
          r.vhpClosedAmount !== null ? (
            <span className="whitespace-nowrap font-bold tabular-nums text-amber-800">
              {r.vhpLiveRowsWithoutAmount > 0
                ? `${formatRp(Math.round(r.vhpClosedAmount))} + berjalan`
                : formatRp(Math.round(r.vhpClosedAmount))}
            </span>
          ) : (
            <span className="text-xs font-medium text-sky-700">Menunggu tutup hari</span>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeOutsideSupplierFilter, outsideSupplierOptions, activeOutsideSort, currentSheetKey],
  );

  const outletRows = useMemo(() => {
    if (!reconciliation || !selected) return [];
    return reconciliation.outlets.map((o) => {
      const other = compareSheet?.outlets.find((x) => x.outlet === o.outlet);
      return {
        ...o,
        otherTotal: other?.total ?? 0,
      };
    });
  }, [reconciliation, selected, compareSheet]);

  const summary = reconciliation?.summary ?? null;
  const exactSharePct =
    summary && summary.dmlUniqueItemCount > 0
      ? Math.round((summary.exactCount / summary.dmlUniqueItemCount) * 1000) / 10
      : 0;
  const partialSharePct =
    summary && summary.dmlUniqueItemCount > 0
      ? Math.round(((summary.lessCount + summary.moreCount) / summary.dmlUniqueItemCount) * 1000) / 10
      : 0;

  const expandedOutletSupplierScopedItems = useMemo(() => {
    if (!expandedOutlet) return [];
    const allDeptItems = itemsByOutlet.get(expandedOutlet) ?? [];
    if (!isDmlSupplierFilterActive(activeOutletDetailSupplierFilter)) return allDeptItems;
    return allDeptItems.filter((it) =>
      matchesDmlSupplierFilter(getReconcileItemVhpSuppliers(it), activeOutletDetailSupplierFilter),
    );
  }, [expandedOutlet, itemsByOutlet, activeOutletDetailSupplierFilter]);

  const expandedOutletVisibleItems = useMemo(() => {
    if (outletDetailFilter === "purchased") {
      return expandedOutletSupplierScopedItems.filter((it) => it.status !== "unpurchased");
    }
    if (outletDetailFilter === "unpurchased") {
      return expandedOutletSupplierScopedItems.filter((it) => it.status === "unpurchased");
    }
    return expandedOutletSupplierScopedItems;
  }, [expandedOutletSupplierScopedItems, outletDetailFilter]);

  const reconcileResetPageKey = useMemo(
    () =>
      JSON.stringify([
        currentSheetKey,
        statusFilter,
        onlineOnly,
        activeOutletFilter,
        activeSupplierFilter ?? null,
        search.trim().toLowerCase(),
        activeReconcileSort ?? null,
      ]),
    [
      currentSheetKey,
      statusFilter,
      onlineOnly,
      activeOutletFilter,
      activeSupplierFilter,
      search,
      activeReconcileSort,
    ],
  );

  const outsideResetPageKey = useMemo(
    () =>
      JSON.stringify([
        currentSheetKey,
        activeOutsideSupplierFilter ?? null,
        outsideSearch.trim().toLowerCase(),
        activeOutsideSort ?? null,
      ]),
    [currentSheetKey, activeOutsideSupplierFilter, outsideSearch, activeOutsideSort],
  );

  const exportRowCount =
    activeView === "reconcile"
      ? sortedReconcileItems.length
      : activeView === "outside"
        ? sortedOutsideItems.length
        : expandedOutlet
          ? expandedOutletVisibleItems.length
          : outletRows.length;

  function handleExportXlsx() {
    if (!selected || exportRowCount === 0) return;
    const dateTag = formatDateID(selected.list_date).replace(/\//g, "-");
    if (activeView === "reconcile") {
      const sheet = buildDmlReconcileSheet(sortedReconcileItems, selected.list_date);
      downloadClientXlsx(buildClientXlsxBytes(sheet), `DML_${dateTag}_Cocokkan_VHP.xlsx`);
      return;
    }
    if (activeView === "outside") {
      const sheet = buildDmlOutsideSheet(sortedOutsideItems, selected.list_date);
      downloadClientXlsx(buildClientXlsxBytes(sheet), `DML_${dateTag}_Di_Luar_DML.xlsx`);
      return;
    }
    if (expandedOutlet) {
      const sheet = buildDmlOutletDetailSheet(expandedOutlet, expandedOutletVisibleItems, selected.list_date);
      downloadClientXlsx(buildClientXlsxBytes(sheet), `DML_${dateTag}_Outlet_${expandedOutlet}.xlsx`);
      return;
    }
    const sheet = buildDmlOutletsSummarySheet(outletRows, selected.list_date, compareSheet?.list_date ?? null);
    downloadClientXlsx(buildClientXlsxBytes(sheet), `DML_${dateTag}_Per_Outlet.xlsx`);
  }

  async function handleCopyWa() {
    if (!selected || !reconciliation || !summary || !vhpWindow) return;
    const isReconcileView = activeView === "reconcile";
    const baseScope = isReconcileView && activeOutletFilter !== "ALL" ? activeOutletFilter : "Semua Outlet";
    const supplierSummary = isReconcileView ? describeDmlSupplierFilter(activeSupplierFilter) : null;
    const scopeParts = [baseScope];
    if (isReconcileView && onlineOnly) scopeParts.push("Belanja Online");
    if (supplierSummary) scopeParts.push(`Supplier: ${supplierSummary}`);
    const outletScope = scopeParts.join(" · ");
    const linesOut: string[] = [
      `*Ringkasan DML ${formatDateID(selected.list_date)}* (${outletScope})`,
      `Periode VHP: ${rangeText(vhpWindow.dateFrom, vhpWindow.dateTo)}`,
      `Sudah Dibeli: ${summary.purchasedItemCount}/${summary.dmlUniqueItemCount} barang | Belum Dibeli: ${summary.unpurchasedCount} barang${summary.lateTrackedCount > 0 ? ` (${summary.lateTrackedCount} masuk susulan)` : ""} | Di Luar DML: ${summary.outsideDmlCount} barang`,
    ];
    if (activeView === "outside") {
      linesOut.push(`\n*Di Luar DML (${sortedOutsideItems.length} barang)*`);
      sortedOutsideItems.forEach((it, idx) => {
        linesOut.push(
          `${idx + 1}. ${it.artNo} - ${it.description}: ${fmtQty(it.vhpQty)}${it.unit ? ` ${it.unit}` : ""}${it.suppliers.length > 0 ? ` (${it.suppliers.join(", ")})` : ""}`,
        );
      });
    } else if (activeView === "outlets") {
      const targetItems = reconciliation.items.filter((it) => it.status === "unpurchased");
      linesOut.push(`\n*Belum Dibeli di VHP (${targetItems.length} barang)*`);
      if (targetItems.length === 0) {
        linesOut.push("Semua barang pada lembar DML ini sudah tercatat.");
      } else {
        targetItems.forEach((it, idx) => {
          const outletsTxt = it.outlets.map((o) => `${o.outlet} ${fmtQty(o.qtyReq)}`).join(", ");
          const lateNote = it.lateTracked
            ? ` [masuk susulan ${formatDateID(it.lateTracked.firstDate)}]`
            : "";
          linesOut.push(
            `${idx + 1}. ${it.itemName} (${fmtQty(it.dmlQty)}${it.dmlUnit ? ` ${it.dmlUnit}` : ""}) - ${outletsTxt}${lateNote}`,
          );
        });
      }
    } else {
      const targetItems =
        statusFilter === "all" && !isDmlSupplierFilterActive(activeSupplierFilter)
          ? supplierScopedItems.filter((it) => it.status === "unpurchased")
          : sortedReconcileItems;
      const listTitle =
        statusFilter === "all" && !isDmlSupplierFilterActive(activeSupplierFilter)
          ? `Belum Dibeli di VHP (${targetItems.length} barang)`
          : statusFilter === "all"
            ? `Hasil Saringan (${targetItems.length} barang)`
            : statusFilter === "late_tracked"
              ? `Masuk Susulan (${targetItems.length} barang)`
              : `${dmlMatchStatusLabel(statusFilter)} (${targetItems.length} barang)`;
      linesOut.push(`\n*${listTitle}*`);
      if (targetItems.length === 0) {
        linesOut.push("Semua barang pada saringan ini sudah tercatat.");
      } else {
        targetItems.forEach((it, idx) => {
          const outletsTxt = it.outlets.map((o) => `${o.outlet} ${fmtQty(o.qtyReq)}`).join(", ");
          const lateNote = it.lateTracked
            ? ` [masuk susulan ${formatDateID(it.lateTracked.firstDate)}]`
            : "";
          linesOut.push(
            `${idx + 1}. ${it.itemName} (${fmtQty(it.dmlQty)}${it.dmlUnit ? ` ${it.dmlUnit}` : ""}) - ${outletsTxt}${lateNote}`,
          );
        });
      }
    }
    try {
      await navigator.clipboard?.writeText(linesOut.join("\n"));
      setCopiedWa(true);
      window.setTimeout(() => setCopiedWa(false), 2000);
    } catch {
      // Clipboard tidak tersedia.
    }
  }

  return (
    <div className="space-y-4" aria-busy={pending}>
      {/* Kartu kepala: sumber Google Sheet, periode pencocokan VHP, dan pemilih tanggal aktif */}
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-800 text-white">
            <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900">
                {selected ? `DML · ${formatDateID(selected.list_date)}` : "DML Pembelian Outlet"}
              </h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                Google Sheet
              </span>
            </div>
            <p className="mt-0.5 text-sm text-slate-600">
              Pencocokan daftar pengajuan belanja (Daily Market List) dari Google Sheet dengan pembelian aktual di VHP.
            </p>
          </div>
        </div>

        {/* Pemilih lembar tanggal DML (khusus Google Sheet mulai 13/12/2026) */}
        {sheets.length > 0 && selected && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3.5">
            <span className="text-sm font-semibold text-slate-600">
              {`Tanggal DML (mulai ${formatDateID(DML_GOOGLE_SHEET_MIN_DATE)}):`}
            </span>
            <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
              {sheets.map((s) => (
                <button
                  key={s.sheet_name}
                  type="button"
                  disabled={pending}
                  onClick={() => pickSheet(s.sheet_name)}
                  aria-pressed={s.sheet_name === selected.sheet_name}
                  className={pill(s.sheet_name === selected.sheet_name)}
                >
                  {formatDateID(s.list_date)}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Strip asal data: tanggal Google Sheet DML vs rentang pembelian VHP */}
        {selected && vhpWindow && summary && (
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 md:grid-cols-2">
            <div className="flex items-start gap-2.5">
              <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-navy-700" aria-hidden="true" />
              <div className="text-sm">
                <p className="font-bold text-slate-900">
                  {`Sumber Google Sheet · Tanggal ${formatDateID(selected.list_date)}`}
                </p>
                <p className="mt-0.5 text-slate-600">
                  {`Terakhir ditarik dari Google Sheet: ${syncedAt ? formatDateTimeID(syncedAt) : "Belum ada catatan tarik"}`}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 md:border-l md:border-slate-200 md:pl-4">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
              <div className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-bold text-slate-900">
                    {`Pembelian VHP · ${rangeText(vhpWindow.dateFrom, vhpWindow.dateTo)}`}
                  </p>
                  {isWindowInProgress ? (
                    <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-900">
                      Periode masih berjalan
                    </span>
                  ) : summary.vhpCoveredDates.length > 0 ? (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                      Periode selesai
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                      Belum ada transaksi VHP
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-slate-600">
                  {summary.vhpLatestPurchaseDate
                    ? `Data pembelian masuk s.d. ${formatDateID(summary.vhpLatestPurchaseDate)}`
                    : "Belum ada pembelian VHP tercatat pada periode ini"}
                  {vhpPurchases?.vhpLastSyncedAt
                    ? ` · Sinkron VHP: ${formatDateTimeID(vhpPurchases.vhpLastSyncedAt)}`
                    : ""}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      {!selected || !reconciliation || !summary || !vhpWindow ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-base text-slate-700 shadow-sm">
          <p className="font-bold text-slate-900">
            {`Belum ada lembar DML Google Sheet mulai ${formatDateID(DML_GOOGLE_SHEET_MIN_DATE)}.`}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            {readOnly
              ? "Belum ada data lembar DML yang tersedia untuk ditampilkan."
              : canEdit
                ? 'Tekan tombol "Tarik Data Sekarang" di kanan atas untuk menarik tab terbaru dari Google Sheet DML.'
                : "Hubungi admin untuk menarik tab terbaru dari Google Sheet DML."}
          </p>
        </div>
      ) : (
        <>
          {/* 4 kartu ringkasan utama */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-bold text-slate-500">
                {`Permintaan DML (${formatDateID(selected.list_date)})`}
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
                {formatRp(Math.round(selected.total_request))}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {`${summary.dmlUniqueItemCount} barang unik · ${summary.dmlLineCount} baris · ${reconciliation.outlets.length} outlet`}
              </p>
            </div>

            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-emerald-900">Sudah Dibeli di VHP</p>
                {summary.fulfillmentRatePct !== null && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-extrabold tabular-nums text-emerald-900">
                    {`${summary.fulfillmentRatePct.toLocaleString("id-ID")}%`}
                  </span>
                )}
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-emerald-950">
                {`${summary.purchasedItemCount} / ${summary.dmlUniqueItemCount} barang`}
              </p>
              <div
                className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-emerald-100"
                aria-hidden="true"
              >
                <div className="bg-emerald-600" style={{ width: `${Math.min(100, exactSharePct)}%` }} />
                <div className="bg-amber-500" style={{ width: `${Math.min(100 - exactSharePct, partialSharePct)}%` }} />
              </div>
              <p className="mt-1.5 text-xs text-emerald-900">
                {`${summary.exactCount} sesuai · ${summary.lessCount} sebagian · ${summary.moreCount} melebihi`}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-bold text-slate-500">Belum Dibeli di VHP</p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
                {`${summary.unpurchasedCount} barang`}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {`Estimasi DML: ${formatRp(Math.round(summary.unpurchasedEstimateTotal))}`}
              </p>
              {summary.lateTrackedCount > 0 && (
                <p className="mt-1 text-xs font-semibold text-indigo-800">
                  {`Terlacak masuk susulan: ${summary.lateTrackedCount} barang`}
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-bold text-slate-500">
                {`Pembelian VHP (${formatDateID(vhpWindow.dateFrom).slice(0, 5)} – ${formatDateID(vhpWindow.dateTo).slice(0, 5)})`}
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
                {summary.vhpTotalClosedAmount > 0
                  ? formatRp(Math.round(summary.vhpTotalClosedAmount))
                  : summary.vhpLiveRowCount > 0
                    ? "Menunggu tutup hari"
                    : formatRp(0)}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {summary.vhpLiveRowCount > 0
                  ? `+ ${summary.vhpLiveRowCount} transaksi hari berjalan (${summary.vhpLiveDates.map((d) => formatDateID(d).slice(0, 5)).join(", ")}) nilai Rp menyusul`
                  : summary.outsideDmlCount > 0
                    ? `Termasuk ${summary.outsideDmlCount} barang di luar DML (${formatRp(Math.round(summary.outsideDmlClosedAmount))})`
                    : "Seluruh pembelian sesuai daftar DML"}
              </p>
            </div>
          </div>

          {/* Pemilih 3 tampilan isi */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setActiveView("reconcile")}
                  aria-pressed={activeView === "reconcile"}
                  className={pill(activeView === "reconcile")}
                >
                  {`Cocokkan dengan VHP (${summary.dmlUniqueItemCount})`}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView("outside")}
                  aria-pressed={activeView === "outside"}
                  className={pill(activeView === "outside")}
                >
                  {`Di Luar DML (${summary.outsideDmlCount})`}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView("outlets")}
                  aria-pressed={activeView === "outlets"}
                  className={pill(activeView === "outlets")}
                >
                  {`Ringkasan per Outlet (${reconciliation.outlets.length})`}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportXlsx}
                  disabled={exportRowCount === 0}
                  title={
                    exportRowCount > 0
                      ? `Ekspor ${exportRowCount} baris tabel aktif ke Excel (.xlsx) sesuai filter dan urutan saat ini`
                      : "Tidak ada baris untuk diekspor"
                  }
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-700 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Ekspor Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleCopyWa}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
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
              </div>
            </div>

            {activeView === "reconcile" && (
              <div className="mt-4 space-y-3">
                {summary.vhpLiveRowCount > 0 && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm text-sky-950">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
                    <p>
                      {`Pembelian VHP hari berjalan (${summary.vhpLiveDates.map((d) => formatDateID(d)).join(", ")}, ${summary.vhpLiveRowCount} transaksi) sudah ikut dicocokkan jumlahnya; nilai rupiah resmi akan otomatis terisi setelah tutup hari VHP.`}
                    </p>
                  </div>
                )}

                {/* Saringan status, belanja online, outlet, dan pencarian */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
                    {(
                      [
                        { id: "all" as const, label: `Semua (${statusCounts.all})` },
                        { id: "matched_exact" as const, label: `Sesuai (${statusCounts.matched_exact})` },
                        { id: "matched_less" as const, label: `Sebagian (${statusCounts.matched_less})` },
                        { id: "matched_more" as const, label: `Melebihi (${statusCounts.matched_more})` },
                        { id: "unpurchased" as const, label: `Belum Dibeli (${statusCounts.unpurchased})` },
                        ...(statusCounts.late_tracked > 0 || statusFilter === "late_tracked"
                          ? [{ id: "late_tracked" as const, label: `Masuk Susulan (${statusCounts.late_tracked})` }]
                          : []),
                      ]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStatusFilter(opt.id)}
                        aria-pressed={statusFilter === opt.id}
                        className={`min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition sm:text-sm ${
                          statusFilter === opt.id
                            ? "bg-navy-800 text-white shadow-sm"
                            : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {(onlineItemCount > 0 || onlineOnly) && (
                    <button
                      type="button"
                      onClick={toggleOnlineOnly}
                      aria-pressed={onlineOnly}
                      className={`min-h-11 rounded-xl border px-3.5 text-xs font-bold transition sm:text-sm ${
                        onlineOnly
                          ? "border-sky-800 bg-sky-800 text-white shadow-sm"
                          : "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100"
                      }`}
                    >
                      {`Belanja Online (${onlineItemCount})`}
                    </button>
                  )}

                  <select
                    value={activeOutletFilter}
                    onChange={(e) => setOutletFilter(e.target.value)}
                    aria-label="Saring outlet DML"
                    className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none"
                  >
                    <option value="ALL">Semua Outlet</option>
                    {outletNames.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>

                  <DmlSupplierFilterButton
                    label="Supplier VHP"
                    variant="pill"
                    rule={activeSupplierFilter}
                    options={reconcileSupplierOptions}
                    supplierSortDir={activeReconcileSort?.key === "vhpSupplier" ? activeReconcileSort.dir : null}
                    onChangeRule={setSupplierFilter}
                    onChangeSupplierSort={(dir) =>
                      setReconcileSort(dir ? { key: "vhpSupplier", dir } : null)
                    }
                  />

                  <div className="relative min-w-[220px] flex-1">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Cari kode VHP, nama barang, outlet, atau supplier..."
                      aria-label="Cari barang DML"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
                    />
                  </div>
                </div>

                {(isDmlSupplierFilterActive(activeSupplierFilter) || activeReconcileSort?.key === "vhpSupplier") && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {isDmlSupplierFilterActive(activeSupplierFilter) && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 font-semibold text-blue-900">
                        {`Supplier VHP: ${describeDmlSupplierFilter(activeSupplierFilter)}`}
                        <button
                          type="button"
                          onClick={() => setSupplierFilter(undefined)}
                          aria-label="Hapus filter Supplier VHP"
                          className="rounded-full p-0.5 text-blue-700 hover:bg-blue-100"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </span>
                    )}
                    {activeReconcileSort?.key === "vhpSupplier" && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 font-semibold text-slate-800">
                        {activeReconcileSort.dir === "asc" ? "Urut Supplier: A–Z" : "Urut Supplier: Z–A"}
                        <button
                          type="button"
                          onClick={() => setReconcileSort(null)}
                          aria-label="Reset urutan Supplier VHP"
                          className="rounded-full p-0.5 text-slate-600 hover:bg-slate-200"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </span>
                    )}
                  </div>
                )}

                <DataTable
                  rows={activeReconcileSort?.key === "vhpSupplier" ? sortedReconcileItems : filteredReconcileItems}
                  rowKey={(r) => r.key}
                  pageSize={10}
                  resetPageKey={reconcileResetPageKey}
                  sort={
                    activeReconcileSort && activeReconcileSort.key !== "vhpSupplier"
                      ? (activeReconcileSort as DataTableSort)
                      : null
                  }
                  onSortChange={(next) =>
                    setReconcileSort(
                      next ? { key: next.key as DmlReconcileSort["key"], dir: next.dir } : null,
                    )
                  }
                  empty="Tidak ada barang DML yang sesuai dengan saringan ini."
                  columns={reconcileColumns}
                />
              </div>
            )}

            {activeView === "outside" && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-sm text-amber-950">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                    {`Barang yang dibeli di VHP pada ${rangeText(vhpWindow.dateFrom, vhpWindow.dateTo)} tetapi tidak tercantum di DML ${formatDateID(selected.list_date)}.`}
                  </span>
                  {summary.outsideDmlClosedAmount > 0 && (
                    <span className="font-bold tabular-nums">
                      {`Total tercatat: ${formatRp(Math.round(summary.outsideDmlClosedAmount))}`}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <DmlSupplierFilterButton
                    label="Supplier VHP"
                    variant="pill"
                    rule={activeOutsideSupplierFilter}
                    options={outsideSupplierOptions}
                    supplierSortDir={activeOutsideSort?.key === "supplier" ? activeOutsideSort.dir : null}
                    onChangeRule={setOutsideSupplierFilter}
                    onChangeSupplierSort={(dir) =>
                      setOutsideSort(dir ? { key: "supplier", dir } : null)
                    }
                  />
                  <div className="relative min-w-[220px] max-w-md flex-1">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={outsideSearch}
                      onChange={(e) => setOutsideSearch(e.target.value)}
                      placeholder="Cari kode VHP, nama barang, atau supplier..."
                      aria-label="Cari pembelian VHP di luar DML"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
                    />
                  </div>
                </div>

                {isDmlSupplierFilterActive(activeOutsideSupplierFilter) && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 font-semibold text-blue-900">
                      {`Supplier VHP: ${describeDmlSupplierFilter(activeOutsideSupplierFilter)}`}
                      <button
                        type="button"
                        onClick={() => setOutsideSupplierFilter(undefined)}
                        aria-label="Hapus filter Supplier VHP Di Luar DML"
                        className="rounded-full p-0.5 text-blue-700 hover:bg-blue-100"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                )}

                <DataTable
                  rows={filteredOutsideItems}
                  rowKey={(r) => r.artNo}
                  pageSize={10}
                  resetPageKey={outsideResetPageKey}
                  sort={activeOutsideSort as DataTableSort | null}
                  onSortChange={(next) =>
                    setOutsideSort(
                      next ? { key: next.key as DmlOutsideSort["key"], dir: next.dir } : null,
                    )
                  }
                  empty="Tidak ada pembelian VHP di luar daftar DML pada periode ini."
                  columns={outsideColumns}
                />
              </div>
            )}

            {activeView === "outlets" && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-slate-600">
                    Klik salah satu outlet di bawah untuk membuka rincian barang yang diajukan dan status pembeliannya di VHP.
                  </p>
                  {sheets.length > 1 && (
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                      Bandingkan permintaan dengan
                      <select
                        value={compareSheet?.sheet_name ?? ""}
                        onChange={(e) => setCompareName(e.target.value)}
                        className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
                      >
                        <option value="">-</option>
                        {sheets
                          .filter((s) => s.sheet_name !== selected.sheet_name)
                          .map((s) => (
                            <option key={s.sheet_name} value={s.sheet_name}>
                              {formatDateID(s.list_date)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </div>

                {outletRows.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600">
                    Belum ada rincian outlet pada lembar DML ini.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {outletRows.map((o) => {
                      const isOpen = expandedOutlet === o.outlet;
                      const allDeptItems = itemsByOutlet.get(o.outlet) ?? [];
                      const deptSupplierOptions = isOpen
                        ? collectDmlSupplierOptions(allDeptItems.map(getReconcileItemVhpSuppliers))
                        : [];
                      const deptScopedCountAll = isOpen ? expandedOutletSupplierScopedItems.length : allDeptItems.length;
                      const deptScopedPurchased = isOpen
                        ? expandedOutletSupplierScopedItems.filter((it) => it.status !== "unpurchased").length
                        : o.purchasedLines;
                      const deptScopedUnpurchased = isOpen
                        ? expandedOutletSupplierScopedItems.filter((it) => it.status === "unpurchased").length
                        : o.unpurchasedLines;
                      const visibleDeptItems = isOpen ? expandedOutletVisibleItems : allDeptItems;
                      const pct = o.fulfillmentPct ?? 0;

                      return (
                        <section
                          key={o.outlet}
                          className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                        >
                          <button
                            type="button"
                            onClick={() => toggleOutletExpand(o.outlet)}
                            aria-expanded={isOpen}
                            className={`flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-left transition ${
                              isOpen ? "bg-slate-50" : "hover:bg-slate-50/70"
                            }`}
                          >
                            <div className="flex min-w-[200px] items-center gap-2.5">
                              {isOpen ? (
                                <ChevronDown className="h-4 w-4 shrink-0 text-navy-800" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                              )}
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-base font-bold text-slate-900">{o.outlet}</span>
                                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
                                    {`${o.lineCount} barang`}
                                  </span>
                                </div>
                                <p className="mt-0.5 text-xs text-slate-600">
                                  {`${o.purchasedLines} sudah dibeli · ${o.unpurchasedLines} belum dibeli`}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-4 sm:gap-6">
                              <div className="text-right">
                                <p className="text-[11px] font-semibold text-slate-500">
                                  {compareSheet ? `DML ${formatDateID(selected.list_date)}` : "Permintaan DML"}
                                </p>
                                <p className="text-sm font-bold tabular-nums text-amber-800">
                                  {formatRp(Math.round(o.totalRequest))}
                                </p>
                              </div>

                              {compareSheet && (
                                <div className="text-right">
                                  <p className="text-[11px] font-semibold text-slate-500">
                                    {`DML ${formatDateID(compareSheet.list_date)}`}
                                  </p>
                                  <p className="text-sm font-semibold tabular-nums text-slate-700">
                                    {formatRp(Math.round(o.otherTotal))}
                                  </p>
                                </div>
                              )}

                              <div className="min-w-[110px]">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span className="font-semibold text-slate-600">Realisasi</span>
                                  <span className="font-bold tabular-nums text-slate-900">
                                    {o.fulfillmentPct !== null ? `${o.fulfillmentPct.toLocaleString("id-ID")}%` : "-"}
                                  </span>
                                </div>
                                <div
                                  className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100"
                                  aria-hidden="true"
                                >
                                  <div
                                    className="h-full rounded-full bg-emerald-600"
                                    style={{ width: `${Math.min(100, pct)}%` }}
                                  />
                                </div>
                              </div>

                              <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-navy-800">
                                {isOpen ? "Tutup" : "Lihat barang"}
                              </span>
                            </div>
                          </button>

                          {isOpen && (
                            <div className="space-y-3 border-t border-slate-200 bg-slate-50/40 p-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
                                  {(
                                    [
                                      { id: "all", label: `Semua (${deptScopedCountAll})` },
                                      { id: "purchased", label: `Sudah Dibeli (${deptScopedPurchased})` },
                                      { id: "unpurchased", label: `Belum Dibeli (${deptScopedUnpurchased})` },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => setOutletDetailFilter(opt.id)}
                                      aria-pressed={outletDetailFilter === opt.id}
                                      className={`min-h-8 rounded-lg px-3 py-1 text-xs font-bold transition ${
                                        outletDetailFilter === opt.id
                                          ? "bg-navy-800 text-white shadow-sm"
                                          : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                                <DmlSupplierFilterButton
                                  label="Supplier VHP"
                                  variant="pill"
                                  rule={activeOutletDetailSupplierFilter}
                                  options={deptSupplierOptions}
                                  onChangeRule={(next) => setOutletDetailSupplierFilter(o.outlet, next)}
                                />
                              </div>

                              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                                <table className="w-full text-left text-sm">
                                  <thead>
                                    <tr>
                                      <th>Barang</th>
                                      <th className="text-right">Diminta Outlet</th>
                                      <th className="text-right">Dibeli VHP</th>
                                      <th>
                                        <div className="inline-flex items-center gap-1">
                                          <span>Tanggal &amp; Supplier VHP</span>
                                          <DmlSupplierFilterButton
                                            label="Supplier VHP"
                                            variant="icon"
                                            rule={activeOutletDetailSupplierFilter}
                                            options={deptSupplierOptions}
                                            onChangeRule={(next) => setOutletDetailSupplierFilter(o.outlet, next)}
                                          />
                                        </div>
                                      </th>
                                      <th>Status</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {visibleDeptItems.length === 0 ? (
                                      <tr>
                                        <td colSpan={5} className="py-6 text-center text-sm text-slate-500">
                                          Tidak ada barang pada saringan ini.
                                        </td>
                                      </tr>
                                    ) : (
                                      visibleDeptItems.map((it) => (
                                        <tr key={it.rowKey}>
                                          <td>
                                            <div className="min-w-[200px] space-y-0.5">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="font-bold text-slate-900">{it.itemName}</span>
                                                {it.itemCode ? (
                                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
                                                    {it.itemCode}
                                                  </span>
                                                ) : (
                                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">
                                                    Tanpa kode VHP
                                                  </span>
                                                )}
                                                {it.isOnline && (
                                                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs font-semibold text-sky-900">
                                                    Online
                                                  </span>
                                                )}
                                              </div>
                                              {it.channel && (
                                                <p className="text-xs text-slate-500">{`Beli di: ${it.channel}`}</p>
                                              )}
                                              {it.note && (
                                                <p
                                                  className="max-w-[320px] truncate text-xs text-slate-500"
                                                  title={it.note}
                                                >
                                                  {`Ket.: ${it.note}`}
                                                </p>
                                              )}
                                            </div>
                                          </td>
                                          <td className="whitespace-nowrap text-right">
                                            <div className="font-bold tabular-nums text-slate-900">
                                              {`${fmtQty(it.outletQtyReq)}${it.dmlUnit ? ` ${it.dmlUnit}` : ""}`}
                                            </div>
                                            {it.outletTotal !== null && (
                                              <div className="text-xs tabular-nums text-slate-500">
                                                {formatRp(Math.round(it.outletTotal))}
                                              </div>
                                            )}
                                          </td>
                                          <td className="whitespace-nowrap text-right">
                                            {it.vhpQty > 0 ? (
                                              <div>
                                                <div className="font-bold tabular-nums text-emerald-900">
                                                  {`${fmtQty(it.vhpQty)}${it.vhpUnit ? ` ${it.vhpUnit}` : it.dmlUnit ? ` ${it.dmlUnit}` : ""}`}
                                                </div>
                                                {it.sharedOutletCount > 1 && it.totalDmlQty !== null && (
                                                  <div className="text-xs text-sky-800">
                                                    {`Gabungan ${it.sharedOutletCount} outlet (total ${fmtQty(it.totalDmlQty)})`}
                                                  </div>
                                                )}
                                                {it.unitMismatch && it.dmlUnit && (
                                                  <div className="text-xs font-medium text-amber-800">
                                                    {`Satuan sheet: ${it.dmlUnit}`}
                                                  </div>
                                                )}
                                              </div>
                                            ) : (
                                              <span className="text-slate-400">-</span>
                                            )}
                                          </td>
                                          <td>
                                            {it.vhpDates.length > 0 ? (
                                              <div className="min-w-[140px] space-y-0.5">
                                                <div className="text-xs font-semibold tabular-nums text-slate-800">
                                                  {it.vhpDates.map((d) => formatDateID(d)).join(", ")}
                                                </div>
                                                <div className="text-xs text-slate-600">
                                                  {it.vhpSuppliers.length > 0 ? it.vhpSuppliers.join(", ") : "-"}
                                                </div>
                                              </div>
                                            ) : it.lateTracked ? (
                                              <div className="min-w-[155px] space-y-0.5">
                                                <div className="text-xs font-semibold tabular-nums text-indigo-900">
                                                  {`Masuk ${formatDateID(it.lateTracked.firstDate)}`}
                                                </div>
                                                <div className="text-xs text-slate-600">
                                                  {`${fmtQty(it.lateTracked.qty)}${it.lateTracked.unit ? ` ${it.lateTracked.unit}` : it.dmlUnit ? ` ${it.dmlUnit}` : ""}${it.lateTracked.suppliers.length > 0 ? ` · ${it.lateTracked.suppliers.join(", ")}` : ""}`}
                                                </div>
                                              </div>
                                            ) : (
                                              <span className="text-xs text-slate-400">Belum ada transaksi</span>
                                            )}
                                          </td>
                                          <td>
                                            <span
                                              className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${statusBadgeClass(it.status, it.lateTracked)}`}
                                            >
                                              {formatDmlStatusLabel(it.status, it.lateTracked, selected?.list_date)}
                                            </span>
                                          </td>
                                        </tr>
                                      ))
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
