import { redirect } from "next/navigation";
import { SetupNeeded } from "@/components/setup-needed";
import { canViewDailyMonitor, defaultHomePathForUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { todayISO } from "@/lib/format-date";
import { loadGmDailyMonitorData } from "@/lib/gm/daily-monitor";
import { GmDailyMonitorView } from "./gm-daily-monitor-view";

export const metadata = {
  title: "Pantauan Harian",
};

export const dynamic = "force-dynamic";

/**
 * Beranda kerja pagi Akun GM (dan pemantau berizin: demon, farras, trian, awi, hera).
 * Hanya menampilkan ringkasan operasional dan daftar tindak lanjut lintas departemen tanpa nominal rupiah.
 */
export default async function PantauanHarianPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;

  const me = await currentUser();
  if (!me) redirect("/login");
  if (!canViewDailyMonitor(me.username)) {
    redirect(defaultHomePathForUser(me.username));
  }
  if (!me.propertyId) return <SetupNeeded />;

  const todayIso = todayISO();
  const data = await loadGmDailyMonitorData(me.propertyId, todayIso);

  return <GmDailyMonitorView data={data} />;
}
