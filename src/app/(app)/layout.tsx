import { cookies } from "next/headers";
import { IconRail, TopBar } from "@/components/app-chrome";
import { KNOWLEDGE_GRAPH_NAV_COOKIE, knowledgeGraphNavShown } from "@/components/app-nav";
import { isDataSheetsOnlyUser, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { getEngAccess } from "@/lib/engineering/queries";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [me, jar] = await Promise.all([currentUser(), cookies()]);
  const dataSheetsOnly = isDataSheetsOnlyUser(me?.username);
  const readOnly = isReadOnlyUser(me?.username);
  const showKnowledgeGraph = !dataSheetsOnly && knowledgeGraphNavShown(jar.get(KNOWLEDGE_GRAPH_NAV_COOKIE)?.value);
  const showEngineering = me
    ? await getEngAccess(me).then(
        (a) => a.canView,
        // The menu item is the only thing this decides; the Engineering page reports the error itself.
        (e: Error) => {
          console.warn(`[engineering] hak menu tidak terbaca: ${e.message}`);
          return false;
        },
      )
    : false;
  return (
    <div className="skeuo-backdrop min-h-screen w-full p-2 sm:p-3 md:p-5">
      <div className="skeuo-canvas flex min-h-[calc(100vh-2.5rem)] flex-col gap-4 p-3 md:flex-row md:gap-6 md:p-5">
        <IconRail
          isAdmin={!dataSheetsOnly && !readOnly && me?.role === "admin"}
          showKnowledgeGraph={showKnowledgeGraph}
          dataSheetsOnly={dataSheetsOnly}
          showEngineering={showEngineering}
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
