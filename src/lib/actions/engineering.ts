"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import {
  BAPP_MAX_LINES,
  BAPP_SCOPE_MAX_LEN,
  BAPP_UNIT_MAX_LEN,
  DEPT_OTHER_MAX_LEN,
  engineeringErrorMessage,
  lineTotal,
  MR_MAX_LINES,
  RAB_MAX_LINES,
  SPK_MAX_LINES,
  STOCK_MAX_ENTRIES,
  WO_DESC_MAX_LEN,
  WO_MAX_LINES,
  WO_UNIT_MAX_LEN,
  type Executor,
  type JobKind,
} from "@/lib/engineering/model";
import { ENGINEERING_BUCKET, getEngAccess } from "@/lib/engineering/queries";
import { todayISO } from "@/lib/format-date";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type EngActionResult = { ok: true; message: string; id?: string } | { ok: false; error: string };

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHOTO_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

const isValidVersion = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;

function parseStrictNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function matchesImageMagicBytes(buf: Buffer, ext: string): boolean {
  if (ext === "jpg") return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === "png") return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  if (ext === "webp") return buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}

function parseOptionalIsoDate(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  if (!ISO_DATE_RE.test(s)) return { ok: false };
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return { ok: false };
  return { ok: true, value: s };
}

const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

type MutableUser = NonNullable<Awaited<ReturnType<typeof currentUser>>> & { propertyId: string };

async function requireMutableUser(): Promise<
  { me: MutableUser; denied: null } | { me: null; denied: EngActionResult }
> {
  const me = await currentUser();
  if (!me?.propertyId) return { me: null, denied: { ok: false, error: "Silakan login terlebih dahulu." } };
  if (isReadOnlyUser(me.username)) return { me: null, denied: { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE } };
  return { me: { ...me, propertyId: me.propertyId }, denied: null };
}

function refresh(jobId?: string) {
  // The WO/RAB list is rendered inside Daily Inventory's Engineering tab.
  revalidatePath("/data-sheets");
  if (jobId) revalidatePath(`/engineering/${jobId}`);
}

