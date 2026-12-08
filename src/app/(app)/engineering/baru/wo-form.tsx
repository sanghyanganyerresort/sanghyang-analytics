"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertCircle, Plus, Trash2 } from "lucide-react";
import { createEngJob } from "@/lib/actions/engineering";
import {
  DEPARTMENTS,
  DEPT_OTHER_MAX_LEN,
  ENGINEERING_JOBS_HREF,
  formatTanggal,
  lineTotal,
  parseLocalNumber,
  WO_DESC_MAX_LEN,
  WO_MAX_LINES,
  WO_UNIT_MAX_LEN,
  woDueDate,
  type Classification,
} from "@/lib/engineering/model";
import { formatRp } from "@/lib/format-currency";
import { cn } from "@/lib/utils";
import { BTN_DARK, BTN_LIGHT, FIELD_LABEL, INPUT, TEXTAREA } from "../parts";

type WoRow = { key: number; description: string; quantity: string; unit: string; unitPrice: string };
let nextRowKey = 1;
const newWoRow = (): WoRow => ({ key: nextRowKey++, description: "", quantity: "", unit: "", unitPrice: "" });

const CELL = "min-h-10 w-full rounded-lg border border-cream-300 bg-white px-2.5 text-sm text-navy-900 outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100";

function woRowAmount(r: WoRow): number | null {
  const qty = parseLocalNumber(r.quantity);
  if (qty === null || qty <= 0) return null;
  const price = r.unitPrice.trim() === "" ? 0 : parseLocalNumber(r.unitPrice);
  if (price === null || price < 0) return null;
  return lineTotal({ quantity: qty, unitPrice: price });
}

