// Penyambungan izin Google Drive 1 kali untuk penyimpanan foto BAPP Engineering (Pilihan A).
// Memakai scope hak minimum `drive.file` (aplikasi hanya bisa mengakses folder & foto yang dibuatnya sendiri),
// otomatis membuat folder utama "Foto BAPP Engineering" di Google Drive pemilik, dan menyimpan
// GOOGLE_DRIVE_REFRESH_TOKEN + GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID ke `.env.local`.
//
// Pemakaian:
//   npx tsx scripts/ops/google-drive-oauth.ts        -> buka URL yang tampil, pilih akun Google, klik Izinkan
//   npx tsx scripts/ops/google-drive-oauth.ts --test -> uji koneksi & cek folder utama tanpa mengubah isi Drive
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { loadEnv } from "../../src/lib/marketing/config.ts";

const PORT = 8798;
const REDIRECT_URI = `http://127.0.0.1:${PORT}`;
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const DEFAULT_APP_ROOT_NAME = "Sanghyang Analytics";
const DEFAULT_BAPP_FOLDER_NAME = "Foto BAPP";

loadEnv();

function readOAuthClient(): { clientId: string; clientSecret: string } {
  const inline = process.env.GOOGLE_DRIVE_OAUTH_CLIENT_JSON?.trim() || process.env.GOOGLE_OAUTH_CLIENT_JSON?.trim();
  let raw: string | null = inline || null;
  if (!raw) {
    const file = process.env.GA4_CREDENTIALS_FILE?.trim();
    if (file && existsSync(file)) raw = readFileSync(file, "utf8");
  }
  if (!raw) throw new Error("GOOGLE_OAUTH_CLIENT_JSON atau GA4_CREDENTIALS_FILE belum terisi di .env.local");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const box =
    (parsed.installed as Record<string, unknown> | undefined) ??
    (parsed.web as Record<string, unknown> | undefined) ??
    parsed;
  const clientId = typeof box.client_id === "string" ? box.client_id.trim() : "";
  const clientSecret = typeof box.client_secret === "string" ? box.client_secret.trim() : "";
  if (!clientId || !clientSecret) throw new Error("client_id / client_secret tidak ditemukan pada kredensial Google OAuth.");
  return { clientId, clientSecret };
}

