// Read-only GA4 Data API (property 216046044) for Sanghyang: WhatsApp/phone clicks, bookings, traffic.
import { googleCredentials } from "./config.ts";
import { addDays, todayIn } from "./metrics.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DATA_API = "https://analyticsdata.googleapis.com/v1beta";
const EVENTS = ["whatsapp_click", "phone_click", "purchase", "begin_checkout"] as const;

type Row = { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] };
type Count = { all: number; ads: number };
export type Ga4Summary = { whatsapp: Count; phone: Count; checkout: Count; purchase: Count; value: Count };

const isGoogleAds = (sourceMedium: string): boolean => /^google \/ cpc$/i.test(sourceMedium.trim());

export function summarizeGa4(rows: readonly Row[]): Ga4Summary {
  const zero = (): Count => ({ all: 0, ads: 0 });
  const s: Ga4Summary = { whatsapp: zero(), phone: zero(), checkout: zero(), purchase: zero(), value: zero() };
  const bucket: Record<string, Count> = { whatsapp_click: s.whatsapp, phone_click: s.phone, begin_checkout: s.checkout, purchase: s.purchase };
  for (const row of rows) {
    const [event = "", sourceMedium = ""] = (row.dimensionValues ?? []).map((d) => d.value ?? "");
    const [count = 0, value = 0] = (row.metricValues ?? []).map((m) => Number(m.value ?? 0));
    const target = bucket[event];
    if (!target) continue;
    const ads = isGoogleAds(sourceMedium);
    target.all += count;
    if (ads) target.ads += count;
    if (event === "purchase") {
      s.value.all += value;
      if (ads) s.value.ads += value;
    }
  }
  return s;
}

// One report asked Google for a new GA4 token per call (4 per Laporan). Keep it until a minute before
// it ends; keyed by the fetch used so tests with their own fetch never share a token.
const tokens = new WeakMap<typeof fetch, Map<string, { token: string; until: number }>>();

async function accessToken(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<string> {
  const byFetch = tokens.get(fetchImpl) ?? new Map<string, { token: string; until: number }>();
  tokens.set(fetchImpl, byFetch);
  const hit = byFetch.get(creds.refresh_token ?? "");
  if (hit && Date.now() < hit.until) return hit.token;
  const token = await newAccessToken(creds, fetchImpl);
  byFetch.set(creds.refresh_token ?? "", { token: token.token, until: Date.now() + Math.max(60, token.expiresIn - 60) * 1000 });
  return token.token;
}

async function newAccessToken(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<{ token: string; expiresIn: number }> {
  if (creds.type !== "authorized_user") throw new Error(`GA4 credentials type ${creds.type ?? "unknown"} not supported (need authorized_user)`);
  const { client_id, client_secret, refresh_token } = creds;
  if (!client_id || !client_secret || !refresh_token) throw new Error("GA4 credentials file is missing client_id, client_secret or refresh_token");
  const body = new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: "refresh_token" });
  const res = await fetchImpl(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`GA4 token refresh failed: ${res.status} ${json.error ?? ""}`.trim());
  return { token: json.access_token, expiresIn: json.expires_in ?? 3600 };
}

