"use client";

import { useMemo, useState } from "react";
import { BedDouble, CheckCircle2, Info, ShieldAlert } from "lucide-react";
import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import {
  compareHkOutAgainstVhpRooms,
  ROOM_SETUP_TYPES,
  type HkRoomAuditVerdict,
  type HkVhpRoomDay,
  type RoomSetupBasis,
  type RoomSetupTypeId,
} from "@/lib/sheets/hk-room-setup-compare";
import type { HkItemRow, HkMovementRow } from "@/lib/sheets/queries";

const num = (n: number | null) =>
  n === null ? "-" : n.toLocaleString("id-ID", { maximumFractionDigits: 2 });

const BASIS_OPTIONS: readonly { id: RoomSetupBasis; label: string; hint: string }[] = [
  {
    id: "paid_nights",
    label: "Malam Terisi Tamu",
    hint: "Paid + Day-Use + Compliment tamu (setiap malam kamar terisi)",
  },
  {
    id: "check_in_only",
    label: "Check-in Baru",
    hint: "Hanya kamar kedatangan baru (Arrival) pada rentang tanggal",
  },
  {
    id: "include_house_use",
    label: "Termasuk House Use",
    hint: "Paid + Day-Use + Compliment + kamar tamu House Use",
  },
];

function verdictStyle(verdict: HkRoomAuditVerdict) {
  switch (verdict) {
    case "wajar":
      return {
        box: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
        pill: "bg-emerald-700 text-white",
        Icon: CheckCircle2,
      };
    case "melebihi_batas":
      return {
        box: "border-rose-200 bg-rose-50/80 text-rose-950",
        pill: "bg-rose-600 text-white",
        Icon: ShieldAlert,
      };
    case "belum_ada_data":
      return {
        box: "border-slate-200 bg-slate-50 text-slate-800",
        pill: "bg-slate-600 text-white",
        Icon: Info,
      };
  }
}

