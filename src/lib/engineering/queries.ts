import "server-only";

import {
  canRequestWorkOrder,
  isDashboardOnlyUser,
  isReadOnlyUser,
  isStrictDataSheetsOnlyUser,
  woPeerUsernames,
} from "@/lib/auth/capabilities";
import { parseGdrivePhotoPath } from "@/lib/engineering/gdrive";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getHkItems, getStoreWebMeta } from "@/lib/sheets/queries";
import type { BappLineSource, Classification, Department, Executor, JobKind, JobStatus, MrStatus } from "./model";

export const ENGINEERING_BUCKET = "engineering-files";

export interface EngAccess {
  schemaReady: boolean;
  isAdmin: boolean;
  canCreateWo: boolean;
  canEngineer: boolean;
  canView: boolean;
}

export interface EngJob {
  id: string;
  kind: JobKind;
  number: string;
  job_date: string;
  department: Department | null;
  department_other: string | null;
  location: string;
  title: string;
  details: string | null;
  classification: Classification | null;
  requested_by: string | null;
  drawing_code: string | null;
  dimension: string | null;
  status: JobStatus;
  executor: Executor | null;
  due_date: string | null;
  completed_at: string | null;
  /** Tgl Terima: saat Engineering menekan Terima WO (kolom 0119; null bila belum diterima atau database lama). */
  received_at?: string | null;
  /** Alasan "Tidak perlu barang" (kolom 0119); terisi bila WO dikerjakan tanpa stok, MR, atau SPK. */
  no_material_reason?: string | null;
  bapp_completed_date?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface EngEvent {
  id: string;
  from_status: JobStatus | null;
  to_status: JobStatus | null;
  message: string;
  username: string;
  created_at: string;
}

export interface EngRabLine {
  line_no: number;
  section: string;
  description: string;
  specification: string | null;
  volume: number;
  unit: string;
  unit_price: number;
}

export interface EngWoLine {
  line_no: number;
  description: string;
  quantity: number;
  unit: string;
  unit_price: number;
}

export interface EngMrLine {
  /** Kunci harga barang MR pada BAPP ber-SPK ("mr:<id>"). */
  id: string;
  line_no: number;
  description: string;
  art_no: string | null;
  quantity: number;
  unit: string;
}

export interface EngMr {
  id: string;
  number: string;
  mr_date: string;
  requested_by: string;
  checked_by: string | null;
  status: MrStatus;
  approval_photo_path: string | null;
  approved_at: string | null;
  arrived_at: string | null;
  created_at: string;
  lines: EngMrLine[];
  photoUrl: string | null;
}

export interface DeptMaterialRequest {
  id: string;
  job_id: string | null;
  job_kind?: JobKind | null;
  job_number?: string | null;
  job_title?: string | null;
  number: string;
  mr_date: string;
  requested_by: string;
  checked_by: string | null;
  department: Department | null;
  department_other: string | null;
  location: string | null;
  purpose: string | null;
  status: MrStatus;
  approved_at?: string | null;
  arrived_at?: string | null;
  created_by: string;
  created_at: string;
  lines: EngMrLine[];
}

export interface EngSpkLine {
  line_no: number;
  scope: string;
  quantity: number;
  unit: string;
  unit_price: number;
}

export interface EngSpk {
  id: string;
  number: string;
  spk_date: string;
  vendor_name: string;
  vendor_phone: string | null;
  vendor_address: string | null;
  work_title: string;
  work_days: number;
  payment_days: number;
  bank_name: string | null;
  bank_account: string | null;
  bank_holder: string | null;
  contact_person: string | null;
  giver_name: string | null;
  lines: EngSpkLine[];
}

export interface EngBappLine {
  line_no: number;
  scope: string;
  quantity: number;
  unit: string;
  unit_price: number;
  /** Kolom 0119: "material" = barang dari hotel, tidak dibayarkan ke vendor. Database tanpa 0119 dibaca "spk". */
  source: BappLineSource;
}

export interface EngBappSigners {
  maker_name: string | null;
  maker_title: string | null;
  checker_name: string | null;
  checker_title: string | null;
  manager_name: string | null;
  manager_title: string | null;
}

export interface EngBapp extends EngBappSigners {
  id: string;
  number: string;
  completed_date: string;
  work_done: string;
  executor: Executor;
  worker_name: string;
  requester_signer: string | null;
  engineering_signer: string | null;
  photo_before_path: string | null;
  photo_after_path: string | null;
  photoBeforeUrl: string | null;
  photoAfterUrl: string | null;
  /** Kolom 0101; BAPP lama (sebelum 0101) bernilai false dan tanpa baris rincian. */
  pph23: boolean;
  lines: EngBappLine[];
}

export interface EngStockUsage {
  item_code: string;
  item_name: string;
  unit: string | null;
  quantity: number;
  movement_date: string;
  created_by: string;
  created_at?: string;
}

export interface EngJobDetail {
  job: EngJob;
  events: EngEvent[];
  rabLines: EngRabLine[];
  woLines: EngWoLine[];
  mrs: EngMr[];
  spk: EngSpk | null;
  spks: EngSpk[];
  bapp: EngBapp | null;
  stockUsage: EngStockUsage[];
}

export interface EngStockItem {
  item_code: string;
  item_name: string;
  unit: string | null;
  stock_akhir: number;
  average_price: number | null;
}

export interface EngStockSnapshot {
  items: EngStockItem[];
  monthOpened: boolean;
  monthMode: "web" | "sheet" | null;
  /** True bila bulan berjalan belum dibuka di `sheet_hk_months` sehingga saldo carry-over bulan web sebelumnya ditampilkan dan akan otomatis dibuka RPC `eng_use_stock` saat disimpan. */
  pendingAutoOpen?: boolean;
  /** Bulan sumber saldo stok (`YYYY-MM-01`), baik bulan berjalan maupun bulan web terakhir untuk carry-over. */
  sourcePeriodMonth?: string | null;
  priceByCode: Record<string, number>;
}

export interface EngListOptions {
  /** Saring daftar berdasarkan tahun kalender (`YYYY`) bila diminta. */
  year?: number;
  /** Batas maksimum baris yang dikembalikan (diurutkan terbaru dulu via `created_at DESC`). */
  limit?: number;
}

const JOB_COLUMNS_BASE =
  "id, kind, number, job_date, department, location, title, details, classification, requested_by, drawing_code, dimension, status, executor, due_date, completed_at, created_by, created_at, updated_at, version";
const JOB_COLUMNS_0108 =
  "id, kind, number, job_date, department, department_other, location, title, details, classification, requested_by, drawing_code, dimension, status, executor, due_date, completed_at, created_by, created_at, updated_at, version";
const JOB_COLUMNS = `${JOB_COLUMNS_0108}, received_at, no_material_reason`;
/** Newest first; each later set drops the columns of one migration that may not be installed yet (0119, then 0108). */
const JOB_COLUMN_SETS = [JOB_COLUMNS, JOB_COLUMNS_0108, JOB_COLUMNS_BASE] as const;

const withJobDefaults = <T extends { department_other?: string | null; received_at?: string | null; no_material_reason?: string | null }>(
  job: T,
) => ({
  ...job,
  department_other: job.department_other ?? null,
  received_at: job.received_at ?? null,
  no_material_reason: job.no_material_reason ?? null,
});

const BAPP_SIGNER_COLUMNS = "maker_name, maker_title, checker_name, checker_title, manager_name, manager_title";

/** Kolom 0101 / 0108 belum terpasang (database lama): baca dengan kolom lama saja. */
const isMissingColumn = (err: { code?: string | null; message?: string | null } | null): boolean =>
  !!err && (err.code === "42703" || err.code === "PGRST204" || /column .* does not exist|eng_bapp_lines|eng_wo_lines/i.test(err.message ?? ""));

const isMissingSchema = (err: { code?: string | null; message?: string | null } | null): boolean =>
  !!err && (err.code === "42P01" || err.code === "PGRST205" || /eng_[a-z_]+.*(does not exist|could not find)/i.test(err.message ?? ""));

/** Runs a job query with the newest column set, falling back while a column is missing on an older database. */
async function withJobColumns<R extends { error: { code?: string | null; message?: string | null } | null }>(
  run: (cols: string) => PromiseLike<R>,
): Promise<R> {
  let res = await run(JOB_COLUMN_SETS[0]);
  for (const cols of JOB_COLUMN_SETS.slice(1)) {
    if (!isMissingColumn(res.error)) break;
    res = await run(cols);
  }
  return res;
}

/**
 * Hak Engineering akun yang sedang masuk. Buat WO terbuka untuk setiap akun non-baca-saja yang punya properti kecuali
 * akun Marketing seperti fadil (pemilik, 10 dan 11 Des 2026; sama dengan `_eng_access('create_wo')` di 0121). Admin
 * selalu bisa melihat, tetapi langkah Engineering mengikuti centang di Pengaturan seperti akun lain (pemilik, 7 Des 2026).
 * Akun khusus Dashboard (Direksi) tidak memiliki akses Engineering; akun baca-saja operasional (GM) mendapat `canView` saja.
 */
export async function getEngAccess(user: { username: string; role: string; propertyId: string | null }): Promise<EngAccess> {
  const normalizedUsername = user.username.trim().toLowerCase();
  if (isDashboardOnlyUser(normalizedUsername) || isStrictDataSheetsOnlyUser(normalizedUsername)) {
    return { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false };
  }
  const readOnly = isReadOnlyUser(normalizedUsername);
  const canCreateWo = canRequestWorkOrder(normalizedUsername);
  const isAdmin = !readOnly && user.role === "admin";
  const none = { canCreateWo: false, canEngineer: false, canView: false };
  if (!user.propertyId || !normalizedUsername) {
    if (readOnly) return { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: Boolean(user.propertyId) };
    return { schemaReady: true, isAdmin, ...none, canView: isAdmin };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("eng_user_access")
    .select("can_create_wo, can_engineer, can_view")
    .eq("property_id", user.propertyId)
    .eq("username", normalizedUsername)
    .maybeSingle();
  if (error) {
    if (isMissingSchema(error)) return { schemaReady: false, isAdmin, ...none };
    throw new Error(`Hak akses Engineering gagal dibaca: ${error.message}`);
  }
  if (readOnly) return { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: true };
  const row = data as { can_create_wo: boolean; can_engineer: boolean; can_view: boolean } | null;
  if (!row) return { schemaReady: true, isAdmin, ...none, canCreateWo, canView: isAdmin };
  return {
    schemaReady: true,
    isAdmin,
    canCreateWo,
    canEngineer: row.can_engineer,
    canView: isAdmin || row.can_view || row.can_create_wo || row.can_engineer,
  };
}

export async function listJobs(propertyId: string, options?: EngListOptions): Promise<EngJob[]> {
  const supabase = await createClient();
  const safeLimit =
    options?.limit && Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 5000)
      : 1500;
  const filterYear = options?.year && Number.isInteger(options.year) ? options.year : null;
  const fetchList = (cols: string) => {
    let q = supabase
      .from("eng_jobs")
      .select(`${cols}, eng_bapp(completed_date)`)
      .eq("property_id", propertyId);
    if (filterYear !== null) {
      q = q.gte("job_date", `${filterYear}-01-01`).lte("job_date", `${filterYear}-12-31`);
    }
    return q.order("created_at", { ascending: false }).limit(safeLimit);
  };
  const { data, error } = await withJobColumns(fetchList);
  if (error) throw new Error(`Daftar pekerjaan Engineering gagal dibaca: ${error.message}`);
  type Row = EngJob & { department_other?: string | null; eng_bapp: { completed_date: string } | { completed_date: string }[] | null };
  return ((data ?? []) as unknown as Row[]).map(({ eng_bapp, ...job }) => ({
    ...withJobDefaults(job),
    bapp_completed_date: (Array.isArray(eng_bapp) ? eng_bapp[0]?.completed_date : eng_bapp?.completed_date) ?? null,
  }));
}

/**
 * "Riwayat WO" untuk peminta & rekan 1 divisi: menampilkan WO buatan akun ini serta rekan sedivisinya
 * (`woPeerUsernames` selaras dengan `_wo_division_group` & policy `eng_jobs_read_own_wo` di migrasi 0128).
 */
export async function listMyWorkOrders(
  propertyId: string,
  username: string,
  options?: EngListOptions,
): Promise<EngJob[]> {
  const peers = woPeerUsernames(username);
  if (peers.length === 0) return [];
  const safeLimit =
    options?.limit && Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 2000)
      : 500;
  const filterYear = options?.year && Number.isInteger(options.year) ? options.year : null;
  const supabase = await createClient();
  const { data, error } = await withJobColumns((cols) => {
    const base = supabase.from("eng_jobs").select(cols).eq("property_id", propertyId).eq("kind", "wo");
    let filtered = peers.length === 1 ? base.eq("created_by", peers[0]) : base.in("created_by", peers);
    if (filterYear !== null) {
      filtered = filtered.gte("job_date", `${filterYear}-01-01`).lte("job_date", `${filterYear}-12-31`);
    }
    return filtered.order("created_at", { ascending: false }).limit(safeLimit);
  });
  if (error) throw new Error(`Daftar WO Anda gagal dibaca: ${error.message}`);
  return ((data ?? []) as unknown as EngJob[]).map(withJobDefaults);
}

