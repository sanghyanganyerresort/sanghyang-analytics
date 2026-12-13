"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, Download, Search, ShieldCheck } from "lucide-react";
import { formatRp } from "@/lib/format-currency";
import { formatDateID, formatDateTimeWIB } from "@/lib/format-date";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import {
  buildHkMonthlyCsv,
  storeDisplayName,
  supportsManualInColumn,
  type StoreTransferRow,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import type {
  HkItemRow,
  HkMovementRow,
  StoreWebMeta,
} from "@/lib/sheets/queries";
import type { LocationUsageGroup } from "./sheets-dashboard-tabs";
import { AuditLogModal } from "./audit-log-modal";
import { EngineeringJobs, type EngineeringJobsData } from "./engineering-jobs";
import { HkDailyInput } from "./hk-daily-input";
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

type View = "jobs" | "input" | "hk" | "pemakaian" | "stock";

/** One stock sheet (HK, Main Store, Engineering, beverage store), one month tab at a time (the latest unless picked). */
export function HkSection({
  store = "hk",
  items,
  movements = [],
  transfers = [],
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
  splitNote = 'Lokasi gabungan (misal "SRD & BC") dibagi rata ke tiap lokasi.',
  enableWebInput = false,
  webMeta,
  auditLogs,
  todayIso,
  canEdit = false,
  readOnly = false,
  engineering,
}: {
  store?: WebStockStore;
  items: HkItemRow[];
  movements?: HkMovementRow[];
  transfers?: StoreTransferRow[];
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
  /** Engineering tab only, for accounts with Engineering access: WO/RAB list right after Input Harian (owner, 8 Dec 2026). */
  engineering?: EngineeringJobsData;
}) {
  const showWebInput = enableWebInput;
  const hasWebMode = enableWebInput || Boolean(webMeta);
  const VIEWS: { id: View; label: string }[] = [
    ...(showWebInput ?
      [{ id: "input" as const, label: "Input Harian" }]
    : []),
    ...(engineering ? [{ id: "jobs" as const, label: "Pekerjaan" }] : []),
    { id: "hk", label: "Ringkasan" },
    { id: "pemakaian", label: "Pemakaian & Transfer" },
    { id: "stock", label: "Stok Terakhir" },
  ];
  const [view, setView] = useState<View>(showWebInput ? "input" : engineering ? "jobs" : "hk");
  const activeView: View = !showWebInput && view === "input" ? "hk" : view;
  const jobsView = activeView === "jobs";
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
              {jobsView ? `${title} · Pekerjaan` : `${title} ${monthLabel}`}
            </h2>
            {hasWebMode && !jobsView && (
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
            {jobsView ?
              "Work Order dan RAB; stok yang dipakai WO berkurang dari stok Engineering di tab sebelah"
            : isWebMonth ?
              `Terakhir diubah ${monthUpdated ? formatDateTimeWIB(monthUpdated) : "-"}`
            : hasWebMode ?
              `Arsip ${monthLabel} dari Google Sheets`
            : `Dari ${sheetName} · terakhir diperbarui: ${syncedAt ? formatDateTimeWIB(syncedAt) : "-"}`
            }
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {months.length > 1 && month && !jobsView && (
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
                onClick={() => setView(v.id)}
                aria-pressed={activeView === v.id}
                className={`min-h-11 rounded-lg px-4 py-2 text-base font-bold transition ${activeView === v.id ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}>
                {v.label}
              </button>
            ))}
          </div>
          {activeView !== "input" && !jobsView && auditLogs && (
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
      {activeView === "hk" && <Summary store={store} partId={partId} totals={totals} items={items} usage={usage} />}
      {activeView === "pemakaian" && (
        <Usage key={partId ?? "all"} store={store} usage={usage} transfers={transfers} splitNote={splitNote} />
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
  totals,
  items,
  usage,
}: {
  store: WebStockStore;
  partId?: string;
  totals: Record<"awal" | "masuk" | "ingoing" | "keluar" | "outgoing" | "akhir", number>;
  items: HkItemRow[];
  usage: LocationUsageGroup[];
}) {
  const showInCard = supportsManualInColumn(store) || partId === "semi_finished";
  const topItems = [...items]
    .filter((i) => (i.total_out ?? 0) > 0)
    .map((i) => ({
      ...i,
      cost:
        i.average_price !== null && i.average_price >= 0
          ? (i.total_out ?? 0) * i.average_price
          : null,
    }))
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || (b.total_out ?? 0) - (a.total_out ?? 0))
    .slice(0, 5);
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
          <ul className="mt-3 divide-y divide-slate-100">
            {usage.slice(0, 5).map((g) => (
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
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-lg font-bold text-slate-900">
            Barang paling banyak keluar
          </h3>
          <ul className="mt-3 divide-y divide-slate-100">
            {topItems.map((i) => (
              <li
                key={i.item_code}
                className="flex items-center justify-between gap-3 py-2 text-base">
                <span className="min-w-0 font-medium text-slate-800">
                  {i.item_name}{" "}
                  <span className="text-sm text-slate-500">
                    · {qty(i.total_out)} {i.unit ?? ""}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                  {rp(i.cost)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Usage({
  store,
  usage,
  transfers,
  splitNote,
}: {
  store: WebStockStore;
  usage: LocationUsageGroup[];
  transfers: StoreTransferRow[];
  splitNote: string;
}) {
  const [open, setOpen] = useState<string | null>(usage[0]?.label ?? null);
  const total = usage.reduce((s, g) => s + g.value, 0);
  const postedTransfers = transfers.filter((t) => t.status === "posted" && !t.reconciled_by_transfer_id);
  const outgoingTransfers = postedTransfers.filter((t) => t.from_store === store);
  const ingoingTransfers = postedTransfers.filter((t) => t.to_store === store);
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-lg font-bold text-slate-900">
            Pemakaian Keluar (OUT) per lokasi
          </h3>
          <p className="text-base font-semibold tabular-nums text-slate-900">
            Total {rp(total)}
          </p>
        </div>
        {splitNote && <p className="text-sm text-slate-600">{splitNote}</p>}
        <div className="mt-3 divide-y divide-slate-100">
          {usage.length === 0 ? (
            <p className="py-4 text-sm text-slate-500">Belum ada pemakaian keluar (OUT) pada bulan ini.</p>
          ) : (
            usage.map((g) => {
              const isOpen = open === g.label;
              return (
                <div key={g.label}>
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : g.label)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left">
                    <span className="flex items-center gap-2 text-base font-semibold text-slate-900">
                      {isOpen ?
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      : <ChevronRight className="h-4 w-4 text-slate-400" />}
                      {g.label}
                      <span className="text-sm font-normal text-slate-500">
                        {g.items.length} barang
                      </span>
                    </span>
                    <span className="text-base font-bold tabular-nums text-slate-900">
                      {rp(g.value)}
                    </span>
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
                          render: (it) => (
                            <span className="text-slate-800">{it.name}</span>
                          ),
                        },
                        {
                          key: "qty",
                          header: "Keluar",
                          align: "right",
                          sort: (it) => it.qty,
                          render: (it) => `${qty(it.qty)} ${it.unit ?? ""}`,
                        },
                        ...(g.items.some((it) => it.jobs?.length) ?
                          [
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
                          render: (it) => (
                            <span className="font-semibold text-slate-900">
                              {rp(it.cost)}
                            </span>
                          ),
                        },
                      ]}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-lg font-bold text-slate-900">Outgoing</h3>
            <span className="text-sm font-semibold text-amber-800">{outgoingTransfers.length} transaksi</span>
          </div>
          {outgoingTransfers.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Belum ada Outgoing pada bulan ini.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Tanggal</th>
                    <th className="py-2 pr-3">Ke Divisi</th>
                    <th className="py-2 pr-3">Barang</th>
                    <th className="py-2 text-right">Jumlah</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {outgoingTransfers.map((tr) => (
                    <tr key={tr.id}>
                      <td className="whitespace-nowrap py-2 pr-3 text-slate-600">{formatDateID(tr.transfer_date)}</td>
                      <td className="py-2 pr-3 font-semibold text-slate-800">{storeDisplayName(tr.to_store)}</td>
                      <td className="py-2 pr-3 text-slate-800">
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>{tr.item_name}</span>
                          {tr.source === "vhp_sync" && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                              VHP
                            </span>
                          )}
                        </span>
                        {(tr.doc_no || tr.note) && (
                          <span className="block text-xs text-slate-500">
                            {[tr.doc_no ? `Bon: ${tr.doc_no}` : null, tr.note].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right font-bold tabular-nums text-amber-800">
                        -{qty(tr.qty)} {tr.unit ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-lg font-bold text-slate-900">Terima Transfer (Ingoing)</h3>
            <span className="text-sm font-semibold text-sky-800">{ingoingTransfers.length} transaksi</span>
          </div>
          {ingoingTransfers.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Belum ada terima transfer pada bulan ini.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Tanggal</th>
                    <th className="py-2 pr-3">Dari Divisi</th>
                    <th className="py-2 pr-3">Barang</th>
                    <th className="py-2 text-right">Jumlah</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ingoingTransfers.map((tr) => (
                    <tr key={tr.id}>
                      <td className="whitespace-nowrap py-2 pr-3 text-slate-600">{formatDateID(tr.transfer_date)}</td>
                      <td className="py-2 pr-3 font-semibold text-slate-800">{storeDisplayName(tr.from_store)}</td>
                      <td className="py-2 pr-3 text-slate-800">
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>{tr.item_name}</span>
                          {tr.source === "vhp_sync" && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                              VHP
                            </span>
                          )}
                        </span>
                        {(tr.doc_no || tr.note) && (
                          <span className="block text-xs text-slate-500">
                            {[tr.doc_no ? `Bon: ${tr.doc_no}` : null, tr.note].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right font-bold tabular-nums text-sky-800">
                        +{qty(tr.qty)} {tr.unit ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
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
          Stock terakhir · {items.length} barang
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
