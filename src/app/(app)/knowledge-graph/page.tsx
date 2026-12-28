import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { KnowledgeGraphView } from "@/components/knowledge-graph/knowledge-graph-view";
import {
  canTriggerUnifiedSync,
  getUserCapabilities,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { marketingAccess } from "@/lib/marketing/web";

export const metadata: Metadata = {
  title: "Knowledge Graph · Sanghyang Analytics",
  description:
    "Peta 3D hubungan seluruh data internal VHP Cloud (kamar, resep/HPP, gudang Daily Inventory, GL/arsip, demografi tamu, Engineering, prediksi) dengan pasar eksternal Sanghyang (kompetitor, tarif OTA, promo, media sosial, iklan, ulasan, berita, strategi).",
};

/**
 * Restored from the old app (commit b5f68d8) inside the signed-in group: the proxy sends visitors without a session to
 * /login like every page here, and the graph API needs the same Marketing access as the Marketing page.
 */
export default async function KnowledgeGraphPage() {
  const me = await currentUser();
  if (isDataSheetsOnlyUser(me?.username) || isStrictDataSheetsOnlyUser(me?.username)) redirect("/data-sheets");
  if (isDashboardOnlyUser(me?.username)) redirect("/");
  const refused = await marketingAccess();
  if (refused) return <p className="rounded-xl border border-cream-300 bg-white p-6 text-base text-navy-700">{await refused.text()}</p>;
  const caps = getUserCapabilities(me?.username);
  return (
    <KnowledgeGraphView
      canAccessRestrictedMarketing={caps.canAccessRestrictedMarketing}
      canAccessSettings={caps.canAccessSettings && me?.role === "admin"}
      canViewDashboard={caps.canViewDashboard}
      canAccessDataSheets={caps.canAccessDailyInventory}
      canViewDailyMonitor={caps.canViewDailyMonitor}
      canViewForecast={caps.canViewForecast}
      canSyncData={canTriggerUnifiedSync(me?.username)}
    />
  );
}
