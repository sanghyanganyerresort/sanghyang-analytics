/**
 * Pembaca halaman situs resmi tempat (hotel, resto, spa) untuk pengumpul fakta profil. Identitas perayap jujur,
 * robots.txt dipatuhi, dan halaman dianggap siap saat teksnya tampil (bukan "networkidle2" yang di situs berat sering
 * tidak pernah selesai dan menjadi sebab timeout).
 */
import dns from "node:dns";
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import type { Page } from "puppeteer";
import type { PageImage } from "./venue-photos";

export const PROFILE_CRAWLER_UA = "SanghyangNewsCrawler/1.0 (profil pesaing untuk riset pasar internal; sumber dicantumkan)";
const UA_TOKEN = "sanghyangnewscrawler";
const GOTO_TIMEOUT_MS = 45_000;
const TEXT_TIMEOUT_MS = 20_000;
const ROBOTS_TIMEOUT_MS = 15_000;
const CONNECT_ATTEMPT_MS = 2_000;
const TRANSIENT_NETWORK_RETRIES = 2;
/** Teks sependek ini biasanya masih kerangka halaman; ditunggu sampai isinya tampil. */
const MIN_TEXT_CHARS = 400;
const MAX_TEXT_CHARS = 12_000;
const IMAGES_TIMEOUT_MS = 20_000;
/** Gambar sekecil ini biasanya ikon, logo, atau gambar mini, bukan foto tempat. */
const MIN_PHOTO_WIDTH = 400;
const MIN_PHOTO_HEIGHT = 250;

/** Halaman yang biasanya memuat fakta profil: kamar, fasilitas, ruang rapat, restoran, spa, atau tentang kami. */
export const PROFILE_LINK = /room|kamar|accommodation|akomodasi|suite|villa|facilit|fasilitas|meeting|mice|event|wedding|ballroom|dining|restaurant|restoran|spa|about|tentang|overview/i;
/** Halaman restoran, bar, dan spa hotel; dipakai mode --fokus outlet untuk mencari outlet pesaing di dalam hotel. */
export const OUTLET_LINK = /dining|restaurant|restoran|resto\b|kuliner|culinary|food|eat|bar\b|lounge|beach-club|f-b|f&b|spa\b|wellness|massage|pijat/i;

/** Situs yang layak dibaca sebagai sumber resmi; Instagram, Linktree, dan Google Maps bukan situs tempat itu. */
export const isProfileSource = (url: string | null | undefined): url is string =>
  Boolean(url) && URL.canParse(url as string) && !/instagram\.com|linktr\.ee|google\.[a-z.]+\/maps|maps\.google|google\.com\/maps/i.test(url as string);

interface RobotsRules {
  disallow: string[];
  allow: string[];
}

const robotsCache = new Map<string, RobotsRules>();

/** Aturan robots.txt untuk perayap kita (grup khusus bila ada, selain itu grup "*"). 404 berarti tidak ada larangan. */
export function parseRobots(text: string): RobotsRules {
  const groups: { agents: string[]; rules: RobotsRules }[] = [];
  let current: { agents: string[]; rules: RobotsRules } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: { disallow: [], allow: [] } };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === "disallow" && value) current.rules.disallow.push(value);
    if (field === "allow" && value) current.rules.allow.push(value);
  }
  const own = groups.find((g) => g.agents.some((a) => a !== "*" && UA_TOKEN.includes(a)));
  return (own ?? groups.find((g) => g.agents.includes("*")))?.rules ?? { disallow: [], allow: [] };
}

/**
 * Cocokkan path dengan satu aturan robots.txt (`*` = apa saja, `$` di akhir = path harus berakhir di situ) tanpa
 * membangun regex dari teks situs luar, supaya aturan yang aneh tidak bisa memicu backtracking berlebihan.
 */
export function robotsRuleMatches(rule: string, path: string): boolean {
  const anchored = rule.endsWith("$");
  const parts = (anchored ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (anchored && i === parts.length - 1) return path.endsWith(part) && path.length - part.length >= pos;
    const found = path.indexOf(part, pos);
    if (found < 0) return false;
    pos = found + part.length;
  }
  return anchored ? pos === path.length : true;
}

export function robotsAllows(rules: RobotsRules, path: string): boolean {
  const longest = (list: string[]) => Math.max(-1, ...list.filter((r) => robotsRuleMatches(r, path)).map((r) => r.length));
  const allow = longest(rules.allow);
  const disallow = longest(rules.disallow);
  return disallow < 0 || allow >= disallow;
}

/**
 * Aturan menurut status jawaban robots.txt (RFC 9309 bagian 2.3.1): 2xx dibaca isinya, 4xx berarti tidak ada larangan,
 * dan 5xx atau status lain berarti larangan penuh, karena server yang bermasalah tidak boleh dibaca sebagai izin.
 */
export function robotsRulesForStatus(status: number, text: string): RobotsRules {
  if (status >= 200 && status < 300) return parseRobots(text);
  if (status >= 400 && status < 500) return { disallow: [], allow: [] };
  return { disallow: ["/"], allow: [] };
}