async function runReport(token: string, propertyId: string, since: string, until: string, fetchImpl: typeof fetch): Promise<Ga4Summary> {
  const res = await fetchImpl(`${DATA_API}/properties/${encodeURIComponent(propertyId)}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      dateRanges: [{ startDate: since, endDate: until }],
      dimensions: [{ name: "eventName" }, { name: "sessionSourceMedium" }],
      metrics: [{ name: "eventCount" }, { name: "eventValue" }],
      dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: [...EVENTS] } } },
      limit: 1000,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { rows?: Row[]; error?: { message?: string } };
  if (!res.ok) throw new Error(`GA4 runReport failed: ${res.status} ${json.error?.message ?? ""}`.trim());
  return summarizeGa4(json.rows ?? []);
}

/** GA4 summary for any date range; throws when GA4 env is missing or the API fails. */
export async function ga4Summary(env: Record<string, string | undefined>, since: string, until: string, fetchImpl: typeof fetch = fetch): Promise<Ga4Summary> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) throw new Error("GOOGLE_OAUTH_CLIENT_JSON or GA4_CREDENTIALS_FILE / GA4_PROPERTY_ID missing");
  return runReport(await accessToken(googleCredentials(env), fetchImpl), propertyId, since, until, fetchImpl);
}

/** Klik WhatsApp + telepon di website dari sesi iklan Google (google / cpc) per tanggal YYYY-MM-DD. */
export async function ga4DailyContacts(env: Record<string, string | undefined>, since: string, until: string, fetchImpl: typeof fetch = fetch): Promise<Record<string, number>> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) return {};
  const token = await accessToken(googleCredentials(env), fetchImpl);
  const res = await fetchImpl(`${DATA_API}/properties/${encodeURIComponent(propertyId)}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      dateRanges: [{ startDate: since, endDate: until }],
      dimensions: [{ name: "date" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            { filter: { fieldName: "sessionSourceMedium", stringFilter: { matchType: "EXACT", value: "google / cpc" } } },
            { filter: { fieldName: "eventName", inListFilter: { values: ["whatsapp_click", "phone_click"] } } },
          ],
        },
      },
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { rows?: Row[]; error?: { message?: string } };
  if (!res.ok) throw new Error(`GA4 runReport failed: ${res.status} ${json.error?.message ?? ""}`.trim());
  const out: Record<string, number> = {};
  for (const row of json.rows ?? []) {
    const d = row.dimensionValues?.[0]?.value ?? "";
    if (/^\d{8}$/.test(d)) out[`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`] = Number(row.metricValues?.[0]?.value ?? 0);
  }
  return out;
}

export type Ga4Traffic = { users: number; engagementRate: number; adsUsers: number; adsEngagementRate: number };

/** Users and engagement rate, all sources and Google Ads (google / cpc). Users are not additive across sources, so two queries. */
export async function ga4Traffic(env: Record<string, string | undefined>, since: string, until: string, fetchImpl: typeof fetch = fetch): Promise<Ga4Traffic> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) throw new Error("GOOGLE_OAUTH_CLIENT_JSON or GA4_CREDENTIALS_FILE / GA4_PROPERTY_ID missing");
  const token = await accessToken(googleCredentials(env), fetchImpl);
  const query = async (adsOnly: boolean): Promise<[number, number]> => {
    const res = await fetchImpl(`${DATA_API}/properties/${encodeURIComponent(propertyId)}:runReport`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        dateRanges: [{ startDate: since, endDate: until }],
        metrics: [{ name: "totalUsers" }, { name: "engagementRate" }],
        ...(adsOnly ? { dimensionFilter: { filter: { fieldName: "sessionSourceMedium", stringFilter: { matchType: "EXACT", value: "google / cpc" } } } } : {}),
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { rows?: Row[]; error?: { message?: string } };
    if (!res.ok) throw new Error(`GA4 runReport failed: ${res.status} ${json.error?.message ?? ""}`.trim());
    const [users = 0, rate = 0] = (json.rows?.[0]?.metricValues ?? []).map((m) => Number(m.value ?? 0));
    return [users, rate];
  };
  const [[users, engagementRate], [adsUsers, adsEngagementRate]] = await Promise.all([query(false), query(true)]);
  return { users, engagementRate, adsUsers, adsEngagementRate };
}

const rp = (v: number): string => `Rp${Math.round(v).toLocaleString("id-ID")}`;
const pair = (c: Count): string => `${c.all} (iklan Google ${c.ads})`;

