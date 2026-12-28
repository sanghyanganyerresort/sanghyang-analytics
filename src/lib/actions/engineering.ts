"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { canAccessSettings, canManageDeptMaterialRequest, canRequestWorkOrder, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { CACHE_TAGS, INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import {
  BAPP_MAX_LINES,
  BAPP_SCOPE_MAX_LEN,
  BAPP_UNIT_MAX_LEN,
  bappMaterialLines,
  checkMaterialPrices,
  DEPARTMENTS,
  DEPT_OTHER_MAX_LEN,
  ENG_DB_UPDATE_MISSING_MESSAGE,
  engineeringErrorMessage,
  isMissingDbFunction,
  isValidNormalDays,
  lineTotal,
  MR_DESC_MAX_LEN,
  MR_MAX_LINES,
  MR_UNIT_MAX_LEN,
  MY_MATERIAL_REQUESTS_HREF,
  hasWorkRecord,
  MY_WORK_ORDERS_HREF,
  normalizeNoMaterialReason,
  RAB_MAX_LINES,
  SPK_MAX_LINES,
  STOCK_MAX_ENTRIES,
  type Executor,
  type JobKind,
} from "@/lib/engineering/model";
import { ENGINEERING_BUCKET, getEngAccess } from "@/lib/engineering/queries";
import { deleteDriveItems, isGoogleDriveBappConfigured, uploadBappPhotosToGoogleDrive } from "@/lib/engineering/gdrive";
import { todayISO } from "@/lib/format-date";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type EngActionResult = { ok: true; message: string; id?: string; number?: string } | { ok: false; error: string };

const VALID_DEPARTMENT_SET: ReadonlySet<string> = new Set(DEPARTMENTS.map((d) => d.id));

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

