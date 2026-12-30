import "server-only";
import { cache } from "react";
import { withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { isRetiredUsername } from "@/lib/auth/username";

const UUID_USERNAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

interface PropertyUserDepartmentRpcRow {
  username?: string | null;
  department?: string | null;
}

function isOptionalDepartmentRpcUnavailable(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  // Tolak kode transient koneksi/reload PostgREST agar tidak meracuni cache dengan hasil kosong.
  if (err.code === "PGRST000" || err.code === "PGRST001" || err.code === "PGRST002") return false;
  return (
    err.code === "42883" ||
    err.code === "PGRST202" ||
    err.code === "42501" ||
    (/list_property_user_departments|profiles\.department/i.test(err.message ?? "") &&
      /does not exist|could not find|permission denied/i.test(err.message ?? ""))
  );
}

/**
 * Membaca peta `{ [username]: department }` dari kolom `public.profiles.department` (migrasi `0143`) melalui RPC
 * baca-saja `list_property_user_departments` khusus `service_role`.
 * - Jika migrasi `0143` belum terpasang (`42883`/`PGRST202`) atau lingkungan lokal berjalan tanpa
 *   `SUPABASE_SECRET_KEY` (`42501`), mengembalikan `{}` sehingga aplikasi tetap berjalan mulus memakai
 *   peta kanonik `STAFF_ACCESS.departmentLabel`.
 * - Galat basis data sementara (timeout, putus koneksi, `PGRST002`) dilempar agar `unstable_cache`
 *   tidak menyimpan hasil gagal selama 5 menit.
 */
export const getPropertyUserDepartments = cache(
  async (propertyId: string): Promise<Record<string, string>> => {
    const cleanPropertyId = propertyId.trim();
    if (!cleanPropertyId) return {};

    return withPropertySupabaseCache({
      propertyId: cleanPropertyId,
      keyParts: ["user-departments-v1"],
      tags: [CACHE_TAGS.userProfiles(cleanPropertyId)],
      revalidate: CACHE_TTL.adminUsers,
      query: async (supabase) => {
        if (typeof supabase.rpc !== "function") {
          return {};
        }
        const { data, error } = await supabase.rpc("list_property_user_departments", {
          p_property_id: cleanPropertyId,
        });
        if (error) {
          if (isOptionalDepartmentRpcUnavailable(error)) {
            return {};
          }
          throw new Error(`Daftar departemen user gagal dibaca: ${error.message}`);
        }
        const map: Record<string, string> = {};
        const rows = Array.isArray(data) ? (data as PropertyUserDepartmentRpcRow[]) : [];
        for (const row of rows) {
          const uname = String(row.username ?? "").trim().toLowerCase();
          const dept = String(row.department ?? "").trim();
          if (
            !uname ||
            !dept ||
            uname.includes("@") ||
            isRetiredUsername(uname) ||
            UUID_USERNAME_RE.test(uname) ||
            FORBIDDEN_OBJECT_KEYS.has(uname)
          ) {
            continue;
          }
          map[uname] = dept;
        }
        return map;
      },
    });
  },
);
