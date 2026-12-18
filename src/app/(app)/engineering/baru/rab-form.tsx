"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertCircle, Plus, Trash2 } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import { createEngJob } from "@/lib/actions/engineering";
import { DEPARTMENTS, DEPT_OTHER_MAX_LEN, ENGINEERING_JOBS_HREF, lineTotal, parseLocalNumber } from "@/lib/engineering/model";
import { formatRp } from "@/lib/format-currency";
import { cn } from "@/lib/utils";
import { BTN_DARK, BTN_LIGHT, FIELD_LABEL, INPUT, TEXTAREA } from "../parts";

type Row = { key: number; description: string; specification: string; volume: string; unit: string; unitPrice: string };
type Section = { key: number; name: string; rows: Row[] };

let nextKey = 1;
const newRow = (): Row => ({ key: nextKey++, description: "", specification: "", volume: "", unit: "", unitPrice: "" });
const newSection = (): Section => ({ key: nextKey++, name: "", rows: [newRow()] });
const SECTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const sectionCode = (si: number) => SECTION_LETTERS[si] ?? String(si + 1);

const CELL = "min-h-10 w-full rounded-lg border border-cream-300 bg-white px-2.5 text-sm text-navy-900 outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100";

function rowAmount(r: Row): number | null {
  const v = parseLocalNumber(r.volume);
  const p = parseLocalNumber(r.unitPrice);
  return v === null || p === null ? null : lineTotal({ quantity: v, unitPrice: p });
}

