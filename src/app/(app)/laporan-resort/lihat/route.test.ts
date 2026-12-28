import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string; username: string; propertyId: string; role: string } | null,
  resortReportPage: vi.fn(),
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: () => Promise.resolve(state.user),
}));

vi.mock("@/lib/resort/resort-data", () => ({
  resortReportPage: state.resortReportPage,
}));

import { GET } from "./route";

describe("GET /laporan-resort/lihat error sanitization & security headers", () => {
  beforeEach(() => {
    state.user = { id: "u-1", username: "awi", propertyId: "prop-1", role: "staff" };
    state.resortReportPage.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("menolak sesi kosong (401) dan akun khusus gudang/Direksi (403) dengan header anti-indeks dan no-store", async () => {
    state.user = null;
    const unauth = await GET(new Request("http://localhost:3001/laporan-resort/lihat"));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store");
    expect(unauth.headers.get("x-content-type-options")).toBe("nosniff");
    expect(unauth.headers.get("x-robots-tag")).toContain("noindex");

    state.user = { id: "u-2", username: "direksi", propertyId: "prop-1", role: "staff" };
    const forbidden = await GET(new Request("http://localhost:3001/laporan-resort/lihat"));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("mengembalikan 400 untuk parameter periode tidak valid tanpa memanggil database", async () => {
    const res = await GET(new Request("http://localhost:3001/laporan-resort/lihat?mode=bebas&since=2026-12-20&until=2026-12-10"));
    expect(res.status).toBe(400);
    expect(state.resortReportPage).not.toHaveBeenCalled();
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("tidak membocorkan pesan galat internal basis data pada HTTP 500", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.resortReportPage.mockRejectedValueOnce(new Error('relation "secret_table" violates constraint pg_internal_123'));

    const res = await GET(new Request("http://localhost:3001/laporan-resort/lihat?mode=bulan&bulan=2026-12"));
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain("secret_table");
    expect(body).not.toContain("pg_internal_123");
    expect(body).toContain("Laporan Resort gagal dimuat");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(errSpy).toHaveBeenCalledTimes(1);
  });
});
