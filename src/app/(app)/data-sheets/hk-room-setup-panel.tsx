"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, BedDouble, CheckCircle2, Info } from "lucide-react";
import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import {
  compareHkOutAgainstVhpRooms,
  ROOM_SETUP_TYPES,
  type AmenityComparisonRow,
  type AmenityComparisonStatus,
  type HkVhpRoomDay,
  type RoomSetupBasis,
  type StandardAmenityRule,
} from "@/lib/sheets/hk-room-setup-compare";
import type { HkItemRow, HkMovementRow } from "@/lib/sheets/queries";

const num = (n: number | null) =>
  n === null ? "-" : n.toLocaleString("id-ID", { maximumFractionDigits: 2 });

const BASIS_OPTIONS: readonly { id: RoomSetupBasis; label: string; hint: string }[] = [
  {
    id: "paid_nights",
    label: "Malam Terisi Tamu",
    hint: "Paid + Day-Use + Compliment (setiap malam kamar terisi)",
  },
  {
    id: "check_in_only",
    label: "Check-in Baru",
    hint: "Hanya kamar kedatangan baru (Arrival) pada rentang tanggal",
  },
  {
    id: "include_house_use",
    label: "Termasuk House Use",
    hint: "Paid + Day-Use + Compliment + kamar House Use",
  },
];

type SubTab = "amenities" | "extra" | "linen";
type StatusFilter = "all" | AmenityComparisonStatus;

function statusBadge(status: AmenityComparisonStatus): { label: string; cls: string } {
  switch (status) {
    case "sesuai":
      return { label: "Sesuai (±10%)", cls: "bg-emerald-100 text-emerald-900" };
    case "di_atas_standar":
      return { label: "Di Atas Standar", cls: "bg-rose-100 text-rose-900" };
    case "di_bawah_standar":
      return { label: "Di Bawah Standar", cls: "bg-amber-100 text-amber-950" };
    case "beda_satuan":
      return { label: "Beda Satuan / Dispenser", cls: "bg-sky-100 text-sky-900" };
    case "belum_di_stok_hk":
      return { label: "Belum di Stok HK", cls: "bg-slate-100 text-slate-600" };
    case "belum_ada_vhp":
      return { label: "Belum Ada Arsip VHP", cls: "bg-slate-100 text-slate-600" };
  }
}

function formatRawParts(row: AmenityComparisonRow): string {
  const unitTotals = new Map<string, number>();
  for (const part of row.actualRawParts) {
    const unitKey = (part.unit ?? "").trim();
    if (part.qty > 0 || row.actualRawParts.length === 1) {
      unitTotals.set(unitKey, (unitTotals.get(unitKey) ?? 0) + part.qty);
    }
  }
  const activeParts = [...unitTotals.entries()].filter(([, q]) => q > 0);
  if (activeParts.length === 0) {
    return `${num(row.actualRawQty)} ${row.actualRawUnit ?? ""}`.trim();
  }
  return activeParts.map(([u, q]) => `${num(q)} ${u}`.trim()).join(" + ");
}

function formatRuleMatrix(rule: StandardAmenityRule): string {
  const p = rule.perRoom;
  return `${p.krakatau}/${p.krakatau_suite}/${p.sanghyang_deluxe}/${p.sanghyang_suite}/${p.baduy_condo}/${p.baduy_suite}`;
}

