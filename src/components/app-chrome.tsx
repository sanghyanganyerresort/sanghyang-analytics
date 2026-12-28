"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { LogOut } from "lucide-react";
import { signOut } from "@/lib/actions/auth";
import { isNavItemActive, visibleNavItems } from "@/components/app-nav";
import { Bars } from "@/components/ui/bars";
import { cn } from "@/lib/utils";
import { formatDisplayUsername } from "@/lib/auth/capabilities";
import { TOPBAR_ACTIONS_ID } from "@/components/topbar-actions";

const ROLE_LABEL: Record<string, string> = { admin: "Admin", manager: "Manajer", staff: "Staf" };

/** Spinner shown on the clicked nav item until the next page renders. */
function NavPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <Bars className="absolute -right-1 -top-1 h-3 w-3 text-lemon" />;
}

/** Who is signed in, and for which hotel; one quiet line above the page. */
export function TopBar({
  username,
  role,
  propertyName,
  readOnly = false,
}: {
  username: string;
  role: string;
  propertyName: string | null;
  readOnly?: boolean;
}) {
  const displayName = formatDisplayUsername(username);
  const roleLabel = readOnly ? "Hanya Lihat" : (ROLE_LABEL[role] ?? role);
  return (
    <header className="mb-5 flex items-center gap-3 print:hidden">
      <div aria-hidden className="skeuo-knob flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-bold">
        {displayName.slice(0, 1).toUpperCase() || "?"}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-base font-semibold leading-tight text-navy-900">{propertyName ?? "Sanghyang Analytics"}</p>
        <p className="truncate text-sm text-navy-600">
          Selamat datang, {displayName || "tamu"} · {roleLabel}
        </p>
      </div>
      <div id={TOPBAR_ACTIONS_ID} className="flex items-center gap-2 empty:hidden" />
      <form action={signOut}>
        <button type="submit" title="Keluar" className="skeuo-pill-light inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold">
          <LogOut className="h-4 w-4" />
          <span className="hidden sm:inline">Keluar</span>
          <span className="sr-only sm:hidden">Keluar</span>
        </button>
      </form>
    </header>
  );
}

/** Black rail of icons; desktop uses vertical rail with hover tooltip, mobile uses scrollable strip with short labels. */
export function IconRail({
  isAdmin,
  showKnowledgeGraph,
  dataSheetsOnly = false,
  strictDataSheetsOnly = false,
  dashboardOnly = false,
  canRequestWo = false,
  canOpenDailyInventory = true,
  canViewDashboard = true,
  showDailyMonitorNav = false,
  canViewMarketingSchedule,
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
}) {
  const pathname = usePathname();
  const items = visibleNavItems({
    isAdmin,
    showKnowledgeGraph,
    dataSheetsOnly,
    strictDataSheetsOnly,
    dashboardOnly,
    canRequestWo,
    canOpenDailyInventory,
    canViewDashboard,
    showDailyMonitorNav,
    canViewMarketingSchedule,
  });
  return (
    <nav
      aria-label="Menu utama"
      className="skeuo-pill-dark z-30 flex gap-1.5 rounded-[1.75rem] p-2 print:hidden max-md:w-full max-md:justify-start max-md:overflow-x-auto md:sticky md:top-6 md:flex-col md:gap-2.5 md:self-start md:rounded-[2.25rem] md:p-3"
    >
      {items.map((item) => {
        const active = isNavItemActive(pathname, item.href, canRequestWo);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-2.5 py-2 md:h-14 md:w-14 md:flex-row md:gap-0 md:rounded-3xl md:p-0",
              active ? "bg-white/20 text-white" : "text-navy-300 hover:bg-white/10 hover:text-white",
            )}
          >
            {active && (
              <span
                aria-hidden
                className="absolute bg-lemon max-md:-bottom-1.5 max-md:h-1 max-md:w-6 max-md:rounded-full md:-left-3 md:h-6 md:w-1 md:rounded-r-full"
              />
            )}
            <Icon className="h-5 w-5 md:h-6 md:w-6" />
            <span className="whitespace-nowrap text-[11px] font-semibold leading-none md:hidden">
              {item.shortLabel}
            </span>
            <span className="pointer-events-none absolute left-[72px] z-50 hidden whitespace-nowrap rounded-full bg-navy-900 px-3 py-1.5 text-sm font-semibold text-white shadow-md md:group-hover:block md:group-focus-visible:block">
              {item.label}
            </span>
            <NavPending />
          </Link>
        );
      })}
    </nav>
  );
}
