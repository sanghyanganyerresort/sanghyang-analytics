import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string; username: string; propertyId: string | null; role: string } | null,
  loadedArgs: [] as Array<{ propertyId: string; startDate: string; endDate: string }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/vhp-report/data-loader", async () => {
  const actual = await vi.importActual<typeof import("@/lib/vhp-report/data-loader")>("@/lib/vhp-report/data-loader");
  return {
    ...actual,
    loadMarkedVhpReportInput: async (propertyId: string, startDate: string, endDate: string) => {
      state.loadedArgs.push({ propertyId, startDate, endDate });
      return { startDate, endDate } as never;
    },
  };
});
vi.mock("@/lib/vhp-report/build-pdf", () => ({
  renderMarkedVhpPdf: async () => ({
    pdf: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]), // %PDF-1.4
    stats: { registeredRids: 99 },
    pageMap: { R008: 1 },
    totalBodyPages: 80,
    totalPages: 84,
  }),
}));

import { GET } from "./route";

describe("GET /api/dashboard/export-vhp-pdf RBAC & validasi", () => {
  beforeEach(() => {
    state.user = null;
    state.loadedArgs = [];
  });

  it("menolak sesi kosong dengan HTTP 401", async () => {
    const res = await GET(new Request("http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-11-01&endDate=2026-11-30"));
    expect(res.status).toBe(401);
    expect(state.loadedArgs).toHaveLength(0);
  });

  it("menolak akun tanpa izin (gm sementara hideDashboard, awi, trian, demon, fadil, devita) dengan HTTP 403", async () => {
    for (const username of ["gm", "awi", "trian", "demon", "fadil", "devita"]) {
      state.user = { id: `u-${username}`, username, propertyId: "prop-1", role: "staff" };
      const res = await GET(
        new Request("http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-11-01&endDate=2026-11-30"),
      );
      expect(res.status, username).toBe(403);
    }
    expect(state.loadedArgs).toHaveLength(0);
  });

  it("menolak tanggal tidak valid, terbalik, atau melebihi 366 hari dengan HTTP 400", async () => {
    state.user = { id: "u-direksi", username: "direksi", propertyId: "prop-1", role: "staff" };
    const badUrls = [
      "http://localhost:3001/api/dashboard/export-vhp-pdf",
      "http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-02-30&endDate=2026-03-01",
      "http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-11-30&endDate=2026-11-01",
      "http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2025-01-01&endDate=2026-12-31",
    ];
    for (const url of badUrls) {
      const res = await GET(new Request(url));
      expect(res.status, url).toBe(400);
    }
    expect(state.loadedArgs).toHaveLength(0);
  });

  it("mengembalikan PDF binary dengan Content-Disposition & Cache-Control: no-store untuk direksi dan farras, serta menolak kukuh dan owner", async () => {
    for (const username of ["direksi", "farras"]) {
      state.user = { id: `u-${username}`, username, propertyId: "prop-1", role: "staff" };
      const res = await GET(
        new Request("http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-12-01&endDate=2026-12-08"),
      );
      expect(res.status, username).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const cd = res.headers.get("content-disposition") ?? "";
      expect(cd).toContain("VHP Report 01-12-26 - 08-12-26.pdf");
      expect(cd).not.toContain("Marked");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    }
    expect(state.loadedArgs).toHaveLength(2);
    expect(state.loadedArgs[0]).toEqual({ propertyId: "prop-1", startDate: "2026-12-01", endDate: "2026-12-08" });

    for (const removed of ["kukuh", "owner"]) {
      state.user = { id: `u-${removed}`, username: removed, propertyId: "prop-1", role: "staff" };
      const deniedRemoved = await GET(
        new Request("http://localhost:3001/api/dashboard/export-vhp-pdf?startDate=2026-12-01&endDate=2026-12-08"),
      );
      expect(deniedRemoved.status, removed).toBe(403);
    }
    expect(state.loadedArgs).toHaveLength(2);
  });

  it("next.config.ts menyertakan @sparticuz/chromium/bin untuk /api/dashboard/export-vhp-pdf di Vercel", () => {
    const nextConfigSrc = fs.readFileSync(path.resolve(process.cwd(), "next.config.ts"), "utf-8");
    expect(nextConfigSrc).toContain('"/api/dashboard/export-vhp-pdf": ["./node_modules/@sparticuz/chromium/bin/**"]');
  });
});
