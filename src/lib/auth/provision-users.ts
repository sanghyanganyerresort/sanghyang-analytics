import { usernameToEmail } from "@/lib/auth/username";

export const VALID_PROVISION_ROLES = ["admin", "manager", "staff"] as const;
export type ProvisionUserRole = (typeof VALID_PROVISION_ROLES)[number];

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const MIN_PASSWORD_LENGTH = 6;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface RawProvisionUserInput {
  username: unknown;
  password?: unknown;
  role?: unknown;
}

export interface NormalizedProvisionUser {
  username: string;
  email: string;
  password: string;
  role: ProvisionUserRole;
}

/**
 * Memvalidasi dan menormalisasi satu spesifikasi akun sesuai aturan `src/lib/actions/users.ts`.
 * Sandi tidak pernah dicetak pada pesan galat.
 */
export function normalizeProvisionSpec(
  raw: RawProvisionUserInput,
  opts: { requirePassword?: boolean } = {},
): NormalizedProvisionUser {
  const requirePassword = opts.requirePassword ?? true;
  const username = typeof raw.username === "string" ? raw.username.trim().toLowerCase() : "";
  if (!username || !USERNAME_PATTERN.test(username)) {
    throw new Error(
      `Username tidak valid ("${username || "(kosong)"}"): hanya boleh huruf kecil, angka, titik, garis bawah, dan strip.`,
    );
  }

  const password = typeof raw.password === "string" ? raw.password : "";
  if (requirePassword && password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password untuk user "${username}" minimal ${MIN_PASSWORD_LENGTH} karakter.`);
  }

  const rawRole = raw.role === undefined || raw.role === null || raw.role === "" ? "staff" : String(raw.role).trim().toLowerCase();
  if (!VALID_PROVISION_ROLES.includes(rawRole as ProvisionUserRole)) {
    throw new Error(`Role "${rawRole}" tidak valid untuk user "${username}". Gunakan: ${VALID_PROVISION_ROLES.join(", ")}.`);
  }

  return {
    username,
    email: usernameToEmail(username),
    password,
    role: rawRole as ProvisionUserRole,
  };
}

/**
 * Mengurai payload JSON dari stdin (`[{ username, password, role? }]`).
 * Mencegah penanaman sandi di berkas kode sumber ataupun argumen CLI (`argv`).
 */
export function parseProvisionSpecsJson(
  rawJson: string,
  opts: { requirePassword?: boolean } = {},
): NormalizedProvisionUser[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Masukan JSON akun tidak valid.");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Masukan JSON harus berupa array berisi minimal 1 objek akun.");
  }

  const seen = new Set<string>();
  const out: NormalizedProvisionUser[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") {
      throw new Error("Setiap entri akun harus berupa objek JSON.");
    }
    const spec = normalizeProvisionSpec(entry as RawProvisionUserInput, opts);
    if (seen.has(spec.email)) {
      throw new Error(`Duplikat akun pada masukan: ${spec.username} (${spec.email}).`);
    }
    seen.add(spec.email);
    out.push(spec);
  }
  return out;
}

/**
 * Pengaman wajib sebelum memutasi Supabase Auth jarak jauh (`omuqbpxierdlfjascngz.supabase.co`).
 * Menolak eksekusi tanpa `ALLOW_PRODUCTION_WRITE=1` dan flag eksplisit `--confirm-supabase-auth`.
 */
export function assertSupabaseProvisionAllowed(opts: {
  supabaseUrl: string | undefined;
  env?: Record<string, string | undefined>;
  confirmed: boolean;
}): void {
  const rawUrl = opts.supabaseUrl?.trim();
  if (!rawUrl || !URL.canParse(rawUrl)) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL kosong atau tidak valid.");
  }
  const host = new URL(rawUrl).hostname.toLowerCase();
  const isRemote = !LOOPBACK_HOSTS.has(host);
  const env = opts.env ?? process.env;

  if (isRemote && env.ALLOW_PRODUCTION_WRITE !== "1") {
    throw new Error(
      `Penulisan ke Supabase Auth jarak jauh (${host}) diblokir: setel ALLOW_PRODUCTION_WRITE=1 atas izin pemilik.`,
    );
  }
  if (isRemote && !opts.confirmed) {
    throw new Error(
      `Penulisan ke Supabase Auth jarak jauh (${host}) mewajibkan flag eksplisit --confirm-supabase-auth.`,
    );
  }
}
