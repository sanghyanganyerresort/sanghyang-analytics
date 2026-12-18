"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ChevronDown, ClipboardList, Eye, History, LayoutDashboard, Plus } from "lucide-react";
import { PANTAUAN_HARIAN_PATH } from "@/lib/auth/capabilities";
import {
  MY_MATERIAL_REQUESTS_HREF,
  MY_WORK_ORDERS_HREF,
  NEW_MATERIAL_REQUEST_HREF,
  NEW_WORK_ORDER_HREF,
} from "@/lib/engineering/model";
import { todayISO } from "@/lib/format-date";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import { isWebStockStore, type StagedVhpTransferRow, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type { HkVhpRoomDay } from "@/lib/sheets/hk-room-setup-compare";
import type {
  DmlLineRow,
  DmlSheetSummary,
  DmlVhpWindowData,
  HkItemRow,
  HkMovementRow,
  StoreTransferRow,
  StoreWebMeta,
  SyncState,
} from "@/lib/sheets/queries";
import { CheckCogsSection } from "./check-cogs-section";
import { DmlSection } from "./dml-section";
import type { EngineeringJobsData } from "./engineering-jobs";
import { HkSection } from "./hk-section";
import { ManualMenuCogsSection } from "./manual-menu-cogs-section";
import { MasterBarangSection } from "./master-barang-section";
import { OutCogsSection } from "./out-cogs-section";
import { ReceivingSummarySection } from "./receiving-summary-section";

interface LocationItemUsage {
  code: string;
  name: string;
  unit: string | null;
  qty: number;
  averagePrice: number | null;
  cost: number | null;
  /** WO/RAB numbers the stock went to (Engineering only). */
  jobs?: string[];
}

export interface LocationUsageGroup {
  label: string;
  value: number;
  entries: number;
  unpriced: number;
  items: LocationItemUsage[];
}

/** One slice of a store's items shown on its own (Main Store: Makanan, Minuman, Lain-lain). */
export interface StorePart {
  id: string;
  label: string;
  items: HkItemRow[];
  movements: HkMovementRow[];
  transfers?: StoreTransferRow[];
  usage: LocationUsageGroup[];
}

/** A stock sheet besides HK, ready for the HK view (Main Store, outlets, Engineering, beverage store). */
export interface StoreTab {
  id: string;
  label: string;
  title: string;
  sheetName: string;
  /** Stores sharing a group get one tab with a button per store (SG: Food, Bev). */
  group?: { id: string; label: string };
  parts?: StorePart[];
  /** Omit the "Semua" button and open directly on the first part (Bistro: Food, Beverage like SG). */
  hideAllPart?: boolean;
  /** Destinations were typed freely and may be combined ("kicen5,sg1"); outlet opnames are not. */
  freeTextDestinations?: boolean;
  items: HkItemRow[];
  movements?: HkMovementRow[];
  transfers?: StoreTransferRow[];
  stagedTransfers?: StagedVhpTransferRow[];
  transferSchemaReady?: boolean;
  usage: LocationUsageGroup[];
  months: string[];
  activeMonth?: string | null;
  webMeta?: StoreWebMeta;
  auditLogs?: SheetAuditLogsResult;
}

const STORE_SPLIT_NOTE = 'Tujuan yang ditulis gabung (misal "kicen5,sg1") dibagi menurut angkanya; ejaan seperti kicen/kichen dan scrty/scurty disatukan.';

/** Pengelompokan 3 kolom untuk pemilih Departemen (pilihan pemilik, 9 Des 2026) agar semua bagian terlihat tanpa scroll. */
const DEPT_PICKER_GROUPS: { title: string; ids: string[] }[] = [
  { title: "F&B & Dapur", ids: ["kitchen", "sg", "bar", "dbc", "bistro", "banquet"] },
  { title: "Gudang & Operasional", ids: ["main", "hk", "eng", "laundry", "spa", "security"] },
  { title: "Kantor & Tamu", ids: ["front_office", "hrd", "admin", "sales", "sport", "souvenir"] },
];

/** The Google Sheets: HK, the other stock sheets, and DML, one tab each. */
export function SheetsDashboardTabs({
  initialTab = "hk",
  initialPart,
  initialView,
  allowHk = true,
  allowDml = true,
  allowMasterCatalog = false,
  allowCheckCogs = false,
  allowManualMenuCogs = false,
  allowedWebStores = [],
  canRequestWo = false,
  canViewWoHistory = canRequestWo,
  canViewDailyMonitor = false,
  missingCogsCount = 0,
  allowReceivingSummary = false,
  allowOutCogs = false,
  autoPostOutEnabled,
  canEdit = false,
  readOnly = false,
  states,
  dmlSheets,
  selectedDmlSheet,
  dmlLines,
  dmlVhpPurchases = null,
  dmlAuditLogs,
  hkItems,
  hkMovements = [],
  hkTransfers = [],
  hkStagedTransfers = [],
  hkTransferSchemaReady = true,
  hkUsageGroups,
  hkMonths = [],
  hkActiveMonth = null,
  hkWebMeta,
  hkAuditLogs,
  hkVhpRoomDays = [],
  hkParts,
  todayIso,
  stores = [],
  engineering,
}: {
  initialTab?: string;
  initialPart?: string;
  initialView?: "input" | "jobs" | "hk" | "stock";
  allowHk?: boolean;
  allowDml?: boolean;
  allowMasterCatalog?: boolean;
  allowCheckCogs?: boolean;
  /** Fitur khusus pemakaian bahan manual untuk menu Breakfast FIT & Banquet. */
  allowManualMenuCogs?: boolean;
  /** Daftar gudang Daily Inventory yang boleh diakses akun ini. */
  allowedWebStores?: readonly WebStockStore[];
  /** Every account except GM and Direksi can ask Engineering for a WO from here (owner, 11 Dec 2026). */
  canRequestWo?: boolean;
  /** Riwayat WO terbuka untuk semua peminta WO dan GM (baca-saja melihat seluruh WO lintas departemen, 14 Des 2026). */
  canViewWoHistory?: boolean;
  /** Akses Pantauan Harian (GM dan admin tertentu). */
  canViewDailyMonitor?: boolean;
  missingCogsCount?: number;
  allowReceivingSummary?: boolean;
  allowOutCogs?: boolean;
  autoPostOutEnabled?: boolean;
  canEdit?: boolean;
  readOnly?: boolean;
  states: SyncState[];
  dmlSheets: DmlSheetSummary[];
  selectedDmlSheet: DmlSheetSummary | undefined;
  dmlLines: DmlLineRow[];
  dmlVhpPurchases?: DmlVhpWindowData | null;
  dmlAuditLogs?: SheetAuditLogsResult;
  autoOpeningDml?: boolean;
  hkItems: HkItemRow[];
  hkMovements?: HkMovementRow[];
  hkTransfers?: StoreTransferRow[];
  hkStagedTransfers?: StagedVhpTransferRow[];
  hkTransferSchemaReady?: boolean;
  hkUsageGroups: LocationUsageGroup[];
  /** Month tabs of the HK sheet, newest first; a picker shows when there is more than one. */
  hkMonths?: string[];
  hkActiveMonth?: string | null;
  hkWebMeta?: StoreWebMeta;
  hkAuditLogs?: SheetAuditLogsResult;
  /** Arsip harian VHP Room Revenue Breakdown (rf=25 & rf=24) khusus Ringkasan Housekeeping (HK). */
  hkVhpRoomDays?: HkVhpRoomDay[];
  /** HK split by kind of item like the owner's PDF (Material, Engineering, Food, Beverage); absent when HK holds one kind. */
  hkParts?: StorePart[];
  todayIso?: string;
  stores?: StoreTab[];
  /** WO/RAB list for the Engineering tab; absent for accounts without Engineering access. */
  engineering?: EngineeringJobsData;
}) {
  const tabOf = (s: StoreTab) => s.group?.id ?? s.id;
  const tabs = [
    ...(allowHk ? [{ id: "hk", label: "Housekeeping (HK)" }] : []),
    ...stores
      .filter((s, i) => stores.findIndex((x) => tabOf(x) === tabOf(s)) === i)
      .map((s) => ({ id: tabOf(s), label: s.group?.label ?? s.label })),
    ...(allowDml ? [{ id: "dml", label: "DML" }] : []),
    ...(allowReceivingSummary ? [{ id: "barang-masuk", label: "Barang Masuk" }] : []),
    ...(allowOutCogs ? [{ id: "out-cogs", label: "OUT Kasir & COGS" }] : []),
    ...(allowManualMenuCogs ? [{ id: "breakfast-banquet", label: "Breakfast FIT & Banquet" }] : []),
    ...(allowMasterCatalog ? [{ id: "master", label: "Master Barang" }] : []),
    ...(allowCheckCogs ? [{ id: "check-cogs", label: "CHECK COGS" }] : []),
  ];
  const initialStore = stores.find((s) => s.id === initialTab);
  const initialTabId = initialStore ? tabOf(initialStore) : initialTab;
  const fallbackTab = tabs[0]?.id ?? "hk";
  const baseTab = tabs.some((t) => t.id === initialTabId) ? initialTabId : fallbackTab;
  const [override, setOverride] = useState<{ base: string; tab: string } | null>(null);
  const [deptPickerOpen, setDeptPickerOpen] = useState(false);
  const [subViewByTab, setSubViewByTab] = useState<Record<string, string>>({});
  const switchTab = (nextTab: string) => {
    setDeptPickerOpen(false);
    setSubViewByTab((cur) => {
      if (!(nextTab in cur)) return cur;
      const next = { ...cur };
      delete next[nextTab];
      return next;
    });
    setOverride({ base: baseTab, tab: nextTab });
  };
  // Store picked inside a grouped tab, and the part picked inside a split store; "" means the default.
  const [groupPick, setGroupPick] = useState<Record<string, string>>(
    initialStore?.group ? { [initialStore.group.id]: initialStore.id } : {},
  );
  const partsOf = (id: string) => (id === "hk" ? hkParts : stores.find((s) => s.id === id)?.parts);
  const basePart = initialPart && partsOf(initialTab)?.some((p) => p.id === initialPart) ? initialPart : "";
  const basePartKey = `${initialTab}|${basePart}`;
  const [partState, setPartState] = useState<{ base: string; picks: Record<string, string> }>(() => ({
    base: basePartKey,
    picks: basePart ? { [initialTab]: basePart } : {},
  }));
  const activePartPicks =
    partState.base === basePartKey
      ? partState.picks
      : basePart
        ? { [initialTab]: basePart }
        : {};
  const pickPart = (storeId: string, nextPartId: string) =>
    setPartState((cur) => {
      const basePicks =
        cur.base === basePartKey
          ? cur.picks
          : basePart
            ? { [initialTab]: basePart }
            : {};
      return { base: basePartKey, picks: { ...basePicks, [storeId]: nextPartId } };
    });
  const tab = override && override.base === baseTab && tabs.some((t) => t.id === override.tab) ? override.tab : baseTab;
  const synced = (source: string) => states.find((s) => s.source === source)?.last_checked_at ?? null;
  const groupStores = stores.filter((s) => s.group?.id === tab);
  const store =
    groupStores.length > 0
      ? (groupStores.find((s) => s.id === groupPick[tab]) ?? groupStores[0])
      : stores.find((s) => s.id === tab);
  const pickedPart = store?.parts?.find((p) => p.id === activePartPicks[store.id]);
  const part = pickedPart ?? (store?.hideAllPart ? store.parts?.[0] : undefined);
  const hkPart = tab === "hk" ? hkParts?.find((p) => p.id === activePartPicks.hk) : undefined;
  const subButtons: { id: string; label: string; active: boolean; pick: () => void }[] =
    groupStores.length > 0
      ? groupStores.map((s) => ({ id: s.id, label: s.label, active: s.id === store?.id, pick: () => setGroupPick((g) => ({ ...g, [tab]: s.id })) }))
      : store?.parts
        ? [
            ...(store.hideAllPart
              ? []
              : [{ id: "", label: "Semua", active: !part, pick: () => pickPart(store.id, "") }]),
            ...store.parts.map((p) => ({ id: p.id, label: p.label, active: p.id === part?.id, pick: () => pickPart(store.id, p.id) })),
          ]
        : tab === "hk" && allowHk && hkParts
          ? [
              { id: "", label: "Semua", active: !hkPart, pick: () => pickPart("hk", "") },
              ...hkParts.map((p) => ({ id: p.id, label: p.label, active: p.id === hkPart?.id, pick: () => pickPart("hk", p.id) })),
            ]
          : [];

  const groupPartButtons: { id: string; label: string; active: boolean; pick: () => void }[] =
    groupStores.length > 0 && store?.parts && store.parts.length > 0
      ? [
          ...(store.hideAllPart ? [] : [{ id: "", label: "Semua", active: !part, pick: () => pickPart(store.id, "") }]),
          ...store.parts.map((p) => ({ id: p.id, label: p.label, active: p.id === part?.id, pick: () => pickPart(store.id, p.id) })),
        ]
      : [];

  const isSpecialTab = (id: string) =>
    id === "dml" ||
    id === "master" ||
    id === "barang-masuk" ||
    id === "out-cogs" ||
    id === "breakfast-banquet" ||
    id === "check-cogs";
  const stockTabs = tabs.filter((t) => !isSpecialTab(t.id));
  const useDeptPanel = stockTabs.length > 4;
  const activeStockTab = stockTabs.find((t) => t.id === tab);
  const groupedStockTabs = (() => {
    const byId = new Map(stockTabs.map((t) => [t.id, t]));
    const placed = new Set<string>();
    const groups = DEPT_PICKER_GROUPS.map((g) => {
      const items = g.ids
        .map((id) => byId.get(id))
        .filter((x): x is { id: string; label: string } => Boolean(x));
      items.forEach((it) => placed.add(it.id));
      return { title: g.title, items };
    }).filter((g) => g.items.length > 0);
    const extras = stockTabs.filter((t) => !placed.has(t.id));
    if (extras.length > 0) groups.push({ title: "Lainnya", items: extras });
    return groups;
  })();

  // Barang Masuk dan OUT Kasir & COGS sudah pindah ke dalam tiap departemen,
  // sehingga menu atas hanya mengeluarkan 2 alat lintas-hotel langsung tanpa dropdown Menu Lainnya (pemilik, 16 Des 2026).
  const secondaryTools = [
    ...(allowManualMenuCogs ? [{ id: "breakfast-banquet", label: "Breakfast FIT & Banquet" }] : []),
    ...(allowMasterCatalog ? [{ id: "master", label: "Master Barang" }] : []),
  ];

  const showWoHistory = canRequestWo || canViewWoHistory;
  const showActionStrip = showWoHistory || canViewDailyMonitor;
  const visibleNonPanelTabs = tabs.filter((t) => t.id !== "barang-masuk");
  const activeSubView = subViewByTab[tab];
  const hideSubPartBars =
    activeSubView === "jobs" || activeSubView === "barang-masuk" || activeSubView === "out-cogs";

  const actionStrip = showActionStrip ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {showWoHistory && (
          <div className="inline-flex flex-wrap items-center gap-2">
            {canRequestWo && (
              <Link
                href={NEW_WORK_ORDER_HREF}
                data-request-wo
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-emerald-700 bg-emerald-700 px-3.5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2"
              >
                <Plus className="h-4 w-4" aria-hidden />
                Buat WO
              </Link>
            )}
            <Link
              href={MY_WORK_ORDERS_HREF}
              data-wo-history
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-emerald-700 bg-white px-3.5 py-2 text-sm font-bold text-emerald-800 shadow-sm transition hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2"
            >
              <History className="h-4 w-4" aria-hidden />
              Riwayat WO
            </Link>
          </div>
        )}
        {showWoHistory && (
          <>
            <span className="hidden h-6 w-px bg-slate-300/80 sm:inline-block" aria-hidden="true" />
            <div className="inline-flex flex-wrap items-center gap-2">
              {canRequestWo && (
                <Link
                  href={NEW_MATERIAL_REQUEST_HREF}
                  data-request-mr
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-navy-800 bg-navy-800 px-3.5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-400 focus-visible:ring-offset-2"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  Buat MR
                </Link>
              )}
              <Link
                href={MY_MATERIAL_REQUESTS_HREF}
                data-mr-history
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-slate-400 bg-white px-3.5 py-2 text-sm font-bold text-slate-800 shadow-sm transition hover:border-navy-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-400 focus-visible:ring-offset-2"
              >
                <ClipboardList className="h-4 w-4" aria-hidden />
                Riwayat MR
              </Link>
            </div>
          </>
        )}
      </div>
      {canViewDailyMonitor && (
        <div className="inline-flex items-center sm:ml-auto">
          {readOnly ? (
            <Link
              href={PANTAUAN_HARIAN_PATH}
              data-daily-monitor
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-navy-800 bg-navy-800 px-3.5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-400 focus-visible:ring-offset-2"
            >
              <LayoutDashboard className="h-4 w-4" aria-hidden />
              Pantauan Harian
            </Link>
          ) : (
            <Link
              href={PANTAUAN_HARIAN_PATH}
              data-daily-monitor
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 transition hover:border-navy-800 hover:text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-400 focus-visible:ring-offset-2"
            >
              <Eye className="h-4 w-4" aria-hidden />
              Pantauan GM
            </Link>
          )}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div className="space-y-4">
      {useDeptPanel ? (
        <div
          className="relative flex flex-wrap items-center gap-2"
          onKeyDown={(e) => {
            if (e.key === "Escape" && deptPickerOpen) setDeptPickerOpen(false);
          }}
        >
          <button
            type="button"
            onClick={() => setDeptPickerOpen((open) => !open)}
            aria-expanded={deptPickerOpen}
            aria-haspopup="dialog"
            className={`inline-flex min-h-11 items-center gap-2 rounded-xl border-2 px-4 py-2 text-sm font-bold transition ${
              !isSpecialTab(tab)
                ? "border-navy-800 bg-navy-800 text-white shadow-sm hover:bg-navy-900"
                : "border-slate-200 bg-white text-slate-700 hover:border-navy-800/40 hover:text-slate-900"
            }`}
          >
            <span
              className={
                !isSpecialTab(tab)
                  ? "font-semibold text-white/80"
                  : "font-semibold text-slate-500"
              }
            >
              Departemen:
            </span>
            <span>{activeStockTab?.label ?? "Pilih Departemen"}</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${deptPickerOpen ? "rotate-180" : ""}`}
              aria-hidden="true"
            />
          </button>
          {allowDml && (
            <button
              type="button"
              onClick={() => switchTab("dml")}
              aria-pressed={tab === "dml"}
              className={`min-h-11 rounded-xl border-2 px-4 py-2 text-sm font-bold transition ${
                tab === "dml"
                  ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:border-navy-800/40 hover:text-slate-900"
              }`}
            >
              DML
            </button>
          )}
          {allowCheckCogs && (
            <button
              type="button"
              onClick={() => switchTab("check-cogs")}
              aria-pressed={tab === "check-cogs"}
              className={`inline-flex min-h-11 items-center gap-2 rounded-xl border-2 px-4 py-2 text-sm font-bold transition ${
                tab === "check-cogs"
                  ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                  : missingCogsCount > 0
                    ? "border-amber-300 bg-amber-50 text-amber-950 hover:border-amber-400 hover:bg-amber-100"
                    : "border-slate-200 bg-white text-slate-700 hover:border-navy-800/40 hover:text-slate-900"
              }`}
            >
              <span>CHECK COGS</span>
              {missingCogsCount > 0 && (
                <span
                  className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-bold leading-none ${
                    tab === "check-cogs" ? "bg-white/20 text-white" : "bg-amber-600 text-white"
                  }`}
                >
                  {missingCogsCount}
                </span>
              )}
            </button>
          )}
          {secondaryTools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => switchTab(tool.id)}
              aria-pressed={tab === tool.id}
              className={`min-h-11 rounded-xl border-2 px-4 py-2 text-sm font-bold transition ${
                tab === tool.id
                  ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:border-navy-800/40 hover:text-slate-900"
              }`}
            >
              {tool.label}
            </button>
          ))}
          {deptPickerOpen && (
            <>
              <div
                className="fixed inset-0 z-30"
                aria-hidden="true"
                onClick={() => setDeptPickerOpen(false)}
              />
              <div
                role="dialog"
                aria-label="Pilih Departemen"
                className="absolute left-0 top-full z-40 mt-2 max-h-[70vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-xl"
              >
                <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-2.5">
                  <span className="text-sm font-bold text-slate-700">
                    {`Pilih Departemen (${stockTabs.length} bagian)`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDeptPickerOpen(false)}
                    className="rounded-lg px-2.5 py-1 text-sm font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                  >
                    Tutup
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  {groupedStockTabs.map((group) => (
                    <div key={group.title} className="space-y-1">
                      <p className="border-b border-slate-100 pb-1.5 text-xs font-bold tracking-wide text-slate-500">
                        {group.title}
                      </p>
                      <div className="space-y-1 pt-0.5">
                        {group.items.map((item) => {
                          const isActive = tab === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => switchTab(item.id)}
                              aria-pressed={isActive}
                              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-semibold transition ${
                                isActive
                                  ? "bg-navy-800 font-bold text-white shadow-sm"
                                  : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                              }`}
                            >
                              <span>{item.label}</span>
                              {isActive && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex w-fit flex-wrap rounded-xl bg-slate-100 p-1.5">
            {visibleNonPanelTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => switchTab(t.id)}
                aria-pressed={tab === t.id}
                className={`inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-base font-bold transition ${tab === t.id ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
              >
                {t.id === "check-cogs" && missingCogsCount > 0 ? (
                  <>
                    <span>{t.label}</span>
                    <span
                      className={`inline-flex min-w-6 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-bold leading-none ${
                        tab === "check-cogs" ? "bg-white/20 text-white" : "bg-amber-600 text-white"
                      }`}
                    >
                      {missingCogsCount}
                    </span>
                  </>
                ) : (
                  t.label
                )}
              </button>
            ))}
          </div>
        </div>
      )}
      {actionStrip}
      {!hideSubPartBars && subButtons.length > 0 && (store || tab === "hk") && (
        // Its own row under the tabs: beside them the SG Food / Bev choice was easy to miss (owner, 3 Dec 2026).
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-base font-semibold text-slate-700">Bagian {store ? (store.group?.label ?? store.label) : "Housekeeping (HK)"}:</span>
          <div className="inline-flex flex-wrap gap-1 rounded-xl border-2 border-navy-800/20 bg-white p-1.5">
            {subButtons.map((b) => (
              <button
                key={b.id || "semua"}
                type="button"
                onClick={b.pick}
                aria-pressed={b.active}
                className={`rounded-lg px-5 py-2.5 text-base font-bold transition ${b.active ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {!hideSubPartBars && groupPartButtons.length > 0 && store && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-base font-semibold text-slate-700">Jenis {store.label}:</span>
          <div className="inline-flex flex-wrap gap-1 rounded-xl border-2 border-navy-800/20 bg-white p-1.5">
            {groupPartButtons.map((b) => (
              <button
                key={b.id || "semua"}
                type="button"
                onClick={b.pick}
                aria-pressed={b.active}
                className={`rounded-lg px-5 py-2.5 text-base font-bold transition ${b.active ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {tab === "barang-masuk" && allowReceivingSummary ? (
        <ReceivingSummarySection todayIso={todayIso ?? todayISO()} />
      ) : tab === "out-cogs" && allowOutCogs ? (
        <OutCogsSection
          todayIso={todayIso ?? todayISO()}
          canEdit={canEdit}
          readOnly={readOnly}
          autoPostOutEnabled={autoPostOutEnabled}
        />
      ) : tab === "breakfast-banquet" && allowManualMenuCogs ? (
        <ManualMenuCogsSection
          todayIso={todayIso ?? todayISO()}
          allowedStores={allowedWebStores}
          readOnly={readOnly}
        />
      ) : tab === "check-cogs" && allowCheckCogs ? (
        <CheckCogsSection
          todayIso={todayIso ?? todayISO()}
          canEdit={canEdit}
          readOnly={readOnly}
        />
      ) : tab === "master" && allowMasterCatalog ? (
        <MasterBarangSection />
      ) : tab === "dml" && allowDml ? (
        <DmlSection
          sheets={dmlSheets}
          selected={selectedDmlSheet}
          lines={dmlLines}
          vhpPurchases={dmlVhpPurchases}
          syncedAt={synced("dml")}
          auditLogs={dmlAuditLogs}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
        />
      ) : store ? (
        store.items.length === 0 && !store.webMeta && !(store.id === "eng" && engineering) ? (
          <p className="rounded-xl border border-slate-200 bg-white p-6 text-base text-slate-600">
            {canEdit && !readOnly
              ? "Belum ada data stok untuk divisi ini. Daftar barang dan stok dikelola langsung di aplikasi (tarikan Google Sheet untuk stok sudah dihentikan)."
              : "Belum ada data stok untuk divisi ini."}
          </p>
        ) : (
          <HkSection
            key={store.id}
            store={isWebStockStore(store.id) ? store.id : "hk"}
            items={(part ?? store).items}
            movements={(part ?? store).movements ?? []}
            transfers={(part ?? store).transfers ?? store.transfers ?? []}
            stagedTransfers={store.stagedTransfers ?? []}
            transferSchemaReady={store.transferSchemaReady ?? true}
            usage={(part ?? store).usage}
            syncedAt={synced(store.id)}
            months={store.months}
            activeMonth={store.activeMonth ?? null}
            tab={store.id}
            partId={part?.id}
            short={
              part
                ? `${store.label} ${part.label}`
                : store.group
                  ? `${store.group.label} ${store.label}`
                  : store.label
            }
            title={part ? `${store.title} · ${part.label}` : store.title}
            sheetName={store.sheetName}
            splitNote={store.freeTextDestinations ? STORE_SPLIT_NOTE : ""}
            enableWebInput={Boolean(store.webMeta && todayIso && isWebStockStore(store.id))}
            webMeta={store.webMeta}
            auditLogs={store.auditLogs}
            todayIso={todayIso}
            canEdit={canEdit}
            readOnly={readOnly}
            allowReceivingSummary={allowReceivingSummary}
            allowOutCogs={allowOutCogs}
            autoPostOutEnabled={autoPostOutEnabled}
            engineering={store.id === "eng" ? engineering : undefined}
            initialView={tab === initialTabId ? initialView : undefined}
            onViewChange={(nextView) =>
              setSubViewByTab((cur) => (cur[tab] === nextView ? cur : { ...cur, [tab]: nextView }))
            }
          />
        )
      ) : allowHk ? (
        <HkSection
          key="hk"
          store="hk"
          items={hkPart?.items ?? hkItems}
          movements={hkPart?.movements ?? hkMovements}
          transfers={hkPart?.transfers ?? hkTransfers}
          stagedTransfers={hkStagedTransfers}
          transferSchemaReady={hkTransferSchemaReady}
          usage={hkPart?.usage ?? hkUsageGroups}
          partId={hkPart?.id}
          short={hkPart ? `Housekeeping ${hkPart.label}` : "Housekeeping (HK)"}
          title={hkPart ? `Housekeeping (HK) · ${hkPart.label}` : "Housekeeping (HK)"}
          syncedAt={synced("hk")}
          months={hkMonths}
          activeMonth={hkActiveMonth}
          enableWebInput
          webMeta={hkWebMeta}
          auditLogs={hkAuditLogs}
          vhpRoomDays={hkVhpRoomDays}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
          allowReceivingSummary={allowReceivingSummary}
          allowOutCogs={allowOutCogs}
          autoPostOutEnabled={autoPostOutEnabled}
          initialView={tab === initialTabId ? initialView : undefined}
          onViewChange={(nextView) =>
            setSubViewByTab((cur) => (cur[tab] === nextView ? cur : { ...cur, [tab]: nextView }))
          }
        />
      ) : null}
    </div>
  );
}
