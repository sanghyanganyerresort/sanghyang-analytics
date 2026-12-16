"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Bell, Check, Copy, X } from "lucide-react";
import { formatDateID } from "@/lib/format-date";
import { storeDisplayName, type OutgoingDay1To8Discrepancy, type WebStockStore } from "@/lib/sheets/hk-web-input";

function fmtQty(n: number): string {
  const r = Math.round(n * 1000) / 1000;
  return r.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

function kindLabel(kind: OutgoingDay1To8Discrepancy["kind"]): { text: string; cls: string } {
  if (kind === "only_manual") {
    return { text: "Hanya di Input Manual", cls: "bg-amber-100 text-amber-950" };
  }
  if (kind === "only_vhp") {
    return { text: "Hanya di VHP (Belum Input Manual)", cls: "bg-rose-100 text-rose-900" };
  }
  return { text: "Selisih Jumlah", cls: "bg-orange-100 text-orange-950" };
}

/**
 * Lonceng notifikasi kondisional di sebelah kiri tombol "Tarik Data Sekarang".
 * Hanya muncul mulai tanggal 9 ke atas DAN hanya ketika benar-benar ada selisih Outgoing tanggal 1-8
 * antara input manual web dan data transfer VHP Cloud. Bila tidak ada selisih, tidak merender apa pun (null).
 */
export function OutgoingDiscrepancyBell({
  discrepancies,
}: {
  discrepancies: readonly OutgoingDay1To8Discrepancy[];
}) {
  const [open, setOpen] = useState(false);
  const [deptFilter, setDeptFilter] = useState<string>("ALL");
  const [copiedWa, setCopiedWa] = useState(false);

  const deptOptions = useMemo(() => {
    const set = new Set<WebStockStore>();
    for (const d of discrepancies) {
      set.add(d.fromStore);
      set.add(d.toStore);
    }
    return [...set]
      .map((store) => ({ store, label: storeDisplayName(store) }))
      .sort((a, b) => a.label.localeCompare(b.label, "id"));
  }, [discrepancies]);

  const effectiveDeptFilter =
    deptFilter === "ALL" || deptOptions.some((o) => o.store === deptFilter) ? deptFilter : "ALL";

  const filteredDiscrepancies = useMemo(() => {
    if (effectiveDeptFilter === "ALL") return discrepancies;
    return discrepancies.filter(
      (d) => d.fromStore === effectiveDeptFilter || d.toStore === effectiveDeptFilter,
    );
  }, [discrepancies, effectiveDeptFilter]);

  const groupedByDate = useMemo(() => {
    const map = new Map<string, OutgoingDay1To8Discrepancy[]>();
    for (const d of filteredDiscrepancies) {
      const list = map.get(d.transferDate) ?? [];
      list.push(d);
      map.set(d.transferDate, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredDiscrepancies]);

  async function handleCopyWa() {
    const scopeLabel =
      effectiveDeptFilter === "ALL"
        ? "Semua Departemen"
        : storeDisplayName(effectiveDeptFilter as WebStockStore);
    const lines: string[] = [
      `*Selisih Outgoing Tgl 1-8 (${scopeLabel})*`,
      `Total: ${filteredDiscrepancies.length} temuan`,
    ];
    for (const [dateIso, rows] of groupedByDate) {
      lines.push(`\n*Tanggal ${formatDateID(dateIso)}* (${rows.length})`);
      for (const r of rows) {
        const unit = r.unit ? ` ${r.unit}` : "";
        const diffTxt = r.diffQty > 0 ? `+${fmtQty(r.diffQty)}` : fmtQty(r.diffQty);
        lines.push(
          `- ${storeDisplayName(r.fromStore)} -> ${storeDisplayName(r.toStore)} | ${r.itemName} (${r.itemCode}): Manual ${fmtQty(r.manualQty)}${unit} vs VHP ${fmtQty(r.vhpQty)}${unit} (Selisih ${diffTxt}, ${kindLabel(r.kind).text})`,
        );
      }
    }
    try {
      await navigator.clipboard?.writeText(lines.join("\n"));
      setCopiedWa(true);
      window.setTimeout(() => setCopiedWa(false), 2000);
    } catch {
      // Clipboard tidak tersedia di lingkungan non-secure.
    }
  }

  if (discrepancies.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Peringatan selisih Outgoing tanggal 1–8 (${discrepancies.length} selisih)`}
        title={`Ada ${discrepancies.length} selisih Outgoing tanggal 1–8 dibanding VHP Cloud. Klik untuk rincian.`}
        className="relative inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-950 shadow-sm transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-600"
      >
        <Bell className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[11px] font-extrabold tabular-nums text-white">
          {discrepancies.length}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Rincian selisih Outgoing tanggal 1–8 dengan VHP"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-amber-50 px-5 py-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-600 text-white">
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    Peringatan Selisih Outgoing Tanggal 1–8 ({discrepancies.length} temuan)
                  </h2>
                  <p className="text-xs text-slate-700">
                    Perbandingan input Outgoing manual di aplikasi pada tanggal 1–8 bulan berjalan terhadap data transfer VHP Cloud. Input manual tidak ditimpa otomatis.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup peringatan selisih Outgoing"
                className="rounded-lg p-1.5 text-slate-600 transition hover:bg-amber-200/60 hover:text-slate-900"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-slate-50 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs font-bold text-slate-600" htmlFor="outgoing-discrepancy-dept-filter">
                  Departemen:
                </label>
                <select
                  id="outgoing-discrepancy-dept-filter"
                  value={effectiveDeptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  aria-label="Saring departemen selisih Outgoing"
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none"
                >
                  <option value="ALL">{`Semua Departemen (${discrepancies.length})`}</option>
                  {deptOptions.map((opt) => (
                    <option key={opt.store} value={opt.store}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={filteredDiscrepancies.length === 0}
                onClick={handleCopyWa}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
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

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {groupedByDate.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-600">
                  Tidak ada selisih Outgoing untuk departemen pilihan ini.
                </p>
              ) : (
                groupedByDate.map(([dateIso, rows]) => (
                <div key={dateIso} className="overflow-hidden rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between bg-slate-100 px-4 py-2">
                    <span className="text-sm font-bold text-slate-900">
                      Tanggal {formatDateID(dateIso)}
                    </span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-950">
                      {rows.length} selisih
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
                        <tr className="divide-x divide-slate-200">
                          <th className="px-3 py-2 font-bold">Dari → Ke</th>
                          <th className="px-3 py-2 font-bold">Barang</th>
                          <th className="px-3 py-2 text-right font-bold">Manual Web</th>
                          <th className="px-3 py-2 text-right font-bold">Data VHP</th>
                          <th className="px-3 py-2 text-right font-bold">Selisih</th>
                          <th className="px-3 py-2 font-bold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r) => {
                          const badge = kindLabel(r.kind);
                          return (
                            <tr key={r.key} className="divide-x divide-slate-100">
                              <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-800">
                                {storeDisplayName(r.fromStore)} → {storeDisplayName(r.toStore)}
                              </td>
                              <td className="px-3 py-2">
                                <span className="font-semibold text-slate-900">{r.itemName}</span>
                                <span className="block text-xs tabular-nums text-slate-500">
                                  {r.itemCode}
                                  {r.unit ? ` · ${r.unit}` : ""}
                                  {r.docNos.length > 0 ? ` · Bon: ${r.docNos.join(", ")}` : ""}
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                                {fmtQty(r.manualQty)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                                {fmtQty(r.vhpQty)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums text-rose-700">
                                {r.diffQty > 0 ? `+${fmtQty(r.diffQty)}` : fmtQty(r.diffQty)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2">
                                <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${badge.cls}`}>
                                  {badge.text}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))
              )}
            </div>

            <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="min-h-10 rounded-xl bg-navy-800 px-5 py-2 text-sm font-bold text-white transition hover:bg-navy-900"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
