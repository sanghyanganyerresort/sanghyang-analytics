import { emailToUsername, isRetiredUsername } from "@/lib/auth/username";

const UUID_USERNAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isInvalidOrRetiredUsername(username: string): boolean {
  return !username || isRetiredUsername(username) || username.includes("@") || UUID_USERNAME_RE.test(username);
}

/**
 * Rute halaman yang tertutup bagi akun baca-saja (formulir buat WO/RAB dan formulir buat MR baru).
 * `/engineering/saya` (Riwayat WO) dan `/engineering/mr` (Riwayat MR) dibuka untuk GM secara baca-saja agar bisa
 * melihat seluruh WO dan MR lintas departemen; Direksi (`dashboardOnly`) tetap diblokir ketat di `DASHBOARD_ONLY_ALLOWED_*`.
 * `/pengaturan` tetap terbuka: akun selain admin developer hanya melihat formulir ubah password sendiri di sana.
 */
const READ_ONLY_BLOCKED_PREFIXES = ["/engineering/baru", "/engineering/mr/baru"] as const;

/** Rute Pantauan Harian GM (operasional non-rupiah lintas departemen). */
export const PANTAUAN_HARIAN_PATH = "/pantauan-harian";

/** Rute Jadwal Marketing berbentuk Gantt Chart (terbuka bagi seluruh akun kecuali Direksi; baca-saja untuk GM). */
export const MARKETING_SCHEDULE_PATH = "/jadwal-marketing";
/** Prefix endpoint API Jadwal Marketing. */
export const MARKETING_SCHEDULE_API_PREFIX = "/api/marketing-schedule";
/** Prefix endpoint API sinkronisasi data terpadu lintas sumber (VHP Cloud, DML, Jadwal Marketing, Pasar). */
export const UNIFIED_SYNC_API_PREFIX = "/api/sync/all";

/** Rute berawalan yang diizinkan bagi akun khusus Dashboard (Direksi): `/pengaturan`, `/login`, `/api/health`. */
const DASHBOARD_ONLY_ALLOWED_PREFIXES = ["/pengaturan", "/login", "/api/health"] as const;
/** Rute persis yang diizinkan bagi akun khusus Dashboard (Direksi): beranda `/` dan ekspor PDF VHP. */
const DASHBOARD_ONLY_ALLOWED_EXACT_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/api/dashboard/export-vhp-pdf",
]);

/** Endpoint HTTP POST yang murni baca/ekspor (tidak mengubah DB dan tidak memanggil AI berkuota). */
const READ_ONLY_ALLOWED_POST_PATHS: ReadonlySet<string> = new Set([
  "/api/market-intelligence/export-pdf",
]);

export type DataSheetStockStore =
  | "hk"
  | "main"
  | "bev"
  | "eng"
  | "kitchen"
  | "sg_food"
  | "sg_bev"
  | "bar"
  | "dbc"
  | "bistro"
  | "security"
  | "spa"
  | "banquet"
  | "laundry"
  | "hrd"
  | "souvenir"
  | "sport"
  | "admin"
  | "sales"
  | "front_office";
export type DataSheetTabId = DataSheetStockStore | "dml";

export const ALL_DATA_SHEET_STOCK_STORES: readonly DataSheetStockStore[] = [
  "hk",
  "main",
  "bev",
  "eng",
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
  "security",
  "spa",
  "banquet",
  "laundry",
  "hrd",
  "souvenir",
  "sport",
  "admin",
  "sales",
  "front_office",
] as const;
export const ALL_DATA_SHEET_TABS: readonly DataSheetTabId[] = [...ALL_DATA_SHEET_STOCK_STORES, "dml"] as const;

/**
 * Tingkat akses akun yang disetujui pemilik (11 Des 2026):
 * - `developer`: akses penuh termasuk Pengaturan admin (demon, farras).
 * - `all_in`: semua fitur, semua gudang termasuk DML, edit Daily Inventory, dan Buat WO, tanpa Pengaturan admin.
 * - `marketing`: Dashboard, Laporan Resort, dan Marketing penuh; tanpa Daily Inventory dan tanpa WO.
 * - `engineering` dan `department`: tampilan sederhana, hanya Daily Inventory gudang sendiri, Buat WO, dan Riwayat WO.
 *   Langkah Engineering (Terima WO, RAB, MR, BAPP) tetap mengikuti tabel `eng_user_access` di database.
 * - `read_only`: GM dan Direksi, tanpa mengubah data. GM melihat semua; Direksi (`dashboardOnly`) hanya Dashboard (`/`).
 * Setiap akun boleh mengubah password sendiri di `/pengaturan`.
 */
export type StaffAccessTier = "developer" | "all_in" | "marketing" | "engineering" | "department" | "read_only";

