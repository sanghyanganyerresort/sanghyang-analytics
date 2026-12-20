/**
 * Umpan postingan tab Marketing > Media Sosial: postingan Graph API Meta digabung dengan postingan tersimpan
 * (sinkron Ekstensi Chrome dan arsip baca resmi). Catatan tim manual dan tautan uji sintetis ditolak agar
 * halaman hanya menampilkan postingan resmi yang sah. Satu postingan Instagram = satu kartu, dikenali dari
 * shortcode-nya karena tautan yang sama bisa berbentuk /p/KODE/, /reel/KODE/, atau /akun/p/KODE/.
 */
import type { InstagramMediaItem } from "@/lib/marketing/meta-instagram";
import { wibDay } from "./date-range";
import { instagramShortcodeFromUrl } from "./instagram-url";
import {
  evaluateSocialPromoPost,
  outletForInstagramAccount,
  type SocialPostMetrics,
  type SocialPromoPostInput,
  type SocialPromoPostRecord,
} from "./marketing-sosmed";

/** Asal data satu kartu: Graph API Meta, sinkron ekstensi, atau arsip baca resmi. */
export type SocialSource = "meta" | "extension" | "archive";

export interface SocialFeedPost extends SocialPromoPostRecord {
  collabAccounts?: string[];
  /** Meta selalu di depan bila ikut. */
  sources: SocialSource[];
  /** Foto atau thumbnail HTTPS; null bila tidak terbaca. */
  imageUrl: string | null;
  /** Waktu tayang lengkap dari Meta (ISO); null bila hanya tanggal tayangnya yang diketahui. */
  publishedAt: string | null;
  /** ID media numerik Graph API Meta bila postingan berasal dari/terhubung ke Meta (untuk insights & komentar). */
  metaMediaId?: string | null;
  /** Tipe produk media Meta (REELS, FEED, dll.) agar kueri Media Insights memakai metrik yang tepat. */
  mediaProductType?: string | null;
}

/** Status sambungan Meta yang dikirim ke halaman, tanpa kunci aksesnya. */
export interface MetaFeedStatus {
  keyInstalled: boolean;
  /** Akun Instagram di portofolio bisnis Meta (huruf kecil, tanpa @). */
  connected: string[];
  /** Akun tersambung yang postingannya gagal dibaca. */
  unreadable: string[];
  /** Alasan dari pemuat Meta dalam kalimat biasa; null bila semuanya terbaca. */
  problem: string | null;
  /** Banyaknya postingan terbaru yang dibaca dari tiap akun (0 bila paginasi penuh aktif). */
  perAccountLimit: number;
  /** True bila penarikan Meta sudah membuka batas 25 postingan via paginasi penuh. */
  paginatedAll?: boolean;
  /** True bila penarikan mencapai batas pengaman halaman atau sebagian terhenti. */
  truncated?: boolean;
}

const META_POST_TYPE: Record<InstagramMediaItem["media_type"], SocialPromoPostInput["postType"]> = {
  IMAGE: "feed",
  VIDEO: "reels",
  CAROUSEL_ALBUM: "carousel",
};

/** Alamat gambar hanya dipakai bila HTTPS; tautan lain (javascript:, http:) tidak pernah sampai ke <img>. */
export function httpsUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return new URL(raw.trim()).protocol === "https:" ? raw.trim() : null;
  } catch {
    // ZERO-FALLBACK: alamat gambar yang rusak berarti kartu tanpa foto, bukan galat halaman.
    return null;
  }
}

const countOrNull = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null);
const handleOf = (raw: string | undefined): string | null => {
  const clean = raw?.trim().replace(/^@/, "").toLowerCase();
  return clean ? clean : null;
};

/** Satu media Graph API Meta sebagai kartu; null bila waktu tayangnya tidak terbaca (tidak bisa masuk periode mana pun). */
export function metaToFeedPost(item: InstagramMediaItem): SocialFeedPost | null {
  const at = new Date(item.timestamp);
  if (Number.isNaN(at.getTime())) return null;
  const account = handleOf(item.outlet_username) ?? undefined;
  const caption = item.caption ?? "";
  const likes = countOrNull(item.like_count);
  const comments = countOrNull(item.comments_count);
  const metrics: SocialPostMetrics | null =
    likes === null && comments === null ? null : { views: null, likes, comments, shares: null, inquiriesWa: null };
  const input: SocialPromoPostInput = {
    outletKey: outletForInstagramAccount(account ?? "", caption),
    platform: "instagram",
    postType: META_POST_TYPE[item.media_type] ?? "feed",
    postedAt: wibDay(at),
    postUrl: item.permalink,
    caption,
    metrics,
    ...(account ? { account } : {}),
  };
  return {
    ...input,
    id: `meta:${item.id}`,
    createdAt: at.toISOString(),
    audit: evaluateSocialPromoPost(input),
    sources: ["meta"],
    // media_url sebuah Reels adalah berkas videonya; gambar pratinjaunya ada di thumbnail_url.
    imageUrl: httpsUrlOrNull(item.media_type === "VIDEO" ? item.thumbnail_url : (item.media_url ?? item.thumbnail_url)),
    publishedAt: at.toISOString(),
    metaMediaId: item.id,
    ...(item.media_product_type ? { mediaProductType: item.media_product_type } : {}),
  };
}

