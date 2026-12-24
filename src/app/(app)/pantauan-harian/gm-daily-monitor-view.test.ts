import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { canViewDailyMonitor } from "@/lib/auth/capabilities";
import type { GmDailyMonitorData } from "@/lib/gm/daily-monitor";
import { GmDailyMonitorView } from "./gm-daily-monitor-view";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode; [k: string]: unknown }) =>
    React.createElement("a", { href, ...props }, children),
}));

function makeMonitorData(overrides: Partial<GmDailyMonitorData> = {}): GmDailyMonitorData {
  return {
    todayIso: "2026-12-18",
    periodMonth: "2026-12-01",
    vhpSync: {
      available: true,
      rawStatus: "ok",
      badgeTone: "ok",
      badgeLabel: "Aman",
      lastSyncedAt: "2026-12-18T02:17:00Z",
      businessDate: "2026-12-18",
      latestAuditDate: "2026-12-17",
      occupancy: {
        businessDate: "2026-12-18",
        inHouse: 35,
        sleepingRooms: 61,
        reservedFuture: 12,
        occupancyPct: 57.4,
      },
    },
    pakTrian: {
      missingRecipeCount: 2,
      obsoleteIngredientCount: 1,
      tempCodeCount: 1,
      totalCogsIssues: 4,
      vhpDiffCount: 1,
      missingMenus: [
        {
          deptNo: 4,
          outletName: "Sunset Grill",
          artNo: 4101,
          itemName: "Ikan Bakar Kecap",
          subgroupName: "Seafood",
          qtySold: 5,
          saleDates: ["2026-12-17"],
          reason: "missing_recipe",
          reasonLabel: "Belum ada resep",
        },
      ],
      obsoleteIngredients: [
        {
          id: "obs-1",
          itemCode: "2201010",
          itemName: "Chivas Regal 12 YO",
          unit: "Btl",
          qtyUsed: 2,
          outlets: ["DBC"],
          menuNames: ["Chivas 12 Bottle"],
          priorityKind: "minuman",
          priorityLabel: "Minuman (prioritas)",
        },
      ],
      tempCodeItems: [
        {
          id: "tmp-1",
          store: "kitchen",
          storeLabel: "Kitchen",
          itemCode: "KTW-SAUS",
          itemName: "Saus Khusus",
          sheetQty: 2,
        },
      ],
      outgoingDiscrepancies: [
        {
          key: "out-1",
          transferDate: "2026-12-15",
          fromStore: "dbc",
          toStore: "bar",
          fromStoreLabel: "DBC",
          toStoreLabel: "d'Bar Store",
          itemCode: "2201126",
          itemName: "Tequilla Jose Cuervo",
          unit: "Btl",
          manualQty: 1,
          vhpQty: 0,
          diffQty: 1,
          kind: "only_manual",
          kindLabel: "Belum diinput di VHP",
          docNos: [],
          actorUsernames: ["fadli"],
          actorLabel: "Fadli",
          summarySentence: "Fadli melakukan Outgoing manual DBC -> d'Bar Store · Tequilla Jose Cuervo (1 Btl) pada 15/12/2026, tetapi belum diinput di VHP.",
        },
      ],
    },
    purchasing: {
      hasActiveSheet: false,
      sheetName: null,
      listDate: null,
      windowStart: null,
      windowEnd: null,
      totalUniqueItems: 0,
      purchasedItemCount: 0,
      unpurchasedCount: 0,
      partialCount: 0,
      overCount: 0,
      fulfillmentRatePct: null,
      outsideDmlCount: 0,
      vhpLatestPurchaseDate: null,
      outlets: [],
      unpurchasedItems: [],
      outsideItems: [],
    },
    departments: {
      totalNegativeItems: 3,
      affectedDepartmentCount: 2,
      negativeStockDepartments: [],
      staleManualInputCount: 0,
      manualInputCompliance: [],
      woAttentionCount: 0,
      woOverdueCount: 0,
      woUrgentCount: 0,
      woUnreceivedCount: 0,
      woOpenTotalCount: 0,
      attentionWorkOrders: [],
      recentMrCount: 0,
      recentMaterialRequests: [],
    },
    guestComplaints: {
      available: true,
      errorMessage: null,
      windowDays: 30,
      items: [],
    },
    waTexts: {
      pakTrian: "*Pantauan VHP & Resep*",
      purchasing: "*Tindak Lanjut DML*",
      purchasingByOutlet: {},
      departments: "*Tindak Lanjut Departemen*",
    },
    warnings: [],
    ...overrides,
  };
}

describe("GmDailyMonitorView (/pantauan-harian)", () => {
  it("menghapus total bagian Selisih Audit Stok & Transfer dan mempertahankan Outgoing Manual, Menu Tanpa Resep, Bahan Kode Lama, serta Kode Sementara", () => {
    const html = renderToStaticMarkup(React.createElement(GmDailyMonitorView, { data: makeMonitorData() }));

    expect(html).not.toContain("Selisih Audit Stok");
    expect(html).not.toContain("Selisih Transfer &amp; Stok VHP");

    expect(html).toContain("Menu Belum Ada Resep (2)");
    expect(html).toContain("Bahan Resep Kode Lama (1)");
    expect(html).toContain("Barang berkode sementara: 1 barang");
    expect(html).toContain("Outgoing Manual Belum Masuk VHP (1)");
    expect(html).toContain("Tequilla Jose Cuervo");
    expect(html).toContain("1 Outgoing belum masuk VHP");

    // Badge tab Ke Pak Trian (VHP) = totalCogsIssues (4) + outgoingDiscrepancies (1) = 5
    expect(html).toMatch(/Ke Pak Trian \(VHP\)<\/span><span[^>]*>5<\/span>/);
  });

  it("menampilkan status tenang khusus Outgoing Manual saat 0 selisih Outgoing", () => {
    const base = makeMonitorData();
    const html = renderToStaticMarkup(
      React.createElement(GmDailyMonitorView, {
        data: {
          ...base,
          pakTrian: {
            ...base.pakTrian,
            vhpDiffCount: 0,
            outgoingDiscrepancies: [],
          },
        },
      }),
    );

    expect(html).not.toContain("Selisih Audit Stok");
    expect(html).toContain("Outgoing Manual Belum Masuk VHP (0)");
    expect(html).toContain("Semua Outgoing manual bulan berjalan sudah masuk di VHP.");
    expect(html).toMatch(/Ke Pak Trian \(VHP\)<\/span><span[^>]*>4<\/span>/);
  });

  it("memberikan akses seragam bagi semua akun pemantau Pantauan Harian (gm, demon, farras, trian, awi, hera) dan menolak akun yang dihapus", () => {
    for (const user of ["gm", "demon", "farras", "trian", "awi", "hera"]) {
      expect(canViewDailyMonitor(user), user).toBe(true);
    }
    expect(canViewDailyMonitor("kukuh")).toBe(false);
  });
});
