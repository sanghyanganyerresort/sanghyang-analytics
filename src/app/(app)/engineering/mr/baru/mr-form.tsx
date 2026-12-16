"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { AlertCircle, Plus, Search, Trash2, X } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { createDeptMaterialRequest } from "@/lib/actions/engineering";
import { searchVhpMasterItemsAction } from "@/lib/actions/vhp-inventory";
import {
  DEPARTMENTS,
  DEPT_OTHER_MAX_LEN,
  MR_DESC_MAX_LEN,
  MR_MAX_LINES,
  MR_UNIT_MAX_LEN,
  MY_MATERIAL_REQUESTS_HREF,
  parseLocalNumber,
  type Department,
} from "@/lib/engineering/model";
import type { VhpMasterItemRow } from "@/lib/sheets/vhp-master-queries";
import { cn } from "@/lib/utils";
import { BTN_DARK, BTN_LIGHT, FIELD_LABEL, INPUT, TEXTAREA } from "../../parts";

type DraftLine = {
  key: number;
  description: string;
  artNo: string;
  quantity: string;
  unit: string;
};

const ROW_DELETE =
  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

let nextLineKey = 1;
const createEmptyLine = (): DraftLine => ({
  key: nextLineKey++,
  description: "",
  artNo: "",
  quantity: "",
  unit: "",
});

