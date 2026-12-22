/**
 * Engineering (WO, RAB, MR, SPK, BAPP): tahap progres, batas waktu, dan pemeriksaan isian.
 * Keputusan pemilik 5 Des 2026 ada di docs/plans/specs/2026-12-05-engineering-wo-rab.md; database memeriksa ulang
 * semua aturan ini (supabase/migrations/0098..0102), di sini untuk tampilan dan pesan yang jelas.
 */
import { todayISO } from "@/lib/format-date";

export type JobKind = "wo" | "rab";
export type JobStatus = "masuk" | "diterima" | "menunggu_acc_mr" | "menunggu_barang" | "dikerjakan" | "selesai";
export type Classification = "urgent" | "normal";
export type Executor = "sendiri" | "vendor";
export type MrStatus = "menunggu_acc" | "acc" | "barang_datang";

/** WO/RAB list lives in Daily Inventory's Engineering tab, landing directly on the Pekerjaan sub-tab. */
export const ENGINEERING_JOBS_HREF = "/data-sheets?tab=eng&view=jobs";

/** Any account except read-only ones may request a WO from the left menu (owner, 10 Dec 2026). */
export const NEW_WORK_ORDER_HREF = "/engineering/baru";

/** "Riwayat WO": the requester's own WOs, reachable without Engineering view rights. */
export const MY_WORK_ORDERS_HREF = "/engineering/saya";

/** Standalone Material Request form for all departments (owner, 16 Dec 2026). */
export const NEW_MATERIAL_REQUEST_HREF = "/engineering/mr/baru";

/** "Riwayat MR": standalone & WO-linked Material Requests visible by role/division (owner, 16 Dec 2026). */
export const MY_MATERIAL_REQUESTS_HREF = "/engineering/mr";

export const DAILY_INVENTORY_HREF = "/data-sheets";

/** "Kembali ke Daily Inventory" from WO pages: Engineering accounts return to its Engineering tab, requesters to the page itself. */
export const dailyInventoryBackHref = (canView: boolean): string => (canView ? ENGINEERING_JOBS_HREF : DAILY_INVENTORY_HREF);

/** Using WO stock writes the job number as the movement note (eng_use_stock), which ties a stock line back to its WO. */
export function jobNumberFromNote(note: string | null | undefined): string | null {
  const match = note?.trim().match(/^(?:WO|RAB)\/\d{4}\/\d{2}\/\d+$/);
  return match ? match[0] : null;
}

export const DEPARTMENTS = [
  { id: "SPA", label: "SPA" },
  { id: "BISTRO", label: "Bistro" },
  { id: "ROOM", label: "Room" },
  { id: "SG", label: "Sunset Grill" },
  { id: "DBC", label: "DBC" },
  { id: "DBAR", label: "D'Bar" },
  { id: "HK", label: "Housekeeping (HK)" },
  { id: "KITCHEN", label: "Main Kitchen" },
  { id: "BANQUET", label: "Banquet" },
  { id: "MAIN_STORE", label: "Main Store" },
  { id: "LAUNDRY", label: "Laundry" },
  { id: "SECURITY", label: "Security" },
  { id: "FRONT_OFFICE", label: "Front Office" },
  { id: "HRD", label: "HRD" },
  { id: "ADMIN", label: "Admin & General" },
  { id: "SALES", label: "Sales & Marketing" },
  { id: "SPORT", label: "Sport & Rekreasi" },
  { id: "SOUVENIR", label: "Souvenir" },
  { id: "ENGINEERING", label: "Engineering" },
  { id: "AUDITOR", label: "Auditor" },
  { id: "OTHER", label: "Lainnya" },
] as const;
export type Department = (typeof DEPARTMENTS)[number]["id"];

const USERNAME_DEFAULT_DEPARTMENT: Readonly<Record<string, Department>> = {
  gita: "KITCHEN",
  dian: "KITCHEN",
  rahadika: "SG",
  ajo: "SG",
  ridwan: "SG",
  supomo: "DBAR",
  vino: "DBC",
  fadli: "DBC",
  lantita: "BISTRO",
  dewa: "BISTRO",
  yudi: "MAIN_STORE",
  meli: "SPA",
  romi: "SPA",
  andri: "SECURITY",
  fo: "FRONT_OFFICE",
  liani: "HRD",
  friska: "ADMIN",
  fela: "SALES",
  farhan: "ENGINEERING",
  devita: "HK",
  kukuh: "AUDITOR",
};

/** Mengembalikan departemen bawaan berdasarkan akun login agar staf tidak perlu memilih ulang tiap kali buat WO/MR. */
export function defaultDepartmentForUsername(username: string | null | undefined): Department | "" {
  const key = username?.trim().toLowerCase() ?? "";
  return USERNAME_DEFAULT_DEPARTMENT[key] ?? "";
}

export const departmentLabel = (id: string | null | undefined, other?: string | null): string => {
  const base = DEPARTMENTS.find((d) => d.id === id)?.label ?? "-";
  if (id === "OTHER" && other?.trim()) return `${base} — ${other.trim()}`;
  return base;
};

/** Jabatan bawaan penanda tangan Manajer di BAPP; membuang awalan "Lainnya — " atau "Other — " agar rapi. */
export function defaultBappManagerTitle(deptLabel: string | null | undefined): string {
  const trimmed = deptLabel?.replace(/^(?:Lainnya|Other)\s*—\s*/i, "").trim() ?? "";
  if (!trimmed || trimmed === "-" || /^(?:lainnya|other)$/i.test(trimmed)) return "Manager";
  return `${trimmed} Manager`;
}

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

