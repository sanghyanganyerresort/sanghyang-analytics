/**
 * Membaca snapshot audit & konfigurasi kampanye TikTok Ads dari `data/raw/tiktok/`
 * lalu menyimpannya ke tabel `tiktok_ads_account_state`, `tiktok_ads_campaigns`,
 * dan `tiktok_ads_daily` untuk properti aktif.
 *
 * Bawaan hanya membaca dan mencetak ringkasan (tanpa menulis ke DB).
 * Untuk menulis ke lingkungan lokal (`127.0.0.1:55432` / Supabase lokal):
 *   node --env-file=.env.development.local node_modules/tsx/dist/cli.mjs scripts/ops/import-tiktok-ads-snapshot.ts --apply
 *
 * Snapshot terbaru hasil tarikan MCP agen (kampanye, ad group, iklan, laporan harian per kampanye):
 *   ... scripts/ops/import-tiktok-ads-snapshot.ts --mcp-file data/raw/tiktok/mcp_YYYYMMDD/app_snapshot_HHMM.json [--apply]
 *
 * Untuk menulis ke Supabase produksi (butuh izin eksplisit pemilik + migrasi 0089 sudah terpasang):
 *   ALLOW_PRODUCTION_WRITE=1 node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/ops/import-tiktok-ads-snapshot.ts --apply --produksi
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { tiktokRowsFromMcp, type TikTokMcpRawSnapshot, type TikTokMcpSnapshotRows } from "../../src/lib/marketing/tiktok-mcp-snapshot";
import { assertLocalWorkDatabase } from "./local-db-guard";

interface RawResponsesJson {
  retrieved_at: string;
  advertiser_info_get: {
    advertiser_id: string;
    name: string;
    balance: number;
    currency: string;
  };
  pixel_list_get: {
    total_number: number;
  };
  campaign_get: {
    campaign_id: string;
    campaign_name: string;
    objective_type: string;
    operation_status: string;
  };
  adgroup_get: {
    promotion_type: string;
    budget: number;
    budget_mode: string;
    schedule_start_utc: string;
    schedule_end_utc: string;
  };
  report_daily: {
    rows: Record<string, unknown>;
  };
}

interface RawObservationsJson {
  records?: Array<{
    metric?: string;
    value?: unknown;
  }>;
}

interface RawCreateLogMutation {
  tool?: string;
  campaign_id?: string;
  sesudah?: string;
  hasil?: {
    campaign_id?: string;
    campaign_name?: string;
    objective_type?: string;
    sales_destination?: string;
    budget_mode?: string;
    budget?: number;
    schedule_utc?: [string, string];
  };
  tindakan?: Array<{
    tool?: string;
    campaign_id?: string;
    sesudah?: string;
  }>;
}

interface RawCreateLogJson {
  mutasi?: RawCreateLogMutation[];
}

export interface TikTokSnapshotPayload {
  account: {
    advertiser_id: string;
    advertiser_name: string;
    balance: number;
    currency: string;
    phone_verified: boolean;
    pixel_count: number;
    observed_at: string;
    source: "mcp";
  };
  campaigns: Array<{
    campaign_id: string;
    campaign_name: string;
    objective: string;
    destination: string;
    status: "ENABLE" | "DISABLE";
    budget_mode: string;
    budget: number;
    schedule_start: string | null;
    schedule_end: string | null;
    has_ads: boolean;
    note: string | null;
    source: "mcp";
  }>;
  daily: Array<{
    campaign_id: string;
    campaign_name: string;
    ad_date: string;
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    conversions: number;
    video_views: number;
    likes: number;
    comments: number;
    shares: number;
    follows: number;
    profile_visits: number;
    source: "mcp";
  }>;
}

function utcTimestampToJakartaDate(utcText: string | undefined): string | null {
  if (!utcText) return null;
  const iso = `${utcText.trim().replace(" ", "T")}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(parsed);
}

function normalizeStatus(value: string | undefined): "ENABLE" | "DISABLE" {
  return String(value ?? "").toUpperCase() === "ENABLE" ? "ENABLE" : "DISABLE";
}

function readJsonFile<T>(filePath: string): T {
  if (!existsSync(filePath)) {
    throw new Error(`File snapshot TikTok tidak ditemukan: ${filePath}`);
  }
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

export function buildTikTokSnapshotFromRawDir(rawDir = path.resolve(process.cwd(), "data/raw/tiktok")): TikTokSnapshotPayload {
  const responses = readJsonFile<RawResponsesJson>(path.join(rawDir, "mcp_20261126", "responses.json"));
  const createLog = readJsonFile<RawCreateLogJson>(path.join(rawDir, "mcp_20261126", "create_log.json"));
  const observations = readJsonFile<RawObservationsJson>(path.join(rawDir, "tiktok_account_observations_20261126.json"));

  const hasPhoneBanner = (observations.records ?? []).some(
    (rec) => rec.metric === "peringatan_akun" && String(rec.value ?? "").toLowerCase().includes("verify your phone"),
  );

  const account: TikTokSnapshotPayload["account"] = {
    advertiser_id: responses.advertiser_info_get.advertiser_id,
    advertiser_name: responses.advertiser_info_get.name,
    balance: Number(responses.advertiser_info_get.balance ?? 0),
    currency: responses.advertiser_info_get.currency || "IDR",
    phone_verified: !hasPhoneBanner,
    pixel_count: Number(responses.pixel_list_get.total_number ?? 0),
    observed_at: responses.retrieved_at,
    source: "mcp",
  };

  const novCamp = responses.campaign_get;
  const novGroup = responses.adgroup_get;

  const campaignsMap = new Map<string, TikTokSnapshotPayload["campaigns"][number]>();
  campaignsMap.set(novCamp.campaign_id, {
    campaign_id: novCamp.campaign_id,
    campaign_name: novCamp.campaign_name,
    objective: novCamp.objective_type,
    destination: novGroup.promotion_type,
    status: normalizeStatus(novCamp.operation_status),
    budget_mode: novGroup.budget_mode,
    budget: Number(novGroup.budget ?? 0),
    schedule_start: utcTimestampToJakartaDate(novGroup.schedule_start_utc),
    schedule_end: utcTimestampToJakartaDate(novGroup.schedule_end_utc),
    has_ads: true,
    note: "Kampanye November (dimatikan 13 Nov pukul 10.21 WIB); 1 video Spark Ad sunset.",
    source: "mcp",
  });

  let lastCreatedCampaignId: string | null = null;
  for (const mut of createLog.mutasi ?? []) {
    if (mut.tool === "smart_plus_campaign_create" && mut.hasil?.campaign_id) {
      const id = mut.hasil.campaign_id;
      lastCreatedCampaignId = id;
      campaignsMap.set(id, {
        campaign_id: id,
        campaign_name: mut.hasil.campaign_name ?? id,
        objective: mut.hasil.objective_type ?? "",
        destination: mut.hasil.sales_destination ?? "",
        status: "DISABLE",
        budget_mode: mut.hasil.budget_mode ?? "BUDGET_MODE_TOTAL",
        budget: Number(mut.hasil.budget ?? 0),
        schedule_start: null,
        schedule_end: null,
        has_ads: false,
        note: null,
        source: "mcp",
      });
    } else if (mut.tool === "smart_plus_adgroup_create" && mut.hasil?.schedule_utc && lastCreatedCampaignId) {
      const last = campaignsMap.get(lastCreatedCampaignId);
      if (last && !last.schedule_start) {
        last.schedule_start = utcTimestampToJakartaDate(mut.hasil.schedule_utc[0]);
        last.schedule_end = utcTimestampToJakartaDate(mut.hasil.schedule_utc[1]);
      }
    } else if (mut.tool === "smart_plus_campaign_update" && mut.campaign_id && mut.sesudah) {
      const target = campaignsMap.get(mut.campaign_id);
      if (target) target.campaign_name = mut.sesudah;
    } else if (mut.tindakan) {
      for (const act of mut.tindakan) {
        if (act.tool === "smart_plus_campaign_status_update" && act.campaign_id && act.sesudah) {
          const target = campaignsMap.get(act.campaign_id);
          if (target) target.status = normalizeStatus(act.sesudah);
        }
      }
    }
  }

  // Perbarui tujuan & catatan kampanye Desember sesuai struktur create_log.json
  const dmCamp = campaignsMap.get("1882922246167602");
  if (dmCamp) {
    dmCamp.destination = "LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE";
    dmCamp.schedule_start = dmCamp.schedule_start ?? "2026-12-01";
    dmCamp.schedule_end = dmCamp.schedule_end ?? "2026-12-31";
    dmCamp.note = "Disimpan dalam keadaan mati sebagai cadangan; tidak dijalankan bersamaan dengan kampanye website.";
  }
  const webCamp = campaignsMap.get("1882943217363265");
  if (webCamp) {
    webCamp.note = "Siap untuk 1-31 Des menuju https://sanghyang.com; belum ada video iklan terpasang, saldo akun masih Rp0.";
  }

  const daily: TikTokSnapshotPayload["daily"] = [];
  for (const [dateKey, rawMetrics] of Object.entries(responses.report_daily.rows ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || typeof rawMetrics !== "object" || rawMetrics === null) {
      continue;
    }
    const m = rawMetrics as Record<string, unknown>;
    daily.push({
      campaign_id: novCamp.campaign_id,
      campaign_name: novCamp.campaign_name,
      ad_date: dateKey,
      spend: Number(m.spend ?? 0),
      impressions: Math.round(Number(m.impressions ?? 0)),
      reach: Math.round(Number(m.reach ?? 0)),
      clicks: Math.round(Number(m.clicks ?? 0)),
      conversions: Math.round(Number(m.conversion ?? 0)),
      video_views: Math.round(Number(m.video_play_actions ?? 0)),
      likes: Math.round(Number(m.likes ?? 0)),
      comments: Math.round(Number(m.comments ?? 0)),
      shares: Math.round(Number(m.shares ?? 0)),
      follows: Math.round(Number(m.follows ?? 0)),
      profile_visits: Math.round(Number(m.profile_visits ?? 0)),
      source: "mcp",
    });
  }

  daily.sort((a, b) => a.ad_date.localeCompare(b.ad_date));
  return {
    account,
    campaigns: Array.from(campaignsMap.values()),
    daily,
  };
}

function isLocalSupabaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const allowProd = process.argv.includes("--produksi");
  const mcpFileIndex = process.argv.indexOf("--mcp-file");
  const mcpFile = mcpFileIndex >= 0 ? process.argv[mcpFileIndex + 1] : undefined;
  if (mcpFileIndex >= 0 && !mcpFile) throw new Error("--mcp-file butuh path berkas snapshot MCP.");
  const payload: TikTokSnapshotPayload | TikTokMcpSnapshotRows = mcpFile
    ? tiktokRowsFromMcp(readJsonFile<TikTokMcpRawSnapshot>(path.resolve(mcpFile)))
    : buildTikTokSnapshotFromRawDir();

  const balanceText = payload.account.balance === null ? "saldo belum diketahui" : `saldo Rp${payload.account.balance.toLocaleString("id-ID")}`;
  console.log(
    `[tiktok-snapshot] Akun ${payload.account.advertiser_id} (${payload.account.advertiser_name}), ${balanceText}, pixel ${payload.account.pixel_count}.`,
  );
  for (const c of payload.campaigns) {
    console.log(`[tiktok-snapshot]   ${c.status} ${c.campaign_name}: ${c.budget_mode} Rp${c.budget.toLocaleString("id-ID")}, ${c.schedule_start ?? "-"} s.d. ${c.schedule_end ?? "-"}, tujuan ${c.destination || "-"}`);
  }
  console.log(
    `[tiktok-snapshot] ${payload.campaigns.length} kampanye, ${payload.daily.length} baris harian (${payload.daily.map((d) => d.ad_date).join(", ")}).`,
  );

  if (!apply) {
    console.log("[tiktok-snapshot] Mode baca selesai. Tambahkan --apply untuk menyimpan ke basis data.");
    return;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() ?? "";
  if (!supabaseUrl || !secretKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL dan SUPABASE_SECRET_KEY wajib diisi untuk --apply.");
  }

  if (isLocalSupabaseUrl(supabaseUrl)) {
    assertLocalWorkDatabase();
  } else {
    if (!allowProd || process.env.ALLOW_PRODUCTION_WRITE?.trim() !== "1") {
      throw new Error(
        "Refusing remote Supabase write: gunakan --produksi bersama ALLOW_PRODUCTION_WRITE=1 atas izin pemilik.",
      );
    }
  }

  const supabase = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let propertyId = process.env.MARKETING_PROPERTY_ID?.trim() || process.env.SHEETS_PROPERTY_ID?.trim() || "";
  if (!propertyId) {
    const { data, error } = await supabase
      .from("properties")
      .select("id")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error || !data?.id) {
      throw new Error(`Properti tidak ditemukan: ${error?.message ?? "tabel properties kosong"}`);
    }
    propertyId = String(data.id);
  }

  const { error: accErr } = await supabase
    .from("tiktok_ads_account_state")
    .upsert({ property_id: propertyId, ...payload.account }, { onConflict: "property_id" });
  if (accErr) throw new Error(`Gagal menulis status akun TikTok: ${accErr.message}`);

  const { error: campErr } = await supabase
    .from("tiktok_ads_campaigns")
    .upsert(
      payload.campaigns.map((c) => ({ property_id: propertyId, ...c })),
      { onConflict: "property_id,campaign_id" },
    );
  if (campErr) throw new Error(`Gagal menulis daftar kampanye TikTok: ${campErr.message}`);

  const { error: dailyErr } = await supabase
    .from("tiktok_ads_daily")
    .upsert(
      payload.daily.map((d) => ({ property_id: propertyId, ...d })),
      { onConflict: "property_id,campaign_id,ad_date" },
    );
  if (dailyErr) throw new Error(`Gagal menulis laporan harian TikTok: ${dailyErr.message}`);

  console.log("[tiktok-snapshot] Tersimpan ke tabel TikTok Ads.");
}

const entryArg = process.argv[1];
if (entryArg && pathToFileURL(path.resolve(entryArg)).href === import.meta.url) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
