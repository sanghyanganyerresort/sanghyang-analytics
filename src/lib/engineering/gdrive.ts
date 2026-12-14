import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export const GDRIVE_PATH_PREFIX = "gdrive:";
export const GDRIVE_APP_ROOT_DEFAULT_NAME = "Sanghyang Analytics";
export const GDRIVE_BAPP_ROOT_DEFAULT_NAME = "Foto BAPP";

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const DRIVE_TIMEOUT_MS = 20_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

const BULAN_ID = [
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

export interface GoogleDriveBappConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  rootFolderId: string;
}

export interface BappDriveUploadInput {
  propertyId: string;
  jobId: string;
  jobNumber: string;
  jobTitle: string;
  completedDate: string;
  photos: {
    slot: "before" | "after";
    ext: "jpg" | "png" | "webp";
    contentType: string;
    bytes: Buffer;
  }[];
}

export interface BappDriveUploadResult {
  folderId: string;
  monthFolderId: string;
  uploadedFileIds: string[];
  paths: Partial<Record<"before" | "after", string>>;
}

let cachedToken: { key: string; token: string; expiresAt: number } | null = null;

/** Hanya untuk pengujian unit agar cache token tidak terbawa antar test. */
export function _resetGoogleDriveTokenCache(): void {
  cachedToken = null;
}

function readOAuthClientPair(
  env: Record<string, string | undefined>,
): { clientId: string; clientSecret: string } | null {
  const inline = env.GOOGLE_DRIVE_OAUTH_CLIENT_JSON?.trim() || env.GOOGLE_OAUTH_CLIENT_JSON?.trim();
  let raw: string | null = inline || null;
  if (!raw) {
    const file = env.GA4_CREDENTIALS_FILE?.trim();
    if (file && existsSync(file)) {
      raw = readFileSync(file, "utf8");
    }
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const container =
      (parsed.installed as Record<string, unknown> | undefined) ??
      (parsed.web as Record<string, unknown> | undefined) ??
      parsed;
    const clientId = typeof container.client_id === "string" ? container.client_id.trim() : "";
    const clientSecret = typeof container.client_secret === "string" ? container.client_secret.trim() : "";
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret };
  } catch {
    return null;
  }
}

export function getGoogleDriveBappConfig(
  env: Record<string, string | undefined> = process.env,
): GoogleDriveBappConfig | null {
  const refreshToken = env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() || "";
  const rootFolderId = env.GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID?.trim() || "";
  if (!refreshToken || !rootFolderId || !DRIVE_FILE_ID_RE.test(rootFolderId)) return null;
  const oauth = readOAuthClientPair(env);
  if (!oauth) return null;
  return {
    clientId: oauth.clientId,
    clientSecret: oauth.clientSecret,
    refreshToken,
    rootFolderId,
  };
}

export function isGoogleDriveBappConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return getGoogleDriveBappConfig(env) !== null;
}

export function isGdrivePhotoPath(path: string | null | undefined): boolean {
  return typeof path === "string" && path.startsWith(GDRIVE_PATH_PREFIX);
}

export function buildGdrivePhotoPath(propertyId: string, jobId: string, fileId: string): string {
  if (!UUID_RE.test(propertyId) || !UUID_RE.test(jobId) || !DRIVE_FILE_ID_RE.test(fileId)) {
    throw new Error("Identitas foto Google Drive tidak valid.");
  }
  return `${GDRIVE_PATH_PREFIX}${propertyId}/${jobId}/${fileId}`;
}

/**
 * Memastikan referensi `gdrive:<property_id>/<job_id>/<file_id>` milik properti dan pekerjaan yang benar.
 * Mengembalikan `fileId` bila cocok, atau `null` bila format rusak atau milik pekerjaan lain.
 */
