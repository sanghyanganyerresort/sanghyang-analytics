import { isRestrictedMarketingQuery } from "@/lib/auth/capabilities";
import { OUTLET_KEYS, type OutletKey } from "@/lib/marketing/market-intelligence-types";

export type AppRoute = { href: string; label: string };
export type RouteAccess = {
  canAccessRestrictedMarketing?: boolean;
  canAccessSettings?: boolean;
  canViewDashboard?: boolean;
  canAccessDataSheets?: boolean;
  canViewDailyMonitor?: boolean;
};

const isOutlet = (value: string | null): value is OutletKey => value !== null && (OUTLET_KEYS as readonly string[]).includes(value);

function insightPasar(view: "harga" | "kompetitor" | null, outlet: string | null): AppRoute {
  const params = new URLSearchParams({ bagian: "insight-pasar" });
  if (view) params.set("lihat", view);
  if (isOutlet(outlet)) params.set("outlet", outlet);
  const label = view === "harga" ? "Insight Pasar · Harga" : view === "kompetitor" ? "Insight Pasar · Kompetitor" : "Insight Pasar";
  return { href: `/marketing?${params.toString()}`, label };
}

const CURRENT_LABEL: Record<string, string> = {
  "insight-pasar": "Insight Pasar",
  "media-sosial": "Media Sosial",
  iklan: "Google Ads",
  strategy: "Strategy",
  google: "Google Ads",
  tiktok: "TikTok Ads",
  meta: "TikTok Ads",
};

/**
 * Kunci bagian/tab kanonis suatu tautan aplikasi agar `NodePanel` tidak menggabungkan semua
 * sub-tab `/marketing?bagian=...` (Insight Pasar, Harga, Kompetitor, Media Sosial, Strategy)
 * menjadi satu tautan tunggal hanya karena pathname-nya sama-sama `/marketing`.
 */
export function appRouteSectionKey(href: string): string {
  const canonical = appRoute(href).href;
  const url = new URL(canonical, "http://app.invalid");
  if (url.pathname !== "/marketing") return url.pathname;
  const section = url.searchParams.get("bagian") ?? "insight-pasar";
  const view = url.searchParams.get("lihat") ?? "";
  if (section === "insight-pasar" && (view === "harga" || view === "kompetitor" || view === "kata-tamu" || view === "promo" || view === "berita")) {
    return `/marketing|${section}|${view}`;
  }
  if (section === "iklan") {
    return `/marketing|iklan|${view === "tiktok" || view === "meta" ? "tiktok" : "google"}`;
  }
  if (section === "google") {
    return "/marketing|iklan|google";
  }
  if (section === "tiktok" || section === "meta") {
    return "/marketing|iklan|tiktok";
  }
  return `/marketing|${section}|`;
}

/**
 * Page in this app for a link in the graph data. The graph API still names the pages of the app before ADR-014
 * (/dashboard, /direksi, /market-intelligence, /marketing-sosmed, /galeri-kompetitor), which no longer exist: their
 * content now sits in Marketing, and "halaman Untuk Direksi" became Insight Pasar · Harga (see sanitizeStrategyText).
 */
export function appRoute(href: string): AppRoute {
  const url = new URL(href, "http://app.invalid");
  const outlet = url.searchParams.get("outlet");
  switch (url.pathname) {
    case "/market-intelligence":
    case "/dashboard":
      return insightPasar(null, outlet);
    case "/direksi":
      return insightPasar("harga", outlet);
    case "/galeri-kompetitor":
      return insightPasar("kompetitor", outlet);
    case "/marketing-sosmed":
      return { href: isOutlet(outlet) ? `/marketing?bagian=media-sosial&lihat=${outlet}` : "/marketing?bagian=media-sosial", label: "Media Sosial" };
    case "/":
      return { href, label: "Dashboard" };
    case "/laporan-resort":
      return { href, label: "Laporan Resort" };
    case "/data-sheets":
      return { href, label: "Data Sheets" };
    case "/pantauan-harian":
      return { href, label: "Pantauan Harian" };
    case "/engineering":
      return { href, label: "Engineering" };
    case "/pengaturan":
      return { href, label: "Pengaturan" };
    case "/marketing": {
      const section = url.searchParams.get("bagian");
      const view = url.searchParams.get("lihat");
      if (section === "insight-pasar" && view === "harga") {
        return { href, label: "Insight Pasar · Harga" };
      }
      if (section === "insight-pasar" && view === "kompetitor") {
        return { href, label: "Insight Pasar · Kompetitor" };
      }
      if (section === "insight-pasar" && view === "berita") {
        return { href, label: "Insight Pasar · Berita" };
      }
      if (section === "insight-pasar" && view === "kata-tamu") {
        return { href, label: "Insight Pasar · Kata Tamu" };
      }
      if (section === "insight-pasar" && view === "promo") {
        return { href, label: "Insight Pasar · Promo & Event" };
      }
      if (section === "iklan") {
        return { href, label: view === "tiktok" || view === "meta" ? "TikTok Ads" : "Google Ads" };
      }
      return { href, label: (section && CURRENT_LABEL[section]) || "Marketing" };
    }
    default:
      return { href, label: "Halaman terkait" };
  }
}

/**
 * Memastikan tautan tujuan dari Knowledge Graph menghormati izin akun yang sedang masuk
 * (mis. `/pengaturan` hanya untuk admin, serta tab Kompetitor/Berita/Iklan/Strategy hanya untuk pemilik izin Marketing penuh).
 */
export function isAppRouteAllowed(href: string, access: RouteAccess = {}): boolean {
  const {
    canAccessRestrictedMarketing = true,
    canAccessSettings = true,
    canViewDashboard = true,
    canAccessDataSheets = true,
    canViewDailyMonitor = true,
  } = access;
  const canonical = appRoute(href).href;
  const url = new URL(canonical, "http://app.invalid");
  if (url.pathname === "/") {
    return canViewDashboard;
  }
  if (url.pathname === "/data-sheets" || url.pathname.startsWith("/data-sheets/")) {
    return canAccessDataSheets;
  }
  if (url.pathname === "/engineering" || url.pathname.startsWith("/engineering/")) {
    return canAccessDataSheets;
  }
  if (url.pathname === "/pantauan-harian" || url.pathname.startsWith("/pantauan-harian/")) {
    return canViewDailyMonitor;
  }
  if (url.pathname === "/pengaturan" || url.pathname.startsWith("/pengaturan/")) {
    return canAccessSettings;
  }
  if (url.pathname === "/marketing") {
    const query: Record<string, string> = {};
    for (const [k, v] of url.searchParams.entries()) {
      query[k] = v;
    }
    if (isRestrictedMarketingQuery(query)) {
      return canAccessRestrictedMarketing;
    }
  }
  return true;
}
