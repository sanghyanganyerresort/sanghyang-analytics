// Meta Graph API loader for Sanghyang's Instagram accounts (the business portfolio's accounts).
// Reads only (implicit GET fetch). The access key (META_ACCESS_TOKEN) stays on the server, is sent
// in the Authorization header (never in the address, so it cannot end up in a cache key or a log
// line), and is never part of any message shown on the page.

export interface InstagramAccount {
  id: string;
  username: string;
  name: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
}

export interface InstagramMediaItem {
  id: string;
  caption?: string;
  media_type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_product_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink: string;
  timestamp: string; // ISO 8601 string, e.g. 2026-11-22T07:25:25+0000
  like_count?: number;
  comments_count?: number;
  outlet_username: string;
}

export interface InstagramAccountInsights {
  accountId: string;
  username: string;
  followersCount: number | null;
  mediaCount: number | null;
  views: number | null;
  reach: number | null;
  profileViews: number | null;
  websiteClicks: number | null;
  profileLinksTaps: number | null;
  contactButtonBreakdown: Record<string, number>;
  accountsEngaged: number | null;
  totalInteractions: number | null;
  newFollows: number | null;
  unfollows: number | null;
  netFollows: number | null;
  windowChunked: boolean;
  windowCapped: boolean;
  problem: string | null;
}

export type InstagramDemographicAudience = "followers" | "reached" | "engaged";

export interface InstagramDemographicBucket {
  label: string;
  count: number;
}

export interface InstagramAudienceDemographicRaw {
  audience: InstagramDemographicAudience;
  cities: InstagramDemographicBucket[];
  ageGender: Array<{ age: string; gender: "F" | "M" | "U"; count: number }>;
  problem: string | null;
}

export interface InstagramAccountDemographics {
  accountId: string;
  username: string;
  timeframe: string;
  followers: InstagramAudienceDemographicRaw;
  reached: InstagramAudienceDemographicRaw;
  engaged: InstagramAudienceDemographicRaw;
}

export interface InstagramMediaInsights {
  mediaId: string;
  views: number | null;
  reach: number | null;
  saved: number | null;
  shares: number | null;
  likes: number | null;
  comments: number | null;
  totalInteractions: number | null;
  profileVisits: number | null;
  follows: number | null;
  bioLinkClicks: number | null;
  profileActivityBreakdown: Record<string, number>;
  avgWatchTimeSeconds: number | null;
  totalWatchTimeSeconds: number | null;
  problem: string | null;
}

export interface InstagramCommentReply {
  id: string;
  text: string;
  timestamp: string;
  username: string | null;
  likeCount: number;
}

export interface InstagramMediaComment {
  id: string;
  text: string;
  timestamp: string;
  username: string | null;
  likeCount: number;
  replies: InstagramCommentReply[];
}

const META_GRAPH_VERSION = "v21.0";
/** Recent posts read per Instagram account when callers only need recent promos (Audit Promo pull). */
export const META_RECENT_POSTS_PER_ACCOUNT = 25;
/** Page size for cursor-paginated Instagram media reads (Meta Graph API max is 100). */
export const META_PAGINATED_PAGE_SIZE = 100;
/** Safety upper bound per account when loading full paginated Instagram history. */
export const META_ALL_POSTS_MAX_PER_ACCOUNT = 2500;
const META_MAX_MEDIA_PAGES = 30;
const META_MAX_COMMENT_PAGES = 5;
const META_INSIGHTS_CHUNK_DAYS = 28;
const DAY_SECONDS = 86_400;
const META_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

const MEDIA_FIELDS = "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
const ACCOUNT_FIELDS = "id,username,name,profile_picture_url,followers_count,media_count";
const COMMENT_FIELDS = "id,text,timestamp,username,like_count,replies{id,text,timestamp,username,like_count}";

