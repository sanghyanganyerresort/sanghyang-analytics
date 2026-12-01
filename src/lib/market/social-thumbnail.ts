import "server-only";
import { isSyntheticTestSocialUrl } from "@/lib/market/social-feed";

const MAX_URL_LENGTH = 4096;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const MAX_CACHE_ITEM_BYTES = 1_500_000;
const MAX_CACHE_ENTRIES = 120;
const MAX_CACHE_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 2;
const FETCH_TIMEOUT_MS = 8_000;
const EXPIRY_SAFETY_BUFFER_MS = 60_000;
const SUCCESS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 5 * 60 * 1000;

const PUBLIC_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Daftar domain CDN resmi untuk thumbnail Instagram, Facebook, dan TikTok.
 * Memblokir SSRF ke host internal, metadata cloud, atau domain pihak ketiga lain.
 */
const ALLOWED_IMAGE_DOMAIN_SUFFIXES = [
  "fbcdn.net",
  "cdninstagram.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "tiktokv.com",
  "ibytedtos.com",
] as const;

const INSTAGRAM_PUBLIC_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);
const TIKTOK_PUBLIC_HOSTS = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]);
const SHORTCODE_RE = /\/(?:p|reels?)\/([A-Za-z0-9_-]{8,16})\/?$/;
const TIKTOK_POST_PATH_RE = /^\/@([A-Za-z0-9._-]+)\/(video|photo)\/(\d+)\/?$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LOGIN_OR_CHALLENGE_PATH_RE = /\/(?:accounts\/login|challenge|login|checkpoint)\b/i;
const TIKTOK_CHALLENGE_HTML_RE = /(?:verify-bar|captcha_verify|ttwid-challenge|verifycenter|SlardarWAF|slardar_us_waf)/i;

export type SocialThumbnailMime = "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";

export type SocialThumbnailSource =
  | "stored"
  | "instagram_public_media"
  | "tiktok_oembed"
  | "tiktok_public_meta";

export type SocialThumbnailFailureReason = "login_required" | "unavailable";

export interface SocialThumbnailPostInput {
  id: string;
  platform: "instagram" | "tiktok";
  postUrl: string;
  imageUrl: string | null;
}

export type SocialThumbnailResolution =
  | {
      ok: true;
      bytes: Uint8Array;
      contentType: SocialThumbnailMime;
      source: SocialThumbnailSource;
    }
  | {
      ok: false;
      reason: SocialThumbnailFailureReason;
    };

interface CacheEntry {
  expiresAt: number;
  bytes: number;
  result: SocialThumbnailResolution;
}

const thumbnailCache = new Map<string, CacheEntry>();
let cachedBytesTotal = 0;

function evictCacheEntry(key: string): void {
  const existing = thumbnailCache.get(key);
  if (!existing) return;
  cachedBytesTotal = Math.max(0, cachedBytesTotal - existing.bytes);
  thumbnailCache.delete(key);
}

function getCachedThumbnail(key: string, nowMs: number): SocialThumbnailResolution | null {
  const entry = thumbnailCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    evictCacheEntry(key);
    return null;
  }
  // Segarkan urutan LRU agar entri yang sering diakses tetap bertahan.
  thumbnailCache.delete(key);
  thumbnailCache.set(key, entry);
  return entry.result;
}

function setCachedThumbnail(key: string, result: SocialThumbnailResolution, nowMs: number): void {
  const byteSize = result.ok ? result.bytes.byteLength : 0;
  if (byteSize > MAX_CACHE_ITEM_BYTES) return;
  evictCacheEntry(key);
  while (
    thumbnailCache.size >= MAX_CACHE_ENTRIES ||
    (byteSize > 0 && cachedBytesTotal + byteSize > MAX_CACHE_TOTAL_BYTES)
  ) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (!oldestKey) break;
    evictCacheEntry(oldestKey);
  }
  const ttlMs = result.ok ? SUCCESS_CACHE_TTL_MS : FAILURE_CACHE_TTL_MS;
  thumbnailCache.set(key, {
    expiresAt: nowMs + ttlMs,
    bytes: byteSize,
    result,
  });
  cachedBytesTotal += byteSize;
}

export function clearSocialThumbnailCache(): void {
  thumbnailCache.clear();
  cachedBytesTotal = 0;
}

/**
 * Memastikan hostname benar-benar milik domain/subdomain CDN Instagram, Facebook, atau TikTok.
 * Menolak IPv4/IPv6 literal, localhost, suffix palsu, dan karakter kendali.
 */
export function isAllowedSocialImageHost(hostname: string): boolean {
  if (typeof hostname !== "string") return false;
  const host = hostname.trim().toLowerCase();
  if (!host || host.length > 253) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.includes(":") || host.startsWith("[") || IPV4_LITERAL_RE.test(host)) return false;
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  return ALLOWED_IMAGE_DOMAIN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** Memvalidasi URL gambar CDN: wajib HTTPS, port default 443, tanpa kredensial, dan host di allowlist. */
export function validateSocialImageUrl(raw: string | null | undefined): URL | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (!isAllowedSocialImageHost(parsed.hostname)) return null;
  return parsed;
}