export function HkRoomSetupPanel({
  days,
  items,
  movements,
  dateFrom,
  dateTo,
  initialRoomType = null,
}: {
  days: HkVhpRoomDay[];
  items: HkItemRow[];
  movements: HkMovementRow[];
  dateFrom: string;
  dateTo: string;
  initialRoomType?: RoomSetupTypeId | null;
}) {
  const [basis, setBasis] = useState<RoomSetupBasis>("paid_nights");
  const [selectedRoomType, setSelectedRoomType] = useState<RoomSetupTypeId | null>(initialRoomType);

  const result = useMemo(
    () =>
      compareHkOutAgainstVhpRooms({
        days,
        items,
        movements,
        dateFrom,
        dateTo,
        basis,
        roomType: selectedRoomType,
      }),
    [days, items, movements, dateFrom, dateTo, basis, selectedRoomType],
  );

  const activeBasisHint = BASIS_OPTIONS.find((b) => b.id === basis)?.hint ?? "";
  const vStyle = verdictStyle(result.verdict);
  const VerdictIcon = vStyle.Icon;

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
            {`Data kamar mengikuti VHP (non-OOO) · Acuan jatah per kamar hanya standarisasi · Periode ${formatDateID(dateFrom)} s.d. ${formatDateID(dateTo)}`}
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

      {/* Ringkasan VHP Room Revenue Breakdown & Kartu Tipe Kamar Dapat Diklik (Non-OOO) */}
      {result.archiveDaysCount === 0 ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-950">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <div>
            <p className="font-bold">Belum ada data arsip VHP Room Revenue Breakdown pada rentang tanggal ini.</p>
            <p className="mt-0.5 text-xs text-amber-900">
              Data kamar terjual dan kamar siap jual (non-OOO) dibaca otomatis dari arsip harian VHP Cloud (rf=25 &amp; rf=24). Pilih rentang tanggal yang sudah tersinkron.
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
              {basis === "check_in_only"
                ? "Check-in baru: "
                : basis === "include_house_use"
                  ? "Terisi: "
                  : "Terjual: "}
              <strong className="text-navy-900">
                {`${num(result.summary.basisRoomsTotal)} ${
                  basis === "check_in_only" ? "kamar" : "malam kamar"
                }`}
              </strong>
              {result.summary.periodAvailableNights > 0 &&
                result.summary.capacityDaysCount === result.archiveDaysCount && (
                  <>
                    {` dari ${num(result.summary.periodAvailableNights)} kamar-malam dapat terjual (non-OOO)`}
                    {basis !== "check_in_only" && result.summary.occupancyNonOooPct !== null && (
                      <strong className="text-navy-900">{` · Okupansi ${num(result.summary.occupancyNonOooPct)}%`}</strong>
                    )}
                  </>
                )}
              {result.summary.periodAvailableNights > 0 &&
                result.summary.capacityDaysCount > 0 &&
                result.summary.capacityDaysCount < result.archiveDaysCount &&
                basis !== "check_in_only" &&
                result.summary.occupancyNonOooPct !== null && (
                  <strong className="text-navy-900">
                    {` · Okupansi non-OOO ${num(result.summary.occupancyNonOooPct)}% (${num(result.summary.capacityDaysCount)}/${num(result.archiveDaysCount)} hari rf=24)`}
                  </strong>
                )}
            </span>
          </div>

          {result.summary.latestAvailableNonOooTotal !== null && (
            <p className="text-xs text-slate-600 tabular-nums">
              {`Kapasitas VHP (${result.summary.latestCapacityDate ? formatDateID(result.summary.latestCapacityDate) : "-"}): `}
              <strong className="text-slate-900">{`${num(result.summary.latestAvailableNonOooTotal)} kamar dapat terjual`}</strong>
              {` (dari ${num(result.summary.latestSaleableTotal)} kamar aktif VHP`}
              {(result.summary.latestOooTotal ?? 0) > 0
                ? `, dikurangi ${num(result.summary.latestOooTotal)} Out-of-Order)`
                : `, 0 Out-of-Order)`}
              {` · Paid ${num(result.summary.paidRooms)} (Day-Use ${num(result.summary.dayUseRooms)}) · Comp ${num(result.summary.compRooms)} · House Use ${num(result.summary.houseUseRooms)} · Check-in ${num(result.summary.arrivalsRooms)} / Stay-over ${num(result.summary.stayOverRooms)} · Pax ${num(result.summary.paidPax)}`}
            </p>
          )}

          {/* Pemilih tipe kamar interaktif: Semua Tipe atau klik kartu tipe kamar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-xs font-medium text-slate-600">
              {result.selectedRoomTypeLabel
                ? `Menampilkan standarisasi otomatis untuk ${result.selectedRoomTypeLabel} (klik lagi atau pilih Semua Tipe untuk gabungan)`
                : "Klik salah satu tipe kamar untuk melihat jatah standar tipe tersebut:"}
            </span>
            <button
              type="button"
              onClick={() => setSelectedRoomType(null)}
              aria-pressed={selectedRoomType === null}
              className={`min-h-8 rounded-lg px-3 py-1 text-xs font-bold transition ${
                selectedRoomType === null
                  ? "bg-navy-800 text-white shadow-sm"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              Semua Tipe
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {ROOM_SETUP_TYPES.map((rt) => {
              const cap = result.capacityByType[rt.id];
              const sold = result.roomTotalsByType[rt.id];
              const availNow = cap.latestAvailableNonOoo;
              const oooNow = cap.latestOoo ?? 0;
              const isSelected = selectedRoomType === rt.id;
              const capLine =
                availNow === null
                  ? "Data rf=24 belum tersedia"
                  : oooNow > 0
                    ? `${num(availNow)} siap jual (${num(oooNow)} OOO)`
                    : `${num(availNow)} siap jual`;
              const capTitle =
                availNow !== null
                  ? `${rt.label} · Data VHP per ${result.summary.latestCapacityDate ? formatDateID(result.summary.latestCapacityDate) : "-"}: ${num(availNow)} kamar dapat terjual dari ${num(cap.latestSaleable)} aktif VHP (${num(oooNow)} OOO). Akumulasi ${result.summary.capacityDaysCount} hari rf=24: ${num(cap.periodAvailableNights)} kamar-malam siap jual.`
                  : rt.label;
              return (
                <button
                  key={rt.id}
                  type="button"
                  data-room-type-card={rt.id}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedRoomType((prev) => (prev === rt.id ? null : rt.id))}
                  title={capTitle}
                  className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition focus-visible:outline-2 focus-visible:outline-navy-800 ${
                    isSelected
                      ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                      : "border-slate-200 bg-white text-slate-900 hover:border-navy-400 hover:bg-slate-50"
                  }`}
                >
                  <p
                    className={`truncate text-xs font-semibold ${
                      isSelected ? "text-white/90" : "text-slate-500"
                    }`}
                  >
                    {rt.shortLabel}
                  </p>
                  <p className="mt-0.5 flex items-baseline gap-1 tabular-nums">
                    <span className={`text-lg font-bold ${isSelected ? "text-white" : "text-slate-900"}`}>
                      {num(sold)}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        isSelected ? "text-white/80" : "text-slate-500"
                      }`}
                    >
                      {basis === "check_in_only"
                        ? "check-in"
                        : basis === "include_house_use"
                          ? "malam terisi"
                          : "malam terjual"}
                    </span>
                  </p>
                  <p
                    className={`text-[11px] font-medium tabular-nums ${
                      isSelected ? "text-white/90" : "text-slate-600"
                    }`}
                  >
                    {capLine}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              {`Total Room Revenue VHP (rf=25) pada rentang ini: `}
              <strong className="tabular-nums text-slate-700">
                {formatRp(Math.round(result.summary.roomRevenueLocal))}
              </strong>
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {result.summary.unmappedPaidRooms > 0 && (
                <span className="font-semibold text-amber-800">
                  {`${result.summary.unmappedPaidRooms} kamar berbayar belum memiliki tipe kamar di Pengaturan.`}
                </span>
              )}
              {basis === "include_house_use" && result.summary.unmappedHouseUseRooms > 0 && (
                <span className="font-semibold text-slate-600">
                  {`${num(result.summary.unmappedHouseUseRooms)} malam House Use (kamar mess/staf di luar kamar tamu) tidak masuk jatah tipe kamar.`}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ringkasan Status Tenang: hanya memperingatkan bila ada keluar melebihi batas */}
      <div className={`flex flex-wrap items-center gap-2.5 rounded-xl border px-4 py-3 ${vStyle.box}`}>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${vStyle.pill}`}>
          <VerdictIcon className="h-3.5 w-3.5" aria-hidden="true" />
          {result.verdictLabel}
        </span>
        <p className="text-sm leading-relaxed">{result.verdictDescription}</p>
      </div>

      {/* Catatan jujur bila tipe kamar tertentu diklik namun sebagian mutasi HK dicatat ke lokasi umum "Room" */}
      {result.archiveDaysCount > 0 && result.selectedRoomType && result.hasGenericRoomMovements && (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
          {`Catatan: Sebagian keluar HK pada periode ini dicatat dengan lokasi umum ("Room") tanpa rincian tipe kamar. Angka di bawah menampilkan keluar yang tercatat ke ${result.selectedRoomTypeLabel}; cek total gabungan seluruh kamar di `}
          <strong className="text-slate-800">Semua Tipe</strong>.
        </p>
      )}

      {/* Tabel Ringkas 3 Kolom: Barang, Keluar HK, Status */}
      {result.archiveDaysCount > 0 && (
        <div className="space-y-2.5">
          {result.rows.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
              Belum ada item amenities yang terdaftar di stok HK untuk tampilan ini.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase text-slate-600">
                  <tr className="divide-x divide-slate-200">
                    <th className="px-2.5 py-2.5 sm:px-3.5">Barang</th>
                    <th className="whitespace-nowrap px-2.5 py-2.5 text-right sm:px-3.5">Keluar HK</th>
                    <th className="px-2.5 py-2.5 sm:px-3.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.rows.map((row, idx) => {
                    const isOver = row.status === "melebihi_batas";
                    const primaryHk = row.matchedItems[0];
                    const subParts: string[] = [];
                    if (row.perRoomQty !== null) {
                      subParts.push(`${num(row.perRoomQty)} ${row.rule.sheetUnit}/kamar`);
                    }
                    if (primaryHk) {
                      const showHkName =
                        primaryHk.itemName.trim().toLowerCase() !== row.rule.name.trim().toLowerCase();
                      subParts.push(showHkName ? `${primaryHk.itemCode} · ${primaryHk.itemName}` : primaryHk.itemCode);
                    }
                    return (
                      <tr
                        key={row.rule.id}
                        className={`divide-x divide-slate-100 ${
                          isOver
                            ? "bg-rose-50/40"
                            : idx % 2 === 1
                              ? "bg-slate-50/50"
                              : "bg-white"
                        }`}
                      >
                        <td className="px-2.5 py-2.5 align-top sm:px-3.5">
                          <p className="font-semibold text-slate-900">{row.rule.name}</p>
                          {subParts.length > 0 && (
                            <p className="break-words text-xs text-slate-500">{subParts.join(" · ")}</p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right align-top tabular-nums sm:px-3.5">
                          <span className={`font-bold ${isOver ? "text-rose-700" : "text-slate-900"}`}>
                            {`${num(row.actualComparableQty)} ${row.rule.sheetUnit}`}
                          </span>
                          {row.rule.unitMode === "pack_to_piece" && row.actualRawQty > 0 && (
                            <span className="block text-[11px] text-slate-500">
                              {`${num(row.actualRawQty)} ${row.actualRawUnit ?? "Pack"} × ${row.rule.unitMultiplier}`}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-2.5 align-top sm:whitespace-nowrap sm:px-3.5">
                          <div className="flex flex-col items-start gap-0.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
                            <span
                              className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ${
                                isOver
                                  ? "bg-rose-100 text-rose-900"
                                  : row.status === "belum_ada_vhp"
                                    ? "bg-slate-100 text-slate-700"
                                    : "bg-emerald-100 text-emerald-900"
                              }`}
                            >
                              {isOver
                                ? "Melebihi Batas"
                                : row.status === "belum_ada_vhp"
                                  ? "Belum Ada Data"
                                  : "Wajar"}
                            </span>
                            {row.maxAllowedQty !== null && (
                              <span
                                className={`whitespace-nowrap text-xs tabular-nums ${
                                  isOver ? "font-semibold text-rose-700" : "text-slate-500"
                                }`}
                              >
                                {`maks ${num(row.maxAllowedQty)} ${row.rule.sheetUnit}`}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-xs text-slate-500">
            Keluar lebih sedikit atau 0 dianggap wajar karena tidak semua tamu menghabiskan seluruh amenities. Hanya pemakaian yang melebihi batas kamar terjual VHP yang ditandai.
            {result.excludedUncoveredOutMovements > 0
              ? ` ${num(result.excludedUncoveredOutMovements)} mutasi keluar HK pada tanggal yang belum masuk arsip VHP dikecualikan agar perbandingan imbang.`
              : ""}
            {result.excludedNonRoomOutMovements > 0
              ? ` ${num(result.excludedNonRoomOutMovements)} mutasi keluar ke lokasi non-kamar (seperti Public Area, Laundry, Lobby, atau Meeting Room) dikecualikan.`
              : ""}
            {result.bulkOrDispenserNames.length > 0
              ? ` Kemasan curah/dispenser (${result.bulkOrDispenserNames.join(", ")}) tidak dibandingkan per pcs.`
              : ""}
          </p>
        </div>
      )}
    </section>
  );
}
