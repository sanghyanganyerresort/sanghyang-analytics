import { canAccessDml, canAccessRestrictedMarketing } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { filterRefreshStateForUser } from "@/lib/market/refresh-progress";
import { progressStreamResponse } from "@/lib/market/refresh-stream";
import { requireMarketingApiAccess } from "@/lib/marketing/api-auth";

export const dynamic = "force-dynamic";

/**
 * Aliran Server-Sent Events progres "Perbarui Semua Data" dari komputer lokal: keadaan saat tersambung, setiap perubahan
 * langkah (tersaring sesuai RBAC akun pembaca), dan ping berkala. Klien yang terputus menyambung ulang dan langsung
 * menerima keadaan terakhir.
 */
export async function GET(req: Request) {
  const refused = await requireMarketingApiAccess();
  if (refused) return refused;

  const me = await currentUser().catch(() => null);
  const access = {
    canAccessDml: canAccessDml(me?.username),
    canAccessRestrictedMarketing: canAccessRestrictedMarketing(me?.username),
  };

  return progressStreamResponse(req.signal, undefined, (state) =>
    filterRefreshStateForUser(state, access),
  );
}
