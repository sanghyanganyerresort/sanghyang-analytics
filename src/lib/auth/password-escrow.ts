import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";

const ESCROW_CIPHER = "aes-256-gcm";
const ESCROW_KEY_BYTES = 32;
const ESCROW_IV_BYTES = 12;
const ESCROW_TAG_BYTES = 16;
const ESCROW_KEY_VERSION = 1;
const ESCROW_AAD_SUFFIX = ":user_password_escrow:password_ciphertext";

export interface EncryptedEscrowPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export type EncryptedEscrowRecord =
  | { ciphertext: string; iv: string; authTag: string }
  | { password_ciphertext: string; iv: string; auth_tag: string };

export interface UpsertEscrowInput {
  userId: string;
  username: string;
  plaintext: string;
  updatedBy: string;
}

export type AdminClient = ReturnType<typeof createAdminClient>;

function resolveEnv(env?: Record<string, string | undefined>): Record<string, string | undefined> {
  return env ?? process.env;
}

function parseEscrowKey(env?: Record<string, string | undefined>): Buffer {
  const raw = resolveEnv(env).PASSWORD_ESCROW_KEY?.trim() ?? "";
  if (!raw) {
    throw new Error("Konfigurasi PASSWORD_ESCROW_KEY belum diisi.");
  }

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const key = Buffer.from(raw, "hex");
    if (key.length === ESCROW_KEY_BYTES) return key;
  }

  if (/^[A-Za-z0-9+/]{43}=?$|^[A-Za-z0-9_-]{43}=?$/.test(raw)) {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.endsWith("=") ? normalized : `${normalized}=`;
    const key = Buffer.from(padded, "base64");
    if (key.length === ESCROW_KEY_BYTES && key.toString("base64") === padded) {
      return key;
    }
  }

  throw new Error("Format PASSWORD_ESCROW_KEY tidak valid: harus 64 karakter hex atau 32-byte base64.");
}

function buildEscrowAad(userId: string): Buffer {
  const cleanId = userId.trim();
  if (!cleanId) {
    throw new Error("userId wajib diisi untuk enkripsi password escrow.");
  }
  return Buffer.from(`${cleanId}${ESCROW_AAD_SUFFIX}`, "utf8");
}

/** True bila variabel lingkungan PASSWORD_ESCROW_KEY terisi (tidak kosong). */
export function isPasswordEscrowConfigured(env?: Record<string, string | undefined>): boolean {
  return Boolean(resolveEnv(env).PASSWORD_ESCROW_KEY?.trim());
}

/**
 * Memastikan konfigurasi `PASSWORD_ESCROW_KEY` sah sebelum memutasi Supabase Auth agar
 * sandi akun dan arsip `public.user_password_escrow` tidak pernah menyimpang.
 * Di produksi, kunci wajib terisi; di non-produksi, kunci kosong diperbolehkan, tetapi bila terisi formatnya wajib valid.
 */
export function assertValidPasswordEscrowConfig(env?: Record<string, string | undefined>): void {
  const activeEnv = resolveEnv(env);
  if (!isPasswordEscrowConfigured(activeEnv)) {
    if (activeEnv.NODE_ENV === "production") {
      throw new Error("Konfigurasi PASSWORD_ESCROW_KEY belum lengkap di server produksi.");
    }
    return;
  }
  parseEscrowKey(activeEnv);
}

/**
 * Mengenkripsi sandi dengan AES-256-GCM memakai IV acak 12-byte dan AAD terikat userId + nama kolom
 * (`${userId}:user_password_escrow:password_ciphertext`) sesuai standar keamanan dasar.
 */
export function encryptEscrowPassword(
  userId: string,
  plaintext: string,
  env?: Record<string, string | undefined>,
): EncryptedEscrowPayload {
  if (!plaintext) {
    throw new Error("Sandi untuk enkripsi escrow tidak boleh kosong.");
  }
  const key = parseEscrowKey(env);
  const aad = buildEscrowAad(userId);
  const iv = randomBytes(ESCROW_IV_BYTES);
  const cipher = createCipheriv(ESCROW_CIPHER, key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyVersion: ESCROW_KEY_VERSION,
  };
}