function fail(message: string): EngActionResult {
  return { ok: false, error: engineeringErrorMessage(message) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The upload uses the service-role client, so it must not trust anything from the form: only Engineering accounts may
 * upload, the job must be readable by this user (RLS, same property), and stage/MR must match before storing files.
 */
async function assertCanUploadFor(
  me: { username: string; role: string; propertyId: string | null },
  jobId: string,
  mrId?: string,
): Promise<void> {
  if (isReadOnlyUser(me.username)) throw new Error(READ_ONLY_FORBIDDEN_MESSAGE);
  if (!UUID_RE.test(jobId) || (mrId !== undefined && !UUID_RE.test(mrId))) throw new Error("Pekerjaan tidak dikenali. Muat ulang halaman.");
  const access = await getEngAccess(me);
  if (!access.canEngineer) throw new Error(engineeringErrorMessage("FORBIDDEN_ENG"));
  const supabase = await createClient();
  const { data: job, error } = await supabase.from("eng_jobs").select("id, status").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle();
  if (error) throw new Error(`Pekerjaan gagal diperiksa: ${error.message}`);
  if (!job) throw new Error("Pekerjaan tidak ditemukan. Muat ulang halaman.");
  if (mrId !== undefined) {
    if (job.status !== "menunggu_acc_mr") throw new Error(engineeringErrorMessage("INVALID_STEP"));
    const { data: mr, error: mrError } = await supabase
      .from("eng_material_requests")
      .select("id, status")
      .eq("id", mrId)
      .eq("job_id", jobId)
      .maybeSingle();
    if (mrError) throw new Error(`MR gagal diperiksa: ${mrError.message}`);
    if (!mr) throw new Error("MR tidak ditemukan pada pekerjaan ini. Muat ulang halaman.");
    if (mr.status !== "menunggu_acc") throw new Error(engineeringErrorMessage("INVALID_STEP"));
  } else if (job.status !== "dikerjakan") {
    throw new Error(engineeringErrorMessage("INVALID_STEP"));
  }
}

/** Foto disimpan di bucket privat; hanya jalurnya yang masuk database. Pemanggil wajib lolos assertCanUploadFor dulu. */
async function uploadPhoto(propertyId: string, jobId: string, label: string, file: File): Promise<string> {
  if (!UUID_RE.test(jobId)) throw new Error("Pekerjaan tidak dikenali.");
  const ext = PHOTO_TYPES.get(file.type);
  if (!ext) throw new Error("Foto harus berformat JPG, PNG, atau WEBP.");
  if (file.size === 0) throw new Error("File foto kosong.");
  if (file.size > MAX_PHOTO_BYTES) throw new Error("Ukuran foto maksimal 6 MB.");
  const buf = Buffer.from(await file.arrayBuffer());
  if (!matchesImageMagicBytes(buf, ext)) throw new Error("Isi berkas tidak sesuai format JPG, PNG, atau WEBP.");
  const path = `${propertyId}/${jobId}/${label}-${randomUUID()}.${ext}`;
  const { error } = await createAdminClient()
    .storage.from(ENGINEERING_BUCKET)
    .upload(path, buf, { contentType: file.type, upsert: false });
  if (error) throw new Error(`Foto gagal diunggah: ${error.message}`);
  return path;
}

async function removePhotos(paths: string[]) {
  if (paths.length === 0) return;
  const { error } = await createAdminClient().storage.from(ENGINEERING_BUCKET).remove(paths);
  // Foto yatim hanya memakan ruang; galat penyimpanan utama sudah dilaporkan ke pemakai.
  if (error) console.warn(`[engineering] foto yatim gagal dihapus: ${error.message}`);
}

const photoFrom = (formData: FormData, key: string): File | null => {
  const v = formData.get(key);
  return v instanceof File && v.size > 0 ? v : null;
};

export async function createEngJob(kind: JobKind, payload: Record<string, unknown>): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  const access = await getEngAccess(me);
  if (kind === "wo" ? !access.canCreateWo : !access.canEngineer) return fail("FORBIDDEN_ENG");
  const today = todayISO();
  const parsedDate = parseOptionalIsoDate(payload.jobDate);
  if (!parsedDate.ok) return fail("INVALID_DATE");
  const jobDate = parsedDate.value ?? today;
  if (jobDate > today) return fail("FUTURE_DATE_NOT_ALLOWED");
  const dept = typeof payload.department === "string" ? payload.department.trim().toUpperCase() : "";
  const deptOtherRaw = typeof payload.departmentOther === "string" ? payload.departmentOther.trim() : "";
  if (dept === "OTHER") {
    if (!deptOtherRaw) return fail("DEPARTMENT_OTHER_REQUIRED");
    if (deptOtherRaw.length > DEPT_OTHER_MAX_LEN) return fail("TEXT_TOO_LONG:departmentOther");
  }
  const normalizedDepartmentOther = dept === "OTHER" ? deptOtherRaw : "";

  let normalizedDueDate: string | undefined;
  let normalizedWoLines: { description: string; quantity: number; unit: string; unitPrice: number }[] | undefined;
  if (kind === "wo" && payload.lines !== undefined && payload.lines !== null) {
    if (!Array.isArray(payload.lines)) return fail("LINES_REQUIRED");
    if (payload.lines.length > WO_MAX_LINES) return fail("TOO_MANY_LINES");
    normalizedWoLines = [];
    for (let i = 0; i < payload.lines.length; i++) {
      const l = payload.lines[i] as Record<string, unknown> | null;
      const desc = typeof l?.description === "string" ? l.description.trim() : "";
      const unit = typeof l?.unit === "string" ? l.unit.trim() : "";
      const qty = parseStrictNumber(l?.quantity);
      const rawPrice = l?.unitPrice;
      const price = rawPrice === undefined || rawPrice === null || (typeof rawPrice === "string" && rawPrice.trim() === "") ? 0 : parseStrictNumber(rawPrice);
      if (!desc || !unit) return fail(`LINE_INCOMPLETE:${i + 1}`);
      if (desc.length > WO_DESC_MAX_LEN) return fail("TEXT_TOO_LONG:description");
      if (unit.length > WO_UNIT_MAX_LEN) return fail("TEXT_TOO_LONG:unit");
      if (qty === null || qty <= 0 || price === null || price < 0) {
        return fail(`LINE_NEGATIVE:${i + 1}`);
      }
      normalizedWoLines.push({ description: desc, quantity: qty, unit, unitPrice: price });
    }
  } else if (kind === "rab") {
    const parsedDue = parseOptionalIsoDate(payload.dueDate);
    if (!parsedDue.ok) return fail("INVALID_DATE");
    if (parsedDue.value && parsedDue.value < jobDate) return fail("DUE_BEFORE_START");
    normalizedDueDate = parsedDue.value ?? "";
    const lines = payload.lines;
    if (!Array.isArray(lines) || lines.length === 0) return fail("LINES_REQUIRED");
    if (lines.length > RAB_MAX_LINES) return fail("TOO_MANY_LINES");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] as Record<string, unknown> | null;
      const vol = parseStrictNumber(l?.volume);
      const price = parseStrictNumber(l?.unitPrice);
      if (vol === null || vol <= 0 || price === null || price < 0) {
        return fail(`LINE_NEGATIVE:${i + 1}`);
      }
    }
  }
  const normalizedPayload = {
    ...payload,
    departmentOther: normalizedDepartmentOther,
    jobDate,
    ...(normalizedDueDate !== undefined ? { dueDate: normalizedDueDate } : {}),
    ...(normalizedWoLines !== undefined ? { lines: normalizedWoLines } : {}),
  };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_create_job", { p_kind: kind, p_payload: normalizedPayload });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(res.id);
  return { ok: true, id: res.id, message: `${kind === "wo" ? "WO" : "RAB"} ${res.number} tersimpan.` };
}

