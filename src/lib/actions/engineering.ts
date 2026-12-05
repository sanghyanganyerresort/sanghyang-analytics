"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { engineeringErrorMessage, type Executor, type JobKind } from "@/lib/engineering/model";
import { ENGINEERING_BUCKET, getEngAccess } from "@/lib/engineering/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type EngActionResult = { ok: true; message: string; id?: string } | { ok: false; error: string };

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const PHOTO_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

async function signedIn() {
  const me = await currentUser();
  return me?.propertyId ? me : null;
}

function refresh(jobId?: string) {
  revalidatePath("/engineering");
  if (jobId) revalidatePath(`/engineering/${jobId}`);
}

function fail(message: string): EngActionResult {
  return { ok: false, error: engineeringErrorMessage(message) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The upload uses the service-role client, so it must not trust anything from the form: only Engineering accounts may
 * upload, the job must be readable by this user (RLS, same property), and an MR must belong to that job.
 */
async function assertCanUploadFor(
  me: { username: string; role: string; propertyId: string | null },
  jobId: string,
  mrId?: string,
): Promise<void> {
  if (!UUID_RE.test(jobId) || (mrId !== undefined && !UUID_RE.test(mrId))) throw new Error("Pekerjaan tidak dikenali. Muat ulang halaman.");
  const access = await getEngAccess(me);
  if (!access.canEngineer) throw new Error(engineeringErrorMessage("FORBIDDEN_ENG"));
  const supabase = await createClient();
  const { data: job, error } = await supabase.from("eng_jobs").select("id").eq("id", jobId).eq("property_id", me.propertyId!).maybeSingle();
  if (error) throw new Error(`Pekerjaan gagal diperiksa: ${error.message}`);
  if (!job) throw new Error("Pekerjaan tidak ditemukan. Muat ulang halaman.");
  if (mrId !== undefined) {
    const { data: mr, error: mrError } = await supabase.from("eng_material_requests").select("id").eq("id", mrId).eq("job_id", jobId).maybeSingle();
    if (mrError) throw new Error(`MR gagal diperiksa: ${mrError.message}`);
    if (!mr) throw new Error("MR tidak ditemukan pada pekerjaan ini. Muat ulang halaman.");
  }
}

/** Foto disimpan di bucket privat; hanya jalurnya yang masuk database. Pemanggil wajib lolos assertCanUploadFor dulu. */
async function uploadPhoto(propertyId: string, jobId: string, label: string, file: File): Promise<string> {
  if (!UUID_RE.test(jobId)) throw new Error("Pekerjaan tidak dikenali.");
  const ext = PHOTO_TYPES.get(file.type);
  if (!ext) throw new Error("Foto harus berformat JPG, PNG, atau WEBP.");
  if (file.size === 0) throw new Error("File foto kosong.");
  if (file.size > MAX_PHOTO_BYTES) throw new Error("Ukuran foto maksimal 6 MB.");
  const path = `${propertyId}/${jobId}/${label}-${randomUUID()}.${ext}`;
  const { error } = await createAdminClient()
    .storage.from(ENGINEERING_BUCKET)
    .upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: false });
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
  const me = await signedIn();
  if (!me) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_create_job", { p_kind: kind, p_payload: payload });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(res.id);
  return { ok: true, id: res.id, message: `${kind === "wo" ? "WO" : "RAB"} ${res.number} tersimpan.` };
}

export async function receiveEngJob(jobId: string, version: number): Promise<EngActionResult> {
  if (!(await signedIn())) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_receive_job", { p_job: jobId, p_version: version });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "WO diterima. Langkah berikutnya: cek stok gudang Engineering." };
}

export async function startEngWork(jobId: string, version: number, executor: Executor): Promise<EngActionResult> {
  if (!(await signedIn())) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_start_work", { p_job: jobId, p_version: version, p_executor: executor });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: executor === "vendor" ? "Pekerjaan diserahkan ke vendor. Buat SPK sebelum BAPP." : "Pekerjaan mulai dikerjakan." };
}