/**
 * Seluruh WO lintas departemen untuk pemantau penuh (Pak Trian, GM, developer admin) di halaman Riwayat WO.
 * Dijaga oleh RLS `eng_jobs_read` (`_eng_access('view')`).
 */
export async function listAllWorkOrders(propertyId: string, options?: EngListOptions): Promise<EngJob[]> {
  const safeLimit =
    options?.limit && Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 5000)
      : 1000;
  const filterYear = options?.year && Number.isInteger(options.year) ? options.year : null;
  const supabase = await createClient();
  const { data, error } = await withJobColumns((cols) => {
    let q = supabase
      .from("eng_jobs")
      .select(cols)
      .eq("property_id", propertyId)
      .eq("kind", "wo");
    if (filterYear !== null) {
      q = q.gte("job_date", `${filterYear}-01-01`).lte("job_date", `${filterYear}-12-31`);
    }
    return q.order("created_at", { ascending: false }).limit(safeLimit);
  });
  if (error) throw new Error(`Daftar semua WO gagal dibaca: ${error.message}`);
  return ((data ?? []) as unknown as EngJob[]).map(withJobDefaults);
}

type BappRow = Omit<EngBapp, "photoBeforeUrl" | "photoAfterUrl">;
const BAPP_BASE_COLUMNS = "id, number, completed_date, work_done, executor, worker_name, requester_signer, engineering_signer, photo_before_path, photo_after_path";