export async function receiveEngJob(jobId: string, version: number): Promise<EngActionResult> {
  const { denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_receive_job", { p_job: jobId, p_version: version });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "WO diterima. Langkah berikutnya: cek stok gudang Engineering." };
}

export async function startEngWork(jobId: string, version: number, executor: Executor): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const supabase = await createClient();
  let switchingFromVendor = false;
  if (executor === "sendiri") {
    const [{ data: jobRow, error: jobErr }, { data: spkRows, error: spkErr }] = await Promise.all([
      supabase.from("eng_jobs").select("status, executor").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle(),
      supabase.from("eng_spk").select("id").eq("job_id", jobId),
    ]);
    if (jobErr) return fail(jobErr.message);
    if (spkErr) return fail(spkErr.message);
    if ((spkRows ?? []).length > 0) return fail("SPK_EXISTS");
    switchingFromVendor = jobRow?.status === "dikerjakan" && jobRow?.executor === "vendor";
  }
  const { error } = await supabase.rpc("eng_start_work", { p_job: jobId, p_version: version, p_executor: executor });
  if (error) {
    if (switchingFromVendor && /INVALID_STEP/.test(error.message)) {
      return { ok: false, error: "Pembatalan pilihan vendor membutuhkan migrasi 0102_engineering_logic_fixes.sql di database." };
    }
    return fail(error.message);
  }
  refresh(jobId);
  return { ok: true, message: executor === "vendor" ? "Pekerjaan diserahkan ke vendor. Buat SPK sebelum BAPP." : "Pekerjaan dikerjakan oleh tim Engineering." };
}

