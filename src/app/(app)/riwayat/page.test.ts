import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedWeeklyMeeting } from "@/lib/actions/weekly-meeting";

const state = vi.hoisted(() => ({
  user: null as {
    id: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
    username: string;
  } | null,
  meetings: [] as SavedWeeklyMeeting[],
  redirects: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: ReactNode } & Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children),
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/actions/weekly-meeting", () => ({
  listWeeklyMeetings: async () => state.meetings,
  deleteWeeklyMeeting: async () => ({ ok: true }),
}));

import RiwayatPage from "./page";
import { MeetingsTable } from "./meetings-table";

const SAMPLE_MEETING: SavedWeeklyMeeting = {
  id: "m-nov-2026",
  meeting_date: "2026-11-30",
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  title: "VHP Cloud November 2026",
  notes: null,
  revenue_filename: "vhp_cloud_readonly:fo-turnover:2026-11-01_2026-11-30",
  purchase_filename: "vhp_cloud_readonly:receiving-gl:2026-11-01_2026-11-30",
  inventory_filename: "(Belum diunggah)",
  total_revenue: 954_571_758,
  total_purchase: 320_000_000,
  total_inventory: 0,
  purchase_to_revenue_pct: 33.5,
  inventory_to_revenue_ratio: 0,
  has_outlet_inventory: false,
  version: 1,
  created_at: "2026-11-30T23:00:00Z",
};

function findTable(node: ReactNode): ReactElement<{
  meetings: SavedWeeklyMeeting[];
  readOnly?: boolean;
  canViewDashboard?: boolean;
}> | null {
  if (!isValidElement(node)) return null;
  if (node.type === MeetingsTable) {
    return node as ReactElement<{
      meetings: SavedWeeklyMeeting[];
      readOnly?: boolean;
      canViewDashboard?: boolean;
    }>;
  }
  const children = (node.props as { children?: ReactNode }).children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findTable(child);
    if (found) return found;
  }
  return null;
}

describe("RiwayatPage & MeetingsTable tautan Dashboard sesuai canViewDashboard", () => {
  beforeEach(() => {
    state.user = null;
    state.meetings = [SAMPLE_MEETING];
    state.redirects = [];
  });

  it("membuka tautan Lihat Dashboard (/?meeting=...) untuk akun GM (baca-saja) sambil tetap menyembunyikan tombol Hapus dan menyembunyikan tautan bila canViewDashboard=false", async () => {
    state.user = {
      id: "u-gm",
      role: "staff",
      propertyId: "prop-1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "gm",
    };

    const tree = await RiwayatPage();
    const table = findTable(tree);
    expect(table).not.toBeNull();
    expect(table!.props.readOnly).toBe(true);
    expect(table!.props.canViewDashboard).toBe(true);

    const htmlHidden = renderToStaticMarkup(
      createElement(MeetingsTable, {
        meetings: [SAMPLE_MEETING],
        readOnly: true,
        canViewDashboard: false,
      }),
    );
    expect(htmlHidden).not.toContain(`/?meeting=${SAMPLE_MEETING.id}`);
    expect(htmlHidden).not.toContain('title="Lihat Dashboard"');
    expect(htmlHidden).toContain(`/api/export-meeting?meetingId=${SAMPLE_MEETING.id}`);
    expect(htmlHidden).not.toContain("Hapus");

    const htmlGm = renderToStaticMarkup(
      createElement(MeetingsTable, {
        meetings: [SAMPLE_MEETING],
        readOnly: true,
        canViewDashboard: true,
      }),
    );
    expect(htmlGm).toContain(`href="/?meeting=${SAMPLE_MEETING.id}"`);
    expect(htmlGm).toContain('title="Lihat Dashboard"');
    expect(htmlGm).not.toContain("Hapus");
  });

  it("mempertahankan tautan Lihat Dashboard (/?meeting=...) untuk akun yang tetap melihat Dashboard (farras, awi)", async () => {
    for (const username of ["farras", "awi"]) {
      state.user = {
        id: `u-${username}`,
        role: username === "farras" ? "admin" : "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      };
      const tree = await RiwayatPage();
      const table = findTable(tree);
      expect(table, username).not.toBeNull();
      expect(table!.props.readOnly, username).toBe(false);
      expect(table!.props.canViewDashboard, username).toBe(true);
    }

    const html = renderToStaticMarkup(
      createElement(MeetingsTable, {
        meetings: [SAMPLE_MEETING],
        readOnly: false,
        canViewDashboard: true,
      }),
    );
    expect(html).toContain(`href="/?meeting=${SAMPLE_MEETING.id}"`);
    expect(html).toContain('title="Lihat Dashboard"');
    expect(html).toContain(`/api/export-meeting?meetingId=${SAMPLE_MEETING.id}`);
  });
});