const BAPP_LINE_COLUMNS = "line_no, scope, quantity, unit, unit_price";

async function readBapp(
  supabase: Awaited<ReturnType<typeof createClient>>,
  jobId: string,
): Promise<{ data: BappRow | null; error: { message: string } | null }> {
  const fetchFull = (lineCols: string) =>
    supabase
      .from("eng_bapp")
      .select(`${BAPP_BASE_COLUMNS}, pph23, ${BAPP_SIGNER_COLUMNS}, eng_bapp_lines(${lineCols})`)
      .eq("job_id", jobId)
      .maybeSingle();
  let full = await fetchFull(`${BAPP_LINE_COLUMNS}, source`);
  // Database tanpa 0119 belum punya kolom source: semua barisnya rincian pekerjaan.
  if (isMissingColumn(full.error)) full = await fetchFull(BAPP_LINE_COLUMNS);
  if (!full.error) {
    if (!full.data) return { data: null, error: null };
    type RawLine = Omit<EngBappLine, "source"> & { source?: string | null };
    const { eng_bapp_lines, ...row } = full.data as unknown as Omit<BappRow, "lines"> & { eng_bapp_lines: RawLine[] | null };
    return {
      data: {
        ...row,
        lines: [...(eng_bapp_lines ?? [])]
          .sort((a, b) => a.line_no - b.line_no)
          .map((l) => ({
            ...l,
            quantity: num(l.quantity),
            unit_price: num(l.unit_price),
            source: l.source === "material" ? ("material" as const) : ("spk" as const),
          })),
      },
      error: null,
    };
  }
  if (!isMissingColumn(full.error)) return { data: null, error: full.error };
  const old = await supabase.from("eng_bapp").select(BAPP_BASE_COLUMNS).eq("job_id", jobId).maybeSingle();
  if (old.error || !old.data) return { data: null, error: old.error };
  const none = { maker_name: null, maker_title: null, checker_name: null, checker_title: null, manager_name: null, manager_title: null };
  return { data: { ...(old.data as Omit<BappRow, "lines" | "pph23" | keyof EngBappSigners>), ...none, pph23: false, lines: [] }, error: null };
}