/**
 * Peminta WO bukan orang Engineering: tahapnya ditulis tanpa singkatan seperti MR atau BAPP (pemilik, 11 Des 2026).
 * Label Engineering (statusLabel) tidak berubah.
 */
const REQUESTER_STATUS_LABEL: Record<JobStatus, string> = {
  masuk: "Menunggu diterima Engineering",
  diterima: "Diterima, sedang dicek",
  menunggu_acc_mr: "Menunggu persetujuan pembelian barang",
  menunggu_barang: "Menunggu barang datang",
  dikerjakan: "Sedang dikerjakan",
  selesai: "Selesai",
};

export function requesterStatusLabel(kind: JobKind, status: JobStatus): string {
  if (kind === "rab" && status === "masuk") return "Sudah dicatat Engineering";
  return REQUESTER_STATUS_LABEL[status] ?? status;
}

/** Tahap yang sama dengan stepsFor, berlabel bahasa sehari-hari untuk halaman peminta. */
export const requesterStepsFor = (kind: JobKind): readonly JobStep[] =>
  stepsFor(kind).map((s) => ({ status: s.status, label: requesterStatusLabel(kind, s.status) }));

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

export type ScheduleBucket = "terlambat" | "hari_ini" | "besok" | "minggu_ini" | "menunggu_mr" | "nanti" | "tanpa_batas" | "selesai";

