/**
 * Engineering (WO, RAB, MR, SPK, BAPP): tahap progres, batas waktu, dan pemeriksaan isian.
 * Keputusan pemilik 5 Des 2026 ada di docs/plans/specs/2026-12-05-engineering-wo-rab.md; database memeriksa ulang
 * semua aturan ini (supabase/migrations/0098_engineering_work_orders.sql), di sini untuk tampilan dan pesan yang jelas.
 */

export type JobKind = "wo" | "rab";
export type JobStatus = "masuk" | "diterima" | "menunggu_acc_mr" | "menunggu_barang" | "dikerjakan" | "selesai";
export type Classification = "urgent" | "normal";
export type Executor = "sendiri" | "vendor";
export type MrStatus = "menunggu_acc" | "acc" | "barang_datang";

export const DEPARTMENTS = [
  { id: "SPA", label: "SPA" },
  { id: "BISTRO", label: "Bistro" },
  { id: "ROOM", label: "Room" },
  { id: "SG", label: "SG" },
  { id: "DBC", label: "DBC" },
  { id: "DBAR", label: "DBar" },
  { id: "HK", label: "HK" },
  { id: "OTHER", label: "Other" },
] as const;
export type Department = (typeof DEPARTMENTS)[number]["id"];

export const departmentLabel = (id: string | null | undefined): string =>
  DEPARTMENTS.find((d) => d.id === id)?.label ?? "-";

export interface JobStep {
  status: JobStatus;
  label: string;
}

/** Tahap yang disetujui pemilik 5 Des 2026. "Cek stok" adalah keputusan di tahap Diterima, bukan tahap tunggu. */
export const WO_STEPS: readonly JobStep[] = [
  { status: "masuk", label: "WO masuk" },
  { status: "diterima", label: "Diterima, cek stok" },
  { status: "menunggu_acc_mr", label: "Menunggu ACC MR" },
  { status: "menunggu_barang", label: "Menunggu barang" },
  { status: "dikerjakan", label: "Sedang dikerjakan" },
  { status: "selesai", label: "Selesai (BAPP)" },
];

export const RAB_STEPS: readonly JobStep[] = [
  { status: "masuk", label: "RAB dibuat" },
  { status: "menunggu_acc_mr", label: "Menunggu ACC MR" },
  { status: "menunggu_barang", label: "Menunggu barang" },
  { status: "dikerjakan", label: "Sedang dikerjakan" },
  { status: "selesai", label: "Selesai (BAPP)" },
];

export const stepsFor = (kind: JobKind): readonly JobStep[] => (kind === "wo" ? WO_STEPS : RAB_STEPS);

export function statusLabel(kind: JobKind, status: JobStatus): string {
  return stepsFor(kind).find((s) => s.status === status)?.label ?? status;
}

/** Posisi tahap (1-based) dan jumlah tahap, untuk tulisan "Tahap 3 dari 6". */
export function stepPosition(kind: JobKind, status: JobStatus): { index: number; total: number } {
  const steps = stepsFor(kind);
  const i = steps.findIndex((s) => s.status === status);
  return { index: i < 0 ? 1 : i + 1, total: steps.length };
}

export const MR_STATUS_LABEL: Record<MrStatus, string> = {
  menunggu_acc: "Menunggu ACC",
  acc: "Sudah di-ACC",
  barang_datang: "Barang datang",
};

export type ScheduleBucket = "terlambat" | "hari_ini" | "besok" | "minggu_ini" | "nanti" | "tanpa_batas" | "selesai";

export const SCHEDULE_LABEL: Record<ScheduleBucket, string> = {
  terlambat: "Terlambat",
  hari_ini: "Hari ini",
  besok: "Besok",
  minggu_ini: "7 hari ke depan",
  nanti: "Lebih dari 7 hari",
  tanpa_batas: "Tanpa batas waktu",
  selesai: "Selesai",
};

const dayNumber = (iso: string): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round(dayNumber(toIso) - dayNumber(fromIso));
}

