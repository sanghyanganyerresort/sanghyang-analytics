#!/usr/bin/env node
/**
 * Skrip CLI developer baca-saja untuk mendekripsi password terakhir akun Sanghyang Analytics
 * dari tabel privat `public.user_password_escrow` memakai AES-256-GCM dan AAD `user_id`.
 *
 * Contoh pemakaian:
 *   node scripts/ops/decrypt-user-password.mjs --username owner
 *   node scripts/ops/decrypt-user-password.mjs --username devita --env .env.development.local
 */
import { createDecipheriv } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const ESCROW_CIPHER = "aes-256-gcm";
const ESCROW_KEY_BYTES = 32;
const ESCROW_IV_BYTES = 12;
const ESCROW_TAG_BYTES = 16;
const ESCROW_AAD_SUFFIX = ":user_password_escrow:password_ciphertext";

const FALLBACK_DOMAIN = "sanghyang-analytics.local";

const EMAIL_TO_USERNAME_MAP = {
  "demon@gmail.com": "demon",
};

const USERNAME_ALIAS_MAP = {
  direksi: "owner",
};

export function normalizeEscrowLookupUsername(rawInput) {
  const cleaned = String(rawInput ?? "").trim().toLowerCase();
  if (!cleaned) return "";
  if (Object.hasOwn(EMAIL_TO_USERNAME_MAP, cleaned)) {
    return EMAIL_TO_USERNAME_MAP[cleaned];
  }
  const stripped = cleaned.endsWith(`@${FALLBACK_DOMAIN}`)
    ? cleaned.slice(0, -(FALLBACK_DOMAIN.length + 1))
    : cleaned;
  return Object.hasOwn(USERNAME_ALIAS_MAP, stripped)
    ? USERNAME_ALIAS_MAP[stripped]
    : stripped;
}

export function parseEnvFile(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

export function parseEscrowKey(rawKey) {
  const raw = String(rawKey ?? "").trim();
  if (!raw) {
    throw new Error("Variabel PASSWORD_ESCROW_KEY kosong atau tidak ditemukan pada berkas env.");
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

export function decryptEscrowRecord(row, keyBuffer) {
  const userId = String(row?.user_id ?? "").trim();
  if (!userId) throw new Error("Kolom user_id kosong pada baris password escrow.");
  const iv = Buffer.from(String(row.iv ?? ""), "base64");
  const authTag = Buffer.from(String(row.auth_tag ?? ""), "base64");
  const ciphertext = Buffer.from(String(row.password_ciphertext ?? ""), "base64");

  if (iv.length !== ESCROW_IV_BYTES) {
    throw new Error("Panjang IV password escrow tidak valid (harus 12 byte).");
  }
  if (authTag.length !== ESCROW_TAG_BYTES) {
    throw new Error("Panjang auth_tag password escrow tidak valid (harus 16 byte).");
  }

  const decipher = createDecipheriv(ESCROW_CIPHER, keyBuffer, iv);
  decipher.setAAD(Buffer.from(`${userId}${ESCROW_AAD_SUFFIX}`, "utf8"));
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

export function parseCliArgs(argv) {
  let username = "";
  let envPath = ".env.local";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--username" || arg === "-u") {
      username = String(argv[i + 1] ?? "").trim();
      i += 1;
    } else if (arg.startsWith("--username=")) {
      username = arg.slice("--username=".length).trim();
    } else if (arg === "--env" || arg === "-e") {
      envPath = String(argv[i + 1] ?? "").trim() || ".env.local";
      i += 1;
    } else if (arg.startsWith("--env=")) {
      envPath = arg.slice("--env=".length).trim() || ".env.local";
    }
  }

  return { username, envPath, help };
}

async function main() {
  const { username, envPath, help } = parseCliArgs(process.argv.slice(2));
  if (help || !username) {
    console.log(
      "Pemakaian: node scripts/ops/decrypt-user-password.mjs --username <nama> [--env .env.local|.env.development.local]",
    );
    process.exit(help ? 0 : 1);
  }

  const resolvedEnvPath = path.resolve(process.cwd(), envPath);
  if (!fs.existsSync(resolvedEnvPath)) {
    console.error(`Berkas env tidak ditemukan: ${envPath}`);
    process.exit(1);
  }

  const envMap = parseEnvFile(fs.readFileSync(resolvedEnvPath, "utf8"));
  const supabaseUrl = String(envMap.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
  const supabaseSecretKey = String(envMap.SUPABASE_SECRET_KEY ?? "").trim();
  const rawEscrowKey = String(envMap.PASSWORD_ESCROW_KEY ?? "").trim();

  if (!supabaseUrl) {
    console.error(`NEXT_PUBLIC_SUPABASE_URL belum diisi pada ${envPath}.`);
    process.exit(1);
  }
  if (!supabaseSecretKey) {
    console.error(`SUPABASE_SECRET_KEY belum diisi pada ${envPath}.`);
    process.exit(1);
  }

  let keyBuffer;
  try {
    keyBuffer = parseEscrowKey(rawEscrowKey);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const canonicalUsername = normalizeEscrowLookupUsername(username);

  const supabase = createClient(supabaseUrl, supabaseSecretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: row, error } = await supabase
    .from("user_password_escrow")
    .select("user_id, username, password_ciphertext, iv, auth_tag, key_version, version, updated_at, updated_by")
    .eq("username", canonicalUsername)
    .maybeSingle();

  if (error) {
    console.error(`Gagal membaca public.user_password_escrow: ${error.message}`);
    process.exit(1);
  }
  if (!row) {
    console.error(
      `Data password escrow untuk username "${canonicalUsername}" tidak ditemukan (akun belum pernah dibuat/diubah sandinya sejak escrow aktif).`,
    );
    process.exit(1);
  }

  let plaintext;
  try {
    plaintext = decryptEscrowRecord(row, keyBuffer);
  } catch (err) {
    console.error(`Dekripsi password escrow gagal (kunci atau AAD tidak cocok): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  console.log(`Username   : ${row.username}`);
  console.log(`Updated At : ${row.updated_at}`);
  console.log(`Updated By : ${row.updated_by}`);
  console.log(`Version    : ${row.version} (key v${row.key_version})`);
  console.log(`Password   : ${plaintext}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
