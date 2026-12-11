import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as {
    id: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
    username: string;
  } | null,
  redirects: [] as string[],
  resortReportCalls: 0,
  weeklyMeetingsQueryCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/resort/resort-data", () => ({
  resortReportPage: async () => {
    state.resortReportCalls += 1;
    return "<html>Laporan Resort</html>";
  },
}));
vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: vi.fn(),
  withCache: <T,>(fn: () => Promise<T>) => fn(),
  withPropertySupabaseCache: async <T,>(opts: { query: (supabase: unknown) => Promise<T> }) => {
    state.weeklyMeetingsQueryCalls += 1;
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
                then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
                  resolve({ data: [], error: null }),
              }),
            }),
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      }),
    };
    return opts.query(fakeSupabase);
  },
}));
vi.mock("@/app/(app)/riwayat/meetings-table", () => ({
  MeetingsTable: () => null,
}));

import LaporanResortPage from "@/app/(app)/laporan-resort/page";
import { GET as GET_LAPORAN_RESORT } from "@/app/(app)/laporan-resort/lihat/route";
import RiwayatPage from "@/app/(app)/riwayat/page";
import { getWeeklyMeetingData, listWeeklyMeetings } from "@/lib/actions/weekly-meeting";
import { marketingAccess } from "@/lib/marketing/web";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

describe("Guard halaman & API khusus Direksi (owner/direksi: hanya Dashboard / & Pengaturan ubah sandi)", () => {
  const prevMarketingProp = process.env.MARKETING_PROPERTY_ID;

  beforeEach(() => {
    process.env.MARKETING_PROPERTY_ID = PROP;
    state.user = null;
    state.redirects = [];
    state.resortReportCalls = 0;
    state.weeklyMeetingsQueryCalls = 0;
  });

  afterEach(() => {
    if (prevMarketingProp === undefined) delete process.env.MARKETING_PROPERTY_ID;
    else process.env.MARKETING_PROPERTY_ID = prevMarketingProp;
  });

  it("marketingAccess() menolak owner, direksi, dan devita dengan 403, serta meloloskan gm dan farras", async () => {
    for (const denied of ["owner", "direksi", "devita"]) {
      state.user = { id: `u-${denied}`, role: "admin", propertyId: PROP, propertyName: "Sanghyang", username: denied };
      const res = await marketingAccess();
      expect(res?.status, denied).toBe(403);
    }

    for (const allowed of ["gm", "farras", "demon", "awi"]) {
      state.user = { id: `u-${allowed}`, role: "staff", propertyId: PROP, propertyName: "Sanghyang", username: allowed };
      expect(await marketingAccess(), allowed).toBeNull();
    }
  });

  it("LaporanResortPage dan /laporan-resort/lihat mengalihkan/menolak Direksi dan devita, serta meloloskan gm", async () => {
    for (const direksi of ["owner", "direksi"]) {
      state.redirects = [];
      state.user = { id: `u-${direksi}`, role: "admin", propertyId: PROP, propertyName: "Sanghyang", username: direksi };
      await expect(LaporanResortPage(), direksi).rejects.toThrow("NEXT_REDIRECT:/");
      expect(state.redirects, direksi).toEqual(["/"]);

      const res = await GET_LAPORAN_RESORT(new Request("http://localhost:3001/laporan-resort/lihat"));
      expect(res.status, direksi).toBe(403);
    }
    expect(state.resortReportCalls).toBe(0);

    state.user = { id: "u-gm", role: "viewer", propertyId: PROP, propertyName: "Sanghyang", username: "gm" };
    const gmPage = await LaporanResortPage();
    expect(gmPage).toBeTruthy();
    const gmRes = await GET_LAPORAN_RESORT(new Request("http://localhost:3001/laporan-resort/lihat"));
    expect(gmRes.status).toBe(200);
    expect(state.resortReportCalls).toBe(1);
  });

  it("RiwayatPage mengalihkan Direksi ke / dan devita ke /data-sheets, serta tetap meloloskan gm", async () => {
    for (const direksi of ["owner", "direksi"]) {
      state.redirects = [];
      state.user = { id: `u-${direksi}`, role: "admin", propertyId: PROP, propertyName: "Sanghyang", username: direksi };
      await expect(RiwayatPage(), direksi).rejects.toThrow("NEXT_REDIRECT:/");
      expect(state.redirects, direksi).toEqual(["/"]);
    }

    state.redirects = [];
    state.user = { id: "u-devita", role: "staff", propertyId: PROP, propertyName: "Sanghyang", username: "devita" };
    await expect(RiwayatPage()).rejects.toThrow("NEXT_REDIRECT:/data-sheets");
    expect(state.redirects).toEqual(["/data-sheets"]);

    state.user = { id: "u-gm", role: "viewer", propertyId: PROP, propertyName: "Sanghyang", username: "gm" };
    const gmTree = await RiwayatPage();
    expect(gmTree).toBeTruthy();
  });

  it("getWeeklyMeetingData mengembalikan null untuk Direksi, tetapi listWeeklyMeetings tetap terbuka bagi Dashboard / Direksi", async () => {
    for (const direksi of ["owner", "direksi"]) {
      state.weeklyMeetingsQueryCalls = 0;
      state.user = { id: `u-${direksi}`, role: "viewer", propertyId: PROP, propertyName: "Sanghyang", username: direksi };
      expect(await getWeeklyMeetingData(), direksi).toBeNull();
      expect(state.weeklyMeetingsQueryCalls, `${direksi} getWeeklyMeetingData tidak boleh kueri DB`).toBe(0);

      const list = await listWeeklyMeetings();
      expect(Array.isArray(list), direksi).toBe(true);
      expect(state.weeklyMeetingsQueryCalls, `${direksi} listWeeklyMeetings wajib tetap jalan untuk Dashboard /`).toBe(1);
    }
  });
});