export function parseGdrivePhotoPath(
  path: string | null | undefined,
  expectedPropertyId: string,
  expectedJobId: string,
): string | null {
  if (!path || !path.startsWith(GDRIVE_PATH_PREFIX) || path.includes("..")) return null;
  const expectedPrefix = `${GDRIVE_PATH_PREFIX}${expectedPropertyId}/${expectedJobId}/`;
  if (!path.startsWith(expectedPrefix)) return null;
  const fileId = path.slice(expectedPrefix.length);
  return DRIVE_FILE_ID_RE.test(fileId) ? fileId : null;
}

function sanitizeDriveSegment(raw: string, maxLen: number): string {
  return raw
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .trim()
    .replace(/^[-.\s]+|[-.\s]+$/g, "")
    .slice(0, maxLen)
    .trim();
}

/** Nama folder bulan (Pilihan A): `2026-12 (Desember 2026)`. */
export function formatBappMonthFolderName(completedDateIso: string): { monthKey: string; folderName: string } {
  const m = ISO_DATE_RE.exec(completedDateIso.trim());
  if (!m) throw new Error("Tanggal selesai BAPP tidak valid untuk nama folder.");
  const [, year, monthStr] = m;
  const monthIndex = Number(monthStr) - 1;
  const monthLabel = BULAN_ID[monthIndex];
  if (!monthLabel) throw new Error("Bulan selesai BAPP tidak valid untuk nama folder.");
  const monthKey = `${year}-${monthStr}`;
  return { monthKey, folderName: `${monthKey} (${monthLabel} ${year})` };
}

/** Nama folder per BAPP di dalam folder bulan: `BAPP 14-12-2026 - WO-2026-12-0007 - Perbaikan AC`. */
export function formatBappJobFolderName(completedDateIso: string, jobNumber: string, jobTitle: string): string {
  const m = ISO_DATE_RE.exec(completedDateIso.trim());
  if (!m) throw new Error("Tanggal selesai BAPP tidak valid untuk nama folder.");
  const [, year, month, day] = m;
  const datePart = `${day}-${month}-${year}`;
  const cleanNumber = sanitizeDriveSegment(jobNumber, 32);
  const cleanTitle = sanitizeDriveSegment(jobTitle, 64);
  const parts = [`BAPP ${datePart}`];
  if (cleanNumber) parts.push(cleanNumber);
  if (cleanTitle) parts.push(cleanTitle);
  return parts.join(" - ");
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function getAccessToken(config: GoogleDriveBappConfig): Promise<string> {
  const cacheKey = createHash("sha256")
    .update(`${config.clientId}:${config.refreshToken}`)
    .digest("hex")
    .slice(0, 16);
  const now = Date.now();
  if (cachedToken && cachedToken.key === cacheKey && cachedToken.expiresAt > now + 60_000) {
    return cachedToken.token;
  }
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) {
    const code = json.error ? ` (${json.error})` : "";
    throw new Error(`Izin Google Drive gagal disegarkan${code}. Hubungi admin untuk menyambungkan ulang Google Drive.`);
  }
  const ttlSec = typeof json.expires_in === "number" && json.expires_in > 120 ? json.expires_in : 3000;
  cachedToken = { key: cacheKey, token: json.access_token, expiresAt: now + ttlSec * 1000 };
  return json.access_token;
}

async function driveJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS) });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let reason = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } };
      if (parsed.error?.message) reason = parsed.error.message;
    } catch {
      // Gunakan kode HTTP bawaan bila balasan bukan JSON.
    }
    throw new Error(`Google Drive menolak permintaan: ${reason}`);
  }
  return (await res.json()) as T;
}