export function formatGa4Section(day: string, yesterday: Ga4Summary, monthStart: string, month: Ga4Summary): string[] {
  const block = (s: Ga4Summary) => [
    `• Klik WhatsApp: ${pair(s.whatsapp)}`,
    `• Klik telepon: ${pair(s.phone)}`,
    `• Mulai pesan kamar: ${pair(s.checkout)}`,
    `• Booking website: ${pair(s.purchase)} · ${rp(s.value.all)} (iklan ${rp(s.value.ads)})`,
  ];
  return [
    "SANGHYANG — WEBSITE (GA4 216046044)",
    `Kemarin ${day}:`,
    ...block(yesterday),
    `Bulan ini ${monthStart} s/d ${day}:`,
    ...block(month),
    "Klik WhatsApp = tombol ditekan, belum tentu pesan terkirim.",
  ];
}

export async function ga4ReportSection(env: Record<string, string | undefined> = process.env, now = new Date(), timezone = "Asia/Jakarta", fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) return [];
  const day = addDays(todayIn(timezone, now), -1);
  const monthStart = `${day.slice(0, 7)}-01`;
  try {
    const token = await accessToken(googleCredentials(env), fetchImpl);
    const [yesterday, month] = await Promise.all([runReport(token, propertyId, day, day, fetchImpl), runReport(token, propertyId, monthStart, day, fetchImpl)]);
    return formatGa4Section(day, yesterday, monthStart, month);
  } catch (error) {
    // A GA4 failure must not block the Meta report.
    return ["SANGHYANG — WEBSITE (GA4)", `Data GA4 gagal dibaca: ${(error as Error).message}`];
  }
}

/** What visitors from one paid source did on the website: TikTok reports clicks, GA4 says whether they stayed and asked. */
export type Ga4SourceQuality = { sessions: number; engagedSessions: number; avgSessionSeconds: number | null; whatsapp: number; phone: number; checkout: number };

export function summarizeSourceQuality(trafficRows: readonly Row[], eventRows: readonly Row[]): Ga4SourceQuality {
  const [sessions = 0, engagedSessions = 0, avg = 0] = (trafficRows[0]?.metricValues ?? []).map((m) => Number(m.value ?? 0));
  const events: Record<string, number> = {};
  for (const row of eventRows) {
    const name = row.dimensionValues?.[0]?.value ?? "";
    events[name] = (events[name] ?? 0) + Number(row.metricValues?.[0]?.value ?? 0);
  }
  return {
    sessions,
    engagedSessions,
    avgSessionSeconds: sessions > 0 ? Math.round(avg) : null,
    whatsapp: events.whatsapp_click ?? 0,
    phone: events.phone_click ?? 0,
    checkout: events.begin_checkout ?? 0,
  };
}