const envPath = resolve(import.meta.dirname, "..", "..", ".env.local");
function saveEnv(key: string, value: string): void {
  const text = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(envPath, re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, "\n")}${line}\n`, "utf8");
}

async function ensureRootFolder(accessToken: string, existingId?: string): Promise<{ id: string; name: string; webViewLink: string }> {
  if (existingId) {
    const check = await fetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(existingId)}?fields=id,name,trashed,webViewLink&supportsAllDrives=true`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    if (check.ok) {
      const f = (await check.json()) as { id: string; name: string; trashed?: boolean; webViewLink?: string };
      if (f.id && !f.trashed) {
        return { id: f.id, name: f.name, webViewLink: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}` };
      }
    }
  }

  const q = [
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    "trashed = false",
    "appProperties has { key='app' and value='sanghyang-analytics' }",
    "appProperties has { key='role' and value='bapp-root' }",
  ].join(" and ");
  const listRes = await fetch(
    `${DRIVE_API_BASE}/files?${new URLSearchParams({ q, fields: "files(id,name,webViewLink)", pageSize: "5" })}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  );
  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => "");
    throw new Error(`Google Drive API gagal dihubungi (HTTP ${listRes.status}). Pastikan Google Drive API sudah aktif di Google Cloud Console. ${errText.slice(0, 200)}`);
  }
  const listed = (await listRes.json()) as { files?: { id: string; name: string; webViewLink?: string }[] };
  const found = listed.files?.[0];
  if (found?.id) {
    return {
      id: found.id,
      name: found.name,
      webViewLink: found.webViewLink || `https://drive.google.com/drive/folders/${found.id}`,
    };
  }

  const appQ = [
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    "trashed = false",
    "appProperties has { key='app' and value='sanghyang-analytics' }",
    "appProperties has { key='role' and value='app-root' }",
  ].join(" and ");
  const appListRes = await fetch(
    `${DRIVE_API_BASE}/files?${new URLSearchParams({ q: appQ, fields: "files(id,name)", pageSize: "5" })}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  );
  if (!appListRes.ok) {
    const errText = await appListRes.text().catch(() => "");
    throw new Error(`Google Drive API gagal dihubungi (HTTP ${appListRes.status}). Pastikan Google Drive API sudah aktif di Google Cloud Console. ${errText.slice(0, 200)}`);
  }
  const appListed = (await appListRes.json()) as { files?: { id: string; name: string }[] };
  let appRootId = appListed.files?.[0]?.id;
  if (!appRootId) {
    const createAppRes = await fetch(`${DRIVE_API_BASE}/files?fields=id`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        name: DEFAULT_APP_ROOT_NAME,
        mimeType: DRIVE_FOLDER_MIME,
        appProperties: { app: "sanghyang-analytics", role: "app-root" },
      }),
    });
    if (!createAppRes.ok) {
      const errText = await createAppRes.text().catch(() => "");
      throw new Error(`Gagal membuat folder induk di Google Drive (HTTP ${createAppRes.status}): ${errText.slice(0, 200)}`);
    }
    appRootId = ((await createAppRes.json()) as { id: string }).id;
  }

  const createRes = await fetch(`${DRIVE_API_BASE}/files?fields=id,name,webViewLink`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      name: DEFAULT_BAPP_FOLDER_NAME,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [appRootId],
      appProperties: { app: "sanghyang-analytics", role: "bapp-root" },
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => "");
    throw new Error(`Gagal membuat folder utama di Google Drive (HTTP ${createRes.status}): ${errText.slice(0, 200)}`);
  }
  const created = (await createRes.json()) as { id: string; name: string; webViewLink?: string };
  return {
    id: created.id,
    name: created.name,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

async function runTest(): Promise<void> {
  const { clientId, clientSecret } = readOAuthClient();
  const refreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() || "";
  const rootFolderId = process.env.GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID?.trim() || "";
  if (!refreshToken || !rootFolderId) {
    throw new Error("GOOGLE_DRIVE_REFRESH_TOKEN atau GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID belum ada di .env.local.");
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(`Token Google Drive gagal disegarkan: ${tokenJson.error ?? tokenRes.status}`);
  }
  const folder = await ensureRootFolder(tokenJson.access_token, rootFolderId);
  console.log(`DRIVE_OK folder="${folder.name}" id=${folder.id} url=${folder.webViewLink}`);
}

async function runOAuth(): Promise<void> {
  const { clientId, clientSecret } = readOAuthClient();
  const stateNonce = randomBytes(16).toString("hex");
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "select_account consent",
    state: stateNonce,
  })}`;

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", REDIRECT_URI);
    const code = reqUrl.searchParams.get("code");
    const state = reqUrl.searchParams.get("state");
    if (!code) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("Menunggu izin Google Drive...");
      return;
    }
    if (state !== stateNonce) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Permintaan tidak cocok (state tidak valid). Ulangi dari tautan awal.");
      return;
    }
    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: REDIRECT_URI,
          grant_type: "authorization_code",
        }),
      });
      const json = (await tokenRes.json()) as { access_token?: string; refresh_token?: string; error?: string };
      if (!tokenRes.ok || !json.refresh_token || !json.access_token) {
        throw new Error(json.error ?? "refresh_token tidak diterima dari Google");
      }
      saveEnv("GOOGLE_DRIVE_REFRESH_TOKEN", json.refresh_token);
      const folder = await ensureRootFolder(json.access_token, process.env.GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID?.trim());
      saveEnv("GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID", folder.id);
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(
        `Berhasil! Google Drive tersambung dan folder utama "${folder.name}" siap dipakai (${folder.webViewLink}). Tab ini boleh ditutup.`,
      );
      console.log(`DRIVE_OAUTH_OK folder="${folder.name}" id=${folder.id} url=${folder.webViewLink}`);
    } catch (err) {
      const msg = (err as Error).message;
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Gagal menyambungkan Google Drive: ${msg}`);
      console.error("DRIVE_OAUTH_FAILED", msg);
    } finally {
      server.close();
    }
  });
  server.listen(PORT, "127.0.0.1", () => console.log(`AUTH_URL ${authUrl}`));
}

if (process.argv.includes("--test")) {
  runTest().catch((err) => {
    console.error("DRIVE_TEST_FAILED", (err as Error).message);
    process.exit(1);
  });
} else {
  runOAuth().catch((err) => {
    console.error("DRIVE_OAUTH_ERROR", (err as Error).message);
    process.exit(1);
  });
}