export function RabForm({ today }: { today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("");
  const [departmentOther, setDepartmentOther] = useState("");
  const [drawingCode, setDrawingCode] = useState("");
  const [dimension, setDimension] = useState("");
  const [location, setLocation] = useState("");
  const [jobDate, setJobDate] = useState(today);
  const [dueDate, setDueDate] = useState("");
  const [details, setDetails] = useState("");
  const [sections, setSections] = useState<Section[]>([newSection()]);

  const updateSection = (key: number, patch: Partial<Section>) => setSections((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const updateRow = (sKey: number, rKey: number, patch: Partial<Row>) =>
    setSections((all) => all.map((s) => (s.key === sKey ? { ...s, rows: s.rows.map((r) => (r.key === rKey ? { ...r, ...patch } : r)) } : s)));

  const subtotals = sections.map((s) => s.rows.reduce((sum, r) => sum + (rowAmount(r) ?? 0), 0));
  const total = subtotals.reduce((a, b) => a + b, 0);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setError("Isi nama pekerjaan.");
    if (department === "OTHER" && !departmentOther.trim()) return setError("Isi keterangan departemen lain.");
    if (!location.trim()) return setError("Isi lokasi pekerjaan.");
    if (!jobDate) return setError("Isi tanggal RAB.");
    if (jobDate > today) return setError("Tanggal RAB tidak boleh melebihi hari ini.");
    if (dueDate && dueDate < jobDate) return setError("Target selesai tidak boleh sebelum tanggal RAB.");
    const lines: Record<string, unknown>[] = [];
    const seenSections = new Set<string>();
    for (const [si, s] of sections.entries()) {
      const label = `Kelompok ${sectionCode(si)}`;
      const sectionName = s.name.trim();
      if (!sectionName) return setError(`${label}: isi nama kelompok pekerjaan.`);
      const normName = sectionName.toLowerCase();
      if (seenSections.has(normName)) return setError(`${label}: nama kelompok "${sectionName}" sudah dipakai kelompok lain.`);
      seenSections.add(normName);
      let sectionCount = 0;
      for (const [ri, r] of s.rows.entries()) {
        const blank = !r.description.trim() && !r.volume.trim() && !r.unit.trim() && !r.unitPrice.trim() && !r.specification.trim();
        if (blank) continue;
        const volume = parseLocalNumber(r.volume);
        const unitPrice = parseLocalNumber(r.unitPrice);
        if (!r.description.trim() || !r.unit.trim() || volume === null || volume <= 0 || unitPrice === null || unitPrice < 0) {
          return setError(`${label} baris ${ri + 1}: isi uraian, volume (> 0), satuan, dan harga satuan (angka saja).`);
        }
        lines.push({ section: sectionName, description: r.description, specification: r.specification, volume, unit: r.unit, unitPrice });
        sectionCount += 1;
      }
      if (sectionCount === 0) return setError(`${label}: isi minimal satu baris material atau hapus kelompok yang kosong.`);
    }
    if (lines.length === 0) return setError("Tambahkan minimal satu baris material.");
    if (lines.length > 200) return setError("Jumlah baris RAB maksimal 200 baris.");
    setError(null);
    startTransition(async () => {
      const res = await createEngJob("rab", {
        title,
        department,
        departmentOther: department === "OTHER" ? departmentOther.trim() : "",
        drawingCode,
        dimension,
        location,
        jobDate,
        dueDate,
        details,
        lines,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.push(`/engineering/${res.id}`);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <section className="skeuo-card space-y-4 p-4 md:p-6">
        <label className="block">
          <span className={FIELD_LABEL}>Nama pekerjaan</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Contoh: Pembuatan Meja Cuci Piring (Washing Station)" className={cn(INPUT, "mt-1.5")} />
        </label>
        <div className="grid gap-4 md:grid-cols-3">
          <label className="block">
            <span className={FIELD_LABEL}>
              Kode gambar <span className="font-normal text-navy-400">(boleh kosong)</span>
            </span>
            <input value={drawingCode} onChange={(e) => setDrawingCode(e.target.value)} maxLength={60} placeholder="WS-01" className={cn(INPUT, "mt-1.5")} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>
              Dimensi <span className="font-normal text-navy-400">(boleh kosong)</span>
            </span>
            <input value={dimension} onChange={(e) => setDimension(e.target.value)} maxLength={120} placeholder="1200 x 600 x 800 mm" className={cn(INPUT, "mt-1.5")} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Lokasi</span>
            <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} placeholder="Contoh: Dapur Bistro" className={cn(INPUT, "mt-1.5")} />
          </label>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <label className="block">
            <span className={FIELD_LABEL}>Tanggal RAB</span>
            <DateInputID value={jobDate} max={today} onChange={(next) => setJobDate(next)} wrapperClassName="mt-1.5 w-full" className={INPUT} aria-label="Tanggal RAB" />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>
              Target selesai <span className="font-normal text-navy-400">(boleh kosong)</span>
            </span>
            <DateInputID value={dueDate} min={jobDate} clearable onChange={(next) => setDueDate(next)} wrapperClassName="mt-1.5 w-full" className={INPUT} aria-label="Target selesai RAB" />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>
              Departemen <span className="font-normal text-navy-400">(boleh kosong)</span>
            </span>
            <select value={department} onChange={(e) => setDepartment(e.target.value)} className={cn(INPUT, "mt-1.5")}>
              <option value="">Umum / tidak khusus</option>
              {DEPARTMENTS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {department === "OTHER" && (
          <label className="block">
            <span className={FIELD_LABEL}>Keterangan departemen lain</span>
            <input
              value={departmentOther}
              onChange={(e) => setDepartmentOther(e.target.value)}
              maxLength={DEPT_OTHER_MAX_LEN}
              placeholder="Contoh: Kantor, Accounting, Security, Area Kolam"
              className={cn(INPUT, "mt-1.5")}
            />
          </label>
        )}
      </section>

      {sections.map((s, si) => (
        <section key={s.key} className="skeuo-card p-4 md:p-5" aria-label={`Kelompok ${sectionCode(si)}`}>
          <div className="flex flex-wrap items-end gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-base font-bold text-white">{sectionCode(si)}</span>
            <label className="min-w-56 flex-1">
              <span className={FIELD_LABEL}>Kelompok pekerjaan</span>
              <input
                value={s.name}
                onChange={(e) => updateSection(s.key, { name: e.target.value })}
                maxLength={120}
                placeholder="Contoh: Pekerjaan struktur (beton bertulang)"
                className={cn(INPUT, "mt-1.5")}
              />
            </label>
            {sections.length > 1 && (
              <button type="button" onClick={() => setSections((all) => all.filter((x) => x.key !== s.key))} className={BTN_LIGHT}>
                <Trash2 className="h-4 w-4" aria-hidden />
                Hapus kelompok
              </button>
            )}
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[760px] border-separate border-spacing-y-1.5 text-left text-sm">
              <thead>
                <tr className="text-xs font-semibold text-navy-500">
                  <th className="w-8 px-1">No</th>
                  <th className="px-1">Uraian material</th>
                  <th className="w-40 px-1">Spesifikasi</th>
                  <th className="w-20 px-1">Volume</th>
                  <th className="w-24 px-1">Satuan</th>
                  <th className="w-32 px-1">Harga satuan</th>
                  <th className="w-32 px-1 text-right">Jumlah</th>
                  <th className="w-10 px-1">
                    <span className="sr-only">Hapus</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.rows.map((r, ri) => {
                  const amount = rowAmount(r);
                  return (
                    <tr key={r.key}>
                      <td className="px-1 text-center tabular-nums text-navy-500">{ri + 1}</td>
                      <td className="px-1">
                        <input aria-label={`Uraian baris ${ri + 1}`} value={r.description} onChange={(e) => updateRow(s.key, r.key, { description: e.target.value })} maxLength={200} className={CELL} />
                      </td>
                      <td className="px-1">
                        <input aria-label={`Spesifikasi baris ${ri + 1}`} value={r.specification} onChange={(e) => updateRow(s.key, r.key, { specification: e.target.value })} maxLength={200} className={CELL} />
                      </td>
                      <td className="px-1">
                        <input aria-label={`Volume baris ${ri + 1}`} inputMode="decimal" value={r.volume} onChange={(e) => updateRow(s.key, r.key, { volume: e.target.value })} className={cn(CELL, "text-right tabular-nums")} />
                      </td>
                      <td className="px-1">
                        <input aria-label={`Satuan baris ${ri + 1}`} value={r.unit} onChange={(e) => updateRow(s.key, r.key, { unit: e.target.value })} maxLength={30} placeholder="sak" className={CELL} />
                      </td>
                      <td className="px-1">
                        <input
                          aria-label={`Harga satuan baris ${ri + 1}`}
                          inputMode="numeric"
                          value={r.unitPrice}
                          onChange={(e) => updateRow(s.key, r.key, { unitPrice: e.target.value })}
                          className={cn(CELL, "text-right tabular-nums")}
                        />
                      </td>
                      <td className="px-1 text-right font-semibold tabular-nums text-navy-900">{amount === null ? "-" : formatRp(amount)}</td>
                      <td className="px-1 text-center">
                        {s.rows.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Hapus baris ${ri + 1}`}
                            onClick={() => updateSection(s.key, { rows: s.rows.filter((x) => x.key !== r.key) })}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => updateSection(s.key, { rows: [...s.rows, newRow()] })} className={BTN_LIGHT}>
              <Plus className="h-4 w-4" aria-hidden />
              Tambah baris
            </button>
            <p className="text-base text-navy-700">
              Subtotal {sectionCode(si)}: <strong className="tabular-nums text-navy-900">{formatRp(subtotals[si])}</strong>
            </p>
          </div>
        </section>
      ))}

      <button type="button" onClick={() => setSections((all) => [...all, newSection()])} className={BTN_LIGHT}>
        <Plus className="h-4 w-4" aria-hidden />
        Tambah kelompok pekerjaan
      </button>

      <section className="skeuo-card p-4 md:p-6">
        <h2 className="text-lg font-bold text-navy-900">Rekapitulasi</h2>
        <dl className="mt-3 divide-y divide-cream-200 rounded-xl border border-cream-200 bg-white">
          {sections.map((s, si) => (
            <div key={s.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-base">
              <dt className="min-w-0 truncate text-navy-700">
                Subtotal {sectionCode(si)}
                {s.name.trim() ? ` · ${s.name.trim()}` : ""}
              </dt>
              <dd className="shrink-0 tabular-nums text-navy-900">{formatRp(subtotals[si])}</dd>
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 bg-cream-100 px-4 py-3 text-base">
            <dt className="font-bold text-navy-900">Total material</dt>
            <dd className="font-bold tabular-nums text-navy-900">{formatRp(total)}</dd>
          </div>
        </dl>
        <label className="mt-4 block">
          <span className={FIELD_LABEL}>
            Catatan <span className="font-normal text-navy-400">(boleh kosong)</span>
          </span>
          <textarea
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder={"Contoh:\n1. Harga satuan bersifat estimasi.\n2. Belum termasuk biaya upah tukang."}
            className={cn(TEXTAREA, "mt-1.5")}
          />
        </label>
      </section>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2.5">
        <button type="button" onClick={() => router.push(ENGINEERING_JOBS_HREF)} className={BTN_LIGHT}>
          Batal
        </button>
        <button type="submit" disabled={pending} className={BTN_DARK}>
          {pending ? "Menyimpan..." : "Simpan RAB"}
        </button>
      </div>
    </form>
  );
}