function parseJsonField(formData: FormData, key: string): { ok: true; value: unknown } | { ok: false } {
  const raw = formData.get(key);
  if (typeof raw !== "string" || !raw) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

/** Same rules as eng_create_bapp per line; returns the rounded total, or the error code for the first bad line. */
function checkBappLines(lines: unknown): number | string {
  if (!Array.isArray(lines)) return "LINES_REQUIRED";
  if (lines.length > BAPP_MAX_LINES) return "TOO_MANY_LINES";
  let total = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as Record<string, unknown> | null;
    const scope = typeof l?.scope === "string" ? l.scope.trim() : "";
    const unit = typeof l?.unit === "string" ? l.unit.trim() : "";
    const qty = parseStrictNumber(l?.quantity);
    const price = parseStrictNumber(l?.unitPrice);
    if (!scope || !unit) return `LINE_INCOMPLETE:${i + 1}`;
    if (scope.length > BAPP_SCOPE_MAX_LEN) return "TEXT_TOO_LONG:scope";
    if (unit.length > BAPP_UNIT_MAX_LEN) return "TEXT_TOO_LONG:unit";
    if (qty === null || qty <= 0 || price === null || price < 0) return `LINE_NEGATIVE:${i + 1}`;
    total += lineTotal({ quantity: qty, unitPrice: price });
  }
  return total;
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
  invalidateTags([CACHE_TAGS.knowledgeGraph]);
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/data-sheets");
  revalidatePath("/knowledge-graph");
  // The requester follows status and Tgl Terima on Riwayat WO.
  revalidatePath(MY_WORK_ORDERS_HREF);
  revalidatePath(MY_MATERIAL_REQUESTS_HREF);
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

async function validatePhotoFile(file: File): Promise<{ ext: "jpg" | "png" | "webp"; contentType: string; buf: Buffer }> {
  const ext = PHOTO_TYPES.get(file.type) as "jpg" | "png" | "webp" | undefined;
  if (!ext) throw new Error("Foto harus berformat JPG, PNG, atau WEBP.");
  if (file.size === 0) throw new Error("File foto kosong.");
  if (file.size > MAX_PHOTO_BYTES) throw new Error("Ukuran foto maksimal 6 MB.");
  const buf = Buffer.from(await file.arrayBuffer());
  if (!matchesImageMagicBytes(buf, ext)) throw new Error("Isi berkas tidak sesuai format JPG, PNG, atau WEBP.");
  return { ext, contentType: file.type, buf };
}

/** Foto disimpan di bucket privat Supabase; hanya jalurnya yang masuk database. Pemanggil wajib lolos assertCanUploadFor dulu. */
async function uploadPhoto(propertyId: string, jobId: string, label: string, file: File): Promise<string> {
  if (!UUID_RE.test(jobId)) throw new Error("Pekerjaan tidak dikenali.");
  const { ext, contentType, buf } = await validatePhotoFile(file);
  const path = `${propertyId}/${jobId}/${label}-${randomUUID()}.${ext}`;
  const { error } = await createAdminClient()
    .storage.from(ENGINEERING_BUCKET)
    .upload(path, buf, { contentType, upsert: false });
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
  const rawDept = payload.department;
  if (rawDept !== undefined && rawDept !== null && typeof rawDept !== "string") {
    return fail("DEPARTMENT_REQUIRED");
  }
  const dept = typeof rawDept === "string" ? rawDept.trim().toUpperCase() : "";
  if (kind === "wo" ? !VALID_DEPARTMENT_SET.has(dept) : Boolean(dept) && !VALID_DEPARTMENT_SET.has(dept)) {
    return fail("DEPARTMENT_REQUIRED");
  }
  const deptOtherRaw = typeof payload.departmentOther === "string" ? payload.departmentOther.trim() : "";
  if (dept === "OTHER") {
    if (!deptOtherRaw) return fail("DEPARTMENT_OTHER_REQUIRED");
    if (deptOtherRaw.length > DEPT_OTHER_MAX_LEN) return fail("TEXT_TOO_LONG:departmentOther");
  }
  const normalizedDepartmentOther = dept === "OTHER" ? deptOtherRaw : "";

  let normalizedDueDate: string | undefined;
  if (kind === "rab") {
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
  // Peminta WO (semua akun non-baca-saja) tidak menulis rincian barang berharga; barang dan biaya dicatat
  // Engineering lewat MR, SPK, dan BAPP. Rincian dari klien lama atau panggilan langsung dibuang di sini.
  const requestPayload = kind === "wo" ? Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "lines" && key !== "normalDays")) : payload;
  let normalDays: number | undefined;
  if (kind === "wo" && payload.classification === "normal" && payload.normalDays !== undefined && payload.normalDays !== null) {
    const days = Number(payload.normalDays);
    if (!isValidNormalDays(days)) return fail("INVALID_NORMAL_DAYS");
    normalDays = days;
  }
  const normalizedPayload = {
    ...requestPayload,
    ...(dept || "department" in requestPayload ? { department: dept } : {}),
    departmentOther: normalizedDepartmentOther,
    jobDate,
    ...(normalizedDueDate !== undefined ? { dueDate: normalizedDueDate } : {}),
    ...(normalDays !== undefined ? { normalDays } : {}),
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

/**
 * Hanya untuk WO lama yang tercatat vendor tanpa SPK: kembalikan ke dikerjakan sendiri. Mulai sendiri atau serahkan ke
 * vendor tanpa dokumen ditutup (pemilik, 11 Des 2026); vendor lewat SPK, tanpa barang lewat startEngWorkWithoutMaterial.
 */
export async function startEngWork(jobId: string, version: number, executor: Executor): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  if (executor !== "sendiri") return fail("VENDOR_NEEDS_SPK");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");
  const supabase = await createClient();
  const [{ data: jobRow, error: jobErr }, { data: spkRows, error: spkErr }] = await Promise.all([
    supabase.from("eng_jobs").select("status, executor").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle(),
    supabase.from("eng_spk").select("id").eq("job_id", jobId),
  ]);
  if (jobErr) return fail(jobErr.message);
  if (spkErr) return fail(spkErr.message);
  if ((spkRows ?? []).length > 0) return fail("SPK_EXISTS");
  if (!jobRow) return fail("JOB_NOT_FOUND");
  if (jobRow.status === "diterima") return fail("NEEDS_MATERIAL_OR_REASON");
  if (jobRow.status !== "dikerjakan" || jobRow.executor !== "vendor") return fail("INVALID_STEP");
  const { error } = await supabase.rpc("eng_start_work", { p_job: jobId, p_version: version, p_executor: executor });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "Pekerjaan dikerjakan oleh tim Engineering." };
}

