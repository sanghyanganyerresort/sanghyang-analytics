import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authState = vi.hoisted(() => ({
  user: null as { id: string; role: string; propertyId: string | null; propertyName: string | null; username: string } | null,
  meetingData: null as Record<string, unknown> | null,
  lastSheets: null as Array<{ name: string; headers: string[]; rows: unknown[][] }> | null,
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => authState.user,
}));

vi.mock("@/lib/actions/weekly-meeting", () => ({
  getWeeklyMeetingData: async () => authState.meetingData,
}));

vi.mock("@/lib/export/spreadsheet", () => ({
  buildWorkbook: async (sheets: Array<{ name: string; headers: string[]; rows: unknown[][] }>) => {
    authState.lastSheets = sheets;
    return Buffer.from("PK-xlsx-test");
  },
}));

import { GET } from "./route";

describe("GET /api/export-meeting", () => {
  beforeEach(() => {
    authState.user = null;
    authState.meetingData = null;
    authState.lastSheets = null;
  });

  it("returns 401 JSON with Cache-Control: no-store when user is not signed in", async () => {
    const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: false,
      error: "Sesi login telah berakhir. Silakan login ulang.",
    });
  });

  it("returns 200 workbook with Cache-Control: no-store for authenticated user", async () => {
    authState.user = {
      id: "user-1",
      role: "admin",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "awi",
    };
    authState.meetingData = {
      meeting: {
        title: "Minggu 1",
        meeting_date: "2026-11-23",
        period_start: "2026-11-16",
        period_end: "2026-11-22",
        total_revenue: 1000,
        total_purchase: 500,
        total_inventory: 200,
        purchase_to_revenue_pct: 50,
        inventory_to_revenue_ratio: 0.2,
      },
      outlets: [],
      suppliers: [],
      purchaseItems: [],
      inventoryItems: [],
    };

    const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  });

  it("mengosongkan Total Qty pada Top Item Pembelian dan menulis catatan arsip netral tanpa RCV To GL pada arsip lama tanpa qty fisik", async () => {
    authState.user = {
      id: "user-1",
      role: "admin",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "farras",
    };
    authState.meetingData = {
      meeting: {
        title: "VHP Cloud Auto-Sync 2026-11-01 s.d. 2026-11-30",
        meeting_date: "2026-11-30",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        total_revenue: 1_010_856_863,
        total_purchase: 332_811_460.72,
        total_inventory: 0,
        purchase_to_revenue_pct: 32.92,
        inventory_to_revenue_ratio: 0,
      },
      outlets: [],
      suppliers: [],
      purchaseItems: [
        { ingredient_code: "003316012", description: "Bath Mat", unit: "Pcs", total_qty: 1, total_amount: 7_992_000, qty_is_doc_count: true },
      ],
      inventoryItems: [],
    };

    const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
    expect(res.status).toBe(200);
    const summarySheet = authState.lastSheets?.find((s) => s.name === "Ringkasan Global");
    const itemsSheet = authState.lastSheets?.find((s) => s.name === "Top Item Pembelian");
    expect(summarySheet?.rows.some((r) => r[0] === "Catatan Pembelian" && !String(r[1]).includes("RCV To GL"))).toBe(true);
    expect(itemsSheet?.rows[0]).toEqual(["003316012", "Bath Mat", "Pcs", null, 7_992_000]);
  });

  it("mengekspor Total Qty fisik asli dan tanpa Catatan Pembelian untuk sumber VHP Cloud live (receiving-live) maupun GL terperkaya (receiving-gl-qty)", async () => {
    authState.user = {
      id: "user-1",
      role: "admin",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "farras",
    };
    for (const filename of [
      "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07",
      "vhp_cloud_readonly:receiving-gl-qty:2026-11-01_2026-11-30",
    ]) {
      authState.meetingData = {
        meeting: {
          title: "VHP Cloud Auto-Sync",
          meeting_date: "2026-12-07",
          period_start: "2026-12-01",
          period_end: "2026-12-07",
          purchase_filename: filename,
          total_revenue: 300_000_000,
          total_purchase: 61_219_604,
          total_inventory: 0,
          purchase_to_revenue_pct: 20.41,
          inventory_to_revenue_ratio: 0,
        },
        outlets: [],
        suppliers: [],
        purchaseItems: [
          { ingredient_code: "001100005", description: "Ayam Fillet", unit: "Kg", total_qty: 12.5, total_amount: 606_250 },
        ],
        inventoryItems: [],
      };
      const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
      expect(res.status).toBe(200);
      const summarySheet = authState.lastSheets?.find((s) => s.name === "Ringkasan Global");
      const itemsSheet = authState.lastSheets?.find((s) => s.name === "Top Item Pembelian");
      expect(summarySheet?.rows.some((r) => r[0] === "Catatan Pembelian")).toBe(false);
      expect(itemsSheet?.rows[0]).toEqual(["001100005", "Ayam Fillet", "Kg", 12.5, 606_250]);
    }
  });

  it("menolak akun Direksi (owner/direksi) dan devita dengan 403 no-store, serta mengizinkan gm (200)", async () => {
    authState.meetingData = {
      meeting: {
        title: "Minggu 1",
        meeting_date: "2026-11-23",
        period_start: "2026-11-16",
        period_end: "2026-11-22",
        total_revenue: 1000,
        total_purchase: 500,
        total_inventory: 200,
        purchase_to_revenue_pct: 50,
        inventory_to_revenue_ratio: 0.2,
      },
      outlets: [],
      suppliers: [],
      purchaseItems: [],
      inventoryItems: [],
    };

    for (const denied of ["owner", "direksi", "devita"]) {
      authState.user = {
        id: `u-${denied}`,
        role: "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: denied,
      };
      const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
      expect(res.status, denied).toBe(403);
      expect(res.headers.get("cache-control"), denied).toBe("no-store");
    }

    authState.user = {
      id: "u-gm",
      role: "viewer",
      propertyId: "prop-1",
      propertyName: "Sanghyang",
      username: "gm",
    };
    const gmRes = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
    expect(gmRes.status).toBe(200);
  });

  it("mengembalikan 500 tersanitasi dengan Cache-Control: no-store bila pembacaan/ekspor gagal", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      authState.user = {
        id: "u-farras",
        role: "admin",
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: "farras",
      };
      authState.meetingData = {
        meeting: {
          title: "Minggu 1",
          meeting_date: "2026-11-23",
          period_start: "2026-11-16",
          period_end: "2026-11-22",
          // Paksa galat saat toFixed() dipanggil pada field rusak untuk membuktikan jalur catch 500 tersanitasi
          total_revenue: 1000,
          total_purchase: 500,
          total_inventory: 200,
          purchase_to_revenue_pct: null,
          inventory_to_revenue_ratio: 0.2,
        },
        outlets: [],
        suppliers: [],
        purchaseItems: [],
        inventoryItems: [],
      };
      const res = await GET(new NextRequest("http://localhost:3001/api/export-meeting"));
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe("Gagal mengekspor data rapat mingguan.");
      expect(JSON.stringify(body)).not.toMatch(/toFixed|TypeError/i);
    } finally {
      errSpy.mockRestore();
    }
  });
});