export const SCHEDULE_LABEL: Record<ScheduleBucket, string> = {
  terlambat: "Terlambat",
  hari_ini: "Hari ini",
  besok: "Besok",
  minggu_ini: "7 hari ke depan",
  menunggu_mr: "Menunggu MR",
  nanti: "Lebih dari 7 hari",
  tanpa_batas: "Tanpa batas waktu",
  selesai: "Selesai",
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (iso: string): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

function isValidIsoDate(iso: string): boolean {
  if (!ISO_DATE_RE.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round(dayNumber(toIso) - dayNumber(fromIso));
}

/** Tanggal YYYY-MM-DD (zona Asia/Jakarta) dari timestamp ISO tersimpan, atau null bila tidak valid. */
export function isoDateWib(timestampIso: string | null | undefined): string | null {
  if (!timestampIso) return null;
  const d = new Date(timestampIso);
  if (Number.isNaN(d.getTime())) return null;
  return todayISO(d);
}

/** True bila pekerjaan selesai pada bulan WIB tertentu (`YYYY-MM`); tanggal BAPP diprioritaskan agar daftar dan detail selalu selaras. */
export function isCompletedInMonthWib(
  job: { status: JobStatus; completed_at: string | null; bapp_completed_date?: string | null },
  monthPrefix: string,
): boolean {
  if (job.status !== "selesai") return false;
  const day = job.bapp_completed_date && isValidIsoDate(job.bapp_completed_date) ? job.bapp_completed_date : isoDateWib(job.completed_at);
  return day !== null && day.slice(0, 7) === monthPrefix;
}

/** Pekerjaan yang belum ada BAPP dan sudah lewat batas waktunya. Saat menunggu ACC MR atau barang, hitungan berhenti. */
export function isOverdue(job: { status: JobStatus; due_date: string | null }, todayIso: string): boolean {
  if (job.status === "selesai" || !job.due_date) return false;
  if (job.status === "menunggu_acc_mr" || job.status === "menunggu_barang") return false;
  return job.due_date < todayIso;
}

export function scheduleBucket(job: { status: JobStatus; due_date: string | null }, todayIso: string): ScheduleBucket {
  if (job.status === "selesai") return "selesai";
  if (job.status === "menunggu_acc_mr" || job.status === "menunggu_barang") return "menunggu_mr";
  if (!job.due_date) return "tanpa_batas";
  if (isOverdue(job, todayIso)) return "terlambat";
  const d = daysBetween(todayIso, job.due_date);
  if (d <= 0) return "hari_ini";
  if (d === 1) return "besok";
  if (d <= 7) return "minggu_ini";
  return "nanti";
}

/** Batas waktu WO menurut keputusan pemilik: URGENT di hari WO masuk, NORMAL paling lambat 3 hari. */
/** WO Normal: peminta memilih batas 1-14 hari, bawaan 3 (pemilik, 11 Des 2026; sama dengan eng_create_job di 0119). */
export const WO_NORMAL_DAYS_DEFAULT = 3;
export const WO_NORMAL_DAYS_MAX = 14;

export function isValidNormalDays(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= WO_NORMAL_DAYS_MAX;
}

export function woDueDate(jobDateIso: string, classification: Classification, normalDays = WO_NORMAL_DAYS_DEFAULT): string {
  if (!isValidIsoDate(jobDateIso)) return "";
  if (classification === "urgent") return jobDateIso;
  if (!isValidNormalDays(normalDays)) return "";
  const d = new Date(`${jobDateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + normalDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Langkah yang bisa diambil Engineering pada tahap ini; dipakai tombol di halaman detail.
 * "no_material" = "Tidak perlu barang: langsung dikerjakan" dengan alasan wajib (eng_start_without_material, 0119).
 * Tidak ada lagi "mulai sendiri" atau "serahkan ke vendor" tanpa dokumen (pemilik, 11 Des 2026): WO diterima pindah ke
 * dikerjakan hanya lewat pakai stok, MR yang barangnya datang, SPK (vendor), atau no_material.
 */
export type JobAction = "receive" | "use_stock" | "no_material" | "switch_self" | "create_mr" | "create_spk" | "create_bapp";

/** Batas alasan "Tidak perlu barang", sama dengan constraint eng_jobs.no_material_reason (0119). */
export const NO_MATERIAL_REASON_MIN_LEN = 3;
export const NO_MATERIAL_REASON_MAX_LEN = 300;

/** Alasan "Tidak perlu barang" yang dirapikan, atau kode galat bila di luar 3..300 huruf. */
export function normalizeNoMaterialReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; code: "REASON_REQUIRED" | "REASON_TOO_LONG" } {
  const reason = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (reason.length < NO_MATERIAL_REASON_MIN_LEN) return { ok: false, code: "REASON_REQUIRED" };
  if (reason.length > NO_MATERIAL_REASON_MAX_LEN) return { ok: false, code: "REASON_TOO_LONG" };
  return { ok: true, reason };
}

/** Bukti pekerjaan WO yang membuka BAPP: barang gudang, MR yang barangnya datang, SPK, atau alasan tanpa barang. */
export interface WorkRecord {
  hasSpk: boolean;
  hasStockUsage?: boolean;
  hasArrivedMr?: boolean;
  noMaterialReason?: string | null;
}

export function hasWorkRecord(job: WorkRecord): boolean {
  return job.hasSpk || job.hasStockUsage === true || job.hasArrivedMr === true || Boolean(job.noMaterialReason?.trim());
}

export function availableActions(job: {
  kind: JobKind;
  status: JobStatus;
  executor: Executor | null;
  hasOpenMr: boolean;
  hasSpk: boolean;
  spkCount?: number;
  hasStockUsage?: boolean;
  hasArrivedMr?: boolean;
  noMaterialReason?: string | null;
}): JobAction[] {
  const { kind, status } = job;
  if (status === "selesai") return [];
  if (kind === "wo" && status === "masuk") return ["receive"];
  const spkCount = job.spkCount ?? (job.hasSpk ? 1 : 0);
  const hasSpk = job.hasSpk || spkCount > 0;
  const recorded = kind !== "wo" || hasWorkRecord({ ...job, hasSpk });
  const out: JobAction[] = [];
  if (kind === "wo" && (status === "diterima" || status === "dikerjakan")) out.push("use_stock");
  if (kind === "wo" && status === "diterima") out.push("no_material");
  // WO lama yang sudah dikerjakan lewat jalan pintas sebelum aturan ini belum punya catatan apa pun; alasan tanpa barang
  // tetap bisa dicatat supaya pekerjaannya tidak buntu menjelang BAPP.
  if (kind === "wo" && status === "dikerjakan" && !recorded && !job.hasOpenMr) out.push("no_material");
  // Hanya untuk pekerjaan lama yang tercatat vendor tanpa SPK; jalur baru ke vendor selalu lewat SPK.
  if (status === "dikerjakan" && job.executor === "vendor" && !hasSpk) {
    out.push("switch_self");
  }
  const mrAllowed = (kind === "wo" && status === "diterima") || (kind === "rab" && status === "masuk") || status === "dikerjakan";
  if (mrAllowed && !job.hasOpenMr) out.push("create_mr");
  // SPK tidak boleh terbit sebelum WO diterima atau saat pekerjaan (WO/RAB) belum mendapat ACC MR.
  // 1 RAB boleh punya beberapa SPK (maksimal SPK_MAX_PER_RAB); WO tetap maksimal 1 SPK.
  const spkAllowed = (kind === "wo" && status === "diterima") || status === "menunggu_barang" || status === "dikerjakan";
  const canAddSpk = kind === "rab" ? spkCount < SPK_MAX_PER_RAB : !hasSpk;
  if (spkAllowed && canAddSpk) out.push("create_spk");
  if (status === "dikerjakan" && !job.hasOpenMr && (job.executor !== "vendor" || hasSpk) && recorded) out.push("create_bapp");
  return out;
}

/** Cetak WO baru tersedia setelah WO diterima Engineering; RAB bisa dicetak sejak dibuat. */
export function isJobPrintable(job: { kind: JobKind; status: JobStatus }): boolean {
  return job.kind === "rab" || job.status !== "masuk";
}

const NEEDS_MATERIAL_OR_REASON_MESSAGE =
  'Belum ada catatan barang untuk WO ini. Catat pemakaian stok gudang, MR yang barangnya sudah datang, atau SPK; bila memang tidak perlu barang, pilih "Tidak perlu barang" dan tulis alasannya.';

/**
 * Alasan BAPP belum bisa dibuat, ditulis untuk pemakai. Null bila sudah boleh. WO wajib punya catatan barang, SPK,
 * atau alasan tanpa barang (pemilik, 11 Des 2026); syarat ini hanya diperiksa bila `kind` dikirim.
 */
export function bappBlocker(
  job: {
    kind?: JobKind;
    status: JobStatus;
    executor: Executor | null;
    hasOpenMr?: boolean;
  } & WorkRecord,
): string | null {
  if (job.status === "selesai") return "Pekerjaan ini sudah selesai.";
  if (job.status !== "dikerjakan") return "BAPP dibuat setelah pekerjaan berjalan (tahap Sedang dikerjakan).";
  if (job.hasOpenMr) return "Selesaikan MR yang masih berjalan sebelum membuat BAPP.";
  if (job.executor === "vendor" && !job.hasSpk) return "Pekerjaan oleh vendor wajib melampirkan SPK sebelum BAPP.";
  if (job.kind === "wo" && !hasWorkRecord(job)) return NEEDS_MATERIAL_OR_REASON_MESSAGE;
  return null;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LONG = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** "2026-12-02" menjadi "2 Des 2026" (layar) atau "02 Desember 2026" (cetak, seperti formulir kertas). */
export function formatTanggal(iso: string | null | undefined, style: "short" | "long" = "short"): string {
  if (!iso || iso.length < 10) return "-";
  const dayPart = iso.slice(0, 10);
  if (!isValidIsoDate(dayPart)) return "-";
  const y = dayPart.slice(0, 4);
  const m = Number(dayPart.slice(5, 7)) - 1;
  const d = dayPart.slice(8, 10);
  const dayNum = Number(d);
  return style === "long" ? `${d} ${MONTH_LONG[m]} ${y}` : `${dayNum} ${MONTH_SHORT[m]} ${y}`;
}

/** Kapan batas waktunya, ditulis relatif terhadap hari ini: "Hari ini", "Besok", "Terlambat 2 hari", "7 Des 2026". */
export function dueText(job: { status: JobStatus; due_date: string | null }, todayIso: string): string {
  if (!job.due_date) return "Tanpa batas waktu";
  if (job.status === "selesai") return formatTanggal(job.due_date);
  if (job.status === "menunggu_acc_mr") return "Ditunda, menunggu ACC MR";
  if (job.status === "menunggu_barang") return "Ditunda, menunggu barang";
  const d = daysBetween(todayIso, job.due_date);
  if (isOverdue(job, todayIso)) return `Terlambat ${-d} hari`;
  if (d === 0) return "Hari ini";
  if (d === 1) return "Besok";
  return formatTanggal(job.due_date);
}

/** Teks batas waktu bahasa sehari-hari untuk peminta WO (tanpa singkatan teknis seperti ACC MR). */
export function requesterDueText(
  job: { status: JobStatus; due_date: string | null; bapp_completed_date?: string | null; completed_at?: string | null },
  todayIso: string,
): string {
  if (job.status === "selesai") {
    const doneDate = job.bapp_completed_date ?? job.completed_at?.slice(0, 10) ?? job.due_date;
    return doneDate ? `Selesai ${formatTanggal(doneDate)}` : "Selesai";
  }
  if (!job.due_date) return "Tanpa batas waktu";
  if (job.status === "menunggu_acc_mr") return "Ditunda, menunggu persetujuan barang";
  if (job.status === "menunggu_barang") return "Ditunda, menunggu barang datang";
  const d = daysBetween(todayIso, job.due_date);
  if (isOverdue(job, todayIso)) return `Terlambat ${-d} hari`;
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

/**
 * Asal baris BAPP (kolom eng_bapp_lines.source, 0119): "spk" = rincian pekerjaan (baris SPK, atau baris yang diisi
 * Engineering pada pekerjaan tanpa SPK); "material" = barang dari hotel (gudang dan MR) pada BAPP ber-SPK.
 */
export type BappLineSource = "spk" | "material";

export interface BappMoneyLine extends MoneyLine {
  /** Kosong dibaca "spk", seperti baris BAPP sebelum 0119. */
  source?: BappLineSource;
}

export interface BappPaymentSummary {
  /** Rincian pekerjaan (jasa vendor bila ada SPK): dasar PPh 23. */
  total: number;
  pph23: number;
  /** Yang dibayarkan ke vendor (atau pelaksana) = total - PPh 23. */
  net: number;
  /** Barang dari hotel: tidak dibayarkan ke vendor dan tanpa PPh. */
  materialTotal: number;
  /** Total biaya pekerjaan = rincian pekerjaan (sebelum PPh) + barang dari hotel. */
  jobTotal: number;
}

/** PPh 23 dan jumlah dibayarkan hanya dari baris pekerjaan; barang hotel dihitung terpisah (pemilik, 11 Des 2026). */
export function bappPayment(lines: readonly BappMoneyLine[], pph23: boolean): BappPaymentSummary {
  const total = sumLines(lines.filter((l) => l.source !== "material"));
  const materialTotal = sumLines(lines.filter((l) => l.source === "material"));
  const cut = pph23 ? Math.round(total * PPH23_RATE) : 0;
  return { total, pph23: cut, net: total - cut, materialTotal, jobTotal: total + materialTotal };
}

/** Vendor biasanya kena PPh 23 (atas jasa SPK saja); pekerjaan tim sendiri tidak. Pemakai tetap bisa mengubah centangnya. */
export const bappDefaultPph23 = (job: { hasSpk: boolean }): boolean => job.hasSpk;

export const DEPT_OTHER_MAX_LEN = 120;
export const RAB_MAX_LINES = 200;
export const STOCK_MAX_ENTRIES = 50;
export const MR_DESC_MAX_LEN = 300;
export const MR_UNIT_MAX_LEN = 30;
export const MR_MAX_LINES = 50;
export const SPK_SCOPE_MAX_LEN = 200;
export const SPK_UNIT_MAX_LEN = 30;
export const SPK_MAX_LINES = 100;
export const SPK_MAX_PER_RAB = 20;
export const BAPP_SCOPE_MAX_LEN = 200;
export const BAPP_UNIT_MAX_LEN = 30;
export const BAPP_MAX_LINES = 100;

export interface BappSuggestedLine {
  scope: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
}

export interface MrSuggestedLine {
  description: string;
  quantity: number;
  unit: string;
}

export interface MrSuggestedPrep {
  lines: MrSuggestedLine[];
  /** Jumlah baris material RAB yang belum termuat karena batas 1 MR maksimal 50 baris. */
  truncatedCount: number;
}

/**
 * Menyusun baris awal MR dari rincian material RAB atau barang WO agar Engineering tidak perlu mengetik ulang.
 * Menggabungkan uraian + spesifikasi dengan batas kolom eng_mr_lines (300/30 karakter) dan batas 50 baris per MR.
 */
export function buildMrSuggestedLines(
  sourceLines: readonly { description: string; specification?: string | null; volume?: number; quantity?: number; unit: string }[],
): MrSuggestedPrep {
  const valid: MrSuggestedLine[] = [];
  for (const l of sourceLines) {
    const desc = l.description.trim();
    const spec = l.specification?.trim() ?? "";
    const unit = l.unit.trim().slice(0, MR_UNIT_MAX_LEN).trim();
    const qty = l.volume ?? l.quantity ?? 0;
    if (!desc || !unit || !Number.isFinite(qty) || qty <= 0) continue;
    const combined = spec ? `${desc} (${spec})` : desc;
    valid.push({
      description: combined.slice(0, MR_DESC_MAX_LEN).trim(),
      quantity: qty,
      unit,
    });
  }
  return {
    lines: valid.slice(0, MR_MAX_LINES),
    truncatedCount: Math.max(0, valid.length - MR_MAX_LINES),
  };
}

/**
 * Menyusun baris awal BAPP (tanpa SPK) dari MR dan pemakaian stok gudang; bila keduanya kosong, mengambil dari
 * rincian barang WO jika ada. Deskripsi dipangkas aman ke batas eng_bapp_lines (200/30 karakter).
 */
export function buildBappSuggestedLines(input: {
  mrs: readonly { lines: readonly { description: string; quantity: number; unit: string }[] }[];
  stockUsage: readonly { item_code: string; item_name: string; unit: string | null; quantity: number }[];
  woLines?: readonly { description: string; quantity: number; unit: string; unit_price: number }[];
  priceByCode?: Record<string, number>;
}): BappSuggestedLine[] {
  const prices = input.priceByCode ?? {};
  const fromMrsAndStock: BappSuggestedLine[] = [
    ...input.mrs.flatMap((m) =>
      m.lines.map((l) => ({
        scope: l.description.trim().slice(0, BAPP_SCOPE_MAX_LEN).trim(),
        quantity: l.quantity,
        unit: l.unit.trim().slice(0, BAPP_UNIT_MAX_LEN).trim(),
        unitPrice: null as number | null,
      })),
    ),
    ...input.stockUsage.map((u) => {
      const avg = prices[u.item_code];
      const validPrice = typeof avg === "number" && Number.isFinite(avg) && avg >= 0 ? Math.round(avg) : null;
      return {
        scope: u.item_name.trim().slice(0, BAPP_SCOPE_MAX_LEN).trim(),
        quantity: u.quantity,
        unit: (u.unit ?? "Pcs").trim().slice(0, BAPP_UNIT_MAX_LEN).trim() || "Pcs",
        unitPrice: validPrice,
      };
    }),
  ];
  if (fromMrsAndStock.length > 0) return fromMrsAndStock;
  return (input.woLines ?? []).map((l) => ({
    scope: l.description.trim().slice(0, BAPP_SCOPE_MAX_LEN).trim(),
    quantity: l.quantity,
    unit: l.unit.trim().slice(0, BAPP_UNIT_MAX_LEN).trim(),
    unitPrice: Number.isFinite(l.unit_price) && l.unit_price >= 0 ? l.unit_price : null,
  }));
}

/**
 * Barang dari hotel pada BAPP ber-SPK. Uraian, jumlah, dan satuan disusun database sendiri (eng_create_bapp, 0119);
 * formulir hanya mengirim harga satuan per `key`: "mr:<id baris MR>" atau "stock:<kode barang>".
 */
export interface BappMaterialLine {
  key: string;
  scope: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
}

type BappStockUsageRow = { id?: string; item_code: string; item_name: string; unit: string | null; quantity: number; created_at?: string };
type BappMrRow = {
  id?: string;
  status?: MrStatus;
  created_at?: string;
  lines: readonly { id?: string; line_no?: number; description: string; quantity: number; unit: string }[];
};

const isArrivedMr = (m: { status?: MrStatus }) => m.status === undefined || m.status === "barang_datang";
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byOptionalIso = (a?: string, b?: string) => {
  if (a && b) return byText(a, b);
  if (a) return -1;
  if (b) return 1;
  return 0;
};

/**
 * Urutan dan kunci sama dengan eng_create_bapp: baris MR yang datang (per MR, lalu nomor baris), kemudian barang gudang
 * digabung per kode barang (urut pemakaian pertama, lalu kode). Satuan gudang kosong ditulis "Pcs".
 */
export function bappMaterialLines(input: {
  mrs: readonly BappMrRow[];
  stockUsage: readonly BappStockUsageRow[];
  priceByCode?: Record<string, number>;
}): BappMaterialLine[] {
  const prices = input.priceByCode ?? {};
  const mrLines = [...input.mrs.filter(isArrivedMr)]
    .sort((a, b) => byText(a.created_at ?? "", b.created_at ?? "") || byText(a.id ?? "", b.id ?? ""))
    .flatMap((m) =>
      [...m.lines]
        .sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0))
        .map((l) => ({
          key: `mr:${l.id ?? ""}`,
          scope: l.description.trim().slice(0, BAPP_SCOPE_MAX_LEN),
          quantity: l.quantity,
          unit: l.unit.trim().slice(0, BAPP_UNIT_MAX_LEN),
          unitPrice: null as number | null,
        })),
    );

  // Urutkan lebih dulu menurut (created_at, id) agar nama & satuan paling awal deterministik dan 100% selaras dengan SQL 0119.
  const orderedUsage = [...input.stockUsage].sort(
    (a, b) => byOptionalIso(a.created_at, b.created_at) || byText(a.id ?? "", b.id ?? ""),
  );
  const groups = new Map<string, { firstAt: string; name: string; unit: string | null; quantity: number }>();
  for (const u of orderedUsage) {
    const g = groups.get(u.item_code);
    const unit = u.unit?.trim() || null;
    if (!g) {
      groups.set(u.item_code, { firstAt: u.created_at ?? "", name: u.item_name, unit, quantity: u.quantity });
      continue;
    }
    g.quantity += u.quantity;
    if (!g.unit && unit) g.unit = unit;
    if (u.created_at && (!g.firstAt || u.created_at < g.firstAt)) {
      g.firstAt = u.created_at;
      g.name = u.item_name;
      if (unit) g.unit = unit;
    }
  }
  const stockLines = [...groups.entries()]
    .sort(([codeA, a], [codeB, b]) => byOptionalIso(a.firstAt || undefined, b.firstAt || undefined) || byText(codeA, codeB))
    .map(([code, g]) => {
      const avg = prices[code];
      return {
        key: `stock:${code}`,
        scope: (g.name.trim() || code).slice(0, BAPP_SCOPE_MAX_LEN),
        // Jumlah pecahan dijumlah ulang tanpa sisa pembulatan biner, seperti numeric di database.
        quantity: Math.round(g.quantity * 1e6) / 1e6,
        unit: (g.unit ?? "Pcs").slice(0, BAPP_UNIT_MAX_LEN),
        unitPrice: typeof avg === "number" && Number.isFinite(avg) && avg >= 0 ? Math.round(avg) : null,
      };
    });
  return [...mrLines, ...stockLines];
}

export type MaterialPriceCheck =
  | { ok: true; prices: { key: string; unitPrice: number }[]; total: number }
  | { ok: false; code: string };

/**
 * Daftar harga barang hotel dari formulir harus tepat menutup `expected`: setiap barang berharga >= 0, tanpa kunci asing
 * atau ganda. Nomor baris di kode galat dimulai dari `firstLineNo` (sesudah baris SPK), sama dengan eng_create_bapp.
 */
export function checkMaterialPrices(
  expected: readonly { key: string; quantity: number }[],
  raw: unknown,
  firstLineNo: number,
): MaterialPriceCheck {
  const entries = raw === undefined || raw === null ? [] : raw;
  if (!Array.isArray(entries)) return { ok: false, code: "MATERIAL_LIST_CHANGED" };
  if (entries.length > BAPP_MAX_LINES) return { ok: false, code: "TOO_MANY_LINES" };
  const byKey = new Map<string, number>();
  for (const entry of entries) {
    const e = entry as Record<string, unknown> | null;
    const key = typeof e?.key === "string" ? e.key : "";
    if (!key || byKey.has(key)) return { ok: false, code: "MATERIAL_LIST_CHANGED" };
    const price = e?.unitPrice;
    if (typeof price !== "number" || !Number.isFinite(price)) return { ok: false, code: "INVALID_NUMBER:unitPrice" };
    byKey.set(key, price);
  }
  const prices: { key: string; unitPrice: number }[] = [];
  let total = 0;
  for (const [i, line] of expected.entries()) {
    const unitPrice = byKey.get(line.key);
    if (unitPrice === undefined) return { ok: false, code: `MATERIAL_PRICE_MISSING:${firstLineNo + i}` };
    if (unitPrice < 0) return { ok: false, code: `LINE_NEGATIVE:${firstLineNo + i}` };
    prices.push({ key: line.key, unitPrice });
    total += lineTotal({ quantity: line.quantity, unitPrice });
  }
  if (byKey.size !== expected.length) return { ok: false, code: "MATERIAL_LIST_CHANGED" };
  return { ok: true, prices, total };
}

export interface BappLinesPrep {
  /** Baris SPK, disalin database apa adanya; tampil tanpa bisa diubah. */
  spkLines: (BappSuggestedLine & { unitPrice: number })[];
  /** Tanpa SPK: rincian yang diisi Engineering, dikirim sebagai `lines`. Kosong bila ada SPK. */
  editableLines: BappSuggestedLine[];
  /** Dengan SPK: barang dari hotel, hanya harganya yang diisi (materialPrices). Kosong tanpa SPK. */
  materialLines: BappMaterialLine[];
}

/** Baris awal formulir BAPP: SPK (bila ada) ditambah barang dari gudang Engineering dan MR yang barangnya sudah datang. */
export function buildBappLines(input: {
  spks: readonly { lines: readonly { scope: string; quantity: number; unit: string; unit_price: number }[] }[];
  mrs: readonly BappMrRow[];
  stockUsage: readonly BappStockUsageRow[];
  woLines?: readonly { description: string; quantity: number; unit: string; unit_price: number }[];
  priceByCode?: Record<string, number>;
}): BappLinesPrep {
  const spkLines = input.spks.flatMap((s) =>
    s.lines.map((l) => ({ scope: l.scope, quantity: l.quantity, unit: l.unit, unitPrice: l.unit_price })),
  );
  const arrivedMrs = input.mrs.filter(isArrivedMr);
  if (spkLines.length === 0) {
    return { spkLines, editableLines: buildBappSuggestedLines({ ...input, mrs: arrivedMrs }), materialLines: [] };
  }
  // Rincian barang WO dari peminta tidak dipakai di sini: biaya jasanya sudah tercakup di SPK.
  return { spkLines, editableLines: [], materialLines: bappMaterialLines(input) };
}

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
  if (!Number.isFinite(amount)) return "Nol Rupiah";
  const rounded = Math.round(Math.abs(amount));
  if (rounded === 0) return "Nol Rupiah";
  if (rounded >= 1e15) return `${rounded.toLocaleString("id-ID")} Rupiah`;
  let n = rounded;
  const scales = ["", "Ribu", "Juta", "Miliar", "Triliun"];
  const parts: string[] = [];
  for (let i = 0; n > 0 && i < scales.length; i++, n = Math.floor(n / 1000)) {
    const chunk = n % 1000;
    if (chunk === 0) continue;
    parts.unshift(i === 1 && chunk === 1 ? "Seribu" : [spellBelow1000(chunk), scales[i]].filter(Boolean).join(" "));
  }
  return `${parts.join(" ")} Rupiah`;
}

/** Angka yang diketik orang Indonesia: "1.500.000", "1,5", "0.500", "12". Null bila bukan angka. */
export function parseLocalNumber(text: string): number | null {
  const t = text.trim().replace(/\s/g, "");
  if (!t) return null;
  let normalized: string;
  // Pemisah ribuan tidak pernah diawali 0 (mis. "0.500" adalah desimal 0,5, bukan 500).
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(t)) normalized = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d+(,\d+)?$/.test(t)) normalized = t.replace(",", ".");
  else if (/^\d+(\.\d+)?$/.test(t)) normalized = t;
  else return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Untuk fungsi database yang baru ada di 0119, saat pembaruannya belum dipasang. */
export const ENG_DB_UPDATE_MISSING_MESSAGE = "Pembaruan database Engineering belum dipasang.";

/**
 * Galat ketika fungsi `fn` belum ada di database: PGRST202 dari PostgREST, atau pesan Postgres yang menyebut fungsinya
 * (42883 saja tidak cukup, karena kode itu juga muncul untuk operator yang tidak ada di dalam fungsi).
 */
export function isMissingDbFunction(error: { code?: string | null; message?: string | null } | null, fn: string): boolean {
  if (!error) return false;
  if (error.code === "PGRST202") return true;
  const msg = error.message ?? "";
  return msg.includes(fn) && /could not find the function|does not exist/i.test(msg);
}

/** Kode galat dari fungsi database (0098..0102) menjadi kalimat untuk pemakai. */
export function engineeringErrorMessage(raw: string): string {
  const rules: [RegExp, string][] = [
    [/FORBIDDEN_ENG/, "Akun Anda belum diberi hak untuk langkah ini. Minta admin mengaturnya di Pengaturan, bagian Hak akses Engineering."],
    [/JOB_CONFLICT/, "Pekerjaan ini baru saja diubah orang lain. Muat ulang halaman, lalu coba lagi."],
    [/JOB_NOT_FOUND/, "Pekerjaan tidak ditemukan. Muat ulang halaman."],
    [/MR_NOT_FOUND/, "MR tidak ditemukan pada pekerjaan ini. Muat ulang halaman."],
    [/NO_PROPERTY/, "Akun Anda belum terhubung ke properti. Hubungi admin."],
    [/INVALID_USERNAME/, "Username tidak valid."],
    [/INVALID_EXECUTOR/, "Pelaksana pekerjaan harus tim sendiri atau vendor."],
    [/INVALID_STEP/, "Langkah ini tidak bisa dilakukan pada tahap sekarang. Muat ulang halaman untuk melihat tahap terbaru."],
    [/EMPTY_ENTRIES/, "Pilih minimal satu barang."],
    [/RAB_STOCK_NOT_ALLOWED/, "RAB tidak boleh memakai stok gudang. Buat MR untuk barangnya."],
    [/MR_STILL_OPEN/, "Masih ada MR yang belum selesai (belum di-ACC atau barang belum datang)."],
    [/SPK_EXISTS/, "SPK untuk pekerjaan ini sudah ada, sehingga tidak bisa diubah ke dikerjakan sendiri."],
    [/REASON_REQUIRED/, `Tulis alasan kenapa pekerjaan ini tidak perlu barang (${NO_MATERIAL_REASON_MIN_LEN} sampai ${NO_MATERIAL_REASON_MAX_LEN} huruf).`],
    [/REASON_TOO_LONG/, `Alasan tanpa barang maksimal ${NO_MATERIAL_REASON_MAX_LEN} huruf.`],
    [/NEEDS_MATERIAL_OR_REASON/, NEEDS_MATERIAL_OR_REASON_MESSAGE],
    [/VENDOR_NEEDS_SPK/, "Pekerjaan oleh vendor dimulai dengan membuat SPK."],
    [/TOO_MANY_SPK/, "Jumlah SPK untuk RAB ini sudah mencapai batas maksimal (20 SPK)."],
    [/SPK_REQUIRED/, "Pekerjaan oleh vendor wajib melampirkan SPK sebelum BAPP."],
    [/PHOTO_REQUIRED/, "Foto lembar MR yang sudah ditandatangani wajib diunggah."],
    [/DEPARTMENT_OTHER_REQUIRED/, "Isi keterangan departemen lain."],
    [/DEPARTMENT_REQUIRED/, "Pilih departemen yang meminta."],
    [/CLASSIFICATION_REQUIRED/, "Pilih Urgent atau Normal."],
    [/LOCATION_REQUIRED/, "Isi lokasi pekerjaan."],
    [/TITLE_REQUIRED/, "Isi masalah atau nama pekerjaan."],
    [/MATERIAL_LIST_CHANGED/, "Daftar barang pekerjaan ini berubah sejak halaman dibuka. Muat ulang halaman, lalu isi lagi harga barangnya."],
    [/MATERIAL_PRICE_MISSING:(\d+)/, "Baris $1: isi harga satuan barangnya."],
    [/LINES_REQUIRED/, "Tambahkan minimal satu baris."],
    [/LINE_INCOMPLETE:(\d+)/, "Baris $1 belum lengkap."],
    [/LINE_NEGATIVE:(\d+)/, "Baris $1: jumlah harus lebih dari 0 dan harga tidak boleh negatif."],
    [/INVALID_NUMBER/, "Ada angka yang tidak terbaca. Tulis angka saja, misalnya 1.500.000."],
    [/TOO_MANY_(LINES|ENTRIES)/, "Barisnya terlalu banyak untuk sekali simpan."],
    [/FUTURE_DATE_NOT_ALLOWED/, "Tanggal tidak boleh melebihi hari ini."],
    [/DUE_BEFORE_START/, "Target selesai tidak boleh sebelum tanggal RAB."],
    [/INVALID_NORMAL_DAYS/, "Batas hari WO Normal harus antara 1 sampai 14 hari."],
    [/MR_BEFORE_JOB/, "Tanggal MR tidak boleh sebelum tanggal WO atau RAB-nya."],
    [/SPK_BEFORE_JOB/, "Tanggal SPK tidak boleh sebelum tanggal WO atau RAB-nya."],
    [/BAPP_BEFORE_JOB/, "Tanggal selesai BAPP tidak boleh sebelum tanggal WO atau RAB-nya."],
    [/BAPP_BEFORE_SPK/, "Tanggal selesai BAPP tidak boleh sebelum tanggal SPK."],
    [/BAPP_BEFORE_MR/, "Tanggal selesai BAPP tidak boleh sebelum tanggal MR."],
    [/INVALID_WORK_DAYS/, "Waktu pengerjaan SPK harus bilangan bulat antara 1 sampai 365 hari."],
    [/INVALID_PAYMENT_DAYS/, "Tempo pembayaran SPK harus bilangan bulat antara 0 sampai 365 hari."],
    [/INVALID_PHOTO_PATH/, "Foto tidak valid. Unggah ulang fotonya."],
    [/INVALID_DATE/, "Tanggal tidak valid."],
    [/TEXT_TOO_LONG/, "Ada isian teks yang melebihi batas panjang."],
    [/REQUESTED_BY_REQUIRED/, "Isi nama yang meminta barang."],
    [/VENDOR_REQUIRED/, "Isi nama vendor."],
    [/WORK_DONE_REQUIRED/, "Tulis pekerjaan yang sudah diselesaikan."],
    [/WORKER_REQUIRED/, "Isi nama pelaksana."],
    [/INSUFFICIENT_STOCK:(.+):([^\s:]+)/, "Stok $1 tinggal $2; tidak cukup untuk jumlah ini."],
    [/ITEM_NOT_FOUND:([^\s]+)/, "Barang $1 tidak ada di stok Engineering bulan ini."],
    [/INVALID_QTY/, "Jumlah barang harus lebih dari 0."],
    [/FORBIDDEN_STORE_ACCESS/, "Akun Anda tidak punya hak mengubah stok Engineering di Daily Inventory."],
    [/BACKDATE_GRACE_EXPIRED/, "Periode stok gudang tidak valid untuk tanggal ini. Muat ulang halaman lalu coba lagi."],
    [/FUTURE_MONTH_NOT_ALLOWED/, "Stok gudang untuk bulan depan belum dapat dibuka."],
    [/PERIOD_LOCKED|MONTH_READONLY_SHEET/, "Stok Engineering bulan ini terkunci atau masih arsip Google Sheet. Buka bulan web-nya dulu di Daily Inventory."],
    [/NEGATIVE|stok minus|negative/i, "Stok Engineering tidak cukup untuk jumlah ini."],
    [/PGRST202|could not find the function|eng_jobs.*does not exist|relation "public\.eng_/i, "Fitur Work Order dan Material Request sedang diperbarui. Hubungi admin bila pesan ini masih muncul."],
  ];
  for (const [re, msg] of rules) {
    const m = re.exec(raw);
    if (m) return msg.replace("$1", m[1] ?? "").replace("$2", m[2] ?? "");
  }
  return `Gagal menyimpan: ${raw}`;
}
