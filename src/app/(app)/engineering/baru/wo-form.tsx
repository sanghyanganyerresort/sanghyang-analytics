"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertCircle } from "lucide-react";
import { createEngJob } from "@/lib/actions/engineering";
import { DEPARTMENTS, ENGINEERING_JOBS_HREF, formatTanggal, woDueDate, type Classification } from "@/lib/engineering/model";
import { cn } from "@/lib/utils";
import { BTN_DARK, BTN_LIGHT, FIELD_LABEL, INPUT, TEXTAREA } from "../parts";

export function WoForm({ today }: { today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [jobDate, setJobDate] = useState(today);
  const [department, setDepartment] = useState("");
  const [location, setLocation] = useState("");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [classification, setClassification] = useState<Classification | "">("");
  const [requestedBy, setRequestedBy] = useState("");

  const missing = [
    !department && "departemen",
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
    setError(null);
    startTransition(async () => {
      const res = await createEngJob("wo", { jobDate, department, location, title, details, classification, requestedBy });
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