/**
 * Nama dan jabatan penanda tangan dari BAPP terakhir, supaya tidak diketik ulang. Manager diambil dari BAPP terakhir
 * departemen yang sama, karena tiap departemen punya manager sendiri.
 */
export async function getBappSignerDefaults(propertyId: string, department: string | null): Promise<EngBappSigners> {
  const empty: EngBappSigners = { maker_name: null, maker_title: null, checker_name: null, checker_title: null, manager_name: null, manager_title: null };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("eng_bapp")
    .select(`${BAPP_SIGNER_COLUMNS}, created_at, eng_jobs!inner(department)`)
    .eq("property_id", propertyId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    if (isMissingColumn(error) || isMissingSchema(error)) return empty;
    throw new Error(`Penanda tangan BAPP terakhir gagal dibaca: ${error.message}`);
  }
  type Row = EngBappSigners & { eng_jobs: { department: string | null } | { department: string | null }[] | null };
  const rows = (data ?? []) as unknown as Row[];
  const deptOf = (r: Row) => (Array.isArray(r.eng_jobs) ? r.eng_jobs[0]?.department : r.eng_jobs?.department) ?? null;
  const lastMaker = rows.find((r) => r.maker_name || r.maker_title);
  const lastChecker = rows.find((r) => r.checker_name || r.checker_title);
  const sameDept = department ? rows.find((r) => deptOf(r) === department && r.manager_name) : undefined;
  return {
    maker_name: lastMaker?.maker_name ?? null,
    maker_title: lastMaker?.maker_title ?? null,
    checker_name: lastChecker?.checker_name ?? null,
    checker_title: lastChecker?.checker_title ?? null,
    manager_name: sameDept?.manager_name ?? null,
    manager_title: sameDept?.manager_title ?? null,
  };
}

async function signedUrls(paths: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(paths.filter((p): p is string => Boolean(p)))];
  const out = new Map<string, string>();
  if (wanted.length === 0) return out;
  const { data, error } = await createAdminClient().storage.from(ENGINEERING_BUCKET).createSignedUrls(wanted, 60 * 60);
  if (error) throw new Error(`Foto Engineering gagal dibuka: ${error.message}`);
  for (const row of data ?? []) if (row.path && row.signedUrl) out.set(row.path, row.signedUrl);
  return out;
}

