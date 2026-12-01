import { emailToUsername } from "@/lib/auth/username";

/**
 * Daftar bawaan username yang berhak membuka fitur Marketing tingkat lanjut
 * (Kompetitor, Berita, Iklan Google/TikTok, Strategy) dan Forecast di Dasbor utama.
 * Dapat dikonfigurasi lewat env `FULL_ACCESS_USERNAMES` (dipisah koma) bila diperlukan.
 */
const DEFAULT_FULL_ACCESS_USERNAMES = ["farras"] as const;

export type RestrictedMarketingTabKey =
  | "insight:kompetitor"
  | "insight:berita"
  | "iklan"
  | "strategy";

export const RESTRICTED_MARKETING_TAB_KEYS: ReadonlySet<string> = new Set<RestrictedMarketingTabKey>([
  "insight:kompetitor",
  "insight:berita",
  "iklan",
  "strategy",
]);

export const RESTRICTED_INSIGHT_VIEWS: ReadonlySet<string> = new Set([
  "kompetitor",
  "berita",
  "langkah",
]);

export const RESTRICTED_MARKETING_SECTIONS: ReadonlySet<string> = new Set([
  "iklan",
  "google",
  "tiktok",
  "meta",
  "strategy",
]);

const RESTRICTED_QUERY_TABS: ReadonlySet<string> = new Set([
  "kompetitor",
  "berita",
  "iklan",
  "strategy",
  "langkah",
  "google",
  "tiktok",
  "meta",
]);

export interface UserCapabilities {
  /** Username ternormalisasi (string kosong bila tidak dikenali). */
  username: string;
  /** Akses ke tab Kompetitor, Berita, Iklan (Google/TikTok Ads), dan Strategy di /marketing. */
  canAccessRestrictedMarketing: boolean;
  /** Akses ke fitur Prediksi/Forecast di Dasbor Sanghyang Analytics (/). */
  canViewForecast: boolean;
}

function readFullAccessUsernames(env?: Record<string, string | undefined>): Set<string> {
  const raw = env?.FULL_ACCESS_USERNAMES?.trim();
  if (!raw) return new Set(DEFAULT_FULL_ACCESS_USERNAMES);
  const parsed = raw
    .split(",")
    .map((entry) => normalizeCapabilityUsername(entry))
    .filter(Boolean);
  return parsed.length > 0 ? new Set(parsed) : new Set(DEFAULT_FULL_ACCESS_USERNAMES);
}

/**
 * Menormalisasi username atau email akun aplikasi (delegasi ke `emailToUsername` tanpa duplikasi domain).
 * Alamat email eksternal yang tidak terdaftar (mis. `farras@gmail.com`) tetap dipertahankan sebagai
 * string email penuh sehingga tidak pernah dianggap sama dengan username aplikasi `farras`.
 */
export function normalizeCapabilityUsername(identifier: string | null | undefined): string {
  if (!identifier) return "";
  const trimmed = identifier.trim();
  if (!trimmed) return "";
  return emailToUsername(trimmed);
}

/**
 * Menghitung matriks kapabilitas pengguna secara fail-closed:
 * sesi kosong atau username di luar daftar berizin selalu mendapat akses terbatas (`false`).
 */
export function getUserCapabilities(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): UserCapabilities {
  const username = normalizeCapabilityUsername(identifier);
  if (!username) {
    return {
      username: "",
      canAccessRestrictedMarketing: false,
      canViewForecast: false,
    };
  }
  const fullAccess = readFullAccessUsernames(env).has(username);
  return {
    username,
    canAccessRestrictedMarketing: fullAccess,
    canViewForecast: fullAccess,
  };
}

export function canAccessRestrictedMarketing(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canAccessRestrictedMarketing;
}

export function canViewForecast(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canViewForecast;
}

export function isRestrictedMarketingTabKey(tabKey: string): boolean {
  return RESTRICTED_MARKETING_TAB_KEYS.has(tabKey);
}

function firstQueryValue(v: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(v) ? v[0] : v;
  return raw?.trim().toLowerCase() || undefined;
}

/**
 * Mengembalikan true jika parameter query URL `/marketing` mengarah ke salah satu
 * bagian/tab terbatas (`Kompetitor`, `Berita`, `Iklan`, `Strategy`, termasuk tautan lama).
 */
export function isRestrictedMarketingQuery(
  query: Record<string, string | string[] | undefined>,
): boolean {
  const bagian = firstQueryValue(query.bagian);
  const lihat = firstQueryValue(query.lihat);
  const tab = firstQueryValue(query.tab);

  if (bagian && RESTRICTED_MARKETING_SECTIONS.has(bagian)) {
    return true;
  }

  if ((!bagian || bagian === "insight-pasar") && lihat && RESTRICTED_INSIGHT_VIEWS.has(lihat)) {
    return true;
  }

  if (tab && RESTRICTED_QUERY_TABS.has(tab)) {
    // Sub-tab "kompetitor" di dalam Media Sosial adalah perbandingan sosmed yang terbuka di tab Media Sosial.
    if (bagian === "media-sosial" && tab === "kompetitor") {
      return false;
    }
    return true;
  }

  return false;
}
