"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { ArrowRightLeft, PackageCheck, Search } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { getReceivingHistorySummaryAction } from "@/lib/actions/vhp-inventory";
import { formatDateID } from "@/lib/format-date";
import { storeDisplayName, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type { ReceivingHistoryRow, TransferHistoryRow } from "@/lib/sheets/vhp-master-queries";

type RangePreset = "today" | "7d" | "month" | "custom";
type ActiveList = "receiving" | "transfer";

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

/** Tab ringkasan riwayat Barang Masuk (Receiving VHP & manual) dan Transfer antar departemen. */
export function ReceivingSummarySection({
  todayIso,
  fixedStore,
}: {
  todayIso: string;
  /** Jika diisi, mengunci tampilan khusus ke satu departemen (dipakai di dalam tab departemen). */
  fixedStore?: WebStockStore;
}) {
  const [preset, setPreset] = useState<RangePreset>("month");
  const [customDate, setCustomDate] = useState<string>(todayIso);
  const [storeFilter, setStoreFilter] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [activeList, setActiveList] = useState<ActiveList>("receiving");
  const [userPickedList, setUserPickedList] = useState<boolean>(false);

  const [allowedStores, setAllowedStores] = useState<WebStockStore[]>([]);
  const [counts, setCounts] = useState({ vhpInCount: 0, manualInCount: 0, transferCount: 0 });
  const [receivings, setReceivings] = useState<ReceivingHistoryRow[]>([]);
  const [transfers, setTransfers] = useState<TransferHistoryRow[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const effectiveStore: WebStockStore | null = fixedStore ?? ((storeFilter || null) as WebStockStore | null);

  const { dateFrom, dateTo } = useMemo(() => {
    if (preset === "today") return { dateFrom: todayIso, dateTo: todayIso };
    if (preset === "7d") return { dateFrom: shiftIsoDays(todayIso, -6), dateTo: todayIso };
    if (preset === "custom") {
      const target = /^\d{4}-\d{2}-\d{2}$/.test(customDate) ? customDate : todayIso;
      return { dateFrom: target, dateTo: target };
    }
    return { dateFrom: monthStartIso(todayIso), dateTo: todayIso };
  }, [preset, customDate, todayIso]);

  useEffect(() => {
    let active = true;
    startTransition(async () => {
      const res = await getReceivingHistorySummaryAction({
        dateFrom,
        dateTo,
        store: effectiveStore,
      });
      if (!active) return;
      if (!res.ok) {
        setError(res.error);
        setLoadedOnce(true);
        return;
      }
      setError(null);
      setAllowedStores(res.data.allowedStores);
      setCounts(res.data.counts);
      setReceivings(res.data.receivings);
      setTransfers(res.data.transfers);
      setLoadedOnce(true);
    });
    return () => {
      active = false;
    };
  }, [dateFrom, dateTo, effectiveStore]);

  const effectiveActiveList: ActiveList =
    fixedStore && !userPickedList && loadedOnce && receivings.length === 0 && transfers.length > 0
      ? "transfer"
      : activeList;

  const queryTerms = useMemo(
    () =>
      search
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [search],
  );

  const filteredReceivings = useMemo(() => {
    if (queryTerms.length === 0) return receivings;
    return receivings.filter((r) => {
      const hay = `${r.item_code} ${r.item_name} ${r.supplier_or_doc} ${storeDisplayName(r.store)}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }, [receivings, queryTerms]);

  const filteredTransfers = useMemo(() => {
    if (queryTerms.length === 0) return transfers;
    return transfers.filter((t) => {
      const hay =
        `${t.item_code} ${t.item_name} ${t.note} ${storeDisplayName(t.from_store)} ${storeDisplayName(t.to_store)}`.toLowerCase();
      return queryTerms.every((q) => hay.includes(q));
    });
  }, [transfers, queryTerms]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-800 text-white">
              <PackageCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                {fixedStore ? `Barang Masuk · ${storeDisplayName(fixedStore)}` : "Barang Masuk"}
              </h2>
              <p className="text-sm text-slate-600">
                {fixedStore
                  ? `Ringkasan barang masuk dari VHP, masuk manual, dan distribusi transfer untuk ${storeDisplayName(fixedStore)} (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`
                  : `Ringkasan barang masuk dari VHP, masuk manual, dan distribusi antar departemen (${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}).`}
              </p>
            </div>
          </div>
        </div>

        {/* Saringan waktu, departemen, dan pencarian */}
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
                onClick={() => setPreset(opt.id)}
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
              onChange={(next) => setCustomDate(next)}
              aria-label="Pilih tanggal barang masuk"
              className="min-h-11 w-40 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          )}

          {!fixedStore && (
            <select
              value={storeFilter}
              onChange={(e) => setStoreFilter(e.target.value)}
              aria-label="Saring departemen"
              className="min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none"
            >
              <option value="">Semua Departemen</option>
              {allowedStores.map((st) => (
                <option key={st} value={st}>
                  {storeDisplayName(st)}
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
              placeholder="Cari barang, kode, atau supplier..."
              aria-label="Cari barang atau supplier"
              className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
            />
          </div>
        </div>

        {/* 3 angka ringkas */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">Masuk dari VHP</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-emerald-950">
              {counts.vhpInCount.toLocaleString("id-ID")}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">Masuk Manual</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">
              {counts.manualInCount.toLocaleString("id-ID")}
            </p>
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wide text-blue-800">Transfer Antar Departemen</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-blue-950">
              {counts.transferCount.toLocaleString("id-ID")}
            </p>
          </div>
        </div>
      </div>

      {/* Pemilih 2 daftar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setUserPickedList(true);
              setActiveList("receiving");
            }}
            aria-pressed={effectiveActiveList === "receiving"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              effectiveActiveList === "receiving" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <PackageCheck className="h-4 w-4" aria-hidden="true" />
            {`Riwayat Receiving (${filteredReceivings.length})`}
          </button>
          <button
            type="button"
            onClick={() => {
              setUserPickedList(true);
              setActiveList("transfer");
            }}
            aria-pressed={effectiveActiveList === "transfer"}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
              effectiveActiveList === "transfer" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
            {`Riwayat Distribusi / Transfer (${filteredTransfers.length})`}
          </button>
        </div>
        {pending && <span className="text-xs font-semibold text-slate-500">Memuat data...</span>}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-800">
          {error}
        </div>
      )}

      {!loadedOnce && pending ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
          Memuat riwayat barang masuk...
        </div>
      ) : effectiveActiveList === "receiving" ? (
        filteredReceivings.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
            Belum ada catatan barang masuk pada rentang tanggal dan saringan ini.
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse text-left">
                <thead className="border-b-2 border-slate-200 bg-slate-100">
                  <tr className="divide-x divide-slate-200">
                    <th className="w-32 px-3 py-3 text-sm font-bold text-slate-800">Tanggal</th>
                    <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Masuk ke Departemen</th>
                    <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                    <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Barang</th>
                    <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Jumlah &amp; Satuan</th>
                    <th className="w-56 px-3 py-3 text-sm font-bold text-slate-800">Supplier / No Nota</th>
                    <th className="w-28 px-3 py-3 text-center text-sm font-bold text-slate-800">Sumber</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredReceivings.map((r, idx) => (
                    <tr
                      key={r.id}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-medium text-slate-700">
                        {formatDateID(r.date)}
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">
                        {storeDisplayName(r.store)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                        {r.item_code}
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{r.item_name}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-emerald-800">
                        {`${fmtQty(r.qty)}${r.unit ? ` ${r.unit}` : ""}`}
                      </td>
                      <td className="px-3 py-2.5 text-sm text-slate-700">{r.supplier_or_doc}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-center">
                        <span
                          className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${
                            r.source === "vhp"
                              ? "bg-emerald-100 text-emerald-900"
                              : "bg-slate-200 text-slate-800"
                          }`}
                        >
                          {r.source === "vhp" ? "VHP" : "Manual"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : filteredTransfers.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          Belum ada catatan distribusi / transfer antar departemen pada rentang tanggal ini.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] border-collapse text-left">
              <thead className="border-b-2 border-slate-200 bg-slate-100">
                <tr className="divide-x divide-slate-200">
                  <th className="w-32 px-3 py-3 text-sm font-bold text-slate-800">Tanggal</th>
                  <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Dari Departemen</th>
                  <th className="w-44 px-3 py-3 text-sm font-bold text-slate-800">Ke Departemen</th>
                  <th className="w-28 px-3 py-3 text-sm font-bold text-slate-800">Article No</th>
                  <th className="px-3 py-3 text-sm font-bold text-slate-800">Nama Barang</th>
                  <th className="w-32 px-3 py-3 text-right text-sm font-bold text-slate-800">Jumlah &amp; Satuan</th>
                  <th className="w-48 px-3 py-3 text-sm font-bold text-slate-800">Catatan</th>
                  <th className="w-28 px-3 py-3 text-center text-sm font-bold text-slate-800">Sumber</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredTransfers.map((t, idx) => (
                  <tr
                    key={t.id}
                    className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                  >
                    <td className="whitespace-nowrap px-3 py-2.5 text-sm font-medium text-slate-700">
                      {formatDateID(t.date)}
                    </td>
                    <td className="px-3 py-2.5 text-sm font-semibold text-slate-800">
                      {storeDisplayName(t.from_store)}
                    </td>
                    <td className="px-3 py-2.5 text-sm font-semibold text-blue-900">
                      {storeDisplayName(t.to_store)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                      {t.item_code}
                    </td>
                    <td className="px-3 py-2.5 text-sm font-semibold text-slate-900">{t.item_name}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm font-bold tabular-nums text-blue-800">
                      {`${fmtQty(t.qty)}${t.unit ? ` ${t.unit}` : ""}`}
                    </td>
                    <td className="px-3 py-2.5 text-sm text-slate-700">{t.note}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-center">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          t.source === "vhp"
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-slate-200 text-slate-800"
                        }`}
                      >
                        {t.source === "vhp" ? "VHP" : "Manual"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