const num = (v: unknown): number => Number(v ?? 0);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type LinkedMrJob = {
  kind?: JobKind | null;
  number?: string | null;
  title?: string | null;
  department?: Department | null;
  department_other?: string | null;
  location?: string | null;
};

type RawDeptMrRow = {
  id: string;
  job_id: string | null;
  number: string;
  mr_date: string;
  requested_by: string;
  checked_by: string | null;
  department?: Department | null;
  department_other?: string | null;
  location?: string | null;
  purpose?: string | null;
  status: MrStatus;
  approved_at?: string | null;
  arrived_at?: string | null;
  created_by: string;
  created_at: string;
  eng_jobs?: LinkedMrJob | LinkedMrJob[] | null;
  eng_mr_lines?: EngMrLine[] | null;
};

const MR_LIST_COLUMNS_0132 =
  "id, job_id, number, mr_date, requested_by, checked_by, department, department_other, location, purpose, status, approved_at, arrived_at, created_by, created_at, eng_jobs(kind, number, title, department, department_other, location), eng_mr_lines(id, line_no, description, art_no, quantity, unit)";

const MR_LIST_COLUMNS_LEGACY =
  "id, job_id, number, mr_date, requested_by, checked_by, status, approved_at, arrived_at, created_by, created_at, eng_jobs(kind, number, title, department, location), eng_mr_lines(id, line_no, description, art_no, quantity, unit)";

function mapDeptMaterialRequestRow(row: RawDeptMrRow): DeptMaterialRequest {
  const linkedJob = Array.isArray(row.eng_jobs) ? (row.eng_jobs[0] ?? null) : (row.eng_jobs ?? null);
  const department = (row.department ?? linkedJob?.department ?? null) as Department | null;
  const departmentOther = row.department ? (row.department_other ?? null) : (linkedJob?.department_other ?? null);
  const location = row.location ?? linkedJob?.location ?? null;
  return {
    id: row.id,
    job_id: row.job_id ?? null,
    job_kind: linkedJob?.kind ?? null,
    job_number: linkedJob?.number ?? null,
    job_title: linkedJob?.title ?? null,
    number: row.number,
    mr_date: row.mr_date,
    requested_by: row.requested_by,
    checked_by: row.checked_by ?? null,
    department,
    department_other: departmentOther,
    location,
    purpose: row.purpose ?? null,
    status: row.status,
    approved_at: row.approved_at ?? null,
    arrived_at: row.arrived_at ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    lines: [...(row.eng_mr_lines ?? [])]
      .sort((a, b) => a.line_no - b.line_no)
      .map((l) => ({ ...l, quantity: num(l.quantity) })),
  };
}

/**
 * Daftar Material Request (MR mandiri departemen maupun MR yang terikat WO/RAB).
 * Akun pemantau penuh melihat seluruh MR properti; staf departemen hanya melihat MR sendiri dan rekan sedivisinya.
 */
export async function listMaterialRequests(
  propertyId: string,
  viewerUsername: string,
  canViewAll: boolean,
  options?: EngListOptions,
): Promise<{ schemaPending: boolean; items: DeptMaterialRequest[] }> {
  const peers = canViewAll ? [] : woPeerUsernames(viewerUsername);
  if (!canViewAll && peers.length === 0) {
    return { schemaPending: false, items: [] };
  }
  const safeLimit =
    options?.limit && Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 2000)
      : 500;
  const filterYear = options?.year && Number.isInteger(options.year) ? options.year : null;
  const supabase = await createClient();
  const buildQuery = (cols: string) => {
    const base = supabase.from("eng_material_requests").select(cols).eq("property_id", propertyId);
    let filtered = canViewAll
      ? base
      : peers.length === 1
        ? base.eq("created_by", peers[0])
        : base.in("created_by", peers);
    if (filterYear !== null) {
      filtered = filtered.gte("mr_date", `${filterYear}-01-01`).lte("mr_date", `${filterYear}-12-31`);
    }
    return filtered.order("created_at", { ascending: false }).limit(safeLimit);
  };

  const full = await buildQuery(MR_LIST_COLUMNS_0132);
  if (!full.error) {
    return {
      schemaPending: false,
      items: ((full.data ?? []) as unknown as RawDeptMrRow[]).map(mapDeptMaterialRequestRow),
    };
  }
  if (isMissingSchema(full.error)) {
    return { schemaPending: true, items: [] };
  }
  if (isMissingColumn(full.error)) {
    const legacy = await buildQuery(MR_LIST_COLUMNS_LEGACY);
    if (legacy.error) {
      if (isMissingSchema(legacy.error) || isMissingColumn(legacy.error)) {
        return { schemaPending: true, items: [] };
      }
      throw new Error(`Daftar Material Request gagal dibaca: ${legacy.error.message}`);
    }
    return {
      schemaPending: true,
      items: ((legacy.data ?? []) as unknown as RawDeptMrRow[]).map(mapDeptMaterialRequestRow),
    };
  }
  throw new Error(`Daftar Material Request gagal dibaca: ${full.error.message}`);
}