const NON_TRANSIENT_ERROR_CODE_RE =
  /^(?:ENOTFOUND|ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|ERR_INVALID_URL)$/i;
const TRANSIENT_ERROR_CODE_RE =
  /^(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|ECONNREFUSED|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/i;
const TRANSIENT_ERROR_MSG_RE =
  /fetch failed|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|UND_ERR_CONNECT_TIMEOUT|TimeoutError|timed out/i;

let networkDefaultsApplied = false;

/**
 * Mengutamakan IPv4 dan memberi batas perpindahan keluarga alamat >= 2 detik agar host yang mengembalikan
 * alamat IPv6 DNS64 tidak langsung gagal dengan UND_ERR_CONNECT_TIMEOUT.
 */
export function ensureCrawlerNetworkDefaults(): void {
  if (networkDefaultsApplied) return;
  networkDefaultsApplied = true;
  dns.setDefaultResultOrder?.("ipv4first");
  if (typeof setDefaultAutoSelectFamilyAttemptTimeout === "function") {
    const current =
      typeof getDefaultAutoSelectFamilyAttemptTimeout === "function"
        ? getDefaultAutoSelectFamilyAttemptTimeout()
        : 0;
    if (current < CONNECT_ATTEMPT_MS) setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_MS);
  }
}

function hasNonTransientErrorCode(error: unknown, depth = 0): boolean {
  if (depth > 4 || !error || typeof error !== "object") return false;
  const err = error as { code?: unknown; cause?: unknown };
  if (typeof err.code === "string" && NON_TRANSIENT_ERROR_CODE_RE.test(err.code)) return true;
  return err.cause && err.cause !== error ? hasNonTransientErrorCode(err.cause, depth + 1) : false;
}

export function isTransientNetworkError(error: unknown): boolean {
  if (hasNonTransientErrorCode(error)) return false;
  if (!error || typeof error !== "object") {
    return typeof error === "string" && TRANSIENT_ERROR_MSG_RE.test(error);
  }
  const err = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
  if (typeof err.code === "string" && TRANSIENT_ERROR_CODE_RE.test(err.code)) return true;
  if (typeof err.name === "string" && err.name === "TimeoutError") return true;
  if (typeof err.message === "string" && TRANSIENT_ERROR_MSG_RE.test(err.message)) return true;
  if (err.cause && err.cause !== error) return isTransientNetworkError(err.cause);
  return false;
}

/** Menjalankan `fetch` dengan batas waktu `AbortSignal.timeout` dan ulang terbatas untuk galat jaringan transien. */
export async function fetchWithTransientRetry(
  url: string,
  init: RequestInit = {},
  options: { timeoutMs?: number; retries?: number; fetchImpl?: typeof fetch } = {},
): Promise<Response> {
  ensureCrawlerNetworkDefaults();
  const timeoutMs = options.timeoutMs ?? ROBOTS_TIMEOUT_MS;
  const maxRetries = Math.max(0, options.retries ?? TRANSIENT_NETWORK_RETRIES);
  const fetchFn = options.fetchImpl ?? fetch;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fetchFn(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !isTransientNetworkError(error)) {
        throw error;
      }
    }
  }
  throw lastError;
}

const ROBOTS_MAX_REDIRECTS = 5;

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** true bila robots.txt situs mengizinkan URL ini. Galat jaringan saat membaca robots.txt dilempar (tidak dianggap izin). */
export async function isCrawlAllowed(
  url: string,
  options?: { fetchImpl?: typeof fetch; bypassCache?: boolean },
): Promise<boolean> {
  const { origin, pathname, search } = new URL(url);
  let rules = options?.bypassCache ? undefined : robotsCache.get(origin);
  if (!rules) {
    let currentUrl = `${origin}/robots.txt`;
    let resolvedRules: RobotsRules | null = null;
    for (let hop = 0; hop <= ROBOTS_MAX_REDIRECTS; hop++) {
      const res = await fetchWithTransientRetry(
        currentUrl,
        { headers: { "User-Agent": PROFILE_CRAWLER_UA }, redirect: "manual" },
        { timeoutMs: ROBOTS_TIMEOUT_MS, retries: TRANSIENT_NETWORK_RETRIES, fetchImpl: options?.fetchImpl },
      );

      if (isRedirectStatus(res.status)) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!location || !URL.canParse(location, currentUrl)) {
          resolvedRules = { disallow: [], allow: [] };
          break;
        }
        const current = new URL(currentUrl);
        const target = new URL(location, current);
        if (/\/robots\.txt$/i.test(target.pathname)) {
          currentUrl = target.toString();
          continue;
        }
        if (target.origin !== current.origin) {
          // Subdomain lama (mis. anyer.astonhotelsinternational.com/robots.txt) sering mengalihkan semua path ke halaman
          // HTML besar di host utama; baca /robots.txt host tujuan agar aturan tetap dipatuhi tanpa mengunduh HTML 778 KB.
          currentUrl = `${target.origin}/robots.txt`;
          continue;
        }
        // Pengalihan same-origin dari /robots.txt ke halaman non-robots (mis. "/" atau "/404") berarti tidak ada berkas robots.txt.
        resolvedRules = { disallow: [], allow: [] };
        break;
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (res.ok && /\bhtml\b/i.test(contentType)) {
        // Situs yang menjawab /robots.txt dengan beranda HTML penuh tidak memiliki berkas robots.txt.
        // Batalkan stream agar soket langsung bebas dan tidak terkena timeout saat mengunduh halaman penuh.
        await res.body?.cancel().catch(() => undefined);
        resolvedRules = { disallow: [], allow: [] };
        break;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        resolvedRules = robotsRulesForStatus(res.status, "");
        break;
      }
      resolvedRules = robotsRulesForStatus(res.status, await res.text());
      break;
    }
    // RFC 9309 §2.3.1.2: pengalihan melampaui batas hop (loop) diperlakukan fail-closed.
    rules = resolvedRules ?? { disallow: ["/"], allow: [] };
    if (!options?.bypassCache) robotsCache.set(origin, rules);
  }
  return robotsAllows(rules, `${pathname}${search}`);
}

