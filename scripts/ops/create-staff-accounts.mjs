/**
 * Membuat akun staf yang disetujui pemilik (11 Des 2026) di Supabase Auth. DIJALANKAN PEMILIK, bukan agen.
 *
 *   Lihat dulu akun mana yang akan dibuat (tanpa kata sandi, tanpa mengubah apa pun):
 *     node scripts/ops/create-staff-accounts.mjs --dry-run
 *
 *   Buat akun yang belum ada (kata sandi awal bersama diketik tersembunyi, lalu konfirmasi "YA"):
 *     node scripts/ops/create-staff-accounts.mjs
 *
 *   Tanpa layar ketik (mis. dari skrip lain): kata sandi dibaca dari baris pertama stdin dan wajib --yes.
 *
 * Alamat Supabase dan kunci rahasia dibaca dari .env.local tanpa dicetak. Kata sandi tidak pernah diambil dari
 * argumen, env, atau log. Akun yang sudah ada dilewati dan kata sandinya TIDAK diubah. Akun baru dibuat persis seperti
 * tombol "Tambah user" di Pengaturan (`createUser` di src/lib/actions/users.ts): email `<username>@sanghyang-analytics.local`,
 * kata sandi, dan email langsung terkonfirmasi, tanpa metadata tambahan; profil staf aktif beserta properti dibuat trigger
 * `handle_new_auth_user`. Penjaga duplikatnya juga sama: username khusus (`demon` dengan alamat lamanya, alias `direksi`)
 * tidak pernah dibuat, dan akun dianggap sudah ada bila emailnya sama atau akun aplikasi kanonik lain memakai username
 * yang sama. Kata sandi awal TIDAK disimpan ke arsip sandi terenkripsi (`user_password_escrow`) sampai pemilik
 * memutuskannya.
 * Hak akses tiap akun mengikuti `STAFF_ACCESS` (src/lib/auth/capabilities.ts), bukan skrip ini.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";

/** Sama dengan kunci `STAFF_ACCESS` tanpa alias login `direksi` (alias akun owner); diuji di create-staff-accounts.test.ts. */
export const STAFF_USERNAMES = Object.freeze([
  "farras",
  "demon",
  "awi",
  "trian",
  "hera",
  "kukuh",
  "fadil",
  "farhan",
  "devita",
  "gita",
  "dian",
  "rahadika",
  "ajo",
  "ridwan",
  "supomo",
  "vino",
  "fadli",
  "lantita",
  "dewa",
  "yudi",
  "meli",
  "romi",
  "andri",
  "fo",
  "liani",
  "friska",
  "fela",
  "gm",
  "owner",
]);

const APP_DOMAIN = "sanghyang-analytics.local";
// Akun lama dengan alamat asli dan alias login; sama dengan EMAIL_BY_USERNAME dan LOGIN_ALIAS_TO_EMAIL di
// src/lib/auth/username.ts (diuji di create-staff-accounts.test.ts).
const EMAIL_BY_USERNAME = Object.freeze({ demon: "demon@gmail.com" });
const LOGIN_ALIAS_TO_EMAIL = Object.freeze({ direksi: "owner@sanghyang-analytics.local" });
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 72;

export function emailForUsername(username) {
  const key = String(username).trim().toLowerCase();
  return EMAIL_BY_USERNAME[key] ?? LOGIN_ALIAS_TO_EMAIL[key] ?? `${key}@${APP_DOMAIN}`;
}

/** Username dengan alamat khusus atau alias login; `createUser` menolaknya, skrip ini tidak pernah membuatnya. */
export function isReservedUsername(username) {
  const key = String(username).trim().toLowerCase();
  return Object.hasOwn(EMAIL_BY_USERNAME, key) || Object.hasOwn(LOGIN_ALIAS_TO_EMAIL, key);
}

/** Username akun aplikasi kanonik untuk sebuah email, atau null bila bukan akun aplikasi (sama dengan isAppAccount). */
function canonicalAppUsername(email) {
  const key = String(email).trim().toLowerCase();
  const mapped = Object.keys(EMAIL_BY_USERNAME).find((u) => EMAIL_BY_USERNAME[u] === key);
  const username = mapped ?? (key.endsWith(`@${APP_DOMAIN}`) ? key.slice(0, -(APP_DOMAIN.length + 1)) : null);
  if (!username || username.includes("@")) return null;
  return emailForUsername(username) === key ? username : null;
}

/**
 * Memisahkan akun yang perlu dibuat dari yang sudah ada, dengan penjaga duplikat yang sama dengan `createUser`:
 * sudah ada bila emailnya sama (huruf kecil) atau akun aplikasi kanonik lain memakai username yang sama.
 * Username khusus (`demon`, `direksi`) masuk `reserved` dan tidak pernah dibuat.
 */
export function planAccounts(usernames, existingEmails) {
  const existingList = [...existingEmails].map((e) => String(e).trim().toLowerCase());
  const existing = new Set(existingList);
  const existingUsernames = new Set(existingList.map(canonicalAppUsername).filter(Boolean));
  const toCreate = [];
  const skipped = [];
  const reserved = [];
  for (const username of usernames) {
    const email = emailForUsername(username);
    if (existing.has(email) || existingUsernames.has(username)) skipped.push({ username, email });
    else if (isReservedUsername(username)) reserved.push({ username, email });
    else toCreate.push({ username, email });
  }
  return { toCreate, skipped, reserved };
}

