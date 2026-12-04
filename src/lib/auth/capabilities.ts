import { emailToUsername } from "@/lib/auth/username";

/**
 * Daftar bawaan username dengan akses penuh lintas fitur, termasuk Prediksi/Forecast di Dasbor utama (`/`).
 * Dapat dikonfigurasi lewat env `FULL_ACCESS_USERNAMES` (dipisah koma) bila diperlukan.
 */
const DEFAULT_FULL_ACCESS_USERNAMES = ["farras"] as const;

/**
 * Daftar bawaan username yang berhak membuka seluruh tab Marketing tingkat lanjut
 * (Kompetitor, Berita, Iklan Google/TikTok, Strategy) secara setara dengan `farras`,
 * tanpa membuka Prediksi/Forecast di Dasbor utama maupun mengubah hak akses halaman lain.
 * Dapat dikonfigurasi lewat env `MARKETING_FULL_ACCESS_USERNAMES` (dipisah koma) bila diperlukan.
 */
const DEFAULT_MARKETING_FULL_ACCESS_USERNAMES = ["farras", "demon", "fadil"] as const;

/**
 * Daftar bawaan username yang berhak mengedit / menghapus data tersimpan di `/data-sheets`
 * (ikon pensil edit/opname barang, hapus barang, ubah/hapus riwayat transaksi harian, dan ubah/hapus DML).
 * Penambahan barang baru (`+ Tambah Barang`) dan input harian IN/OUT tetap terbuka bagi admin divisi terkait.
 * Dapat dikonfigurasi lewat env `DATA_SHEETS_EDIT_USERNAMES` (dipisah koma) bila diperlukan.
 */
const DEFAULT_DATA_SHEETS_EDIT_USERNAMES = ["trian", "demon", "farras"] as const;

/**
 * Daftar bawaan username yang ruang aksesnya dibatasi khusus ke `/data-sheets`
 * (tanpa akses ke Dashboard utama, Upload VHP, Laporan Resort, Marketing, Pengaturan, maupun API non-sheets).
 * Dapat dikonfigurasi lewat env `DATA_SHEETS_ONLY_USERNAMES` (dipisah koma) bila diperlukan.
 */
const DEFAULT_DATA_SHEETS_ONLY_USERNAMES = ["devita"] as const;

export type DataSheetStockStore = "hk" | "main" | "bev" | "eng" | "kitchen" | "sg_food" | "sg_bev" | "bar" | "dbc" | "bistro";
export type DataSheetTabId = DataSheetStockStore | "dml";

export const ALL_DATA_SHEET_STOCK_STORES: readonly DataSheetStockStore[] = ["hk", "main", "bev", "eng", "kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro"] as const;
export const ALL_DATA_SHEET_TABS: readonly DataSheetTabId[] = [...ALL_DATA_SHEET_STOCK_STORES, "dml"] as const;

/** Pemetaan pembatasan tab `/data-sheets` per username operasional (mis. Devita khusus HK & Engineering). */
const SCOPED_DATA_SHEET_TABS: ReadonlyMap<string, readonly DataSheetTabId[]> = new Map([
  ["devita", ["hk", "eng"]],
]);

// "/engineering" and its print pages: Devita (Daily Inventory only) is also the Engineering account (owner, 5 Dec 2026);
// the page itself checks Engineering access from the database.
const DATA_SHEETS_ONLY_ALLOWED_PREFIXES = ["/data-sheets", "/engineering", "/cetak/engineering", "/login", "/api/health"] as const;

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
  /** True bila akun hanya diizinkan mengakses `/data-sheets` (tanpa Dashboard/Upload/Marketing/Pengaturan). */
  dataSheetsOnly: boolean;
  /** Akses edit/hapus data tersimpan di `/data-sheets` (ikon pensil, opname, ubah/hapus riwayat & DML). */
  canEditDataSheets: boolean;
  /** Daftar tab `/data-sheets` yang diizinkan untuk akun ini. */
  allowedDataSheetTabs: readonly DataSheetTabId[];
  /** Rute beranda bawaan sesudah login. */
  defaultHomePath: "/" | "/data-sheets";
}

