/**
 * Pengolah laporan, parser CSV/Excel, ringkasan periode, dan klien API resmi TikTok Ads.
 * Digunakan bersama oleh tab TikTok Ads (menggantikan placeholder Meta Ads) agar tetap jujur
 * saat kosong (Zero Mock) dan siap tersambung penuh begitu Developer App TikTok disetujui.
 */

export interface TikTokAccountState {
  advertiser_id: string;
  advertiser_name: string;
  balance: number | null;
  currency: string;
  phone_verified: boolean | null;
  pixel_count: number | null;
  observed_at: string;
  source: "mcp" | "upload" | "api";
}

export interface TikTokCampaignRow {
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
  source: "mcp" | "upload" | "api";
  updated_at: string;
}

export interface TikTokDailyRow {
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
  source: "mcp" | "upload" | "api";
  imported_at: string;
}

export interface ParsedTikTokDailyRow {
  campaignId: string;
  campaignName: string;
  adDate: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  conversions: number;
  videoViews: number;
  likes: number;
  comments: number;
  shares: number;
  follows: number;
  profileVisits: number;
}

export interface ParsedTikTokCampaign {
  campaignId: string;
  campaignName: string;
  status: "ENABLE" | "DISABLE";
  objective?: string;
  destination?: string;
  budgetMode?: string;
  budget?: number;
  scheduleStart?: string | null;
  scheduleEnd?: string | null;
  hasAds: boolean;
  note?: string | null;
}

export interface TikTokPeriodTotals {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctrPct: number | null;
  cpc: number | null;
  cpm: number | null;
  conversions: number;
  costPerConversion: number | null;
  videoViews: number;
  likes: number;
  comments: number;
  shares: number;
  follows: number;
  profileVisits: number;
}

export interface TikTokCampaignPeriodStat {
  campaignId: string;
  campaignName: string;
  objective: string;
  destination: string;
  status: "ENABLE" | "DISABLE";
  budgetMode: string;
  budget: number;
  scheduleStart: string | null;
  scheduleEnd: string | null;
  hasAds: boolean;
  note: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctrPct: number | null;
  conversions: number;
  costPerConversion: number | null;
}

export interface TikTokAdsSummary {
  hasPeriodActivity: boolean;
  periodStart: string;
  periodEnd: string;
  totals: TikTokPeriodTotals;
  campaignStats: TikTokCampaignPeriodStat[];
  dailyInPeriod: TikTokDailyRow[];
}

export interface TikTokAdsDashboardData {
  schemaReady: boolean;
  schemaMessage?: string;
  apiConfigured: boolean;
  account: TikTokAccountState | null;
  summary: TikTokAdsSummary;
  latestObservedAt: string | null;
  latestDataDay: string | null;
}

function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function detectDelimiter(headerLine: string): "," | ";" | "\t" {
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let quoted = false;
  for (const ch of headerLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ",") commas++;
      else if (ch === ";") semis++;
      else if (ch === "\t") tabs++;
    }
  }
  if (tabs >= semis && tabs >= commas && tabs > 0) return "\t";
  if (semis > commas) return ";";
  return ",";
}

/** Mengurai teks CSV berpemisah koma/titik-koma/tab dengan dukungan tanda kutip. */
export function parseCsvText(rawText: string): string[][] {
  const text = stripBom(rawText).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const firstNonEmpty = text.split("\n").find((l) => l.trim().length > 0) ?? "";
  const delimiter = detectDelimiter(firstNonEmpty);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
  }
  return rows;
}

const normHeader = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

function toIsoDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(value);
  }
  const s = String(value ?? "").trim();
  if (!s) return null;
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (ymd) {
    const iso = `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
    return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? null : iso;
  }
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (dmy) {
    const iso = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? null : iso;
  }
  return null;
}

function parseTikTokNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = String(value ?? "")
    .trim()
    .replace(/^(?:Rp\.?|IDR)\s*/i, "")
    .replace(/\s+/g, "");
  if (!raw || raw === "-" || raw === "--" || /^n\/a$/i.test(raw)) return null;

  let normalized = raw;
  const hasDot = raw.includes(".");
  const hasComma = raw.includes(",");
  if (hasDot && hasComma) {
    if (raw.lastIndexOf(",") > raw.lastIndexOf(".")) {
      normalized = raw.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = raw.replace(/,/g, "");
    }
  } else if (hasDot) {
    normalized = /^-?\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, "") : raw;
  } else if (hasComma) {
    normalized = /^-?\d{1,3}(,\d{3})+$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(",", ".");
  }

  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function slugCampaignId(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `name:${s || "tiktok"}`;
}

function parseStatus(raw: unknown): "ENABLE" | "DISABLE" {
  const s = normHeader(raw);
  if (s === "enable" || s === "enabled" || s === "active" || s === "aktif" || s === "delivering" || s === "on" || s === "not delivering") {
    return "ENABLE";
  }
  return "DISABLE";
}

function findColumn(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.indexOf(cand);
    if (idx >= 0) return idx;
  }
  return -1;
}

/** Mengurai baris tabel CSV/Excel ekspor TikTok Ads Manager (mendukung header Inggris & Indonesia). */
export function parseTikTokAdsRows(
  rows: unknown[][],
  defaultCampaignName = "TikTok Ads",
): { daily: ParsedTikTokDailyRow[]; campaigns: ParsedTikTokCampaign[]; problems: string[] } {
  const headerIdx = rows.findIndex((r) => {
    const h = r.map(normHeader);
    const hasDate = h.some((c) => ["by day", "date", "tanggal", "time", "hari"].includes(c));
    const hasMetric = h.some((c) => ["cost", "spend", "biaya", "total cost", "impressions", "tayangan"].includes(c));
    return hasDate && hasMetric;
  });
  if (headerIdx < 0) {
    return {
      daily: [],
      campaigns: [],
      problems: [
        "Kolom laporan TikTok Ads Manager tidak dikenali (butuh kolom tanggal seperti By Day/Tanggal serta Biaya/Tayangan).",
      ],
    };
  }

  const head = rows[headerIdx].map(normHeader);
  const cDate = findColumn(head, ["by day", "date", "tanggal", "time", "hari"]);
  const cCampId = findColumn(head, ["campaign id", "id kampanye"]);
  const cCampName = findColumn(head, ["campaign name", "nama kampanye", "campaign"]);
  const cStatus = findColumn(head, ["primary status", "campaign status", "status utama", "status kampanye", "status"]);
  const cSpend = findColumn(head, ["cost", "spend", "biaya", "total cost", "total biaya"]);
  const cImpr = findColumn(head, ["impressions", "tayangan"]);
  const cReach = findColumn(head, ["reach", "jangkauan"]);
  const cClicks = findColumn(head, ["clicks (destination)", "klik (tujuan)", "clicks (all)", "clicks", "klik"]);
  const cConv = findColumn(head, ["conversions", "konversi"]);
  const cResults = findColumn(head, ["results", "hasil"]);
  const cViews = findColumn(head, ["video views", "2 second video views", "video play actions", "tayangan video", "penayangan video"]);
  const cLikes = findColumn(head, ["likes", "paid likes", "suka"]);
  const cComments = findColumn(head, ["comments", "paid comments", "komentar"]);
  const cShares = findColumn(head, ["shares", "paid shares", "bagikan"]);
  const cFollows = findColumn(head, ["follows", "paid followers", "pengikut baru", "ikuti"]);
  const cProfile = findColumn(head, ["profile visits", "paid profile visits", "kunjungan profil"]);

  const dailyMap = new Map<string, ParsedTikTokDailyRow>();
  const campMap = new Map<string, ParsedTikTokCampaign>();
  const problems: string[] = [];

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.every((v) => v === null || v === undefined || String(v).trim() === "")) continue;
    const rawDate = String(r[cDate] ?? "").trim();
    if (/^(total|jumlah)\b/i.test(rawDate)) continue;
    const adDate = toIsoDate(r[cDate]);
    if (!adDate) {
      if (rawDate !== "") problems.push(`Baris ${i + 1}: tanggal "${rawDate}" tidak terbaca.`);
      continue;
    }

    const campaignName = (cCampName >= 0 ? String(r[cCampName] ?? "").trim() : "") || defaultCampaignName;
    const rawId = cCampId >= 0 ? String(r[cCampId] ?? "").trim() : "";
    const campaignId = rawId && rawId !== "-" ? rawId : slugCampaignId(campaignName);

    const spend = cSpend >= 0 ? (parseTikTokNumber(r[cSpend]) ?? 0) : 0;
    const impressions = Math.round(cImpr >= 0 ? (parseTikTokNumber(r[cImpr]) ?? 0) : 0);
    const reach = Math.round(cReach >= 0 ? (parseTikTokNumber(r[cReach]) ?? 0) : 0);
    const clicks = Math.round(cClicks >= 0 ? (parseTikTokNumber(r[cClicks]) ?? 0) : 0);
    const convVal = cConv >= 0 ? parseTikTokNumber(r[cConv]) : null;
    const resVal = cResults >= 0 ? parseTikTokNumber(r[cResults]) : null;
    const conversions = Math.round(convVal ?? resVal ?? 0);
    const videoViews = Math.round(cViews >= 0 ? (parseTikTokNumber(r[cViews]) ?? 0) : 0);
    const likes = Math.round(cLikes >= 0 ? (parseTikTokNumber(r[cLikes]) ?? 0) : 0);
    const comments = Math.round(cComments >= 0 ? (parseTikTokNumber(r[cComments]) ?? 0) : 0);
    const shares = Math.round(cShares >= 0 ? (parseTikTokNumber(r[cShares]) ?? 0) : 0);
    const follows = Math.round(cFollows >= 0 ? (parseTikTokNumber(r[cFollows]) ?? 0) : 0);
    const profileVisits = Math.round(cProfile >= 0 ? (parseTikTokNumber(r[cProfile]) ?? 0) : 0);

    const key = `${campaignId}|${adDate}`;
    const existing = dailyMap.get(key);
    if (existing) {
      existing.spend += spend;
      existing.impressions += impressions;
      existing.reach += reach;
      existing.clicks += clicks;
      existing.conversions += conversions;
      existing.videoViews += videoViews;
      existing.likes += likes;
      existing.comments += comments;
      existing.shares += shares;
      existing.follows += follows;
      existing.profileVisits += profileVisits;
    } else {
      dailyMap.set(key, {
        campaignId,
        campaignName,
        adDate,
        spend,
        impressions,
        reach,
        clicks,
        conversions,
        videoViews,
        likes,
        comments,
        shares,
        follows,
        profileVisits,
      });
    }

    if (!campMap.has(campaignId)) {
      campMap.set(campaignId, {
        campaignId,
        campaignName,
        status: cStatus >= 0 ? parseStatus(r[cStatus]) : "DISABLE",
        hasAds: impressions > 0 || spend > 0,
      });
    } else if (impressions > 0 || spend > 0) {
      campMap.get(campaignId)!.hasAds = true;
    }
  }

  return {
    daily: [...dailyMap.values()].sort((a, b) => a.adDate.localeCompare(b.adDate) || a.campaignName.localeCompare(b.campaignName, "id")),
    campaigns: [...campMap.values()],
    problems,
  };
}

export function summarizeTikTokPeriod(
  campaigns: TikTokCampaignRow[],
  daily: TikTokDailyRow[],
  periodStart: string,
  periodEnd: string,
): TikTokAdsSummary {
  const dailyInPeriod = daily
    .filter((d) => d.ad_date >= periodStart && d.ad_date <= periodEnd)
    .sort((a, b) => b.ad_date.localeCompare(a.ad_date) || b.spend - a.spend);

  let spend = 0;
  let impressions = 0;
  let reach = 0;
  let clicks = 0;
  let conversions = 0;
  let videoViews = 0;
  let likes = 0;
  let comments = 0;
  let shares = 0;
  let follows = 0;
  let profileVisits = 0;

  const byCamp = new Map<string, { spend: number; impressions: number; clicks: number; conversions: number; name: string }>();
  for (const row of dailyInPeriod) {
    spend += row.spend;
    impressions += row.impressions;
    reach += row.reach;
    clicks += row.clicks;
    conversions += row.conversions;
    videoViews += row.video_views;
    likes += row.likes;
    comments += row.comments;
    shares += row.shares;
    follows += row.follows;
    profileVisits += row.profile_visits;

    const cur = byCamp.get(row.campaign_id) ?? { spend: 0, impressions: 0, clicks: 0, conversions: 0, name: row.campaign_name };
    cur.spend += row.spend;
    cur.impressions += row.impressions;
    cur.clicks += row.clicks;
    cur.conversions += row.conversions;
    byCamp.set(row.campaign_id, cur);
  }

  const campaignStats: TikTokCampaignPeriodStat[] = [];
  const seenCamp = new Set<string>();
  for (const c of campaigns) {
    seenCamp.add(c.campaign_id);
    const agg = byCamp.get(c.campaign_id);
    const cSpend = agg?.spend ?? 0;
    const cImpr = agg?.impressions ?? 0;
    const cClicks = agg?.clicks ?? 0;
    const cConv = agg?.conversions ?? 0;
    campaignStats.push({
      campaignId: c.campaign_id,
      campaignName: c.campaign_name,
      objective: c.objective,
      destination: c.destination,
      status: c.status,
      budgetMode: c.budget_mode,
      budget: c.budget,
      scheduleStart: c.schedule_start,
      scheduleEnd: c.schedule_end,
      hasAds: c.has_ads || cImpr > 0 || cSpend > 0,
      note: c.note,
      spend: cSpend,
      impressions: cImpr,
      clicks: cClicks,
      ctrPct: cImpr > 0 ? (cClicks / cImpr) * 100 : null,
      conversions: cConv,
      costPerConversion: cConv > 0 ? cSpend / cConv : null,
    });
  }

  for (const [id, agg] of byCamp) {
    if (seenCamp.has(id)) continue;
    campaignStats.push({
      campaignId: id,
      campaignName: agg.name,
      objective: "",
      destination: "",
      status: "DISABLE",
      budgetMode: "",
      budget: 0,
      scheduleStart: null,
      scheduleEnd: null,
      hasAds: agg.impressions > 0 || agg.spend > 0,
      note: null,
      spend: agg.spend,
      impressions: agg.impressions,
      clicks: agg.clicks,
      ctrPct: agg.impressions > 0 ? (agg.clicks / agg.impressions) * 100 : null,
      conversions: agg.conversions,
      costPerConversion: agg.conversions > 0 ? agg.spend / agg.conversions : null,
    });
  }

  campaignStats.sort(
    (a, b) =>
      b.spend - a.spend ||
      (a.status === "ENABLE" ? 0 : 1) - (b.status === "ENABLE" ? 0 : 1) ||
      a.campaignName.localeCompare(b.campaignName, "id"),
  );

  return {
    hasPeriodActivity: dailyInPeriod.length > 0,
    periodStart,
    periodEnd,
    totals: {
      spend,
      impressions,
      reach,
      clicks,
      ctrPct: impressions > 0 ? (clicks / impressions) * 100 : null,
      cpc: clicks > 0 ? spend / clicks : null,
      cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
      conversions,
      costPerConversion: conversions > 0 ? spend / conversions : null,
      videoViews,
      likes,
      comments,
      shares,
      follows,
      profileVisits,
    },
    campaignStats,
    dailyInPeriod,
  };
}

export function hasTikTokApiCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.TIKTOK_ADS_ACCESS_TOKEN?.trim() && env.TIKTOK_ADVERTISER_ID?.trim());
}

/**
 * Klien penarik TikTok Business Marketing API v1.3 untuk tahap otomatis penuh (setelah Developer App disetujui).
 * Membutuhkan `TIKTOK_ADS_ACCESS_TOKEN` dan `TIKTOK_ADVERTISER_ID` pada environment server.
 */
export async function fetchTikTokApiSnapshot(
  env: NodeJS.ProcessEnv,
  startDate: string,
  endDate: string,
): Promise<{
  advertiser: { advertiserId: string; advertiserName: string; balance: number | null; currency: string };
  campaigns: ParsedTikTokCampaign[];
  daily: ParsedTikTokDailyRow[];
}> {
  const token = env.TIKTOK_ADS_ACCESS_TOKEN?.trim();
  const advertiserId = env.TIKTOK_ADVERTISER_ID?.trim();
  if (!token || !advertiserId) {
    throw new Error("Kredensial TikTok Developer App (TIKTOK_ADS_ACCESS_TOKEN / TIKTOK_ADVERTISER_ID) belum tersedia di server.");
  }

  const callGet = async <T>(path: string, params: Record<string, string>): Promise<T> => {
    const url = new URL(`https://business-api.tiktok.com/open_api/v1.3/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      headers: { "Access-Token": token },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`TikTok API HTTP ${res.status} pada ${path}`);
    const body = (await res.json()) as { code?: number; message?: string; data?: T };
    if (body.code !== 0 || !body.data) {
      throw new Error(`TikTok API gagal (${body.code ?? "?"}): ${body.message ?? "respons tidak terbaca"}`);
    }
    return body.data;
  };

  const [advData, campData, reportData] = await Promise.all([
    callGet<{ list?: Array<{ advertiser_id?: string; name?: string; balance?: number; currency?: string }> }>("advertiser/info/", {
      advertiser_ids: JSON.stringify([advertiserId]),
    }),
    callGet<{
      list?: Array<{
        campaign_id?: string;
        campaign_name?: string;
        objective_type?: string;
        operation_status?: string;
        budget_mode?: string;
        budget?: number;
      }>;
    }>("campaign/get/", {
      advertiser_id: advertiserId,
      page_size: "100",
    }),
    callGet<{
      list?: Array<{
        dimensions?: { campaign_id?: string; stat_time_day?: string };
        metrics?: Record<string, string>;
      }>;
    }>("report/integrated/get/", {
      advertiser_id: advertiserId,
      report_type: "BASIC",
      data_level: "AUCTION_CAMPAIGN",
      dimensions: JSON.stringify(["campaign_id", "stat_time_day"]),
      metrics: JSON.stringify([
        "campaign_name",
        "spend",
        "impressions",
        "reach",
        "clicks",
        "conversion",
        "video_play_actions",
        "likes",
        "comments",
        "shares",
        "follows",
        "profile_visits",
      ]),
      start_date: startDate,
      end_date: endDate,
      page_size: "1000",
    }),
  ]);

  const adv = advData.list?.[0];
  const campaigns: ParsedTikTokCampaign[] = (campData.list ?? []).map((c) => ({
    campaignId: String(c.campaign_id ?? ""),
    campaignName: c.campaign_name ?? "Kampanye TikTok",
    objective: c.objective_type ?? "",
    status: c.operation_status === "ENABLE" ? "ENABLE" : "DISABLE",
    budgetMode: c.budget_mode ?? "",
    budget: Number(c.budget ?? 0) || 0,
    hasAds: true,
  }));

  const daily: ParsedTikTokDailyRow[] = (reportData.list ?? [])
    .map((row) => {
      const m = row.metrics ?? {};
      const adDate = String(row.dimensions?.stat_time_day ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(adDate)) return null;
      return {
        campaignId: String(row.dimensions?.campaign_id ?? ""),
        campaignName: m.campaign_name ?? "Kampanye TikTok",
        adDate,
        spend: Number(m.spend ?? 0) || 0,
        impressions: Number(m.impressions ?? 0) || 0,
        reach: Number(m.reach ?? 0) || 0,
        clicks: Number(m.clicks ?? 0) || 0,
        conversions: Number(m.conversion ?? 0) || 0,
        videoViews: Number(m.video_play_actions ?? 0) || 0,
        likes: Number(m.likes ?? 0) || 0,
        comments: Number(m.comments ?? 0) || 0,
        shares: Number(m.shares ?? 0) || 0,
        follows: Number(m.follows ?? 0) || 0,
        profileVisits: Number(m.profile_visits ?? 0) || 0,
      };
    })
    .filter((r): r is ParsedTikTokDailyRow => r !== null);

  return {
    advertiser: {
      advertiserId,
      advertiserName: adv?.name ?? "TikTok Ads",
      balance: typeof adv?.balance === "number" ? adv.balance : null,
      currency: adv?.currency ?? "IDR",
    },
    campaigns: campaigns.filter((c) => c.campaignId !== ""),
    daily,
  };
}