export function validateStartingPassword(password) {
  if (!password) return "Kata sandi kosong.";
  if (password.length < MIN_PASSWORD_LENGTH) return `Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Kata sandi paling panjang ${MAX_PASSWORD_LENGTH} karakter.`;
  return null;
}

export function parseArgs(argv) {
  const opts = { dryRun: false, yes: false };
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--yes") opts.yes = true;
    else throw new Error(`Argumen tidak dikenal: ${arg}. Yang tersedia: --dry-run, --yes. Kata sandi tidak boleh lewat argumen.`);
  }
  return opts;
}

function readSupabaseConfig(projectRoot) {
  const file = path.join(projectRoot, ".env.local");
  if (!fs.existsSync(file)) throw new Error(".env.local tidak ditemukan di folder proyek.");
  const env = parseEnv(fs.readFileSync(file, "utf8"));
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const secretKey = env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !URL.canParse(url)) throw new Error("NEXT_PUBLIC_SUPABASE_URL di .env.local kosong atau tidak valid.");
  if (!secretKey) throw new Error("SUPABASE_SECRET_KEY di .env.local kosong.");
  return { url, secretKey, host: new URL(url).hostname };
}

async function listAllEmails(admin) {
  const emails = [];
  const perPage = 1000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Daftar akun Supabase tidak terbaca: ${error.message}`);
    for (const user of data.users) if (user.email) emails.push(user.email);
    if (data.users.length < perPage) return emails;
  }
}

/** Satu baris dari layar ketik; `hidden` menyembunyikan ketikan (untuk kata sandi). */
function askLine(question, { hidden = false } = {}) {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    muted = hidden;
  });
}

async function readFirstStdinLine() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    rl.close();
    return line.replace(/\r$/, "");
  }
  return "";
}

async function readStartingPassword(interactive) {
  if (!interactive) return readFirstStdinLine();
  const first = await askLine("Kata sandi awal untuk semua akun baru: ", { hidden: true });
  const problem = validateStartingPassword(first);
  if (problem) return first;
  const second = await askLine("Ulangi kata sandi awal: ", { hidden: true });
  if (first !== second) throw new Error("Kedua kata sandi tidak sama. Tidak ada akun yang dibuat.");
  return first;
}

function printSummary(rows) {
  console.log("\nRingkasan:");
  for (const row of rows) console.log(`  ${row.username.padEnd(10)} ${row.status}`);
  const count = (status) => rows.filter((r) => r.status.startsWith(status)).length;
  console.log(`\nDibuat ${count("dibuat")}, dilewati ${count("dilewati")}, gagal ${count("gagal")}.`);
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const config = readSupabaseConfig(projectRoot);
  const admin = createClient(config.url, config.secretKey, { auth: { autoRefreshToken: false, persistSession: false } });

  const { toCreate, skipped, reserved } = planAccounts(STAFF_USERNAMES, await listAllEmails(admin));
  console.log(`Supabase: ${config.host}`);
  console.log(`${toCreate.length} akun belum ada, ${skipped.length} sudah ada (dilewati, kata sandinya tidak diubah).`);
  if (reserved.length > 0) {
    console.log(`${reserved.length} akun khusus belum ada dan tidak dibuat skrip ini: ${reserved.map((r) => r.username).join(", ")}.`);
  }
  const untouched = [
    ...skipped.map(({ username }) => ({ username, status: "dilewati (sudah ada)" })),
    ...reserved.map(({ username }) => ({ username, status: "dilewati (akun khusus, tidak dibuat skrip)" })),
  ];

  if (opts.dryRun) {
    for (const { username, email } of toCreate) console.log(`  akan dibuat: ${username} (${email})`);
    for (const { username } of skipped) console.log(`  sudah ada:   ${username}`);
    for (const { username } of reserved) console.log(`  akun khusus: ${username}`);
    return 0;
  }
  if (toCreate.length === 0) {
    printSummary(untouched);
    return 0;
  }

  const interactive = Boolean(process.stdin.isTTY);
  const password = await readStartingPassword(interactive);
  const problem = validateStartingPassword(password);
  if (problem) throw new Error(`${problem} Tidak ada akun yang dibuat.`);

  if (interactive) {
    const answer = await askLine(`Buat ${toCreate.length} akun di ${config.host}? Ketik YA untuk lanjut: `);
    if (answer.trim().toUpperCase() !== "YA") {
      console.log("Dibatalkan. Tidak ada akun yang dibuat.");
      return 1;
    }
  } else if (!opts.yes) {
    throw new Error("Tanpa layar ketik, tambahkan --yes untuk mengonfirmasi. Tidak ada akun yang dibuat.");
  }

  const rows = [...untouched];
  for (const { username, email } of toCreate) {
    const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    // Pesan galat Supabase tidak memuat kata sandi; tetap hanya kode dan pesannya yang ditampilkan.
    rows.push({ username, status: error ? `gagal: ${error.code ?? error.status ?? "?"} ${error.message}` : "dibuat" });
  }
  rows.sort((a, b) => STAFF_USERNAMES.indexOf(a.username) - STAFF_USERNAMES.indexOf(b.username));
  printSummary(rows);
  return rows.some((r) => r.status.startsWith("gagal")) ? 1 : 0;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`Gagal: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