/**
 * Membaca 1 Material Request (baik MR mandiri tanpa WO maupun MR yang terikat WO/RAB) untuk lembar cetak A4.
 * Dijaga RLS `eng_material_requests_read_dept` (migrasi 0132).
 */
export async function getStandaloneMrForPrint(propertyId: string, mrId: string): Promise<DeptMaterialRequest | null> {
  if (!UUID_RE.test(mrId)) return null;
  const supabase = await createClient();
  const fetchOne = (cols: string) =>
    supabase
      .from("eng_material_requests")
      .select(cols)
      .eq("property_id", propertyId)
      .eq("id", mrId)
      .maybeSingle();

  const full = await fetchOne(MR_LIST_COLUMNS_0132);
  if (!full.error) {
    return full.data ? mapDeptMaterialRequestRow(full.data as unknown as RawDeptMrRow) : null;
  }
  if (isMissingSchema(full.error)) return null;
  if (isMissingColumn(full.error)) {
    const legacy = await fetchOne(MR_LIST_COLUMNS_LEGACY);
    if (legacy.error) {
      if (isMissingSchema(legacy.error) || isMissingColumn(legacy.error)) return null;
      throw new Error(`Material Request gagal dibaca: ${legacy.error.message}`);
    }
    return legacy.data ? mapDeptMaterialRequestRow(legacy.data as unknown as RawDeptMrRow) : null;
  }
  throw new Error(`Material Request gagal dibaca: ${full.error.message}`);
}

