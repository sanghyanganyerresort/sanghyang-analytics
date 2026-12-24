import { describe, expect, it } from "vitest";
import { appRoute, appRouteSectionKey, isAppRouteAllowed } from "./app-routes";
import { nodeDestinations } from "./node-panel";

describe("appRoute: links in the graph data point at pages of the old app", () => {
  it("opens Insight Pasar for old Insight Pasar and Ringkasan links, keeping the outlet", () => {
    expect(appRoute("/market-intelligence?outlet=sunset-grill")).toEqual({
      href: "/marketing?bagian=insight-pasar&outlet=sunset-grill",
      label: "Insight Pasar",
    });
    expect(appRoute("/market-intelligence")).toEqual({ href: "/marketing?bagian=insight-pasar", label: "Insight Pasar" });
    expect(appRoute("/dashboard?outlet=dspa")).toEqual({ href: "/marketing?bagian=insight-pasar&outlet=dspa", label: "Insight Pasar" });
    expect(appRoute("/dashboard")).toEqual({ href: "/marketing?bagian=insight-pasar", label: "Insight Pasar" });
  });

  it("opens the Harga view for old Untuk Direksi links, where room rates and menu prices are now", () => {
    expect(appRoute("/direksi?outlet=resort")).toEqual({
      href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
      label: "Insight Pasar · Harga",
    });
    expect(appRoute("/direksi")).toEqual({ href: "/marketing?bagian=insight-pasar&lihat=harga", label: "Insight Pasar · Harga" });
  });

  it("opens the outlet's own Media Sosial tab, which takes the outlet in lihat", () => {
    expect(appRoute("/marketing-sosmed?outlet=dbar")).toEqual({ href: "/marketing?bagian=media-sosial&lihat=dbar", label: "Media Sosial" });
    expect(appRoute("/marketing-sosmed")).toEqual({ href: "/marketing?bagian=media-sosial", label: "Media Sosial" });
  });

  it("opens the competitor list for the old gallery page, where each competitor's photos are", () => {
    expect(appRoute("/galeri-kompetitor")).toEqual({ href: "/marketing?bagian=insight-pasar&lihat=kompetitor", label: "Insight Pasar · Kompetitor" });
  });

  it("keeps links that already open a page of this app", () => {
    expect(appRoute("/")).toEqual({ href: "/", label: "Dashboard" });
    expect(appRoute("/laporan-resort")).toEqual({ href: "/laporan-resort", label: "Laporan Resort" });
    expect(appRoute("/data-sheets")).toEqual({ href: "/data-sheets", label: "Data Sheets" });
    expect(appRoute("/pengaturan")).toEqual({ href: "/pengaturan", label: "Pengaturan" });
    expect(appRoute("/marketing")).toEqual({ href: "/marketing", label: "Marketing" });
    expect(appRoute("/marketing?bagian=insight-pasar&lihat=harga&outlet=resort")).toEqual({
      href: "/marketing?bagian=insight-pasar&lihat=harga&outlet=resort",
      label: "Insight Pasar · Harga",
    });
    expect(appRoute("/marketing?bagian=insight-pasar&lihat=kompetitor")).toEqual({
      href: "/marketing?bagian=insight-pasar&lihat=kompetitor",
      label: "Insight Pasar · Kompetitor",
    });
    expect(appRoute("/marketing?bagian=tiktok")).toEqual({ href: "/marketing?bagian=tiktok", label: "TikTok Ads" });
    expect(appRoute("/marketing?bagian=strategy&outlet=resort")).toEqual({ href: "/marketing?bagian=strategy&outlet=resort", label: "Strategy" });
  });

  it("drops an outlet value that is not one of the six outlets", () => {
    expect(appRoute("/direksi?outlet=semua")).toEqual({ href: "/marketing?bagian=insight-pasar&lihat=harga", label: "Insight Pasar · Harga" });
  });

  it("maps /engineering and /marketing?bagian=iklan views accurately", () => {
    expect(appRoute("/engineering")).toEqual({ href: "/engineering", label: "Engineering" });
    expect(appRoute("/marketing?bagian=iklan&lihat=google")).toEqual({ href: "/marketing?bagian=iklan&lihat=google", label: "Google Ads" });
    expect(appRoute("/marketing?bagian=iklan&lihat=tiktok")).toEqual({ href: "/marketing?bagian=iklan&lihat=tiktok", label: "TikTok Ads" });
    expect(appRoute("/marketing?bagian=iklan&lihat=meta")).toEqual({ href: "/marketing?bagian=iklan&lihat=meta", label: "TikTok Ads" });
  });

  it("preserves all 5 distinct Marketing tabs in NodePanel destinations without collapsing on /marketing pathname", () => {
    expect(appRouteSectionKey("/marketing?bagian=insight-pasar&outlet=resort")).not.toBe(
      appRouteSectionKey("/marketing?bagian=insight-pasar&lihat=harga"),
    );
    const pages = nodeDestinations({
      href: "/marketing?bagian=insight-pasar&outlet=resort",
      modules: [
        "operasional",
        "dashboard",
        "direksi",
        "market-intelligence",
        "galeri-kompetitor",
        "marketing-sosmed",
        "omset-strategi",
      ],
    });
    expect(pages.map((p) => p.href)).toEqual([
      "/marketing?bagian=insight-pasar&outlet=resort",
      "/",
      "/laporan-resort",
      "/marketing?bagian=insight-pasar&lihat=harga",
      "/marketing?bagian=insight-pasar&lihat=kompetitor",
      "/marketing?bagian=media-sosial",
      "/marketing?bagian=strategy",
    ]);
  });

  it("normalizes legacy ads sections (google, tiktok, meta) to canonical /marketing|iklan|* keys", () => {
    expect(appRouteSectionKey("/marketing?bagian=google")).toBe("/marketing|iklan|google");
    expect(appRouteSectionKey("/marketing?bagian=iklan&lihat=google")).toBe("/marketing|iklan|google");
    expect(appRouteSectionKey("/marketing?bagian=iklan")).toBe("/marketing|iklan|google");
    expect(appRouteSectionKey("/marketing?bagian=tiktok")).toBe("/marketing|iklan|tiktok");
    expect(appRouteSectionKey("/marketing?bagian=iklan&lihat=tiktok")).toBe("/marketing|iklan|tiktok");
    expect(appRouteSectionKey("/marketing?bagian=meta")).toBe("/marketing|iklan|tiktok");
    expect(appRouteSectionKey("/marketing?bagian=iklan&lihat=meta")).toBe("/marketing|iklan|tiktok");

    const pages = nodeDestinations({
      href: "/marketing?bagian=iklan&lihat=google",
      modules: ["operasional", "marketing-sosmed", "omset-strategi"],
    });
    expect(pages.map((p) => p.href)).toEqual([
      "/marketing?bagian=iklan&lihat=google",
      "/",
      "/marketing?bagian=media-sosial",
      "/marketing?bagian=strategy",
    ]);
  });

  it("filters restricted Marketing and /pengaturan links per user capabilities", () => {
    const targetNode = {
      href: "/pengaturan",
      modules: ["operasional", "omset-strategi", "dashboard"] as (
        | "operasional"
        | "omset-strategi"
        | "dashboard"
      )[],
    };

    // farras / demon / fadil (admin)
    expect(nodeDestinations(targetNode, { canAccessRestrictedMarketing: true, canAccessSettings: true }).map((p) => p.href)).toEqual([
      "/pengaturan",
      "/",
      "/marketing?bagian=strategy",
      "/laporan-resort",
    ]);

    // gm / owner / direksi (read-only: boleh Marketing penuh, tidak boleh /pengaturan)
    expect(nodeDestinations(targetNode, { canAccessRestrictedMarketing: true, canAccessSettings: false }).map((p) => p.href)).toEqual([
      "/",
      "/marketing?bagian=strategy",
      "/laporan-resort",
    ]);

    // awi / trian (bukan admin dan tidak boleh tab Marketing terbatas)
    expect(nodeDestinations(targetNode, { canAccessRestrictedMarketing: false, canAccessSettings: false }).map((p) => p.href)).toEqual([
      "/",
      "/laporan-resort",
    ]);

    expect(isAppRouteAllowed("/marketing?bagian=insight-pasar&lihat=kompetitor", { canAccessRestrictedMarketing: false })).toBe(false);
    expect(isAppRouteAllowed("/marketing?bagian=insight-pasar&lihat=berita", { canAccessRestrictedMarketing: false })).toBe(false);
    expect(isAppRouteAllowed("/marketing?bagian=iklan&lihat=tiktok", { canAccessRestrictedMarketing: false })).toBe(false);
    expect(isAppRouteAllowed("/marketing?bagian=strategy", { canAccessRestrictedMarketing: false })).toBe(false);
    expect(isAppRouteAllowed("/marketing?bagian=media-sosial&lihat=resort", { canAccessRestrictedMarketing: false })).toBe(true);
    expect(isAppRouteAllowed("/marketing?bagian=insight-pasar&lihat=harga", { canAccessRestrictedMarketing: false })).toBe(true);
    expect(isAppRouteAllowed("/pengaturan", { canAccessSettings: false })).toBe(false);
    expect(isAppRouteAllowed("/", { canViewDashboard: false })).toBe(false);
    expect(isAppRouteAllowed("/?mode=range&startDate=2026-11-01&endDate=2026-11-30", { canViewDashboard: false })).toBe(false);
    expect(
      nodeDestinations(targetNode, {
        canAccessRestrictedMarketing: true,
        canAccessSettings: false,
        canViewDashboard: false,
      }).map((p) => p.href),
    ).toEqual(["/marketing?bagian=strategy", "/laporan-resort"]);
  });

  it("maps /pantauan-harian and enforces RBAC for /data-sheets, /engineering, and /pantauan-harian (e.g. fadil vs awi/gm)", () => {
    expect(appRoute("/pantauan-harian")).toEqual({ href: "/pantauan-harian", label: "Pantauan Harian" });
    expect(isAppRouteAllowed("/data-sheets", { canAccessDataSheets: false })).toBe(false);
    expect(isAppRouteAllowed("/engineering", { canAccessDataSheets: false })).toBe(false);
    expect(isAppRouteAllowed("/pantauan-harian", { canViewDailyMonitor: false })).toBe(false);
    expect(isAppRouteAllowed("/data-sheets", { canAccessDataSheets: true })).toBe(true);
    expect(isAppRouteAllowed("/pantauan-harian", { canViewDailyMonitor: true })).toBe(true);

    const opsNode = {
      href: "/data-sheets",
      modules: ["operasional", "data-sheets", "pantauan-harian", "dashboard"] as (
        | "operasional"
        | "data-sheets"
        | "pantauan-harian"
        | "dashboard"
      )[],
    };
    // fadil (marketing): tanpa /data-sheets dan tanpa /pantauan-harian
    expect(
      nodeDestinations(opsNode, {
        canAccessRestrictedMarketing: true,
        canAccessSettings: false,
        canViewDashboard: true,
        canAccessDataSheets: false,
        canViewDailyMonitor: false,
      }).map((p) => p.href),
    ).toEqual(["/", "/laporan-resort"]);

    // awi / gm / farras: menerima /data-sheets dan /pantauan-harian
    expect(
      nodeDestinations(opsNode, {
        canAccessRestrictedMarketing: true,
        canAccessSettings: false,
        canViewDashboard: true,
        canAccessDataSheets: true,
        canViewDailyMonitor: true,
      }).map((p) => p.href),
    ).toEqual(["/data-sheets", "/", "/pantauan-harian", "/laporan-resort"]);
  });
});
