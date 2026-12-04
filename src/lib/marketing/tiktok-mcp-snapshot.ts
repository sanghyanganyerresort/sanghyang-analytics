/**
 * Turns raw TikTok Ads MCP responses (smart_plus campaign/adgroup/ad get + integrated campaign-day
 * report) into the rows the TikTok tab stores. The MCP login lives with the agent, not the website
 * server, so the agent pulls and saves a snapshot until a TikTok Developer App token exists.
 */

type Raw = Record<string, unknown>;

export interface TikTokMcpRawSnapshot {
  retrievedAt: string;
  advertiser: { id: string; name: string; currency: string };
  pixelCount: number | null;
  campaigns: Raw[];
  adgroups: Raw[];
  ads: Raw[];
  report: Array<{ dimensions: Raw; metrics: Raw }>;
}

export interface TikTokMcpSnapshotRows {
  account: {
    advertiser_id: string;
    advertiser_name: string;
    balance: null;
    currency: string;
    phone_verified: null;
    pixel_count: number | null;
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
    note: null;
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

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** TikTok returns ad-group schedules in UTC ("2026-12-31 16:59:59"); the tab shows WIB dates. */
export function utcToJakartaDate(utc: string): string | null {
  const parsed = new Date(`${utc.trim().replace(" ", "T")}Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(parsed);
}

function destinationLabel(promotionType: string, landingUrls: string[]): string {
  if (promotionType === "LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE") return "Pesan langsung (DM) TikTok";
  const url = landingUrls[0];
  if (url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "");
      // Our own pages say which page; for an OTA the site name is what staff need to see.
      if (host !== "sanghyang.com") return host;
      return `${host}${u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "")}`;
    } catch {
      return url;
    }
  }
  return promotionType;
}

export function tiktokRowsFromMcp(raw: TikTokMcpRawSnapshot): TikTokMcpSnapshotRows {
  const groupsByCampaign = new Map<string, Raw[]>();
  for (const g of raw.adgroups) {
    const id = str(g.campaign_id);
    groupsByCampaign.set(id, [...(groupsByCampaign.get(id) ?? []), g]);
  }
  const adsByCampaign = new Map<string, Raw[]>();
  for (const a of raw.ads) {
    const id = str(a.campaign_id);
    adsByCampaign.set(id, [...(adsByCampaign.get(id) ?? []), a]);
  }
  const campaignNameById = new Map<string, string>();

  const campaigns = raw.campaigns.map((c) => {
    const id = str(c.campaign_id);
    const name = str(c.campaign_name) || id;
    campaignNameById.set(id, name);
    const groups = groupsByCampaign.get(id) ?? [];
    const ads = adsByCampaign.get(id) ?? [];
    const starts = groups.map((g) => utcToJakartaDate(str(g.schedule_start_time))).filter((d): d is string => Boolean(d)).sort();
    const ends = groups.map((g) => utcToJakartaDate(str(g.schedule_end_time))).filter((d): d is string => Boolean(d)).sort();
    const landing = ads.flatMap((a) =>
      Array.isArray(a.landing_page_url_list) ? (a.landing_page_url_list as Raw[]).map((l) => str(l.landing_page_url)).filter(Boolean) : [],
    );
    return {
      campaign_id: id,
      campaign_name: name,
      objective: str(c.objective_type),
      destination: destinationLabel(str(groups[0]?.promotion_type), landing),
      status: (str(c.operation_status).toUpperCase() === "ENABLE" ? "ENABLE" : "DISABLE") as "ENABLE" | "DISABLE",
      budget_mode: str(c.budget_mode),
      budget: Math.max(0, num(c.budget)),
      schedule_start: starts[0] ?? null,
      schedule_end: ends[ends.length - 1] ?? null,
      has_ads: ads.some((a) => str(a.operation_status).toUpperCase() === "ENABLE"),
      note: null,
      source: "mcp" as const,
    };
  });

  const daily = raw.report
    .map(({ dimensions, metrics }) => {
      const id = str(dimensions.campaign_id);
      return {
        campaign_id: id,
        campaign_name: str(metrics.campaign_name) || campaignNameById.get(id) || id,
        ad_date: str(dimensions.stat_time_day).slice(0, 10),
        spend: num(metrics.spend),
        impressions: Math.round(num(metrics.impressions)),
        reach: Math.round(num(metrics.reach)),
        clicks: Math.round(num(metrics.clicks)),
        conversions: Math.round(num(metrics.conversion)),
        video_views: Math.round(num(metrics.video_play_actions)),
        likes: Math.round(num(metrics.likes)),
        comments: Math.round(num(metrics.comments)),
        shares: Math.round(num(metrics.shares)),
        follows: Math.round(num(metrics.follows)),
        profile_visits: Math.round(num(metrics.profile_visits)),
        source: "mcp" as const,
      };
    })
    // The report lists every day of a campaign's life; empty days carry no information.
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.ad_date) && (d.spend > 0 || d.impressions > 0))
    .sort((a, b) => a.ad_date.localeCompare(b.ad_date) || a.campaign_id.localeCompare(b.campaign_id));

  return {
    account: {
      advertiser_id: raw.advertiser.id,
      advertiser_name: raw.advertiser.name,
      // advertiser_info_get always answers balance 0 for this account even with money on it; only the
      // Payment page is trustworthy, so the snapshot leaves the balance unknown instead of "Rp0".
      balance: null,
      currency: raw.advertiser.currency || "IDR",
      phone_verified: null,
      pixel_count: raw.pixelCount,
      observed_at: raw.retrievedAt,
      source: "mcp",
    },
    campaigns,
    daily,
  };
}