function resolveCapabilityEnv(
  env?: Record<string, string | undefined>,
): Record<string, string | undefined> | undefined {
  if (env !== undefined) return env;
  return typeof process !== "undefined" ? process.env : undefined;
}

function readUsernameSet(
  raw: string | undefined,
  defaults: readonly string[],
): Set<string> {
  const trimmed = raw?.trim();
  if (!trimmed) return new Set(defaults);
  const parsed = trimmed
    .split(",")
    .map((entry) => normalizeCapabilityUsername(entry))
    .filter(Boolean);
  return parsed.length > 0 ? new Set(parsed) : new Set(defaults);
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
      dataSheetsOnly: false,
      canEditDataSheets: false,
      allowedDataSheetTabs: [],
      defaultHomePath: "/",
    };
  }
  const activeEnv = resolveCapabilityEnv(env);
  const fullAccess = readUsernameSet(activeEnv?.FULL_ACCESS_USERNAMES, DEFAULT_FULL_ACCESS_USERNAMES).has(username);
  const marketingFullAccess = readUsernameSet(
    activeEnv?.MARKETING_FULL_ACCESS_USERNAMES,
    DEFAULT_MARKETING_FULL_ACCESS_USERNAMES,
  ).has(username);
  const dataSheetsOnly = readUsernameSet(
    activeEnv?.DATA_SHEETS_ONLY_USERNAMES,
    DEFAULT_DATA_SHEETS_ONLY_USERNAMES,
  ).has(username);
  const canEdit = readUsernameSet(
    activeEnv?.DATA_SHEETS_EDIT_USERNAMES,
    DEFAULT_DATA_SHEETS_EDIT_USERNAMES,
  ).has(username);
  const allowedDataSheetTabs = SCOPED_DATA_SHEET_TABS.get(username) ?? ALL_DATA_SHEET_TABS;

  return {
    username,
    canAccessRestrictedMarketing: !dataSheetsOnly && (fullAccess || marketingFullAccess),
    canViewForecast: !dataSheetsOnly && fullAccess,
    dataSheetsOnly,
    canEditDataSheets: canEdit,
    allowedDataSheetTabs,
    defaultHomePath: dataSheetsOnly ? "/data-sheets" : "/",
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

export function isDataSheetsOnlyUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).dataSheetsOnly;
}

export function canEditDataSheets(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canEditDataSheets;
}

export function allowedDataSheetTabsForUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): readonly DataSheetTabId[] {
  return getUserCapabilities(identifier, env).allowedDataSheetTabs;
}

export function canAccessDataSheetTab(
  identifier: string | null | undefined,
  tab: string,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).allowedDataSheetTabs.includes(tab as DataSheetTabId);
}

export function canAccessDataSheetStore(
  identifier: string | null | undefined,
  store: DataSheetStockStore,
  env?: Record<string, string | undefined>,
): boolean {
  return canAccessDataSheetTab(identifier, store, env);
}

export function canAccessDml(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return canAccessDataSheetTab(identifier, "dml", env);
}

export function defaultHomePathForUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): "/" | "/data-sheets" {
  return getUserCapabilities(identifier, env).defaultHomePath;
}

/**
 * Mengembalikan true jika `pathname` diizinkan untuk akun tersebut.
 * Untuk akun terbatas `/data-sheets` (mis. `devita`), hanya `/data-sheets`, `/login`, dan `/api/health` yang diizinkan.
 */
export function isPathAllowedForUser(
  identifier: string | null | undefined,
  pathname: string,
  env?: Record<string, string | undefined>,
): boolean {
  if (!isDataSheetsOnlyUser(identifier, env)) return true;
  return DATA_SHEETS_ONLY_ALLOWED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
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
