import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hookState = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.slots)) {
        hookState.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookState.slots[idx] as T;
        hookState.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookState.slots[idx] as T, setState] as const;
    },
    useEffect: () => {},
    useRef: <T,>(v: T) => ({ current: v }),
    useId: () => "notif-panel-test",
    useSyncExternalStore: <T,>(_sub: () => () => void, _snap: () => T, serverSnap: () => T) => serverSnap(),
  };
});

vi.mock("next/link", () => ({
  default: (props: { href: string; children: ReactNode; className?: string }) =>
    createElement("a", { href: props.href, className: props.className }, props.children),
}));

import { dataReminders } from "@/lib/dashboard/data-status";
import { needs } from "@/lib/dashboard/needs";
import { DataBanner } from "./upload-reminder";
import { NotificationBell } from "./notification-bell";

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  const children = el.props.children as ReactNode;
  if (Array.isArray(children)) {
    for (const c of children) findElements(c, predicate, out);
  } else if (children !== undefined && children !== null) {
    findElements(children, predicate, out);
  }
  return out;
}

function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join(" ");
  if (!isValidElement(node)) return "";
  return textContent((node as ReactElement<{ children?: ReactNode }>).props.children);
}

describe("DataBanner dan NotificationBell pasca-penghapusan /upload-mingguan", () => {
  beforeEach(() => {
    hookState.slots = [];
    hookState.cursor = 0;
  });

  it("tidak memunculkan banner global maupun notifikasi lonceng saat stream harian lengkap dan hanya RCV To GL bulanan yang belum diposting", () => {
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

    expect(renderToStaticMarkup(createElement(DataBanner, { reminders }))).toBe("");
    const needResult = needs({
      today: "2026-12-06",
      reminders,
      balance: { remaining: 1_000_000, daysLeft: 4 },
      waImport: undefined,
    });
    expect(needResult.items).toHaveLength(1);
    expect(needResult.items[0].href).toBe("/marketing?bagian=google");
    expect(needResult.note).toBeNull();
  });

  it("merender peringatan VHP Cloud pada DataBanner dan dialog terbuka NotificationBell saat stream harian tertinggal tanpa tautan /upload-mingguan", () => {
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
          period_end: "2026-12-04",
          revenue_source: "fo",
          journal_filename: "vhp_cloud_readonly:pos-journal:2026-12-01_2026-12-04",
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-04",
          purchase_filename: "(Belum diunggah)",
          revenue_exported_at: "2026-12-05T02:31:20Z",
          journal_exported_at: "2026-12-05T02:31:20Z",
          fo_journal_exported_at: "2026-12-05T02:31:20Z",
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
    expect(html).toContain("F/O Journal");
    expect(html).not.toContain("menunggu RCV To GL");
    expect(html).not.toContain("/upload-mingguan");
    expect(html).not.toContain("Unggah manual");
    expect(html).not.toContain("Unggah sekarang");
    expect(html).not.toContain("<a ");

    const needResult = needs({
      today: "2026-12-06",
      reminders,
      balance: { remaining: 1_000_000, daysLeft: 4 },
      waImport: undefined,
    });
    expect(needResult.items).toHaveLength(2);
    expect(needResult.items[0].href).toBe("/marketing?bagian=google");
    expect(needResult.items[1].href).toBeUndefined();

    // Klik tombol lonceng agar dialog notifikasi benar-benar terbuka dan isi daftarnya terverifikasi.
    hookState.cursor = 0;
    let tree = NotificationBell({ items: needResult.items, note: needResult.note });
    const [toggleBtn] = findElements(tree, (el) => el.type === "button");
    expect(toggleBtn.props["aria-expanded"]).toBe(false);
    (toggleBtn.props.onClick as () => void)();

    hookState.cursor = 0;
    tree = NotificationBell({ items: needResult.items, note: needResult.note });
    const [dialog] = findElements(tree, (el) => el.props.role === "dialog");
    expect(dialog).toBeDefined();
    const dialogText = textContent(dialog);
    expect(dialogText).toContain("Sinkronisasi otomatis VHP Cloud masih menunggu data:");
    expect(dialogText).toContain("F/O Journal");
    expect(dialogText).not.toContain("menunggu RCV To GL");
    expect(dialogText).not.toContain("Unggah manual");

    const dialogLinks = findElements(dialog, (el) => typeof el.props.href === "string");
    expect(dialogLinks.map((l) => l.props.href)).toEqual(["/marketing?bagian=google"]);
    expect(dialogLinks.some((l) => l.props.href === "/upload-mingguan")).toBe(false);
  });

  it("merender peringatan merah saat sinkronisasi VHP Cloud benar-benar error", () => {
    const reminders = dataReminders({
      today: "2026-12-06",
      meetings: [],
      notConnected: [],
      vhpCloudSync: {
        status: "error",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
      },
    });
    const html = renderToStaticMarkup(createElement(DataBanner, { reminders }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Sinkronisasi otomatis VHP Cloud mengalami gangguan.");
    expect(html).not.toContain("/upload-mingguan");
  });

  it("merender null saat aliran VHP Cloud lengkap tanpa celah", () => {
    expect(renderToStaticMarkup(createElement(DataBanner, { reminders: null }))).toBe("");
  });
});