export interface StaffAccess {
  tier: StaffAccessTier;
  /** Gudang Daily Inventory akun ini; wajib untuk `engineering` dan `department`. */
  stores?: readonly DataSheetStockStore[];
  /** Prediksi/Forecast di Dasbor; tetap khusus farras (AGENTS.md). */
  forecast?: boolean;
  /** Nama tampilan di bilah atas bila berbeda dari username. */
  displayName?: string;
  /** Hanya Dashboard (`/`) dan ubah password sendiri di Pengaturan (Direksi, migrasi 0120). */
  dashboardOnly?: boolean;
  /**
   * Hanya Daily Inventory (`/data-sheets` penuh setara `all_in`) dan ubah password sendiri di `/pengaturan`,
   * tanpa Dashboard, Pantauan Harian, Jadwal Marketing, WO/MR, Engineering, Laporan Resort, Marketing, maupun Knowledge Graph.
   */
  strictDataSheetsOnly?: boolean;
  /**
   * Sembunyikan sementara bagian Dashboard (`/` berisi 4 tab: Ringkasan, Revenue, Profit, Cost) dan ekspor PDF VHP.
   * Permintaan pemilik 14 Des 2026 khusus akun `gm`; hapus flag ini untuk menampilkannya kembali.
   */
  hideDashboard?: boolean;
  /**
   * Melihat notifikasi lonceng Outgoing Manual Belum Masuk VHP lintas seluruh departemen di `/data-sheets`
   * tanpa membuka akses tab gudang, DML, CHECK COGS, Master Barang, atau hak edit departemen lain
   * (permintaan pemilik 30 Des 2026 khusus `yudi` dan `gita`).
   */
  allOutgoingNotifications?: boolean;
  /**
   * Label departemen / peran resmi akun (sinkron 1:1 dengan `public._default_department_label` di migrasi `0144`
   * dan kolom `public.profiles.department`, diuji otomatis oleh `staff-access-parity.test.ts`).
   */
  departmentLabel: string;
}

/**
 * Satu-satunya sumber hak akses per username. Fungsi `_can_access_data_sheet_store`, `_is_data_sheets_only_user`,
 * `_is_strict_data_sheets_only_user`, `_can_edit_data_sheets`, `_can_access_settings`, `_default_department_label`,
 * dan `_eng_access('create_wo')` di migrasi terbaru (`0120`..`0144`) harus sama persis; `staff-access-parity.test.ts`
 * membandingkan keduanya.
 * Username yang tidak tercantum tetap mendapat perilaku bawaan sebelum peta ini ada (staf biasa, semua gudang, Pengaturan hanya bila role admin).
 */
export const STAFF_ACCESS: ReadonlyMap<string, StaffAccess> = new Map<string, StaffAccess>([
  ["farras", { tier: "developer", forecast: true, departmentLabel: "Developer / IT" }],
  ["demon", { tier: "developer", departmentLabel: "Developer / IT" }],
  ["awi", { tier: "all_in", departmentLabel: "Manajemen Operasional" }],
  ["trian", { tier: "all_in", departmentLabel: "Manajemen Operasional" }],
  ["hera", { tier: "all_in", departmentLabel: "Manajemen Operasional" }],
  ["amy", { tier: "all_in", strictDataSheetsOnly: true, departmentLabel: "Cost Control" }],
  ["fadil", { tier: "marketing", departmentLabel: "Marketing" }],
  ["farhan", { tier: "engineering", stores: ["eng"], departmentLabel: "Engineering" }],
  [
    "devita",
    {
      tier: "engineering",
      stores: ["hk", "laundry", "eng"],
      departmentLabel: "Housekeeping (HK), Laundry & Engineering",
    },
  ],
  ["gita", { tier: "department", stores: ["kitchen"], allOutgoingNotifications: true, departmentLabel: "Main Kitchen" }],
  ["dian", { tier: "department", stores: ["kitchen"], departmentLabel: "Main Kitchen" }],
  ["rahadika", { tier: "department", stores: ["sg_food", "sg_bev"], departmentLabel: "Sunset Grill" }],
  ["ajo", { tier: "department", stores: ["sg_bev"], departmentLabel: "Sunset Grill" }],
  ["ridwan", { tier: "department", stores: ["sg_food"], displayName: "Ridwan Yusuf", departmentLabel: "Sunset Grill" }],
  ["supomo", { tier: "department", stores: ["bar"], departmentLabel: "D'Bar" }],
  ["vino", { tier: "department", stores: ["dbc"], departmentLabel: "DBC" }],
  ["fadli", { tier: "department", stores: ["dbc"], departmentLabel: "DBC" }],
  ["lantita", { tier: "department", stores: ["bistro", "banquet"], departmentLabel: "Bistro & Banquet" }],
  ["dewa", { tier: "department", stores: ["bistro", "banquet"], departmentLabel: "Bistro & Banquet" }],
  ["yudi", { tier: "department", stores: ["main"], allOutgoingNotifications: true, departmentLabel: "Main Store" }],
  ["meli", { tier: "department", stores: ["spa"], displayName: "Meli Indriani", departmentLabel: "SPA" }],
  ["romi", { tier: "department", stores: ["spa", "bar", "dbc"], departmentLabel: "SPA, D'Bar & DBC" }],
  ["andri", { tier: "department", stores: ["security"], departmentLabel: "Security" }],
  ["fo", { tier: "department", stores: ["front_office"], departmentLabel: "Front Office" }],
  ["liani", { tier: "department", stores: ["hrd"], departmentLabel: "HRD" }],
  ["friska", { tier: "department", stores: ["admin"], departmentLabel: "Admin & General" }],
  ["fela", { tier: "department", stores: ["sales", "sport", "souvenir"], departmentLabel: "Sales, Sport & Souvenir" }],
  ["gm", { tier: "read_only", displayName: "GM", departmentLabel: "General Manager (GM)" }],
  ["direksi", { tier: "read_only", displayName: "Direksi", dashboardOnly: true, departmentLabel: "Direksi" }],
]);