async function findOrCreateMonthFolder(
  rootFolderId: string,
  completedDateIso: string,
  token: string,
): Promise<string> {
  const { monthKey, folderName } = formatBappMonthFolderName(completedDateIso);
  const q = [
    `'${escapeDriveQueryLiteral(rootFolderId)}' in parents`,
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    "trashed = false",
    `(appProperties has { key='bappMonth' and value='${escapeDriveQueryLiteral(monthKey)}' } or name = '${escapeDriveQueryLiteral(folderName)}')`,
  ].join(" and ");
  const listUrl = `${DRIVE_API_BASE}/files?${new URLSearchParams({
    q,
    fields: "files(id,name)",
    pageSize: "5",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  })}`;
  const listed = await driveJson<{ files?: { id: string; name: string }[] }>(listUrl, {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
  const existing = listed.files?.[0];
  if (existing?.id) return existing.id;

  const created = await driveJson<{ id: string }>(`${DRIVE_API_BASE}/files?fields=id&supportsAllDrives=true`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [rootFolderId],
      appProperties: {
        app: "sanghyang-analytics",
        role: "bapp-month",
        bappMonth: monthKey,
      },
    }),
  });
  if (!created.id) throw new Error("Google Drive tidak mengembalikan ID folder bulan.");
  return created.id;
}

async function createBappJobFolder(
  monthFolderId: string,
  input: { propertyId: string; jobId: string; jobNumber: string; jobTitle: string; completedDate: string },
  token: string,
): Promise<string> {
  const folderName = formatBappJobFolderName(input.completedDate, input.jobNumber, input.jobTitle);
  const created = await driveJson<{ id: string }>(`${DRIVE_API_BASE}/files?fields=id&supportsAllDrives=true`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [monthFolderId],
      appProperties: {
        app: "sanghyang-analytics",
        role: "bapp-job",
        propertyId: input.propertyId,
        jobId: input.jobId,
      },
    }),
  });
  if (!created.id) throw new Error("Google Drive tidak mengembalikan ID folder BAPP.");
  return created.id;
}

function buildMultipartBody(metadata: Record<string, unknown>, contentType: string, bytes: Buffer): {
  boundary: string;
  body: Buffer;
} {
  const boundary = `sanghyang_bapp_${randomBytes(12).toString("hex")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return { boundary, body: Buffer.concat([head, bytes, tail]) };
}

async function uploadSinglePhotoToFolder(
  folderId: string,
  propertyId: string,
  jobId: string,
  photo: BappDriveUploadInput["photos"][number],
  token: string,
): Promise<string> {
  const filename = `${photo.slot === "before" ? "sebelum" : "sesudah"}.${photo.ext}`;
  const metadata = {
    name: filename,
    parents: [folderId],
    appProperties: {
      app: "sanghyang-analytics",
      role: "bapp-photo",
      propertyId,
      jobId,
      slot: photo.slot,
    },
  };
  const { boundary, body } = buildMultipartBody(metadata, photo.contentType, photo.bytes);
  const uploaded = await driveJson<{ id: string }>(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id&supportsAllDrives=true`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": `multipart/related; boundary=${boundary}`,
      },
      body: new Uint8Array(body),
    },
  );
  if (!uploaded.id || !DRIVE_FILE_ID_RE.test(uploaded.id)) {
    throw new Error("Google Drive tidak mengembalikan ID foto yang valid.");
  }
  return uploaded.id;
}

/**
 * Mengunggah foto BAPP (sebelum/sesudah) ke Google Drive dengan susunan Pilihan A:
 * `<Root Folder> / YYYY-MM (NamaBulan YYYY) / BAPP DD-MM-YYYY - <Nomor> - <Judul> / sebelum.jpg & sesudah.jpg`.
 * Bila terjadi galat di tengah jalan, file dan folder BAPP yang sempat dibuat otomatis dihapus kembali.
 */