/** Pekerjaan yang belum ada BAPP dan sudah lewat batas waktunya. Saat menunggu ACC MR atau barang, hitungan berhenti. */
export function isOverdue(job: { status: JobStatus; due_date: string | null }, todayIso: string): boolean {
  if (job.status === "selesai" || !job.due_date) return false;
  if (job.status === "menunggu_acc_mr" || job.status === "menunggu_barang") return false;
  return job.due_date < todayIso;
}

export function scheduleBucket(job: { status: JobStatus; due_date: string | null }, todayIso: string): ScheduleBucket {
  if (job.status === "selesai") return "selesai";
  if (!job.due_date) return "tanpa_batas";
  if (isOverdue(job, todayIso)) return "terlambat";
  const d = daysBetween(todayIso, job.due_date);
  if (d <= 0) return "hari_ini";
  if (d === 1) return "besok";
  if (d <= 7) return "minggu_ini";
  return "nanti";
}

/** Batas waktu WO menurut keputusan pemilik: URGENT di hari WO masuk, NORMAL paling lambat 3 hari. */
export function woDueDate(jobDateIso: string, classification: Classification): string {
  if (classification === "urgent") return jobDateIso;
  const d = new Date(`${jobDateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3);
  return d.toISOString().slice(0, 10);
}

/** Langkah yang bisa diambil Engineering pada tahap ini; dipakai tombol di halaman detail. */
export type JobAction = "receive" | "use_stock" | "start_self" | "start_vendor" | "create_mr" | "create_spk" | "create_bapp";

export function availableActions(job: {
  kind: JobKind;
  status: JobStatus;
  executor: Executor | null;
  hasOpenMr: boolean;
  hasSpk: boolean;
}): JobAction[] {
  const { kind, status } = job;
  if (status === "selesai") return [];
  if (kind === "wo" && status === "masuk") return ["receive"];
  const out: JobAction[] = [];
  if (kind === "wo" && (status === "diterima" || status === "dikerjakan")) out.push("use_stock");
  if (kind === "wo" && status === "diterima") out.push("start_self", "start_vendor");
  const mrAllowed = (kind === "wo" && status === "diterima") || (kind === "rab" && status === "masuk") || status === "dikerjakan";
  if (mrAllowed && !job.hasOpenMr) out.push("create_mr");
  // SPK boleh disiapkan kapan saja sebelum selesai; WO baru bisa setelah diterima Engineering.
  if (!job.hasSpk) out.push("create_spk");
  if (status === "dikerjakan" && (job.executor !== "vendor" || job.hasSpk)) out.push("create_bapp");
  return out;
}

/** Alasan BAPP belum bisa dibuat, ditulis untuk pemakai. Null bila sudah boleh. */
export function bappBlocker(job: { status: JobStatus; executor: Executor | null; hasSpk: boolean }): string | null {
  if (job.status === "selesai") return "Pekerjaan ini sudah selesai.";
  if (job.status !== "dikerjakan") return "BAPP dibuat setelah pekerjaan berjalan (tahap Sedang dikerjakan).";
  if (job.executor === "vendor" && !job.hasSpk) return "Pekerjaan oleh vendor wajib melampirkan SPK sebelum BAPP.";
  return null;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LONG = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** "2026-12-02" menjadi "2 Des 2026" (layar) atau "02 Desember 2026" (cetak, seperti formulir kertas). */
export function formatTanggal(iso: string | null | undefined, style: "short" | "long" = "short"): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return "-";
  const y = iso.slice(0, 4);
  const m = Number(iso.slice(5, 7)) - 1;
  const d = iso.slice(8, 10);
  return style === "long" ? `${d} ${MONTH_LONG[m]} ${y}` : `${Number(d)} ${MONTH_SHORT[m]} ${y}`;
}

/** Kapan batas waktunya, ditulis relatif terhadap hari ini: "Hari ini", "Besok", "Terlambat 2 hari", "7 Des 2026". */
export function dueText(job: { status: JobStatus; due_date: string | null }, todayIso: string): string {
  if (!job.due_date) return "Tanpa batas waktu";
  if (job.status === "selesai") return formatTanggal(job.due_date);
  const d = daysBetween(todayIso, job.due_date);
  if (isOverdue(job, todayIso)) return `Terlambat ${-d} hari`;
  // Saat menunggu ACC MR atau barang hitungan berhenti; batasnya digeser ketika barang datang.
  if (d < 0) return "Ditunda, menunggu MR";
  if (d === 0) return "Hari ini";
  if (d === 1) return "Besok";
  return formatTanggal(job.due_date);
}

export interface MoneyLine {
  quantity: number;
  unitPrice: number;
}

export const lineTotal = (l: MoneyLine): number => Math.round(l.quantity * l.unitPrice);
export const sumLines = (lines: readonly MoneyLine[]): number => lines.reduce((s, l) => s + lineTotal(l), 0);

/** PPh 23 untuk jasa, dipotong dari total BAPP bila dicentang (keputusan pemilik 5 Des 2026). */
export const PPH23_RATE = 0.02;

export function bappPayment(lines: readonly MoneyLine[], pph23: boolean): { total: number; pph23: number; net: number } {
  const total = sumLines(lines);
  const cut = pph23 ? Math.round(total * PPH23_RATE) : 0;
  return { total, pph23: cut, net: total - cut };
}

/** Vendor biasanya kena PPh 23; pekerjaan tim sendiri tidak. Pemakai tetap bisa mengubah centangnya. */
export const bappDefaultPph23 = (job: { hasSpk: boolean }): boolean => job.hasSpk;

const SATUAN = ["", "Satu", "Dua", "Tiga", "Empat", "Lima", "Enam", "Tujuh", "Delapan", "Sembilan", "Sepuluh", "Sebelas"];

function spellBelow1000(n: number): string {
  const words: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds === 1) words.push("Seratus");
  else if (hundreds > 1) words.push(`${SATUAN[hundreds]} Ratus`);
  if (rest < 12) words.push(SATUAN[rest]);
  else if (rest < 20) words.push(`${SATUAN[rest - 10]} Belas`);
  else words.push(`${SATUAN[Math.floor(rest / 10)]} Puluh`, SATUAN[rest % 10]);
  return words.filter(Boolean).join(" ");
}

/** 481180 menjadi "Empat Ratus Delapan Puluh Satu Ribu Seratus Delapan Puluh Rupiah", seperti baris Terbilang di BAPP. */
export function terbilang(amount: number): string {
  let n = Math.round(Math.abs(amount));
  if (n === 0) return "Nol Rupiah";
  const scales = ["", "Ribu", "Juta", "Miliar", "Triliun"];
  const parts: string[] = [];
  for (let i = 0; n > 0 && i < scales.length; i++, n = Math.floor(n / 1000)) {
    const chunk = n % 1000;
    if (chunk === 0) continue;
    parts.unshift(i === 1 && chunk === 1 ? "Seribu" : [spellBelow1000(chunk), scales[i]].filter(Boolean).join(" "));
  }
  return `${parts.join(" ")} Rupiah`;
}

/** Angka yang diketik orang Indonesia: "1.500.000", "1,5", "12". Null bila bukan angka. */
export function parseLocalNumber(text: string): number | null {
  const t = text.trim().replace(/\s/g, "");
  if (!t) return null;
  let normalized: string;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) normalized = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d+(,\d+)?$/.test(t)) normalized = t.replace(",", ".");
  else if (/^\d+(\.\d+)?$/.test(t)) normalized = t;
  else return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Kode galat dari fungsi database (0098) menjadi kalimat untuk pemakai. */
export function engineeringErrorMessage(raw: string): string {
  const rules: [RegExp, string][] = [
    [/FORBIDDEN_ENG/, "Akun Anda belum diberi hak untuk langkah ini. Minta admin mengaturnya di Pengaturan, bagian Hak akses Engineering."],
    [/JOB_CONFLICT/, "Pekerjaan ini baru saja diubah orang lain. Muat ulang halaman, lalu coba lagi."],
    [/JOB_NOT_FOUND/, "Pekerjaan tidak ditemukan. Muat ulang halaman."],
    [/INVALID_STEP/, "Langkah ini tidak bisa dilakukan pada tahap sekarang. Muat ulang halaman untuk melihat tahap terbaru."],
    [/RAB_STOCK_NOT_ALLOWED/, "RAB tidak boleh memakai stok gudang. Buat MR untuk barangnya."],
    [/MR_STILL_OPEN/, "Masih ada MR yang belum selesai (belum di-ACC atau barang belum datang)."],
    [/SPK_EXISTS/, "SPK untuk pekerjaan ini sudah ada."],
    [/SPK_REQUIRED/, "Pekerjaan oleh vendor wajib melampirkan SPK sebelum BAPP."],
    [/PHOTO_REQUIRED/, "Foto lembar MR yang sudah ditandatangani wajib diunggah."],
    [/DEPARTMENT_REQUIRED/, "Pilih departemen yang meminta."],
    [/CLASSIFICATION_REQUIRED/, "Pilih Urgent atau Normal."],
    [/LOCATION_REQUIRED/, "Isi lokasi pekerjaan."],
    [/TITLE_REQUIRED/, "Isi masalah atau nama pekerjaan."],
    [/LINES_REQUIRED/, "Tambahkan minimal satu baris."],
    [/LINE_INCOMPLETE:(\d+)/, "Baris $1 belum lengkap."],
    [/LINE_NEGATIVE:(\d+)/, "Baris $1: jumlah harus lebih dari 0 dan harga tidak boleh negatif."],
    [/INVALID_NUMBER/, "Ada angka yang tidak terbaca. Tulis angka saja, misalnya 1.500.000."],
    [/TOO_MANY_(LINES|ENTRIES)/, "Barisnya terlalu banyak untuk sekali simpan."],
    [/FUTURE_DATE_NOT_ALLOWED/, "Tanggal tidak boleh melebihi hari ini."],
    [/DUE_BEFORE_START/, "Target selesai tidak boleh sebelum tanggal RAB."],
    [/MR_BEFORE_JOB/, "Tanggal MR tidak boleh sebelum tanggal WO atau RAB-nya."],
    [/INVALID_PHOTO_PATH/, "Foto tidak valid. Unggah ulang fotonya."],
    [/INVALID_DATE/, "Tanggal tidak valid."],
    [/REQUESTED_BY_REQUIRED/, "Isi nama yang meminta barang."],
    [/VENDOR_REQUIRED/, "Isi nama vendor."],
    [/WORK_DONE_REQUIRED/, "Tulis pekerjaan yang sudah diselesaikan."],
    [/WORKER_REQUIRED/, "Isi nama pelaksana."],
    [/ITEM_NOT_FOUND:([^\s]+)/, "Barang $1 tidak ada di stok Engineering bulan ini."],
    [/INVALID_QTY/, "Jumlah barang harus lebih dari 0."],
    [/FORBIDDEN_STORE_ACCESS/, "Akun Anda tidak punya hak mengubah stok Engineering di Daily Inventory."],
    [/PERIOD_LOCKED|MONTH_READONLY_SHEET/, "Stok Engineering bulan ini terkunci atau masih arsip Google Sheet. Buka bulan web-nya dulu di Daily Inventory."],
    [/NEGATIVE|stok minus|negative/i, "Stok Engineering tidak cukup untuk jumlah ini."],
    [/PGRST202|could not find the function|eng_jobs.*does not exist|relation "public\.eng_/i, "Tabel Engineering belum terpasang di database (migrasi 0098_engineering_work_orders.sql)."],
  ];
  for (const [re, msg] of rules) {
    const m = re.exec(raw);
    if (m) return msg.replace("$1", m[1] ?? "");
  }
  return `Gagal menyimpan: ${raw}`;
}
