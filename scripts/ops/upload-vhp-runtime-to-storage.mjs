#!/usr/bin/env node
/**
 * Mengunggah biner runtime proprietary Progress OpenEdge (o4glrt.jar & messages.jar)
 * dari mesin Ubuntu lokal ke Private Supabase Storage bucket (`source-files/vhp-runtime/`)
 * agar job cloud `vhp-cloud-sync` di `.github/workflows/nightly-market-scrape.yml` (jadwal malam)
 * dan `.github/workflows/vhp-cloud-stream.yml` (pemicu manual) dapat berjalan tanpa laptop
 * dan tanpa pernah menaruh JAR proprietary di repositori publik GitHub.
 *
 * Pemakaian (sekali saja oleh pemilik dengan `.env.local` berisi SUPABASE_SECRET_KEY):
 *   node --env-file=.env.local scripts/ops/upload-vhp-runtime-to-storage.mjs
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RUNTIME_DIR = path.join(ROOT, "vhp-linux/runtime/openedge");
const JARS = ["o4glrt.jar", "messages.jar"];

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
const secretKey = (process.env.SUPABASE_SECRET_KEY ?? "").trim();
const bucket = (process.env.SUPABASE_STORAGE_BUCKET ?? "source-files").trim();
const dryRun = process.argv.includes("--dry-run");

if (!supabaseUrl || !secretKey) {
  console.error("NEXT_PUBLIC_SUPABASE_URL dan SUPABASE_SECRET_KEY wajib terisi (gunakan --env-file=.env.local).");
  process.exit(1);
}

for (const name of JARS) {
  const fullPath = path.join(RUNTIME_DIR, name);
  if (!existsSync(fullPath)) {
    console.error(`Berkas runtime tidak ditemukan: ${fullPath}`);
    process.exit(1);
  }
  const bytes = readFileSync(fullPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sizeKb = Math.round(statSync(fullPath).size / 1024);
  const objectPath = `vhp-runtime/${name}`;

  if (dryRun) {
    console.log(`[dry-run] ${objectPath} (${sizeKb} KB, sha256=${sha256.slice(0, 16)}...) -> bucket ${bucket}`);
    continue;
  }

  const res = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${objectPath}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      apikey: secretKey,
      "Content-Type": "application/java-archive",
      "x-upsert": "true",
    },
    body: bytes,
  });

  if (!res.ok) {
    const body = await res.text();
    console.error(`Gagal mengunggah ${objectPath} (HTTP ${res.status}): ${body.slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`Terunggah: ${bucket}/${objectPath} (${sizeKb} KB, sha256=${sha256.slice(0, 16)}...)`);
}
