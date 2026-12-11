import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  syncAllSheets: vi.fn(),
  triggerVhpCloudSyncForDataSheets: vi.fn(),
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
  queueRow: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: mocks.queueRow, error: null }) }),
      }),
    }),
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));

vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: mocks.invalidateTags,
}));

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: mocks.clearKnowledgeGraphGroundingMemo,
}));

vi.mock("@/lib/sheets/sync", () => ({
  syncAllSheets: mocks.syncAllSheets,
}));

vi.mock("@/lib/vhp-cloud/sync-trigger", () => ({
  triggerVhpCloudSyncForDataSheets: mocks.triggerVhpCloudSyncForDataSheets,
}));

import { dataPullQueueStatus, syncSheetsNow } from "./sheets";

function asUser(username: string) {
  mocks.currentUser.mockResolvedValue({ id: `u-${username}`, role: "staff", propertyId: "prop-1", username });
}

function rpcCallsNamed(name: string) {
  return mocks.rpc.mock.calls.filter(([fn]) => fn === name);
}

describe("syncSheetsNow server action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockReset();
    mocks.syncAllSheets.mockReset();
    mocks.queueRow = null;
    process.env.SHEETS_PROPERTY_ID = "prop-1";
    mocks.triggerVhpCloudSyncForDataSheets.mockResolvedValue({
      result: {
        source: "vhp_cloud",
        label: "Stok & Transaksi VHP Cloud",
        status: "changed",
        message: "Penarikan VHP Cloud dimulai di latar.",
      },
      vhpSync: { state: "queued", beforeLastSyncedAt: "2026-12-10T04:01:00Z" },
    });
  });

  it("menolak akun tanpa Daily Inventory (fadil) dan akun baca-saja (gm) tanpa menyentuh antrean", async () => {
    for (const blocked of ["fadil", "gm"]) {
      asUser(blocked);
      const res = await syncSheetsNow();
      expect(res.ok, blocked).toBe(false);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.syncAllSheets).not.toHaveBeenCalled();
    expect(mocks.triggerVhpCloudSyncForDataSheets).not.toHaveBeenCalled();
  });

  it("mengizinkan semua akun Daily Inventory, termasuk departemen dan Engineering, menarik data", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started" } : { state: "done" },
      error: null,
    }));
    const users = ["trian", "demon", "farras", "awi", "devita", "gita", "ajo", "ridwan", "staf_baru"];
    for (const username of users) {
      asUser(username);
      mocks.syncAllSheets.mockResolvedValueOnce([{ source: "dml", label: "DML", status: "unchanged", message: "ok" }]);
      const res = await syncSheetsNow();
      expect(res.ok, username).toBe(true);
      if (res.ok && !res.queued) {
        expect(res.results.some((r) => r.source === "vhp_cloud")).toBe(true);
        expect(res.vhpSync.state).toBe("queued");
      } else {
        throw new Error(`${username} seharusnya langsung menarik, bukan mengantre`);
      }
    }
    expect(mocks.syncAllSheets).toHaveBeenCalledTimes(users.length);
    expect(rpcCallsNamed("data_pull_begin")[0][1]).toEqual({ p_property: "prop-1", p_username: "trian" });
  });

  it("hanya menampilkan baris hasil bagian yang boleh dibuka akun itu, ditambah VHP Cloud", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started" } : { state: "done" },
      error: null,
    }));
    for (const [username, expected] of [
      ["ajo", ["vhp_cloud"]],
      ["trian", ["dml", "vhp_cloud"]],
    ] as const) {
      asUser(username);
      mocks.syncAllSheets.mockResolvedValueOnce([{ source: "dml", label: "DML", status: "changed", message: "2 sheet diperbarui dari 9" }]);
      const res = await syncSheetsNow();
      if (!res.ok || res.queued) throw new Error(`${username} seharusnya langsung menarik`);
      expect(res.results.map((r) => r.source), username).toEqual(expected);
    }
  });

  it("memasukkan tekanan ke antrean tanpa menarik bila akun lain sedang menarik", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { state: "queued", running_by: "ridwan" }, error: null });
    asUser("ajo");
    const res = await syncSheetsNow();
    expect(res).toMatchObject({ ok: true, queued: true, runningBy: "Ridwan Yusuf" });
    expect(mocks.syncAllSheets).not.toHaveBeenCalled();
    expect(rpcCallsNamed("data_pull_finish")).toHaveLength(0);
  });

  it("menarik ulang untuk akun yang mengantre lalu melepas kunci, paling banyak tiga putaran", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started" } : { state: "rerun" },
      error: null,
    }));
    mocks.syncAllSheets.mockResolvedValue([]);
    asUser("gita");
    const res = await syncSheetsNow();
    expect(res.ok).toBe(true);
    expect(mocks.syncAllSheets).toHaveBeenCalledTimes(3);
    expect(rpcCallsNamed("data_pull_finish").map(([, args]) => args.p_allow_rerun)).toEqual([true, true, false]);
  });

  it("melepas kunci bila tarikan gagal agar akun yang mengantre tidak menunggu", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started" } : { state: "done" },
      error: null,
    }));
    mocks.syncAllSheets.mockRejectedValueOnce(new Error("Google Sheets tidak bisa diunduh"));
    asUser("yudi");
    const res = await syncSheetsNow();
    expect(res).toEqual({ ok: false, error: "Google Sheets tidak bisa diunduh" });
    expect(rpcCallsNamed("data_pull_finish").map(([, args]) => args.p_allow_rerun)).toEqual([false]);
  });

  it("melaporkan status antrean dengan nama tampilan akun yang sedang menarik", async () => {
    mocks.queueRow = { running_since: new Date().toISOString(), running_by: "ridwan", pending: true };
    asUser("ajo");
    expect(await dataPullQueueStatus()).toEqual({
      ok: true,
      status: { running: true, runningBy: "Ridwan Yusuf", pending: true },
    });
    // A pull that has held the lock past the lease counts as stuck, so the waiting account presses again itself.
    mocks.queueRow = { running_since: new Date(Date.now() - 300_000).toISOString(), running_by: "ridwan", pending: true };
    expect(await dataPullQueueStatus()).toMatchObject({ ok: true, status: { running: false, pending: true } });
    mocks.queueRow = null;
    expect(await dataPullQueueStatus()).toEqual({
      ok: true,
      status: { running: false, runningBy: null, pending: false },
    });
  });
});