export async function ga4SourceQuality(
  env: Record<string, string | undefined>,
  sourceMedium: string,
  since: string,
  until: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Ga4SourceQuality> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) throw new Error("GOOGLE_OAUTH_CLIENT_JSON or GA4_CREDENTIALS_FILE / GA4_PROPERTY_ID missing");
  const token = await accessToken(googleCredentials(env), fetchImpl);
  const source = { filter: { fieldName: "sessionSourceMedium", stringFilter: { matchType: "EXACT", value: sourceMedium } } };
  const report = async (body: Record<string, unknown>): Promise<Row[]> => {
    const res = await fetchImpl(`${DATA_API}/properties/${encodeURIComponent(propertyId)}:runReport`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ dateRanges: [{ startDate: since, endDate: until }], ...body }),
    });
    const json = (await res.json().catch(() => ({}))) as { rows?: Row[]; error?: { message?: string } };
    if (!res.ok) throw new Error(`GA4 runReport failed: ${res.status} ${json.error?.message ?? ""}`.trim());
    return json.rows ?? [];
  };
  const [traffic, events] = await Promise.all([
    report({ metrics: [{ name: "sessions" }, { name: "engagedSessions" }, { name: "averageSessionDuration" }], dimensionFilter: source }),
    report({
      dimensions: [{ name: "eventName" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: { andGroup: { expressions: [source, { filter: { fieldName: "eventName", inListFilter: { values: ["whatsapp_click", "phone_click", "begin_checkout"] } } }] } },
    }),
  ]);
  return summarizeSourceQuality(traffic, events);
}

/** Perjalanan pengunjung dari media sosial (Instagram, Linktree bio, TikTok) di website sanghyang.com sebelum closing. */
export interface Ga4SocialBucket {
  sessions: number;
  engagedSessions: number;
  avgSessionSeconds: number | null;
  whatsappClicks: number;
  phoneClicks: number;
  checkRoomClicks: number;
  sources: string[];
}

export interface Ga4SocialJourney {
  instagram: Ga4SocialBucket;
  linktree: Ga4SocialBucket;
  tiktok: Ga4SocialBucket;
  combinedOrganic: Ga4SocialBucket;
  paidSocial: Ga4SocialBucket;
}

type SocialChannelKey = "instagram" | "linktree" | "tiktok" | "paidSocial";

export function classifyGa4SocialSource(sourceMedium: string): SocialChannelKey | null {
  const s = sourceMedium.trim().toLowerCase();
  if (!s) return null;
  if (/^(?:ig|instagram(?:\.com)?)\s*\/\s*(?:paid(?:[\s_-]?social)?|cpc|cpm|ads|paidsocial)$/.test(s)) return "paidSocial";
  if (/^tiktok(?:\.com)?\s*\/\s*(?:paid(?:[\s_-]?social)?|cpc|cpm|ads|paidsocial)$/.test(s)) return "paidSocial";
  if (/^linktr\.ee\s*\//.test(s) || /^linktree\s*\//.test(s)) return "linktree";
  if (/^(?:ig|instagram|(?:l\.|m\.|lm\.|www\.)?instagram\.com)\s*\/\s*(?:social|organic|referral|bio|\(not set\)|\(none\))$/.test(s)) {
    return "instagram";
  }
  if (/^(?:(?:m\.|www\.|vm\.|vt\.)?tiktok\.com|tiktok)\s*\/\s*(?:social|organic|referral|bio|\(not set\)|\(none\))$/.test(s)) {
    return "tiktok";
  }
  return null;
}

interface BucketAcc {
  sessions: number;
  engagedSessions: number;
  weightedDuration: number;
  whatsappClicks: number;
  phoneClicks: number;
  checkRoomClicks: number;
  sources: Set<string>;
}

function emptyBucketAcc(): BucketAcc {
  return {
    sessions: 0,
    engagedSessions: 0,
    weightedDuration: 0,
    whatsappClicks: 0,
    phoneClicks: 0,
    checkRoomClicks: 0,
    sources: new Set<string>(),
  };
}

function finalizeBucket(acc: BucketAcc): Ga4SocialBucket {
  return {
    sessions: acc.sessions,
    engagedSessions: acc.engagedSessions,
    avgSessionSeconds: acc.sessions > 0 ? Math.round(acc.weightedDuration / acc.sessions) : null,
    whatsappClicks: acc.whatsappClicks,
    phoneClicks: acc.phoneClicks,
    checkRoomClicks: acc.checkRoomClicks,
    sources: [...acc.sources].sort(),
  };
}

function mergeBucketAccs(accs: readonly BucketAcc[]): Ga4SocialBucket {
  const merged = emptyBucketAcc();
  for (const a of accs) {
    merged.sessions += a.sessions;
    merged.engagedSessions += a.engagedSessions;
    merged.weightedDuration += a.weightedDuration;
    merged.whatsappClicks += a.whatsappClicks;
    merged.phoneClicks += a.phoneClicks;
    merged.checkRoomClicks += a.checkRoomClicks;
    for (const src of a.sources) merged.sources.add(src);
  }
  return finalizeBucket(merged);
}

/** Mengagregasi baris GA4 per sessionSourceMedium menjadi alur website untuk Instagram, Linktree, dan TikTok. */
export function summarizeSocialJourney(trafficRows: readonly Row[], eventRows: readonly Row[]): Ga4SocialJourney {
  const buckets: Record<SocialChannelKey, BucketAcc> = {
    instagram: emptyBucketAcc(),
    linktree: emptyBucketAcc(),
    tiktok: emptyBucketAcc(),
    paidSocial: emptyBucketAcc(),
  };

  for (const row of trafficRows) {
    const sourceMedium = (row.dimensionValues?.[0]?.value ?? "").trim();
    const channel = classifyGa4SocialSource(sourceMedium);
    if (!channel) continue;
    const [sessions = 0, engagedSessions = 0, avgSec = 0] = (row.metricValues ?? []).map((m) => Number(m.value ?? 0));
    const acc = buckets[channel];
    acc.sessions += sessions;
    acc.engagedSessions += engagedSessions;
    acc.weightedDuration += sessions * avgSec;
    acc.sources.add(sourceMedium);
  }

  for (const row of eventRows) {
    const sourceMedium = (row.dimensionValues?.[0]?.value ?? "").trim();
    const eventName = (row.dimensionValues?.[1]?.value ?? "").trim();
    const channel = classifyGa4SocialSource(sourceMedium);
    if (!channel) continue;
    const count = Number(row.metricValues?.[0]?.value ?? 0);
    const acc = buckets[channel];
    if (eventName === "whatsapp_click") acc.whatsappClicks += count;
    else if (eventName === "phone_click") acc.phoneClicks += count;
    else if (eventName === "begin_checkout") acc.checkRoomClicks += count;
    if (count > 0) acc.sources.add(sourceMedium);
  }

  return {
    instagram: finalizeBucket(buckets.instagram),
    linktree: finalizeBucket(buckets.linktree),
    tiktok: finalizeBucket(buckets.tiktok),
    combinedOrganic: mergeBucketAccs([buckets.instagram, buckets.linktree, buckets.tiktok]),
    paidSocial: finalizeBucket(buckets.paidSocial),
  };
}

/** Membaca perjalanan pengunjung sosmed di sanghyang.com (kunjungan, lama di web, klik WA, telepon, cek kamar). */
export async function ga4SocialJourney(
  env: Record<string, string | undefined>,
  since: string,
  until: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Ga4SocialJourney> {
  const credentialsFile = env.GOOGLE_OAUTH_CLIENT_JSON?.trim() || env.GA4_CREDENTIALS_FILE?.trim();
  const propertyId = env.GA4_PROPERTY_ID?.trim();
  if (!credentialsFile || !propertyId) throw new Error("GOOGLE_OAUTH_CLIENT_JSON or GA4_CREDENTIALS_FILE / GA4_PROPERTY_ID missing");
  const token = await accessToken(googleCredentials(env), fetchImpl);

  const report = async (body: Record<string, unknown>): Promise<Row[]> => {
    const res = await fetchImpl(`${DATA_API}/properties/${encodeURIComponent(propertyId)}:runReport`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ dateRanges: [{ startDate: since, endDate: until }], ...body }),
    });
    const json = (await res.json().catch(() => ({}))) as { rows?: Row[]; error?: { message?: string } };
    if (!res.ok) throw new Error(`GA4 runReport failed: ${res.status} ${json.error?.message ?? ""}`.trim());
    return json.rows ?? [];
  };

  const [traffic, events] = await Promise.all([
    report({
      dimensions: [{ name: "sessionSourceMedium" }],
      metrics: [{ name: "sessions" }, { name: "engagedSessions" }, { name: "averageSessionDuration" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 500,
    }),
    report({
      dimensions: [{ name: "sessionSourceMedium" }, { name: "eventName" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: {
        filter: { fieldName: "eventName", inListFilter: { values: ["whatsapp_click", "phone_click", "begin_checkout"] } },
      },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 500,
    }),
  ]);

  return summarizeSocialJourney(traffic, events);
}