export async function consumeEngStock(jobId: string, version: number, entries: { itemCode: string; qty: number }[]): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");
  if (entries.length === 0) return { ok: false, error: "Pilih minimal satu barang." };
  if (entries.length > STOCK_MAX_ENTRIES) return fail("TOO_MANY_ENTRIES");

  // Gabungkan itemCode ganda agar batas stok diperiksa terhadap total jumlah yang diambil.
  const merged = new Map<string, number>();
  for (const e of entries) {
    const code = e.itemCode.trim();
    if (!code || !Number.isFinite(e.qty) || e.qty <= 0) return fail("INVALID_QTY");
    merged.set(code, (merged.get(code) ?? 0) + e.qty);
  }
  const aggregated = [...merged.entries()].map(([itemCode, qty]) => ({ itemCode, qty }));

  const supabase = await createClient();
  const { data: job, error: jobErr } = await supabase.from("eng_jobs").select("kind, status").eq("id", jobId).maybeSingle();
  if (jobErr) return fail(jobErr.message);
  if (!job) return fail("JOB_NOT_FOUND");
  if (job.kind !== "wo") return fail("RAB_STOCK_NOT_ALLOWED");

  const month = `${todayISO().slice(0, 7)}-01`;
  const { data: stockRows, error: stockErr } = await supabase
    .from("sheet_hk_items")
    .select("item_code, item_name, stock_akhir")
    .eq("property_id", me.propertyId!)
    .eq("store", "eng")
    .eq("period_month", month)
    .in("item_code", aggregated.map((a) => a.itemCode));
  if (stockErr) return fail(stockErr.message);
  const byCode = new Map((stockRows ?? []).map((r) => [r.item_code as string, { name: String(r.item_name ?? r.item_code), stock: Number(r.stock_akhir ?? 0) }]));
  for (const req of aggregated) {
    const row = byCode.get(req.itemCode);
    if (row && row.stock < req.qty) {
      return fail(`INSUFFICIENT_STOCK:${row.name}:${row.stock}`);
    }
  }

  const { error } = await supabase.rpc("eng_use_stock", { p_job: jobId, p_version: version, p_entries: aggregated });
  if (error) return fail(error.message);
  // Stok Engineering di Daily Inventory ikut berubah.
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(me.propertyId!));
  revalidatePath("/data-sheets");
  refresh(jobId);
  return { ok: true, message: `${aggregated.length} barang dipakai dari gudang Engineering. Stok Daily Inventory sudah berkurang.` };
}

export async function createEngMr(jobId: string, version: number, payload: Record<string, unknown>): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");
  if (Array.isArray(payload.lines) && payload.lines.length > MR_MAX_LINES) return fail("TOO_MANY_LINES");
  const today = todayISO();
  const parsedDate = parseOptionalIsoDate(payload.mrDate);
  if (!parsedDate.ok) return fail("INVALID_DATE");
  const mrDate = parsedDate.value ?? today;
  if (mrDate > today) return fail("FUTURE_DATE_NOT_ALLOWED");
  const supabase = await createClient();
  const { data: job, error: jobErr } = await supabase
    .from("eng_jobs")
    .select("job_date")
    .eq("id", jobId)
    .eq("property_id", me.propertyId!)
    .maybeSingle();
  if (jobErr) return fail(jobErr.message);
  if (!job) return fail("JOB_NOT_FOUND");
  if (mrDate < String(job.job_date)) return fail("MR_BEFORE_JOB");

  const { data, error } = await supabase.rpc("eng_create_mr", {
    p_job: jobId,
    p_version: version,
    p_payload: { ...payload, mrDate },
  });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(jobId);
  return { ok: true, id: res.id, message: `MR ${res.number} tersimpan. Cetak lalu mintakan tanda tangan GM dan direksi.` };
}

