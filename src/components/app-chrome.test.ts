import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
// The rail only needs an anchor per item here; Next's router context does not exist outside the app.
vi.mock("next/link", () => ({
  default: (props: { href: string; children: ReactNode; className?: string; "aria-label"?: string; "aria-current"?: "page" }) =>
    createElement(
      "a",
      { href: props.href, className: props.className, "aria-label": props["aria-label"], "aria-current": props["aria-current"] },
      props.children,
    ),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/lib/actions/auth", () => ({ signOut: async () => {} }));

import { IconRail, TopBar } from "./app-chrome";

function railLinks(props: {
  isAdmin: boolean;
  showKnowledgeGraph: boolean;
  dataSheetsOnly?: boolean;
  strictDataSheetsOnly?: boolean;
  dashboardOnly?: boolean;
  canRequestWo?: boolean;
  canOpenDailyInventory?: boolean;
  canViewDashboard?: boolean;
  showDailyMonitorNav?: boolean;
}) {
  const html = renderToStaticMarkup(createElement(IconRail, props));
  return [...html.matchAll(/<a\b[^>]*>/g)].map(([tag]) => ({
    href: tag.match(/href="([^"]*)"/)?.[1],
    label: tag.match(/aria-label="([^"]*)"/)?.[1],
    current: /aria-current="page"/.test(tag),
  }));
}

describe("IconRail Knowledge Graph item", () => {
  beforeEach(() => {
    route.pathname = "/";
  });

  it("shows Knowledge Graph right under Pengaturan, with the same tooltip text, when the switch is on", () => {
    const links = railLinks({ isAdmin: true, showKnowledgeGraph: true });
    expect(links.map((l) => l.label)).toEqual([
      "Dashboard",
      "Jadwal Marketing",
      "Daily Inventory",
      "Laporan Resort",
      "Marketing",
      "Pengaturan",
      "Knowledge Graph",
    ]);
    expect(links.map((l) => l.href)).not.toContain("/upload-mingguan");
    expect(links.at(-1)?.href).toBe("/knowledge-graph");
    const html = renderToStaticMarkup(createElement(IconRail, { isAdmin: true, showKnowledgeGraph: true }));
    expect(html).toMatch(/<span[^>]*md:group-hover:block[^>]*>Knowledge Graph<\/span>/);
  });

  it("leaves the item out when the switch is off", () => {
    const links = railLinks({ isAdmin: true, showKnowledgeGraph: false });
    expect(links.map((l) => l.href)).not.toContain("/knowledge-graph");
    expect(links.at(-1)?.label).toBe("Pengaturan");
  });

  it("marks Knowledge Graph as the open page on /knowledge-graph, like the other items", () => {
    route.pathname = "/knowledge-graph";
    const links = railLinks({ isAdmin: true, showKnowledgeGraph: true });
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Knowledge Graph"]);
  });

  it("shows ONLY Dashboard and Pengaturan in IconRail when dashboardOnly=true (Direksi)", () => {
    const links = railLinks({
      isAdmin: false,
      showKnowledgeGraph: true,
      dashboardOnly: true,
      canRequestWo: false,
    });
    expect(links.map((l) => l.href)).toEqual(["/", "/pengaturan"]);
    expect(links.map((l) => l.label)).toEqual(["Dashboard", "Pengaturan"]);
  });

  it("shows ONLY Daily Inventory and Pengaturan in IconRail when strictDataSheetsOnly=true (amy)", () => {
    route.pathname = "/data-sheets";
    const links = railLinks({
      isAdmin: true,
      showKnowledgeGraph: true,
      strictDataSheetsOnly: true,
      canRequestWo: true,
      showDailyMonitorNav: true,
    });
    expect(links.map((l) => l.href)).toEqual(["/data-sheets", "/pengaturan"]);
    expect(links.map((l) => l.label)).toEqual(["Daily Inventory", "Pengaturan"]);
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Daily Inventory"]);
  });

  it("shows Pantauan Harian right below Dashboard and Jadwal Marketing right below Pantauan Harian (demon, farras, trian, awi, hera)", () => {
    route.pathname = "/pantauan-harian";
    const links = railLinks({
      isAdmin: true,
      showKnowledgeGraph: false,
      canRequestWo: true,
      canOpenDailyInventory: true,
      canViewDashboard: true,
      showDailyMonitorNav: true,
    });
    expect(links.map((l) => l.href)).toEqual([
      "/",
      "/pantauan-harian",
      "/jadwal-marketing",
      "/data-sheets",
      "/engineering/baru",
      "/engineering/mr/baru",
      "/laporan-resort",
      "/marketing",
      "/pengaturan",
    ]);
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Pantauan Harian"]);
  });

  it("shows Pantauan Harian and Jadwal Marketing in IconRail when Dashboard is hidden", () => {
    const links = railLinks({
      isAdmin: false,
      showKnowledgeGraph: false,
      canRequestWo: false,
      canOpenDailyInventory: true,
      canViewDashboard: false,
      showDailyMonitorNav: true,
    });
    expect(links.map((l) => l.href)).toEqual(["/pantauan-harian", "/jadwal-marketing", "/data-sheets", "/laporan-resort", "/marketing", "/pengaturan"]);
    expect(links.map((l) => l.label)).toEqual(["Pantauan Harian", "Jadwal Marketing", "Daily Inventory", "Laporan Resort", "Marketing", "Pengaturan"]);
  });

  it("marks Jadwal Marketing as active on /jadwal-marketing", () => {
    route.pathname = "/jadwal-marketing";
    const links = railLinks({ isAdmin: false, showKnowledgeGraph: false, dataSheetsOnly: true, canRequestWo: true });
    expect(links.map((l) => l.href)).toEqual(["/jadwal-marketing", "/data-sheets", "/engineering/baru", "/engineering/mr/baru", "/pengaturan"]);
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Jadwal Marketing"]);
  });
});

describe("TopBar role and username display", () => {
  it("formats gm/owner cleanly with Indonesian role labels while keeping Keluar active", () => {
    const gmHtml = renderToStaticMarkup(createElement(TopBar, { username: "gm", role: "staff", propertyName: "Sanghyang", readOnly: true }));
    expect(gmHtml).toContain("Selamat datang, GM · Hanya Lihat");
    expect(gmHtml).toContain(">G</div>");
    expect(gmHtml).toContain("Keluar");

    const ownerHtml = renderToStaticMarkup(createElement(TopBar, { username: "owner", role: "staff", propertyName: "Sanghyang", readOnly: true }));
    expect(ownerHtml).toContain("Selamat datang, Direksi · Hanya Lihat");
    expect(ownerHtml).toContain(">D</div>");

    const direksiHtml = renderToStaticMarkup(createElement(TopBar, { username: "direksi", role: "staff", propertyName: "Sanghyang", readOnly: true }));
    expect(direksiHtml).toContain("Selamat datang, Direksi · Hanya Lihat");
    expect(direksiHtml).toContain(">D</div>");

    const staffHtml = renderToStaticMarkup(createElement(TopBar, { username: "awi", role: "staff", propertyName: "Sanghyang" }));
    expect(staffHtml).toContain("Selamat datang, awi · Staf");
  });
});
