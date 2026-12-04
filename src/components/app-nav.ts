// Items of the left rail and the switch that adds Knowledge Graph. Plain module (no "use client"), so the server layout
// and Pengaturan can read the cookie name while the rail itself stays a client component.
import { FileSpreadsheet, FileText, LayoutDashboard, Megaphone, Network, Settings, UploadCloud, Wrench, type LucideIcon } from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; adminOnly?: boolean };

export const KNOWLEDGE_GRAPH_HREF = "/knowledge-graph";
export const ENGINEERING_HREF = "/engineering";

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/upload-mingguan", label: "Upload Data", icon: UploadCloud },
  { href: "/data-sheets", label: "Daily Inventory", icon: FileSpreadsheet },
  // Owner, 5 Dec 2026: WO, MR, RAB, SPK, BAPP; only for accounts given Engineering access in Pengaturan.
  { href: ENGINEERING_HREF, label: "Engineering", icon: Wrench },
  { href: "/laporan-resort", label: "Laporan Resort", icon: FileText },
  { href: "/marketing", label: "Marketing", icon: Megaphone },
  { href: "/pengaturan", label: "Pengaturan", icon: Settings, adminOnly: true },
  // Owner, 27 Nov 2026: only when "Tampilkan Knowledge Graph" is on in Pengaturan, right under Pengaturan.
  { href: KNOWLEDGE_GRAPH_HREF, label: "Knowledge Graph", icon: Network },
];

/** Per-browser choice from Pengaturan; read on the server so the rail is right on the first paint. */
export const KNOWLEDGE_GRAPH_NAV_COOKIE = "sa-nav-knowledge-graph";

/** The switch writes "1" for on and "0" for off; a missing or unknown value keeps the rail as it was before. */
export const knowledgeGraphNavShown = (value: string | undefined): boolean => value === "1";

export function visibleNavItems({
  isAdmin,
  showKnowledgeGraph,
  dataSheetsOnly = false,
  showEngineering = false,
}: {
  isAdmin: boolean;
  showKnowledgeGraph: boolean;
  dataSheetsOnly?: boolean;
  showEngineering?: boolean;
}): NavItem[] {
  if (dataSheetsOnly) {
    return NAV_ITEMS.filter((item) => item.href === "/data-sheets" || (item.href === ENGINEERING_HREF && showEngineering));
  }
  return NAV_ITEMS.filter(
    (item) =>
      (!item.adminOnly || isAdmin) &&
      (item.href !== KNOWLEDGE_GRAPH_HREF || showKnowledgeGraph) &&
      (item.href !== ENGINEERING_HREF || showEngineering),
  );
}
