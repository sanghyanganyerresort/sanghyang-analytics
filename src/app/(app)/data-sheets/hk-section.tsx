"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight, Download, Search, ShieldCheck } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { formatRp } from "@/lib/format-currency";
import { formatDateID, formatDateTimeID, todayISO } from "@/lib/format-date";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import {
  addDaysIso,
  buildHkMonthlyCsv,
  buildStoreMutationTimeline,
  monthEndIso,
  paginateItems,
  supportsManualInColumn,
  supportsPosOutCogsTab,
  type StagedVhpTransferRow,
  type StoreMutationGroup,
  type StoreTransferRow,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import type {
  HkItemRow,
  HkMovementRow,
  StoreWebMeta,
} from "@/lib/sheets/queries";
import type { HkVhpRoomDay } from "@/lib/sheets/hk-room-setup-compare";
import { computeStorePeriodSummary } from "@/lib/sheets/summary-period";
import type { LocationUsageGroup } from "./sheets-dashboard-tabs";
import { AuditLogModal } from "./audit-log-modal";
import { EngineeringJobs, type EngineeringJobsData } from "./engineering-jobs";
import { HkDailyInput } from "./hk-daily-input";
import { HkRoomSetupPanel } from "./hk-room-setup-panel";
import { OutCogsSection } from "./out-cogs-section";
import { ReceivingSummarySection } from "./receiving-summary-section";
import { DataTable } from "@/components/ui/data-table";

const qty = (n: number | null) =>
  n === null ? "-" : n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
const rp = (n: number | null) => (n === null ? "-" : formatRp(Math.round(n)));
const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

type View = "jobs" | "input" | "barang-masuk" | "out-cogs" | "hk" | "pemakaian" | "stock";

/** One stock sheet (HK, Main Store, Engineering, beverage store), one month tab at a time (the latest unless picked). */
export function HkSection({
  store = "hk",
  items,
  movements = [],
  transfers = [],
  stagedTransfers = [],
  transferSchemaReady = true,
  usage,
  syncedAt,
  months = [],
  activeMonth = null,
  tab = "hk",
  partId,
  short = "HK",
  title = "HK Housekeeping",
  sheetName = "Google Sheets HK",
  enableWebInput = false,
  webMeta,
  auditLogs,
  todayIso,
  canEdit = false,
  readOnly = false,
  allowReceivingSummary = false,
  allowOutCogs = false,
  autoPostOutEnabled,
  engineering,
  vhpRoomDays,
  initialView,
  onViewChange,
}: {
  store?: WebStockStore;
  items: HkItemRow[];
  movements?: HkMovementRow[];
  transfers?: StoreTransferRow[];
  stagedTransfers?: StagedVhpTransferRow[];
  transferSchemaReady?: boolean;
  usage: LocationUsageGroup[];
  syncedAt: string | null;
  months?: string[];
  activeMonth?: string | null;
  tab?: string;
  partId?: string;
  short?: string;
  title?: string;
  sheetName?: string;
  splitNote?: string;
  enableWebInput?: boolean;
  webMeta?: StoreWebMeta;
  auditLogs?: SheetAuditLogsResult;
  todayIso?: string;
  canEdit?: boolean;
  readOnly?: boolean;
  allowReceivingSummary?: boolean;
  allowOutCogs?: boolean;
  autoPostOutEnabled?: boolean;
  /** Engineering tab only, for accounts with Engineering access: WO/RAB list right after Input Harian (owner, 8 Dec 2026). */
  engineering?: EngineeringJobsData;
  /** Arsip harian VHP Room Revenue Breakdown (rf=25 & rf=24) khusus Ringkasan Housekeeping (HK). */
  vhpRoomDays?: HkVhpRoomDay[];
  initialView?: "input" | "jobs" | "hk" | "stock";
  onViewChange?: (view: View) => void;
}) {
  const showWebInput = enableWebInput;
  const hasWebMode = enableWebInput || Boolean(webMeta);
  const showReceivingTab = Boolean(allowReceivingSummary && todayIso);
  const showOutCogsTab = Boolean(allowOutCogs && todayIso && supportsPosOutCogsTab(store));
  const VIEWS: { id: View; label: string }[] = [
    ...(showWebInput ? [{ id: "input" as const, label: "Input Harian" }] : []),
    ...(engineering ? [{ id: "jobs" as const, label: "Pekerjaan" }] : []),
    ...(showReceivingTab ? [{ id: "barang-masuk" as const, label: "Barang Masuk" }] : []),
    ...(showOutCogsTab ? [{ id: "out-cogs" as const, label: "OUT Kasir & COGS" }] : []),
    { id: "hk", label: "Ringkasan" },
    { id: "pemakaian", label: "Mutasi Stok" },
    { id: "stock", label: "Stok Terakhir" },
  ];
  const defaultView: View = (() => {
    if (initialView === "jobs" && engineering) return "jobs";
    if (initialView === "hk" || initialView === "stock") return initialView;
    if (initialView === "input" && showWebInput) return "input";
    if (readOnly) return engineering ? "jobs" : "hk";
    return showWebInput ? "input" : engineering ? "jobs" : "hk";
  })();
  const [view, setView] = useState<View>(defaultView);
  const activeView: View =
    (!showWebInput && view === "input") ||
    (!showReceivingTab && view === "barang-masuk") ||
    (!showOutCogsTab && view === "out-cogs")
      ? "hk"
      : view;
  const jobsView = activeView === "jobs";
  const receivingView = activeView === "barang-masuk";
  const outCogsView = activeView === "out-cogs";
  const standaloneSubView = jobsView || receivingView || outCogsView;
  const [showAuditModal, setShowAuditModal] = useState<boolean>(false);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const month = activeMonth ?? items[0]?.period_month ?? months[0] ?? null;
  const label = (m: string) =>
    `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
  const monthLabel = month ? label(month) : "";
  const isWebMonth = Boolean(month && webMeta?.monthModes[month] === "web");
  const monthUpdated = month ? (webMeta?.monthUpdatedAt[month] ?? null) : null;
  const pickMonth = (m: string) =>
    startTransition(() =>
      router.push(`/data-sheets?tab=${tab}${partId ? `&part=${encodeURIComponent(partId)}` : ""}&hk=${m}`, { scroll: false }),
    );
  // Stok atau harga negatif adalah kesalahan pencatatan/satuan, bukan nilai aset rupiah.
  const positiveValue = (q: number | null, p: number | null) =>
    q !== null && q > 0 && p !== null && p >= 0 ? q * p : 0;
  const totals = {
    awal: items.reduce((s, i) => s + positiveValue(i.stock_awal, i.average_price), 0),
    masuk: items.reduce((s, i) => s + positiveValue(i.total_in, i.average_price), 0),
    ingoing: items.reduce((s, i) => s + positiveValue(i.total_transfer_in ?? 0, i.average_price), 0),
    keluar: items.reduce((s, i) => s + positiveValue(i.total_out, i.average_price), 0),
    outgoing: items.reduce((s, i) => s + positiveValue(i.total_transfer_out ?? 0, i.average_price), 0),
    akhir: items.reduce((s, i) => s + (i.stock_value !== null && i.stock_value > 0 ? i.stock_value : 0), 0),
  };

  return (
    <div className="space-y-4" aria-busy={pending}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-2xl font-bold text-slate-900">
              {jobsView
                ? `${title} · Pekerjaan`
                : receivingView
                  ? `${title} · Barang Masuk`
                  : outCogsView
                    ? `${title} · OUT Kasir & COGS`
                    : `${title} ${monthLabel}`}
            </h2>
            {hasWebMode && !standaloneSubView && (
              <span
                className={`rounded-full px-3 py-0.5 text-sm font-bold ${
                  isWebMonth ?
                    "bg-emerald-100 text-emerald-800"
                  : "bg-slate-100 text-slate-700"
                }`}>
                {isWebMonth ? "Diisi di web" : "Arsip"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-base text-slate-600">
            {jobsView
              ? "Work Order dan RAB; stok yang dipakai WO berkurang dari stok Engineering di tab sebelah"
              : receivingView
                ? "Riwayat barang masuk dari VHP, masuk manual, dan transfer khusus departemen ini"
                : outCogsView
                  ? "Penjualan kasir, modal bahan, menu belum punya resep, dan bahan keluar yang ditahan khusus departemen ini"
                  : isWebMonth
                    ? `Terakhir diubah ${monthUpdated ? formatDateTimeID(monthUpdated) : "-"}`
                    : hasWebMode
                      ? `Arsip ${monthLabel} dari Google Sheets`
                      : `Dari ${sheetName} · terakhir diperbarui: ${syncedAt ? formatDateTimeID(syncedAt) : "-"}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {months.length > 1 && month && !standaloneSubView && (
            <label className="flex items-center gap-2 text-base font-semibold text-slate-700">
              Bulan
              <select
                value={month}
                disabled={pending}
                onChange={(e) => pickMonth(e.target.value)}
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-slate-800">
                {months.map((m) => (
                  <option key={m} value={m}>
                    {label(m)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setView(v.id);
                  onViewChange?.(v.id);
                }}
                aria-pressed={activeView === v.id}
                className={`min-h-11 rounded-lg px-4 py-2 text-base font-bold transition ${activeView === v.id ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}>
                {v.label}
              </button>
            ))}
          </div>
          {activeView !== "input" && !standaloneSubView && auditLogs && (
            <button
              type="button"
              onClick={() => setShowAuditModal(true)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-bold text-slate-800 hover:bg-slate-100"
            >
              <ShieldCheck className="h-4 w-4 text-navy-700" aria-hidden />
              {`Log Permanen (${auditLogs.totalCount ?? auditLogs.logs.length})`}
            </button>
          )}
        </div>
      </div>

      {jobsView && engineering && <EngineeringJobs data={engineering} />}
      {receivingView && showReceivingTab && todayIso && (
        <ReceivingSummarySection key={`rcv|${store}`} todayIso={todayIso} fixedStore={store} />
      )}
      {outCogsView && showOutCogsTab && todayIso && (
        <OutCogsSection
          key={`out|${store}`}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
          autoPostOutEnabled={autoPostOutEnabled}
          fixedStore={store}
        />
      )}
      {activeView === "input" && showWebInput && webMeta && todayIso && (
        <HkDailyInput
          key={`${store}|${month ?? "none"}|${isWebMonth ? "web" : "sheet"}|${todayIso}`}
          store={store}
          storeShort={short}
          tab={tab}
          partId={partId}
          items={items}
          movements={movements}
          transfers={transfers}
          stagedTransfers={stagedTransfers}
          transferSchemaReady={transferSchemaReady}
          months={months}
          activeMonth={month}
          webMeta={webMeta}
          auditLogs={auditLogs}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
        />
      )}
      {activeView === "hk" && (
        <Summary
          key={`${store}|${month ?? "none"}|${partId ?? "all"}`}
          store={store}
          partId={partId}
          items={items}
          movements={movements}
          transfers={transfers}
          fullMonthTotals={totals}
          fullMonthUsage={usage}
          activeMonth={month}
          todayIso={todayIso}
          vhpRoomDays={vhpRoomDays}
        />
      )}
      {activeView === "pemakaian" && (
        <Usage
          key={`${store}|${month ?? "none"}|${partId ?? "all"}`}
          store={store}
          items={items}
          movements={movements}
          transfers={transfers}
          webMeta={webMeta}
          usage={usage}
          activeMonth={month}
          todayIso={todayIso}
        />
      )}
      {activeView === "stock" && (
        <Stock store={store} partId={partId} items={items} monthLabel={monthLabel} short={short} />
      )}
      <AuditLogModal
        open={showAuditModal}
        onClose={() => setShowAuditModal(false)}
        title={short}
        moduleKind="stock"
        auditLogs={auditLogs}
        periodKey={month}
      />
    </div>
  );
}

function Summary({
  store,
  partId,
  items,
  movements,
  transfers,
  fullMonthTotals,
  fullMonthUsage,
  activeMonth,
  todayIso,
  vhpRoomDays,
}: {
  store: WebStockStore;
  partId?: string;
  items: HkItemRow[];
  movements: HkMovementRow[];
  transfers: StoreTransferRow[];
  fullMonthTotals: Record<"awal" | "masuk" | "ingoing" | "keluar" | "outgoing" | "akhir", number>;
  fullMonthUsage: LocationUsageGroup[];
  activeMonth: string | null;
  todayIso?: string;
  vhpRoomDays?: HkVhpRoomDay[];
}) {
  const monthStart = activeMonth ?? `${(todayIso ?? todayISO()).slice(0, 7)}-01`;
  const monthEnd = monthEndIso(monthStart);
  const effectiveToday =
    todayIso && todayIso >= monthStart && todayIso <= monthEnd ? todayIso : monthEnd;

  const [preset, setPreset] = useState<"month" | "7d" | "today" | "custom">("month");
  const [dateFrom, setDateFrom] = useState<string>(monthStart);
  const [dateTo, setDateTo] = useState<string>(effectiveToday);

  function applyPreset(next: "month" | "7d" | "today") {
    setPreset(next);
    if (next === "month") {
      setDateFrom(monthStart);
      setDateTo(effectiveToday);
    } else if (next === "today") {
      setDateFrom(effectiveToday);
      setDateTo(effectiveToday);
    } else {
      const start7 = addDaysIso(effectiveToday, -6);
      setDateFrom(start7 < monthStart ? monthStart : start7);
      setDateTo(effectiveToday);
    }
  }

  const periodSummary = useMemo(
    () =>
      computeStorePeriodSummary({
        store,
        items,
        movements,
        transfers,
        dateFrom,
        dateTo,
        monthStart,
        monthEnd,
      }),
    [store, items, movements, transfers, dateFrom, dateTo, monthStart, monthEnd],
  );

  const totals = periodSummary.isFullMonth ? fullMonthTotals : periodSummary.totals;
  const usageRows = periodSummary.isFullMonth ? fullMonthUsage : periodSummary.usage;
  const topItems = periodSummary.topItems;

  const showInCard = supportsManualInColumn(store) || partId === "semi_finished";
  const cards = [
    { label: "Stok Awal", value: totals.awal, tone: "text-slate-900" },
    ...(showInCard
      ? [{ label: partId === "semi_finished" ? "Produksi (WIP)" : "Masuk (IN)", value: totals.masuk, tone: "text-emerald-800" }]
      : []),
    { label: "Terima Transfer (Ingoing)", value: totals.ingoing, tone: "text-sky-800" },
    { label: "Keluar (OUT)", value: totals.keluar, tone: "text-rose-800" },
    { label: "Outgoing", value: totals.outgoing, tone: "text-amber-800" },
    { label: "Stok Akhir", value: totals.akhir, tone: "text-blue-800" },
  ];
  return (
    <div className="space-y-4">
      {/* Pemilih periode tanggal untuk seluruh Ringkasan & perbandingan HK vs VHP */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div>
          <p className="text-sm font-bold text-slate-900">
            {`Periode Ringkasan: ${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}`}
          </p>
          <p className="text-xs text-slate-500">
            {periodSummary.isFullMonth
              ? "Menampilkan akumulasi bulan aktif"
              : "Dihitung khusus untuk mutasi pada rentang tanggal terpilih"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "today", label: "Hari Ini" },
                { id: "7d", label: "7 Hari" },
                { id: "month", label: "Bulan Ini" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => applyPreset(opt.id)}
                aria-pressed={preset === opt.id}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  preset === opt.id ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-1.5">
            <span className="text-xs font-bold text-slate-600">Dari</span>
            <DateInputID
              value={dateFrom}
              min={monthStart}
              max={monthEnd}
              aria-label="Dari tanggal ringkasan"
              onChange={(nextIso) => {
                if (!nextIso) return;
                setPreset("custom");
                setDateFrom(nextIso);
                if (dateTo && nextIso > dateTo) setDateTo(nextIso);
              }}
              className="min-h-9 w-[148px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
            <span className="text-xs font-bold text-slate-600">s.d.</span>
            <DateInputID
              value={dateTo}
              min={monthStart}
              max={monthEnd}
              aria-label="Sampai tanggal ringkasan"
              onChange={(nextIso) => {
                if (!nextIso) return;
                setPreset("custom");
                setDateTo(nextIso);
                if (dateFrom && nextIso < dateFrom) setDateFrom(nextIso);
              }}
              className="min-h-9 w-[148px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>
        </div>
      </div>

      <div className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-3 ${showInCard ? "xl:grid-cols-6" : "xl:grid-cols-5"}`}>
        {cards.map((t) => (
          <div
            key={t.label}
            className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-sm font-semibold text-slate-500">{t.label}</p>
            <p className={`mt-1 text-xl font-bold tabular-nums ${t.tone}`}>
              {rp(t.value)}
            </p>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-lg font-bold text-slate-900">
            Pemakaian terbesar per lokasi
          </h3>
          {usageRows.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Belum ada pemakaian keluar pada periode ini.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100">
              {usageRows.slice(0, 5).map((g) => (
                <li
                  key={g.label}
                  className="flex items-center justify-between py-2 text-base">
                  <span className="font-medium text-slate-800">{g.label}</span>
                  <span className="font-semibold tabular-nums text-slate-900">
                    {rp(g.value)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-lg font-bold text-slate-900">
            Barang paling banyak keluar
          </h3>
          {topItems.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Belum ada barang keluar pada periode ini.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100">
              {topItems.map((i) => (
                <li
                  key={i.item_code}
                  className="flex items-center justify-between gap-3 py-2 text-base">
                  <span className="min-w-0 font-medium text-slate-800">
                    {i.item_name}{" "}
                    <span className="text-sm text-slate-500">
                      · {qty(i.qty_out)} {i.unit ?? ""}
                    </span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                    {rp(i.cost)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {store === "hk" && (
        <HkRoomSetupPanel
          days={vhpRoomDays ?? []}
          items={items}
          movements={movements}
          dateFrom={dateFrom}
          dateTo={dateTo}
        />
      )}
    </div>
  );
}

const MUTATION_PAGE_SIZE = 50;

function Usage({
  store,
  items,
  movements,
  transfers,
  webMeta,
  usage,
  activeMonth,
  todayIso,
}: {
  store: WebStockStore;
  items: HkItemRow[];
  movements: HkMovementRow[];
  transfers: StoreTransferRow[];
  webMeta?: StoreWebMeta;
  usage: LocationUsageGroup[];
  activeMonth: string | null;
  todayIso?: string;
}) {
  const monthStart = activeMonth ?? `${(todayIso ?? todayISO()).slice(0, 7)}-01`;
  const monthEnd = monthEndIso(monthStart);
  const effectiveToday =
    todayIso && todayIso >= monthStart && todayIso <= monthEnd ? todayIso : monthEnd;

  const [preset, setPreset] = useState<"month" | "7d" | "today" | "custom">("month");
  const [dateFrom, setDateFrom] = useState<string>(monthStart);
  const [dateTo, setDateTo] = useState<string>(effectiveToday);
  const [groupFilter, setGroupFilter] = useState<"all" | StoreMutationGroup>("all");
  const [search, setSearch] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [showLocationSummary, setShowLocationSummary] = useState<boolean>(false);
  const [openLoc, setOpenLoc] = useState<string | null>(usage[0]?.label ?? null);

  function applyPreset(next: "month" | "7d" | "today") {
    setPreset(next);
    setPage(1);
    if (next === "month") {
      setDateFrom(monthStart);
      setDateTo(effectiveToday);
    } else if (next === "today") {
      setDateFrom(effectiveToday);
      setDateTo(effectiveToday);
    } else {
      const start7 = addDaysIso(effectiveToday, -6);
      setDateFrom(start7 < monthStart ? monthStart : start7);
      setDateTo(effectiveToday);
    }
  }

  const timeline = useMemo(
    () =>
      buildStoreMutationTimeline({
        store,
        items,
        movements,
        transfers,
        movementNotes: webMeta?.movementNotes,
        dateFrom,
        dateTo,
        groupFilter,
        search,
      }),
    [store, items, movements, transfers, webMeta?.movementNotes, dateFrom, dateTo, groupFilter, search],
  );

  const paged = useMemo(
    () => paginateItems(timeline.rows, page, MUTATION_PAGE_SIZE),
    [timeline.rows, page],
  );

  const showInTab = supportsManualInColumn(store) || timeline.counts.in > 0;
  const totalUsageVal = usage.reduce((s, g) => s + g.value, 0);

  const filterButtons: { id: "all" | StoreMutationGroup; label: string; count: number }[] = [
    { id: "all", label: "Semua", count: timeline.counts.all },
    ...(showInTab ? [{ id: "in" as const, label: "Masuk (IN)", count: timeline.counts.in }] : []),
    { id: "in_transfer", label: "In Transfer", count: timeline.counts.in_transfer },
    { id: "out", label: "Keluar (OUT)", count: timeline.counts.out },
    { id: "outgoing", label: "Outgoing", count: timeline.counts.outgoing },
  ];

  const badgeStyle = (g: StoreMutationGroup, isVhp: boolean) => {
    if (g === "in") return "bg-emerald-100 text-emerald-900";
    if (g === "in_transfer") return "bg-sky-100 text-sky-900";
    if (g === "outgoing") return "bg-amber-100 text-amber-950";
    return isVhp ? "bg-teal-100 text-teal-900" : "bg-rose-100 text-rose-900";
  };

  const qtyColor = (direction: "+" | "-", g: StoreMutationGroup) => {
    if (direction === "+") return g === "in" ? "text-emerald-800" : "text-sky-800";
    return g === "outgoing" ? "text-amber-900" : "text-rose-800";
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Mutasi Stok</h3>
            <p className="text-sm text-slate-600">
              {`Rincian seluruh pergerakan barang (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)})`}
            </p>
          </div>
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "today", label: "Hari Ini" },
                { id: "7d", label: "7 Hari" },
                { id: "month", label: "Bulan Ini" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => applyPreset(opt.id)}
                aria-pressed={preset === opt.id}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  preset === opt.id ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Baris filter rentang tanggal + cari */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-1.5">
            <span className="text-xs font-bold text-slate-600">Dari</span>
            <DateInputID
              value={dateFrom}
              min={monthStart}
              max={monthEnd}
              aria-label="Dari tanggal mutasi"
              onChange={(nextIso) => {
                if (!nextIso) return;
                setPreset("custom");
                setDateFrom(nextIso);
                if (dateTo && nextIso > dateTo) setDateTo(nextIso);
                setPage(1);
              }}
              className="min-h-9 w-[148px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
            <span className="text-xs font-bold text-slate-600">s.d.</span>
            <DateInputID
              value={dateTo}
              min={monthStart}
              max={monthEnd}
              aria-label="Sampai tanggal mutasi"
              onChange={(nextIso) => {
                if (!nextIso) return;
                setPreset("custom");
                setDateTo(nextIso);
                if (dateFrom && nextIso < dateFrom) setDateFrom(nextIso);
                setPage(1);
              }}
              className="min-h-9 w-[148px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>

          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari barang, kode, divisi, atau nama penginput..."
              aria-label="Cari mutasi stok"
              className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>
        </div>

        {/* Saringan jenis mutasi */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {filterButtons.map((btn) => {
            const active = groupFilter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => {
                  setGroupFilter(btn.id);
                  setPage(1);
                }}
                aria-pressed={active}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                  active
                    ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                }`}
              >
                <span>{btn.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {btn.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Tabel mutasi terpadu */}
        {paged.pageItems.length === 0 ? (
          <p className="mt-4 rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-600">
            Belum ada mutasi stok pada rentang tanggal dan saringan ini.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[920px] border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase text-slate-600">
                <tr className="divide-x divide-slate-200">
                  <th className="w-32 px-3 py-3">Tanggal</th>
                  <th className="w-36 px-3 py-3">Jenis</th>
                  <th className="px-3 py-3">Barang</th>
                  <th className="w-40 px-3 py-3">Dari / Tujuan</th>
                  <th className="w-28 px-3 py-3 text-right">Jumlah</th>
                  <th className="w-32 px-3 py-3">Oleh / Sumber</th>
                  <th className="w-48 px-3 py-3">Catatan / Bon</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paged.pageItems.map((row, idx) => (
                  <tr
                    key={row.id}
                    className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                  >
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-700 tabular-nums">
                      <span className="font-semibold">{formatDateID(row.date)}</span>
                      {row.timeWib && (
                        <span className="block text-[11px] text-slate-500">{row.timeWib}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${badgeStyle(row.group, row.isVhp)}`}
                      >
                        {row.kindLabel}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-semibold text-slate-900">{row.itemName}</span>
                      <span className="block text-xs tabular-nums text-slate-500">{row.itemCode}</span>
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-800">{row.targetOrSource}</td>
                    <td
                      className={`whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums ${qtyColor(row.direction, row.group)}`}
                    >
                      {`${row.direction}${qty(row.qty)} ${row.unit}`.trim()}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                      {row.isVhp ? (
                        <span className="inline-block rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-900">
                          VHP
                        </span>
                      ) : row.actorLabel ? (
                        <span className="font-semibold text-slate-800">{row.actorLabel}</span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td
                      title={row.fullNote}
                      className="max-w-[320px] px-3 py-2.5 text-xs text-slate-600 [overflow-wrap:anywhere]"
                    >
                      {row.note || "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {paged.totalPages > 1 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-slate-600">
              {`Menampilkan ${paged.startIndex}-${paged.endIndex} dari ${timeline.rows.length} transaksi`}
            </span>
            <div className="inline-flex items-center gap-2">
              <button
                type="button"
                disabled={paged.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
                Sebelumnya
              </button>
              <span className="px-2 font-bold text-slate-700 tabular-nums">
                {`${paged.page} / ${paged.totalPages}`}
              </span>
              <button
                type="button"
                disabled={paged.page >= paged.totalPages}
                onClick={() => setPage((p) => Math.min(paged.totalPages, p + 1))}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Berikutnya
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Ringkasan Pemakaian (OUT) per lokasi — hanya tampil bila departemen ini punya pemakaian OUT */}
      {usage.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <button
            type="button"
            onClick={() => setShowLocationSummary((v) => !v)}
            aria-expanded={showLocationSummary}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <span className="flex items-center gap-2 text-base font-bold text-slate-900">
              {showLocationSummary ? (
                <ChevronDown className="h-4 w-4 text-slate-500" aria-hidden />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-500" aria-hidden />
              )}
              {`Ringkasan Pemakaian Keluar (OUT) per Lokasi (${usage.length} lokasi)`}
            </span>
            <span className="text-sm font-bold tabular-nums text-slate-900">{`Total ${rp(totalUsageVal)}`}</span>
          </button>
          {showLocationSummary && (
            <div className="mt-3 divide-y divide-slate-100 border-t border-slate-100 pt-2">
              {usage.map((g) => {
                const isOpen = openLoc === g.label;
                return (
                  <div key={g.label}>
                    <button
                      type="button"
                      onClick={() => setOpenLoc(isOpen ? null : g.label)}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left"
                    >
                      <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                        {g.label}
                        <span className="text-xs font-normal text-slate-500">{`${g.items.length} barang`}</span>
                      </span>
                      <span className="text-sm font-bold tabular-nums text-slate-900">{rp(g.value)}</span>
                    </button>
                    {isOpen && (
                      <DataTable
                        className="mb-3 pl-6"
                        rows={g.items}
                        rowKey={(it) => it.code}
                        initialSort={{ key: "value", dir: "desc" }}
                        columns={[
                          {
                            key: "name",
                            header: "Barang",
                            sort: (it) => it.name,
                            render: (it) => <span className="text-slate-800">{it.name}</span>,
                          },
                          {
                            key: "qty",
                            header: "Keluar",
                            align: "right",
                            sort: (it) => it.qty,
                            render: (it) => `${qty(it.qty)} ${it.unit ?? ""}`,
                          },
                          ...(g.items.some((it) => it.jobs?.length)
                            ? [
                                {
                                  key: "jobs",
                                  header: "Untuk WO",
                                  sort: (it: (typeof g.items)[number]) => it.jobs?.[0] ?? "",
                                  render: (it: (typeof g.items)[number]) => (
                                    <span className="text-sm font-semibold text-navy-700">{it.jobs?.join(", ") || "-"}</span>
                                  ),
                                },
                              ]
                            : []),
                          {
                            key: "price",
                            header: "Harga rata-rata",
                            align: "right",
                            sort: (it) => it.averagePrice,
                            render: (it) => rp(it.averagePrice),
                          },
                          {
                            key: "value",
                            header: "Nilai",
                            align: "right",
                            sort: (it) => it.cost,
                            render: (it) => <span className="font-semibold text-slate-900">{rp(it.cost)}</span>,
                          },
                        ]}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Stock({
  store,
  partId,
  items,
  monthLabel,
  short,
}: {
  store: WebStockStore;
  partId?: string;
  items: HkItemRow[];
  monthLabel: string;
  short: string;
}) {
  const showInCol = supportsManualInColumn(store) || partId === "semi_finished";
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((i) => {
      if (tokens.length === 0) return true;
      const hay = `${i.item_name} ${i.item_code}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [items, search]);

  function handleDownloadCsv() {
    const csv = buildHkMonthlyCsv(items);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const slug = `${short}-${monthLabel || "stok"}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    a.download = `rekap-stok-${slug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-bold text-slate-900">
          Stok Terakhir · {items.length} barang
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative w-full max-w-xs sm:w-64">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari barang..."
              aria-label="Cari barang"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm focus:border-blue-600 focus:bg-white focus:outline-none"
            />
          </label>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={items.length === 0}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Download className="h-4 w-4" aria-hidden />
            Unduh CSV
          </button>
        </div>
      </div>
      <DataTable
        key={search}
        className="mt-3"
        rows={rows}
        rowKey={(i) => i.item_code}
        rank
        empty="Tidak ada barang yang cocok."
        columns={[
          {
            key: "code",
            header: "Kode Barang",
            sort: (i) => i.item_code,
            render: (i) => (
              <span className="code-wrap font-mono text-xs font-semibold text-slate-700">{i.item_code}</span>
            ),
          },
          {
            key: "name",
            header: "Barang",
            sort: (i) => i.item_name,
            render: (i) => (
              <span className="font-medium text-slate-900">{i.item_name}</span>
            ),
          },
          {
            key: "awal",
            header: "Awal",
            align: "right",
            sort: (i) => i.stock_awal,
            render: (i) => qty(i.stock_awal),
          },
          ...(showInCol
            ? [
                {
                  key: "in",
                  header: partId === "semi_finished" ? "Produksi" : "Masuk",
                  align: "right" as const,
                  sort: (i: HkItemRow) => i.total_in,
                  render: (i: HkItemRow) => <span className="text-emerald-800">{qty(i.total_in)}</span>,
                },
              ]
            : []),
          {
            key: "ingoing",
            header: "Ingoing",
            align: "right",
            sort: (i) => i.total_transfer_in ?? 0,
            render: (i) => (
              <span className="text-sky-800">{qty(i.total_transfer_in ?? 0)}</span>
            ),
          },
          {
            key: "out",
            header: "Keluar",
            align: "right",
            sort: (i) => i.total_out,
            render: (i) => (
              <span className="text-rose-800">{qty(i.total_out)}</span>
            ),
          },
          {
            key: "outgoing",
            header: "Outgoing",
            align: "right",
            sort: (i) => i.total_transfer_out ?? 0,
            render: (i) => (
              <span className="text-amber-800">{qty(i.total_transfer_out ?? 0)}</span>
            ),
          },
          {
            key: "stock",
            header: "Stok akhir",
            align: "right",
            sort: (i) => i.stock_akhir,
            render: (i) => `${qty(i.stock_akhir)} ${i.unit ?? ""}`,
          },
          {
            key: "price",
            header: "Harga rata-rata",
            align: "right",
            sort: (i) => i.average_price,
            render: (i) => rp(i.average_price),
          },
          {
            key: "value",
            header: "Nilai",
            align: "right",
            sort: (i) => i.stock_value,
            render: (i) => (
              <span className="font-semibold text-slate-900">
                {rp(i.stock_value)}
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}
