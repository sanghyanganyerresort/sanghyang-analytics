/**
 * Tingkat Penghunian Kamar (TPK) hotel bintang Provinsi Banten dari Badan Pusat Statistik, sebagai dasar perkiraan
 * ukuran pasar kamar (lib/market/market-size.ts). Menggantikan konstanta 48,5% tanpa sumber.
 *
 * Sumber: Berita Resmi Statistik publik di `https://banten.bps.go.id/id/pressrelease` (tanpa kunci API).
 * Judul rilis selalu memuat angkanya, mis. "Tingkat Penghunian Kamar (TPK) hotel bintang di Banten pada September 2026
 * mencapai 55,73 persen.", dan halaman detail rilis dirender di server sehingga bisa diverifikasi langsung.
 * Perayap memakai identitas jujur (`SanghyangNewsCrawler/1.0`), mematuhi `robots.txt`, dan tidak pernah menembus CAPTCHA.
 */
import { localLaunchOptions } from "../browser-launch";
import { db } from "../db";
import { ensureCrawlerNetworkDefaults, fetchWithTransientRetry, isCrawlAllowed } from "./official-pages";

export const TPK_KEY = "tpk_hotel_bintang_banten";
export const BPS_PRESSRELEASE_LIST_URL = "https://banten.bps.go.id/id/pressrelease";
/** Identitas perayap yang jujur (bukan menyamar sebagai peramban). */
const CRAWLER_UA = "SanghyangNewsCrawler/1.0 (pemantauan pasar internal; sumber data BPS dicantumkan)";
const BPS_LIST_MAX_PAGES = 2;
const BPS_FETCH_TIMEOUT_MS = 25_000;
const BPS_PRESSRELEASE_PATH_RE = /^\/(?:id|en)\/pressrelease\/\d{4}\/\d{2}\/\d{2}\/\d+\/[^/?#]+\.html$/i;
const BPS_TPK_CANDIDATE_RE = /penghunian[\s-]kamar|\btpk\b/i;
const BPS_CHALLENGE_TITLE_RE =
  /just a moment|attention required|verifying you are human|access denied|captcha|security check/i;
const BPS_CHALLENGE_MARKER_RE =
  /window\._cf_chl_opt|\/\.well-known\/sgcaptcha|geo\.captcha-delivery\.com|Incapsula incident ID/i;

const MONTHS: Record<string, number> = {
  januari: 1,
  februari: 2,
  maret: 3,
  april: 4,
  mei: 5,
  juni: 6,
  juli: 7,
  agustus: 8,
  september: 9,
  oktober: 10,
  november: 11,
  desember: 12,
};

export interface TpkObservation {
  /** Hari pertama bulan data (UTC). */
  period: Date;
  /** Persen, mis. 55.73. */
  value: number;
  sourceTitle: string;
  sourceUrl: string;
}

export interface BpsPressReleaseListing {
  url: string;
  title: string;
}

export interface BpsSyncDeps {
  checkRobots?: (url: string) => Promise<boolean>;
  listPressReleases?: (maxPages?: number) => Promise<BpsPressReleaseListing[]>;
  fetchPressRelease?: (url: string) => Promise<TpkObservation>;
  save?: (obs: TpkObservation) => Promise<unknown>;
  maxPages?: number;
}

function normalizeText(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalizeBpsPressReleaseUrl(rawHref: string, baseUrl = BPS_PRESSRELEASE_LIST_URL): string | null {
  if (!rawHref || typeof rawHref !== "string") return null;
  try {
    const parsed = new URL(rawHref.trim(), baseUrl);
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "banten.bps.go.id") return null;
    if (!BPS_PRESSRELEASE_PATH_RE.test(parsed.pathname)) return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function cleanListingTitle(raw: string): string {
  const compact = normalizeText(raw.replace(/<[^>]+>/g, " "));
  return compact
    .replace(/^\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+/, "")
    .replace(/\s+Selengkapnya$/i, "")
    .trim();
}

function isChallengeContent(title: string, bodyHead: string): boolean {
  return BPS_CHALLENGE_TITLE_RE.test(title) || BPS_CHALLENGE_MARKER_RE.test(bodyHead.slice(0, 20_000));
}

/** Angka TPK dan bulannya dari judul rilis BPS Banten; null bila judul bukan rilis TPK hotel bintang Banten. */
export function parseTpkTitle(title: string): { period: Date; value: number } | null {
  const clean = normalizeText(title);
  const m = clean.match(
    /Tingkat Penghunian Kamar \(TPK\) hotel bintang di Banten pada ([A-Za-z]+) (\d{4}) mencapai ([\d.,]+) persen/i,
  );
  const month = m ? MONTHS[m[1].toLowerCase()] : undefined;
  if (!m || !month) return null;
  const value = Number(m[3].replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return { period: new Date(Date.UTC(Number(m[2]), month - 1, 1)), value };
}

/**
 * Mengekstrak daftar tautan Berita Resmi Statistik (BRS) publik BPS Banten dari HTML maupun Markdown Crawl4AI.
 */
export function extractBpsPressReleaseLinks(
  content: string,
  baseUrl = BPS_PRESSRELEASE_LIST_URL,
): BpsPressReleaseListing[] {
  const byUrl = new Map<string, string>();
  const record = (rawHref: string, rawTitle: string) => {
    const url = canonicalizeBpsPressReleaseUrl(rawHref, baseUrl);
    if (!url) return;
    const title = cleanListingTitle(rawTitle);
    const prev = byUrl.get(url);
    if (prev === undefined || title.length > prev.length) {
      byUrl.set(url, title);
    }
  };

  for (const match of content.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1] ?? match[2] ?? match[3] ?? "";
    record(href, match[4] ?? "");
  }

  for (const match of content.matchAll(/\[([^\]]+)\]\((https?:\/\/banten\.bps\.go\.id\/(?:id|en)\/pressrelease\/[^)\s]+)\)/gi)) {
    record(match[2], match[1]);
  }

  for (const match of content.matchAll(/https:\/\/banten\.bps\.go\.id\/(?:id|en)\/pressrelease\/\d{4}\/\d{2}\/\d{2}\/\d+\/[^\s"'<>)]+\.html/gi)) {
    record(match[0], "");
  }

  return Array.from(byUrl.entries()).map(([url, title]) => ({ url, title }));
}

/** Baca satu halaman rilis BPS dari server dan ambil TPK dari judulnya. */
export async function fetchTpkPressRelease(url: string): Promise<TpkObservation> {
  ensureCrawlerNetworkDefaults();
  const res = await fetchWithTransientRetry(url, {
    headers: { "User-Agent": CRAWLER_UA, "Accept-Language": "id-ID,id;q=0.9" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`rilis BPS menjawab HTTP ${res.status}`);
  const html = await res.text();
  const rawTitle = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  if (isChallengeContent(rawTitle, html)) {
    throw new Error("halaman rilis BPS menampilkan tantangan keamanan/CAPTCHA");
  }
  const title = normalizeText(rawTitle.replace(/\s+-\s+Badan Pusat Statistik[\s\S]*$/, ""));
  const parsed = title ? parseTpkTitle(title) : null;
  if (!title || !parsed) throw new Error(`judul rilis bukan TPK hotel bintang Banten: "${title || "tanpa judul"}"`);
  return { ...parsed, sourceTitle: title, sourceUrl: url };
}

export async function saveTpk(obs: TpkObservation) {
  return db.marketMacroStat.upsert({
    where: { key_period: { key: TPK_KEY, period: obs.period } },
    update: {
      value: obs.value,
      sourceTitle: obs.sourceTitle,
      sourceUrl: obs.sourceUrl,
      observedAt: new Date(),
      version: { increment: 1 },
    },
    create: {
      key: TPK_KEY,
      period: obs.period,
      value: obs.value,
      unit: "persen",
      sourceTitle: obs.sourceTitle,
      sourceUrl: obs.sourceUrl,
    },
  });
}

async function listPressReleasesViaCrawl4Ai(maxPages: number): Promise<BpsPressReleaseListing[] | null> {
  const baseUrl = process.env.CRAWL4AI_URL?.trim();
  if (!baseUrl) return null;
  const endpoint = baseUrl.replace(/\/+$/, "").endsWith("/crawl")
    ? baseUrl.replace(/\/+$/, "")
    : `${baseUrl.replace(/\/+$/, "")}/crawl`;
  const token = process.env.CRAWL4AI_API_TOKEN?.trim();
  const merged = new Map<string, string>();

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const targetUrl = pageNum === 1 ? BPS_PRESSRELEASE_LIST_URL : `${BPS_PRESSRELEASE_LIST_URL}?page=${pageNum}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ url: targetUrl, bypass_cache: true }),
      signal: AbortSignal.timeout(BPS_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      title?: string | null;
      html?: string | null;
      markdown?: string | null;
      full_text?: string | null;
      error?: string | null;
    };
    if (payload.error) return null;
    const content = payload.html || payload.markdown || payload.full_text || "";
    if (isChallengeContent(payload.title ?? "", content)) {
      throw new Error("daftar BRS BPS Banten menampilkan tantangan keamanan/CAPTCHA");
    }
    for (const item of extractBpsPressReleaseLinks(content, targetUrl)) {
      const prev = merged.get(item.url);
      if (prev === undefined || item.title.length > prev.length) {
        merged.set(item.url, item.title);
      }
    }
  }

  return merged.size > 0 ? Array.from(merged.entries()).map(([url, title]) => ({ url, title })) : null;
}

async function listPressReleasesViaBrowser(maxPages: number): Promise<BpsPressReleaseListing[]> {
  const puppeteer = (await import("puppeteer")).default;
  const browser = await puppeteer.launch(localLaunchOptions());
  const merged = new Map<string, string>();
  try {
    const page = await browser.newPage();
    await page.setUserAgent(CRAWLER_UA);
    await page.setExtraHTTPHeaders({ "Accept-Language": "id-ID,id;q=0.9" });

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const targetUrl = pageNum === 1 ? BPS_PRESSRELEASE_LIST_URL : `${BPS_PRESSRELEASE_LIST_URL}?page=${pageNum}`;
      const response = await page.goto(targetUrl, { waitUntil: "networkidle2", timeout: BPS_FETCH_TIMEOUT_MS });
      const status = response?.status() ?? 200;
      if (status >= 400) {
        throw new Error(`daftar BRS BPS Banten menjawab HTTP ${status}`);
      }
      await page.waitForSelector('a[href*="/pressrelease/"]', { timeout: 15_000 }).catch(() => null);
      const snapshot = await page.evaluate(() => ({
        title: document.title || "",
        bodyHead: (document.body?.innerText || "").slice(0, 4000),
        anchors: Array.from(document.querySelectorAll('a[href*="/pressrelease/"]')).map((el) => {
          const anchor = el as HTMLAnchorElement;
          const texts = Array.from(anchor.querySelectorAll("h1,h2,h3,h4,p,strong"))
            .map((node) => (node.textContent || "").replace(/\s+/g, " ").trim())
            .filter(Boolean);
          return {
            href: anchor.href || "",
            title: texts.find((t) => t.length > 20 && !/^Selengkapnya$/i.test(t)) || (anchor.textContent || ""),
          };
        }),
      }));

      if (isChallengeContent(snapshot.title, snapshot.bodyHead)) {
        throw new Error("daftar BRS BPS Banten menampilkan tantangan keamanan/CAPTCHA");
      }

      for (const a of snapshot.anchors) {
        const url = canonicalizeBpsPressReleaseUrl(a.href, targetUrl);
        if (!url) continue;
        const title = cleanListingTitle(a.title);
        const prev = merged.get(url);
        if (prev === undefined || title.length > prev.length) {
          merged.set(url, title);
        }
      }
    }
  } finally {
    await browser.close();
  }
  return Array.from(merged.entries()).map(([url, title]) => ({ url, title }));
}

async function defaultListBpsPressReleases(maxPages = BPS_LIST_MAX_PAGES): Promise<BpsPressReleaseListing[]> {
  ensureCrawlerNetworkDefaults();
  const fromCrawl4Ai = await listPressReleasesViaCrawl4Ai(maxPages).catch(() => null);
  if (fromCrawl4Ai && fromCrawl4Ai.length > 0) return fromCrawl4Ai;
  return listPressReleasesViaBrowser(maxPages);
}

/**
 * Temukan rilis TPK hotel bintang Banten terbaru langsung dari halaman publik `banten.bps.go.id/id/pressrelease`
 * (tanpa kunci API) lalu simpan. Mematuhi `robots.txt` dan tidak pernah menembus CAPTCHA.
 * `listed` = kandidat rilis TPK yang ditemukan; `saved` = yang judulnya terurai sah dan tersimpan.
 */
export async function syncBpsTpk(
  deps: BpsSyncDeps = {},
): Promise<{ saved: number; listed: number; skippedReason?: string }> {
  const checkRobots = deps.checkRobots ?? isCrawlAllowed;
  const allowed = await checkRobots(BPS_PRESSRELEASE_LIST_URL);
  if (!allowed) {
    return {
      saved: 0,
      listed: 0,
      skippedReason: "robots.txt banten.bps.go.id melarang pembacaan daftar Berita Resmi Statistik",
    };
  }

  const listPressReleases = deps.listPressReleases ?? defaultListBpsPressReleases;
  const fetchPressRelease = deps.fetchPressRelease ?? fetchTpkPressRelease;
  const save = deps.save ?? saveTpk;
  const maxPages = deps.maxPages ?? BPS_LIST_MAX_PAGES;

  const allListings = await listPressReleases(maxPages);
  const tpkCandidates = allListings.filter((item) => BPS_TPK_CANDIDATE_RE.test(`${item.title} ${item.url}`));
  if (tpkCandidates.length === 0) {
    return { saved: 0, listed: 0 };
  }

  let saved = 0;
  const savedMonths = new Set<string>();
  for (const item of tpkCandidates) {
    let obs: TpkObservation | null = null;
    const direct = parseTpkTitle(item.title);
    if (direct) {
      obs = { ...direct, sourceTitle: normalizeText(item.title), sourceUrl: item.url };
    } else {
      try {
        obs = await fetchPressRelease(item.url);
      } catch {
        // ZERO-FALLBACK: bila judul detail bukan TPK hotel bintang Banten (mis. rilis pariwisata lain), lanjut ke kandidat lain.
        obs = null;
      }
    }
    if (!obs) continue;
    const monthKey = obs.period.toISOString().slice(0, 10);
    if (savedMonths.has(monthKey)) continue;
    savedMonths.add(monthKey);
    await save(obs);
    saved++;
  }

  return { saved, listed: tpkCandidates.length };
}

/** TPK terbaru yang tersimpan (pecahan 0–1) beserta bulan dan sumbernya; null bila belum pernah diambil. */
export async function latestTpk(): Promise<{ rate: number; period: Date; sourceTitle: string; sourceUrl: string } | null> {
  const row = await db.marketMacroStat.findFirst({ where: { key: TPK_KEY }, orderBy: { period: "desc" } });
  return row ? { rate: Number(row.value) / 100, period: row.period, sourceTitle: row.sourceTitle, sourceUrl: row.sourceUrl } : null;
}
