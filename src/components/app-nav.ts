// Items of the left rail and the switch that adds Knowledge Graph. Plain module (no "use client"), so the server layout
// and Pengaturan can read the cookie name while the rail itself stays a client component.
import { FileSpreadsheet, FileText, LayoutDashboard, Megaphone, Network, Settings, Wrench, type LucideIcon } from "lucide-react";
import { PASSWORD_SETTINGS_HREF } from "@/lib/auth/capabilities";
import { NEW_WORK_ORDER_HREF } from "@/lib/engineering/model";

export type NavItem = { href: string; label: string; icon: LucideIcon; adminOnly?: boolean; woRequest?: boolean };

export const KNOWLEDGE_GRAPH_HREF = "/knowledge-graph";

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  // WO and RAB sit in this page's Engineering tab rather than a rail item of their own (owner, 7 Dec 2026).
  { href: "/data-sheets", label: "Daily Inventory", icon: FileSpreadsheet },
  // Every account except read-only ones may request a WO, including Daily-Inventory-only ones (owner, 10 Dec 2026).
  { href: NEW_WORK_ORDER_HREF, label: "Buat WO", icon: Wrench, woRequest: true },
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

/**
 * "Buat WO" stays hidden unless the caller says the account may request one (fail-closed for read-only accounts).
 * Pengaturan opens the full admin page for admins; every other signed-in account gets the same rail item pointing
 * straight at "Ganti kata sandi" (owner, 11 Dec 2026). Accounts without a store (Marketing) have no Daily Inventory.
 */
export function visibleNavItems({
  isAdmin,
  showKnowledgeGraph,
  dataSheetsOnly = false,
  canRequestWo = false,
  canOpenDailyInventory = true,
  canChangePassword = false,
}: {
  isAdmin: boolean;
  showKnowledgeGraph: boolean;
  dataSheetsOnly?: boolean;
  canRequestWo?: boolean;
  canOpenDailyInventory?: boolean;
  canChangePassword?: boolean;
}): NavItem[] {
  const settings = (item: NavItem): NavItem[] => {
    if (isAdmin) return [item];
    return canChangePassword ? [{ ...item, href: PASSWORD_SETTINGS_HREF }] : [];
  };
  const keep = (item: NavItem): NavItem[] => {
    if (item.woRequest && !canRequestWo) return [];
    if (item.href === "/data-sheets" && !canOpenDailyInventory) return [];
    if (item.adminOnly) return settings(item);
    if (dataSheetsOnly) return item.href === "/data-sheets" || item.woRequest ? [item] : [];
    if (item.href === KNOWLEDGE_GRAPH_HREF && !showKnowledgeGraph) return [];
    return [item];
  };
  return NAV_ITEMS.flatMap(keep);
}

/** Rail highlight: WO request pages light up "Buat WO"; other WO/RAB pages belong to Daily Inventory's Engineering tab. */
export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  const woRequestPage = pathname === NEW_WORK_ORDER_HREF || pathname.startsWith(`${NEW_WORK_ORDER_HREF}/`) || pathname.startsWith("/engineering/saya");
  if (href === NEW_WORK_ORDER_HREF) return woRequestPage;
  if (href === "/data-sheets" && pathname.startsWith("/engineering/") && !woRequestPage) return true;
  return pathname === href || pathname.startsWith(`${href}/`);
}
