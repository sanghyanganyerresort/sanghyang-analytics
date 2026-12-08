import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  receivingStatus: "ok" as "ok" | "partial" | "error" | null,
  status: "ok" as "ok" | "partial" | "error",
}));

vi.mock("@/lib/actions/weekly-meeting", () => ({
  listWeeklyMeetings: async () => [
    {
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      revenue_source: "fo",
      revenue_filename: "vhp_cloud_readonly:fo-turnover:2026-11-01_2026-11-30",
      journal_filename: "vhp_cloud_readonly:pos-journal:2026-11-01_2026-11-30",
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
    },
  ],
}));

vi.mock("@/lib/sheets/queries", () => ({
  getSyncStates: async () => [],
}));

vi.mock("@/lib/vhp-cloud/status", () => ({
  getVhpCloudSyncIndicator: async () => ({
    status: state.status,
    lastSyncedAt: "2026-12-06T02:00:00Z",
    businessDate: "2026-12-06",
    latestAuditDate: "2026-12-05",
    receivingStatus: state.receivingStatus,
    receivingLastSyncedAt: "2026-12-06T02:00:00Z",
    receivingInventoryRows: 0,
    receivingDateTo: null,
    version: 1,
    occupancySummary: null,
  }),
}));

import { DataSources } from "./data-sources";

describe("DataSources (Pengaturan -> Sumber data)", () => {
  beforeEach(() => {
    state.status = "ok";
    state.receivingStatus = "ok";
  });

  it("melabeli Pembelian VHP bersih tanpa peringatan RCV To GL saat receiving sehat", async () => {
    const html = renderToStaticMarkup(await DataSources({ propertyId: "prop-1" }));
    expect(html).toContain("Pembelian VHP");
    expect(html).not.toContain("RCV To GL");
    expect(html).toContain("1–30 Nov");
    expect(html).not.toContain("sinkronisasi gagal");
    expect(html).not.toContain("belum seimbang");
  });

  it("menampilkan catatan status pada baris Pembelian saat receivingStatus error atau partial", async () => {
    state.receivingStatus = "error";
    const errHtml = renderToStaticMarkup(await DataSources({ propertyId: "prop-1" }));
    expect(errHtml).toContain("1–30 Nov · sinkronisasi gagal");

    state.status = "partial";
    state.receivingStatus = "partial";
    const partialHtml = renderToStaticMarkup(await DataSources({ propertyId: "prop-1" }));
    expect(partialHtml).toContain("1–30 Nov · rekonsiliasi debit/kredit belum seimbang");
  });
});