export async function uploadBappPhotosToGoogleDrive(
  input: BappDriveUploadInput,
  env: Record<string, string | undefined> = process.env,
): Promise<BappDriveUploadResult> {
  const config = getGoogleDriveBappConfig(env);
  if (!config) {
    throw new Error("Penyimpanan foto Google Drive belum terkonfigurasi.");
  }
  if (input.photos.length === 0) {
    throw new Error("Tidak ada foto BAPP yang diunggah.");
  }
  const token = await getAccessToken(config);
  const monthFolderId = await findOrCreateMonthFolder(config.rootFolderId, input.completedDate, token);
  const jobFolderId = await createBappJobFolder(monthFolderId, input, token);
  const uploadedFileIds: string[] = [];
  const paths: Partial<Record<"before" | "after", string>> = {};
  try {
    for (const photo of input.photos) {
      const fileId = await uploadSinglePhotoToFolder(jobFolderId, input.propertyId, input.jobId, photo, token);
      uploadedFileIds.push(fileId);
      paths[photo.slot] = buildGdrivePhotoPath(input.propertyId, input.jobId, fileId);
    }
    return { folderId: jobFolderId, monthFolderId, uploadedFileIds, paths };
  } catch (err) {
    await deleteDriveItems([...uploadedFileIds, jobFolderId], env);
    throw err;
  }
}

/** Menghapus berkas/folder yatim di Google Drive saat transaksi BAPP gagal; 404 diabaikan dengan aman. */
export async function deleteDriveItems(
  itemIds: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const validIds = itemIds.filter((id) => DRIVE_FILE_ID_RE.test(id));
  if (validIds.length === 0) return;
  const config = getGoogleDriveBappConfig(env);
  if (!config) return;
  let token: string;
  try {
    token = await getAccessToken(config);
  } catch (err) {
    console.warn(`[engineering-gdrive] gagal menyegarkan izin saat bersih-bersih: ${(err as Error).message}`);
    return;
  }
  for (const id of validIds) {
    try {
      const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(id)}?supportsAllDrives=true`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS),
      });
      if (!res.ok && res.status !== 404) {
        console.warn(`[engineering-gdrive] item yatim ${id} gagal dihapus (HTTP ${res.status})`);
      }
    } catch (err) {
      console.warn(`[engineering-gdrive] item yatim ${id} gagal dihapus: ${(err as Error).message}`);
    }
  }
}

/**
 * Mengunduh foto BAPP privat dari Google Drive setelah memverifikasi `appProperties.propertyId` dan `jobId`
 * cocok dengan pekerjaan yang diminta (anti-IDOR berlapis di luar pemeriksaan RLS database).
 */
export async function downloadBappPhotoFromGoogleDrive(
  fileId: string,
  expectedPropertyId: string,
  expectedJobId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  if (!DRIVE_FILE_ID_RE.test(fileId) || !UUID_RE.test(expectedPropertyId) || !UUID_RE.test(expectedJobId)) {
    return null;
  }
  const config = getGoogleDriveBappConfig(env);
  if (!config) {
    throw new Error("Penyimpanan foto Google Drive belum terkonfigurasi.");
  }
  const token = await getAccessToken(config);
  const metaRes = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,mimeType,trashed,appProperties&supportsAllDrives=true`,
    {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS),
    },
  );
  if (metaRes.status === 404) return null;
  if (!metaRes.ok) {
    throw new Error(`Metadata foto Google Drive gagal dibaca (HTTP ${metaRes.status}).`);
  }
  const meta = (await metaRes.json()) as {
    id?: string;
    mimeType?: string;
    trashed?: boolean;
    appProperties?: Record<string, string>;
  };
  if (meta.trashed || !meta.mimeType || !ALLOWED_IMAGE_MIMES.has(meta.mimeType)) return null;
  if (meta.appProperties?.propertyId !== expectedPropertyId || meta.appProperties?.jobId !== expectedJobId) {
    return null;
  }

  const mediaRes = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS),
    },
  );
  if (mediaRes.status === 404) return null;
  if (!mediaRes.ok) {
    throw new Error(`Isi foto Google Drive gagal diunduh (HTTP ${mediaRes.status}).`);
  }
  return { bytes: await mediaRes.arrayBuffer(), contentType: meta.mimeType };
}