/** Mendekripsi catatan password escrow AES-256-GCM; gagal cepat bila kunci, IV, authTag, atau AAD userId tidak cocok. */
export function decryptEscrowPassword(
  userId: string,
  record: EncryptedEscrowRecord,
  env?: Record<string, string | undefined>,
): string {
  const key = parseEscrowKey(env);
  const aad = buildEscrowAad(userId);
  const ciphertextB64 = "ciphertext" in record ? record.ciphertext : record.password_ciphertext;
  const authTagB64 = "authTag" in record ? record.authTag : record.auth_tag;
  const iv = Buffer.from(record.iv, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const ciphertext = Buffer.from(ciphertextB64, "base64");

  if (iv.length !== ESCROW_IV_BYTES) {
    throw new Error("IV password escrow tidak valid (harus 12 byte).");
  }
  if (authTag.length !== ESCROW_TAG_BYTES) {
    throw new Error("Auth tag password escrow tidak valid (harus 16 byte).");
  }

  const decipher = createDecipheriv(ESCROW_CIPHER, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

/**
 * Menyimpan atau memperbarui sandi terenkripsi di `public.user_password_escrow` (hanya `service_role`)
 * dengan kenaikan kolom `version` secara OCC-safe. Pada produksi (`NODE_ENV === "production"`),
 * ketiadaan `PASSWORD_ESCROW_KEY` melempar galat agar arsip sandi tidak pernah gagal diam-diam.
 */
export async function upsertUserPasswordEscrow(
  adminClient: AdminClient,
  input: UpsertEscrowInput,
  env?: Record<string, string | undefined>,
): Promise<{ stored: boolean; version: number | null }> {
  const activeEnv = resolveEnv(env);
  if (!isPasswordEscrowConfigured(activeEnv)) {
    if (activeEnv.NODE_ENV === "production") {
      throw new Error("PASSWORD_ESCROW_KEY wajib diisi di produksi untuk menyimpan arsip sandi terenkripsi.");
    }
    return { stored: false, version: null };
  }

  const userId = input.userId.trim();
  const username = input.username.trim().toLowerCase();
  const updatedBy = input.updatedBy.trim().toLowerCase();
  if (!userId || !username || !updatedBy) {
    throw new Error("userId, username, dan updatedBy wajib diisi untuk menyimpan password escrow.");
  }

  const encrypted = encryptEscrowPassword(userId, input.plaintext, activeEnv);
  const nowIso = new Date().toISOString();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data: existing, error: readErr } = await adminClient
      .from("user_password_escrow")
      .select("version")
      .eq("user_id", userId)
      .maybeSingle();

    if (readErr) {
      throw new Error(`Gagal membaca arsip sandi terenkripsi: ${readErr.message}`);
    }

    if (!existing) {
      const { data: inserted, error: insertErr } = await adminClient
        .from("user_password_escrow")
        .insert({
          user_id: userId,
          username,
          password_ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          auth_tag: encrypted.authTag,
          key_version: encrypted.keyVersion,
          version: 1,
          updated_at: nowIso,
          updated_by: updatedBy,
        })
        .select("version")
        .maybeSingle();

      if (!insertErr && inserted) {
        return { stored: true, version: Number(inserted.version) };
      }
      if (insertErr?.code === "23505" && attempt === 0) {
        continue;
      }
      throw new Error(`Gagal menyimpan arsip sandi terenkripsi: ${insertErr?.message ?? "insert gagal"}`);
    }

    const currentVersion = Number(existing.version);
    const nextVersion = currentVersion + 1;
    const { data: updated, error: updateErr } = await adminClient
      .from("user_password_escrow")
      .update({
        username,
        password_ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        auth_tag: encrypted.authTag,
        key_version: encrypted.keyVersion,
        version: nextVersion,
        updated_at: nowIso,
        updated_by: updatedBy,
      })
      .eq("user_id", userId)
      .eq("version", currentVersion)
      .select("version")
      .maybeSingle();

    if (updateErr) {
      throw new Error(`Gagal memperbarui arsip sandi terenkripsi: ${updateErr.message}`);
    }
    if (updated) {
      return { stored: true, version: Number(updated.version) };
    }
  }

  throw new Error("OCC Conflict (409): arsip sandi terenkripsi sedang diperbarui bersamaan. Coba lagi.");
}
