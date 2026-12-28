import { cookies } from "next/headers";
import { IconRail, TopBar } from "@/components/app-chrome";
import { KNOWLEDGE_GRAPH_NAV_COOKIE, knowledgeGraphNavShown } from "@/components/app-nav";
import { getUserCapabilities } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [me, jar] = await Promise.all([currentUser(), cookies()]);
  const caps = getUserCapabilities(me?.username);
  const dataSheetsOnly = caps.dataSheetsOnly;
  const strictDataSheetsOnly = caps.strictDataSheetsOnly;
  const dashboardOnly = caps.dashboardOnly;
  const readOnly = caps.isReadOnly;
  const isAdmin = caps.canAccessSettings && me?.role === "admin";
  // Sakelar cookie Knowledge Graph hanya berlaku untuk akun admin agar tidak terbawa ke akun lain di perangkat bersama.
  const showKnowledgeGraph =
    isAdmin &&
    !dataSheetsOnly &&
    !strictDataSheetsOnly &&
    !dashboardOnly &&
    knowledgeGraphNavShown(jar.get(KNOWLEDGE_GRAPH_NAV_COOKIE)?.value);
  // Ikon Pantauan Harian tampil di menu kiri bagi GM, demon, farras, trian, awi, dan hera (seluruh pemegang canViewDailyMonitor non-Direksi).
  const showDailyMonitorNav = caps.canViewDailyMonitor && !dashboardOnly && !strictDataSheetsOnly;
  return (
    <div className="skeuo-backdrop min-h-screen w-full p-2 sm:p-3 md:p-5">
      <div className="skeuo-canvas flex min-h-[calc(100vh-2.5rem)] flex-col gap-4 p-3 md:flex-row md:gap-6 md:p-5">
        <IconRail
          isAdmin={isAdmin}
          showKnowledgeGraph={showKnowledgeGraph}
          dataSheetsOnly={dataSheetsOnly}
          strictDataSheetsOnly={strictDataSheetsOnly}
          dashboardOnly={dashboardOnly}
          canRequestWo={Boolean(me?.propertyId) && caps.canRequestWo}
          canOpenDailyInventory={caps.canAccessDailyInventory}
          canViewDashboard={caps.canViewDashboard}
          showDailyMonitorNav={showDailyMonitorNav}
          canViewMarketingSchedule={caps.canViewMarketingSchedule}
        />
        <main className="min-w-0 flex-1 pb-24 lg:pb-4">
          <TopBar
            username={me?.username ?? ""}
            role={me?.role ?? "staff"}
            propertyName={me?.propertyName ?? null}
            readOnly={readOnly}
          />
          {children}
        </main>
      </div>
    </div>
  );
}