/**
 * Mendeteksi tanda tangan waktu kadaluarsa pada URL CDN:
 * - Instagram/Facebook: parameter query `oe` (Unix epoch heksadesimal dalam detik).
 * - TikTok: parameter query `x-expires` (Unix epoch desimal dalam detik).
 */
export function isSignedSocialCdnUrlExpired(raw: string | null | undefined, nowMs = Date.now()): boolean {
  const parsed = validateSocialImageUrl(raw);
  if (!parsed) return true;

  const oe = parsed.searchParams.get("oe");
  if (oe && /^[0-9a-f]{6,12}$/i.test(oe)) {
    const expirySec = Number.parseInt(oe, 16);
    if (Number.isFinite(expirySec)) {
      return expirySec * 1000 <= nowMs + EXPIRY_SAFETY_BUFFER_MS;
    }
  }

  const xExpires = parsed.searchParams.get("x-expires");
  if (xExpires && /^\d{9,12}$/.test(xExpires)) {
    const expirySec = Number.parseInt(xExpires, 10);
    if (Number.isFinite(expirySec)) {
      return expirySec * 1000 <= nowMs + EXPIRY_SAFETY_BUFFER_MS;
    }
  }

  return false;
}

/** Mengekstrak shortcode 8-16 karakter dari URL postingan/reel Instagram publik yang sah. */
export function extractInstagramShortcode(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || isSyntheticTestSocialUrl(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) return null;
  if (!INSTAGRAM_PUBLIC_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const match = parsed.pathname.match(SHORTCODE_RE);
  return match ? match[1] : null;
}

/** Menormalisasi URL postingan video/foto TikTok publik ke bentuk kanonis tanpa parameter pelacak. */
export function normalizeTikTokPostUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || isSyntheticTestSocialUrl(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) return null;
  if (!TIKTOK_PUBLIC_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const match = parsed.pathname.match(TIKTOK_POST_PATH_RE);
  if (!match) return null;
  const [, handle, kind, id] = match;
  return `https://www.tiktok.com/@${handle}/${kind}/${id}`;
}

/** Memverifikasi jenis gambar berdasarkan magic bytes biner; menolak HTML, teks, dan SVG. */
export function detectImageMimeFromBytes(bytes: Uint8Array): SocialThumbnailMime | null {
  if (bytes.byteLength < 6) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  // GIF: GIF87a atau GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  // AVIF: ....ftypavif atau ....ftypavis
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return "image/avif";
  }

  return null;
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declaredLen = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return null;
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchValidatedCdnImage(
  initialUrl: URL,
  fetchImpl: typeof fetch,
): Promise<{ bytes: Uint8Array; contentType: SocialThumbnailMime } | null> {
  let current = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": PUBLIC_USER_AGENT,
          Accept: "image/avif,image/webp,image/jpeg,image/png,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === MAX_REDIRECT_HOPS) return null;
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch {
        return null;
      }
      const validatedNext = validateSocialImageUrl(nextUrl.toString());
      if (!validatedNext) return null;
      current = validatedNext;
      continue;
    }

    if (!res.ok) return null;
    const bytes = await readBoundedBytes(res, MAX_THUMBNAIL_BYTES);
    if (!bytes) return null;
    const contentType = detectImageMimeFromBytes(bytes);
    if (!contentType) return null;
    return { bytes, contentType };
  }

  return null;
}

function decodeEmbeddedJsonUrl(raw: string): string {
  return raw
    .replace(/\\u002F/gi, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .trim();
}

function extractTikTokCoverUrlsFromHtml(html: string): URL[] {
  const candidates: string[] = [];
  const jsonRe = /"(?:originCover|cover|dynamicCover)"\s*:\s*"(https?:(?:\\u002F|\\\/|\/)[^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = jsonRe.exec(html)) !== null && candidates.length < 6) {
    candidates.push(decodeEmbeddedJsonUrl(m[1]));
  }

  const ogMatch =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  if (ogMatch?.[1]) {
    candidates.push(decodeEmbeddedJsonUrl(ogMatch[1]));
  }

  const unique: URL[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const valid = validateSocialImageUrl(raw);
    if (!valid) continue;
    const href = valid.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    unique.push(valid);
  }
  return unique;
}

async function resolveInstagramPublicThumbnail(
  postUrl: string,
  fetchImpl: typeof fetch,
): Promise<SocialThumbnailResolution> {
  const shortcode = extractInstagramShortcode(postUrl);
  if (!shortcode) return { ok: false, reason: "unavailable" };

  const endpoint = `https://www.instagram.com/p/${shortcode}/media/?size=m`;
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": PUBLIC_USER_AGENT,
        Accept: "image/avif,image/webp,image/jpeg,image/png,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) return { ok: false, reason: "unavailable" };
    if (LOGIN_OR_CHALLENGE_PATH_RE.test(location)) {
      return { ok: false, reason: "login_required" };
    }
    const cdnUrl = validateSocialImageUrl(location);
    if (!cdnUrl) {
      return { ok: false, reason: "unavailable" };
    }
    const image = await fetchValidatedCdnImage(cdnUrl, fetchImpl);
    if (!image) return { ok: false, reason: "unavailable" };
    return {
      ok: true,
      bytes: image.bytes,
      contentType: image.contentType,
      source: "instagram_public_media",
    };
  }

  if (res.ok) {
    const bytes = await readBoundedBytes(res, MAX_THUMBNAIL_BYTES);
    const contentType = bytes ? detectImageMimeFromBytes(bytes) : null;
    if (bytes && contentType) {
      return {
        ok: true,
        bytes,
        contentType,
        source: "instagram_public_media",
      };
    }
    return { ok: false, reason: "unavailable" };
  }

  if (res.status === 401 || res.status === 403) {
    return { ok: false, reason: "login_required" };
  }

  return { ok: false, reason: "unavailable" };
}

