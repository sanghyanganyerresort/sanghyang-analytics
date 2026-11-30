import { describe, expect, it } from "vitest";
import {
  hasTikTokApiCredentials,
  parseCsvText,
  parseTikTokAdsRows,
  summarizeTikTokPeriod,
  type TikTokCampaignRow,
  type TikTokDailyRow,
} from "./tiktok-ads";

describe("parseCsvText & parseTikTokAdsRows", () => {
  it("mengurai ekspor CSV TikTok Ads Manager bahasa Inggris/Indonesia, melewati Total dan angka '-'", () => {
    const csv = [
      "\uFEFFBy Day,Campaign ID,Campaign name,Primary status,Cost,Impressions,Reach,Clicks (destination),Results,Conversions,Video views,Likes,Comments,Shares,Follows,Profile visits",
      "2026-11-12,1881621349807362,Lead generation20261112102608,Paused,300741,68156,68375,391,-,20,66778,297,6,4,39,193",
      "2026-11-13,1881621349807362,Lead generation20261112102608,Paused,93738,8633,8571,181,-,8,8404,55,11,2,7,69",
      "Total of 2 results,,,,394479,76789,76629,572,-,28,75182,352,17,6,46,262",
    ].join("\n");

    const rows = parseCsvText(csv);
    const parsed = parseTikTokAdsRows(rows);
    expect(parsed.problems).toEqual([]);
    expect(parsed.daily).toHaveLength(2);
    expect(parsed.daily[0]).toMatchObject({
      campaignId: "1881621349807362",
      campaignName: "Lead generation20261112102608",
      adDate: "2026-11-12",
      spend: 300741,
      impressions: 68156,
      reach: 68375,
      clicks: 391,
      conversions: 20,
      videoViews: 66778,
      follows: 39,
      profileVisits: 193,
    });
    expect(parsed.campaigns).toEqual([
      {
        campaignId: "1881621349807362",
        campaignName: "Lead generation20261112102608",
        status: "DISABLE",
        hasAds: true,
      },
    ]);
  });

  it("mendukung pemisah titik koma, format Rupiah Indonesia, dan tanggal DD/MM/YYYY", () => {
    const csv = [
      "Tanggal;Nama kampanye;Status;Biaya;Tayangan;Klik;Hasil",
      "01/12/2026;WEBSITE SANGHYANG.COM;Aktif;Rp150.000;12.500;120;5",
    ].join("\n");

    const parsed = parseTikTokAdsRows(parseCsvText(csv));
    expect(parsed.problems).toEqual([]);
    expect(parsed.daily).toHaveLength(1);
    expect(parsed.daily[0]).toMatchObject({
      campaignName: "WEBSITE SANGHYANG.COM",
      adDate: "2026-12-01",
      spend: 150000,
      impressions: 12500,
      clicks: 120,
      conversions: 5,
    });
    expect(parsed.campaigns[0].status).toBe("ENABLE");
  });

  it("melaporkan kesalahan jujur bila kolom tanggal atau metrik wajib tidak ada", () => {
    const parsed = parseTikTokAdsRows([["Outlet", "Catatan"], ["Resort", "Kosong"]]);
    expect(parsed.daily).toHaveLength(0);
    expect(parsed.problems.length).toBeGreaterThan(0);
  });
});

describe("summarizeTikTokPeriod (Zero Mock & Zero Fallback)", () => {
  const campaigns: TikTokCampaignRow[] = [
    {
      campaign_id: "1881621349807362",
      campaign_name: "Lead generation20261112102608",
      objective: "LEAD_GENERATION",
      destination: "DM TikTok",
      status: "DISABLE",
      budget_mode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET",
      budget: 200000,
      schedule_start: "2026-11-12",
      schedule_end: "2026-11-16",
      has_ads: true,
      note: null,
      source: "mcp",
      updated_at: "2026-11-26T12:48:00Z",
    },
    {
      campaign_id: "1882943217363265",
      campaign_name: "WEBSITE SANGHYANG.COM",
      objective: "TRAFFIC",
      destination: "https://sanghyang.com",
      status: "ENABLE",
      budget_mode: "BUDGET_MODE_TOTAL",
      budget: 2000000,
      schedule_start: "2026-12-01",
      schedule_end: "2026-12-31",
      has_ads: false,
      note: "Menunggu video & isi saldo",
      source: "mcp",
      updated_at: "2026-11-27T01:50:00Z",
    },
  ];

  const daily: TikTokDailyRow[] = [
    {
      campaign_id: "1881621349807362",
      campaign_name: "Lead generation20261112102608",
      ad_date: "2026-11-12",
      spend: 300741,
      impressions: 68156,
      reach: 68375,
      clicks: 391,
      conversions: 20,
      video_views: 66778,
      likes: 297,
      comments: 6,
      shares: 4,
      follows: 39,
      profile_visits: 193,
      source: "mcp",
      imported_at: "2026-11-26T12:48:00Z",
    },
    {
      campaign_id: "1881621349807362",
      campaign_name: "Lead generation20261112102608",
      ad_date: "2026-11-13",
      spend: 93738,
      impressions: 8633,
      reach: 8571,
      clicks: 181,
      conversions: 8,
      video_views: 8404,
      likes: 55,
      comments: 11,
      shares: 2,
      follows: 7,
      profile_visits: 69,
      source: "mcp",
      imported_at: "2026-11-26T12:48:00Z",
    },
  ];

  it("menghitung metrik total dan per kampanye hanya dalam rentang tanggal terpilih", () => {
    const res = summarizeTikTokPeriod(campaigns, daily, "2026-11-01", "2026-11-30");
    expect(res.hasPeriodActivity).toBe(true);
    expect(res.totals.spend).toBe(394479);
    expect(res.totals.impressions).toBe(76789);
    expect(res.totals.clicks).toBe(572);
    expect(res.totals.conversions).toBe(28);
    expect(res.totals.ctrPct).toBeCloseTo(0.74, 2);
    expect(res.totals.costPerConversion).toBeCloseTo(14088.5, 0);
    expect(res.totals.follows).toBe(46);
    expect(res.totals.profileVisits).toBe(262);
    expect(res.campaignStats).toHaveLength(2);
    expect(res.campaignStats.find((c) => c.campaignId === "1882943217363265")?.spend).toBe(0);
  });

  it("mengembalikan rasio null jujur saat periode tidak memiliki data belanja", () => {
    const empty = summarizeTikTokPeriod(campaigns, daily, "2026-12-01", "2026-12-31");
    expect(empty.hasPeriodActivity).toBe(false);
    expect(empty.totals.spend).toBe(0);
    expect(empty.totals.ctrPct).toBeNull();
    expect(empty.totals.costPerConversion).toBeNull();
  });

  it("mendeteksi ketersediaan kredensial TikTok API server secara jujur", () => {
    expect(hasTikTokApiCredentials({} as NodeJS.ProcessEnv)).toBe(false);
    expect(
      hasTikTokApiCredentials({ TIKTOK_ADS_ACCESS_TOKEN: "tok", TIKTOK_ADVERTISER_ID: "7704" } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
  });
});