/**
 * "Tidak perlu barang: langsung dikerjakan" (pemilik, 11 Des 2026): WO diterima pindah ke dikerjakan oleh tim sendiri
 * dengan alasan tertulis di riwayat. Alasan ini juga yang membuka BAPP untuk WO tanpa stok, MR, atau SPK.
 */
export async function startEngWorkWithoutMaterial(jobId: string, version: number, reason: string): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!UUID_RE.test(jobId)) return fail("JOB_NOT_FOUND");
  if (!isValidVersion(version)) return fail("JOB_CONFLICT");
  const access = await getEngAccess(me);
  if (!access.canEngineer) return fail("FORBIDDEN_ENG");
  const parsed = normalizeNoMaterialReason(reason);
  if (!parsed.ok) return fail(parsed.code);
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_start_without_material", { p_job: jobId, p_version: version, p_reason: parsed.reason });
  if (isMissingDbFunction(error, "eng_start_without_material")) return { ok: false, error: ENG_DB_UPDATE_MISSING_MESSAGE };
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "WO dikerjakan tim Engineering tanpa barang. Alasannya tercatat di riwayat." };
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
  return { ok: true, id: res.id, number: res.number, message: `MR ${res.number} tersimpan. Cetak lalu mintakan tanda tangan GM dan direksi.` };
}

/**
 * Membuat Material Request (MR) mandiri dari departemen mana pun tanpa harus membuat WO lebih dulu
 * (keputusan pemilik 16 Des 2026; dijaga RPC `eng_create_dept_mr` di migrasi 0132).
 */
export async function createDeptMaterialRequest(payload: {
  department: string;
  departmentOther?: string;
  mrDate: string;
  requestedBy: string;
  checkedBy?: string;
  location?: string;
  purpose?: string;
  lines: Array<{ description: string; artNo?: string; quantity: number; unit: string }>;
}): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!canRequestWorkOrder(me.username)) return fail("FORBIDDEN_ENG");

  const department = typeof payload.department === "string" ? payload.department.trim().toUpperCase() : "";
  if (!VALID_DEPARTMENT_SET.has(department)) return fail("DEPARTMENT_REQUIRED");
  const deptOtherRaw = typeof payload.departmentOther === "string" ? payload.departmentOther.trim() : "";
  if (department === "OTHER") {
    if (!deptOtherRaw) return fail("DEPARTMENT_OTHER_REQUIRED");
    if (deptOtherRaw.length > DEPT_OTHER_MAX_LEN) return fail("TEXT_TOO_LONG:departmentOther");
  }
  const departmentOther = department === "OTHER" ? deptOtherRaw : "";

  const today = todayISO();
  const parsedDate = parseOptionalIsoDate(payload.mrDate);
  if (!parsedDate.ok) return fail("INVALID_DATE");
  const mrDate = parsedDate.value ?? today;
  if (mrDate > today) return fail("FUTURE_DATE_NOT_ALLOWED");

  const requestedBy = typeof payload.requestedBy === "string" ? payload.requestedBy.trim() : "";
  if (!requestedBy) return fail("REQUESTED_BY_REQUIRED");
  if (requestedBy.length > 120) return fail("TEXT_TOO_LONG:requestedBy");

  const checkedBy = typeof payload.checkedBy === "string" ? payload.checkedBy.trim() : "";
  if (checkedBy.length > 120) return fail("TEXT_TOO_LONG:checkedBy");
  const location = typeof payload.location === "string" ? payload.location.trim() : "";
  if (location.length > 200) return fail("TEXT_TOO_LONG:location");
  const purpose = typeof payload.purpose === "string" ? payload.purpose.trim() : "";
  if (purpose.length > 1000) return fail("TEXT_TOO_LONG:purpose");

  if (!Array.isArray(payload.lines) || payload.lines.length === 0) return fail("LINES_REQUIRED");
  if (payload.lines.length > MR_MAX_LINES) return fail("TOO_MANY_LINES");

  const normalizedLines: Array<{ description: string; artNo: string; quantity: number; unit: string }> = [];
  for (let i = 0; i < payload.lines.length; i++) {
    const line = payload.lines[i];
    const description = typeof line?.description === "string" ? line.description.trim() : "";
    const artNo = typeof line?.artNo === "string" ? line.artNo.trim() : "";
    const unit = typeof line?.unit === "string" ? line.unit.trim() : "";
    const quantity = parseStrictNumber(line?.quantity);
    if (!description || !unit) return fail(`LINE_INCOMPLETE:${i + 1}`);
    if (description.length > MR_DESC_MAX_LEN) return fail("TEXT_TOO_LONG:description");
    if (artNo.length > 40) return fail("TEXT_TOO_LONG:artNo");
    if (unit.length > MR_UNIT_MAX_LEN) return fail("TEXT_TOO_LONG:unit");
    if (quantity === null || quantity <= 0) return fail(`LINE_NEGATIVE:${i + 1}`);
    normalizedLines.push({ description, artNo, quantity, unit });
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_create_dept_mr", {
    p_payload: {
      department,
      departmentOther,
      mrDate,
      requestedBy,
      checkedBy,
      location,
      purpose,
      lines: normalizedLines,
    },
  });
  if (isMissingDbFunction(error, "eng_create_dept_mr")) {
    return { ok: false, error: "Fitur buat MR semua departemen sedang menunggu pembaruan database. Hubungi admin." };
  }
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  invalidateTags([CACHE_TAGS.knowledgeGraph]);
  clearKnowledgeGraphGroundingMemo();
  revalidatePath(MY_MATERIAL_REQUESTS_HREF);
  revalidatePath("/data-sheets");
  revalidatePath("/pantauan-harian");
  revalidatePath("/knowledge-graph");
  return { ok: true, id: res.id, number: res.number, message: `MR ${res.number} berhasil dibuat.` };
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

