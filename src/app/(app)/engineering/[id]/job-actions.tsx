"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { AlertCircle, Camera, CheckCircle2, Plus, Trash2 } from "lucide-react";
import {
  approveEngMr,
  createEngBapp,
  createEngMr,
  createEngSpk,
  markEngMrArrived,
  receiveEngJob,
  startEngWork,
  consumeEngStock,
  type EngActionResult,
} from "@/lib/actions/engineering";
import { compressImage } from "@/lib/engineering/compress-image";
import {
  BAPP_MAX_LINES,
  BAPP_SCOPE_MAX_LEN,
  BAPP_UNIT_MAX_LEN,
  bappDefaultPph23,
  bappPayment,
  lineTotal,
  MR_DESC_MAX_LEN,
  MR_MAX_LINES,
  MR_UNIT_MAX_LEN,
  parseLocalNumber,
  SPK_MAX_LINES,
  SPK_SCOPE_MAX_LEN,
  SPK_UNIT_MAX_LEN,
  STOCK_MAX_ENTRIES,
  terbilang,
  type JobAction,
  type JobKind,
  type JobStatus,
  type MrStatus,
  type MrSuggestedPrep,
} from "@/lib/engineering/model";
import type { EngBappSigners, EngStockItem } from "@/lib/engineering/queries";
import { formatRp } from "@/lib/format-currency";
import { cn } from "@/lib/utils";
import { BTN_DARK, BTN_LIGHT, FIELD_LABEL, INPUT, TEXTAREA } from "../parts";

type JobInfo = {
  id: string;
  version: number;
  kind: JobKind;
  status: JobStatus;
  jobDate: string;
  title: string;
  location: string;
  hasSpk: boolean;
};

/** Bahan formulir MR awal dari baris material RAB (maksimal 50 baris per MR). */
export type MrPrep = MrSuggestedPrep;

/** Bahan formulir BAPP yang disiapkan server: rincian SPK, barang dari MR dan gudang, dan penanda tangan terakhir. */
export type BappPrep = {
  hasSpk: boolean;
  spkNumber: string | null;
  spkDate: string | null;
  latestMrDate: string | null;
  workTitle: string;
  workerName: string;
  spkLines: { scope: string; quantity: number; unit: string; unitPrice: number }[];
  suggestedLines: { scope: string; quantity: number; unit: string; unitPrice: number | null }[];
  signers: EngBappSigners;
  departmentLabel: string | null;
};
type Panel = "use_stock" | "create_mr" | "create_spk" | "create_bapp" | null;

const PANEL_TITLE: Record<Exclude<Panel, null>, string> = {
  use_stock: "Pakai stok gudang Engineering",
  create_mr: "Buat MR",
  create_spk: "Buat SPK untuk vendor",
  create_bapp: "Buat BAPP",
};

function Feedback({ result }: { result: EngActionResult | null }) {
  if (!result) return null;
  return result.ok ? (
    <p role="status" className="mt-3 flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800">
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      {result.message}
    </p>
  ) : (
    <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-medium text-red-800">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      {result.error}
    </p>
  );
}