const SIMPLE_VIEW_TIERS: ReadonlySet<StaffAccessTier> = new Set(["engineering", "department"]);

function usernamesWhere(match: (access: StaffAccess) => boolean): string[] {
  return [...STAFF_ACCESS].filter(([, access]) => match(access)).map(([username]) => username);
}

/** Akses penuh lintas fitur termasuk Forecast. Override env `FULL_ACCESS_USERNAMES` (dipisah koma). */
const DEFAULT_FULL_ACCESS_USERNAMES = usernamesWhere((a) => a.forecast === true);

/** Tab Marketing tingkat lanjut (Kompetitor, Berita, Iklan, Strategy). Override env `MARKETING_FULL_ACCESS_USERNAMES`. */
const DEFAULT_MARKETING_FULL_ACCESS_USERNAMES = usernamesWhere(
  (a) => !a.strictDataSheetsOnly && (a.tier === "developer" || a.tier === "all_in" || a.tier === "marketing"),
);

/**
 * Edit/hapus data tersimpan di `/data-sheets` (ikon pensil, opname, ubah/hapus riwayat dan DML). Input harian IN/OUT dan
 * `+ Tambah Barang` tetap terbuka bagi admin divisi terkait. Override env `DATA_SHEETS_EDIT_USERNAMES`.
 */
const DEFAULT_DATA_SHEETS_EDIT_USERNAMES = usernamesWhere((a) => a.tier === "developer" || a.tier === "all_in");

/** Tampilan sederhana: hanya Daily Inventory, Buat WO, dan ubah password sendiri. Override env `DATA_SHEETS_ONLY_USERNAMES`. */
const DEFAULT_DATA_SHEETS_ONLY_USERNAMES = usernamesWhere((a) => SIMPLE_VIEW_TIERS.has(a.tier));

/**
 * Khusus Daily Inventory (`/data-sheets` penuh setara `all_in`) dan `/pengaturan` (ubah sandi sendiri),
 * tanpa Dashboard, Pantauan Harian, Jadwal Marketing, Engineering/WO/MR, Laporan Resort, Marketing, maupun Knowledge Graph.
 * Override env `STRICT_DATA_SHEETS_ONLY_USERNAMES`.
 */
export const DEFAULT_STRICT_DATA_SHEETS_ONLY_USERNAMES: readonly string[] = usernamesWhere(
  (a) => a.strictDataSheetsOnly === true,
);

/**
 * Baca-saja menyeluruh: semua tab operasional dan Marketing kecuali Pengaturan admin, tanpa mutasi apa pun
 * (UI, Server Actions, API, maupun RLS/RPC). Override env `READ_ONLY_USERNAMES`.
 */
const DEFAULT_READ_ONLY_USERNAMES = usernamesWhere((a) => a.tier === "read_only");

/**
 * Khusus Dashboard eksekutif (`/`) dan Pengaturan ubah password sendiri, tanpa Daily Inventory, Engineering,
 * Laporan Resort, Marketing, Knowledge Graph, maupun Riwayat. Override env `DASHBOARD_ONLY_USERNAMES`.
 */
export const DEFAULT_DASHBOARD_ONLY_USERNAMES: readonly string[] = usernamesWhere((a) => a.dashboardOnly === true);

/**
 * Grup divisi WO untuk saling melihat antar-rekan 1 departemen di Riwayat WO (keputusan pemilik 14 Des 2026).
 * Harus sama persis dengan `public._wo_division_group` di `supabase/migrations/0128_wo_division_and_trian_gm_visibility.sql`;
 * `staff-access-parity.test.ts` memverifikasi keduanya.
 */
export const WO_DIVISION_GROUPS: Readonly<Record<string, readonly string[]>> = {
  kitchen: ["gita", "dian"],
  sg: ["rahadika", "ajo", "ridwan"],
  dbc: ["vino", "fadli"],
  bistro_banquet: ["lantita", "dewa"],
  spa: ["meli", "romi"],
  eng: ["farhan", "devita"],
} as const;

const WO_DIVISION_BY_USERNAME: ReadonlyMap<string, string> = new Map(
  Object.entries(WO_DIVISION_GROUPS).flatMap(([group, members]) => members.map((m) => [m, group] as const)),
);

/** Mengembalikan kode grup divisi WO akun ini, atau `null` bila berdiri sendiri. */
export function woDivisionGroup(identifier: string | null | undefined): string | null {
  const username = normalizeCapabilityUsername(identifier);
  if (!username) return null;
  return WO_DIVISION_BY_USERNAME.get(username) ?? null;
}

/**
 * Daftar username pembuat WO yang boleh dilihat akun ini di Riwayat WO sedivisi.
 * Rekan 1 divisi menerima seluruh anggota divisinya; akun tunggal hanya menerima dirinya sendiri.
 */
export function woPeerUsernames(identifier: string | null | undefined): string[] {
  const username = normalizeCapabilityUsername(identifier);
  if (!username) return [];
  const group = WO_DIVISION_BY_USERNAME.get(username);
  return group ? [...WO_DIVISION_GROUPS[group]] : [username];
}