export function HkRoomSetupPanel({
  days,
  items,
  movements,
  dateFrom,
  dateTo,
}: {
  days: HkVhpRoomDay[];
  items: HkItemRow[];
  movements: HkMovementRow[];
  dateFrom: string;
  dateTo: string;
}) {
  const [basis, setBasis] = useState<RoomSetupBasis>("paid_nights");
  const [subTab, setSubTab] = useState<SubTab>("amenities");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const result = useMemo(
    () =>
      compareHkOutAgainstVhpRooms({
        days,
        items,
        movements,
        dateFrom,
        dateTo,
        basis,
      }),
    [days, items, movements, dateFrom, dateTo, basis],
  );

  const visibleAmenities = useMemo(
    () =>
      statusFilter === "all"
        ? result.amenities
        : result.amenities.filter((row) => row.status === statusFilter),
    [result.amenities, statusFilter],
  );

  const activeBasisHint = BASIS_OPTIONS.find((b) => b.id === basis)?.hint ?? "";

  const statusChips: { id: StatusFilter; label: string; count: number; tone: string }[] = [
    { id: "all", label: "Semua", count: result.amenities.length, tone: "border-slate-200 text-slate-700" },
    { id: "di_atas_standar", label: "Di Atas Standar", count: result.counts.diAtasStandar, tone: "border-rose-200 bg-rose-50/70 text-rose-900" },
    { id: "di_bawah_standar", label: "Di Bawah Standar", count: result.counts.diBawahStandar, tone: "border-amber-200 bg-amber-50/70 text-amber-950" },
    { id: "sesuai", label: "Sesuai (±10%)", count: result.counts.sesuai, tone: "border-emerald-200 bg-emerald-50/70 text-emerald-900" },
    { id: "beda_satuan", label: "Beda Satuan/Dispenser", count: result.counts.bedaSatuan, tone: "border-sky-200 bg-sky-50/70 text-sky-900" },
    { id: "belum_di_stok_hk", label: "Belum di Stok HK", count: result.counts.belumDiStokHk, tone: "border-slate-200 bg-slate-50 text-slate-600" },
    ...(result.counts.belumAdaVhp > 0
      ? [{ id: "belum_ada_vhp" as const, label: "Belum Ada Arsip VHP", count: result.counts.belumAdaVhp, tone: "border-slate-200 bg-slate-50 text-slate-600" }]
      : []),
  ];

  return (
    <section
      aria-label="Perbandingan HK vs Room Revenue Breakdown VHP"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      {/* Header + pilihan basis perhitungan */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BedDouble className="h-5 w-5 text-navy-800" aria-hidden="true" />
            <h3 className="text-lg font-bold text-slate-900">
              Perbandingan Keluar HK vs Room Revenue Breakdown (VHP)
            </h3>
          </div>
          <p className="mt-0.5 text-sm text-slate-600">
            {`Acuan Standard Room Set Up 2021 · Periode ${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}`}
          </p>
        </div>

        <div className="flex flex-col items-start gap-1 sm:items-end">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
            {BASIS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setBasis(opt.id)}
                aria-pressed={basis === opt.id}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  basis === opt.id
                    ? "bg-navy-800 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-500">{activeBasisHint}</p>
        </div>
      </div>

      {/* Ringkasan VHP Room Revenue Breakdown */}
      {result.archiveDaysCount === 0 ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-950">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <div>
            <p className="font-bold">Belum ada data arsip VHP Room Revenue Breakdown pada rentang tanggal ini.</p>
            <p className="mt-0.5 text-xs text-amber-900">
              Data kamar diambil otomatis dari arsip harian VHP Cloud (rf=25 &amp; rf=24). Pilih rentang tanggal yang sudah tersinkron atau cek tab Cek 2 Par Linen.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span className="font-semibold text-slate-800">
              {`Arsip VHP: ${result.archiveDaysCount} hari (${result.coveredDateMin ? formatDateID(result.coveredDateMin) : "-"} s.d. ${result.coveredDateMax ? formatDateID(result.coveredDateMax) : "-"})`}
            </span>
            <span className="tabular-nums">
              {`Basis aktif: `}
              <strong className="text-navy-900">{`${num(result.summary.basisRoomsTotal)} kamar`}</strong>
              {` · Paid ${num(result.summary.paidRooms)} (Day-Use ${num(result.summary.dayUseRooms)}) · Comp ${num(result.summary.compRooms)} · House Use ${num(result.summary.houseUseRooms)} · Check-in ${num(result.summary.arrivalsRooms)} / Stay-over ${num(result.summary.stayOverRooms)} · Pax ${num(result.summary.paidPax)}`}
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {ROOM_SETUP_TYPES.map((rt) => (
              <div
                key={rt.id}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2"
              >
                <p className="truncate text-xs font-semibold text-slate-500" title={rt.label}>
                  {rt.shortLabel}
                </p>
                <p className="mt-0.5 text-lg font-bold tabular-nums text-slate-900">
                  {num(result.roomTotalsByType[rt.id])}
                </p>
                <p className="text-[11px] text-slate-400">
                  {rt.unitsVhp === rt.units2021
                    ? `${rt.unitsVhp} unit`
                    : `${rt.unitsVhp} unit VHP (2021: ${rt.units2021})`}
                </p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              {`Total Room Revenue VHP (rf=25) pada rentang ini: `}
              <strong className="tabular-nums text-slate-700">{formatRp(Math.round(result.summary.roomRevenueLocal))}</strong>
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {result.summary.unmappedPaidRooms > 0 && (
                <span className="font-semibold text-amber-800">
                  {`${result.summary.unmappedPaidRooms} kamar berbayar belum memiliki tipe kamar di Pengaturan.`}
                </span>
              )}
              {basis === "include_house_use" && result.summary.unmappedHouseUseRooms > 0 && (
                <span className="font-semibold text-slate-600">
                  {`${num(result.summary.unmappedHouseUseRooms)} malam House Use (kamar mess/staf di luar 61 kamar tamu) tidak masuk jatah tipe kamar.`}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sub-tab: Guest Amenities / Barang Kamar Lain / Cek 2 Par Linen */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1">
          {(
            [
              { id: "amenities", label: `Guest Amenities vs VHP (${result.amenities.length})` },
              { id: "extra", label: `Barang Kamar Lain (${result.extraRoomItems.length})` },
              { id: "linen", label: `Cek 2 Par Linen (${result.linenParChecks.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              aria-pressed={subTab === tab.id}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                subTab === tab.id
                  ? "bg-navy-800 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === "amenities" && (
        <div className="space-y-3">
          {/* Saringan status cepat */}
          <div className="flex flex-wrap items-center gap-1.5">
            {statusChips.map((chip) => {
              const active = statusFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setStatusFilter(chip.id)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                    active
                      ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                      : `${chip.tone} hover:border-slate-400`
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                      active ? "bg-white/20 text-white" : "bg-white/80 text-slate-700"
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[920px] border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase text-slate-600">
                <tr className="divide-x divide-slate-200">
                  <th className="px-3 py-2.5">Item Standar</th>
                  <th className="px-3 py-2.5">Kode &amp; Barang HK</th>
                  <th className="px-3 py-2.5 text-center" title="Jatah per kamar: Krakatau / Krakatau Suite / Sanghyang Deluxe / Sanghyang Suite / Baduy Condo / Baduy Suite">
                    Jatah/Kamar
                    <span className="block text-[10px] font-medium normal-case text-slate-500">
                      K/KS/SRD/SS/BC/BS
                    </span>
                  </th>
                  <th className="px-3 py-2.5 text-right">Standar (VHP)</th>
                  <th className="px-3 py-2.5 text-right">Aktual OUT HK</th>
                  <th className="px-3 py-2.5 text-right">Selisih</th>
                  <th className="px-3 py-2.5 text-right" title="Patokan jumlah stok yang harus ada (kolom hijau Min–Max Standard Room Set Up 2021)">
                    Stok HK (Min–Max)
                  </th>
                  <th className="px-3 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleAmenities.map((row, idx) => {
                  const badge = statusBadge(row.status);
                  const deltaClass =
                    row.deltaQty === null
                      ? "text-slate-400"
                      : row.status === "di_atas_standar"
                        ? "text-rose-700"
                        : row.status === "di_bawah_standar"
                          ? "text-amber-800"
                          : "text-emerald-800";
                  return (
                    <tr
                      key={row.rule.id}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="px-3 py-2.5 align-top">
                        <p className="font-semibold text-slate-900">{row.rule.name}</p>
                        <p className="text-xs text-slate-500">
                          {`Satuan acuan: ${row.rule.sheetUnit}`}
                        </p>
                        {row.rule.note && (
                          <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                            {row.rule.note}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top text-xs">
                        {row.matchedItems.length === 0 ? (
                          <span className="italic text-slate-400">Belum ada di stok HK</span>
                        ) : (
                          <div className="space-y-1">
                            {row.matchedItems.map((m) => (
                              <div key={m.itemCode}>
                                <span className="font-semibold text-slate-800">{m.itemName}</span>
                                <span className="block tabular-nums text-slate-500">
                                  {`${m.itemCode} · ${m.unit ?? "-"}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-center align-top font-mono text-xs text-slate-700">
                        {formatRuleMatrix(row.rule)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums">
                        {row.expectedQty === null ? (
                          <span className="text-slate-400">-</span>
                        ) : (
                          <>
                            <span className="font-bold text-slate-900">{num(row.expectedQty)}</span>
                            <span className="block text-[11px] text-slate-500">{row.rule.sheetUnit}</span>
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums">
                        {row.status === "belum_di_stok_hk" ? (
                          <span className="text-slate-400">-</span>
                        ) : row.actualComparableQty !== null ? (
                          <>
                            <span className="font-bold text-slate-900">
                              {`${num(row.actualComparableQty)} ${row.rule.sheetUnit}`}
                            </span>
                            {row.rule.unitMode === "pack_to_piece" && (
                              <span className="block text-[11px] text-slate-500">
                                {`${num(row.actualRawQty)} ${row.actualRawUnit ?? "Pack"} × ${row.rule.unitMultiplier}`}
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="font-bold text-sky-900">
                              {formatRawParts(row)}
                            </span>
                            <span className="block text-[11px] text-slate-500">Satuan stok HK</span>
                          </>
                        )}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-2.5 text-right align-top font-bold tabular-nums ${deltaClass}`}>
                        {row.deltaQty === null ? (
                          "-"
                        ) : (
                          <>
                            <span>
                              {`${row.deltaQty > 0 ? "+" : ""}${num(row.deltaQty)}`}
                            </span>
                            {row.ratioPct !== null && (
                              <span className="block text-[11px] font-semibold">
                                {`${num(row.ratioPct)}%`}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right align-top tabular-nums">
                        {row.stockAkhirComparable === null ? (
                          <span className="text-xs text-slate-400">
                            {row.rule.minStock2021 !== null && row.rule.maxStock2021 !== null
                              ? `${num(row.rule.minStock2021)}–${num(row.rule.maxStock2021)}`
                              : "-"}
                          </span>
                        ) : (
                          <>
                            <span
                              className={`font-bold ${
                                row.stockParStatus === "di_bawah_min"
                                  ? "text-rose-700"
                                  : row.stockParStatus === "di_atas_max"
                                    ? "text-amber-800"
                                    : row.stockParStatus === "tanpa_patokan"
                                      ? "text-slate-900"
                                      : "text-emerald-800"
                              }`}
                            >
                              {`${num(row.stockAkhirComparable)} ${row.rule.sheetUnit}`}
                            </span>
                            <span className="block text-[11px] text-slate-500">
                              {row.rule.minStock2021 !== null && row.rule.maxStock2021 !== null
                                ? `Min ${num(row.rule.minStock2021)} · Max ${num(row.rule.maxStock2021)}`
                                : "Operasional 2026"}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 align-top">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">
            Toleransi status Sesuai adalah 90% s.d. 110% dari standar VHP. Kolom Aktual OUT HK menghitung seluruh mutasi keluar operasional (tidak termasuk Outgoing transfer antar gudang).
          </p>
        </div>
      )}

      {subTab === "extra" && (
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            Barang yang keluar ke lokasi kamar pada periode ini di luar daftar Guest Amenities (misalnya Bayfresh, pembersih, atau perlengkapan khusus kamar).
          </p>
          {result.extraRoomItems.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-600">
              Tidak ada barang kamar di luar daftar standar 2021 pada periode ini.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase text-slate-600">
                  <tr className="divide-x divide-slate-200">
                    <th className="px-3 py-2.5">Kode</th>
                    <th className="px-3 py-2.5">Nama Barang HK</th>
                    <th className="px-3 py-2.5 text-right">Keluar (OUT)</th>
                    <th className="px-3 py-2.5">Lokasi Tercatat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.extraRoomItems.map((it, idx) => (
                    <tr
                      key={it.itemCode}
                      className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-600">
                        {it.itemCode}
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-slate-900">{it.itemName}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums text-rose-800">
                        {`${num(it.qtyOut)} ${it.unit ?? ""}`.trim()}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-600">{it.locations.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === "linen" && (
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            Perbandingan Stok Akhir HK bulan aktif terhadap acuan 2 Par Stock Linen &amp; Towel pada dokumen Standard Room Set Up 2021.
          </p>
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase text-slate-600">
                <tr className="divide-x divide-slate-200">
                  <th className="px-3 py-2.5">Item Linen / Towel (2021)</th>
                  <th className="px-3 py-2.5">Barang di Stok HK</th>
                  <th className="px-3 py-2.5 text-right">Target 2 Par</th>
                  <th className="px-3 py-2.5 text-right">Stok Akhir HK</th>
                  <th className="px-3 py-2.5 text-right">Selisih</th>
                  <th className="px-3 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.linenParChecks.map((row, idx) => (
                  <tr
                    key={row.rule.id}
                    className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                  >
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-slate-900">{row.rule.name}</p>
                      {row.rule.note && (
                        <p className="text-[11px] text-slate-500">{row.rule.note}</p>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-700">
                      {row.matchedNames.length > 0 ? row.matchedNames.join(", ") : "-"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums text-slate-700">
                      {num(row.rule.twoParStock2021)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums text-slate-900">
                      {num(row.actualStockAkhir)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums ${
                        row.ok ? "text-emerald-800" : "text-rose-700"
                      }`}
                    >
                      {`${row.deltaFrom2Par > 0 ? "+" : ""}${num(row.deltaFrom2Par)}`}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {row.ok ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Cukup
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-900">
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                          Di Bawah 2 Par
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
