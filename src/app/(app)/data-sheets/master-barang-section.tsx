"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Package, Search, X } from "lucide-react";
import { getVhpMasterGroupsAction, searchVhpMasterItemsAction } from "@/lib/actions/vhp-inventory";
import type { VhpMasterGroupsResult, VhpMasterItemRow } from "@/lib/sheets/vhp-master-queries";

const PAGE_SIZE = 50;

const GROUP_LABELS: Record<number, string> = {
  1: "Makanan",
  2: "Minuman",
  3: "Material",
  4: "Engineering",
  5: "Proyek",
  9: "Aset Tetap",
};

function groupLabel(no: number, fallback: string | null): string {
  return GROUP_LABELS[no] ?? fallback ?? `Kelompok ${no}`;
}

function formatContent(item: VhpMasterItemRow): string {
  const unit = item.unit || "-";
  const content = Number(item.content ?? 1);
  const deliv = item.delivery_unit && item.delivery_unit !== item.unit ? ` · Beli: ${item.delivery_unit}` : "";
  if (Number.isFinite(content) && content > 1) {
    return `${unit} (isi ${content.toLocaleString("id-ID")})${deliv}`;
  }
  return `${unit}${deliv}`;
}

/** Tab baca-saja daftar Master Barang VHP untuk mengecek kode artikel resmi, kelompok, dan satuan. */
export function MasterBarangSection() {
  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [mainGroupNo, setMainGroupNo] = useState<string>("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<VhpMasterItemRow[]>([]);
  const [total, setTotal] = useState(0);
  const [schemaReady, setSchemaReady] = useState(true);
  const [groups, setGroups] = useState<VhpMasterGroupsResult["mainGroups"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    startTransition(async () => {
      const res = await getVhpMasterGroupsAction();
      if (!active) return;
      if (res.ok) {
        setGroups(res.data.mainGroups);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const offset = (page - 1) * PAGE_SIZE;
    const groupFilter = mainGroupNo ? Number(mainGroupNo) : null;
    startTransition(async () => {
      const res = await searchVhpMasterItemsAction({
        query: appliedQuery,
        mainGroupNo: groupFilter,
        limit: PAGE_SIZE,
        offset,
      });
      if (!active) return;
      if (!res.ok) {
        setError(res.error);
        setLoadedOnce(true);
        return;
      }
      setError(null);
      setSchemaReady(res.data.schemaReady);
      setItems(res.data.items);
      setTotal(res.data.total);
      setLoadedOnce(true);
    });
    return () => {
      active = false;
    };
  }, [appliedQuery, mainGroupNo, page]);

  useEffect(() => {
    const trimmed = queryInput.trim();
    if (trimmed === appliedQuery) return;
    const handle = window.setTimeout(() => {
      setPage(1);
      setAppliedQuery(trimmed);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [queryInput, appliedQuery]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const startNo = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const endNo = Math.min(page * PAGE_SIZE, total);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setAppliedQuery(queryInput.trim());
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-800 text-white">
              <Package className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">Master Barang VHP</h2>
              <p className="text-sm text-slate-600">
                Daftar resmi nomor artikel, nama barang, kelompok, dan satuan langsung dari VHP.
              </p>
            </div>
          </div>
          {loadedOnce && total > 0 && (
            <span className="rounded-full bg-slate-100 px-3.5 py-1.5 text-sm font-bold text-slate-700 tabular-nums">
              {`${total.toLocaleString("id-ID")} barang aktif`}
            </span>
          )}
        </div>

        <form onSubmit={handleSearchSubmit} className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[240px] flex-1">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={queryInput}
              onChange={(e) => {
                setQueryInput(e.target.value);
                if (e.target.value === "") {
                  setPage(1);
                  setAppliedQuery("");
                }
              }}
              placeholder="Cari nama barang atau kode artikel VHP..."
              aria-label="Cari Master Barang VHP"
              className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-9 text-sm text-slate-900 focus:border-navy-800 focus:outline-none"
            />
            {queryInput && (
              <button
                type="button"
                onClick={() => {
                  setQueryInput("");
                  setAppliedQuery("");
                  setPage(1);
                }}
                aria-label="Hapus pencarian Master Barang"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <select
            value={mainGroupNo}
            onChange={(e) => {
              setMainGroupNo(e.target.value);
              setPage(1);
            }}
            aria-label="Saring kelompok barang"
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 focus:border-navy-800 focus:outline-none"
          >
            <option value="">Semua Kelompok</option>
            {(groups.length > 0
              ? groups
              : Object.entries(GROUP_LABELS).map(([k, v]) => ({
                  group_no: Number(k),
                  group_name: v,
                  count: 0,
                }))
            ).map((g) => (
              <option key={g.group_no} value={String(g.group_no)}>
                {g.count > 0
                  ? `${groupLabel(g.group_no, g.group_name)} (${g.count.toLocaleString("id-ID")})`
                  : groupLabel(g.group_no, g.group_name)}
              </option>
            ))}
          </select>

          <button
            type="submit"
            disabled={pending}
            className="min-h-11 rounded-xl bg-navy-800 px-5 text-sm font-bold text-white transition hover:bg-navy-900 disabled:opacity-50"
          >
            {pending ? "Mencari..." : "Cari"}
          </button>
        </form>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-800">
          {error}
        </div>
      )}

      {!schemaReady ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950">
          Tabel Master Barang VHP belum terpasang di database.
        </div>
      ) : !loadedOnce && pending ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-medium text-slate-500">
          Memuat daftar Master Barang VHP...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          {appliedQuery || mainGroupNo
            ? "Tidak ada barang di Master Barang VHP yang cocok dengan pencarian tersebut."
            : "Data Master Barang VHP belum tersedia. Daftar resmi akan terisi otomatis setelah sinkronisasi VHP berjalan."}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead className="border-b-2 border-slate-200 bg-slate-100">
                <tr className="divide-x divide-slate-200">
                  <th className="w-32 px-4 py-3 text-sm font-bold text-slate-800">Kode</th>
                  <th className="px-4 py-3 text-sm font-bold text-slate-800">Nama Barang</th>
                  <th className="w-56 px-4 py-3 text-sm font-bold text-slate-800">Kelompok</th>
                  <th className="w-56 px-4 py-3 text-sm font-bold text-slate-800">Satuan &amp; Isi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((item, idx) => (
                  <tr
                    key={item.item_code}
                    className={`divide-x divide-slate-100 ${idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}`}
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 text-sm font-bold tabular-nums text-slate-900">
                      {item.item_code}
                    </td>
                    <td className="px-4 py-2.5 text-sm font-semibold text-slate-900">
                      {item.item_name}
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-700">
                      <span className="font-semibold text-slate-800">
                        {groupLabel(item.main_group_no, item.main_group_name)}
                      </span>
                      {item.subgroup_name ? (
                        <span className="block text-xs text-slate-500">{item.subgroup_name}</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-700">
                      {formatContent(item)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
            <span className="tabular-nums">
              {`Menampilkan ${startNo.toLocaleString("id-ID")}-${endNo.toLocaleString("id-ID")} dari ${total.toLocaleString("id-ID")} barang`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || pending}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                Sebelumnya
              </button>
              <span className="px-2 font-bold tabular-nums text-slate-800">
                {`${page} / ${totalPages}`}
              </span>
              <button
                type="button"
                disabled={page >= totalPages || pending}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Berikutnya
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
