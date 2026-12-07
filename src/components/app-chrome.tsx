"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { LogOut } from "lucide-react";
import { signOut } from "@/lib/actions/auth";
import { visibleNavItems } from "@/components/app-nav";
import { Bars } from "@/components/ui/bars";
import { cn } from "@/lib/utils";
import { TOPBAR_ACTIONS_ID } from "@/components/topbar-actions";

const ROLE_LABEL: Record<string, string> = { admin: "Admin", manager: "Manager", staff: "Staff" };
const DISPLAY_USERNAME: Record<string, string> = { gm: "GM", owner: "Owner" };

function formatDisplayUsername(username: string): string {
  return DISPLAY_USERNAME[username.trim().toLowerCase()] ?? username;
}

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  // WO/RAB detail and form pages belong to Daily Inventory's Engineering tab.
  if (href === "/data-sheets" && pathname.startsWith("/engineering/")) return true;
  return pathname === href || pathname.startsWith(`${href}/`);
}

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
  const roleLabel = readOnly ? "Read-only" : (ROLE_LABEL[role] ?? role);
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

/** Black rail of icons; the open page is lighter, with a lemon mark on its edge. */
export function IconRail({
  isAdmin,
  showKnowledgeGraph,
  dataSheetsOnly = false,
}: {
  isAdmin: boolean;
  showKnowledgeGraph: boolean;
  dataSheetsOnly?: boolean;
}) {
  const pathname = usePathname();
  const items = visibleNavItems({ isAdmin, showKnowledgeGraph, dataSheetsOnly });
  return (
    <nav
      aria-label="Menu utama"
      className="skeuo-pill-dark z-30 flex gap-2.5 rounded-[2.25rem] p-2.5 print:hidden max-md:justify-center md:sticky md:top-6 md:flex-col md:self-start md:p-3"
    >
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex h-14 w-14 items-center justify-center rounded-3xl",
              active ? "bg-white/20 text-white" : "text-navy-300 hover:bg-white/10 hover:text-white",
            )}
          >
            {active && <span aria-hidden className="absolute bg-lemon max-md:-bottom-2 max-md:h-1 max-md:w-6 max-md:rounded-full md:-left-3 md:h-6 md:w-1 md:rounded-r-full" />}
            <Icon className="h-6 w-6" />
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
