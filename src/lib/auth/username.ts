/**
 * Login is by username; Supabase Auth is by email. The two are bridged here.
 *
 * New accounts follow the convention `<username>@sanghyang-analytics.local`, so they never need
 * an entry. The map is only for accounts that already existed with a real
 * address — changing those in the Dashboard is fiddly and there is no reason to.
 *
 * Lives in its own module (not the "use server" action file) so it stays a plain
 * function that can be imported and tested.
 */
const EMAIL_BY_USERNAME: Record<string, string> = {
  demon: "demon@gmail.com",
};

const FALLBACK_DOMAIN = "sanghyang-analytics.local";

/** Username yang telah dipensiunkan dan wajib ditolak fail-closed pada sesi, RBAC, maupun pembuatan akun baru. */
export const RETIRED_USERNAMES: ReadonlySet<string> = new Set(["owner", "kukuh"]);

export function usernameToEmail(username: string): string {
  const key = username.trim().toLowerCase();
  if (Object.hasOwn(EMAIL_BY_USERNAME, key)) return EMAIL_BY_USERNAME[key];
  return `${key}@${FALLBACK_DOMAIN}`;
}

/** True bila username atau email aplikasi kanonik mengarah ke akun yang sudah dipensiunkan (`owner`, `kukuh`). */
export function isRetiredUsername(username: string): boolean {
  const normalized = emailToUsername(username);
  return RETIRED_USERNAMES.has(normalized);
}

/** True bila username terpetakan khusus di `EMAIL_BY_USERNAME` atau merupakan username pensiun (`RETIRED_USERNAMES`). */
export function isReservedUsername(username: string): boolean {
  const key = username.trim().toLowerCase();
  return Object.hasOwn(EMAIL_BY_USERNAME, key) || RETIRED_USERNAMES.has(key);
}

/**
 * True hanya untuk email akun aplikasi kanonik:
 * alamat berada pada domain konvensi atau peta eksplisit, dan `usernameToEmail(emailToUsername(key)) === key`
 * sehingga akun bayangan non-kanonik (mis. `demon@sanghyang-analytics.local`)
 * selalu ditolak.
 */
export function isAppAccount(email: string): boolean {
  const key = email.trim().toLowerCase();
  if (!key) return false;
  const inDomain = key.endsWith(`@${FALLBACK_DOMAIN}`);
  const isMapped = Object.values(EMAIL_BY_USERNAME).includes(key);
  if (!inDomain && !isMapped) return false;
  const username = emailToUsername(key);
  if (!username || username.includes("@")) return false;
  return usernameToEmail(username) === key;
}

/**
 * Inverse of usernameToEmail, for showing an account back to an admin. Falls
 * back to the address itself so a mapped account that is not in the table above
 * is still identifiable rather than silently mangled.
 */
export function emailToUsername(email: string): string {
  const key = email.trim().toLowerCase();
  const mapped = Object.keys(EMAIL_BY_USERNAME).find((u) => EMAIL_BY_USERNAME[u] === key);
  if (mapped) return mapped;
  return key.endsWith(`@${FALLBACK_DOMAIN}`) ? key.slice(0, -(FALLBACK_DOMAIN.length + 1)) : key;
}
