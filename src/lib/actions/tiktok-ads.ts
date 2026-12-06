"use server";

import { revalidatePath } from "next/cache";
import { canAccessRestrictedMarketing, isReadOnlyUser } from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { todayISO } from "@/lib/format-date";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import { addDays } from "@/lib/marketing/metrics";
import {
  fetchTikTokApiSnapshot,
  hasTikTokApiCredentials,
  parseCsvText,
  parseTikTokAdsRows,
} from "@/lib/marketing/tiktok-ads";
import { marketingAccess } from "@/lib/marketing/web";
import { createClient } from "@/lib/supabase/server";

export type TikTokAdsActionState = { ok?: string; error?: string } | undefined;

const MAX_REPORT_FILE = 5 * 1024 * 1024;

/** Mengunggah file ekspor TikTok Ads Manager (.csv atau .xlsx) dan menyimpannya ke database properti. */
export async function uploadTikTokAdsReport(
  _prev: TikTokAdsActionState,
  formData: FormData,
): Promise<TikTokAdsActionState> {
  if (await marketingAccess()) return { error: "Tidak ada akses ke Marketing." };
  const me = await currentUser();
  if (!me?.propertyId) return { error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessRestrictedMarketing(me.username)) return { error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE };

  const file = formData.get("report");
  if (!(file instanceof File) || file.size === 0) return { error: "Pilih file laporan TikTok Ads (.csv atau .xlsx) dulu." };
  if (file.size > MAX_REPORT_FILE) return { error: "Ukuran file terlalu besar (maksimal 5 MB)." };

  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx")) {
    return { error: "Format file harus CSV (.csv) atau Excel (.xlsx) ekspor dari TikTok Ads Manager." };
  }

  let rows: unknown[][] = [];
  if (lower.endsWith(".csv")) {
    rows = parseCsvText(await file.text());
  } else {
    const ExcelJS = (await import("exceljs")).default;
    const book = new ExcelJS.Workbook();
    try {
      await book.xlsx.load(await file.arrayBuffer());
    } catch {
      return { error: "File tidak bisa dibaca sebagai Excel (.xlsx)." };
    }
    const sheet = book.worksheets[0];
    if (!sheet) return { error: "File Excel tidak memiliki lembar data." };
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const values: unknown[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const v = cell.value as unknown;
        values[col - 1] = v && typeof v === "object" && !(v instanceof Date) && "result" in (v as object) ? (v as { result: unknown }).result : v;
      });
      rows.push(values);
    });
  }

  const parsed = parseTikTokAdsRows(rows);
  if (parsed.problems.length > 0 && parsed.daily.length === 0) {
    return { error: parsed.problems[0] };
  }
  if (parsed.daily.length === 0) {
    return { error: "Tidak ada baris laporan harian yang terbaca di file ini." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("upsert_tiktok_ads_report", {
    p_daily: parsed.daily,
    p_campaigns: parsed.campaigns,
    p_source: "upload",
  });
  if (error) return { error: `Gagal menyimpan laporan TikTok Ads: ${error.message}` };

  invalidateTags(INVALIDATION_GROUPS.forTikTokAdsMutation(me.propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");

  const firstDay = parsed.daily[0].adDate;
  const lastDay = parsed.daily[parsed.daily.length - 1].adDate;
  return {
    ok: `Tersimpan ${parsed.daily.length} baris harian (${firstDay} s.d. ${lastDay}) untuk ${parsed.campaigns.length} kampanye.`,
  };
}

/** Menarik laporan otomatis langsung dari TikTok Business API (bila kredensial Developer App sudah terpasang). */
export async function syncTikTokAdsFromApi(): Promise<TikTokAdsActionState> {
  if (await marketingAccess()) return { error: "Tidak ada akses ke Marketing." };
  const me = await currentUser();
  if (!me?.propertyId) return { error: "Silakan login terlebih dahulu." };
  if (isReadOnlyUser(me.username)) return { error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (!canAccessRestrictedMarketing(me.username)) return { error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE };

  if (!hasTikTokApiCredentials(process.env)) {
    return {
      error: "Kunci server TikTok Developer App belum terpasang. Daftarkan aplikasi di portal TikTok atau unggah file ekspor CSV/Excel.",
    };
  }

  const today = todayISO();
  const from = addDays(today, -30);
  try {
    const snap = await fetchTikTokApiSnapshot(process.env, from, today);
    const supabase = await createClient();
    const [{ error: reportErr }, { error: advErr }] = await Promise.all([
      supabase.rpc("upsert_tiktok_ads_report", {
        p_daily: snap.daily,
        p_campaigns: snap.campaigns,
        p_source: "api",
      }),
      supabase.from("tiktok_ads_account_state").upsert(
        {
          property_id: me.propertyId,
          advertiser_id: snap.advertiser.advertiserId,
          advertiser_name: snap.advertiser.advertiserName,
          balance: snap.advertiser.balance,
          currency: snap.advertiser.currency,
          source: "api",
          observed_at: new Date().toISOString(),
        },
        { onConflict: "property_id" },
      ),
    ]);
    if (reportErr || advErr) {
      return { error: `Gagal menyimpan tarikan API TikTok: ${(reportErr ?? advErr)!.message}` };
    }

    invalidateTags(INVALIDATION_GROUPS.forTikTokAdsMutation(me.propertyId));
    clearKnowledgeGraphGroundingMemo();
    revalidatePath("/marketing");
    revalidatePath("/knowledge-graph");
    return { ok: `Data TikTok API diperbarui (${snap.campaigns.length} kampanye, ${snap.daily.length} baris harian).` };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