export function JobActions({
  job,
  actions,
  stockItems,
  stockMonthMode,
  today,
  username,
  mrPrep,
  bappPrep,
}: {
  job: JobInfo;
  actions: JobAction[];
  stockItems: EngStockItem[];
  stockMonthMode: "web" | "sheet" | null;
  today: string;
  username: string;
  mrPrep?: MrPrep | null;
  bappPrep: BappPrep | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<EngActionResult | null>(null);
  const [panel, setPanel] = useState<Panel>(null);

  const switchPanel = (next: Panel) => {
    setResult(null);
    setPanel(next);
  };

  const run = (fn: () => Promise<EngActionResult>) =>
    startTransition(async () => {
      const res = await fn();
      setResult(res);
      if (res.ok) {
        setPanel(null);
        router.refresh();
      }
    });

  const waitingHint =
    job.status === "menunggu_acc_mr"
      ? "Lanjutkan dengan menekan \"Sudah di-ACC GM dan direksi\" pada kartu MR di samping."
      : job.status === "menunggu_barang"
        ? "Lanjutkan dengan menekan \"Barang sudah datang\" pada kartu MR di samping."
        : null;

  if (actions.length === 0) {
    return <p className="mt-3 text-sm text-navy-600">{waitingHint ?? "Tidak ada langkah untuk tahap ini."}</p>;
  }

  if (panel) {
    return (
      <div className="mt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-navy-900">{PANEL_TITLE[panel]}</h3>
          <button type="button" onClick={() => switchPanel(null)} className="text-sm font-semibold text-navy-600 underline-offset-4 hover:underline">
            Batal
          </button>
        </div>
        {panel === "use_stock" && (
          <UseStockForm items={stockItems} monthMode={stockMonthMode} pending={pending} onSubmit={(entries) => run(() => consumeEngStock(job.id, job.version, entries))} />
        )}
        {panel === "create_mr" && (
          <MrForm job={job} prep={mrPrep ?? null} today={today} username={username} pending={pending} onSubmit={(p) => run(() => createEngMr(job.id, job.version, p))} />
        )}
        {panel === "create_spk" && <SpkForm job={job} today={today} pending={pending} onSubmit={(p) => run(() => createEngSpk(job.id, job.version, p))} />}
        {panel === "create_bapp" && bappPrep && (
          <BappForm job={job} prep={bappPrep} today={today} username={username} pending={pending} onSubmit={(fd) => run(() => createEngBapp(fd))} />
        )}
        <Feedback result={result} />
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-2.5">
      {waitingHint && <p className="rounded-xl bg-cream-100 px-3 py-2.5 text-sm text-navy-700">{waitingHint}</p>}
      {actions.includes("receive") && (
        <button type="button" disabled={pending} onClick={() => run(() => receiveEngJob(job.id, job.version))} className={cn(BTN_DARK, "w-full")}>
          {pending ? "Menyimpan..." : "Terima WO"}
        </button>
      )}
      {actions.includes("use_stock") && (
        <button type="button" onClick={() => switchPanel("use_stock")} className={cn(BTN_DARK, "w-full")}>
          Stok ada: pakai dari gudang
        </button>
      )}
      {actions.includes("create_mr") && (
        <button type="button" onClick={() => switchPanel("create_mr")} className={cn(job.kind === "rab" ? BTN_DARK : BTN_LIGHT, "w-full")}>
          {job.kind === "wo" && job.status === "diterima" ? "Stok tidak ada: buat MR" : "Buat MR"}
        </button>
      )}
      {actions.includes("start_self") && (
        <button type="button" disabled={pending} onClick={() => run(() => startEngWork(job.id, job.version, "sendiri"))} className={cn(BTN_LIGHT, "w-full")}>
          Tanpa bahan: kerjakan sendiri
        </button>
      )}
      {actions.includes("start_vendor") && (
        <button type="button" disabled={pending} onClick={() => run(() => startEngWork(job.id, job.version, "vendor"))} className={cn(BTN_LIGHT, "w-full")}>
          {job.hasSpk ? "Mulai dikerjakan vendor" : "Serahkan ke vendor"}
        </button>
      )}
      {actions.includes("switch_self") && (
        <button type="button" disabled={pending} onClick={() => run(() => startEngWork(job.id, job.version, "sendiri"))} className={cn(BTN_LIGHT, "w-full")}>
          Batal pakai vendor: kerjakan sendiri
        </button>
      )}
      {actions.includes("create_spk") && (
        <button type="button" onClick={() => switchPanel("create_spk")} className={cn(BTN_LIGHT, "w-full")}>
          Buat SPK (vendor)
        </button>
      )}
      {actions.includes("create_bapp") && (
        <button type="button" onClick={() => switchPanel("create_bapp")} className={cn(BTN_DARK, "w-full")}>
          Selesai: buat BAPP
        </button>
      )}
      <Feedback result={result} />
    </div>
  );
}

function UseStockForm({
  items,
  monthMode,
  pending,
  onSubmit,
}: {
  items: EngStockItem[];
  monthMode: "web" | "sheet" | null;
  pending: boolean;
  onSubmit: (e: { itemCode: string; qty: number }[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => i.item_name.toLowerCase().includes(q) || i.item_code.toLowerCase().includes(q)) : items;
  }, [items, query]);
  const filtered = matched.slice(0, 60);

  if (monthMode === "sheet") {
    return (
      <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
        Stok Engineering bulan ini masih arsip Google Sheet (baca-saja). Buka mode input web-nya dulu di Daily Inventory.
      </p>
    );
  }

  if (items.length === 0) {
    return (
      <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
        {monthMode === "web"
          ? "Belum ada barang dengan stok di gudang Engineering bulan ini. Buat MR untuk barangnya."
          : "Stok Engineering bulan ini belum dibuka di Daily Inventory. Buka tab Engineering di Daily Inventory dulu agar stok bulan lalu terbawa."}
      </p>
    );
  }

  function submit() {
    const entries: { itemCode: string; qty: number }[] = [];
    for (const [code, text] of Object.entries(picked)) {
      if (!text.trim()) continue;
      const qty = parseLocalNumber(text);
      const item = items.find((i) => i.item_code === code);
      if (qty === null || qty <= 0) return setError(`Jumlah ${item?.item_name ?? code} harus angka lebih dari 0.`);
      if (item && qty > item.stock_akhir) return setError(`Stok ${item.item_name} tinggal ${item.stock_akhir.toLocaleString("id-ID")}.`);
      entries.push({ itemCode: code, qty });
    }
    if (entries.length === 0) return setError("Isi jumlah minimal satu barang.");
    if (entries.length > STOCK_MAX_ENTRIES) return setError(`Maksimal ${STOCK_MAX_ENTRIES} barang per sekali simpan.`);
    setError(null);
    onSubmit(entries);
  }

  const chosen = Object.values(picked).filter((v) => v.trim()).length;
  return (
    <div className="mt-3 space-y-3">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama barang" aria-label="Cari barang gudang Engineering" className={INPUT} />
      <ul className="max-h-80 divide-y divide-cream-200 overflow-y-auto rounded-xl border border-cream-200 bg-white">
        {filtered.map((i) => (
          <li key={i.item_code} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-navy-900" title={i.item_name}>
                {i.item_name}
              </p>
              <p className="text-xs text-navy-500">
                Stok {i.stock_akhir.toLocaleString("id-ID")} {i.unit ?? ""}
              </p>
            </div>
            <input
              inputMode="decimal"
              aria-label={`Jumlah ${i.item_name}`}
              placeholder="0"
              value={picked[i.item_code] ?? ""}
              onChange={(e) => setPicked((p) => ({ ...p, [i.item_code]: e.target.value }))}
              className="min-h-10 w-20 rounded-lg border border-cream-300 px-2 text-right text-sm tabular-nums outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100"
            />
          </li>
        ))}
      </ul>
      {matched.length > filtered.length && (
        <p className="text-xs text-navy-500">
          Menampilkan {filtered.length} dari {matched.length} barang. Ketik nama atau kode untuk mencari sisanya.
        </p>
      )}
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <button type="button" disabled={pending} onClick={submit} className={cn(BTN_DARK, "w-full")}>
        {pending ? "Menyimpan..." : chosen > 0 ? `Pakai ${chosen} barang` : "Pakai barang"}
      </button>
      <p className="text-xs text-navy-500">Stok Engineering di Daily Inventory langsung berkurang, dengan catatan nomor WO ini.</p>
    </div>
  );
}

type MrLine = { key: number; description: string; artNo: string; quantity: string; unit: string };
let lineKey = 1;
const emptyMrLine = (): MrLine => ({ key: lineKey++, description: "", artNo: "", quantity: "", unit: "" });

function MrForm({
  job,
  prep,
  today,
  username,
  pending,
  onSubmit,
}: {
  job: JobInfo;
  prep: MrPrep | null;
  today: string;
  username: string;
  pending: boolean;
  onSubmit: (p: Record<string, unknown>) => void;
}) {
  const [mrDate, setMrDate] = useState(today);
  const [requestedBy, setRequestedBy] = useState(username);
  const [checkedBy, setCheckedBy] = useState("");
  const [lines, setLines] = useState<MrLine[]>(() =>
    prep && prep.lines.length > 0
      ? prep.lines.map((l) => ({
          key: lineKey++,
          description: l.description,
          artNo: "",
          quantity: fmtQty(l.quantity),
          unit: l.unit,
        }))
      : [emptyMrLine()],
  );
  const [error, setError] = useState<string | null>(null);
  const update = (key: number, patch: Partial<MrLine>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function submit() {
    if (!mrDate) return setError("Isi tanggal MR.");
    if (mrDate < job.jobDate) return setError("Tanggal MR tidak boleh sebelum tanggal WO atau RAB-nya.");
    if (mrDate > today) return setError("Tanggal MR tidak boleh melebihi hari ini.");
    const out: Record<string, unknown>[] = [];
    for (const [i, l] of lines.entries()) {
      if (!l.description.trim() && !l.artNo.trim() && !l.quantity.trim() && !l.unit.trim()) continue;
      const quantity = parseLocalNumber(l.quantity);
      if (!l.description.trim() || !l.unit.trim() || quantity === null || quantity <= 0) return setError(`Baris ${i + 1}: isi nama barang, jumlah, dan satuan.`);
      if (l.description.trim().length > MR_DESC_MAX_LEN) return setError(`Baris ${i + 1}: nama barang maksimal ${MR_DESC_MAX_LEN} karakter.`);
      if (l.unit.trim().length > MR_UNIT_MAX_LEN) return setError(`Baris ${i + 1}: satuan maksimal ${MR_UNIT_MAX_LEN} karakter.`);
      out.push({ description: l.description, artNo: l.artNo, quantity, unit: l.unit });
    }
    if (out.length === 0) return setError("Tambahkan minimal satu barang.");
    if (out.length > MR_MAX_LINES) return setError(`Maksimal ${MR_MAX_LINES} baris barang per MR.`);
    if (!requestedBy.trim()) return setError("Isi nama yang meminta.");
    setError(null);
    onSubmit({ mrDate, requestedBy, checkedBy, lines: out });
  }

  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className={FIELD_LABEL}>Tanggal</span>
          <input type="date" value={mrDate} min={job.jobDate} max={today} onChange={(e) => setMrDate(e.target.value)} className={cn(INPUT, "mt-1")} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Diminta oleh</span>
          <input value={requestedBy} onChange={(e) => setRequestedBy(e.target.value)} maxLength={120} className={cn(INPUT, "mt-1")} />
        </label>
      </div>
      <label className="block">
        <span className={FIELD_LABEL}>
          Dicek oleh <span className="font-normal text-navy-400">(boleh kosong)</span>
        </span>
        <input value={checkedBy} onChange={(e) => setCheckedBy(e.target.value)} maxLength={120} className={cn(INPUT, "mt-1")} />
      </label>
      <div className="space-y-2">
        <p className={FIELD_LABEL}>Barang yang diminta</p>
        {prep && prep.lines.length > 0 && (
          <p className="text-sm text-navy-600">
            Material dari RAB sudah masuk. Periksa jumlah lalu simpan.
            {prep.truncatedCount > 0 ? ` Sisa ${prep.truncatedCount} baris lainnya dapat dibuatkan MR berikutnya (batas ${MR_MAX_LINES} baris per MR).` : ""}
          </p>
        )}
        {lines.map((l, i) => (
          <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
            <div className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-center text-sm tabular-nums text-navy-500">{i + 1}</span>
              <input aria-label={`Nama barang baris ${i + 1}`} value={l.description} onChange={(e) => update(l.key, { description: e.target.value })} maxLength={300} placeholder="Nama barang dan keperluannya" className={cn(INPUT, "min-h-10 text-sm")} />
              {lines.length > 1 && (
                <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700">
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 pl-7">
              <input aria-label={`No. Art baris ${i + 1}`} value={l.artNo} onChange={(e) => update(l.key, { artNo: e.target.value })} maxLength={40} placeholder="No. Art" className={cn(INPUT, "min-h-10 text-sm")} />
              <input aria-label={`Jumlah baris ${i + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} placeholder="Jumlah" className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")} />
              <input aria-label={`Satuan baris ${i + 1}`} value={l.unit} onChange={(e) => update(l.key, { unit: e.target.value })} maxLength={30} placeholder="Satuan" className={cn(INPUT, "min-h-10 text-sm")} />
            </div>
          </div>
        ))}
        <button type="button" onClick={() => setLines((all) => [...all, emptyMrLine()])} className={cn(BTN_LIGHT, "w-full")}>
          <Plus className="h-4 w-4" aria-hidden />
          Tambah barang
        </button>
      </div>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <button type="button" disabled={pending} onClick={submit} className={cn(BTN_DARK, "w-full")}>
        {pending ? "Menyimpan..." : "Simpan MR"}
      </button>
      <p className="text-xs text-navy-500">Setelah disimpan, cetak MR lalu mintakan tanda tangan GM dan direksi.</p>
    </div>
  );
}

type SpkLine = { key: number; scope: string; quantity: string; unit: string; unitPrice: string };
const emptySpkLine = (): SpkLine => ({ key: lineKey++, scope: "", quantity: "", unit: "", unitPrice: "" });

function SpkForm({ job, today, pending, onSubmit }: { job: JobInfo; today: string; pending: boolean; onSubmit: (p: Record<string, unknown>) => void }) {
  const [f, setF] = useState({
    spkDate: today,
    vendorName: "",
    vendorPhone: "",
    vendorAddress: "",
    workTitle: job.title,
    workDays: "3",
    paymentDays: "7",
    bankName: "",
    bankAccount: "",
    bankHolder: "",
    contactPerson: "",
    giverName: "",
  });
  const [lines, setLines] = useState<SpkLine[]>([{ ...emptySpkLine(), scope: job.location }]);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const update = (key: number, patch: Partial<SpkLine>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => {
    const q = parseLocalNumber(l.quantity);
    const p = parseLocalNumber(l.unitPrice);
    return s + (q !== null && p !== null ? lineTotal({ quantity: q, unitPrice: p }) : 0);
  }, 0);

  function submit() {
    if (!f.spkDate) return setError("Isi tanggal SPK.");
    if (f.spkDate < job.jobDate) return setError("Tanggal SPK tidak boleh sebelum tanggal WO atau RAB-nya.");
    if (f.spkDate > today) return setError("Tanggal SPK tidak boleh melebihi hari ini.");
    if (!f.workTitle.trim()) return setError("Isi nama pekerjaan.");
    const out: Record<string, unknown>[] = [];
    for (const [i, l] of lines.entries()) {
      if (!l.scope.trim() && !l.quantity.trim() && !l.unit.trim() && !l.unitPrice.trim()) continue;
      const quantity = parseLocalNumber(l.quantity);
      const unitPrice = parseLocalNumber(l.unitPrice);
      if (!l.scope.trim() || !l.unit.trim() || quantity === null || quantity <= 0 || unitPrice === null || unitPrice < 0) {
        return setError(`Baris ${i + 1}: isi pekerjaan, jumlah, satuan, dan harga satuan.`);
      }
      if (l.scope.trim().length > SPK_SCOPE_MAX_LEN) {
        return setError(`Baris ${i + 1}: lingkup pekerjaan maksimal ${SPK_SCOPE_MAX_LEN} karakter.`);
      }
      if (l.unit.trim().length > SPK_UNIT_MAX_LEN) {
        return setError(`Baris ${i + 1}: satuan maksimal ${SPK_UNIT_MAX_LEN} karakter.`);
      }
      out.push({ scope: l.scope, quantity, unit: l.unit, unitPrice });
    }
    if (!f.vendorName.trim()) return setError("Isi nama vendor.");
    const workDays = parseLocalNumber(f.workDays);
    const paymentDays = parseLocalNumber(f.paymentDays);
    if (workDays === null || !Number.isInteger(workDays) || workDays < 1 || workDays > 365) return setError("Waktu pengerjaan harus bilangan bulat antara 1 sampai 365 hari.");
    if (paymentDays === null || !Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 365) return setError("Tempo pembayaran harus bilangan bulat antara 0 sampai 365 hari.");
    if (out.length === 0) return setError("Tambahkan minimal satu baris pekerjaan.");
    if (out.length > SPK_MAX_LINES) return setError(`Maksimal ${SPK_MAX_LINES} baris lingkup pekerjaan per SPK.`);
    setError(null);
    onSubmit({ ...f, workDays, paymentDays, lines: out });
  }

  const field = (
    k: keyof typeof f,
    label: string,
    opts: { placeholder?: string; inputMode?: "numeric"; optional?: boolean; type?: string; min?: string; max?: string; maxLength?: number } = {},
  ) => (
    <label className="block">
      <span className={FIELD_LABEL}>
        {label}
        {opts.optional && <span className="font-normal text-navy-400"> (boleh kosong)</span>}
      </span>
      <input
        type={opts.type ?? "text"}
        min={opts.min}
        max={opts.max}
        maxLength={opts.maxLength}
        value={f[k]}
        onChange={set(k)}
        inputMode={opts.inputMode}
        placeholder={opts.placeholder}
        className={cn(INPUT, "mt-1")}
      />
    </label>
  );

  return (
    <div className="mt-3 space-y-3">
      {field("vendorName", "Nama vendor", { placeholder: "Penerima order", maxLength: 120 })}
      <div className="grid grid-cols-2 gap-2">
        {field("vendorPhone", "No. HP", { optional: true, maxLength: 40 })}
        {field("spkDate", "Tanggal SPK", { type: "date", min: job.jobDate, max: today })}
      </div>
      {field("vendorAddress", "Alamat vendor", { optional: true, maxLength: 300 })}
      {field("workTitle", "Pekerjaan", { maxLength: 200 })}
      <div className="space-y-2">
        <p className={FIELD_LABEL}>Lingkup pekerjaan</p>
        {lines.map((l, i) => (
          <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
            <div className="flex items-center gap-2">
              <input aria-label={`Lingkup baris ${i + 1}`} value={l.scope} onChange={(e) => update(l.key, { scope: e.target.value })} maxLength={200} placeholder="Contoh: Room 101" className={cn(INPUT, "min-h-10 text-sm")} />
              {lines.length > 1 && (
                <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700">
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <input aria-label={`Jumlah baris ${i + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} placeholder="Jumlah" className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")} />
              <input aria-label={`Satuan baris ${i + 1}`} value={l.unit} onChange={(e) => update(l.key, { unit: e.target.value })} maxLength={30} placeholder="Mtr" className={cn(INPUT, "min-h-10 text-sm")} />
              <input aria-label={`Harga satuan baris ${i + 1}`} inputMode="numeric" value={l.unitPrice} onChange={(e) => update(l.key, { unitPrice: e.target.value })} placeholder="Harga" className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")} />
            </div>
          </div>
        ))}
        <button type="button" onClick={() => setLines((all) => [...all, emptySpkLine()])} className={cn(BTN_LIGHT, "w-full")}>
          <Plus className="h-4 w-4" aria-hidden />
          Tambah baris
        </button>
        <p className="text-right text-base text-navy-700">
          Total <strong className="tabular-nums text-navy-900">{formatRp(total)}</strong>
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {field("workDays", "Waktu kerja (hari)", { inputMode: "numeric" })}
        {field("paymentDays", "Tempo bayar (hari)", { inputMode: "numeric" })}
      </div>
      {field("bankName", "Bank vendor", { optional: true, placeholder: "BRI", maxLength: 60 })}
      <div className="grid grid-cols-2 gap-2">
        {field("bankAccount", "No. rekening", { optional: true, maxLength: 40 })}
        {field("bankHolder", "Atas nama", { optional: true, maxLength: 120 })}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {field("contactPerson", "Kontak person", { optional: true, maxLength: 120 })}
        {field("giverName", "Pemberi kerja", { optional: true, maxLength: 120 })}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <button type="button" disabled={pending} onClick={submit} className={cn(BTN_DARK, "w-full")}>
        {pending ? "Menyimpan..." : "Simpan SPK"}
      </button>
    </div>
  );
}

function PhotoPicker({ label, file, onChange }: { label: string; file: File | null; onChange: (f: File | null) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-cream-400 bg-white px-3 text-sm text-navy-700 hover:bg-cream-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-300">
      <Camera className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{file ? file.name : label}</span>
      <input type="file" accept="image/*" className="sr-only" onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
    </label>
  );
}

type BappLine = { key: number; scope: string; quantity: string; unit: string; unitPrice: string };

const fmtQty = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 6 });

function BappForm({
  job,
  prep,
  today,
  username,
  pending,
  onSubmit,
}: {
  job: JobInfo;
  prep: BappPrep;
  today: string;
  username: string;
  pending: boolean;
  onSubmit: (fd: FormData) => void;
}) {
  const minDate = [job.jobDate, prep.spkDate, prep.latestMrDate].filter((d): d is string => Boolean(d)).sort().at(-1) ?? job.jobDate;
  const [completedDate, setCompletedDate] = useState(today);
  const [workDone, setWorkDone] = useState(prep.workTitle);
  const [workerName, setWorkerName] = useState(prep.workerName);
  const [lines, setLines] = useState<BappLine[]>(() =>
    prep.suggestedLines.length > 0
      ? prep.suggestedLines.map((l) => ({
          key: lineKey++,
          scope: l.scope,
          quantity: fmtQty(l.quantity),
          unit: l.unit,
          unitPrice: l.unitPrice !== null ? fmtQty(l.unitPrice) : "",
        }))
      : [{ key: lineKey++, scope: "", quantity: "", unit: "", unitPrice: "" }],
  );
  const [pph23, setPph23] = useState(bappDefaultPph23({ hasSpk: prep.hasSpk }));
  const s = prep.signers;
  const [signers, setSigners] = useState({
    makerName: s.maker_name ?? username,
    makerTitle: s.maker_title ?? "Admin Engineering",
    checkerName: s.checker_name ?? "",
    checkerTitle: s.checker_title ?? "Chief Engineering",
    managerName: s.manager_name ?? "",
    managerTitle: s.manager_title ?? (prep.departmentLabel && prep.departmentLabel !== "Other" ? `${prep.departmentLabel} Manager` : "Manager"),
  });
  const [before, setBefore] = useState<File | null>(null);
  const [after, setAfter] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const update = (key: number, patch: Partial<BappLine>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setSigner = (k: keyof typeof signers) => (e: React.ChangeEvent<HTMLInputElement>) => setSigners((x) => ({ ...x, [k]: e.target.value }));

  const moneyLines = prep.hasSpk
    ? prep.spkLines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice }))
    : lines.flatMap((l) => {
        const q = parseLocalNumber(l.quantity);
        const p = parseLocalNumber(l.unitPrice);
        return q !== null && p !== null ? [{ quantity: q, unitPrice: p }] : [];
      });
  const pay = bappPayment(moneyLines, pph23);

  async function submit() {
    if (!completedDate) return setError("Isi tanggal selesai.");
    if (completedDate > today) return setError("Tanggal selesai tidak boleh melebihi hari ini.");
    if (completedDate < job.jobDate) return setError("Tanggal selesai tidak boleh sebelum tanggal WO atau RAB-nya.");
    if (prep.spkDate && completedDate < prep.spkDate) return setError("Tanggal selesai tidak boleh sebelum tanggal SPK.");
    if (prep.latestMrDate && completedDate < prep.latestMrDate) return setError("Tanggal selesai tidak boleh sebelum tanggal MR.");
    if (workDone.trim().length < 3) return setError("Tulis nama pekerjaan yang sudah diselesaikan.");
    if (!workerName.trim()) return setError("Isi siapa yang mengerjakan.");
    const out: Record<string, unknown>[] = [];
    let submittedTotal = 0;
    if (prep.hasSpk) {
      submittedTotal = prep.spkLines.reduce((s, l) => s + lineTotal({ quantity: l.quantity, unitPrice: l.unitPrice }), 0);
    } else {
      for (const [i, l] of lines.entries()) {
        if (!l.scope.trim() && !l.quantity.trim() && !l.unit.trim() && !l.unitPrice.trim()) continue;
        const quantity = parseLocalNumber(l.quantity);
        const unitPrice = parseLocalNumber(l.unitPrice);
        if (!l.scope.trim() || !l.unit.trim() || quantity === null || quantity <= 0 || unitPrice === null || unitPrice < 0) {
          return setError(`Rincian baris ${i + 1}: isi nama barang/pekerjaan, jumlah, satuan, dan harga.`);
        }
        if (l.scope.trim().length > BAPP_SCOPE_MAX_LEN) {
          return setError(`Rincian baris ${i + 1}: nama barang/pekerjaan maksimal ${BAPP_SCOPE_MAX_LEN} karakter.`);
        }
        if (l.unit.trim().length > BAPP_UNIT_MAX_LEN) {
          return setError(`Rincian baris ${i + 1}: satuan maksimal ${BAPP_UNIT_MAX_LEN} karakter.`);
        }
        submittedTotal += lineTotal({ quantity, unitPrice });
        out.push({ scope: l.scope, quantity, unit: l.unit, unitPrice });
      }
      if (out.length > BAPP_MAX_LINES) {
        return setError(`Maksimal ${BAPP_MAX_LINES} baris rincian biaya per BAPP.`);
      }
    }
    const effectivePph23 = submittedTotal > 0 && pph23;
    setError(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("jobId", job.id);
      fd.set("version", String(job.version));
      fd.set("completedDate", completedDate);
      fd.set("workDone", workDone);
      fd.set("workerName", workerName);
      fd.set("pph23", String(effectivePph23));
      for (const [k, v] of Object.entries(signers)) fd.set(k, v);
      if (!prep.hasSpk) fd.set("lines", JSON.stringify(out));
      if (before) fd.set("photoBefore", await compressImage(before));
      if (after) fd.set("photoAfter", await compressImage(after));
      onSubmit(fd);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const signerPair = (nameKey: keyof typeof signers, titleKey: keyof typeof signers, label: string) => (
    <fieldset className="rounded-xl border border-cream-200 bg-white p-2.5">
      <legend className={cn(FIELD_LABEL, "px-1")}>{label}</legend>
      <div className="grid grid-cols-2 gap-2">
        <input aria-label={`${label}: nama`} value={signers[nameKey]} onChange={setSigner(nameKey)} maxLength={120} placeholder="Nama" className={cn(INPUT, "min-h-10 text-sm")} />
        <input aria-label={`${label}: jabatan`} value={signers[titleKey]} onChange={setSigner(titleKey)} maxLength={80} placeholder="Jabatan" className={cn(INPUT, "min-h-10 text-sm")} />
      </div>
    </fieldset>
  );

  return (
    <div className="mt-3 space-y-3">
      <label className="block">
        <span className={FIELD_LABEL}>Tanggal selesai</span>
        <input type="date" value={completedDate} min={minDate} max={today} onChange={(e) => setCompletedDate(e.target.value)} className={cn(INPUT, "mt-1")} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Pekerjaan yang selesai</span>
        <textarea value={workDone} onChange={(e) => setWorkDone(e.target.value)} rows={2} maxLength={2000} className={cn(TEXTAREA, "mt-1")} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Dikerjakan oleh</span>
        <input value={workerName} onChange={(e) => setWorkerName(e.target.value)} maxLength={120} className={cn(INPUT, "mt-1")} />
      </label>

      <div className="space-y-2">
        <p className={FIELD_LABEL}>Rincian biaya</p>
        {prep.hasSpk ? (
          <div className="rounded-xl border border-cream-200 bg-white p-3">
            <p className="text-sm text-navy-600">Diambil dari SPK {prep.spkNumber}, tidak perlu diketik ulang.</p>
            <ul className="mt-2 divide-y divide-cream-200 text-sm">
              {prep.spkLines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 py-1.5">
                  <span className="min-w-0 text-navy-800">
                    {l.scope} <span className="text-navy-500">· {fmtQty(l.quantity)} {l.unit}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-navy-900">{formatRp(lineTotal({ quantity: l.quantity, unitPrice: l.unitPrice }))}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            {prep.suggestedLines.length > 0 && <p className="text-sm text-navy-600">Barang dari MR dan gudang sudah masuk. Isi harganya.</p>}
            {lines.map((l, i) => (
              <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
                <div className="flex items-center gap-2">
                  <input aria-label={`Rincian baris ${i + 1}`} value={l.scope} onChange={(e) => update(l.key, { scope: e.target.value })} maxLength={200} placeholder="Barang atau pekerjaan, contoh: Semen" className={cn(INPUT, "min-h-10 text-sm")} />
                  <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700">
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <input aria-label={`Jumlah baris ${i + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} placeholder="Jumlah" className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")} />
                  <input aria-label={`Satuan baris ${i + 1}`} value={l.unit} onChange={(e) => update(l.key, { unit: e.target.value })} maxLength={30} placeholder="Zak" className={cn(INPUT, "min-h-10 text-sm")} />
                  <input aria-label={`Harga satuan baris ${i + 1}`} inputMode="numeric" value={l.unitPrice} onChange={(e) => update(l.key, { unitPrice: e.target.value })} placeholder="Harga" className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")} />
                </div>
              </div>
            ))}
            <button type="button" onClick={() => setLines((all) => [...all, { key: lineKey++, scope: "", quantity: "", unit: "", unitPrice: "" }])} className={cn(BTN_LIGHT, "w-full")}>
              <Plus className="h-4 w-4" aria-hidden />
              Tambah baris
            </button>
            <p className="text-xs text-navy-500">Boleh dikosongkan bila pekerjaan ini tanpa biaya.</p>
          </>
        )}
      </div>

      {pay.total > 0 ? (
        <div className="rounded-xl bg-cream-100 p-3">
          <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-semibold text-navy-900">
            <input type="checkbox" checked={pph23} onChange={(e) => setPph23(e.target.checked)} className="h-5 w-5 accent-navy-800" />
            Potong PPh 23 (2%)
          </label>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-navy-600">Total</dt>
              <dd className="tabular-nums text-navy-900">{formatRp(pay.total)}</dd>
            </div>
            {pph23 && (
              <div className="flex justify-between">
                <dt className="text-navy-600">PPh 23 (2%)</dt>
                <dd className="tabular-nums text-navy-900">- {formatRp(pay.pph23)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-cream-300 pt-1 font-bold">
              <dt className="text-navy-900">Dibayar</dt>
              <dd className="tabular-nums text-navy-900">{formatRp(pay.net)}</dd>
            </div>
          </dl>
          <p className="mt-1 text-xs italic text-navy-600">{terbilang(pay.net)}</p>
        </div>
      ) : (
        <p className="rounded-xl bg-cream-100 px-3 py-2.5 text-sm text-navy-600">Tanpa biaya (Rp 0).</p>
      )}

      <div className="space-y-2">
        <p className={FIELD_LABEL}>Tanda tangan</p>
        {signerPair("makerName", "makerTitle", "Dibuat oleh")}
        {signerPair("checkerName", "checkerTitle", "Mengetahui")}
        {signerPair("managerName", "managerTitle", "Manager departemen")}
      </div>

      <div className="grid gap-2">
        <span className={FIELD_LABEL}>
          Foto dokumentasi <span className="font-normal text-navy-400">(boleh kosong)</span>
        </span>
        <PhotoPicker label="Foto sebelum dikerjakan" file={before} onChange={setBefore} />
        <PhotoPicker label="Foto sesudah selesai" file={after} onChange={setAfter} />
      </div>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <button type="button" disabled={pending || busy} onClick={submit} className={cn(BTN_DARK, "w-full")}>
        {pending || busy ? "Menyimpan..." : "Simpan BAPP, pekerjaan selesai"}
      </button>
    </div>
  );
}

export function MrRowActions({ mrId, jobId, status, number }: { mrId: string; jobId: string; status: MrStatus; number: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<EngActionResult | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (status === "barang_datang") return null;

  if (status === "acc") {
    return (
      <div className="w-full sm:w-auto">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const res = await markEngMrArrived(mrId, jobId);
              setResult(res);
              if (res.ok) router.refresh();
            })
          }
          className={BTN_DARK}
        >
          {pending ? "Menyimpan..." : "Barang sudah datang"}
        </button>
        <Feedback result={result} />
      </div>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={BTN_DARK}>
        Sudah di-ACC GM dan direksi
      </button>
    );
  }

  return (
    <div className="mt-2 w-full space-y-2 rounded-xl bg-cream-100 p-3">
      <p className="text-sm text-navy-700">Foto lembar MR {number} yang sudah ditandatangani GM dan direksi.</p>
      <PhotoPicker label="Pilih atau ambil foto" file={photo} onChange={setPhoto} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!photo || pending || busy}
          onClick={async () => {
            if (!photo) return;
            setBusy(true);
            try {
              const fd = new FormData();
              fd.set("mrId", mrId);
              fd.set("jobId", jobId);
              fd.set("photo", await compressImage(photo));
              startTransition(async () => {
                const res = await approveEngMr(fd);
                setResult(res);
                if (res.ok) {
                  setOpen(false);
                  router.refresh();
                }
              });
            } catch (e) {
              setResult({ ok: false, error: (e as Error).message });
            } finally {
              setBusy(false);
            }
          }}
          className={BTN_DARK}
        >
          {pending || busy ? "Menyimpan..." : "Simpan ACC"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={BTN_LIGHT}>
          Batal
        </button>
      </div>
      <Feedback result={result} />
    </div>
  );
}
