import "server-only";

import { cache } from "react";
import { withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import {
  hasTikTokApiCredentials,
  summarizeTikTokPeriod,
  type TikTokAccountState,
  type TikTokAdsDashboardData,
  type TikTokCampaignRow,
  type TikTokDailyRow,
} from "./tiktok-ads";

function isMissingTikTokSchema(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /tiktok_ads_/i.test(err.message ?? "") && /does not exist|could not find the table/i.test(err.message ?? "");
}

/**
 * Memuat ringkasan, daftar kampanye, metrik harian, dan status akun TikTok Ads properti
 * dari database terpadu dengan cache Next.js per properti. Tidak pernah membuat data contoh.
 */
export const loadTikTokAdsDashboardData = cache(
  async (propertyId: string, startDate: string, endDate: string): Promise<TikTokAdsDashboardData> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["marketing-tiktok-ads", startDate, endDate],
      tags: [CACHE_TAGS.tiktokAds(propertyId)],
      revalidate: CACHE_TTL.marketingAds,
      query: async (supabase) => {
        const [accountRes, campaignsRes, dailyRes, latestDayRes] = await Promise.all([
          supabase
            .from("tiktok_ads_account_state")
            .select("advertiser_id, advertiser_name, balance, currency, phone_verified, pixel_count, observed_at, source")
            .eq("property_id", propertyId)
            .maybeSingle(),
          supabase
            .from("tiktok_ads_campaigns")
            .select(
              "campaign_id, campaign_name, objective, destination, status, budget_mode, budget, schedule_start, schedule_end, has_ads, note, source, updated_at",
            )
            .eq("property_id", propertyId)
            .order("updated_at", { ascending: false }),
          supabase
            .from("tiktok_ads_daily")
            .select(
              "campaign_id, campaign_name, ad_date, spend, impressions, reach, clicks, conversions, video_views, likes, comments, shares, follows, profile_visits, source, imported_at",
            )
            .eq("property_id", propertyId)
            .gte("ad_date", startDate)
            .lte("ad_date", endDate)
            .order("ad_date", { ascending: false }),
          supabase
            .from("tiktok_ads_daily")
            .select("ad_date, imported_at")
            .eq("property_id", propertyId)
            .order("ad_date", { ascending: false })
            .limit(1)
            .maybeSingle(),
        ]);

        const firstErr = accountRes.error ?? campaignsRes.error ?? dailyRes.error ?? latestDayRes.error;
        if (firstErr) {
          if (isMissingTikTokSchema(firstErr)) {
            return {
              schemaReady: false,
              schemaMessage:
                "Tabel TikTok Ads belum terpasang di database ini. Pasang migrasi 0089_tiktok_ads.sql terlebih dahulu agar laporan dapat disimpan dan ditampilkan.",
              apiConfigured: hasTikTokApiCredentials(process.env),
              account: null,
              summary: summarizeTikTokPeriod([], [], startDate, endDate),
              latestObservedAt: null,
              latestDataDay: null,
            };
          }
          throw new Error(`Data TikTok Ads gagal dibaca: ${firstErr.message}`);
        }

        const accountRow = accountRes.data as
          | (Omit<TikTokAccountState, "balance"> & { balance: number | string | null })
          | null;
        const account: TikTokAccountState | null = accountRow
          ? {
              ...accountRow,
              balance: accountRow.balance === null ? null : Number(accountRow.balance),
            }
          : null;

        const campaigns: TikTokCampaignRow[] = ((campaignsRes.data ?? []) as Array<Record<string, unknown>>).map((c) => ({
          campaign_id: String(c.campaign_id ?? ""),
          campaign_name: String(c.campaign_name ?? ""),
          objective: String(c.objective ?? ""),
          destination: String(c.destination ?? ""),
          status: c.status === "ENABLE" ? "ENABLE" : "DISABLE",
          budget_mode: String(c.budget_mode ?? ""),
          budget: Number(c.budget ?? 0) || 0,
          schedule_start: typeof c.schedule_start === "string" ? c.schedule_start : null,
          schedule_end: typeof c.schedule_end === "string" ? c.schedule_end : null,
          has_ads: Boolean(c.has_ads),
          note: typeof c.note === "string" ? c.note : null,
          source: c.source === "mcp" || c.source === "api" ? c.source : "upload",
          updated_at: String(c.updated_at ?? ""),
        }));

        const daily: TikTokDailyRow[] = ((dailyRes.data ?? []) as Array<Record<string, unknown>>).map((d) => ({
          campaign_id: String(d.campaign_id ?? ""),
          campaign_name: String(d.campaign_name ?? ""),
          ad_date: String(d.ad_date ?? ""),
          spend: Number(d.spend ?? 0) || 0,
          impressions: Number(d.impressions ?? 0) || 0,
          reach: Number(d.reach ?? 0) || 0,
          clicks: Number(d.clicks ?? 0) || 0,
          conversions: Number(d.conversions ?? 0) || 0,
          video_views: Number(d.video_views ?? 0) || 0,
          likes: Number(d.likes ?? 0) || 0,
          comments: Number(d.comments ?? 0) || 0,
          shares: Number(d.shares ?? 0) || 0,
          follows: Number(d.follows ?? 0) || 0,
          profile_visits: Number(d.profile_visits ?? 0) || 0,
          source: d.source === "mcp" || d.source === "api" ? d.source : "upload",
          imported_at: String(d.imported_at ?? ""),
        }));

        const latestCandidates = [
          account?.observed_at ?? null,
          ...campaigns.map((c) => c.updated_at),
          ...daily.map((d) => d.imported_at),
          typeof latestDayRes.data?.imported_at === "string" ? latestDayRes.data.imported_at : null,
        ].filter((s): s is string => Boolean(s));

        return {
          schemaReady: true,
          apiConfigured: hasTikTokApiCredentials(process.env),
          account,
          summary: summarizeTikTokPeriod(campaigns, daily, startDate, endDate),
          latestObservedAt: latestCandidates.sort().at(-1) ?? null,
          latestDataDay: typeof latestDayRes.data?.ad_date === "string" ? latestDayRes.data.ad_date : null,
        };
      },
    }),
);