/** True bila peminta tanpa hak lihat semua WO boleh melihat WO milik `creatorUsername` (diri sendiri atau 1 divisi). */
export function canViewRequesterWorkOrder(
  viewerIdentifier: string | null | undefined,
  creatorUsername: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const viewer = normalizeCapabilityUsername(viewerIdentifier);
  const creator = normalizeCapabilityUsername(creatorUsername);
  if (!viewer || !creator) return false;
  if (isDashboardOnlyUser(viewer, env) || !canRequestWorkOrder(viewer, env)) return false;
  return woPeerUsernames(viewer).includes(creator);
}

/**
 * True untuk akun manajemen/pemantau yang melihat SELURUH WO lintas departemen di Riwayat WO
 * (keputusan pemilik 14 Des 2026: Pak Trian, GM, serta developer admin demon & farras).
 */
export function canViewAllWorkOrders(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  if (!caps.username || caps.dashboardOnly || caps.strictDataSheetsOnly) return false;
  if (caps.accessTier === "developer") return true;
  if (caps.isReadOnly) return true;
  return caps.username === "trian";
}

/**
 * Daftar akun manajemen/pemantau yang berhak melihat SELURUH Material Request (MR) lintas departemen
 * (trian, awi, gm, hera, serta developer admin demon & farras).
 * Harus selaras dengan `public._can_read_all_mr()` di migrasi terbaru (`0140_add_amy_data_sheets_all_in_access.sql`).
 */
export const ALL_MR_VIEWER_USERNAMES: readonly string[] = ["trian", "awi", "gm", "hera", "demon", "farras"] as const;
const ALL_MR_VIEWER_SET: ReadonlySet<string> = new Set(ALL_MR_VIEWER_USERNAMES);

/** True bila akun boleh melihat seluruh MR lintas departemen di Riwayat MR (selain tim Engineering dengan can_view DB). */
export function canViewAllMaterialRequests(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  if (!caps.username || caps.dashboardOnly || caps.strictDataSheetsOnly) return false;
  if (caps.accessTier === "developer") return true;
  if (caps.isReadOnly) return true;
  return ALL_MR_VIEWER_SET.has(caps.username);
}

/**
 * Daftar akun pengelola pembelian & manajemen yang berhak melanjutkan status MR mandiri departemen
 * (`Menunggu ACC -> Sudah di-ACC -> Barang datang`, keputusan pemilik 22 Des 2026: trian, awi, hera, demon, farras).
 * Harus selaras dengan `public._can_manage_dept_mr()` di `supabase/migrations/0140_add_amy_data_sheets_all_in_access.sql`.
 */
export const ALL_MR_APPROVER_USERNAMES: readonly string[] = ["trian", "awi", "hera", "demon", "farras"] as const;
const ALL_MR_APPROVER_SET: ReadonlySet<string> = new Set(ALL_MR_APPROVER_USERNAMES);

/** True bila akun boleh menekan tombol Sudah di-ACC dan Barang datang untuk MR mandiri departemen. */
export function canManageDeptMaterialRequest(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  if (!caps.username || caps.dashboardOnly || caps.strictDataSheetsOnly || caps.isReadOnly || caps.dataSheetsOnly) return false;
  return ALL_MR_APPROVER_SET.has(caps.username);
}

/**
 * Akun departemen yang khusus diberi akses notifikasi lonceng Outgoing Manual Belum Masuk VHP lintas seluruh
 * departemen di `/data-sheets` (hanya notifikasi, tanpa membuka tab gudang/DML/CHECK COGS/Master Barang lain).
 */
export const ALL_OUTGOING_NOTIFICATION_EXTRA_USERNAMES: readonly string[] = usernamesWhere(
  (a) => a.allOutgoingNotifications === true,
);

function hasAllOutgoingNotificationAccess(caps: UserCapabilities): boolean {
  if (!caps.username || caps.dashboardOnly || !caps.canAccessDailyInventory) return false;
  if (ALL_DATA_SHEET_STOCK_STORES.every((store) => caps.allowedDataSheetTabs.includes(store))) {
    return true;
  }
  return STAFF_ACCESS.get(caps.username)?.allOutgoingNotifications === true;
}

/**
 * True bila akun berhak melihat notifikasi lonceng Outgoing Manual Belum Masuk VHP lintas seluruh departemen:
 * - Seluruh akun yang memang memiliki semua gudang (`developer`, `all_in` termasuk `amy`, `gm`, dan staf tak tercantum).
 * - Akun departemen yang diberi izin khusus hanya-notifikasi (`yudi`, `gita`).
 * Bersifat fail-closed bagi akun khusus Dashboard (`direksi`), tanpa Daily Inventory (`fadil`), akun pensiun,
 * email eksternal, UUID fallback, dan sesi kosong.
 * Prasyarat operasional: pembacaan lintas gudang berjalan melalui `withPropertySupabaseCache` (`SUPABASE_SECRET_KEY`)
 * sehingga kebijakan RLS PostgreSQL per gudang tetap terkunci ketat.
 */
export function canViewAllOutgoingNotifications(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return hasAllOutgoingNotificationAccess(getUserCapabilities(identifier, env));
}

/**
 * Daftar gudang yang dipantau untuk lonceng notifikasi Outgoing Manual Belum Masuk VHP di `/data-sheets`.
 * Khusus `yudi` dan `gita`, mengembalikan `ALL_DATA_SHEET_STOCK_STORES` (identik dengan `amy` dan `all_in`),
 * sementara `allowedDataSheetTabsForUser` tetap membatasi tab dan data gudang mereka hanya pada gudangnya sendiri.
 */
export function outgoingNotificationStoresForUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): readonly DataSheetStockStore[] {
  const caps = getUserCapabilities(identifier, env);
  if (!caps.username || caps.dashboardOnly || !caps.canAccessDailyInventory) return [];
  if (hasAllOutgoingNotificationAccess(caps)) {
    return ALL_DATA_SHEET_STOCK_STORES;
  }
  return caps.allowedDataSheetTabs.filter((t): t is DataSheetStockStore => t !== "dml");
}

/** Mengubah username internal menjadi label tampilan (mis. `direksi` -> `Direksi`, `meli` -> `Meli Indriani`). */
export function formatDisplayUsername(username: string): string {
  const key = username.trim().toLowerCase();
  return STAFF_ACCESS.get(key)?.displayName ?? username;
}

/**
 * Mengembalikan label departemen / peran resmi untuk satu akun (basis data `profiles.department` diprioritaskan
 * lebih dulu agar akun baru atau perubahan departemen di DB langsung terbaca tanpa deploy ulang; jatuh ke peta
 * kanonik `STAFF_ACCESS.departmentLabel` bila kolom DB belum terisi atau migrasi 0143 belum terpasang).
 */
export function departmentLabelForUser(
  identifier: string | null | undefined,
  dbDepartments?: Readonly<Record<string, string>> | null,
): string | null {
  const key = normalizeCapabilityUsername(identifier);
  if (isInvalidOrRetiredUsername(key)) return null;
  const rawFromDb =
    dbDepartments && Object.hasOwn(dbDepartments, key) ? dbDepartments[key] : undefined;
  const fromDb = typeof rawFromDb === "string" ? rawFromDb.trim() : "";
  if (fromDb) return fromDb;
  return STAFF_ACCESS.get(key)?.departmentLabel ?? null;
}

/**
 * Menggabungkan label departemen / peran resmi dari daftar penginput (`actorUsernames`) secara unik dan terurut
 * (mis. `["gita", "dian"]` -> `"Main Kitchen"`, `["fadli", "supomo"]` -> `"DBC, D'Bar"`, tak dikenal -> `"-"`).
 */