/**
 * Menolak tautan uji sintetis yang pernah bocor dari suite pengujian (mis. Batch1..., uji-tanpa-angka-..., test-d10-...)
 * atau shortcode Instagram/TikTok tidak sah, sambil tetap meloloskan shortcode asli seperti `BRXUji9jD8S`.
 */
const SYNTHETIC_SOCIAL_URL_RE =
  /(?:^|\/)(?:Batch[12]\d{6,}|uji-[a-z0-9-]+|test-d10-\d+|UjiDedupShift\d+|FtBatch\d+[A-Za-z0-9]*)(?:\/|$)/i;

export function isSyntheticTestSocialUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return true;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (SYNTHETIC_SOCIAL_URL_RE.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "example.com" || host.endsWith(".example.com")) {
      return true;
    }
    if (host.includes("instagram.com")) {
      const code = instagramShortcodeFromUrl(trimmed);
      // Shortcode Instagram produksi panjangnya 11 karakter (batas aman 8-16); slug uji bertimestamp >= 18 karakter.
      if (!code || code.length < 8 || code.length > 16) return true;
    }
    return false;
  } catch {
    // ZERO-FALLBACK: URL rusak tidak sah tampil sebagai kartu postingan.
    return true;
  }
}

const IG_RESERVED_OWNERS = new Set(["p", "reel", "reels", "tv", "stories", "explore", "accounts"]);

/** Handle pemilik URL Instagram (`/akun/p/KODE/`), atau null bila URL polos `/p/KODE/` atau non-Instagram. */
export function instagramUrlOwner(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (!u.hostname.toLowerCase().includes("instagram.com")) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 3) return null;
    const owner = parts[0].toLowerCase();
    if (IG_RESERVED_OWNERS.has(owner)) return null;
    if (!["p", "reel", "reels", "tv"].includes(parts[1].toLowerCase())) return null;
    return owner;
  } catch {
    return null;
  }
}

/**
 * Postingan tersimpan sebagai kartu. Hanya postingan berakun resmi hasil sinkron ekstensi dengan tautan sah yang lolos;
 * catatan tim manual (tanpa account) dan tautan uji sintetis dibuang sepenuhnya (null).
 */
export function storedFeedPost(
  post: SocialPromoPostRecord,
  extra: { imageUrl: unknown; collabAccounts?: string[] },
): SocialFeedPost | null {
  if (!post.account?.trim()) return null;
  if (isSyntheticTestSocialUrl(post.postUrl)) return null;
  return {
    ...post,
    ...(extra.collabAccounts && extra.collabAccounts.length > 0 ? { collabAccounts: extra.collabAccounts } : {}),
    sources: ["extension"],
    imageUrl: httpsUrlOrNull(extra.imageUrl),
    publishedAt: null,
  };
}

/** Postingan arsip baca 10 Nov (tanpa foto dan tanpa jam tayang). */
export function archiveFeedPost(post: SocialPromoPostRecord): SocialFeedPost {
  return { ...post, sources: ["archive"], imageUrl: null, publishedAt: null };
}

const feedKey = (p: Pick<SocialFeedPost, "platform" | "postUrl">): string => {
  const code = p.platform === "instagram" ? instagramShortcodeFromUrl(p.postUrl) : null;
  return code ? `ig:${code}` : `url:${p.postUrl}`;
};

const pick = (a: number | null | undefined, b: number | null | undefined): number | null => a ?? b ?? null;