/** Menandai MR mandiri departemen sudah di-ACC (khusus trian, awi, hera, demon, farras, dan admin non-baca-saja). */
export async function approveDeptMr(mrId: string): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!canManageDeptMaterialRequest(me.username) && !(me.role === "admin" && canAccessSettings(me.username))) {
    return fail("FORBIDDEN_ENG");
  }
  if (!UUID_RE.test(mrId)) return fail("MR_NOT_FOUND");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_dept_mr_approved", { p_mr: mrId });
  if (isMissingDbFunction(error, "eng_dept_mr_approved")) {
    return { ok: false, error: "Fitur lanjutan MR departemen sedang menunggu pembaruan database. Hubungi admin." };
  }
  if (error) return fail(error.message);
  const res = data as { id?: string; number?: string } | null;
  invalidateTags([CACHE_TAGS.knowledgeGraph]);
  clearKnowledgeGraphGroundingMemo();
  revalidatePath(MY_MATERIAL_REQUESTS_HREF);
  revalidatePath("/pantauan-harian");
  revalidatePath("/data-sheets");
  revalidatePath("/knowledge-graph");
  return {
    ok: true,
    id: res?.id ?? mrId,
    number: res?.number,
    message: res?.number ? `MR ${res.number} ditandai sudah di-ACC.` : "MR ditandai sudah di-ACC.",
  };
}

