import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildReportSheet } from "@/lib/dashboard/report-sheet";

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useSyncExternalStore: <T,>(_sub: () => () => void, snap: () => T) => snap(),
  };
});

vi.mock("react-dom", async () => {
  const actual = await vi.importActual<typeof import("react-dom")>("react-dom");
  return {
    ...actual,
    createPortal: (node: ReactNode) => node,
  };
});

import { ReportButton } from "./report-sheet";

describe("ReportButton printable sheet", () => {
  it("merender catatan RCV To GL bulanan dengan gaya netral (bukan amber) dan 'Belum ada data' saat totalPurchase null", () => {
    const prevDocument = (globalThis as unknown as { document?: unknown }).document;
    (globalThis as unknown as { document?: { body: object } }).document = { body: {} };
    try {
      const sheet = buildReportSheet({
        from: "2026-12-01",
        to: "2026-12-06",
        outlets: [{ outlet_name: "Front Office", revenue_amount: 150_000_000, revenue_share_pct: 100, revenue_available: true }],
        totalPurchase: null,
        purchaseGroups: [],
        suppliers: [],
        purchaseNotes: ["Pembelian VHP belum tersedia untuk tanggal 01/12/2026 dst."],
        inventory: [],
        outletItems: [],
        menuActivity: null,
      });

      const html = renderToStaticMarkup(createElement(ReportButton, { sheet }));
      expect(html).toContain("Total pembelian");
      expect(html).toContain("Belum ada data");
      expect(html).toContain("Pembelian VHP belum tersedia untuk tanggal 01/12/2026 dst.");
      expect(html).not.toContain("text-amber-800");
      expect(html).toContain("text-slate-600");
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as unknown as { document?: unknown }).document;
      } else {
        (globalThis as unknown as { document?: unknown }).document = prevDocument;
      }
    }
  });
});