async function resolveTikTokPublicThumbnail(
  postUrl: string,
  fetchImpl: typeof fetch,
): Promise<SocialThumbnailResolution> {
  const canonicalUrl = normalizeTikTokPostUrl(postUrl);
  if (!canonicalUrl) return { ok: false, reason: "unavailable" };

  // 1. Coba endpoint oEmbed resmi TikTok terlebih dahulu.
  try {
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(canonicalUrl)}`;
    const oembedRes = await fetchImpl(oembedUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": PUBLIC_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (oembedRes.ok) {
      const json = (await oembedRes.json().catch(() => null)) as { thumbnail_url?: unknown } | null;
      const thumbUrl = typeof json?.thumbnail_url === "string" ? validateSocialImageUrl(json.thumbnail_url) : null;
      if (thumbUrl) {
        const image = await fetchValidatedCdnImage(thumbUrl, fetchImpl);
        if (image) {
          return {
            ok: true,
            bytes: image.bytes,
            contentType: image.contentType,
            source: "tiktok_oembed",
          };
        }
      }
    }
  } catch {
    // Lanjut membaca metadata cover dari halaman publik video TikTok di bawah.
  }

  // 2. Baca metadata cover publik pada halaman video TikTok (tanpa login atau bypass CAPTCHA).
  let pageRes: Response;
  try {
    pageRes = await fetchImpl(canonicalUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": PUBLIC_USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  if (pageRes.status >= 300 && pageRes.status < 400) {
    const loc = pageRes.headers.get("location") ?? "";
    if (LOGIN_OR_CHALLENGE_PATH_RE.test(loc)) {
      return { ok: false, reason: "login_required" };
    }
    return { ok: false, reason: "unavailable" };
  }

  if (!pageRes.ok) {
    return { ok: false, reason: pageRes.status === 401 || pageRes.status === 403 ? "login_required" : "unavailable" };
  }

  const html = await pageRes.text().catch(() => "");
  const coverUrls = extractTikTokCoverUrlsFromHtml(html);
  if (coverUrls.length === 0) {
    if (TIKTOK_CHALLENGE_HTML_RE.test(html)) {
      return { ok: false, reason: "login_required" };
    }
    return { ok: false, reason: "unavailable" };
  }

  for (const coverUrl of coverUrls) {
    const image = await fetchValidatedCdnImage(coverUrl, fetchImpl);
    if (image) {
      return {
        ok: true,
        bytes: image.bytes,
        contentType: image.contentType,
        source: "tiktok_public_meta",
      };
    }
  }

  return { ok: false, reason: "unavailable" };
}

/**
 * Mengambil thumbnail postingan sosmed secara aman (zero SSRF, zero mock, tanpa menembus login/CAPTCHA):
 * 1. Melayani langsung dari cache memori terbatas bila masih segar.
 * 2. Memakai `imageUrl` tersimpan di DB bila host CDN sah dan tanda tangannya belum kadaluarsa.
 * 3. Menyegarkan secara publik dari Instagram `/p/<shortcode>/media/?size=m` atau TikTok oEmbed/cover publik.
 */
export async function resolveSocialThumbnail(
  record: SocialThumbnailPostInput,
  opts?: { fetchImpl?: typeof fetch; nowMs?: () => number },
): Promise<SocialThumbnailResolution> {
  const nowMs = opts?.nowMs ? opts.nowMs() : Date.now();
  const fetchImpl = opts?.fetchImpl ?? fetch;

  const cached = getCachedThumbnail(record.id, nowMs);
  if (cached) return cached;

  const storedUrl = validateSocialImageUrl(record.imageUrl);
  if (storedUrl && !isSignedSocialCdnUrlExpired(record.imageUrl, nowMs)) {
    const storedImage = await fetchValidatedCdnImage(storedUrl, fetchImpl);
    if (storedImage) {
      const resolved: SocialThumbnailResolution = {
        ok: true,
        bytes: storedImage.bytes,
        contentType: storedImage.contentType,
        source: "stored",
      };
      setCachedThumbnail(record.id, resolved, nowMs);
      return resolved;
    }
  }

  const refreshed =
    record.platform === "tiktok"
      ? await resolveTikTokPublicThumbnail(record.postUrl, fetchImpl)
      : await resolveInstagramPublicThumbnail(record.postUrl, fetchImpl);

  setCachedThumbnail(record.id, refreshed, nowMs);
  return refreshed;
}
