"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Plus, Save, Search, Trash2, UtensilsCrossed, X } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { saveManualMenuOutAction } from "@/lib/actions/hk-stock";
import {
  getManualMenuOutDailyAction,
  searchVhpMasterItemsAction,
  type ManualMenuDailySaleItem,
} from "@/lib/actions/vhp-inventory";
import { formatDateID } from "@/lib/format-date";
import { storeDisplayName, type WebStockStore } from "@/lib/sheets/hk-web-input";
import type { VhpMasterItemRow } from "@/lib/sheets/vhp-master-queries";

interface DraftLine {
  uid: string;
  targetStore: WebStockStore;
  itemCode: string;
  itemName: string;
  unit: string | null;
  qtyPerPortion: string;
}

function fmtQty(n: number): string {
  const r = Math.round(n * 1_000_000) / 1_000_000;
  return r.toLocaleString("id-ID", { maximumFractionDigits: 6 });
}

/**
 * Fitur khusus pemakaian bahan manual untuk seluruh menu POS dengan keterangan "Breakfast FIT" & "Banquet".
 * Staf memilih item VHP yang dipakai + takaran per porsi; aplikasi otomatis mengalikan dengan penjualan hari itu,
 * memotong stok inventory (`out_manual_menu`), dan melindungi data agar tidak tertimpa saat tarik data VHP.
 */