export async function consumeEngStock(jobId: string, version: number, entries: { itemCode: string; qty: number }[]): Promise<EngActionResult> {
  const me = await signedIn();
  if (!me) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (entries.length === 0) return { ok: false, error: "Pilih minimal satu barang." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_use_stock", { p_job: jobId, p_version: version, p_entries: entries });
  if (error) return fail(error.message);
  // Stok Engineering di Daily Inventory ikut berubah.
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(me.propertyId!));
  revalidatePath("/data-sheets");
  refresh(jobId);
  return { ok: true, message: `${entries.length} barang dipakai dari gudang Engineering. Stok Daily Inventory sudah berkurang.` };
}

export async function createEngMr(jobId: string, version: number, payload: Record<string, unknown>): Promise<EngActionResult> {
  if (!(await signedIn())) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_create_mr", { p_job: jobId, p_version: version, p_payload: payload });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(jobId);
  return { ok: true, id: res.id, message: `MR ${res.number} tersimpan. Cetak lalu mintakan tanda tangan GM dan direksi.` };
}

export async function approveEngMr(formData: FormData): Promise<EngActionResult> {
  const me = await signedIn();
  if (!me) return { ok: false, error: "Silakan login terlebih dahulu." };
  const mrId = String(formData.get("mrId") ?? "");
  const jobId = String(formData.get("jobId") ?? "");
  const photo = photoFrom(formData, "photo");
  if (!photo) return { ok: false, error: "Foto lembar MR yang sudah ditandatangani wajib diunggah." };
  let path: string;
  try {
    await assertCanUploadFor(me, jobId, mrId);
    path = await uploadPhoto(me.propertyId!, jobId, "mr-acc", photo);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_mr_approved", { p_mr: mrId, p_photo_path: path });
  if (error) {
    await removePhotos([path]);
    return fail(error.message);
  }
  refresh(jobId);
  return { ok: true, message: "MR ditandai sudah di-ACC. Tahap berikutnya: menunggu barang." };
}

export async function markEngMrArrived(mrId: string, jobId: string): Promise<EngActionResult> {
  if (!(await signedIn())) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_mr_arrived", { p_mr: mrId });
  if (error) return fail(error.message);
  refresh(jobId);
  return { ok: true, message: "Barang sudah datang. Pekerjaan dilanjutkan." };
}

export async function createEngSpk(jobId: string, version: number, payload: Record<string, unknown>): Promise<EngActionResult> {
  if (!(await signedIn())) return { ok: false, error: "Silakan login terlebih dahulu." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("eng_create_spk", { p_job: jobId, p_version: version, p_payload: payload });
  if (error) return fail(error.message);
  const res = data as { id: string; number: string };
  refresh(jobId);
  return { ok: true, id: res.id, message: `SPK ${res.number} tersimpan.` };
}

export async function createEngBapp(formData: FormData): Promise<EngActionResult> {
  const me = await signedIn();
  if (!me) return { ok: false, error: "Silakan login terlebih dahulu." };
  const jobId = String(formData.get("jobId") ?? "");
  const version = Number(formData.get("version"));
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
  const payload: Record<string, unknown> = {
    completedDate: text("completedDate"),
    workDone: text("workDone"),
    workerName: text("workerName"),
    pph23: formData.get("pph23") === "true",
    makerName: text("makerName"),
    makerTitle: text("makerTitle"),
    checkerName: text("checkerName"),
    checkerTitle: text("checkerTitle"),
    managerName: text("managerName"),
    managerTitle: text("managerTitle"),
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
  const supabase = await createClient();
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
  const me = await signedIn();
  if (!me) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (me.role !== "admin") return { ok: false, error: "Hanya admin yang bisa mengatur hak akses." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("eng_set_user_access", {
    p_username: input.username,
    p_can_create_wo: input.canCreateWo,
    p_can_engineer: input.canEngineer,
    p_can_view: input.canView,
  });
  if (error) return fail(error.message);
  revalidatePath("/pengaturan");
  revalidatePath("/engineering");
  return { ok: true, message: `Hak akses ${input.username} tersimpan.` };
}
