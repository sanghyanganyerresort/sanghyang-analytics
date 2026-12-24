import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  refusedGet: null as Response | null,
  refusedPost: null as Response | null,
  user: { id: "u-1", username: "awi", propertyId: "prop-1", role: "staff" } as {
    id: string;
    username: string;
    propertyId: string;
    role: string;
  } | null,
  weeklyReportPage: vi.fn(),
  importWaBookings: vi.fn(),
}));

vi.mock("@/lib/auth/rbac", () => ({
  fullMarketingAccess: () => Promise.resolve(state.refusedGet),
  fullMarketingMutationAccess: () => Promise.resolve(state.refusedPost),
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: () => Promise.resolve(state.user),
}));

vi.mock("@/lib/marketing/web", () => ({
  HTML_HEADERS: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
  },
  weeklyReportPage: state.weeklyReportPage,
  importWaBookings: state.importWaBookings,
}));

import { GET, POST } from "./route";

describe("GET & POST /marketing/laporan error sanitization and security headers", () => {
  beforeEach(() => {
    state.refusedGet = null;
    state.refusedPost = null;
    state.user = { id: "u-1", username: "awi", propertyId: "prop-1", role: "staff" };
    state.weeklyReportPage.mockReset();
    state.importWaBookings.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET tidak membocorkan pesan galat internal pada HTTP 500 dan menyertakan header keamanan lengkap", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.weeklyReportPage.mockRejectedValueOnce(new Error("GOOGLE_ADS_SECRET_TOKEN invalid at pg_internal_row"));

    const res = await GET(new Request("https://analytics.sanghyang.com/marketing/laporan?mode=minggu"));
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain("GOOGLE_ADS_SECRET_TOKEN");
    expect(body).not.toContain("pg_internal_row");
    expect(body).toContain("Laporan Google Ads gagal dimuat");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(errSpy).toHaveBeenCalledTimes(1);
  });

  it("POST menolak lintas origin (403) dan menyertakan header keamanan pada respons 403 maupun 303", async () => {
    const crossOrigin = await POST(
      new Request("https://analytics.sanghyang.com/marketing/laporan", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          host: "analytics.sanghyang.com",
        },
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get("cache-control")).toBe("no-store");
    expect(crossOrigin.headers.get("x-content-type-options")).toBe("nosniff");
    expect(crossOrigin.headers.get("x-robots-tag")).toContain("noindex");

    state.importWaBookings.mockResolvedValueOnce(null);
    const fd = new FormData();
    fd.set("mode", "minggu");
    const sameOriginOk = await POST(
      new Request("https://analytics.sanghyang.com/marketing/laporan", {
        method: "POST",
        headers: {
          origin: "https://analytics.sanghyang.com",
          host: "analytics.sanghyang.com",
        },
        body: fd,
      }),
    );
    expect(sameOriginOk.status).toBe(303);
    expect(sameOriginOk.headers.get("cache-control")).toBe("no-store");
    expect(sameOriginOk.headers.get("x-robots-tag")).toContain("noindex");
  });
});