export function DeptMrForm({
  today,
  defaultDepartment = "",
  defaultRequestedBy = "",
  backHref,
  canSearchVhpMaster = false,
}: {
  today: string;
  defaultDepartment?: Department | "";
  defaultRequestedBy?: string;
  backHref: string;
  canSearchVhpMaster?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [department, setDepartment] = useState<string>(defaultDepartment);
  const [departmentOther, setDepartmentOther] = useState("");
  const [mrDate, setMrDate] = useState(today);
  const [requestedBy, setRequestedBy] = useState(defaultRequestedBy);
  const [checkedBy, setCheckedBy] = useState("");
  const [location, setLocation] = useState("");
  const [purpose, setPurpose] = useState("");
  const [lines, setLines] = useState<DraftLine[]>(() => [createEmptyLine()]);

  // Pencarian cepat Master Barang VHP per baris (opsional; pemakai tetap bebas mengetik manual).
  const [pickerLineKey, setPickerLineKey] = useState<number | null>(null);
  const [vhpQuery, setVhpQuery] = useState("");
  const [vhpResults, setVhpResults] = useState<VhpMasterItemRow[]>([]);
  const [vhpLoading, setVhpLoading] = useState(false);
  const [vhpNote, setVhpNote] = useState<string | null>(null);

  const trimmedVhpQuery = vhpQuery.trim();
  const vhpTooShort = trimmedVhpQuery.length < 2;
  const shownVhpLoading = !vhpTooShort && vhpLoading;
  const shownVhpResults = vhpTooShort ? [] : vhpResults;
  const shownVhpNote = vhpTooShort ? "Ketik minimal 2 huruf nama atau kode barang VHP." : vhpNote;

  useEffect(() => {
    if (pickerLineKey === null || !canSearchVhpMaster || vhpTooShort) return;
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setVhpLoading(true);
      void searchVhpMasterItemsAction({ query: trimmedVhpQuery, limit: 12 }).then((res) => {
        if (!active) return;
        setVhpLoading(false);
        if (!res.ok) {
          setVhpResults([]);
          setVhpNote(res.error);
          return;
        }
        if (!res.data.schemaReady) {
          setVhpResults([]);
          setVhpNote("Daftar Master Barang VHP belum tersedia; silakan ketik nama barang secara manual.");
          return;
        }
        setVhpResults(res.data.items);
        setVhpNote(res.data.items.length === 0 ? "Barang tidak ditemukan di Master VHP. Anda tetap bisa mengetik manual." : null);
      });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pickerLineKey, trimmedVhpQuery, vhpTooShort, canSearchVhpMaster]);

  const updateLine = (key: number, patch: Partial<DraftLine>) => {
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  function togglePicker(key: number, currentDesc: string) {
    if (pickerLineKey === key) {
      setPickerLineKey(null);
      setVhpQuery("");
      setVhpResults([]);
      setVhpNote(null);
      return;
    }
    setPickerLineKey(key);
    setVhpQuery(currentDesc.trim());
    setVhpResults([]);
    setVhpNote(null);
  }

  function applyVhpItem(lineKey: number, item: VhpMasterItemRow) {
    const unit = (item.delivery_unit?.trim() || item.unit?.trim() || "").slice(0, MR_UNIT_MAX_LEN);
    updateLine(lineKey, {
      description: item.item_name.slice(0, MR_DESC_MAX_LEN),
      artNo: item.item_code.slice(0, 40),
      unit,
    });
    setPickerLineKey(null);
    setVhpQuery("");
    setVhpResults([]);
    setVhpNote(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!department) {
      setError("Pilih departemen yang meminta barang.");
      return;
    }
    if (department === "OTHER" && !departmentOther.trim()) {
      setError("Isi keterangan departemen lain.");
      return;
    }
    if (!mrDate) {
      setError("Isi tanggal MR.");
      return;
    }
    if (mrDate > today) {
      setError("Tanggal MR tidak boleh melebihi hari ini.");
      return;
    }
    if (!requestedBy.trim()) {
      setError("Isi nama yang meminta barang.");
      return;
    }

    const parsedLines: Array<{ description: string; artNo?: string; quantity: number; unit: string }> = [];
    for (const [i, l] of lines.entries()) {
      if (!l.description.trim() && !l.artNo.trim() && !l.quantity.trim() && !l.unit.trim()) continue;
      const qty = parseLocalNumber(l.quantity);
      if (!l.description.trim() || !l.unit.trim() || qty === null || qty <= 0) {
        setError(`Baris ${i + 1}: lengkapi nama barang, jumlah lebih dari 0, dan satuan.`);
        return;
      }
      if (l.description.trim().length > MR_DESC_MAX_LEN) {
        setError(`Baris ${i + 1}: nama barang maksimal ${MR_DESC_MAX_LEN} karakter.`);
        return;
      }
      if (l.unit.trim().length > MR_UNIT_MAX_LEN) {
        setError(`Baris ${i + 1}: satuan maksimal ${MR_UNIT_MAX_LEN} karakter.`);
        return;
      }
      parsedLines.push({
        description: l.description.trim(),
        artNo: l.artNo.trim() || undefined,
        quantity: qty,
        unit: l.unit.trim(),
      });
    }
    if (parsedLines.length === 0) {
      setError("Tambahkan minimal satu barang yang diminta.");
      return;
    }
    if (parsedLines.length > MR_MAX_LINES) {
      setError(`Maksimal ${MR_MAX_LINES} baris barang dalam satu MR.`);
      return;
    }

    setError(null);
    startTransition(async () => {
      const res = await createDeptMaterialRequest({
        department,
        departmentOther: department === "OTHER" ? departmentOther.trim() : undefined,
        mrDate,
        requestedBy: requestedBy.trim(),
        checkedBy: checkedBy.trim() || undefined,
        location: location.trim() || undefined,
        purpose: purpose.trim() || undefined,
        lines: parsedLines,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const params = new URLSearchParams();
      if (res.number) params.set("tersimpan", res.number);
      if (res.id) params.set("id", res.id);
      const qs = params.toString();
      router.push(qs ? `${MY_MATERIAL_REQUESTS_HREF}?${qs}` : MY_MATERIAL_REQUESTS_HREF);
    });
  }

  return (
    <form onSubmit={submit} className="skeuo-card space-y-6 p-4 md:p-6" noValidate>
      <fieldset>
        <legend className={FIELD_LABEL}>Departemen yang meminta</legend>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DEPARTMENTS.map((d) => (
            <label
              key={d.id}
              className={cn(
                "flex min-h-11 cursor-pointer items-center justify-center rounded-xl border px-3 text-center text-sm font-semibold sm:text-base has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-300",
                department === d.id
                  ? "border-navy-900 bg-navy-900 text-white"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              <input
                type="radio"
                name="department"
                value={d.id}
                checked={department === d.id}
                onChange={() => setDepartment(d.id)}
                className="sr-only"
              />
              {d.label}
            </label>
          ))}
        </div>
        {department === "OTHER" && (
          <label className="mt-3 block">
            <span className={FIELD_LABEL}>Keterangan departemen lain</span>
            <input
              value={departmentOther}
              onChange={(e) => setDepartmentOther(e.target.value)}
              maxLength={DEPT_OTHER_MAX_LEN}
              placeholder="Contoh: Accounting, Purchasing, Area Kolam"
              className={cn(INPUT, "mt-1.5")}
            />
          </label>
        )}
      </fieldset>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>Tanggal MR</span>
          <DateInputID
            value={mrDate}
            max={today}
            onChange={(next) => setMrDate(next)}
            wrapperClassName="mt-1.5 w-full"
            className={INPUT}
            aria-label="Tanggal MR"
          />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Diminta oleh</span>
          <input
            value={requestedBy}
            onChange={(e) => setRequestedBy(e.target.value)}
            maxLength={120}
            placeholder="Nama yang mengajukan"
            className={cn(INPUT, "mt-1.5")}
          />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>
            Diperiksa oleh <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
          </span>
          <input
            value={checkedBy}
            onChange={(e) => setCheckedBy(e.target.value)}
            maxLength={120}
            placeholder="Nama kepala bagian / supervisor"
            className={cn(INPUT, "mt-1.5")}
          />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>
            Lokasi / Area <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
          </span>
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={200}
            placeholder="Contoh: Main Kitchen, Lobby, Area SPA"
            className={cn(INPUT, "mt-1.5")}
          />
        </label>
      </div>

      <label className="block">
        <span className={FIELD_LABEL}>
          Keperluan / Catatan <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
        </span>
        <textarea
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
          rows={2}
          maxLength={1000}
          placeholder="Contoh: Tambahan stok operasional akhir pekan / keperluan banquet"
          className={cn(TEXTAREA, "mt-1.5")}
        />
      </label>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={FIELD_LABEL}>Daftar barang yang diminta ({lines.length}/{MR_MAX_LINES})</p>
          {canSearchVhpMaster && (
            <p className="text-xs text-navy-500">Bisa ketik manual atau pilih dari Master Barang VHP.</p>
          )}
        </div>

        {lines.map((l, i) => {
          const isPickerOpen = pickerLineKey === l.key;
          return (
            <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-navy-700">Barang #{i + 1}</span>
                <div className="flex items-center gap-1.5">
                  {canSearchVhpMaster && (
                    <button
                      type="button"
                      onClick={() => togglePicker(l.key, l.description)}
                      className={cn(
                        "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300",
                        isPickerOpen
                          ? "border-navy-900 bg-navy-900 text-white"
                          : "border-cream-300 bg-cream-50 text-navy-700 hover:bg-cream-100",
                      )}
                    >
                      {isPickerOpen ? <X className="h-3.5 w-3.5" aria-hidden /> : <Search className="h-3.5 w-3.5" aria-hidden />}
                      {isPickerOpen ? "Tutup cari VHP" : "Cari Master VHP"}
                    </button>
                  )}
                  {lines.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Hapus baris ${i + 1}`}
                      onClick={() => {
                        if (pickerLineKey === l.key) setPickerLineKey(null);
                        setLines((all) => all.filter((x) => x.key !== l.key));
                      }}
                      className={ROW_DELETE}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </div>
              </div>

              {isPickerOpen && (
                <div className="mt-2.5 rounded-xl border border-cream-300 bg-cream-50 p-3">
                  <label className="relative block">
                    <span className="sr-only">Cari di Master Barang VHP</span>
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400" aria-hidden />
                    <input
                      type="search"
                      value={vhpQuery}
                      onChange={(e) => setVhpQuery(e.target.value)}
                      placeholder="Ketik nama atau kode barang VHP (min. 2 huruf)"
                      className={cn(INPUT, "min-h-10 pl-9 text-sm")}
                    />
                  </label>
                  {shownVhpLoading && <p className="mt-2 text-xs text-navy-500">Mencari di Master Barang VHP...</p>}
                  {!shownVhpLoading && shownVhpNote && <p className="mt-2 text-xs text-navy-500">{shownVhpNote}</p>}
                  {!shownVhpLoading && shownVhpResults.length > 0 && (
                    <ul className="mt-2 max-h-52 divide-y divide-cream-200 overflow-y-auto rounded-lg border border-cream-200 bg-white">
                      {shownVhpResults.map((item) => (
                        <li key={item.item_code}>
                          <button
                            type="button"
                            onClick={() => applyVhpItem(l.key, item)}
                            className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-cream-100 focus-visible:bg-cream-100 focus-visible:outline-none"
                          >
                            <span className="min-w-0 font-semibold text-navy-900">{item.item_name}</span>
                            <span className="shrink-0 text-xs tabular-nums text-navy-500">
                              {item.item_code} · {item.delivery_unit || item.unit || "-"}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="mt-2.5 space-y-2">
                <input
                  aria-label={`Nama barang baris ${i + 1}`}
                  value={l.description}
                  onChange={(e) => updateLine(l.key, { description: e.target.value })}
                  maxLength={MR_DESC_MAX_LEN}
                  placeholder="Nama barang dan spesifikasi"
                  className={cn(INPUT, "min-h-11 text-sm sm:text-base")}
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    aria-label={`Kode barang baris ${i + 1}`}
                    value={l.artNo}
                    onChange={(e) => updateLine(l.key, { artNo: e.target.value })}
                    maxLength={40}
                    placeholder="Kode barang (opsional)"
                    className={cn(INPUT, "min-h-11 text-sm sm:text-base")}
                  />
                  <input
                    aria-label={`Jumlah baris ${i + 1}`}
                    inputMode="decimal"
                    value={l.quantity}
                    onChange={(e) => updateLine(l.key, { quantity: e.target.value })}
                    placeholder="Jumlah"
                    className={cn(INPUT, "min-h-11 text-right text-sm tabular-nums sm:text-base")}
                  />
                  <input
                    aria-label={`Satuan baris ${i + 1}`}
                    value={l.unit}
                    onChange={(e) => updateLine(l.key, { unit: e.target.value })}
                    maxLength={MR_UNIT_MAX_LEN}
                    placeholder="Satuan (Pcs, Kg, Box)"
                    className={cn(INPUT, "min-h-11 text-sm sm:text-base")}
                  />
                </div>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          disabled={lines.length >= MR_MAX_LINES}
          onClick={() => setLines((all) => (all.length < MR_MAX_LINES ? [...all, createEmptyLine()] : all))}
          className={cn(BTN_LIGHT, "w-full")}
        >
          <Plus className="h-4 w-4" aria-hidden />
          Tambah barang
        </button>
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2.5 border-t border-cream-200 pt-5">
        <button type="button" onClick={() => router.push(backHref)} className={BTN_LIGHT}>
          Batal
        </button>
        <button type="submit" disabled={pending} className={BTN_DARK}>
          {pending ? "Menyimpan..." : "Simpan MR"}
        </button>
      </div>
    </form>
  );
}
