import { redirect } from "next/navigation";
import { MarketingGanttBoard } from "@/components/marketing-schedule/marketing-gantt-board";
import { SetupNeeded } from "@/components/setup-needed";
import {
  canViewMarketingSchedule,
  defaultHomePathForUser,
  formatDisplayUsername,
  getUserCapabilities,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { loadMarketingSchedulePayload } from "@/lib/marketing-schedule/loader";
import { defaultOutletForUserStores } from "@/lib/marketing-schedule/types";

export const metadata = {
  title: "Jadwal Marketing",
};

export const dynamic = "force-dynamic";

/**
 * Halaman Jadwal Marketing berbentuk Gantt Chart hierarkis (2026–2036) lengkap dengan
 * penanda Libur Nasional, Cuti Bersama, dan Musim Wisata Indonesia serta pelacakan promo media sosial.
 * Terbuka untuk semua akun kecuali Direksi (`dashboardOnly`); akun GM bersifat baca-saja.
 */
export default async function JadwalMarketingPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;

  const me = await currentUser();
  if (!me) redirect("/login");
  if (!canViewMarketingSchedule(me.username)) {
    redirect(defaultHomePathForUser(me.username));
  }
  if (!me.propertyId) return <SetupNeeded />;

  const caps = getUserCapabilities(me.username);
  const payload = await loadMarketingSchedulePayload({
    propertyId: me.propertyId,
    username: caps.username || me.username,
    displayName: formatDisplayUsername(me.username),
    canEdit: caps.canEditMarketingSchedule,
    defaultOutletKey: defaultOutletForUserStores(caps.allowedDataSheetTabs, me.username),
    includeLiveMeta: true,
  });

  return <MarketingGanttBoard initialData={payload} />;
}
