// Items of the left rail and the switch that adds Knowledge Graph. Plain module (no "use client"), so the server layout
// and Pengaturan can read the cookie name while the rail itself stays a client component.
import {
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  LayoutDashboard,
  Megaphone,
  Network,
  Settings,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { MARKETING_SCHEDULE_PATH, PANTAUAN_HARIAN_PATH } from "@/lib/auth/capabilities";
import {
  MY_MATERIAL_REQUESTS_HREF,
  NEW_MATERIAL_REQUEST_HREF,
  NEW_WORK_ORDER_HREF,
} from "@/lib/engineering/model";

export type NavItem = {
  href: string;
  label: string;
  /** Label singkat 1-2 kata khusus layar ponsel agar pemakai mudah membedakan tiap ikon (terutama Buat WO vs Buat MR). */
  shortLabel: string;
  icon: LucideIcon;
  adminOnly?: boolean;
  woRequest?: boolean;
  dailyMonitor?: boolean;
  marketingSchedule?: boolean;
};

export const KNOWLEDGE_GRAPH_HREF = "/knowledge-graph";

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Dashboard", shortLabel: "Dasbor", icon: LayoutDashboard },
  // Pantauan Harian: tampil di posisi teratas untuk GM (Dashboard tersembunyi) dan tepat di bawah Dashboard untuk demon, farras, trian, awi, hera (pemilik, 18 Des 2026).
  { href: PANTAUAN_HARIAN_PATH, label: "Pantauan Harian", shortLabel: "Pantauan", icon: ClipboardCheck, dailyMonitor: true },
  // Jadwal Marketing berbentuk Gantt Chart: tampil di bawah Pantauan Harian bagi semua akun kecuali Direksi (pemilik, 27 Des 2026).
  { href: MARKETING_SCHEDULE_PATH, label: "Jadwal Marketing", shortLabel: "Jadwal", icon: CalendarDays, marketingSchedule: true },
  // WO and RAB sit in this page's Engineering tab rather than a rail item of their own (owner, 7 Dec 2026).
  { href: "/data-sheets", label: "Daily Inventory", shortLabel: "Stok", icon: FileSpreadsheet },
  // Every account except read-only ones may request a WO from the left menu (owner, 10 Dec 2026).
  { href: NEW_WORK_ORDER_HREF, label: "Buat WO", shortLabel: "Buat WO", icon: Wrench, woRequest: true },
  // Every department account may create a standalone MR right under Buat WO (owner, 16 Dec 2026).
  { href: NEW_MATERIAL_REQUEST_HREF, label: "Buat MR", shortLabel: "Buat MR", icon: ClipboardList, woRequest: true },
  { href: "/laporan-resort", label: "Laporan Resort", shortLabel: "Laporan", icon: FileText },
  { href: "/marketing", label: "Marketing", shortLabel: "Marketing", icon: Megaphone },
  { href: "/pengaturan", label: "Pengaturan", shortLabel: "Akun", icon: Settings },
  // Owner, 27 Nov 2026: only when "Tampilkan Knowledge Graph" is on in Pengaturan, right under Pengaturan.
  { href: KNOWLEDGE_GRAPH_HREF, label: "Knowledge Graph", shortLabel: "Graf", icon: Network },
];

/** Per-browser choice from Pengaturan; read on the server so the rail is right on the first paint. */
export const KNOWLEDGE_GRAPH_NAV_COOKIE = "sa-nav-knowledge-graph";

/** The switch writes "1" for on and "0" for off; a missing or unknown value keeps the rail as it was before. */
export const knowledgeGraphNavShown = (value: string | undefined): boolean => value === "1";

/**
 * "Buat WO" dan "Buat MR" disembunyikan kecuali akun boleh mengajukan permintaan (fail-closed untuk akun baca-saja).
 * "Pantauan Harian" muncul bagi GM (posisi teratas) serta demon, farras, trian, awi, dan hera (`showDailyMonitorNav`).
 * Pengaturan tampil di semua akun: admin membuka penuh, akun lain hanya ubah sandi sendiri.
 */
export function visibleNavItems({
  isAdmin,
  showKnowledgeGraph,
  dataSheetsOnly = false,
  strictDataSheetsOnly = false,
  dashboardOnly = false,
  canRequestWo = false,
  canOpenDailyInventory = true,
  canViewDashboard = true,
  showDailyMonitorNav = false,
  canViewMarketingSchedule = !dashboardOnly && !strictDataSheetsOnly,
}: {
  isAdmin: boolean;
  showKnowledgeGraph: boolean;
  dataSheetsOnly?: boolean;
  strictDataSheetsOnly?: boolean;
  dashboardOnly?: boolean;
  canRequestWo?: boolean;
  canOpenDailyInventory?: boolean;
  canViewDashboard?: boolean;
  showDailyMonitorNav?: boolean;
  canViewMarketingSchedule?: boolean;
}): NavItem[] {
  if (dashboardOnly) {
    return NAV_ITEMS.filter((item) => item.href === "/" || item.href === "/pengaturan");
  }
  if (strictDataSheetsOnly) {
    return NAV_ITEMS.filter((item) => item.href === "/data-sheets" || item.href === "/pengaturan");
  }
  const keep = (item: NavItem): boolean => {
    if (item.dailyMonitor && !showDailyMonitorNav) return false;
    if (item.marketingSchedule && !canViewMarketingSchedule) return false;
    if (item.href === "/" && !canViewDashboard) return false;
    if (item.woRequest && !canRequestWo) return false;
    if (item.href === "/data-sheets" && !canOpenDailyInventory) return false;
    if (item.adminOnly && !isAdmin) return false;
    if (dataSheetsOnly) {
      return (
        Boolean(item.marketingSchedule) ||
        item.href === "/data-sheets" ||
        Boolean(item.woRequest) ||
        item.href === "/pengaturan"
      );
    }
    return item.href !== KNOWLEDGE_GRAPH_HREF || showKnowledgeGraph;
  };
  return NAV_ITEMS.filter(keep);
}

/**
 * Penanda menu aktif di bilah kiri:
 * - Halaman Buat MR & Riwayat MR menyalakan "Buat MR" (atau "Daily Inventory" bagi akun baca-saja seperti GM).
 * - Halaman Buat WO & Riwayat WO menyalakan "Buat WO" (atau "Daily Inventory" bagi akun baca-saja seperti GM).
 * - Detail pekerjaan Engineering lainnya menyalakan "Daily Inventory".
 */
export function isNavItemActive(pathname: string, href: string, canRequestWo = true): boolean {
  if (href === "/") return pathname === "/";
  const mrPage =
    pathname === NEW_MATERIAL_REQUEST_HREF ||
    pathname.startsWith(`${NEW_MATERIAL_REQUEST_HREF}/`) ||
    pathname === MY_MATERIAL_REQUESTS_HREF ||
    pathname.startsWith(`${MY_MATERIAL_REQUESTS_HREF}/`);
  const woRequestPage =
    pathname === NEW_WORK_ORDER_HREF ||
    pathname.startsWith(`${NEW_WORK_ORDER_HREF}/`) ||
    pathname.startsWith("/engineering/saya");

  if (href === NEW_MATERIAL_REQUEST_HREF) return mrPage;
  if (href === NEW_WORK_ORDER_HREF) return woRequestPage;
  if (href === "/data-sheets") {
    if (pathname === "/data-sheets" || pathname.startsWith("/data-sheets/")) return true;
    if (pathname.startsWith("/engineering/")) {
      if (!canRequestWo) return true;
      return !woRequestPage && !mrPage;
    }
    return false;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}