/** Menandai barang MR mandiri departemen sudah datang (khusus trian, awi, hera, demon, farras, dan admin non-baca-saja). */
export async function markDeptMrArrived(mrId: string): Promise<EngActionResult> {
  const { me, denied } = await requireMutableUser();
  if (denied) return denied;
  if (!canManageDeptMaterialRequest(me.username) && !(me.role === "admin" && canAccessSettings(me.username))) {
    return fail("FORBIDDEN_ENG");
  }
  if (!UUID_RE.test(mrId)) return fail("MR_NOT_FOUND");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_dept_mr_arrived", { p_mr: mrId });
  if (isMissingDbFunction(error, "eng_dept_mr_arrived")) {
    return { ok: false, error: "Fitur lanjutan MR departemen sedang menunggu pembaruan database. Hubungi admin." };
  }
  if (error) return fail(error.message);
  const res = data as { id?: string; number?: string } | null;
  invalidateTags([CACHE_TAGS.knowledgeGraph]);
  clearKnowledgeGraphGroundingMemo();
  revalidatePath(MY_MATERIAL_REQUESTS_HREF);
  revalidatePath("/pantauan-harian");
  revalidatePath("/data-sheets");
  revalidatePath("/knowledge-graph");
  return {
    ok: true,
    id: res?.id ?? mrId,
    number: res?.number,
    message: res?.number ? `Barang MR ${res.number} ditandai sudah datang.` : "Barang MR ditandai sudah datang.",
  };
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
  let uploadedDriveIds: string[] = [];
  const parsedLines = parseJsonField(formData, "lines");
  if (!parsedLines.ok) return { ok: false, error: "Rincian biaya tidak terbaca. Muat ulang halaman, lalu coba lagi." };
  const lines = parsedLines.value;
  // With an SPK, the hotel's own materials (Engineering store and arrived MRs) are listed by the database itself; the
  // form only sends their unit prices keyed by stock item or MR line (owner, 11 Dec 2026).
  const parsedMaterial = parseJsonField(formData, "materialPrices");
  if (!parsedMaterial.ok) return { ok: false, error: "Harga barang tidak terbaca. Muat ulang halaman, lalu coba lagi." };
  const materialPrices = parsedMaterial.value;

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
  const [{ data: job, error: jobErr }, { data: spkRows, error: spkErr }, { data: mrRows, error: mrErr }, { data: usageRows, error: usageErr }] =
    await Promise.all([
      // "*" keeps this readable on a database without 0119 (no_material_reason), where the gate below then needs stock, MR, or SPK.
      supabase.from("eng_jobs").select("*").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle(),
      supabase.from("eng_spk").select("id, spk_date, eng_spk_lines(quantity, unit_price)").eq("job_id", jobId),
      supabase
        .from("eng_material_requests")
        .select("id, mr_date, status, created_at, eng_mr_lines(id, line_no, description, quantity, unit)")
        .eq("job_id", jobId),
      supabase
        .from("eng_stock_usage")
        .select("id, item_code, item_name, unit, quantity, created_at")
        .eq("job_id", jobId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
    ]);
  if (jobErr) return fail(jobErr.message);
  if (spkErr) return fail(spkErr.message);
  if (mrErr) return fail(mrErr.message);
  if (usageErr) return fail(usageErr.message);
  if (!job) return fail("JOB_NOT_FOUND");
  if (typeof job.version === "number" && job.version !== version) return fail("JOB_CONFLICT");
  if (job.status !== "dikerjakan") return fail("INVALID_STEP");
  type MrRow = {
    id?: string;
    mr_date: string;
    status: string;
    created_at?: string;
    eng_mr_lines?: { id?: string; line_no?: number; description: string; quantity: unknown; unit: string }[] | null;
  };
  const mrs = (mrRows ?? []) as MrRow[];
  if (mrs.some((m) => m.status !== "barang_datang")) return fail("MR_STILL_OPEN");
  const usage = (usageRows ?? []) as { id?: string; item_code: string; item_name: string; unit: string | null; quantity: unknown; created_at?: string }[];
  const spks = (spkRows ?? []) as { id: string; spk_date: string; eng_spk_lines?: { quantity: unknown; unit_price: unknown }[] }[];
  if (job.executor === "vendor" && spks.length === 0) return fail("SPK_REQUIRED");
  if (
    job.kind === "wo" &&
    !hasWorkRecord({
      hasSpk: spks.length > 0,
      hasStockUsage: usage.length > 0,
      hasArrivedMr: mrs.some((m) => m.status === "barang_datang"),
      noMaterialReason: typeof job.no_material_reason === "string" ? job.no_material_reason : null,
    })
  ) {
    return fail("NEEDS_MATERIAL_OR_REASON");
  }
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

  // PPh 23 base: with an SPK only the vendor's SPK lines; hotel materials are not paid to the vendor and carry no PPh.
  let workTotal = 0;
  let checkedPrices: { key: string; unitPrice: number }[] | null = null;
  if (spks.length > 0) {
    let spkLineCount = 0;
    for (const s of spks) {
      for (const l of s.eng_spk_lines ?? []) {
        spkLineCount += 1;
        workTotal += lineTotal({ quantity: Number(l.quantity ?? 0), unitPrice: Number(l.unit_price ?? 0) });
      }
    }
    const expected = bappMaterialLines({
      mrs: mrs.map((m) => ({
        id: m.id,
        status: "barang_datang" as const,
        created_at: m.created_at,
        lines: (m.eng_mr_lines ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })),
      })),
      stockUsage: usage.map((u) => ({ ...u, quantity: Number(u.quantity) })),
    });
    const checked = checkMaterialPrices(expected, materialPrices, spkLineCount + 1);
    if (!checked.ok) return fail(checked.code);
    checkedPrices = checked.prices;
  } else if (lines !== undefined) {
    const checked = checkBappLines(lines);
    if (typeof checked === "string") return fail(checked);
    workTotal = checked;
  }

  const payload: Record<string, unknown> = {
    completedDate,
    workDone,
    workerName,
    pph23: workTotal > 0 && formData.get("pph23") === "true",
    makerName,
    makerTitle,
    checkerName,
    checkerTitle,
    managerName,
    managerTitle,
    // Bila pekerjaan punya SPK, database menyalin rincian dari SPK, mengabaikan `lines`, lalu menyusun barang hotel sendiri
    // dan hanya memakai harga dari materialPrices.
    ...(spks.length === 0 && lines !== undefined ? { lines } : {}),
    ...(checkedPrices ? { materialPrices: checkedPrices } : {}),
  };
  try {
    const beforeFile = photoFrom(formData, "photoBefore");
    const afterFile = photoFrom(formData, "photoAfter");
    if (beforeFile || afterFile) {
      await assertCanUploadFor(me, jobId);
      if (isGoogleDriveBappConfigured()) {
        const prepared: { slot: "before" | "after"; ext: "jpg" | "png" | "webp"; contentType: string; bytes: Buffer }[] = [];
        if (beforeFile) {
          const checked = await validatePhotoFile(beforeFile);
          prepared.push({ slot: "before", ext: checked.ext, contentType: checked.contentType, bytes: checked.buf });
        }
        if (afterFile) {
          const checked = await validatePhotoFile(afterFile);
          prepared.push({ slot: "after", ext: checked.ext, contentType: checked.contentType, bytes: checked.buf });
        }
        const driveResult = await uploadBappPhotosToGoogleDrive({
          propertyId: me.propertyId!,
          jobId,
          jobNumber: typeof job.number === "string" ? job.number : "",
          jobTitle: typeof job.title === "string" ? job.title : "",
          completedDate,
          photos: prepared,
        });
        uploadedDriveIds = [...driveResult.uploadedFileIds, driveResult.folderId];
        if (driveResult.paths.before) payload.photoBeforePath = driveResult.paths.before;
        if (driveResult.paths.after) payload.photoAfterPath = driveResult.paths.after;
      } else {
        for (const [key, file] of [
          ["photoBefore", beforeFile],
          ["photoAfter", afterFile],
        ] as const) {
          if (file) {
            const path = await uploadPhoto(me.propertyId!, jobId, key === "photoBefore" ? "bapp-sebelum" : "bapp-sesudah", file);
            uploaded.push(path);
            payload[`${key}Path`] = path;
          }
        }
      }
    }
  } catch (e) {
    await removePhotos(uploaded);
    await deleteDriveItems(uploadedDriveIds);
    return { ok: false, error: (e as Error).message };
  }
  const { data, error } = await supabase.rpc("eng_create_bapp", { p_job: jobId, p_version: version, p_payload: payload });
  if (error) {
    await removePhotos(uploaded);
    await deleteDriveItems(uploadedDriveIds);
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
  // canAccessSettings sudah menolak akun data-sheets-only (aturan teman) dan tier non-developer (pemilik, 11 Des 2026).
  if (me.role !== "admin" || !canAccessSettings(me.username)) return { ok: false, error: "Hanya admin yang bisa mengatur hak akses." };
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