export async function getJobDetail(propertyId: string, id: string): Promise<EngJobDetail | null> {
  if (!UUID_RE.test(id)) return null;
  const supabase = await createClient();
  const fetchJob = (cols: string) =>
    supabase.from("eng_jobs").select(cols).eq("property_id", propertyId).eq("id", id).maybeSingle();
  const { data: job, error } = await withJobColumns(fetchJob);
  if (error) throw new Error(`Pekerjaan gagal dibaca: ${error.message}`);
  if (!job) return null;

  const [events, rab, wo, mrs, spk, bapp, usage] = await Promise.all([
    supabase.from("eng_job_events").select("id, from_status, to_status, message, username, created_at").eq("job_id", id).order("created_at", { ascending: true }),
    supabase.from("eng_rab_lines").select("line_no, section, description, specification, volume, unit, unit_price").eq("job_id", id).order("line_no"),
    supabase
      .from("eng_wo_lines")
      .select("line_no, description, quantity, unit, unit_price")
      .eq("job_id", id)
      .order("line_no")
      .then((r) => (isMissingSchema(r.error) || isMissingColumn(r.error) ? { data: [], error: null } : r)),
    supabase
      .from("eng_material_requests")
      .select("id, number, mr_date, requested_by, checked_by, status, approval_photo_path, approved_at, arrived_at, created_at, eng_mr_lines(id, line_no, description, art_no, quantity, unit)")
      .eq("job_id", id)
      .order("created_at"),
    supabase
      .from("eng_spk")
      .select("id, number, spk_date, vendor_name, vendor_phone, vendor_address, work_title, work_days, payment_days, bank_name, bank_account, bank_holder, contact_person, giver_name, eng_spk_lines(line_no, scope, quantity, unit, unit_price)")
      .eq("job_id", id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
    readBapp(supabase, id),
    supabase
      .from("eng_stock_usage")
      .select("item_code, item_name, unit, quantity, movement_date, created_by, created_at")
      .eq("job_id", id)
      .order("created_at"),
  ]);
  const firstError = events.error ?? rab.error ?? wo.error ?? mrs.error ?? spk.error ?? bapp.error ?? usage.error;
  if (firstError) throw new Error(`Detail pekerjaan gagal dibaca: ${firstError.message}`);

  type MrRow = Omit<EngMr, "lines" | "photoUrl"> & { eng_mr_lines: EngMrLine[] };
  type SpkRow = Omit<EngSpk, "lines"> & { eng_spk_lines: EngSpkLine[] };
  const mrRows = (mrs.data ?? []) as MrRow[];
  const bappRow = bapp.data;
  // Only files inside this job's own folder are signed, so a stored path can never expose another job's photo.
  // BAPP photos stored in Google Drive (`gdrive:<property_id>/<job_id>/<file_id>`) are served via our private authenticated route.
  const ownFolder = `${propertyId}/${id}/`;
  const own = (p: string | null | undefined): string | null => (p && p.startsWith(ownFolder) && !p.includes("..") ? p : null);
  const bappBeforeDrive = parseGdrivePhotoPath(bappRow?.photo_before_path, propertyId, id);
  const bappAfterDrive = parseGdrivePhotoPath(bappRow?.photo_after_path, propertyId, id);
  const urls = await signedUrls([
    ...mrRows.map((m) => own(m.approval_photo_path)),
    bappBeforeDrive ? null : own(bappRow?.photo_before_path),
    bappAfterDrive ? null : own(bappRow?.photo_after_path),
  ]);
  const spkRows = (spk.data ?? []) as SpkRow[];
  const spks: EngSpk[] = spkRows.map(({ eng_spk_lines, ...s }) => ({
    ...s,
    lines: [...(eng_spk_lines ?? [])]
      .sort((a, b) => a.line_no - b.line_no)
      .map((l) => ({ ...l, quantity: num(l.quantity), unit_price: num(l.unit_price) })),
  }));
  const rawJob = job as unknown as EngJob & { department_other?: string | null };

  return {
    job: withJobDefaults(rawJob),
    events: (events.data ?? []) as EngEvent[],
    rabLines: ((rab.data ?? []) as EngRabLine[]).map((l) => ({ ...l, volume: num(l.volume), unit_price: num(l.unit_price) })),
    woLines: ((wo.data ?? []) as EngWoLine[]).map((l) => ({ ...l, quantity: num(l.quantity), unit_price: num(l.unit_price) })),
    mrs: mrRows.map(({ eng_mr_lines, ...m }) => ({
      ...m,
      lines: [...(eng_mr_lines ?? [])].sort((a, b) => a.line_no - b.line_no).map((l) => ({ ...l, quantity: num(l.quantity) })),
      photoUrl: m.approval_photo_path ? (urls.get(m.approval_photo_path) ?? null) : null,
    })),
    spk: spks[0] ?? null,
    spks,
    bapp: bappRow
      ? {
          ...bappRow,
          photoBeforeUrl: bappBeforeDrive
            ? `/api/engineering/photo/${id}/before`
            : bappRow.photo_before_path
              ? (urls.get(bappRow.photo_before_path) ?? null)
              : null,
          photoAfterUrl: bappAfterDrive
            ? `/api/engineering/photo/${id}/after`
            : bappRow.photo_after_path
              ? (urls.get(bappRow.photo_after_path) ?? null)
              : null,
        }
      : null,
    stockUsage: ((usage.data ?? []) as EngStockUsage[]).map((u) => ({ ...u, quantity: num(u.quantity) })),
  };
}

/**
 * Detail WO untuk peminta tanpa hak lihat Engineering: WO buatan akun ini atau rekan 1 divisinya
 * (policy `eng_jobs_read_own_wo` dan `eng_job_events_read_own_wo`, 0128) beserta riwayat tahapnya.
 * Rincian barang, MR, SPK, BAPP, dan pemakaian stok sengaja tidak dibaca supaya harga & dokumen Engineering aman.
 */
export async function getMyWorkOrderDetail(
  propertyId: string,
  id: string,
  username: string,
): Promise<{ job: EngJob; events: EngEvent[] } | null> {
  const peers = woPeerUsernames(username);
  if (peers.length === 0 || !UUID_RE.test(id)) return null;
  const supabase = await createClient();
  const { data: job, error } = await withJobColumns((cols) => {
    const base = supabase
      .from("eng_jobs")
      .select(cols)
      .eq("property_id", propertyId)
      .eq("id", id)
      .eq("kind", "wo");
    const filtered = peers.length === 1 ? base.eq("created_by", peers[0]) : base.in("created_by", peers);
    return filtered.maybeSingle();
  });
  if (error) throw new Error(`WO gagal dibaca: ${error.message}`);
  if (!job) return null;
  const events = await supabase
    .from("eng_job_events")
    .select("id, from_status, to_status, message, username, created_at")
    .eq("property_id", propertyId)
    .eq("job_id", id)
    .order("created_at", { ascending: true });
  if (events.error) throw new Error(`Riwayat WO gagal dibaca: ${events.error.message}`);
  return { job: withJobDefaults(job as unknown as EngJob), events: (events.data ?? []) as EngEvent[] };
}

function parseNonNegativePrice(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Snapshot stok gudang Engineering bulan berjalan beserta status mode bulan (web/sheet/belum dibuka) dan harga rata-rata item. */
export async function getEngStockSnapshot(propertyId: string, todayIso: string): Promise<EngStockSnapshot> {
  const month = `${todayIso.slice(0, 7)}-01`;
  const webMeta = await getStoreWebMeta(propertyId, "eng", { monthsOnly: true });
  const monthModes = webMeta.monthModes ?? {};
  const explicitMode: "web" | "sheet" | null = monthModes[month] ?? null;

  const sortedPrevMonths = Object.keys(monthModes)
    .filter((m) => /^\d{4}-\d{2}-01$/.test(m) && m < month)
    .sort((a, b) => b.localeCompare(a));
  const latestPrevAnyMonth = sortedPrevMonths[0] ?? null;
  const latestPrevWebMonth = sortedPrevMonths.find((m) => monthModes[m] === "web") ?? null;

  const toEngStockItems = (rows: readonly Awaited<ReturnType<typeof getHkItems>>[number][]): EngStockItem[] =>
    rows
      .filter((i) => (i.stock_akhir ?? 0) > 0)
      .map((i) => ({
        item_code: i.item_code,
        item_name: i.item_name,
        unit: i.unit,
        stock_akhir: Number(i.stock_akhir ?? 0),
        average_price: parseNonNegativePrice(i.average_price),
      }))
      .sort((a, b) => a.item_name.localeCompare(b.item_name, "id-ID"));

  const fillPrices = (
    priceByCode: Record<string, number>,
    rows: readonly Awaited<ReturnType<typeof getHkItems>>[number][],
  ) => {
    for (const i of rows) {
      const p = parseNonNegativePrice(i.average_price);
      if (p !== null) priceByCode[i.item_code] = p;
    }
  };

  if (explicitMode !== null) {
    const [prevRows, currentRows] = await Promise.all([
      latestPrevAnyMonth ? getHkItems(propertyId, "eng", latestPrevAnyMonth) : Promise.resolve([]),
      getHkItems(propertyId, "eng", month),
    ]);
    const priceByCode: Record<string, number> = {};
    fillPrices(priceByCode, prevRows);
    fillPrices(priceByCode, currentRows);
    const currentMonthItems = currentRows.filter((i) => i.period_month === month);
    return {
      items: toEngStockItems(currentMonthItems),
      monthOpened: true,
      monthMode: explicitMode,
      pendingAutoOpen: false,
      sourcePeriodMonth: month,
      priceByCode,
    };
  }

  // Bulan berjalan belum ada di sheet_hk_months (mis. pagi 1 Jan sebelum buka bulan):
  // jika ada bulan web sebelumnya, kembalikan saldo akhir bulan tersebut sebagai stok carry-over
  // karena RPC `eng_use_stock` otomatis membuka bulan baru saat pemakaian disimpan.
  if (latestPrevWebMonth) {
    const prevRows = await getHkItems(propertyId, "eng", latestPrevWebMonth);
    const currentMonthItems = prevRows.filter((i) => i.period_month === month);
    const priceByCode: Record<string, number> = {};
    if (currentMonthItems.length > 0) {
      fillPrices(priceByCode, prevRows);
      return {
        items: toEngStockItems(currentMonthItems),
        monthOpened: true,
        monthMode: "web",
        pendingAutoOpen: false,
        sourcePeriodMonth: month,
        priceByCode,
      };
    }
    const carrySourceItems = prevRows.filter((i) => i.period_month === latestPrevWebMonth);
    fillPrices(priceByCode, carrySourceItems);
    return {
      items: toEngStockItems(carrySourceItems),
      monthOpened: false,
      monthMode: null,
      pendingAutoOpen: true,
      sourcePeriodMonth: latestPrevWebMonth,
      priceByCode,
    };
  }

  const fallbackRows = await getHkItems(propertyId, "eng", month);
  const priceByCode: Record<string, number> = {};
  fillPrices(priceByCode, fallbackRows);
  const currentMonthItems = fallbackRows.filter((i) => i.period_month === month);
  const inferredMode: "web" | null = currentMonthItems.length > 0 ? "web" : null;
  return {
    items: toEngStockItems(currentMonthItems),
    monthOpened: inferredMode !== null,
    monthMode: inferredMode,
    pendingAutoOpen: false,
    sourcePeriodMonth: inferredMode ? month : null,
    priceByCode,
  };
}

/** Barang gudang Engineering bulan berjalan yang masih ada stoknya (sumber sama dengan Daily Inventory). */
export async function getEngStockItems(propertyId: string, todayIso: string): Promise<EngStockItem[]> {
  return (await getEngStockSnapshot(propertyId, todayIso)).items;
}

export interface EngAccessRow {
  username: string;
  can_create_wo: boolean;
  can_engineer: boolean;
  can_view: boolean;
}

/** Semua baris hak Engineering properti ini (hanya admin yang bisa membaca semuanya). */
export async function listEngAccess(propertyId: string): Promise<{ rows: EngAccessRow[]; schemaReady: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("eng_user_access")
    .select("username, can_create_wo, can_engineer, can_view")
    .eq("property_id", propertyId);
  if (error) {
    if (isMissingSchema(error)) return { rows: [], schemaReady: false };
    throw new Error(`Hak akses Engineering gagal dibaca: ${error.message}`);
  }
  return { rows: (data ?? []) as EngAccessRow[], schemaReady: true };
}