/** Buka halaman lalu tunggu teksnya tampil; kembalikan teks berspasi rapat dan tautan dalam situs yang sama. */
/**
 * `keepLines` mempertahankan baris baru (daftar isi paket di halaman penawaran tetap per butir), dan `maxChars` menaikkan
 * batas teks untuk halaman yang memuat banyak penawaran berurutan.
 */
export async function readOfficialPage(
  page: Page,
  url: string,
  options: { maxChars?: number; keepLines?: boolean } = {},
): Promise<{ url: string; text: string; links: { href: string; text: string }[] }> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: GOTO_TIMEOUT_MS });
  await page
    .waitForFunction((min: number) => document.body !== null && document.body.innerText.length > min, { timeout: TEXT_TIMEOUT_MS }, MIN_TEXT_CHARS)
    // ZERO-FALLBACK: halaman yang memang pendek tetap dibaca; fakta yang tidak tertulis tidak akan lolos verifikasi kutipan.
    .catch(() => undefined);
  const finalUrl = page.url();
  const raw = await page.evaluate(() => (document.body ? document.body.innerText : ""));
  const squeezed = options.keepLines ? raw.replace(/[^\S\n]+/g, " ").replace(/ ?\n\s*/g, "\n") : raw.replace(/\s+/g, " ");
  const text = squeezed.trim().slice(0, options.maxChars ?? MAX_TEXT_CHARS);
  const host = new URL(finalUrl).hostname;
  const links = (await page.$$eval("a[href]", (as) => as.map((a) => ({ href: (a as HTMLAnchorElement).href, text: (a as HTMLElement).innerText || "" }))))
    .filter((l) => URL.canParse(l.href) && new URL(l.href).hostname === host && !/\.(pdf|jpe?g|png|webp|zip)$/i.test(l.href))
    .map((l) => ({ href: l.href.split("#")[0], text: l.text.replace(/\s+/g, " ").trim() }));
  return { url: finalUrl, text, links };
}

/**
 * Foto besar di halaman yang sudah dibuka readOfficialPage, beserta alt dan teks bagian pembungkusnya, ditambah og:image.
 * Halaman digulir per layar supaya gambar lazy ikut dimuat, lalu ditunggu sampai semua gambar selesai dimuat.
 */
export async function collectPageImages(page: Page): Promise<PageImage[]> {
  // Fungsi di dalam page.evaluate tidak boleh diberi nama: tsx membungkusnya dengan helper __name yang tidak ada di peramban.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += window.innerHeight) {
      window.scrollTo(0, y);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
  });
  await page
    .waitForFunction(() => Array.from(document.images).every((img) => img.complete), { timeout: IMAGES_TIMEOUT_MS })
    // ZERO-FALLBACK: satu gambar yang macet tidak menahan foto lain; gambar yang belum dimuat lebarnya 0 dan tersaring di bawah.
    .catch(() => undefined);
  const pageUrl = page.url();
  const found = await page.evaluate(
    (minWidth: number, minHeight: number) => {
      const og = Array.from(document.querySelectorAll('meta[property="og:image"]')).map((m) => ({
        url: (m as HTMLMetaElement).content,
        alt: "",
        context: document.title,
        og: true,
      }));
      const photos = Array.from(document.images)
        .filter((img) => img.naturalWidth >= minWidth && img.naturalHeight >= minHeight)
        .map((img) => {
          // Teks bagian terdekat yang membungkus foto, biasanya diawali judul bagiannya.
          let context = "";
          for (let node = img.parentElement, depth = 0; node && depth < 6 && !context; depth++, node = node.parentElement) {
            const text = (node.innerText || "").replace(/\s+/g, " ").trim();
            if (text.length >= 20) context = text.slice(0, 200);
          }
          return { url: img.currentSrc || img.src, alt: img.alt || "", context, og: false };
        });
      return [...og, ...photos];
    },
    MIN_PHOTO_WIDTH,
    MIN_PHOTO_HEIGHT,
  );
  return found
    .filter((i) => URL.canParse(i.url) && new URL(i.url).protocol === "https:" && !/logo|icon|avatar|sprite|badge|flag/i.test(i.url))
    .map((i) => ({ ...i, pageUrl }));
}
