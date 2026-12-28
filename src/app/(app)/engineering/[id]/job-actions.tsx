"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AlertCircle, Camera, CheckCircle2, Plus, Printer, Trash2, X } from "lucide-react";
import { DateInputID } from "@/components/ui/date-input-id";
import {
  approveEngMr,
  createEngBapp,
  createEngMr,
  createEngSpk,
  markEngMrArrived,
  receiveEngJob,
  startEngWork,
  startEngWorkWithoutMaterial,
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
  defaultBappManagerTitle,
  lineTotal,
  MR_DESC_MAX_LEN,
  MR_MAX_LINES,
  MR_STATUS_LABEL,
  MR_UNIT_MAX_LEN,
  NO_MATERIAL_REASON_MAX_LEN,
  NO_MATERIAL_REASON_MIN_LEN,
  normalizeNoMaterialReason,
  parseLocalNumber,
  SPK_MAX_LINES,
  SPK_SCOPE_MAX_LEN,
  SPK_UNIT_MAX_LEN,
  STOCK_MAX_ENTRIES,
  terbilang,
  type BappMaterialLine,
  type BappMoneyLine,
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

/** MR yang belum selesai; tombolnya tampil di Tindakan Engineering supaya langkah berikutnya ada di satu tempat. */
export type OpenMr = { id: string; number: string; status: MrStatus };

/** Bahan formulir MR awal dari baris material RAB (maksimal 50 baris per MR). */
export type MrPrep = MrSuggestedPrep;

/** Bahan formulir BAPP yang disiapkan server: rincian SPK, barang dari MR dan gudang, dan penanda tangan terakhir. */
export type BappPrep = {
  hasSpk: boolean;
  spkNumbers: string[];
  spkDate: string | null;
  latestMrDate: string | null;
  workTitle: string;
  workerName: string;
  spkLines: { scope: string; quantity: number; unit: string; unitPrice: number }[];
  /** Tanpa SPK: rincian awal yang masih bisa diubah. */
  suggestedLines: { scope: string; quantity: number; unit: string; unitPrice: number | null }[];
  /** Dengan SPK: barang dari hotel (gudang dan MR); hanya harga satuannya yang diisi. */
  materialLines: BappMaterialLine[];
  signers: EngBappSigners;
  departmentLabel: string | null;
};
/** Pilihan sampingan berbentuk tautan teks, tetap dengan area sentuh 44px dan cincin fokus. */
const TEXT_ACTION =
  "inline-flex min-h-11 items-center rounded-md px-1 text-sm font-semibold text-navy-700 underline underline-offset-4 hover:text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 disabled:cursor-not-allowed disabled:opacity-60";

const PRINT_LINK =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

/** Tombol hapus baris: 44px supaya mudah disentuh di ponsel. */
const ROW_DELETE =
  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-navy-500 hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

type Panel = "use_stock" | "create_mr" | "create_spk" | "create_bapp" | "no_material" | null;

// Singkatan dijelaskan di judul formulir, tempat staf pertama kali bertemu dokumennya.
const PANEL_TITLE: Record<Exclude<Panel, null>, string> = {
  use_stock: "Pakai stok gudang Engineering",
  create_mr: "Buat MR (permintaan pembelian barang)",
  create_spk: "Buat SPK (surat perintah kerja vendor)",
  create_bapp: "Buat BAPP (berita acara selesai pekerjaan)",
  no_material: "Tidak perlu barang: langsung dikerjakan",
};

const ACRONYMS = [
  { word: "MR", text: "MR (permintaan pembelian barang)" },
  { word: "SPK", text: "SPK (surat perintah kerja vendor)" },
  { word: "BAPP", text: "BAPP (berita acara selesai pekerjaan)" },
] as const;

/** Keterangan singkatan yang muncul pada tombol di layar ini saja. */
function AcronymNote({ words }: { words: readonly string[] }) {
  const shown = ACRONYMS.filter((a) => words.includes(a.word));
  if (shown.length === 0) return null;
  return <p className="text-xs text-navy-500">{shown.map((a) => a.text).join(" · ")}</p>;
}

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

/** Pengganti bagian tindakan setelah BAPP tersimpan: penanda selesai dan jalan pintas cetak BAPP. */
export function FinishedStrip({ jobId }: { jobId: string }) {
  return (
    <div data-job-finished className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
      <p className="flex items-center gap-2 text-base font-bold text-emerald-900">
        <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
        Pekerjaan selesai
      </p>
      <Link href={`/cetak/engineering/bapp/${jobId}`} target="_blank" className={PRINT_LINK}>
        <Printer className="h-4 w-4" aria-hidden />
        Cetak BAPP
      </Link>
    </div>
  );
}

export function JobActions({
  job,
  actions,
  stockItems,
  stockMonthMode,
  stockPendingAutoOpen,
  stockSourcePeriodMonth,
  today,
  username,
  mrPrep,
  bappPrep,
  openMrs = [],
}: {
  job: JobInfo;
  actions: JobAction[];
  stockItems: EngStockItem[];
  stockMonthMode: "web" | "sheet" | null;
  stockPendingAutoOpen?: boolean;
  stockSourcePeriodMonth?: string | null;
  today: string;
  username: string;
  mrPrep?: MrPrep | null;
  bappPrep: BappPrep | null;
  openMrs?: OpenMr[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<EngActionResult | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Fokus pindah ke judul formulir agar pembaca layar dan papan ketik langsung berada di formulir yang terbuka.
  useEffect(() => {
    if (panel) headingRef.current?.focus();
  }, [panel]);

  const switchPanel = (next: Panel) => {
    setResult(null);
    setDirty(false);
    setConfirmDiscard(false);
    setPanel(next);
  };

  const cancelPanel = () => {
    if (dirty) setConfirmDiscard(true);
    else switchPanel(null);
  };

  // Pesan berhasil disimpan di komponen ini, jadi tetap tampil walau tahap berubah setelah router.refresh().
  const run = (fn: () => Promise<EngActionResult>) =>
    startTransition(async () => {
      const res = await fn();
      setResult(res);
      if (res.ok) {
        setPanel(null);
        setDirty(false);
        setConfirmDiscard(false);
        router.refresh();
      }
    });

  const waitingHint =
    job.status === "menunggu_acc_mr"
      ? "Cetak MR, mintakan tanda tangan GM dan direksi, lalu tekan \"Sudah di-ACC GM dan direksi\" di bawah ini."
      : job.status === "menunggu_barang"
        ? "Saat barang datang, tekan \"Barang sudah datang\" di bawah ini. Pekerjaan langsung masuk tahap Sedang dikerjakan."
        : null;

  const mrBlock =
    !panel && openMrs.length > 0 ? (
      <div className="mt-4 space-y-2.5" data-open-mrs>
        {waitingHint && <p className="rounded-xl bg-cream-100 px-3 py-2.5 text-sm text-navy-700">{waitingHint}</p>}
        {openMrs.map((mr) => (
          <div key={mr.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cream-200 bg-white p-3">
            <p className="text-sm text-navy-700">
              <span className="font-bold text-navy-900">MR {mr.number}</span> · {MR_STATUS_LABEL[mr.status]}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {mr.status === "menunggu_acc" && (
                <Link href={`/cetak/engineering/mr/${job.id}?mr=${mr.id}`} target="_blank" className={PRINT_LINK}>
                  <Printer className="h-4 w-4" aria-hidden />
                  Cetak MR
                </Link>
              )}
              <MrRowActions mrId={mr.id} jobId={job.id} status={mr.status} number={mr.number} onResult={setResult} />
            </div>
          </div>
        ))}
      </div>
    ) : null;

  let body: React.ReactNode;
  if (job.status === "selesai") {
    body = <FinishedStrip jobId={job.id} />;
  } else if (panel) {
    body = (
      <div className={cn("mt-4", panel === "use_stock" ? undefined : "max-w-3xl")} onInput={() => setDirty(true)}>
        <div className="flex items-center justify-between gap-2">
          <h3 ref={headingRef} tabIndex={-1} className="text-base font-bold text-navy-900 outline-none">
            {PANEL_TITLE[panel]}
          </h3>
          <button
            type="button"
            onClick={cancelPanel}
            className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-navy-600 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
          >
            Batal
          </button>
        </div>
        {confirmDiscard && (
          <div role="alertdialog" aria-label="Buang isian?" className="mt-3 rounded-xl bg-amber-50 p-3">
            <p className="text-sm font-semibold text-amber-950">Buang isian? Yang sudah diketik tidak disimpan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => switchPanel(null)} className={BTN_DARK}>
                Ya, buang
              </button>
              <button type="button" onClick={() => setConfirmDiscard(false)} className={BTN_LIGHT}>
                Lanjut mengisi
              </button>
            </div>
          </div>
        )}
        {panel === "use_stock" && (
          <UseStockForm
            items={stockItems}
            monthMode={stockMonthMode}
            pendingAutoOpen={stockPendingAutoOpen}
            sourcePeriodMonth={stockSourcePeriodMonth}
            pending={pending}
            onSubmit={(entries) => run(() => consumeEngStock(job.id, job.version, entries))}
          />
        )}
        {panel === "create_mr" && (
          <MrForm job={job} prep={mrPrep ?? null} today={today} username={username} pending={pending} onSubmit={(p) => run(() => createEngMr(job.id, job.version, p))} />
        )}
        {panel === "create_spk" && <SpkForm job={job} today={today} pending={pending} onSubmit={(p) => run(() => createEngSpk(job.id, job.version, p))} />}
        {panel === "create_bapp" && bappPrep && (
          <BappForm job={job} prep={bappPrep} today={today} username={username} pending={pending} onSubmit={(fd) => run(() => createEngBapp(fd))} />
        )}
        {panel === "no_material" && (
          <NoMaterialForm pending={pending} onSubmit={(reason) => run(() => startEngWorkWithoutMaterial(job.id, job.version, reason))} />
        )}
      </div>
    );
  } else if (actions.includes("receive")) {
    body = (
      <div className="mt-4">
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => receiveEngJob(job.id, job.version))}
          className={cn(BTN_DARK, "min-h-14 w-full px-10 text-base sm:w-auto sm:min-w-72")}
        >
          {pending ? "Menyimpan..." : "Terima WO"}
        </button>
      </div>
    );
  } else if (job.kind === "wo" && job.status === "diterima") {
    // WO yang baru diterima: pilih stok gudang atau MR (keduanya dikerjakan Engineering sendiri); vendor hanya lewat SPK.
    body = (
      <div className="mt-4 space-y-2">
        <div className="grid gap-3 sm:grid-cols-2">
          {actions.includes("use_stock") && (
            <button type="button" onClick={() => switchPanel("use_stock")} className={cn(BTN_DARK, "min-h-16 w-full text-base")}>
              Stok ada: pakai dari gudang
            </button>
          )}
          {actions.includes("create_mr") && (
            <button type="button" onClick={() => switchPanel("create_mr")} className={cn(BTN_LIGHT, "min-h-16 w-full text-base")}>
              Stok tidak ada: buat MR
            </button>
          )}
        </div>
        <div className="flex flex-col items-start">
          {actions.includes("no_material") && (
            <button type="button" onClick={() => switchPanel("no_material")} className={TEXT_ACTION}>
              Tidak perlu barang: langsung dikerjakan
            </button>
          )}
          {actions.includes("create_spk") && (
            <button type="button" onClick={() => switchPanel("create_spk")} className={TEXT_ACTION}>
              Diborongkan ke vendor (buat SPK)
            </button>
          )}
        </div>
        <AcronymNote words={[actions.includes("create_mr") && "MR", actions.includes("create_spk") && "SPK"].filter((w): w is string => Boolean(w))} />
      </div>
    );
  } else if (actions.length === 0) {
    body = openMrs.length > 0 ? null : <p className="mt-3 text-sm text-navy-600">{waitingHint ?? "Tidak ada langkah untuk tahap ini."}</p>;
  } else {
    body = (
      <div className="mt-4 space-y-3">
        {waitingHint && openMrs.length === 0 && <p className="rounded-xl bg-cream-100 px-3 py-2.5 text-sm text-navy-700">{waitingHint}</p>}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
          {actions.includes("use_stock") && (
            <button type="button" onClick={() => switchPanel("use_stock")} className={BTN_DARK}>
              Stok ada: pakai dari gudang
            </button>
          )}
          {actions.includes("create_mr") && (
            <button type="button" onClick={() => switchPanel("create_mr")} className={job.kind === "rab" ? BTN_DARK : BTN_LIGHT}>
              Buat MR
            </button>
          )}
          {actions.includes("create_spk") && (
            <button type="button" onClick={() => switchPanel("create_spk")} className={BTN_LIGHT}>
              {job.kind === "rab" && job.hasSpk ? "Tambah SPK (vendor)" : "Buat SPK (vendor)"}
            </button>
          )}
          {actions.includes("create_bapp") && (
            <button type="button" onClick={() => switchPanel("create_bapp")} className={BTN_DARK}>
              Selesai: buat BAPP
            </button>
          )}
        </div>
        {actions.includes("switch_self") && (
          <button type="button" disabled={pending} onClick={() => run(() => startEngWork(job.id, job.version, "sendiri"))} className={TEXT_ACTION}>
            Batal pakai vendor: kerjakan sendiri
          </button>
        )}
        {actions.includes("no_material") && (
          <button type="button" onClick={() => switchPanel("no_material")} className={TEXT_ACTION}>
            Tidak perlu barang: catat alasannya
          </button>
        )}
        <AcronymNote
          words={[actions.includes("create_mr") && "MR", actions.includes("create_spk") && "SPK", actions.includes("create_bapp") && "BAPP"].filter((w): w is string => Boolean(w))}
        />
      </div>
    );
  }

  return (
    <>
      {mrBlock}
      {body}
      <Feedback result={result} />
    </>
  );
}

/** Alasan wajib saat WO dikerjakan tanpa barang; aturan yang sama dicek lagi di server. */
export function noMaterialReasonError(text: string): string | null {
  const parsed = normalizeNoMaterialReason(text);
  if (parsed.ok) return null;
  return parsed.code === "REASON_TOO_LONG"
    ? `Alasan maksimal ${NO_MATERIAL_REASON_MAX_LEN} huruf.`
    : `Tulis alasannya, minimal ${NO_MATERIAL_REASON_MIN_LEN} huruf. Contoh: cukup dikencangkan, tidak ada barang yang diganti.`;
}

export function NoMaterialForm({ pending, onSubmit }: { pending: boolean; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  function submit() {
    const err = noMaterialReasonError(reason);
    if (err) return setError(err);
    setError(null);
    onSubmit(reason.trim());
  }
  return (
    <div className="mt-3 space-y-3">
      <label className="block">
        <span className={FIELD_LABEL}>Kenapa tidak perlu barang?</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          required
          minLength={NO_MATERIAL_REASON_MIN_LEN}
          maxLength={NO_MATERIAL_REASON_MAX_LEN}
          placeholder="Contoh: cukup dibersihkan dan dikencangkan, tidak ada barang yang diganti."
          className={cn(TEXTAREA, "mt-1")}
        />
      </label>
      <p className="text-right text-xs tabular-nums text-navy-500">
        {reason.trim().length}/{NO_MATERIAL_REASON_MAX_LEN}
      </p>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <button type="button" disabled={pending} onClick={submit} className={cn(BTN_DARK, "w-full")}>
        {pending ? "Menyimpan..." : "Simpan, langsung dikerjakan"}
      </button>
    </div>
  );
}

const STOCK_PAGE_SIZE = 50;

/** Ubah isian jumlah (lintas halaman dan pencarian) menjadi daftar pemakaian, atau pesan galat untuk pemakai. */
export function collectStockEntries(
  items: EngStockItem[],
  picked: Record<string, string>,
): { ok: true; entries: { itemCode: string; qty: number }[] } | { ok: false; error: string } {
  const entries: { itemCode: string; qty: number }[] = [];
  for (const [code, text] of Object.entries(picked)) {
    if (!text.trim()) continue;
    const qty = parseLocalNumber(text);
    const item = items.find((i) => i.item_code === code);
    if (qty === null || qty <= 0) return { ok: false, error: `Jumlah ${item?.item_name ?? code} harus angka lebih dari 0.` };
    if (item && qty > item.stock_akhir) return { ok: false, error: `Stok ${item.item_name} tinggal ${item.stock_akhir.toLocaleString("id-ID")}.` };
    entries.push({ itemCode: code, qty });
  }
  if (entries.length === 0) return { ok: false, error: "Isi jumlah minimal satu barang." };
  if (entries.length > STOCK_MAX_ENTRIES) return { ok: false, error: `Maksimal ${STOCK_MAX_ENTRIES} barang per sekali simpan.` };
  return { ok: true, entries };
}

/** Semua barang yang sudah diisi jumlahnya, dari halaman mana pun, supaya bisa dicek sebelum stok dikurangi. */
export function PickedStockSummary({
  items,
  picked,
  onRemove,
}: {
  items: EngStockItem[];
  picked: Record<string, string>;
  onRemove: (code: string) => void;
}) {
  const rows = Object.entries(picked)
    .filter(([, text]) => text.trim())
    .map(([code, text]) => {
      const item = items.find((i) => i.item_code === code);
      return { code, name: item?.item_name ?? code, qty: text.trim(), unit: item?.unit ?? "" };
    });
  if (rows.length === 0) return null;
  return (
    <div data-picked-summary className="z-20 max-h-56 overflow-y-auto rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
      <p className="text-sm font-bold text-navy-900">Dipilih ({rows.length} barang)</p>
      <ul className="mt-1.5 divide-y divide-emerald-100">
        {rows.map((r) => (
          <li key={r.code} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 text-navy-800">{r.name}</span>
            <span className="flex shrink-0 items-center gap-1">
              <span className="font-semibold tabular-nums text-navy-900">
                {r.qty} {r.unit}
              </span>
              <button type="button" aria-label={`Hapus ${r.name} dari pilihan`} onClick={() => onRemove(r.code)} className={ROW_DELETE}>
                <X className="h-4 w-4" aria-hidden />
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Langkah konfirmasi sebelum stok gudang benar-benar dikurangi. */
export function StockUseConfirm({ count, pending, onConfirm, onBack }: { count: number; pending: boolean; onConfirm: () => void; onBack: () => void }) {
  return (
    <div role="alertdialog" aria-label="Konfirmasi pakai stok" data-stock-confirm className="rounded-xl border border-amber-200 bg-amber-50 p-3">
      <p className="text-base font-semibold text-amber-950">Kurangi stok gudang Engineering untuk {count} barang ini?</p>
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        <button type="button" disabled={pending} onClick={onConfirm} className={cn(BTN_DARK, "w-full")}>
          {pending ? "Menyimpan..." : "Ya, kurangi stok"}
        </button>
        <button type="button" disabled={pending} onClick={onBack} className={cn(BTN_LIGHT, "w-full")}>
          Kembali
        </button>
      </div>
    </div>
  );
}

const QTY_INPUT =
  "min-h-11 w-24 rounded-lg border border-cream-300 px-2 text-right text-base tabular-nums outline-none focus:border-navy-700 focus:ring-2 focus:ring-navy-100";

const STOCK_MONTH_LABELS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

function formatCarryOverMonthLabel(periodMonth: string | null | undefined): string | null {
  if (!periodMonth || !/^\d{4}-\d{2}-01$/.test(periodMonth)) return null;
  const m = Number(periodMonth.slice(5, 7));
  if (!Number.isInteger(m) || m < 1 || m > 12) return null;
  return `${STOCK_MONTH_LABELS_ID[m - 1]} ${periodMonth.slice(0, 4)}`;
}

export function UseStockForm({
  items,
  monthMode,
  pendingAutoOpen,
  sourcePeriodMonth,
  pending,
  onSubmit,
}: {
  items: EngStockItem[];
  monthMode: "web" | "sheet" | null;
  pendingAutoOpen?: boolean;
  sourcePeriodMonth?: string | null;
  pending: boolean;
  onSubmit: (e: { itemCode: string; qty: number }[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ itemCode: string; qty: number }[] | null>(null);
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => i.item_name.toLowerCase().includes(q) || i.item_code.toLowerCase().includes(q)) : items;
  }, [items, query]);
  // 50 barang per halaman (pemilik, 11 Des 2026); jumlah yang sudah diisi tetap tersimpan saat pindah halaman.
  const pageCount = Math.max(1, Math.ceil(matched.length / STOCK_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * STOCK_PAGE_SIZE;
  const pageItems = matched.slice(pageStart, pageStart + STOCK_PAGE_SIZE);
  const isPendingAutoOpen = pendingAutoOpen ?? (monthMode === null && items.length > 0);
  const sourceMonthLabel = formatCarryOverMonthLabel(sourcePeriodMonth);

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
        {monthMode === "web" || pendingAutoOpen
          ? "Belum ada barang dengan stok di gudang Engineering bulan ini. Buat MR untuk barangnya."
          : "Stok Engineering bulan ini belum dibuka di Daily Inventory. Buka tab Engineering di Daily Inventory dulu agar stok bulan lalu terbawa."}
      </p>
    );
  }

  const setQty = (code: string, text: string) => {
    setConfirming(null);
    setPicked((p) => ({ ...p, [code]: text }));
  };

  function review() {
    const res = collectStockEntries(items, picked);
    if (!res.ok) return setError(res.error);
    setError(null);
    setConfirming(res.entries);
  }

  const chosen = Object.values(picked).filter((v) => v.trim()).length;
  const qtyInput = (i: EngStockItem) => (
    <input
      inputMode="decimal"
      aria-label={`Jumlah ${i.item_name}`}
      placeholder="0"
      value={picked[i.item_code] ?? ""}
      onChange={(e) => setQty(i.item_code, e.target.value)}
      className={QTY_INPUT}
    />
  );
  return (
    <div className="mt-3 space-y-3">
      {isPendingAutoOpen && (
        <p data-pending-auto-open className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-950">
          Stok bulan ini belum dibuka di Daily Inventory. Daftar di bawah memakai saldo akhir{" "}
          {sourceMonthLabel ?? "bulan sebelumnya"}, dan bulan baru akan otomatis dibuka saat pemakaian disimpan.
        </p>
      )}
      <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} placeholder="Cari nama barang" aria-label="Cari barang gudang Engineering" className={INPUT} />
      {/* Ponsel: kartu per barang supaya tidak perlu geser ke samping. */}
      <ul data-stock-cards className="space-y-2 sm:hidden">
        {pageItems.map((i) => {
          const filled = Boolean(picked[i.item_code]?.trim());
          return (
            <li key={i.item_code} className={cn("flex items-center justify-between gap-3 rounded-xl border border-cream-200 bg-white p-3", filled && "border-emerald-300 bg-emerald-50")}>
              <div className="min-w-0">
                <p className="font-semibold text-navy-900">{i.item_name}</p>
                <p className="text-xs tabular-nums text-navy-500">Article No {i.item_code}</p>
                <p className="text-sm text-navy-700">
                  Stok <span className="font-bold tabular-nums text-navy-900">{i.stock_akhir.toLocaleString("id-ID")}</span> {i.unit ?? ""}
                </p>
              </div>
              {qtyInput(i)}
            </li>
          );
        })}
        {matched.length === 0 && <li className="rounded-xl bg-cream-100 px-3 py-4 text-center text-sm text-navy-500">Tidak ada barang yang cocok dengan pencarian.</li>}
      </ul>
      {/* Layar lebar: tabel seperti Daily Inventory agar mudah dipilih (pemilik, 11 Des 2026). */}
      <div data-stock-table className="hidden overflow-x-auto rounded-xl border border-cream-200 bg-white sm:block">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="bg-cream-100 text-xs font-bold uppercase text-navy-600">
            <tr>
              <th scope="col" className="w-12 px-3 py-2.5 text-center">No</th>
              <th scope="col" className="px-3 py-2.5">Article No</th>
              <th scope="col" className="px-3 py-2.5">Nama barang</th>
              <th scope="col" className="px-3 py-2.5">Satuan</th>
              <th scope="col" className="px-3 py-2.5 text-right">Stok</th>
              <th scope="col" className="w-32 px-3 py-2.5 text-right">Dipakai</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {pageItems.map((i, idx) => {
              const filled = Boolean(picked[i.item_code]?.trim());
              return (
                <tr key={i.item_code} className={filled ? "bg-emerald-50" : undefined}>
                  <td className="px-3 py-2 text-center tabular-nums text-navy-500">{pageStart + idx + 1}</td>
                  <td className="px-3 py-2 font-semibold tabular-nums text-navy-700">{i.item_code}</td>
                  <td className="px-3 py-2 font-semibold text-navy-900">{i.item_name}</td>
                  <td className="px-3 py-2 text-navy-700">{i.unit ?? "-"}</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-navy-800">{i.stock_akhir.toLocaleString("id-ID")}</td>
                  <td className="px-3 py-1.5 text-right">{qtyInput(i)}</td>
                </tr>
              );
            })}
            {matched.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-navy-500">
                  Tidak ada barang yang cocok dengan pencarian.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-navy-600">
          {matched.length === 0
            ? "0 barang"
            : `Barang ${pageStart + 1}–${pageStart + pageItems.length} dari ${matched.length}`}
          {matched.length !== items.length && ` (hasil cari dari ${items.length} barang)`}
        </p>
        {pageCount > 1 && (
          <nav aria-label="Halaman daftar barang" className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage(currentPage - 1)}
              disabled={currentPage === 0}
              className="min-h-11 rounded-xl border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-800 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              ‹ Sebelumnya
            </button>
            <span className="text-sm font-semibold tabular-nums text-navy-700">
              Halaman {currentPage + 1} dari {pageCount}
            </span>
            <button
              type="button"
              onClick={() => setPage(currentPage + 1)}
              disabled={currentPage >= pageCount - 1}
              className="min-h-11 rounded-xl border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-800 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Berikutnya ›
            </button>
          </nav>
        )}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <div className="sticky bottom-0 z-20 -mx-1 space-y-2 bg-white/95 px-1 py-2 backdrop-blur">
        <PickedStockSummary items={items} picked={picked} onRemove={(code) => setQty(code, "")} />
        {confirming ? (
          <StockUseConfirm count={confirming.length} pending={pending} onConfirm={() => onSubmit(confirming)} onBack={() => setConfirming(null)} />
        ) : (
          <button type="button" disabled={pending} onClick={review} className={cn(BTN_DARK, "w-full")}>
            {chosen > 0 ? `Pakai ${chosen} barang` : "Pakai barang"}
          </button>
        )}
      </div>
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>Tanggal</span>
          <DateInputID value={mrDate} min={job.jobDate} max={today} onChange={(next) => setMrDate(next)} wrapperClassName="mt-1 w-full" className={INPUT} aria-label="Tanggal MR" />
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
            Material dari {job.kind === "rab" ? "RAB" : "WO"} sudah masuk. Periksa jumlah lalu simpan.
            {prep.truncatedCount > 0 ? ` Sisa ${prep.truncatedCount} baris lainnya dapat dibuatkan MR berikutnya (batas ${MR_MAX_LINES} baris per MR).` : ""}
          </p>
        )}
        {lines.map((l, i) => (
          <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
            <div className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-center text-sm tabular-nums text-navy-500">{i + 1}</span>
              <input aria-label={`Nama barang baris ${i + 1}`} value={l.description} onChange={(e) => update(l.key, { description: e.target.value })} maxLength={300} placeholder="Nama barang dan keperluannya" className={cn(INPUT, "min-h-10 text-sm")} />
              {lines.length > 1 && (
                <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className={ROW_DELETE}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3 sm:pl-7">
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field("vendorPhone", "No. HP", { optional: true, maxLength: 40 })}
        <label className="block">
          <span className={FIELD_LABEL}>Tanggal SPK</span>
          <DateInputID
            value={f.spkDate}
            min={job.jobDate}
            max={today}
            onChange={(next) => setF((x) => ({ ...x, spkDate: next }))}
            wrapperClassName="mt-1 w-full"
            className={INPUT}
            aria-label="Tanggal SPK"
          />
        </label>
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
                <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className={ROW_DELETE}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field("workDays", "Waktu kerja (hari)", { inputMode: "numeric" })}
        {field("paymentDays", "Tempo bayar (hari)", { inputMode: "numeric" })}
      </div>
      {field("bankName", "Bank vendor", { optional: true, placeholder: "BRI", maxLength: 60 })}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field("bankAccount", "No. rekening", { optional: true, maxLength: 40 })}
        {field("bankHolder", "Atas nama", { optional: true, maxLength: 120 })}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
  const inputRef = useRef<HTMLInputElement>(null);
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);

  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  function clearFile() {
    onChange(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div className="rounded-xl border border-dashed border-cream-400 bg-white p-2">
      <div className="flex items-center gap-2">
        <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-navy-700 hover:bg-cream-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-300">
          <Camera className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{file ? file.name : label}</span>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => onChange(e.target.files?.[0] ?? null)}
          />
        </label>
        {file && (
          <button
            type="button"
            onClick={clearFile}
            aria-label={`Hapus ${label}`}
            className={ROW_DELETE}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>
      {previewUrl && (
        <div className="mt-2 overflow-hidden rounded-lg border border-cream-200 bg-cream-50">
          {/* eslint-disable-next-line @next/next/no-img-element -- pratinjau lokal blob URL sebelum unggah */}
          <img src={previewUrl} alt={`Pratinjau ${label.toLowerCase()}`} className="h-36 w-full object-cover" />
        </div>
      )}
    </div>
  );
}

type BappLine = { key: number; scope: string; quantity: string; unit: string; unitPrice: string };

/**
 * Isian FormData rincian BAPP. Tanpa SPK: `lines`, rincian yang diisi Engineering. Dengan SPK: `materialPrices`, hanya
 * harga satuan per barang hotel; uraian, jumlah, dan satuannya disusun database dari stok gudang dan MR (0119).
 */
export function bappLinesField(
  hasSpk: boolean,
  lines: Record<string, unknown>[],
  materialPrices: { key: string; unitPrice: number }[],
): { name: "lines" | "materialPrices"; value: string } {
  return hasSpk ? { name: "materialPrices", value: JSON.stringify(materialPrices) } : { name: "lines", value: JSON.stringify(lines) };
}

const fmtQty = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 6 });

function CostRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex justify-between gap-3", strong && "font-bold")}>
      <dt className={strong ? "text-navy-900" : "text-navy-600"}>{label}</dt>
      <dd className="tabular-nums text-navy-900">{value}</dd>
    </div>
  );
}

export function BappForm({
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
    prep.hasSpk
      ? []
      : prep.suggestedLines.length > 0
        ? prep.suggestedLines.map((l) => ({
            key: lineKey++,
            scope: l.scope,
            quantity: fmtQty(l.quantity),
            unit: l.unit,
            unitPrice: l.unitPrice !== null ? fmtQty(l.unitPrice) : "",
          }))
        : [{ key: lineKey++, scope: "", quantity: "", unit: "", unitPrice: "" }],
  );
  const [materialPrice, setMaterialPrice] = useState<Record<string, string>>(() =>
    Object.fromEntries(prep.materialLines.map((m) => [m.key, m.unitPrice !== null ? fmtQty(m.unitPrice) : ""])),
  );
  const [pph23, setPph23] = useState(bappDefaultPph23({ hasSpk: prep.hasSpk }));
  const s = prep.signers;
  const [signers, setSigners] = useState({
    makerName: s.maker_name ?? username,
    makerTitle: s.maker_title ?? "Admin Engineering",
    checkerName: s.checker_name ?? "",
    checkerTitle: s.checker_title ?? "Chief Engineering",
    managerName: s.manager_name ?? "",
    managerTitle: s.manager_title ?? defaultBappManagerTitle(prep.departmentLabel),
  });
  const [before, setBefore] = useState<File | null>(null);
  const [after, setAfter] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const update = (key: number, patch: Partial<BappLine>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setSigner = (k: keyof typeof signers) => (e: React.ChangeEvent<HTMLInputElement>) => setSigners((x) => ({ ...x, [k]: e.target.value }));

  // Dengan SPK: PPh 23 dan yang dibayarkan ke vendor hanya dari jasa SPK; barang hotel dihitung terpisah lalu masuk
  // total biaya pekerjaan. Tanpa SPK: semua rincian adalah biaya pekerjaan, seperti sebelumnya.
  const moneyLines: BappMoneyLine[] = prep.hasSpk
    ? [
        ...prep.spkLines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, source: "spk" as const })),
        ...prep.materialLines.flatMap((m) => {
          const p = parseLocalNumber(materialPrice[m.key] ?? "");
          return p !== null ? [{ quantity: m.quantity, unitPrice: p, source: "material" as const }] : [];
        }),
      ]
    : lines.flatMap((l) => {
        const q = parseLocalNumber(l.quantity);
        const p = parseLocalNumber(l.unitPrice);
        return q !== null && p !== null ? [{ quantity: q, unitPrice: p, source: "spk" as const }] : [];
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
    const prices: { key: string; unitPrice: number }[] = [];
    let workTotal = 0;
    if (prep.hasSpk) {
      workTotal = prep.spkLines.reduce((sum, l) => sum + lineTotal({ quantity: l.quantity, unitPrice: l.unitPrice }), 0);
      for (const [i, m] of prep.materialLines.entries()) {
        const unitPrice = parseLocalNumber(materialPrice[m.key] ?? "");
        if (unitPrice === null || unitPrice < 0) {
          // Nomor baris melanjutkan baris SPK, sama dengan urutan di lembar BAPP.
          return setError(`Baris ${prep.spkLines.length + i + 1} (${m.scope}): isi harga satuan, boleh 0.`);
        }
        prices.push({ key: m.key, unitPrice });
      }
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
        workTotal += lineTotal({ quantity, unitPrice });
        out.push({ scope: l.scope, quantity, unit: l.unit, unitPrice });
      }
      if (out.length > BAPP_MAX_LINES) {
        return setError(`Maksimal ${BAPP_MAX_LINES} baris rincian biaya per BAPP.`);
      }
    }
    const effectivePph23 = workTotal > 0 && pph23;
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
      const linesField = bappLinesField(prep.hasSpk, out, prices);
      fd.set(linesField.name, linesField.value);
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <input aria-label={`${label}: nama`} value={signers[nameKey]} onChange={setSigner(nameKey)} maxLength={120} placeholder="Nama" className={cn(INPUT, "min-h-10 text-sm")} />
        <input aria-label={`${label}: jabatan`} value={signers[titleKey]} onChange={setSigner(titleKey)} maxLength={80} placeholder="Jabatan" className={cn(INPUT, "min-h-10 text-sm")} />
      </div>
    </fieldset>
  );

  const pph23Toggle = (
    <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-semibold text-navy-900">
      <input type="checkbox" checked={pph23} onChange={(e) => setPph23(e.target.checked)} className="h-5 w-5 accent-navy-800" />
      {prep.hasSpk ? "Potong PPh 23 (2%) dari jasa vendor" : "Potong PPh 23 (2%)"}
    </label>
  );

  return (
    <div className="mt-3 space-y-3">
      <label className="block">
        <span className={FIELD_LABEL}>Tanggal selesai</span>
        <DateInputID value={completedDate} min={minDate} max={today} onChange={(next) => setCompletedDate(next)} wrapperClassName="mt-1 w-full" className={INPUT} aria-label="Tanggal selesai BAPP" />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Pekerjaan yang selesai</span>
        <textarea value={workDone} onChange={(e) => setWorkDone(e.target.value)} rows={2} maxLength={2000} className={cn(TEXTAREA, "mt-1")} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Dikerjakan oleh</span>
        <input value={workerName} onChange={(e) => setWorkerName(e.target.value)} maxLength={120} className={cn(INPUT, "mt-1")} />
      </label>

      {prep.hasSpk ? (
        <div className="space-y-2">
          <p className={FIELD_LABEL}>Jasa vendor (SPK)</p>
          <div className="rounded-xl border border-cream-200 bg-white p-3">
            <p className="text-sm text-navy-600">
              {prep.spkNumbers.length > 1
                ? `Diambil dari ${prep.spkNumbers.length} SPK (${prep.spkNumbers.join(", ")}), tidak perlu diketik ulang.`
                : `Diambil dari SPK ${prep.spkNumbers[0] ?? ""}, tidak perlu diketik ulang.`}
            </p>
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

          <div data-bapp-material-lines className="space-y-2">
            <p className={FIELD_LABEL}>Biaya barang dari hotel</p>
            {prep.materialLines.length > 0 ? (
              <>
                <p className="text-sm text-navy-600">
                  Barang dari gudang Engineering dan MR untuk pekerjaan ini. Isi harga satuannya. Biaya ini tidak dibayarkan ke vendor dan tidak dipotong PPh.
                </p>
                <ul className="space-y-2">
                  {prep.materialLines.map((m, i) => {
                    const p = parseLocalNumber(materialPrice[m.key] ?? "");
                    return (
                      <li key={m.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
                        <p className="text-sm text-navy-800">
                          {m.scope} <span className="text-navy-500">· {fmtQty(m.quantity)} {m.unit}</span>
                        </p>
                        <div className="mt-2 flex items-center gap-3">
                          <input
                            aria-label={`Harga satuan baris ${prep.spkLines.length + i + 1}: ${m.scope}`}
                            inputMode="numeric"
                            value={materialPrice[m.key] ?? ""}
                            onChange={(e) => setMaterialPrice((all) => ({ ...all, [m.key]: e.target.value }))}
                            placeholder="Harga satuan"
                            className={cn(INPUT, "min-h-10 text-right text-sm tabular-nums")}
                          />
                          <span className="w-28 shrink-0 text-right text-sm tabular-nums text-navy-900">
                            {p !== null ? formatRp(lineTotal({ quantity: m.quantity, unitPrice: p })) : "-"}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <p className="text-sm text-navy-600">Tidak ada barang dari gudang Engineering atau MR untuk pekerjaan ini.</p>
            )}
          </div>
        </div>
      ) : (
        <div data-bapp-editable-lines className="space-y-2">
          <p className={FIELD_LABEL}>Rincian biaya</p>
          {prep.suggestedLines.length > 0 && <p className="text-sm text-navy-600">Barang dari MR dan gudang sudah masuk. Isi harganya.</p>}
          {lines.map((l, i) => (
            <div key={l.key} className="rounded-xl border border-cream-200 bg-white p-2.5">
              <div className="flex items-center gap-2">
                <input aria-label={`Rincian baris ${i + 1}`} value={l.scope} onChange={(e) => update(l.key, { scope: e.target.value })} maxLength={200} placeholder="Barang atau pekerjaan, contoh: Semen" className={cn(INPUT, "min-h-10 text-sm")} />
                <button type="button" aria-label={`Hapus baris ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className={ROW_DELETE}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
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
        </div>
      )}

      {pay.jobTotal <= 0 ? (
        <p className="rounded-xl bg-cream-100 px-3 py-2.5 text-sm text-navy-600">Tanpa biaya (Rp 0).</p>
      ) : prep.hasSpk ? (
        <div className="rounded-xl bg-cream-100 p-3">
          {pay.total > 0 && (
            <>
              {pph23Toggle}
              <dl className="mt-2 space-y-1 text-sm">
                <CostRow label="Jasa vendor (SPK)" value={formatRp(pay.total)} />
                {pph23 && <CostRow label="PPh 23 (2%)" value={`- ${formatRp(pay.pph23)}`} />}
                <div className="border-t border-cream-300 pt-1">
                  <CostRow label="Dibayarkan ke vendor" value={formatRp(pay.net)} strong />
                </div>
              </dl>
              <p className="mt-1 text-xs italic text-navy-600">{terbilang(pay.net)}</p>
            </>
          )}
          <dl className={cn("space-y-1 text-sm", pay.total > 0 && "mt-3")}>
            {pay.total === 0 && <CostRow label="Jasa vendor (SPK)" value={formatRp(0)} />}
            <CostRow label="Biaya barang dari hotel (tidak dibayar ke vendor)" value={formatRp(pay.materialTotal)} />
            <div className="border-t border-cream-300 pt-1">
              <CostRow label="Total biaya pekerjaan" value={formatRp(pay.jobTotal)} strong />
            </div>
          </dl>
        </div>
      ) : (
        <div className="rounded-xl bg-cream-100 p-3">
          {pph23Toggle}
          <dl className="mt-2 space-y-1 text-sm">
            <CostRow label="Total biaya pekerjaan" value={formatRp(pay.total)} />
            {pph23 && <CostRow label="PPh 23 (2%)" value={`- ${formatRp(pay.pph23)}`} />}
            <div className="border-t border-cream-300 pt-1">
              <CostRow label="Dibayar" value={formatRp(pay.net)} strong />
            </div>
          </dl>
          <p className="mt-1 text-xs italic text-navy-600">{terbilang(pay.net)}</p>
        </div>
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

/**
 * Tombol MR (sudah di-ACC, barang datang). Bila onResult diberikan, pesannya ditampilkan induk: MR yang selesai
 * hilang dari daftar, jadi pesan di komponen ini ikut hilang sebelum sempat terbaca.
 */
export function MrRowActions({
  mrId,
  jobId,
  status,
  number,
  onResult,
}: {
  mrId: string;
  jobId: string;
  status: MrStatus;
  number: string;
  onResult?: (res: EngActionResult) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [ownResult, setOwnResult] = useState<EngActionResult | null>(null);
  const [open, setOpen] = useState(false);
  const setResult = (res: EngActionResult) => (onResult ? onResult(res) : setOwnResult(res));
  const result = onResult ? null : ownResult;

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
      <p className="text-sm text-navy-700">Pastikan lembar MR {number} sudah ditandatangani GM dan direksi di kertas.</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const res = await approveEngMr(mrId, jobId);
              setResult(res);
              if (res.ok) {
                setOpen(false);
                router.refresh();
              }
            })
          }
          className={BTN_DARK}
        >
          {pending ? "Menyimpan..." : "Ya, sudah di-ACC"}
        </button>
        <button type="button" disabled={pending} onClick={() => setOpen(false)} className={BTN_LIGHT}>
          Batal
        </button>
      </div>
      <Feedback result={result} />
    </div>
  );
}
