import { redirect } from "next/navigation";
import { listWeeklyMeetings } from "@/lib/actions/weekly-meeting";
import {
  canViewDashboard,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { SetupNeeded } from "@/components/setup-needed";
import { MeetingsTable } from "./meetings-table";

export default async function RiwayatPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (isDataSheetsOnlyUser(me?.username) || isStrictDataSheetsOnlyUser(me?.username)) redirect("/data-sheets");
  if (isDashboardOnlyUser(me?.username)) redirect("/");
  const readOnly = isReadOnlyUser(me?.username);
  const allowDashboard = canViewDashboard(me?.username);

  const meetings = await listWeeklyMeetings();

  return (
    <div className="w-full space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Riwayat Data VHP</h1>
        <p className="mt-1 text-base text-slate-600">
          Semua sesi data VHP yang tersimpan dari sinkronisasi VHP Cloud dan arsip sebelumnya.
        </p>
      </div>

      {meetings.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-base text-slate-500">
          Belum ada riwayat data VHP yang tersimpan.
        </div>
      ) : (
        <MeetingsTable meetings={meetings} readOnly={readOnly} canViewDashboard={allowDashboard} />
      )}
    </div>
  );
}
