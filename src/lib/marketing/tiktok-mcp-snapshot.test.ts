import { describe, expect, it } from "vitest";
import { tiktokRowsFromMcp, utcToJakartaDate } from "./tiktok-mcp-snapshot";

// Excerpts of the real MCP answers for account 7704896690926698502 on 4 Dec 2026
// (request ids 202612041332547D865E9465E57C6982FC, 20261204133255E3D8EDCA006C2665B1A5,
// 20261204132035F17E8B647E055765F533, 20261204133302DAE909FB49504F669D80).
const raw = {
  retrievedAt: "2026-12-04T06:33:02.000Z",
  advertiser: { id: "7704896690926698502", name: "Sanghyang Indah Spa Resort", currency: "IDR" },
  pixelCount: 1,
  campaigns: [
    { campaign_id: "1882943217363265", campaign_name: "WEBSITE SANGHYANG.COM", objective_type: "WEB_CONVERSIONS", operation_status: "ENABLE", budget: 1500000, budget_mode: "BUDGET_MODE_TOTAL" },
    { campaign_id: "1882922246167602", campaign_name: "DM TIKTOK", objective_type: "LEAD_GENERATION", operation_status: "ENABLE", budget: 700000, budget_mode: "BUDGET_MODE_TOTAL" },
    { campaign_id: "1881621349807362", campaign_name: "Lead generation20261112102608", objective_type: "LEAD_GENERATION", operation_status: "DISABLE", budget: 0, budget_mode: "BUDGET_MODE_INFINITE" },
  ],
  adgroups: [
    { campaign_id: "1882943217363265", promotion_type: "WEBSITE", schedule_start_time: "2026-11-30 17:00:00", schedule_end_time: "2026-12-31 16:59:59" },
    { campaign_id: "1882922246167602", promotion_type: "LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE", schedule_start_time: "2026-11-30 17:00:00", schedule_end_time: "2026-12-13 16:59:59" },
    { campaign_id: "1881621349807362", promotion_type: "LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE", schedule_start_time: "2026-11-12 03:26:12", schedule_end_time: "2026-11-16 03:26:12" },
  ],
  ads: [
    { campaign_id: "1882943217363265", operation_status: "ENABLE", landing_page_url_list: [{ landing_page_url: "https://sanghyang.com/rooms?utm_source=tiktok&utm_medium=paid&utm_campaign=website_des2026" }] },
    { campaign_id: "1882922246167602", operation_status: "ENABLE" },
    { campaign_id: "1881621349807362", operation_status: "DISABLE" },
  ],
  report: [
    { dimensions: { campaign_id: "1882943217363265", stat_time_day: "2026-12-03 00:00:00" }, metrics: { campaign_name: "WEBSITE SANGHYANG.COM", spend: "70807", impressions: "14325", reach: "9521", clicks: "1172", conversion: "739", video_play_actions: "14250", likes: "3", comments: "0", shares: "0", follows: "0", profile_visits: "0" } },
    { dimensions: { campaign_id: "1881621349807362", stat_time_day: "2026-11-17 00:00:00" }, metrics: { campaign_name: "Lead generation20261112102608", spend: "0", impressions: "0", clicks: "0", conversion: "0" } },
    { dimensions: { campaign_id: "1882922246167602", stat_time_day: "2026-12-04 00:00:00" }, metrics: { campaign_name: "DM TIKTOK", spend: "35334", impressions: "5310", reach: "1477", clicks: "70", conversion: "6", video_play_actions: "5152", likes: "41", comments: "3", shares: "3", follows: "7", profile_visits: "36" } },
  ],
};

describe("snapshot TikTok dari MCP", () => {
  it("jadwal UTC menjadi tanggal WIB", () => {
    expect(utcToJakartaDate("2026-11-30 17:00:00")).toBe("2026-12-01");
    expect(utcToJakartaDate("2026-12-31 16:59:59")).toBe("2026-12-31");
  });

  it("kampanye aktif membawa anggaran total, jadwal WIB, dan tujuan yang terbaca", () => {
    const { campaigns } = tiktokRowsFromMcp(raw);
    const web = campaigns.find((c) => c.campaign_id === "1882943217363265")!;
    expect(web).toMatchObject({ status: "ENABLE", budget: 1500000, budget_mode: "BUDGET_MODE_TOTAL", schedule_start: "2026-12-01", schedule_end: "2026-12-31", has_ads: true, destination: "sanghyang.com/rooms" });
    const dm = campaigns.find((c) => c.campaign_id === "1882922246167602")!;
    expect(dm).toMatchObject({ destination: "Pesan langsung (DM) TikTok", schedule_end: "2026-12-13", has_ads: true });
    expect(campaigns.find((c) => c.campaign_id === "1881621349807362")).toMatchObject({ status: "DISABLE", has_ads: false });
  });

  it("hari tanpa tayangan dibuang dan saldo tidak ditulis sebagai Rp0", () => {
    const { daily, account } = tiktokRowsFromMcp(raw);
    expect(daily.map((d) => [d.ad_date, d.campaign_id, d.spend, d.conversions])).toEqual([
      ["2026-12-03", "1882943217363265", 70807, 739],
      ["2026-12-04", "1882922246167602", 35334, 6],
    ]);
    expect(account.balance).toBeNull();
  });
});