export function formatActorDepartments(
  actorUsernames: readonly string[],
  dbDepartments?: Readonly<Record<string, string>> | null,
): string {
  const seen = new Set<string>();
  const labels: string[] = [];
  let hasUnknownNamedActor = false;
  for (const raw of actorUsernames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const label = departmentLabelForUser(trimmed, dbDepartments);
    if (!label) {
      hasUnknownNamedActor = true;
      continue;
    }
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  if (labels.length === 0) return "-";
  if (hasUnknownNamedActor) labels.push("Belum diatur");
  return labels.join(", ");
}

// "/engineering" and its print pages: Engineering accounts such as Devita open WO/RAB there; the page itself checks
// Engineering access from the database. "/pengaturan" is open for changing own password only.
const DATA_SHEETS_ONLY_ALLOWED_PREFIXES = [
  "/data-sheets",
  // Hanya endpoint status tombol "Tarik Data Sekarang" (prinsip hak minimum); rutenya sendiri memeriksa canPullDataSheets.
  "/api/data-sheets/vhp-sync",
  // Jadwal Marketing Gantt Chart terbuka bagi semua departemen non-Direksi untuk mengisi rencana promo/event outlet sendiri.
  MARKETING_SCHEDULE_PATH,
  MARKETING_SCHEDULE_API_PREFIX,
  // Endpoint sinkronisasi data terpadu (status & pemicu) bagi seluruh akun non-read-only; rutenya sendiri memeriksa canTriggerUnifiedSync.
  UNIFIED_SYNC_API_PREFIX,
  "/engineering",
  "/cetak/engineering",
  // Foto BAPP privat dari Google Drive; rutenya sendiri memeriksa RLS & getEngAccess().canView.
  "/api/engineering/photo",
  "/pengaturan",
  "/login",
  "/api/health",
] as const;

/**
 * Rute yang diizinkan bagi akun khusus Daily Inventory + Pengaturan saja (`strictDataSheetsOnly`, mis. `amy`):
 * penuh di `/data-sheets` (termasuk tombol Tarik Data Sekarang via `/api/data-sheets/vhp-sync`) dan ubah sandi
 * sendiri di `/pengaturan`, tanpa `/api/sync/all`, Engineering/WO/MR, Jadwal Marketing, Dashboard, Pantauan Harian,
 * Marketing, maupun Knowledge Graph.
 */
const STRICT_DATA_SHEETS_ONLY_ALLOWED_PREFIXES = [
  "/data-sheets",
  "/api/data-sheets/vhp-sync",
  "/pengaturan",
  "/login",
  "/api/health",
] as const;

/** Rute Daily Inventory, tertutup bagi akun tanpa gudang (akun Marketing). */
const DAILY_INVENTORY_PREFIXES = ["/data-sheets", "/api/data-sheets"] as const;
/** Formulir dan riwayat permintaan WO serta MR departemen. */
const WORK_ORDER_REQUEST_PREFIXES = ["/engineering/baru", "/engineering/saya", "/engineering/mr"] as const;
/** Semua halaman Engineering, tertutup bagi akun yang tidak punya Daily Inventory maupun hak Buat WO. */
const ENGINEERING_PREFIXES = ["/engineering", "/cetak/engineering", "/api/engineering/photo"] as const;
/** Endpoint API khusus Dashboard P&L (`/api/dashboard/export-vhp-pdf`, dll.), tertutup saat Dashboard disembunyikan. */
const DASHBOARD_API_PREFIXES = ["/api/dashboard"] as const;

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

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
  /** True bila akun bersifat baca-saja penuh (GM / Direksi): tidak boleh mengubah data maupun membuka Pengaturan admin. */
  isReadOnly: boolean;
  /** True bila akun menampilkan Dashboard P&L eksekutif khusus Direksi (tab Ringkasan, Revenue, Profit, Cost). */
  isExecutivePnlDashboard: boolean;
  /** True bila akun dibatasi khusus ke Dashboard (`/`) dan Pengaturan ubah password sendiri (Direksi). */
  dashboardOnly: boolean;
  /** True bila akun boleh melakukan mutasi data (false saat kosong atau akun read-only). */
  canMutate: boolean;
  /** True bila akun berpotensi membuka Pengaturan admin (tetap butuh role admin di DB); ubah password sendiri terbuka bagi semua. */
  canAccessSettings: boolean;
  /** Akses ke tab Kompetitor, Berita, Iklan (Google/TikTok Ads), dan Strategy di /marketing. */
  canAccessRestrictedMarketing: boolean;
  /** Akses ke fitur Prediksi/Forecast di Dasbor Sanghyang Analytics (/). */
  canViewForecast: boolean;
  /** True bila akun hanya diizinkan mengakses `/data-sheets` (tampilan sederhana departemen/Engineering). */
  dataSheetsOnly: boolean;
  /** True bila akun dibatasi ketat ke `/data-sheets` (penuh setara `all_in`) dan `/pengaturan` (ubah sandi sendiri) saja. */
  strictDataSheetsOnly: boolean;
  /** Akses edit/hapus data tersimpan di `/data-sheets` (ikon pensil, opname, ubah/hapus riwayat & DML). */
  canEditDataSheets: boolean;
  /** Daftar tab `/data-sheets` yang diizinkan untuk akun ini. */
  allowedDataSheetTabs: readonly DataSheetTabId[];
  /** Rute beranda bawaan sesudah login. */
  defaultHomePath: "/" | "/data-sheets" | "/pantauan-harian";
  /** Tingkat akses dari `STAFF_ACCESS`; null untuk username yang tidak tercantum (perilaku bawaan). */
  accessTier: StaffAccessTier | null;
  /** Boleh membuka bagian Dashboard (`/`) termasuk 4 tab P&L eksekutif bila akun read-only. */
  canViewDashboard: boolean;
  /** Boleh membuka halaman Pantauan Harian GM (`/pantauan-harian`) berisi tindak lanjut operasional non-rupiah. */
  canViewDailyMonitor: boolean;
  /** Boleh membuka Daily Inventory (minimal satu gudang atau DML). */
  canAccessDailyInventory: boolean;
  /** Boleh membuat permintaan WO/MR dan membuka Riwayat WO/MR (database tetap memeriksa `_eng_access('create_wo')`). */
  canRequestWo: boolean;
  /** Boleh membuka Jadwal Marketing Gantt Chart (`/jadwal-marketing`): semua akun kecuali Direksi (`dashboardOnly`). */
  canViewMarketingSchedule: boolean;
  /** Boleh mengisi, mengubah, dan memecah (breakdown) Jadwal Marketing: semua akun berizin kecuali GM/Direksi (`isReadOnly`). */
  canEditMarketingSchedule: boolean;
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
  if (isInvalidOrRetiredUsername(username)) {
    return {
      username: "",
      isReadOnly: false,
      isExecutivePnlDashboard: false,
      dashboardOnly: false,
      canMutate: false,
      canAccessSettings: false,
      canAccessRestrictedMarketing: false,
      canViewForecast: false,
      dataSheetsOnly: false,
      strictDataSheetsOnly: false,
      canEditDataSheets: false,
      allowedDataSheetTabs: [],
      defaultHomePath: "/",
      accessTier: null,
      canViewDashboard: false,
      canViewDailyMonitor: false,
      canAccessDailyInventory: false,
      canRequestWo: false,
      canViewMarketingSchedule: false,
      canEditMarketingSchedule: false,
    };
  }
  const activeEnv = resolveCapabilityEnv(env);
  const dashboardOnly = readUsernameSet(
    activeEnv?.DASHBOARD_ONLY_USERNAMES,
    DEFAULT_DASHBOARD_ONLY_USERNAMES,
  ).has(username);
  const readOnly =
    dashboardOnly ||
    readUsernameSet(activeEnv?.READ_ONLY_USERNAMES, DEFAULT_READ_ONLY_USERNAMES).has(username);
  const fullAccess =
    !readOnly && readUsernameSet(activeEnv?.FULL_ACCESS_USERNAMES, DEFAULT_FULL_ACCESS_USERNAMES).has(username);
  const marketingFullAccess = readUsernameSet(
    activeEnv?.MARKETING_FULL_ACCESS_USERNAMES,
    DEFAULT_MARKETING_FULL_ACCESS_USERNAMES,
  ).has(username);
  const dataSheetsOnly =
    !readOnly &&
    readUsernameSet(
      activeEnv?.DATA_SHEETS_ONLY_USERNAMES,
      DEFAULT_DATA_SHEETS_ONLY_USERNAMES,
    ).has(username);
  const strictDataSheetsOnly =
    !dashboardOnly &&
    !readOnly &&
    readUsernameSet(
      activeEnv?.STRICT_DATA_SHEETS_ONLY_USERNAMES,
      DEFAULT_STRICT_DATA_SHEETS_ONLY_USERNAMES,
    ).has(username);
  const canEdit =
    !readOnly &&
    readUsernameSet(
      activeEnv?.DATA_SHEETS_EDIT_USERNAMES,
      DEFAULT_DATA_SHEETS_EDIT_USERNAMES,
    ).has(username);
  const access = STAFF_ACCESS.get(username);
  const accessTier = access?.tier ?? null;
  const allowedDataSheetTabs: readonly DataSheetTabId[] = dashboardOnly
    ? []
    : (access?.stores ?? (accessTier === "marketing" ? [] : ALL_DATA_SHEET_TABS));
  // Pengaturan admin hanya untuk developer dan akun yang tidak tercantum (tetap butuh role admin di database).
  const settingsTier = accessTier === null || accessTier === "developer";
  // Sembunyikan sementara Dashboard hanya bila akun masih punya halaman tujuan `/data-sheets` (anti redirect-loop).
  const hideDashboard = !dashboardOnly && access?.hideDashboard === true && allowedDataSheetTabs.length > 0;
  const canViewDashboard = !dataSheetsOnly && !strictDataSheetsOnly && !hideDashboard;
  // Pantauan Harian GM terbuka untuk akun baca-saja non-Direksi (GM) serta admin/all-in agar bisa ikut mengecek.
  const canViewDailyMonitor =
    !dashboardOnly &&
    !dataSheetsOnly &&
    !strictDataSheetsOnly &&
    allowedDataSheetTabs.length > 0 &&
    (readOnly || accessTier === "developer" || accessTier === "all_in");
  const defaultHomePath: "/" | "/data-sheets" | "/pantauan-harian" = canViewDashboard
    ? "/"
    : canViewDailyMonitor
      ? "/pantauan-harian"
      : "/data-sheets";

  const validAppUsername =
    username !== "" &&
    !username.includes("@") &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(username);

  return {
    username,
    isReadOnly: readOnly,
    isExecutivePnlDashboard: dashboardOnly,
    dashboardOnly,
    canMutate: !readOnly,
    canAccessSettings: settingsTier && !dataSheetsOnly && !strictDataSheetsOnly && !readOnly,
    canAccessRestrictedMarketing:
      !dataSheetsOnly && !strictDataSheetsOnly && !dashboardOnly && (fullAccess || marketingFullAccess || readOnly),
    canViewForecast: !dataSheetsOnly && !strictDataSheetsOnly && !dashboardOnly && !hideDashboard && fullAccess,
    dataSheetsOnly,
    strictDataSheetsOnly,
    canEditDataSheets: canEdit,
    allowedDataSheetTabs,
    defaultHomePath,
    accessTier,
    canViewDashboard,
    canViewDailyMonitor,
    canAccessDailyInventory: allowedDataSheetTabs.length > 0,
    canRequestWo: !readOnly && !strictDataSheetsOnly && accessTier !== "marketing",
    canViewMarketingSchedule: validAppUsername && !dashboardOnly && !strictDataSheetsOnly,
    canEditMarketingSchedule: validAppUsername && !dashboardOnly && !strictDataSheetsOnly && !readOnly,
  };
}