export function WoForm({ today }: { today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [jobDate, setJobDate] = useState(today);
  const [department, setDepartment] = useState("");
  const [departmentOther, setDepartmentOther] = useState("");
  const [location, setLocation] = useState("");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [rows, setRows] = useState<WoRow[]>(() => [newWoRow()]);
  const [classification, setClassification] = useState<Classification | "">("");
  const [requestedBy, setRequestedBy] = useState("");

  const updateRow = (key: number, patch: Partial<WoRow>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const grandTotal = rows.reduce((sum, r) => sum + (woRowAmount(r) ?? 0), 0);

  const missing = [
    !department && "departemen",
    department === "OTHER" && !departmentOther.trim() && "keterangan departemen lain",
    !jobDate && "tanggal",
    !location.trim() && "lokasi",
    !title.trim() && "masalah",
    !classification && "Urgent atau Normal",
  ].filter(Boolean) as string[];

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length > 0) {
      setError(`Lengkapi dulu: ${missing.join(", ")}.`);
      return;
    }
    if (jobDate > today) {
      setError("Tanggal WO tidak boleh melebihi hari ini.");
      return;
    }
    const lines: { description: string; quantity: number; unit: string; unitPrice: number }[] = [];
    for (const [i, r] of rows.entries()) {
      const blank = !r.description.trim() && !r.quantity.trim() && !r.unit.trim() && !r.unitPrice.trim();
      if (blank) continue;
      const quantity = parseLocalNumber(r.quantity);
      const unitPrice = r.unitPrice.trim() === "" ? 0 : parseLocalNumber(r.unitPrice);
      if (!r.description.trim() || !r.unit.trim() || quantity === null || quantity <= 0 || unitPrice === null || unitPrice < 0) {
        setError(`Rincian barang baris ${i + 1}: isi nama barang, qty (> 0), satuan, dan unit price (angka saja, boleh 0).`);
        return;
      }
      if (r.description.trim().length > WO_DESC_MAX_LEN) {
        setError(`Rincian barang baris ${i + 1}: nama barang maksimal ${WO_DESC_MAX_LEN} karakter.`);
        return;
      }
      if (r.unit.trim().length > WO_UNIT_MAX_LEN) {
        setError(`Rincian barang baris ${i + 1}: satuan maksimal ${WO_UNIT_MAX_LEN} karakter.`);
        return;
      }
      lines.push({ description: r.description.trim(), quantity, unit: r.unit.trim(), unitPrice });
    }
    if (lines.length > WO_MAX_LINES) {
      setError(`Rincian barang maksimal ${WO_MAX_LINES} baris.`);
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await createEngJob("wo", {
        jobDate,
        department,
        departmentOther: department === "OTHER" ? departmentOther.trim() : "",
        location,
        title,
        details,
        classification,
        requestedBy,
        ...(lines.length > 0 ? { lines } : {}),
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.push(`/engineering/${res.id}`);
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
                "flex min-h-11 cursor-pointer items-center justify-center rounded-xl border px-3 text-base font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-300",
                department === d.id ? "border-navy-900 bg-navy-900 text-white" : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              <input type="radio" name="department" value={d.id} checked={department === d.id} onChange={() => setDepartment(d.id)} className="sr-only" />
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
              placeholder="Contoh: Kantor, Accounting, Security, Area Kolam"
              className={cn(INPUT, "mt-1.5")}
            />
          </label>
        )}
      </fieldset>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>Tanggal</span>
          <input type="date" value={jobDate} max={today} onChange={(e) => setJobDate(e.target.value)} className={cn(INPUT, "mt-1.5")} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Lokasi</span>
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={200}
            placeholder="Contoh: Mess Dancer, Kamar 207"
            className={cn(INPUT, "mt-1.5")}
          />
        </label>
      </div>

      <label className="block">
        <span className={FIELD_LABEL}>Masalah</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          placeholder="Contoh: Lampu kamar Mess Dancer mati"
          className={cn(INPUT, "mt-1.5")}
        />
      </label>

      <label className="block">
        <span className={FIELD_LABEL}>
          Rincian masalah <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
        </span>
        <textarea
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          rows={4}
          maxLength={4000}
          placeholder={"Satu masalah per baris, misalnya:\n- Lampu ruang tengah di depan wastafel mati"}
          className={cn(TEXTAREA, "mt-1.5")}
        />
      </label>

      <section className="space-y-2.5" aria-labelledby="wo-items-heading">
        <div>
          <h2 id="wo-items-heading" className={FIELD_LABEL}>
            Rincian barang / kebutuhan <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
          </h2>
          <p className="mt-0.5 text-sm text-navy-500">Isi jika barang atau perkiraan harganya sudah diketahui. Unit price boleh 0.</p>
        </div>
        <div className="overflow-x-auto rounded-xl border border-cream-200 bg-cream-50/60 p-2.5">
          <table className="w-full min-w-[680px] border-separate border-spacing-y-1.5 text-left text-sm">
            <thead>
              <tr className="text-xs font-semibold text-navy-500">
                <th className="w-8 px-1 text-center">No</th>
                <th className="px-1">Nama barang</th>
                <th className="w-24 px-1 text-right">Qty</th>
                <th className="w-28 px-1">Satuan</th>
                <th className="w-36 px-1 text-right">Unit price (Rp)</th>
                <th className="w-36 px-1 text-right">Total (Rp)</th>
                <th className="w-10 px-1">
                  <span className="sr-only">Hapus</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => {
                const amount = woRowAmount(r);
                return (
                  <tr key={r.key}>
                    <td className="px-1 text-center tabular-nums text-navy-500">{ri + 1}</td>
                    <td className="px-1">
                      <input
                        aria-label={`Nama barang baris ${ri + 1}`}
                        value={r.description}
                        onChange={(e) => updateRow(r.key, { description: e.target.value })}
                        maxLength={WO_DESC_MAX_LEN}
                        placeholder="Contoh: Lampu LED 12W"
                        className={CELL}
                      />
                    </td>
                    <td className="px-1">
                      <input
                        aria-label={`Qty baris ${ri + 1}`}
                        inputMode="decimal"
                        value={r.quantity}
                        onChange={(e) => updateRow(r.key, { quantity: e.target.value })}
                        placeholder="0"
                        className={cn(CELL, "text-right tabular-nums")}
                      />
                    </td>
                    <td className="px-1">
                      <input
                        aria-label={`Satuan baris ${ri + 1}`}
                        value={r.unit}
                        onChange={(e) => updateRow(r.key, { unit: e.target.value })}
                        maxLength={WO_UNIT_MAX_LEN}
                        placeholder="pcs"
                        className={CELL}
                      />
                    </td>
                    <td className="px-1">
                      <input
                        aria-label={`Unit price baris ${ri + 1}`}
                        inputMode="numeric"
                        value={r.unitPrice}
                        onChange={(e) => updateRow(r.key, { unitPrice: e.target.value })}
                        placeholder="0"
                        className={cn(CELL, "text-right tabular-nums")}
                      />
                    </td>
                    <td className="px-1 text-right font-semibold tabular-nums text-navy-900">{amount === null ? "-" : formatRp(amount)}</td>
                    <td className="px-1 text-center">
                      {rows.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Hapus baris ${ri + 1}`}
                          onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}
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
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-cream-200 px-1 pt-2.5">
            <button type="button" onClick={() => setRows((all) => [...all, newWoRow()])} className={BTN_LIGHT}>
              <Plus className="h-4 w-4" aria-hidden />
              Tambah barang
            </button>
            <p className="text-base text-navy-700">
              Total keseluruhan: <strong className="tabular-nums text-navy-900">{formatRp(grandTotal)}</strong>
            </p>
          </div>
        </div>
      </section>

      <fieldset>
        <legend className={FIELD_LABEL}>Klasifikasi</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {(
            [
              { id: "urgent", label: "Urgent", hint: "Selesai hari ini" },
              { id: "normal", label: "Normal", hint: "Paling lambat 3 hari" },
            ] as const
          ).map((c) => (
            <label
              key={c.id}
              className={cn(
                "flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-xl border px-4 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-300",
                classification === c.id
                  ? c.id === "urgent"
                    ? "border-ember-600 bg-ember-50 text-ember-700"
                    : "border-navy-900 bg-navy-900 text-white"
                  : "border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
              )}
            >
              <input type="radio" name="classification" value={c.id} checked={classification === c.id} onChange={() => setClassification(c.id)} className="sr-only" />
              <span className="text-base font-bold">{c.label}</span>
              <span className="text-sm">{c.hint}</span>
            </label>
          ))}
        </div>
        {classification && woDueDate(jobDate, classification) && (
          <p className="mt-2 text-sm text-navy-600">
            Batas selesai: <strong className="text-navy-900">{formatTanggal(woDueDate(jobDate, classification))}</strong>
          </p>
        )}
      </fieldset>

      <label className="block md:max-w-md">
        <span className={FIELD_LABEL}>
          Diminta oleh <span className="font-normal text-navy-400">(boleh dikosongkan)</span>
        </span>
        <input
          value={requestedBy}
          onChange={(e) => setRequestedBy(e.target.value)}
          maxLength={120}
          placeholder="Nama yang meminta"
          className={cn(INPUT, "mt-1.5")}
        />
      </label>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2.5 border-t border-cream-200 pt-5">
        <button type="button" onClick={() => router.push(ENGINEERING_JOBS_HREF)} className={BTN_LIGHT}>
          Batal
        </button>
        <button type="submit" disabled={pending} className={BTN_DARK}>
          {pending ? "Menyimpan..." : "Simpan WO"}
        </button>
      </div>
    </form>
  );
}