function combine(meta: SocialFeedPost, stored: SocialFeedPost): SocialFeedPost {
  const m = meta.metrics;
  const s = stored.metrics;
  const metrics: SocialPostMetrics | null =
    m || s
      ? {
          views: pick(m?.views, s?.views),
          likes: pick(m?.likes, s?.likes),
          comments: pick(m?.comments, s?.comments),
          shares: pick(m?.shares, s?.shares),
          inquiriesWa: pick(m?.inquiriesWa, s?.inquiriesWa),
        }
      : null;
  // Outlet dan akun dari data tersimpan menang: di sana tercatat pilihan tim dan aturan kolaborasi ekstensi.
  const account = stored.account ?? meta.account;
  const collab = new Set(stored.collabAccounts ?? []);
  for (const h of [meta.account, ...(meta.collabAccounts ?? [])]) if (h && h !== account) collab.add(h);
  const input: SocialPromoPostInput = {
    outletKey: stored.outletKey,
    platform: "instagram",
    postType: meta.postType,
    postedAt: meta.postedAt,
    postUrl: meta.postUrl,
    caption: meta.caption.trim() ? meta.caption : stored.caption,
    metrics,
    ...(account ? { account } : {}),
  };
  return {
    ...stored,
    ...input,
    collabAccounts: collab.size > 0 ? [...collab].sort() : undefined,
    // Skor dihitung ulang karena angka gabungan (suka Meta, views ekstensi) mengubah tingkat interaksi.
    audit: evaluateSocialPromoPost(input),
    sources: ["meta", ...stored.sources.filter((src) => src !== "meta")],
    // URL CDN Meta baru ditandatangani; tautan simpanan ekstensi bisa sudah kedaluwarsa.
    imageUrl: meta.imageUrl ?? stored.imageUrl,
    publishedAt: meta.publishedAt,
    metaMediaId: meta.metaMediaId ?? stored.metaMediaId ?? null,
    ...(meta.mediaProductType ? { mediaProductType: meta.mediaProductType } : {}),
  };
}

export interface MergeSocialFeedsOptions {
  /** Daftar akun Instagram tersambung ke Meta (huruf kecil, tanpa @) untuk mendeteksi postingan yang sudah dihapus di IG. */
  connectedAccounts?: readonly string[];
  /** Akun yang gagal dibaca pada permintaan Meta saat ini (tidak dipakai untuk menyaring postingan terhapus). */
  unreadableAccounts?: readonly string[];
}

/**
 * Gabungan postingan Meta dan tersimpan, satu kartu per postingan. Suka dan komentar Meta diutamakan; views,
 * shares, dan metrik tambahan dari data tersimpan melengkapi. Postingan Instagram milik akun tersambung yang jatuh
 * di dalam jendela Meta terbaru namun sudah tidak ada di respons Meta dibuang otomatis karena sudah dihapus di Instagram.
 */
export function mergeSocialFeeds(
  metaPosts: readonly SocialFeedPost[],
  storedPosts: readonly SocialFeedPost[],
  options?: MergeSocialFeedsOptions,
): SocialFeedPost[] {
  // Postingan kolaborasi bisa terbaca dari dua akun di portofolio: simpan sekali, akun kedua menjadi kolaborator.
  const metaByKey = new Map<string, SocialFeedPost>();
  const metaWindowMinDayByAccount = new Map<string, { minDay: string; count: number }>();
  for (const post of metaPosts) {
    const key = feedKey(post);
    const prev = metaByKey.get(key);
    if (!prev) {
      metaByKey.set(key, post);
    } else if (post.account && post.account !== prev.account) {
      metaByKey.set(key, { ...prev, collabAccounts: [...new Set([...(prev.collabAccounts ?? []), post.account])].sort() });
    }
    const acc = handleOf(post.account);
    if (acc && /^\d{4}-\d{2}-\d{2}$/.test(post.postedAt)) {
      const win = metaWindowMinDayByAccount.get(acc);
      if (!win) {
        metaWindowMinDayByAccount.set(acc, { minDay: post.postedAt, count: 1 });
      } else {
        win.count += 1;
        if (post.postedAt < win.minDay) win.minDay = post.postedAt;
      }
    }
  }

  const unreadable = new Set((options?.unreadableAccounts ?? []).map((h) => h.replace(/^@/, "").toLowerCase()));
  const connected = new Set(
    (options?.connectedAccounts ?? [])
      .map((h) => h.replace(/^@/, "").toLowerCase())
      .filter((h) => h && !unreadable.has(h)),
  );

  const used = new Set<string>();
  const merged: SocialFeedPost[] = [];
  for (const stored of storedPosts) {
    if (!stored.account?.trim() || isSyntheticTestSocialUrl(stored.postUrl)) continue;
    const key = feedKey(stored);
    const meta = metaByKey.get(key);
    if (meta && !used.has(key)) {
      used.add(key);
      merged.push(combine(meta, stored));
      continue;
    }
    // Deteksi postingan Instagram yang sudah dihapus: pemilik URL adalah akun yang tersambung penuh ke Meta
    // (bukan kolaborasi akun luar seperti @temansekarya), tanggalnya strictly lebih baru dari batas bawah jendela Meta,
    // tetapi tidak ada di respons Graph API Meta.
    if (stored.platform === "instagram" && connected.size > 0) {
      const urlOwner = instagramUrlOwner(stored.postUrl);
      if (urlOwner && connected.has(urlOwner)) {
        const win = metaWindowMinDayByAccount.get(urlOwner);
        if (win && win.count >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(stored.postedAt) && stored.postedAt > win.minDay) {
          continue;
        }
      }
    }
    merged.push(stored);
  }
  const metaOnly = [...metaByKey.entries()].filter(([key]) => !used.has(key)).map(([, post]) => post);
  return [...merged, ...metaOnly];
}