/** Pressing the button is the record that GM and directors signed the paper MR; no photo (owner, 7 Dec 2026). */
export async function approveEngMr(mrId: string, jobId: string): Promise<EngActionResult> {
  const { denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(mrId) || !UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_mr_approved", { p_mr: mrId, p_photo_path: null });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "MR ditandai sudah di-ACC. Tahap berikutnya: menunggu barang." };
}

export async function markEngMrArrived(mrId: string, jobId: string): Promise<EngActionResult> {
  const { denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(mrId) || !UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_mr_arrived", { p_mr: mrId });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "Barang sudah datang. Pekerjaan dilanjutkan." };
}

export async function createEngSpk(jobId: string, version: number, payload: Record<string, unknown>): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");
  if (Array.isArray(payload.lines) && payload.lines.length > SPK_MAX_LINES) return fail("TOO_MANY_LINES");

  const today = todayISO();
  const parsedDate = parseOptionalIsoDate(payload.spkDate);
  if (!parsedDate.ok) return fail("INVALID_DATE");
  const spkDate = parsedDate.value ?? today;
  if (spkDate > today) return fail("FUTURE_DATE_NOT_ALLOWED");

  const workDays = parseStrictNumber(payload.workDays);
  const paymentDays = parseStrictNumber(payload.paymentDays);
  if (workDays === null || !Number.isInteger(workDays) || workDays < 1 || workDays > 365) return fail("INVALID_WORK_DAYS");
  if (paymentDays === null || !Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 365) return fail("INVALID_PAYMENT_DAYS");

  const supabase = await createClient();
  const { data: job, error: jobErr } = await supabase
    .from("eng_jobs")
    .select("kind, status, job_date")
    .eq("id", jobId)
    .eq("property_id", me.propertyId!)
    .maybeSingle();
  if (jobErr) return fail(jobErr.message);
  if (!job) return fail("JOB_NOT_FOUND");
  const spkAllowed =
    (job.kind === "wo" && job.status === "diterima") || job.status === "menunggu_barang" || job.status === "dikerjakan";
  if (!spkAllowed) return fail("INVALID_STEP");
  if (spkDate < String(job.job_date)) return fail("SPK_BEFORE_JOB");

  const { data, error } = await supabase.rpc("eng_create_spk", {
    p_job: jobId,
    p_version: version,
    p_payload: { ...payload, spkDate, workDays, paymentDays },
  });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(jobId);
  return { ok: true, id: res.id, message: `SPK ${res.number} tersimpan.` };
}

export async function createEngBapp(formData: FormData): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  const jobId = String(formData.get("jobId") ?? "");
  const version = Number(formData.get("version"));
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");

  const today = todayISO();
  const parsedDate = parseOptionalIsoDate(formData.get("completedDate"));
  if (!parsedDate.ok) return fail("INVALID_DATE");
  const completedDate = parsedDate.value ?? today;
  if (completedDate > today) return fail("FUTURE_DATE_NOT_ALLOWED");

  const uploaded: string[] = [];
  let lines: unknown = undefined;
  const linesJson = formData.get("lines");
  if (typeof linesJson === "string" && linesJson) {
    try {
      lines = JSON.parse(linesJson);
    } catch {
      return { ok: false, error: "Rincian biaya tidak terbaca. Muat ulang halaman, lalu coba lagi." };
    }
  }

  const text = (key: string) => String(formData.get(key) ?? "");
  const workDone = text("workDone");
  const workerName = text("workerName");
  const makerName = text("makerName");
  const makerTitle = text("makerTitle");
  const checkerName = text("checkerName");
  const checkerTitle = text("checkerTitle");
  const managerName = text("managerName");
  const managerTitle = text("managerTitle");
  if (workDone.trim().length < 3) return fail("WORK_DONE_REQUIRED");
  if (workDone.trim().length > 2000) return fail("TEXT_TOO_LONG:workDone");
  if (!workerName.trim()) return fail("WORKER_REQUIRED");
  if (workerName.trim().length > 120) return fail("TEXT_TOO_LONG:workerName");
  if (
    makerName.trim().length > 120 ||
    checkerName.trim().length > 120 ||
    managerName.trim().length > 120 ||
    makerTitle.trim().length > 80 ||
    checkerTitle.trim().length > 80 ||
    managerTitle.trim().length > 80
  ) {
    return fail("TEXT_TOO_LONG:signer");
  }

  const supabase = await createClient();
  const [{ data: job, error: jobErr }, { data: spkRows, error: spkErr }, { data: mrRows, error: mrErr }] = await Promise.all([
    supabase.from("eng_jobs").select("status, job_date, executor, version").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle(),
    supabase.from("eng_spk").select("id, spk_date, eng_spk_lines(quantity, unit_price)").eq("job_id", jobId),
    supabase.from("eng_material_requests").select("mr_date, status").eq("job_id", jobId),
  ]);
  if (jobErr) return fail(jobErr.message);
  if (spkErr) return fail(spkErr.message);
  if (mrErr) return fail(mrErr.message);
  if (!job) return fail("JOB_NOT_FOUND");
  if (typeof job.version === "number" && job.version !== version) return fail("JOB_CONFLICT");
  if (job.status !== "dikerjakan") return fail("INVALID_STEP");
  const mrs = (mrRows ?? []) as { mr_date: string; status: string }[];
  if (mrs.some((m) => m.status !== "barang_datang")) return fail("MR_STILL_OPEN");
  const spks = (spkRows ?? []) as { id: string; spk_date: string; eng_spk_lines?: { quantity: unknown; unit_price: unknown }[] }[];
  if (job.executor === "vendor" && spks.length === 0) return fail("SPK_REQUIRED");
  if (completedDate < String(job.job_date)) return fail("BAPP_BEFORE_JOB");
  let latestSpkDate: string | null = null;
  for (const s of spks) {
    if (s.spk_date && (!latestSpkDate || s.spk_date > latestSpkDate)) latestSpkDate = s.spk_date;
  }
  if (latestSpkDate && completedDate < latestSpkDate) return fail("BAPP_BEFORE_SPK");
  let latestMrDate: string | null = null;
  for (const m of mrs) {
    if (m.mr_date && (!latestMrDate || m.mr_date > latestMrDate)) latestMrDate = m.mr_date;
  }
  if (latestMrDate && completedDate < latestMrDate) return fail("BAPP_BEFORE_MR");

  let effectiveTotal = 0;
  if (spks.length > 0) {
    effectiveTotal = spks.reduce(
      (total, s) =>
        total +
        (s.eng_spk_lines ?? []).reduce(
          (sum, l) => sum + lineTotal({ quantity: Number(l.quantity ?? 0), unitPrice: Number(l.unit_price ?? 0) }),
          0,
        ),
      0,
    );
  } else if (lines !== undefined) {
    if (!Array.isArray(lines)) return fail("LINES_REQUIRED");
    if (lines.length > BAPP_MAX_LINES) return fail("TOO_MANY_LINES");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] as Record<string, unknown> | null;
      const scope = typeof l?.scope === "string" ? l.scope.trim() : "";
      const unit = typeof l?.unit === "string" ? l.unit.trim() : "";
      const qty = parseStrictNumber(l?.quantity);
      const price = parseStrictNumber(l?.unitPrice);
      if (!scope || !unit) return fail(`LINE_INCOMPLETE:${i + 1}`);
      if (scope.length > BAPP_SCOPE_MAX_LEN) return fail("TEXT_TOO_LONG:scope");
      if (unit.length > BAPP_UNIT_MAX_LEN) return fail("TEXT_TOO_LONG:unit");
      if (qty === null || qty <= 0 || price === null || price < 0) return fail(`LINE_NEGATIVE:${i + 1}`);
      effectiveTotal += lineTotal({ quantity: qty, unitPrice: price });
    }
  }

  const payload: Record<string, unknown> = {
    completedDate,
    workDone,
    workerName,
    pph23: effectiveTotal > 0 && formData.get("pph23") === "true",
    makerName,
    makerTitle,
    checkerName,
    checkerTitle,
    managerName,
    managerTitle,
    // Bila pekerjaan punya SPK, database menyalin rincian dari SPK dan mengabaikan baris ini.
    ...(lines !== undefined ? { lines } : {}),
  };
  try {
    if (photoFrom(formData, "photoBefore") || photoFrom(formData, "photoAfter")) await assertCanUploadFor(me, jobId);
    for (const key of ["photoBefore", "photoAfter"] as const) {
      const file = photoFrom(formData, key);
      if (file) {
        const path = await uploadPhoto(me.propertyId!, jobId, key === "photoBefore" ? "bapp-sebelum" : "bapp-sesudah", file);
        uploaded.push(path);
        payload[`${key}Path`] = path;
      }
    }
  } catch (e) {
    await removePhotos(uploaded);
    return { ok: false, error: (e as Error).message };
  }
  const { data, error } = await supabase.rpc("eng_create_bapp", { p_job: jobId, p_version: version, p_payload: payload });
  if (error) {
    await removePhotos(uploaded);
    return fail(error.message);
  }
  const res = data as { id: string; number: string };
  refresh(jobId);
  return { ok: true, id: res.id, message: `BAPP ${res.number} tersimpan. Pekerjaan selesai.` };
}

export async function setEngUserAccess(input: {
  username: string;
  canCreateWo: boolean;
  canEngineer: boolean;
  canView: boolean;
}): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (me.role !== "admin") return { ok: false, error: "Hanya admin yang bisa mengatur hak akses." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_set_user_access", {
    p_username: input.username,
    p_can_create_wo: input.canCreateWo,
    p_can_engineer: input.canEngineer,
    p_can_view: input.canView || input.canCreateWo || input.canEngineer,
  });
  if (error) return fail(error.message);
  revalidatePath("/pengaturan");
  revalidatePath("/data-sheets");
  revalidatePath("/engineering");
  revalidatePath("/engineering/baru");
  revalidatePath("/", "layout");
  return { ok: true, message: `Hak akses ${input.username} tersimpan.` };
}