export function isDashboardOnlyUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).dashboardOnly;
}

export function isReadOnlyUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).isReadOnly;
}

export function isExecutivePnlUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).isExecutivePnlDashboard;
}

export function canViewDashboard(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canViewDashboard;
}

/**
 * Hak akses mengunduh paket PDF Marked VHP Report (mencakup data arsip privat Night Audit + nama tamu).
 * Terbatas ketat untuk akun Dashboard P&L eksekutif (Direksi) serta akun akses penuh (farras);
 * akun GM memakai Dashboard standar (SkeuoDashboard + Unduh laporan cetak) identik dengan awi.
 */
export function canExportMarkedVhpReport(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  return caps.canViewDashboard && (caps.isExecutivePnlDashboard || caps.canViewForecast);
}

export function canMutateAppData(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canMutate;
}

export function canAccessSettings(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canAccessSettings;
}

export function isReadOnlyAllowedPostPath(pathname: string): boolean {
  return READ_ONLY_ALLOWED_POST_PATHS.has(pathname);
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

export function isStrictDataSheetsOnlyUser(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).strictDataSheetsOnly;
}

export function canEditDataSheets(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canEditDataSheets;
}

/**
 * Tombol "Tarik Data Sekarang" di `/data-sheets` (pemilik, 11 Des 2026): setiap akun yang membuka Daily Inventory
 * dan boleh mengubah data. GM dan Direksi (baca-saja) serta akun tanpa gudang tidak mendapatkannya.
 */
export function canPullDataSheets(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  return caps.canMutate && caps.canAccessDailyInventory;
}

