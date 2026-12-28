"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { deleteDmlWebLine, deleteDmlWebSheet, saveDmlWebLine } from "@/lib/actions/dml-web";
import { formatRp } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import { validateChangeNote } from "@/lib/sheets/audit-log";
import {
  buildDmlCatalog,
  DML_CHANNELS,
  DML_OUTLETS,
  DML_UNITS,
} from "@/lib/sheets/dml-web-input";
import { paginateItems } from "@/lib/sheets/hk-web-input";
import type { DmlCatalogRow, DmlLineRow, DmlSheetSummary, DmlWebMeta } from "@/lib/sheets/queries";

const PAGE_SIZE = 50;

function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  return n.toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

function fmtMoney(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  return formatRp(Math.round(n));
}

interface LineFormState {
  lineId: string | null;
  expectedVersion: number | null;
  outlet: string;
  itemCode: string;
  itemName: string;
  unit: string;
  price: string;
  soh: string;
  qtyReq: string;
  purchaseChannel: string;
  note: string;
  changeNote: string;
}

function emptyForm(defaultOutlet: string): LineFormState {
  return {
    lineId: null,
    expectedVersion: null,
    outlet: defaultOutlet,
    itemCode: "",
    itemName: "",
    unit: "Kg",
    price: "",
    soh: "",
    qtyReq: "1",
    purchaseChannel: "",
    note: "",
    changeNote: "",
  };
}

/**
 * Lembar input & kelola baris DML (Daily Market List) di web:
 * tambah barang baru (dengan saran harga & satuan dari riwayat DML), ubah baris, hapus barang,
 * filter per outlet, 50 baris per halaman, huruf besar, dan mode Layar Penuh.
 */