export function ManualMenuCogsSection({
  todayIso,
  allowedStores,
  readOnly = false,
}: {
  todayIso: string;
  allowedStores: readonly WebStockStore[];
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [saleDate, setSaleDate] = useState<string>(todayIso);
  const [loadedDate, setLoadedDate] = useState<string | null>(null);
  const [items, setItems] = useState<ManualMenuDailySaleItem[]>([]);
  const [recentSaleDates, setRecentSaleDates] = useState<string[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [note, setNote] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [saving, startSave] = useTransition();
  const loading = loadedDate !== saleDate;

  // Pencarian Master Barang VHP
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<VhpMasterItemRow[]>([]);
  const [searching, setSearching] = useState<boolean>(false);

  const usableStores = useMemo<WebStockStore[]>(() => {
    const preferred: WebStockStore[] = ["kitchen", "bistro", "banquet", "sg_food", "sg_bev", "bar", "dbc", "main"];
    const set = new Set(allowedStores);
    const ordered = preferred.filter((s) => set.has(s));
    const rest = allowedStores.filter((s) => !ordered.includes(s));
    return [...ordered, ...rest];
  }, [allowedStores]);

  function applyDraftFromItem(item: ManualMenuDailySaleItem | null) {
    if (!item) {
      setDraftLines([]);
      setNote("");
      return;
    }
    setDraftLines(
      item.savedLines.map((ln, idx) => ({
        uid: `${ln.id || idx}-${ln.itemCode}`,
        targetStore: ln.targetStore,
        itemCode: ln.itemCode,
        itemName: ln.itemName,
        unit: ln.unit,
        qtyPerPortion: String(ln.qtyPerPortion),
      })),
    );
    setNote(item.savedLines[0]?.note ?? "");
  }

  useEffect(() => {
    let active = true;
    getManualMenuOutDailyAction({ saleDate })
      .then((res) => {
        if (!active) return;
        setLoadedDate(saleDate);
        if (!res.ok) {
          setError(res.error);
          setItems([]);
          setSelectedKey(null);
          applyDraftFromItem(null);
          return;
        }
        setError(null);
        setItems(res.items);
        setRecentSaleDates(res.recentSaleDates ?? []);
        if (res.items.length > 0) {
          const firstKey = `${res.items[0].deptNo}:${res.items[0].artNo}`;
          setSelectedKey((prev) => {
            const nextKey =
              prev && res.items.some((it) => `${it.deptNo}:${it.artNo}` === prev) ? prev : firstKey;
            const nextItem = res.items.find((it) => `${it.deptNo}:${it.artNo}` === nextKey) ?? null;
            applyDraftFromItem(nextItem);
            return nextKey;
          });
        } else {
          setSelectedKey(null);
          applyDraftFromItem(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setLoadedDate(saleDate);
        setError("Gagal memuat daftar penjualan Breakfast FIT & Banquet.");
      });
    return () => {
      active = false;
    };
  }, [saleDate]);

  const selectedItem = useMemo(
    () => items.find((it) => `${it.deptNo}:${it.artNo}` === selectedKey) ?? null,
    [items, selectedKey],
  );

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      setSearching(true);
      searchVhpMasterItemsAction({ query: q, limit: 20 })
        .then((res) => {
          if (!active) return;
          setSearchResults(res.ok ? res.data.items : []);
        })
        .catch(() => {
          if (active) setSearchResults([]);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  function addVhpItem(master: VhpMasterItemRow) {
    if (!selectedItem) return;
    const defaultStore =
      usableStores.includes(selectedItem.defaultStore) ? selectedItem.defaultStore : (usableStores[0] ?? "kitchen");
    setDraftLines((prev) => [
      ...prev,
      {
        uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        targetStore: defaultStore,
        itemCode: master.item_code,
        itemName: master.item_name,
        unit: master.unit,
        qtyPerPortion: "0.1",
      },
    ]);
    setSearchQuery("");
    setSearchResults([]);
  }

  function handleSave() {
    if (!selectedItem || readOnly) return;
    if (selectedItem.qtySold <= 0) {
      setFeedback({ error: "Menu ini belum memiliki penjualan pada tanggal terpilih." });
      return;
    }
    const parsedLines = draftLines.map((l) => ({
      targetStore: l.targetStore,
      itemCode: l.itemCode,
      itemName: l.itemName,
      unit: l.unit,
      qtyPerPortion: Number(l.qtyPerPortion.replace(",", ".")),
    }));
    for (const l of parsedLines) {
      if (!Number.isFinite(l.qtyPerPortion) || l.qtyPerPortion <= 0) {
        setFeedback({ error: `Takaran per porsi untuk "${l.itemName}" harus lebih dari 0.` });
        return;
      }
    }

    setFeedback(null);
    startSave(async () => {
      const res = await saveManualMenuOutAction({
        saleDate: selectedItem.saleDate,
        deptNo: selectedItem.deptNo,
        artNo: selectedItem.artNo,
        menuName: selectedItem.menuName,
        qtySold: selectedItem.qtySold,
        lines: parsedLines,
        note: note.trim() || null,
      });
      if (!res.ok) {
        setFeedback({ error: res.error });
        return;
      }
      setFeedback({ ok: res.message });
      const refreshed = await getManualMenuOutDailyAction({ saleDate });
      if (refreshed.ok) {
        setItems(refreshed.items);
        setRecentSaleDates(refreshed.recentSaleDates ?? []);
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-700 text-white">
              <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">COGS Manual: Breakfast FIT &amp; Banquet</h2>
              <p className="text-sm text-slate-600">
                Pilih bahan baku terdaftar VHP dan takaran per porsi. Aplikasi otomatis mengalikan dengan penjualan kasir hari terpilih, memotong stok inventory, dan melindungi OUT ini agar tidak tertimpa saat Tarik Data VHP.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-slate-600">Tanggal Penjualan:</span>
            <DateInputID
              value={saleDate}
              max={todayIso}
              onChange={(next) => {
                setSaleDate(next);
                setFeedback(null);
              }}
              aria-label="Pilih tanggal penjualan Breakfast FIT & Banquet"
              className="w-[168px]"
            />
          </div>
        </div>
        {recentSaleDates.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
            <span className="text-xs font-semibold text-slate-600">Tanggal dengan penjualan terbaru:</span>
            {recentSaleDates.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setSaleDate(d);
                  setFeedback(null);
                }}
                aria-pressed={saleDate === d}
                className={`rounded-full px-2.5 py-1 text-xs font-bold tabular-nums transition ${
                  saleDate === d
                    ? "bg-navy-800 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100"
                }`}
              >
                {formatDateID(d)}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">
          {error}
        </div>
      )}

      {feedback?.ok && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-900">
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
        <div role="alert" className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-950">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            {feedback.error}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
          Memuat penjualan Breakfast FIT &amp; Banquet tanggal {formatDateID(saleDate)}...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          Belum ada penjualan menu <strong>Breakfast FIT</strong> atau <strong>Banquet</strong> di kasir VHP pada tanggal{" "}
          <strong>{formatDateID(saleDate)}</strong>. Pilih tanggal lain untuk mengisi atau meninjau pemakaian bahan.
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
          {/* Daftar menu Breakfast FIT & Banquet yang terjual pada tanggal terpilih */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Menu Terjual ({formatDateID(saleDate)})
            </p>
            <div className="mt-3 space-y-2">
              {items.map((it) => {
                const key = `${it.deptNo}:${it.artNo}`;
                const active = key === selectedKey;
                const staleSnapshot =
                  it.savedLines.length > 0 &&
                  it.savedQtySoldSnapshot !== null &&
                  Math.abs(it.savedQtySoldSnapshot - it.qtySold) > 1e-4;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSelectedKey(key);
                      applyDraftFromItem(it);
                      setFeedback(null);
                    }}
                    aria-pressed={active}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-navy-800 bg-navy-800 text-white shadow-sm"
                        : "border-slate-200 bg-slate-50/70 text-slate-900 hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-bold leading-snug">{it.menuName}</span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-extrabold tabular-nums ${
                          active ? "bg-white/20 text-white" : "bg-emerald-100 text-emerald-900"
                        }`}
                      >
                        {fmtQty(it.qtySold)} porsi
                      </span>
                    </div>
                    <p className={`mt-1 text-xs ${active ? "text-white/80" : "text-slate-600"}`}>
                      {it.outletName} · #{it.artNo} ·{" "}
                      {staleSnapshot
                        ? `Perlu simpan ulang (terpotong ${fmtQty(it.savedQtySoldSnapshot!)} porsi)`
                        : it.savedLines.length > 0
                          ? `${it.savedLines.length} bahan tersimpan`
                          : "Belum diisi"}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Panel pilihan bahan VHP & perkalian otomatis */}
          {selectedItem && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">{selectedItem.menuName}</h3>
                  <p className="text-sm text-slate-600">
                    {selectedItem.outletName} · Tanggal {formatDateID(selectedItem.saleDate)} · Penjualan Kasir:{" "}
                    <strong className="tabular-nums text-emerald-800">{fmtQty(selectedItem.qtySold)} porsi</strong>
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-900">
                  Kebal Timpa Sinkron VHP
                </span>
              </div>

              {selectedItem.savedLines.length > 0 &&
                selectedItem.savedQtySoldSnapshot !== null &&
                Math.abs(selectedItem.savedQtySoldSnapshot - selectedItem.qtySold) > 1e-4 && (
                  <div
                    role="status"
                    className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                    <p>
                      Potongan stok yang tersimpan masih memakai{" "}
                      <strong className="tabular-nums">{fmtQty(selectedItem.savedQtySoldSnapshot)} porsi</strong>,
                      sedangkan penjualan kasir VHP kini{" "}
                      <strong className="tabular-nums">{fmtQty(selectedItem.qtySold)} porsi</strong>.{" "}
                      {readOnly ? (
                        "Potongan stok perlu diperbarui oleh tim sesuai penjualan terbaru."
                      ) : (
                        <>
                          Klik <strong>Simpan &amp; Potong Stok</strong> agar potongan stok diperbarui sesuai penjualan
                          terbaru.
                        </>
                      )}
                    </p>
                  </div>
                )}

              {/* Cari & tambah item VHP */}
              {!readOnly && (
                <div className="mt-4">
                  <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
                    Tambah Bahan Baku dari Master Inventory VHP
                  </label>
                  <div className="relative mt-1.5">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => {
                        const next = e.target.value;
                        setSearchQuery(next);
                        if (next.trim().length < 2) {
                          setSearchResults([]);
                          setSearching(false);
                        }
                      }}
                      placeholder="Ketik kode atau nama bahan VHP (min. 2 huruf, mis. Telur, Beras, Kopi, Gula)..."
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
                    />
                  </div>
                  {searching && <p className="mt-1.5 text-xs text-slate-500">Mencari di Master VHP...</p>}
                  {searchResults.length > 0 && (
                    <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 divide-y divide-slate-200">
                      {searchResults.map((m) => (
                        <button
                          key={m.item_code}
                          type="button"
                          onClick={() => addVhpItem(m)}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-sm transition hover:bg-white"
                        >
                          <div>
                            <span className="font-semibold text-slate-900">{m.item_name}</span>
                            <span className="ml-2 text-xs tabular-nums text-slate-500">
                              {m.item_code} {m.unit ? `· ${m.unit}` : ""}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-1 rounded-lg bg-navy-800 px-2.5 py-1 text-xs font-bold text-white">
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Pilih
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Daftar bahan baku terpilih */}
              <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[660px] border-collapse text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-100 text-xs uppercase text-slate-700">
                    <tr className="divide-x divide-slate-200">
                      <th className="px-3 py-2.5 font-bold">Bahan VHP</th>
                      <th className="w-40 px-3 py-2.5 font-bold">Gudang Dipotong</th>
                      <th className="w-32 px-3 py-2.5 text-right font-bold">Qty / Porsi</th>
                      <th className="w-36 px-3 py-2.5 text-right font-bold">
                        Total OUT ({fmtQty(selectedItem.qtySold)}x)
                      </th>
                      {!readOnly && <th className="w-12 px-2 py-2.5 text-center font-bold">Hapus</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {draftLines.length === 0 ? (
                      <tr>
                        <td colSpan={readOnly ? 4 : 5} className="px-4 py-8 text-center text-sm text-slate-500">
                          {readOnly
                            ? "Belum ada rincian bahan yang dicatat untuk menu ini."
                            : "Belum ada bahan dipilih. Cari bahan VHP di kolom pencarian di atas untuk menambahkan."}
                        </td>
                      </tr>
                    ) : (
                      draftLines.map((ln) => {
                        const perPortion = Number(ln.qtyPerPortion.replace(",", "."));
                        const totalOut =
                          Number.isFinite(perPortion) && perPortion > 0 ? perPortion * selectedItem.qtySold : 0;
                        return (
                          <tr key={ln.uid} className="divide-x divide-slate-100">
                            <td className="px-3 py-2">
                              <span className="font-semibold text-slate-900">{ln.itemName}</span>
                              <span className="block text-xs tabular-nums text-slate-500">
                                {ln.itemCode}
                                {ln.unit ? ` · ${ln.unit}` : ""}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              {readOnly ? (
                                <span className="text-sm font-medium text-slate-800">
                                  {storeDisplayName(ln.targetStore)}
                                </span>
                              ) : (
                                <select
                                  value={ln.targetStore}
                                  onChange={(e) =>
                                    setDraftLines((prev) =>
                                      prev.map((p) =>
                                        p.uid === ln.uid ? { ...p, targetStore: e.target.value as WebStockStore } : p,
                                      ),
                                    )
                                  }
                                  className="min-h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-900"
                                >
                                  {usableStores.map((st) => (
                                    <option key={st} value={st}>
                                      {storeDisplayName(st)}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              {readOnly ? (
                                <span className="block text-right text-sm font-semibold tabular-nums text-slate-900">
                                  {ln.qtyPerPortion || "-"}
                                </span>
                              ) : (
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={ln.qtyPerPortion}
                                  onChange={(e) =>
                                    setDraftLines((prev) =>
                                      prev.map((p) =>
                                        p.uid === ln.uid ? { ...p, qtyPerPortion: e.target.value } : p,
                                      ),
                                    )
                                  }
                                  aria-label={`Takaran per porsi ${ln.itemName}`}
                                  className="min-h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-right text-sm font-semibold tabular-nums text-slate-900"
                                />
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums text-rose-700">
                              -{fmtQty(totalOut)} {ln.unit ?? ""}
                            </td>
                            {!readOnly && (
                              <td className="px-2 py-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => setDraftLines((prev) => prev.filter((p) => p.uid !== ln.uid))}
                                  aria-label={`Hapus ${ln.itemName}`}
                                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Catatan opsional + Simpan */}
              <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-[240px] flex-1">
                  <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
                    Catatan Pemakaian {readOnly ? "" : "(Opsional)"}
                  </label>
                  {readOnly ? (
                    <p className="mt-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
                      {note.trim() || "Tidak ada catatan pemakaian."}
                    </p>
                  ) : (
                    <input
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={300}
                      placeholder="Contoh: Buffet Breakfast FIT 36 pax / Banquet Wedding"
                      className="mt-1 min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
                    />
                  )}
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {saving ? "Menyimpan..." : "Simpan & Potong Stok"}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