/**
 * Hak memicu dan memantau sinkronisasi data terpadu lintas seluruh sumber (VHP Cloud 12 stream baca-saja,
 * Google Sheet DML, promo sosmed Jadwal Marketing, dan pembaruan data pasar/Knowledge Graph) dari halaman mana pun.
 * Terbuka bagi seluruh akun aplikasi yang boleh mengubah data (`developer`, `all_in`, `marketing`, `engineering`,
 * `department`, dan staf non-read-only); tertutup ketat bagi akun baca-saja (`gm`), Direksi (`direksi`),
 * akun khusus Daily Inventory (`amy`), email eksternal, UUID fallback, dan sesi kosong.
 */
export function canTriggerUnifiedSync(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  const caps = getUserCapabilities(identifier, env);
  if (!caps.username || caps.dashboardOnly || caps.strictDataSheetsOnly || caps.isReadOnly || !caps.canMutate) {
    return false;
  }
  if (
    caps.username.includes("@") ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(caps.username)
  ) {
    return false;
  }
  return caps.canAccessDailyInventory || caps.canEditMarketingSchedule || caps.canAccessRestrictedMarketing;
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
): "/" | "/data-sheets" | "/pantauan-harian" {
  return getUserCapabilities(identifier, env).defaultHomePath;
}

export function canViewDailyMonitor(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canViewDailyMonitor;
}

export function canRequestWorkOrder(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canRequestWo;
}

export function canViewMarketingSchedule(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canViewMarketingSchedule;
}

export function canEditMarketingSchedule(
  identifier: string | null | undefined,
  env?: Record<string, string | undefined>,
): boolean {
  return getUserCapabilities(identifier, env).canEditMarketingSchedule;
}

/**
 * Mengembalikan true jika `pathname` diizinkan untuk akun tersebut.
 * - Akun khusus Dashboard (`direksi`): hanya `/`, `/pengaturan` (+ sub-path), `/login`, `/api/health` (+ sub-path), dan `/api/dashboard/export-vhp-pdf`.
 * - Akun baca-saja non-dashboardOnly (`gm`): seluruh rute operasional (termasuk Dashboard standar `/` seperti `awi`), Marketing, `/engineering/saya` (Riwayat WO baca-saja), dan `/pengaturan` (ubah sandi) KECUALI `/engineering/baru`, `/engineering/mr/baru`, serta `/api/dashboard/export-vhp-pdf` (yang dijaga ketat untuk Direksi & farras).
 * - Akun tampilan sederhana (Engineering dan departemen): hanya `/data-sheets`, `/engineering`, `/cetak/engineering`, `/pengaturan`, `/login`, dan `/api/health`.
 * - Akun tanpa gudang (Marketing): tanpa Daily Inventory; tanpa hak WO berarti tanpa halaman Engineering sama sekali.
 * `/pengaturan` terbuka bagi setiap akun yang masuk; halamannya sendiri hanya menampilkan ubah password sendiri bagi
 * akun tanpa `canAccessSettings`.
 */
export function isPathAllowedForUser(
  identifier: string | null | undefined,
  pathname: string,
  env?: Record<string, string | undefined>,
): boolean {
  const normalized = normalizeCapabilityUsername(identifier);
  if (normalized && isInvalidOrRetiredUsername(normalized)) {
    return false;
  }
  const caps = getUserCapabilities(identifier, env);
  if (
    matchesPrefix(pathname, ["/api/dashboard/export-vhp-pdf"]) &&
    !(caps.canViewDashboard && (caps.isExecutivePnlDashboard || caps.canViewForecast))
  ) {
    return false;
  }
  if (caps.dashboardOnly) {
    return DASHBOARD_ONLY_ALLOWED_EXACT_PATHS.has(pathname) || matchesPrefix(pathname, DASHBOARD_ONLY_ALLOWED_PREFIXES);
  }
  if (caps.strictDataSheetsOnly) {
    return matchesPrefix(pathname, STRICT_DATA_SHEETS_ONLY_ALLOWED_PREFIXES);
  }
  const isMarketingSchedulePath = matchesPrefix(pathname, [MARKETING_SCHEDULE_PATH, MARKETING_SCHEDULE_API_PREFIX]);
  if (isMarketingSchedulePath && !caps.canViewMarketingSchedule) return false;
  const isDashboardPath = pathname === "/" || matchesPrefix(pathname, DASHBOARD_API_PREFIXES);
  const isDailyMonitorPath = matchesPrefix(pathname, [PANTAUAN_HARIAN_PATH]);
  if (caps.isReadOnly) {
    if (!caps.canViewDashboard && isDashboardPath) return false;
    if (isDailyMonitorPath && !caps.canViewDailyMonitor) return false;
    return !matchesPrefix(pathname, READ_ONLY_BLOCKED_PREFIXES);
  }
  if (caps.dataSheetsOnly) return matchesPrefix(pathname, DATA_SHEETS_ONLY_ALLOWED_PREFIXES);
  if (isDailyMonitorPath && !caps.canViewDailyMonitor) return false;
  if (caps.username && !caps.canViewDashboard && isDashboardPath) return false;
  if (!caps.canAccessDailyInventory && matchesPrefix(pathname, DAILY_INVENTORY_PREFIXES)) return false;
  if (!caps.canRequestWo && matchesPrefix(pathname, WORK_ORDER_REQUEST_PREFIXES)) return false;
  if (!caps.canRequestWo && !caps.canAccessDailyInventory && matchesPrefix(pathname, ENGINEERING_PREFIXES)) return false;
  return true;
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