/** Retrieves Meta API token and business ID from environment variables. */
export function getMetaConfig(env: Record<string, string | undefined> = process.env) {
  const token = env.META_ACCESS_TOKEN?.trim().replace(/^["']|["']$/g, "");
  const businessId = env.META_BUSINESS_ID?.trim() || "1157089496793977";
  const appId = env.META_APP_ID?.trim() || "1149800084571159";
  return { token, businessId, appId };
}

interface GraphPaging {
  cursors?: { before?: string; after?: string };
  next?: string;
}

interface GraphPageResponse<T> {
  data?: T[];
  paging?: GraphPaging;
}

type GraphPageResult<T> = { data: T[]; nextCursor: string | null } | { problem: string; status?: number; code?: number };

const META_FETCH_TIMEOUT_MS = 15_000;

/** One Graph API read (implicit GET). A failure becomes a plain Indonesian reason; the key is never in it. */
async function graphPage<T>(path: string, token: string, revalidate: number): Promise<GraphPageResult<T>> {
  try {
    const res = await fetch(`${META_BASE_URL}/${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(META_FETCH_TIMEOUT_MS),
      ...(revalidate > 0 ? { next: { revalidate } } : { cache: "no-store" as const }),
    });
    if (!res.ok) {
      const parsed = (await res.json().catch(() => ({}))) as { error?: { code?: number } };
      const code = parsed.error?.code;
      const expired = res.status === 401 || code === 190;
      console.warn(`[Meta API] ${path.split("?")[0]}: status ${res.status}${code ? ` kode ${code}` : ""}`);
      return {
        problem: expired ? "ditolak Instagram (kunci akses kedaluwarsa atau dicabut)" : `tidak bisa dibaca (kode ${res.status})`,
        status: res.status,
        code,
      };
    }
    const json = (await res.json()) as GraphPageResponse<T>;
    const after = json.paging?.next ? (json.paging?.cursors?.after?.trim() || null) : null;
    return { data: json.data ?? [], nextCursor: after };
  } catch (err: unknown) {
    console.warn(`[Meta API] ${path.split("?")[0]}: ${(err as Error).message}`);
    return { problem: "tidak bisa dihubungi, coba lagi nanti" };
  }
}

async function accountsWithProblem(
  env: Record<string, string | undefined>,
): Promise<{ accounts: InstagramAccount[]; problem: string | null }> {
  const { token, businessId } = getMetaConfig(env);
  if (!token) return { accounts: [], problem: "Kunci akses Meta belum dipasang di aplikasi." };
  const r = await graphPage<InstagramAccount>(`${businessId}/instagram_accounts?fields=${ACCOUNT_FIELDS}`, token, 3600);
  return "problem" in r ? { accounts: [], problem: `Daftar akun Instagram ${r.problem}.` } : { accounts: r.data, problem: null };
}

async function mediaWithProblem(
  igUserId: string,
  username: string,
  limit: number,
  env: Record<string, string | undefined>,
  options: { fresh?: boolean; paginateAll?: boolean; maxPages?: number } = {},
): Promise<{ items: InstagramMediaItem[]; problem: string | null; truncated: boolean }> {
  const { token } = getMetaConfig(env);
  if (!token) return { items: [], problem: "Kunci akses Meta belum dipasang di aplikasi.", truncated: false };

  const paginate = Boolean(options.paginateAll) || limit > META_PAGINATED_PAGE_SIZE;
  const targetLimit = Math.max(1, paginate ? Math.min(limit, META_ALL_POSTS_MAX_PER_ACCOUNT) : limit);
  const pageSize = paginate ? Math.min(META_PAGINATED_PAGE_SIZE, targetLimit) : targetLimit;
  const maxPages = paginate ? Math.min(options.maxPages ?? META_MAX_MEDIA_PAGES, META_MAX_MEDIA_PAGES) : 1;
  const revalidate = options.fresh ? 0 : 900;

  const collected: InstagramMediaItem[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let pageCount = 0;
  let truncated = false;

  while (pageCount < maxPages && collected.length < targetLimit) {
    const remaining = targetLimit - collected.length;
    const reqLimit = paginate ? Math.min(pageSize, remaining) : pageSize;
    const query: string = `${igUserId}/media?fields=${MEDIA_FIELDS}&limit=${reqLimit}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`;
    const r: GraphPageResult<Omit<InstagramMediaItem, "outlet_username">> = await graphPage<
      Omit<InstagramMediaItem, "outlet_username">
    >(query, token, revalidate);
    if ("problem" in r) {
      if (collected.length > 0) {
        return { items: collected, problem: `@${username} sebagian terhenti: ${r.problem}`, truncated: true };
      }
      return { items: [], problem: `@${username} ${r.problem}`, truncated: false };
    }

    for (const item of r.data) {
      if (!item.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      collected.push({ ...item, outlet_username: username });
      if (collected.length >= targetLimit) break;
    }

    pageCount += 1;
    if (!paginate || !r.nextCursor) {
      break;
    }
    if (seenCursors.has(r.nextCursor)) {
      break;
    }
    seenCursors.add(r.nextCursor);
    cursor = r.nextCursor;
    if (pageCount >= maxPages || collected.length >= targetLimit) {
      truncated = true;
    }
  }

  return { items: collected, problem: null, truncated };
}

/** Connected Instagram business accounts under the business portfolio ([] when nothing can be read). */
export async function loadInstagramAccounts(env: Record<string, string | undefined> = process.env): Promise<InstagramAccount[]> {
  return (await accountsWithProblem(env)).accounts;
}

/** Connected Instagram business accounts along with any configuration/API problem without paginating media feeds. */
export async function loadInstagramAccountsWithProblem(
  env: Record<string, string | undefined> = process.env,
): Promise<{ accounts: InstagramAccount[]; problem: string | null }> {
  return accountsWithProblem(env);
}

/** Media posts/reels of one Instagram account ([] when nothing can be read). Paginates when limit > 100 or paginateAll is true. */
export async function loadInstagramMedia(
  igUserId: string,
  username: string,
  limit = 20,
  env: Record<string, string | undefined> = process.env,
  options: { fresh?: boolean; paginateAll?: boolean; maxPages?: number } = {},
): Promise<InstagramMediaItem[]> {
  return (await mediaWithProblem(igUserId, username, limit, env, options)).items;
}

/**
 * All posts of all connected accounts, newest first. `problem` says in plain words what could not be
 * read (key missing, refused, one account unreadable); the accounts that did work are still returned.
 * `unreadable` names the connected accounts whose posts failed, so the page can tell them from unconnected ones.
 * Set `paginateAll: true` to lift the 25-post cap and paginate through all posts via Meta cursors.
 */
export async function loadAllInstagramPosts(
  env: Record<string, string | undefined> = process.env,
  {
    fresh = false,
    limit = META_RECENT_POSTS_PER_ACCOUNT,
    paginateAll = false,
    maxPerAccount = META_ALL_POSTS_MAX_PER_ACCOUNT,
  }: { fresh?: boolean; limit?: number; paginateAll?: boolean; maxPerAccount?: number } = {},
): Promise<{
  accounts: InstagramAccount[];
  posts: InstagramMediaItem[];
  problem: string | null;
  unreadable: string[];
  truncated: boolean;
}> {
  const { accounts, problem } = await accountsWithProblem(env);
  if (!accounts.length) {
    return {
      accounts: [],
      posts: [],
      problem: problem ?? "Belum ada akun Instagram yang tersambung ke portofolio Meta.",
      unreadable: [],
      truncated: false,
    };
  }

  const effectiveLimit = paginateAll ? maxPerAccount : limit;
  const results = await Promise.all(
    accounts.map((acc) => mediaWithProblem(acc.id, acc.username, effectiveLimit, env, { fresh, paginateAll })),
  );
  const unreadable = accounts
    .filter((_, i) => results[i].problem !== null && results[i].items.length === 0)
    .map((acc) => acc.username.toLowerCase());
  const posts = results.flatMap((r) => r.items).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  const problems = results.map((r) => r.problem).filter((p): p is string => !!p);
  const truncated = results.some((r) => r.truncated);
  // Every account refused with the same reason: say it once.
  const message =
    problems.length === 0
      ? null
      : problems.length === accounts.length &&
          posts.length === 0 &&
          new Set(problems.map((p) => p.replace(/^@\S+ /, ""))).size === 1
        ? `Semua akun ${problems[0].replace(/^@\S+ /, "")}.`
        : `${problems.join("; ")}.`;
  return { accounts, posts, problem: message, unreadable, truncated };
}

// ---------------------------------------------------------------------------
// Account Insights (Alur Penonton: Ditonton, Kunjungi Profil, Klik Tautan, Ikuti/Batal Ikuti)
// ---------------------------------------------------------------------------

interface MetaInsightResultRow {
  dimension_values?: string[];
  value?: number;
}

interface MetaInsightMetricRow {
  name: string;
  values?: Array<{ value?: number | Record<string, number> }>;
  total_value?: {
    value?: number;
    breakdowns?: Array<{
      dimension_keys?: string[];
      results?: MetaInsightResultRow[];
    }>;
  };
}

function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

/** Splits an inclusive WIB date range into Meta-safe windows of at most 28 days (Meta rejects > 30 days). */
export function buildMetaInsightWindows(startDate: string, endDate: string, now = new Date()): Array<{ since: number; until: number }> {
  const startMs = Date.parse(`${startDate}T00:00:00+07:00`);
  const endMs = Date.parse(`${endDate}T23:59:59+07:00`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) return [];

  const nowSec = Math.floor(now.getTime() / 1000);
  const startSec = Math.floor(startMs / 1000);
  // Rentang di masa depan belum memiliki observasi (Zero Mock Data).
  if (startSec >= nowSec) return [];

  const clampedUntil = Math.min(Math.floor(endMs / 1000), nowSec);
  if (startSec >= clampedUntil) return [];

  const maxSpanSec = META_INSIGHTS_CHUNK_DAYS * DAY_SECONDS;
  const maxWindows = 6;
  // Jangkar dari tanggal akhir ke belakang agar rentang panjang (>168 hari) selalu mempertahankan bulan terbaru.
  const earliestAllowed = Math.max(startSec, clampedUntil - maxWindows * maxSpanSec);
  const windows: Array<{ since: number; until: number }> = [];
  let cursor = earliestAllowed;
  while (cursor < clampedUntil && windows.length < maxWindows) {
    const next = Math.min(cursor + maxSpanSec, clampedUntil);
    windows.push({ since: cursor, until: next });
    cursor = next;
  }
  return windows;
}

function extractTotalValue(row: MetaInsightMetricRow | undefined): number | null {
  if (!row) return null;
  const direct = finiteNumberOrNull(row.total_value?.value);
  if (direct !== null) return direct;
  if (Array.isArray(row.values) && row.values.length > 0) {
    let sum = 0;
    let found = false;
    for (const v of row.values) {
      if (typeof v.value === "number" && Number.isFinite(v.value)) {
        sum += v.value;
        found = true;
      }
    }
    return found ? sum : null;
  }
  return null;
}

function extractBreakdownMap(row: MetaInsightMetricRow | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  const results = row?.total_value?.breakdowns?.[0]?.results ?? [];
  for (const item of results) {
    const key = item.dimension_values?.join("|")?.trim();
    const val = finiteNumberOrNull(item.value);
    if (key && val !== null) {
      out[key] = (out[key] ?? 0) + val;
    }
  }
  return out;
}

/**
 * Account-level funnel insights for one connected Instagram account across `startDate..endDate` (WIB).
 * Note: for `follows_and_unfollows` with `breakdown=follow_type`, live verification against daily
 * `follower_count` confirms `FOLLOWER` = new follows (ikuti baru) and `NON_FOLLOWER` = unfollows (batal ikuti).
 */
export async function loadInstagramAccountInsights(
  account: Pick<InstagramAccount, "id" | "username" | "followers_count" | "media_count">,
  startDate: string,
  endDate: string,
  env: Record<string, string | undefined> = process.env,
  now = new Date(),
): Promise<InstagramAccountInsights> {
  const empty = (problem: string | null): InstagramAccountInsights => ({
    accountId: account.id,
    username: account.username.toLowerCase(),
    followersCount: finiteNumberOrNull(account.followers_count),
    mediaCount: finiteNumberOrNull(account.media_count),
    views: null,
    reach: null,
    profileViews: null,
    websiteClicks: null,
    profileLinksTaps: null,
    contactButtonBreakdown: {},
    accountsEngaged: null,
    totalInteractions: null,
    newFollows: null,
    unfollows: null,
    netFollows: null,
    windowChunked: false,
    windowCapped: false,
    problem,
  });

  const { token } = getMetaConfig(env);
  if (!token) return empty("Kunci akses Meta belum dipasang di aplikasi.");

  const windows = buildMetaInsightWindows(startDate, endDate, now);
  if (windows.length === 0) return empty("Rentang tanggal belum memiliki data atau tidak valid.");
  const startSec = Math.floor(Date.parse(`${startDate}T00:00:00+07:00`) / 1000);
  const windowCapped = windows[0].since > startSec;

  let views: number | null = null;
  let reach: number | null = null;
  let profileViews: number | null = null;
  let websiteClicks: number | null = null;
  let profileLinksTaps: number | null = null;
  let accountsEngaged: number | null = null;
  let totalInteractions: number | null = null;
  let newFollows: number | null = null;
  let unfollows: number | null = null;
  const contactButtonBreakdown: Record<string, number> = {};
  const problems: string[] = [];

  for (const w of windows) {
    const [coreRes, linksRes, followsRes] = await Promise.all([
      graphPage<MetaInsightMetricRow>(
        `${account.id}/insights?metric=views,reach,profile_views,website_clicks,accounts_engaged,total_interactions,profile_links_taps&period=day&metric_type=total_value&since=${w.since}&until=${w.until}`,
        token,
        900,
      ),
      graphPage<MetaInsightMetricRow>(
        `${account.id}/insights?metric=profile_links_taps&period=day&metric_type=total_value&breakdown=contact_button_type&since=${w.since}&until=${w.until}`,
        token,
        900,
      ),
      graphPage<MetaInsightMetricRow>(
        `${account.id}/insights?metric=follows_and_unfollows&period=day&metric_type=total_value&breakdown=follow_type&since=${w.since}&until=${w.until}`,
        token,
        900,
      ),
    ]);

    if ("problem" in coreRes) {
      problems.push(`Metrik utama @${account.username} ${coreRes.problem}`);
    } else {
      const byName = new Map(coreRes.data.map((m) => [m.name, m]));
      views = addNullable(views, extractTotalValue(byName.get("views")));
      reach = addNullable(reach, extractTotalValue(byName.get("reach")));
      profileViews = addNullable(profileViews, extractTotalValue(byName.get("profile_views")));
      websiteClicks = addNullable(websiteClicks, extractTotalValue(byName.get("website_clicks")));
      profileLinksTaps = addNullable(profileLinksTaps, extractTotalValue(byName.get("profile_links_taps")));
      accountsEngaged = addNullable(accountsEngaged, extractTotalValue(byName.get("accounts_engaged")));
      totalInteractions = addNullable(totalInteractions, extractTotalValue(byName.get("total_interactions")));
    }

    if ("problem" in linksRes) {
      problems.push(`Rincian tombol kontak @${account.username} ${linksRes.problem}`);
    } else {
      const bd = extractBreakdownMap(linksRes.data[0]);
      for (const [k, v] of Object.entries(bd)) {
        contactButtonBreakdown[k] = (contactButtonBreakdown[k] ?? 0) + v;
      }
    }

    if ("problem" in followsRes) {
      problems.push(`Metrik ikuti/batal ikuti @${account.username} ${followsRes.problem}`);
    } else {
      const bd = extractBreakdownMap(followsRes.data[0]);
      const hasAnyFollowBucket = "FOLLOWER" in bd || "NON_FOLLOWER" in bd;
      if (hasAnyFollowBucket) {
        newFollows = addNullable(newFollows, bd.FOLLOWER ?? 0);
        unfollows = addNullable(unfollows, bd.NON_FOLLOWER ?? 0);
      }
    }
  }

  return {
    accountId: account.id,
    username: account.username.toLowerCase(),
    followersCount: finiteNumberOrNull(account.followers_count),
    mediaCount: finiteNumberOrNull(account.media_count),
    views,
    reach,
    profileViews,
    websiteClicks,
    profileLinksTaps,
    contactButtonBreakdown,
    accountsEngaged,
    totalInteractions,
    newFollows,
    unfollows,
    netFollows: newFollows !== null && unfollows !== null ? newFollows - unfollows : null,
    windowChunked: windows.length > 1,
    windowCapped,
    problem:
      problems.length > 0
        ? problems[0]
        : windowCapped
          ? "Rentang melebihi 168 hari, angka alur Instagram dibatasi pada 168 hari terakhir dalam periode terpilih."
          : null,
  };
}

// ---------------------------------------------------------------------------
// Audience Demographics (Pengikut, Yang Dijangkau, Yang Berinteraksi)
// ---------------------------------------------------------------------------

const DEMOGRAPHIC_METRIC: Record<InstagramDemographicAudience, string> = {
  followers: "follower_demographics",
  reached: "reached_audience_demographics",
  engaged: "engaged_audience_demographics",
};

async function loadOneDemographicAudience(
  igUserId: string,
  audience: InstagramDemographicAudience,
  timeframe: string,
  token: string,
): Promise<InstagramAudienceDemographicRaw> {
  const metric = DEMOGRAPHIC_METRIC[audience];
  const [cityRes, agRes] = await Promise.all([
    graphPage<MetaInsightMetricRow>(
      `${igUserId}/insights?metric=${metric}&period=lifetime&timeframe=${encodeURIComponent(timeframe)}&metric_type=total_value&breakdown=city`,
      token,
      3600,
    ),
    graphPage<MetaInsightMetricRow>(
      `${igUserId}/insights?metric=${metric}&period=lifetime&timeframe=${encodeURIComponent(timeframe)}&metric_type=total_value&breakdown=age,gender`,
      token,
      3600,
    ),
  ]);

  const cities: InstagramDemographicBucket[] = [];
  if (!("problem" in cityRes)) {
    const results = cityRes.data[0]?.total_value?.breakdowns?.[0]?.results ?? [];
    for (const item of results) {
      const label = item.dimension_values?.[0]?.trim();
      const count = finiteNumberOrNull(item.value);
      if (label && count !== null && count > 0) cities.push({ label, count });
    }
    cities.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "id"));
  }

  const ageGender: Array<{ age: string; gender: "F" | "M" | "U"; count: number }> = [];
  if (!("problem" in agRes)) {
    const bd = agRes.data[0]?.total_value?.breakdowns?.[0];
    const keys = bd?.dimension_keys ?? ["age", "gender"];
    const ageIdx = keys.indexOf("age") >= 0 ? keys.indexOf("age") : 0;
    const genderIdx = keys.indexOf("gender") >= 0 ? keys.indexOf("gender") : 1;
    for (const item of bd?.results ?? []) {
      const age = item.dimension_values?.[ageIdx]?.trim() ?? "";
      const rawGender = (item.dimension_values?.[genderIdx]?.trim() ?? "U").toUpperCase();
      const gender: "F" | "M" | "U" = rawGender === "F" ? "F" : rawGender === "M" ? "M" : "U";
      const count = finiteNumberOrNull(item.value);
      if (age && count !== null && count > 0) {
        ageGender.push({ age, gender, count });
      }
    }
  }

  const problem =
    "problem" in cityRes && "problem" in agRes
      ? `Demografi ${cityRes.problem}`
      : "problem" in cityRes
        ? `Kota ${cityRes.problem}`
        : "problem" in agRes
          ? `Usia & gender ${agRes.problem}`
          : null;

  return { audience, cities, ageGender, problem };
}

/**
 * Loads follower, reached, and engaged audience demographics (city + age/gender) for one connected IG account.
 * Meta Graph API v20+ rejects `last_30_days` on `reached_audience_demographics` and `engaged_audience_demographics`
 * (HTTP 400 code 100); `this_month` is supported by all three demographic metrics.
 */
export async function loadInstagramDemographics(
  account: Pick<InstagramAccount, "id" | "username">,
  env: Record<string, string | undefined> = process.env,
  timeframe = "this_month",
): Promise<InstagramAccountDemographics> {
  const { token } = getMetaConfig(env);
  const emptyRaw = (audience: InstagramDemographicAudience, problem: string): InstagramAudienceDemographicRaw => ({
    audience,
    cities: [],
    ageGender: [],
    problem,
  });
  if (!token) {
    const p = "Kunci akses Meta belum dipasang di aplikasi.";
    return {
      accountId: account.id,
      username: account.username.toLowerCase(),
      timeframe,
      followers: emptyRaw("followers", p),
      reached: emptyRaw("reached", p),
      engaged: emptyRaw("engaged", p),
    };
  }

  const [followers, reached, engaged] = await Promise.all([
    loadOneDemographicAudience(account.id, "followers", timeframe, token),
    loadOneDemographicAudience(account.id, "reached", timeframe, token),
    loadOneDemographicAudience(account.id, "engaged", timeframe, token),
  ]);

  return {
    accountId: account.id,
    username: account.username.toLowerCase(),
    timeframe,
    followers,
    reached,
    engaged,
  };
}

// ---------------------------------------------------------------------------
// Per-Post Media Insights & Comments (Detail panel + batch period enrichment)
// ---------------------------------------------------------------------------

function extractLifetimeMetricValue(row: MetaInsightMetricRow | undefined): number | null {
  if (!row) return null;
  const tv = finiteNumberOrNull(row.total_value?.value);
  if (tv !== null) return tv;
  const first = row.values?.[0]?.value;
  return finiteNumberOrNull(first);
}

/**
 * Per-post insights from Meta Graph API.
 * Respects Meta product-type rules: REELS supports `ig_reels_avg_watch_time` but does NOT support
 * `profile_visits`/`follows`/`profile_activity`; FEED posts (IMAGE/CAROUSEL_ALBUM) support profile activity.
 */
export async function loadInstagramMediaInsights(
  mediaId: string,
  options: { mediaType?: string; mediaProductType?: string; fresh?: boolean } = {},
  env: Record<string, string | undefined> = process.env,
): Promise<InstagramMediaInsights> {
  const empty = (problem: string | null): InstagramMediaInsights => ({
    mediaId,
    views: null,
    reach: null,
    saved: null,
    shares: null,
    likes: null,
    comments: null,
    totalInteractions: null,
    profileVisits: null,
    follows: null,
    bioLinkClicks: null,
    profileActivityBreakdown: {},
    avgWatchTimeSeconds: null,
    totalWatchTimeSeconds: null,
    problem,
  });

  const { token } = getMetaConfig(env);
  if (!token) return empty("Kunci akses Meta belum dipasang di aplikasi.");
  if (!/^\d+$/.test(mediaId)) return empty("ID postingan Instagram tidak valid.");

  const isReel =
    options.mediaProductType?.toUpperCase() === "REELS" ||
    (!options.mediaProductType && options.mediaType?.toUpperCase() === "VIDEO");
  const revalidate = options.fresh ? 0 : 900;

  const corePromise = graphPage<MetaInsightMetricRow>(
    `${mediaId}/insights?metric=views,reach,saved,shares,likes,comments,total_interactions`,
    token,
    revalidate,
  );
  const extraPromise = isReel
    ? graphPage<MetaInsightMetricRow>(
        `${mediaId}/insights?metric=ig_reels_avg_watch_time,ig_reels_video_view_total_time`,
        token,
        revalidate,
      )
    : Promise.all([
        graphPage<MetaInsightMetricRow>(`${mediaId}/insights?metric=profile_visits,follows`, token, revalidate),
        graphPage<MetaInsightMetricRow>(`${mediaId}/insights?metric=profile_activity&breakdown=action_type`, token, revalidate),
      ]);

  const [coreRes, extraRes] = await Promise.all([corePromise, extraPromise]);

  const out = empty("problem" in coreRes ? `Statistik postingan ${coreRes.problem}` : null);
  if (!("problem" in coreRes)) {
    const byName = new Map(coreRes.data.map((m) => [m.name, m]));
    out.views = extractLifetimeMetricValue(byName.get("views"));
    out.reach = extractLifetimeMetricValue(byName.get("reach"));
    out.saved = extractLifetimeMetricValue(byName.get("saved"));
    out.shares = extractLifetimeMetricValue(byName.get("shares"));
    out.likes = extractLifetimeMetricValue(byName.get("likes"));
    out.comments = extractLifetimeMetricValue(byName.get("comments"));
    out.totalInteractions = extractLifetimeMetricValue(byName.get("total_interactions"));
  }

  const subProblems: string[] = [];
  if (isReel) {
    const watchRes = extraRes as GraphPageResult<MetaInsightMetricRow>;
    if ("problem" in watchRes) {
      subProblems.push(`Lama tonton Reels ${watchRes.problem}`);
    } else {
      const byName = new Map(watchRes.data.map((m) => [m.name, m]));
      const avgMs = extractLifetimeMetricValue(byName.get("ig_reels_avg_watch_time"));
      const totalMs = extractLifetimeMetricValue(byName.get("ig_reels_video_view_total_time"));
      out.avgWatchTimeSeconds = avgMs !== null ? Math.round((avgMs / 1000) * 10) / 10 : null;
      out.totalWatchTimeSeconds = totalMs !== null ? Math.round(totalMs / 1000) : null;
    }
  } else {
    const [visitsRes, actRes] = extraRes as [GraphPageResult<MetaInsightMetricRow>, GraphPageResult<MetaInsightMetricRow>];
    if ("problem" in visitsRes) {
      subProblems.push(`Kunjungan profil/ikuti ${visitsRes.problem}`);
    } else {
      const byName = new Map(visitsRes.data.map((m) => [m.name, m]));
      out.profileVisits = extractLifetimeMetricValue(byName.get("profile_visits"));
      out.follows = extractLifetimeMetricValue(byName.get("follows"));
    }
    if ("problem" in actRes) {
      subProblems.push(`Aktivitas profil ${actRes.problem}`);
    } else {
      const row = actRes.data[0];
      const breakdown = extractBreakdownMap(row);
      out.profileActivityBreakdown = breakdown;
      const bio = breakdown.bio_link_clicked ?? breakdown.BIO_LINK_CLICKED ?? null;
      if (bio !== null) {
        out.bioLinkClicks = bio;
      } else if (Object.keys(breakdown).length > 0) {
        // Breakdown ada (mis. call/direction) tetapi tidak ada bio_link_clicked -> klik bio = 0.
        out.bioLinkClicks = 0;
      } else {
        const totalAct = extractLifetimeMetricValue(row);
        if (totalAct === 0) out.bioLinkClicks = 0;
      }
    }
  }

  if (subProblems.length > 0) {
    const combined = [...new Set([out.problem, ...subProblems].filter((p): p is string => Boolean(p)))];
    out.problem = combined.join("; ");
  }

  return out;
}

interface RawMetaCommentReply {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  like_count?: number;
}

interface RawMetaComment extends RawMetaCommentReply {
  replies?: { data?: RawMetaCommentReply[] };
}

/** Loads top-level comments and their replies for one Instagram post via cursor pagination. */
export async function loadInstagramMediaComments(
  mediaId: string,
  options: { maxComments?: number; fresh?: boolean } = {},
  env: Record<string, string | undefined> = process.env,
): Promise<{ comments: InstagramMediaComment[]; hasMore: boolean; problem: string | null }> {
  const { token } = getMetaConfig(env);
  if (!token) return { comments: [], hasMore: false, problem: "Kunci akses Meta belum dipasang di aplikasi." };
  if (!/^\d+$/.test(mediaId)) return { comments: [], hasMore: false, problem: "ID postingan Instagram tidak valid." };

  const target = Math.max(1, Math.min(options.maxComments ?? 200, 250));
  const revalidate = options.fresh ? 0 : 600;
  const collected: InstagramMediaComment[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  let hasMore = false;

  while (pages < META_MAX_COMMENT_PAGES && collected.length < target) {
    const pageLimit = Math.min(50, target - collected.length);
    const query: string = `${mediaId}/comments?fields=${COMMENT_FIELDS}&limit=${pageLimit}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`;
    const r: GraphPageResult<RawMetaComment> = await graphPage<RawMetaComment>(query, token, revalidate);
    if ("problem" in r) {
      if (collected.length > 0) {
        return { comments: collected, hasMore: true, problem: `Sebagian komentar ${r.problem}` };
      }
      return { comments: [], hasMore: false, problem: `Komentar ${r.problem}` };
    }

    for (const c of r.data) {
      if (!c.id || seenIds.has(c.id)) continue;
      seenIds.add(c.id);
      const replies: InstagramCommentReply[] = (c.replies?.data ?? []).map((rep) => ({
        id: rep.id,
        text: (rep.text ?? "").trim(),
        timestamp: rep.timestamp ?? "",
        username: rep.username?.trim() || null,
        likeCount: finiteNumberOrNull(rep.like_count) ?? 0,
      }));
      collected.push({
        id: c.id,
        text: (c.text ?? "").trim(),
        timestamp: c.timestamp ?? "",
        username: c.username?.trim() || null,
        likeCount: finiteNumberOrNull(c.like_count) ?? 0,
        replies,
      });
      if (collected.length >= target) break;
    }

    pages += 1;
    if (!r.nextCursor) break;
    if (seenCursors.has(r.nextCursor)) break;
    seenCursors.add(r.nextCursor);
    cursor = r.nextCursor;
    if (pages >= META_MAX_COMMENT_PAGES || collected.length >= target) {
      hasMore = true;
    }
  }

  return { comments: collected, hasMore, problem: null };
}

/**
 * Loads per-post insights for a bounded batch of Instagram media items with controlled concurrency
 * so page loads remain fast and stay well within Meta Graph API rate budgets.
 */
export async function loadInstagramMediaInsightsBatch(
  items: ReadonlyArray<{ id: string; mediaType?: string; mediaProductType?: string }>,
  env: Record<string, string | undefined> = process.env,
  concurrency = 5,
): Promise<Map<string, InstagramMediaInsights>> {
  const out = new Map<string, InstagramMediaInsights>();
  if (items.length === 0) return out;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  let idx = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (idx < items.length) {
        const current = items[idx];
        idx += 1;
        const insight = await loadInstagramMediaInsights(
          current.id,
          { mediaType: current.mediaType, mediaProductType: current.mediaProductType },
          env,
        );
        out.set(current.id, insight);
      }
    }),
  );

  return out;
}
