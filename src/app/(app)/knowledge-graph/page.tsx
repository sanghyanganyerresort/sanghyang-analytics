import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { KnowledgeGraphView } from "@/components/knowledge-graph/knowledge-graph-view";
import {
  canAccessRestrictedMarketing,
  canAccessSettings,
  canViewDashboard,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { marketingAccess } from "@/lib/marketing/web";

export const metadata: Metadata = {
  title: "Knowledge Graph · Sanghyang Analytics",
  description:
    "Peta 3D hubungan data Sanghyang: outlet, VHP Cloud, rasio P&L, kamar, kompetitor, harga, promo, media sosial, iklan, ulasan tamu, berita kawasan, dan strategi, dengan tabel berisi data yang sama.",
};

/**
 * Restored from the old app (commit b5f68d8) inside the signed-in group: the proxy sends visitors without a session to
 * /login like every page here, and the graph API needs the same Marketing access as the Marketing page.
 */
export default async function KnowledgeGraphPage() {
  const me = await currentUser();
  if (isDataSheetsOnlyUser(me?.username)) redirect("/data-sheets");
  if (isDashboardOnlyUser(me?.username)) redirect("/");
  const refused = await marketingAccess();
  if (refused) return <p className="rounded-xl border border-cream-300 bg-white p-6 text-base text-navy-700">{await refused.text()}</p>;
  return (
    <KnowledgeGraphView
      canAccessRestrictedMarketing={canAccessRestrictedMarketing(me?.username)}
      canAccessSettings={canAccessSettings(me?.username) && me?.role === "admin"}
      canViewDashboard={canViewDashboard(me?.username)}
    />
  );
}
