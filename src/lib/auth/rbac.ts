import "server-only";
import { canAccessRestrictedMarketing, canViewForecast, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import { marketingAccess } from "@/lib/marketing/web";

export const RESTRICTED_FEATURE_FORBIDDEN_MESSAGE =
  "Anda tidak memiliki izin untuk mengakses fitur ini.";

export const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

export type CurrentUserReader = typeof currentUser;

export interface RbacGuardDeps {
  checkBaseAccess?: MarketingApiAccessGuard;
  getUser?: CurrentUserReader;
}

/**
 * Penjaga akses untuk bagian/API Marketing terbatas (Kompetitor, Berita, Iklan Google/TikTok, Strategy).
 * Bentuk return-nya kompatibel dengan `MarketingApiAccessGuard` (`Response | null`) sehingga dapat
 * diteruskan langsung ke `requireMarketingApiAccess` maupun rute HTML `/marketing/laporan` & `/marketing/sanghyang`.
 */
export async function fullMarketingAccess(deps: RbacGuardDeps = {}): Promise<Response | null> {
  const baseRefused = await (deps.checkBaseAccess ?? marketingAccess)();
  if (baseRefused) return baseRefused;

  const me = await (deps.getUser ?? currentUser)();
  if (!me) return new Response("Silakan login.", { status: 401 });
  if (!canAccessRestrictedMarketing(me.username)) {
    return new Response(RESTRICTED_FEATURE_FORBIDDEN_MESSAGE, { status: 403 });
  }
  return null;
}

/**
 * Penjaga akses untuk API/rute Forecast Dasbor (hanya pengguna berizin Forecast).
 */
export async function forecastAccess(
  deps: Pick<RbacGuardDeps, "getUser"> = {},
): Promise<Response | null> {
  const me = await (deps.getUser ?? currentUser)();
  if (!me) return new Response("Silakan login.", { status: 401 });
  if (!canViewForecast(me.username)) {
    return new Response(RESTRICTED_FEATURE_FORBIDDEN_MESSAGE, { status: 403 });
  }
  return null;
}

/**
 * Pembungkus JSON 401/403 terstruktur untuk API Marketing tingkat lanjut.
 */
export async function requireFullMarketingApiAccess(
  deps: RbacGuardDeps = {},
): Promise<Response | null> {
  return requireMarketingApiAccess(() => fullMarketingAccess(deps));
}

/**
 * Penjaga mutasi untuk endpoint Marketing standar: menolak akun read-only (`gm`, `direksi`) dengan 403.
 */
export async function marketingMutationAccess(deps: RbacGuardDeps = {}): Promise<Response | null> {
  const baseRefused = await (deps.checkBaseAccess ?? marketingAccess)();
  if (baseRefused) return baseRefused;

  const me = await (deps.getUser ?? currentUser)();
  if (!me) return new Response("Silakan login.", { status: 401 });
  if (isReadOnlyUser(me.username)) {
    return new Response(READ_ONLY_FORBIDDEN_MESSAGE, { status: 403 });
  }
  return null;
}

/**
 * Penjaga mutasi untuk endpoint Marketing tingkat lanjut (Kompetitor, Berita, Iklan, Strategy).
 */
export async function fullMarketingMutationAccess(deps: RbacGuardDeps = {}): Promise<Response | null> {
  const refused = await fullMarketingAccess(deps);
  if (refused) return refused;

  const me = await (deps.getUser ?? currentUser)();
  if (!me) return new Response("Silakan login.", { status: 401 });
  if (isReadOnlyUser(me.username)) {
    return new Response(READ_ONLY_FORBIDDEN_MESSAGE, { status: 403 });
  }
  return null;
}

/**
 * Pembungkus JSON 401/403 untuk API Marketing yang bermutasi (POST/PUT/PATCH/DELETE).
 */
export async function requireMarketingMutationApiAccess(
  deps: RbacGuardDeps = {},
): Promise<Response | null> {
  return requireMarketingApiAccess(() => marketingMutationAccess(deps));
}

/**
 * Pembungkus JSON 401/403 untuk API Marketing tingkat lanjut yang bermutasi.
 */
export async function requireFullMarketingMutationApiAccess(
  deps: RbacGuardDeps = {},
): Promise<Response | null> {
  return requireMarketingApiAccess(() => fullMarketingMutationAccess(deps));
}
