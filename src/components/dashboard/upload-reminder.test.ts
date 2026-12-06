import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { dataReminders } from "@/lib/dashboard/data-status";
import { needs } from "@/lib/dashboard/needs";
import { DataBanner } from "./upload-reminder";
import { NotificationBell } from "./notification-bell";

vi.mock("next/link", () => ({
  default: (props: { href: string; children: ReactNode; className?: string }) =>
    createElement("a", { href: props.href, className: props.className }, props.children),
}));

describe("DataBanner dan NotificationBell pasca-penghapusan /upload-mingguan", () => {
  it("merender peringatan VHP Cloud tanpa tautan /upload-mingguan maupun tombol unggah manual", () => {
    const reminders = dataReminders({
      today: "2026-12-06",
      meetings: [
        {
          period_start: "2026-11-01",
          period_end: "2026-11-30",
          revenue_source: "fo",
          journal_filename: "vhp_cloud_readonly:pos-journal:2026-11-01_2026-11-30",
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
          purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
          revenue_exported_at: "2026-12-06T02:29:11Z",
          journal_exported_at: "2026-12-06T02:29:11Z",
          fo_journal_exported_at: "2026-12-06T02:29:11Z",
          purchase_exported_at: "2026-12-06T02:29:11Z",
        },
        {
          period_start: "2026-12-01",
          period_end: "2026-12-05",
          revenue_source: "fo",
          journal_filename: "vhp_cloud_readonly:pos-journal:2026-12-01_2026-12-05",
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
          purchase_filename: "(Belum diunggah)",
          revenue_exported_at: "2026-12-06T02:31:20Z",
          journal_exported_at: "2026-12-06T02:31:20Z",
          fo_journal_exported_at: "2026-12-06T02:31:20Z",
        },
      ],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });

    const html = renderToStaticMarkup(createElement(DataBanner, { reminders }));
    expect(html).toContain("Sinkronisasi otomatis VHP Cloud masih menunggu data:");
    expect(html).toContain("menunggu RCV To GL");
    expect(html).not.toContain("/upload-mingguan");
    expect(html).not.toContain("Unggah manual");
    expect(html).not.toContain("Unggah sekarang");
    expect(html).not.toContain("<a ");

    const needResult = needs({ today: "2026-12-06", reminders, balance: null, waImport: undefined });
    expect(needResult.items).toHaveLength(1);
    expect(needResult.items[0].href).toBeUndefined();
    const bellHtml = renderToStaticMarkup(createElement(NotificationBell, { items: needResult.items, note: needResult.note }));
    expect(bellHtml).toContain("Notifikasi: 1 perlu dikerjakan");
    expect(bellHtml).not.toContain("/upload-mingguan");
  });

  it("merender null saat aliran VHP Cloud lengkap tanpa celah", () => {
    expect(renderToStaticMarkup(createElement(DataBanner, { reminders: null }))).toBe("");
  });
});