export function DmlWebEditor({
  sheet,
  lines,
  webMeta,
  catalogRows,
  canEdit = false,
  readOnly = false,
}: {
  sheet: DmlSheetSummary;
  lines: DmlLineRow[];
  webMeta: DmlWebMeta;
  catalogRows: DmlCatalogRow[];
  canEdit?: boolean;
  readOnly?: boolean;
}) {
  const effectiveCanEdit = canEdit && !readOnly;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [outletFilter, setOutletFilter] = useState<string>("ALL");
  const [search, setSearch] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [confirmDeleteLineId, setConfirmDeleteLineId] = useState<string | null>(null);
  const [deleteLineReason, setDeleteLineReason] = useState<string>("");
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState<boolean>(false);
  const [deleteSheetReason, setDeleteSheetReason] = useState<string>("");
  const [formOpen, setFormOpen] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState<LineFormState>(() => emptyForm(DML_OUTLETS[0]));
  const autoFilledCodeRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const catalog = useMemo(() => buildDmlCatalog(catalogRows), [catalogRows]);
  const catalogByName = useMemo(
    () => new Map(catalog.map((c) => [c.item_name.toLowerCase(), c])),
    [catalog],
  );

  const outletOptions = useMemo(() => {
    const names = new Set<string>(DML_OUTLETS);
    for (const l of lines) if (l.outlet) names.add(l.outlet);
    return [...names];
  }, [lines]);

  const outletCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of lines) counts.set(l.outlet, (counts.get(l.outlet) ?? 0) + 1);
    return counts;
  }, [lines]);

  const filteredLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter((l) => {
      if (outletFilter !== "ALL" && l.outlet !== outletFilter) return false;
      if (!q) return true;
      return (
        l.item_name.toLowerCase().includes(q) ||
        (l.item_code ?? "").toLowerCase().includes(q) ||
        (l.purchase_channel ?? "").toLowerCase().includes(q) ||
        (l.note ?? "").toLowerCase().includes(q)
      );
    });
  }, [lines, outletFilter, search]);

  const paged = useMemo(() => paginateItems(filteredLines, page, PAGE_SIZE), [filteredLines, page]);

  useEffect(() => {
    if (!isFullscreen && !formOpen) return;
    const prevOverflow = document.body.style.overflow;
    if (isFullscreen) document.body.style.overflow = "hidden";
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (formOpen) {
          setFormOpen(false);
          setFormError(null);
        } else if (isFullscreen) {
          setIsFullscreen(false);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      if (isFullscreen) document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [isFullscreen, formOpen]);

  function goToPage(nextPage: number) {
    setPage(nextPage);
    setConfirmDeleteLineId(null);
    setDeleteLineReason("");
    if (typeof scrollRef.current?.scrollTo === "function") {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function openAddModal() {
    if (readOnly) return;
    setFeedback(null);
    setFormError(null);
    setConfirmDeleteLineId(null);
    setDeleteLineReason("");
    autoFilledCodeRef.current = null;
    setForm(emptyForm(outletFilter !== "ALL" ? outletFilter : DML_OUTLETS[0]));
    setFormOpen(true);
  }

  function openEditModal(line: DmlLineRow) {
    if (readOnly || !line.id || !effectiveCanEdit) return;
    setFeedback(null);
    setFormError(null);
    setConfirmDeleteLineId(null);
    setDeleteLineReason("");
    autoFilledCodeRef.current = null;
    setForm({
      lineId: line.id,
      expectedVersion: webMeta.lineVersions[line.id] ?? null,
      outlet: line.outlet,
      itemCode: line.item_code ?? "",
      itemName: line.item_name,
      unit: line.unit ?? "",
      price: line.price !== null ? String(line.price) : "",
      soh: line.soh !== null ? String(line.soh) : "",
      qtyReq: line.qty_req !== null ? String(line.qty_req) : "",
      purchaseChannel: line.purchase_channel ?? "",
      note: line.note ?? "",
      changeNote: "",
    });
    setFormOpen(true);
  }

  function handleNameChange(value: string) {
    const match = catalogByName.get(value.trim().toLowerCase());
    if (match && !form.lineId) {
      const nextCode = match.item_code ?? "";
      autoFilledCodeRef.current = nextCode || null;
      setForm((prev) => ({
        ...prev,
        itemName: value,
        itemCode: nextCode,
        unit: match.unit || prev.unit,
        price: match.price !== null ? String(match.price) : prev.price,
        purchaseChannel: match.purchase_channel ?? prev.purchaseChannel,
      }));
      return;
    }
    const prevAutoCode = autoFilledCodeRef.current;
    autoFilledCodeRef.current = null;
    setForm((prev) => ({
      ...prev,
      itemName: value,
      // Kosongkan kode barang hanya bila sebelumnya terisi otomatis dari katalog agar kode barang lain tidak terbawa.
      itemCode: !prev.lineId && prevAutoCode && prev.itemCode === prevAutoCode ? "" : prev.itemCode,
    }));
  }

  function handleSubmitForm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly) return;
    setFormError(null);
    if (form.lineId && !effectiveCanEdit) return;
    if (form.lineId) {
      const noteErr = validateChangeNote(form.changeNote, "Alasan perubahan baris DML");
      if (noteErr) {
        setFormError(noteErr);
        return;
      }
    } else if (form.changeNote.trim().length > 300) {
      setFormError("Catatan penambahan baris DML maksimal 300 karakter.");
      return;
    }
    startTransition(async () => {
      const res = await saveDmlWebLine({
        sheetName: sheet.sheet_name,
        lineId: form.lineId,
        outlet: form.outlet,
        itemCode: form.itemCode || null,
        itemName: form.itemName,
        unit: form.unit || null,
        price: form.price === "" ? null : Number(form.price),
        soh: form.soh === "" ? null : Number(form.soh),
        qtyReq: form.qtyReq === "" ? null : Number(form.qtyReq),
        purchaseChannel: form.purchaseChannel || null,
        note: form.note || null,
        expectedVersion: form.expectedVersion,
        changeNote: form.changeNote.trim() || null,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setFormError(null);
        setFormOpen(false);
        router.refresh();
      } else {
        setFormError(res.error);
      }
    });
  }

  function handleDeleteLine(lineId: string) {
    if (readOnly || !effectiveCanEdit) return;
    setFeedback(null);
    const noteErr = validateChangeNote(deleteLineReason, "Alasan penghapusan baris DML");
    if (noteErr) {
      setFeedback({ error: noteErr });
      return;
    }
    startTransition(async () => {
      const res = await deleteDmlWebLine(lineId, deleteLineReason.trim());
      if (res.ok) {
        setFeedback({ ok: res.message });
        setConfirmDeleteLineId(null);
        setDeleteLineReason("");
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  function handleDeleteSheet() {
    if (readOnly || !effectiveCanEdit) return;
    setFeedback(null);
    const noteErr = validateChangeNote(deleteSheetReason, "Alasan penghapusan lembar DML");
    if (noteErr) {
      setFeedback({ error: noteErr });
      return;
    }
    startTransition(async () => {
      const res = await deleteDmlWebSheet(sheet.sheet_name, deleteSheetReason.trim());
      if (res.ok) {
        setConfirmDeleteSheet(false);
        setDeleteSheetReason("");
        router.push("/data-sheets?tab=dml", { scroll: false });
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  const previewTotal =
    form.price !== "" && form.qtyReq !== "" && Number.isFinite(Number(form.price)) && Number.isFinite(Number(form.qtyReq))
      ? Number(form.price) * Number(form.qtyReq)
      : null;

  return (
    <div
      className={
        isFullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-slate-100"
          : "flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      }
    >
      {/* Bilah kontrol atas */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-5 py-4 shadow-sm">
        <div className="w-full space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-xl font-bold text-slate-900 sm:text-2xl">
                  {readOnly ? `DML ${formatDateID(sheet.list_date)}` : `Input DML ${formatDateID(sheet.list_date)}`}
                </h3>
                <span className="rounded-full bg-emerald-100 px-3.5 py-1 text-sm font-bold text-emerald-800">
                  {`${lines.length} barang`}
                </span>
                <span className="rounded-full bg-amber-100 px-3.5 py-1 text-sm font-bold text-amber-900 tabular-nums">
                  {`Total ${formatRp(Math.round(sheet.total_request))}`}
                </span>
              </div>
              <p className="mt-1 text-base text-slate-600">
                {readOnly
                  ? "Mode baca-saja. Anda dapat menyaring outlet, mencari barang, dan memantau daftar belanja harian."
                  : effectiveCanEdit
                    ? "Tambah, ubah, atau hapus barang belanja tiap outlet langsung di sini. Total langsung terhitung otomatis."
                    : "Tambah barang belanja tiap outlet langsung di sini. Edit dan hapus baris tersimpan khusus akun Awi, Trian, Hera, Amy, Demon, dan Farras."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!readOnly && (
                <button
                  type="button"
                  disabled={pending || !webMeta.schemaReady}
                  onClick={openAddModal}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Plus className="h-5 w-5" aria-hidden />
                  Tambah Barang
                </button>
              )}
              {effectiveCanEdit &&
                (confirmDeleteSheet ? (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5">
                    <input
                      type="text"
                      value={deleteSheetReason}
                      onChange={(e) => setDeleteSheetReason(e.target.value)}
                      placeholder="Alasan hapus lembar (wajib)..."
                      aria-label="Alasan hapus lembar DML"
                      className="min-h-9 w-56 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-sm text-slate-900"
                    />
                    <button
                      type="button"
                      disabled={pending || deleteSheetReason.trim().length < 3}
                      onClick={handleDeleteSheet}
                      className="min-h-9 rounded-lg bg-rose-700 px-3 py-1 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                    >
                      Yakin hapus?
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteSheet(false);
                        setDeleteSheetReason("");
                      }}
                      className="min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm font-semibold text-slate-700"
                    >
                      Batal
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      setConfirmDeleteSheet(true);
                      setDeleteSheetReason("");
                    }}
                    className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-rose-200 bg-white px-4 py-2.5 text-base font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    <Trash2 className="h-5 w-5" aria-hidden />
                    Hapus Lembar
                  </button>
                ))}
              <button
                type="button"
                onClick={() => setIsFullscreen((v) => !v)}
                className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-5 py-2.5 text-base font-bold text-white hover:bg-navy-900"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-5 w-5" aria-hidden />
                    Tutup Layar Penuh
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-5 w-5" aria-hidden />
                    Layar Penuh
                  </>
                )}
              </button>
            </div>
          </div>

          {feedback?.ok && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-base font-bold text-emerald-800"
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
                {feedback.ok}
              </span>
              <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
          )}
          {feedback?.error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-base font-bold text-rose-800"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
                {feedback.error}
              </span>
              <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
          )}

          {/* Filter outlet & pencarian */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3.5 top-3.5 h-5 w-5 text-slate-400" aria-hidden />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari nama barang, kode, atau tempat beli..."
                aria-label="Cari barang DML"
                className="min-h-12 w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-11 pr-10 text-base font-medium focus:border-blue-600 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setPage(1);
                  }}
                  aria-label="Hapus pencarian"
                  className="absolute right-3 top-3.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setOutletFilter("ALL");
                  setPage(1);
                }}
                aria-pressed={outletFilter === "ALL"}
                className={`min-h-10 rounded-lg px-3.5 py-1.5 text-sm font-bold ${
                  outletFilter === "ALL" ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {`Semua (${lines.length})`}
              </button>
              {outletOptions.map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => {
                    setOutletFilter(o);
                    setPage(1);
                  }}
                  aria-pressed={outletFilter === o}
                  className={`min-h-10 rounded-lg px-3 py-1.5 text-sm font-bold ${
                    outletFilter === o ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {`${o} (${outletCounts.get(o) ?? 0})`}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Tabel daftar barang DML (50 baris per halaman) */}
      <div
        ref={scrollRef}
        className={isFullscreen ? "flex-1 overflow-auto px-4 py-3" : "max-h-[70vh] overflow-auto"}
      >
        <div
          className={
            isFullscreen
              ? "w-full overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm"
              : "w-full overflow-x-auto"
          }
        >
          {paged.pageItems.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-lg font-semibold text-slate-700">Belum ada barang pada pilihan ini.</p>
              {!readOnly && (
                <button
                  type="button"
                  onClick={openAddModal}
                  className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-base font-bold text-white hover:bg-emerald-800"
                >
                  <Plus className="h-5 w-5" aria-hidden />
                  Tambah Barang Pertama
                </button>
              )}
            </div>
          ) : (
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-20 border-b-2 border-slate-200 bg-slate-100">
                <tr className="divide-x divide-slate-200">
                  <th className="w-14 !px-3 !py-3.5 text-center !text-sm !font-bold">No</th>
                  <th className="w-40 !px-3 !py-3.5 !text-sm !font-bold">Outlet</th>
                  <th className="!px-4 !py-3.5 !text-sm !font-bold">Nama Barang</th>
                  <th className="w-32 !px-3 !py-3.5 text-right !text-sm !font-bold">Harga</th>
                  <th className="w-24 !px-3 !py-3.5 text-right !text-sm !font-bold">Stok</th>
                  <th className="w-28 !px-3 !py-3.5 text-right !text-sm !font-bold">Diminta</th>
                  <th className="w-36 !px-3 !py-3.5 text-right !text-sm !font-bold">Total</th>
                  <th className="w-44 !px-3 !py-3.5 !text-sm !font-bold">Beli di / Dept</th>
                  {effectiveCanEdit && <th className="w-44 !px-3 !py-3.5 text-center !text-sm !font-bold">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paged.pageItems.map((line, idx) => {
                  const globalNo = paged.startIndex + idx;
                  const rowKey = line.id ?? `${line.outlet}-${line.row_no}-${idx}`;
                  return (
                    <tr key={rowKey} className="divide-x divide-slate-100 bg-white hover:bg-slate-50">
                      <td className="px-3 py-3.5 text-center text-base font-bold tabular-nums text-slate-600">
                        {globalNo}
                      </td>
                      <td className="px-3 py-3.5">
                        <span className="inline-block rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-bold text-slate-800">
                          {line.outlet}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-lg font-bold text-slate-900">{line.item_name}</p>
                        <p className="mt-0.5 text-sm text-slate-600">
                          {line.item_code ? `${line.item_code} · ` : ""}
                          {line.unit ?? "-"}
                          {line.note ? ` · ${line.note}` : ""}
                        </p>
                      </td>
                      <td className="px-3 py-3.5 text-right text-base font-semibold tabular-nums text-slate-700">
                        {fmtMoney(line.price)}
                      </td>
                      <td className="px-3 py-3.5 text-right text-base font-semibold tabular-nums text-slate-600">
                        {fmtQty(line.soh)}
                      </td>
                      <td className="px-3 py-3.5 text-right text-lg font-extrabold tabular-nums text-slate-900">
                        {fmtQty(line.qty_req)}
                      </td>
                      <td className="px-3 py-3.5 text-right text-lg font-extrabold tabular-nums text-amber-800">
                        {fmtMoney(line.total)}
                      </td>
                      <td className="px-3 py-3.5 text-base font-medium text-slate-700">
                        {line.purchase_channel ?? "-"}
                      </td>
                      {effectiveCanEdit && (
                        <td className="px-3 py-3.5 text-center">
                          {line.id && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => openEditModal(line)}
                                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-bold text-slate-800 hover:bg-slate-100"
                              >
                                <Edit3 className="h-4 w-4" aria-hidden />
                                Edit
                              </button>
                              {confirmDeleteLineId === line.id ? (
                                <div className="flex flex-col gap-1.5 rounded-lg border border-rose-200 bg-rose-50 p-2 text-left">
                                  <input
                                    type="text"
                                    value={deleteLineReason}
                                    onChange={(e) => setDeleteLineReason(e.target.value)}
                                    placeholder="Alasan hapus (wajib)..."
                                    aria-label={`Alasan hapus ${line.item_name}`}
                                    className="min-h-8 w-44 rounded border border-rose-300 bg-white px-2 py-1 text-xs text-slate-900"
                                  />
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={pending || deleteLineReason.trim().length < 3}
                                      onClick={() => handleDeleteLine(line.id!)}
                                      className="min-h-8 flex-1 rounded bg-rose-700 px-2 py-1 text-xs font-bold text-white hover:bg-rose-800 disabled:opacity-50"
                                    >
                                      Yakin?
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDeleteLineId(null);
                                        setDeleteLineReason("");
                                      }}
                                      className="min-h-8 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                                    >
                                      Batal
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={pending}
                                  onClick={() => {
                                    setConfirmDeleteLineId(line.id!);
                                    setDeleteLineReason("");
                                  }}
                                  className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-sm font-bold text-rose-700 hover:bg-rose-50"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden />
                                  Hapus
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Bilah bawah: Pagination */}
      <div className="shrink-0 border-t border-slate-200 bg-white px-5 py-3.5 shadow-sm">
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <span className="text-base font-semibold text-slate-700">
            {`Menampilkan ${paged.startIndex}-${paged.endIndex} dari ${filteredLines.length} barang`}
          </span>
          {paged.totalPages > 1 && (
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={paged.page <= 1}
                onClick={() => goToPage(paged.page - 1)}
                aria-label="Halaman sebelumnya"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden />
                Sebelumnya
              </button>
              {Array.from({ length: paged.totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => goToPage(p)}
                  aria-current={paged.page === p ? "page" : undefined}
                  className={`min-h-11 min-w-11 rounded-lg border px-3 py-2 text-base font-bold ${
                    paged.page === p
                      ? "border-navy-800 bg-navy-800 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {p}
                </button>
              ))}
              <button
                type="button"
                disabled={paged.page >= paged.totalPages}
                onClick={() => goToPage(paged.page + 1)}
                aria-label="Halaman berikutnya"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-base font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Berikutnya
                <ChevronRight className="h-5 w-5" aria-hidden />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Modal Tambah / Edit Barang DML */}
      {!readOnly && formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={form.lineId ? "Ubah Barang DML" : "Tambah Barang DML"}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <h3 className="text-xl font-bold text-slate-900">
                {form.lineId ? "Ubah Barang DML" : "Tambah Barang DML"}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setFormOpen(false);
                  setFormError(null);
                }}
                aria-label="Tutup formulir barang DML"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-6 w-6" aria-hidden />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-6 py-3 text-sm font-bold text-rose-800"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                  {formError}
                </span>
                <button type="button" onClick={() => setFormError(null)} aria-label="Tutup galat">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            )}

            <form onSubmit={handleSubmitForm} className="space-y-4 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-base font-bold text-slate-700">
                  Outlet / Seksi
                  <select
                    value={form.outlet}
                    onChange={(e) => setForm({ ...form, outlet: e.target.value })}
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base font-semibold"
                  >
                    {outletOptions.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-base font-bold text-slate-700">
                  Kode Barang (opsional)
                  <input
                    type="text"
                    value={form.itemCode}
                    onChange={(e) => {
                      autoFilledCodeRef.current = null;
                      setForm({ ...form, itemCode: e.target.value });
                    }}
                    placeholder="Contoh: 1102001"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                </label>

                <label className="text-base font-bold text-slate-700 sm:col-span-2">
                  Nama Barang (ketik untuk lihat saran barang lama)
                  <input
                    type="text"
                    required
                    list="dml-catalog-items"
                    value={form.itemName}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="Contoh: Ayam Fillet, Minyak Goreng, Telur Ayam..."
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base font-semibold"
                  />
                  <datalist id="dml-catalog-items">
                    {catalog.map((c) => (
                      <option key={c.item_name} value={c.item_name}>
                        {`${c.unit ?? ""} ${c.price !== null ? formatRp(Math.round(c.price)) : ""}`.trim()}
                      </option>
                    ))}
                  </datalist>
                </label>

                <label className="text-base font-bold text-slate-700">
                  Satuan
                  <input
                    type="text"
                    list="dml-unit-options"
                    value={form.unit}
                    onChange={(e) => setForm({ ...form, unit: e.target.value })}
                    placeholder="Kg / Pack / Pcs"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                  <datalist id="dml-unit-options">
                    {DML_UNITS.map((u) => (
                      <option key={u} value={u} />
                    ))}
                  </datalist>
                </label>

                <label className="text-base font-bold text-slate-700">
                  Harga Satuan (Rp)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={form.price}
                    onChange={(e) => setForm({ ...form, price: e.target.value })}
                    placeholder="0"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  Sisa Stok Gudang / SOH (opsional)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={form.soh}
                    onChange={(e) => setForm({ ...form, soh: e.target.value })}
                    placeholder="0"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  Jumlah Diminta
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={form.qtyReq}
                    onChange={(e) => setForm({ ...form, qtyReq: e.target.value })}
                    placeholder="0"
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-lg font-bold tabular-nums"
                  />
                </label>

                <label className="text-base font-bold text-slate-700">
                  {form.outlet === "MR" ? "Departemen (MR)" : "Beli di / Supplier"}
                  <input
                    type="text"
                    list="dml-channel-options"
                    value={form.purchaseChannel}
                    onChange={(e) => setForm({ ...form, purchaseChannel: e.target.value })}
                    placeholder="DARUS PUTRA / CASH ANYER / ONLINE..."
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                  <datalist id="dml-channel-options">
                    {DML_CHANNELS.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </label>

                <label className="text-base font-bold text-slate-700">
                  Catatan (opsional)
                  <input
                    type="text"
                    maxLength={200}
                    value={form.note}
                    onChange={(e) => setForm({ ...form, note: e.target.value })}
                    placeholder="Keterangan tambahan..."
                    className="mt-1.5 min-h-12 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-base"
                  />
                </label>

                <label className="text-base font-bold text-navy-900 sm:col-span-2">
                  {form.lineId
                    ? "Alasan / Catatan Perubahan (Wajib untuk Log Permanen)"
                    : "Catatan Penambahan (opsional, tercatat di Log Permanen)"}
                  <input
                    type="text"
                    required={Boolean(form.lineId)}
                    minLength={form.lineId ? 3 : undefined}
                    maxLength={300}
                    value={form.changeNote}
                    onChange={(e) => setForm({ ...form, changeNote: e.target.value })}
                    placeholder={
                      form.lineId
                        ? "Contoh: Koreksi harga supplier terbaru / revisi jumlah permintaan chef"
                        : "Contoh: Permintaan belanja harian kitchen untuk stok operasional (opsional)"
                    }
                    className={`mt-1.5 min-h-12 w-full rounded-xl border px-3.5 py-2 text-base focus:border-blue-600 focus:outline-none ${
                      form.lineId
                        ? "border-blue-300 bg-blue-50/40"
                        : "border-slate-300 bg-white"
                    }`}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <span className="text-base font-bold text-amber-950">Perkiraan Total Baris</span>
                <span className="text-xl font-extrabold tabular-nums text-amber-900">
                  {previewTotal !== null ? formatRp(Math.round(previewTotal)) : "-"}
                </span>
              </div>

              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setFormError(null);
                  }}
                  className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={pending}
                  className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-6 py-2.5 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                >
                  <Save className="h-5 w-5" aria-hidden />
                  {pending ? "Menyimpan..." : form.lineId ? "Simpan Perubahan" : "Simpan Barang"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
