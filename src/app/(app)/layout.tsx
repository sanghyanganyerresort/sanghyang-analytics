import { cookies } from "next/headers";
import { IconRail, TopBar } from "@/components/app-chrome";
import { KNOWLEDGE_GRAPH_NAV_COOKIE, knowledgeGraphNavShown } from "@/components/app-nav";
import { getUserCapabilities } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [me, jar] = await Promise.all([currentUser(), cookies()]);
  const caps = getUserCapabilities(me?.username);
  const dataSheetsOnly = caps.dataSheetsOnly;
  const dashboardOnly = caps.dashboardOnly;
  const readOnly = caps.isReadOnly;
  const showKnowledgeGraph =
    !dataSheetsOnly && !dashboardOnly && knowledgeGraphNavShown(jar.get(KNOWLEDGE_GRAPH_NAV_COOKIE)?.value);
  return (
    <div className="skeuo-backdrop min-h-screen w-full p-2 sm:p-3 md:p-5">
      <div className="skeuo-canvas flex min-h-[calc(100vh-2.5rem)] flex-col gap-4 p-3 md:flex-row md:gap-6 md:p-5">
        <IconRail
          isAdmin={caps.canAccessSettings && me?.role === "admin"}
          showKnowledgeGraph={showKnowledgeGraph}
          dataSheetsOnly={dataSheetsOnly}
          dashboardOnly={dashboardOnly}
          canRequestWo={Boolean(me?.propertyId) && caps.canRequestWo}
          canOpenDailyInventory={caps.canAccessDailyInventory}
          canViewDashboard={caps.canViewDashboard}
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
