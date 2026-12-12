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

  it("menolak akun tanpa Daily Inventory (fadil) dan akun baca-saja (gm, owner, direksi) tanpa menyentuh antrean", async () => {
    for (const blocked of ["fadil", "gm", "owner", "direksi"]) {
      asUser(blocked);
      const res = await syncSheetsNow();
      expect(res.ok, blocked).toBe(false);
      const statusRes = await dataPullQueueStatus();
      expect(statusRes.ok, `status ${blocked}`).toBe(false);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.syncAllSheets).not.toHaveBeenCalled();
    expect(mocks.triggerVhpCloudSyncForDataSheets).not.toHaveBeenCalled();
  });

  it("mengizinkan semua akun Daily Inventory, termasuk departemen dan Engineering, menarik data dengan fencing token", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started", lease_token: "tok-1" } : { state: "done" },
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
    expect(rpcCallsNamed("data_pull_finish")[0][1]).toEqual({
      p_property: "prop-1",
      p_allow_rerun: true,
      p_lease_token: "tok-1",
      p_succeeded: true,
      p_error: null,
      p_vhp_sync: {
        state: "queued",
        runId: null,
        beforeRunId: null,
        beforeLastSyncedAt: "2026-12-10T04:01:00Z",
      },
    });
  });

  it("hanya menampilkan baris hasil bagian yang boleh dibuka akun itu, ditambah VHP Cloud", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started", lease_token: "tok-2" } : { state: "done" },
      error: null,
    }));
    for (const [username, expected] of [
      ["ajo", ["vhp_cloud"]],
      ["trian", ["dml", "vhp_cloud"]],
      ["awi", ["dml", "vhp_cloud"]],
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
      data: fn === "data_pull_begin" ? { state: "started", lease_token: "tok-3" } : { state: "rerun" },
      error: null,
    }));
    mocks.syncAllSheets.mockResolvedValue([]);
    asUser("gita");
    const res = await syncSheetsNow();
    expect(res.ok).toBe(true);
    expect(mocks.syncAllSheets).toHaveBeenCalledTimes(3);
    expect(rpcCallsNamed("data_pull_finish").map(([, args]) => args.p_allow_rerun)).toEqual([true, true, false]);
  });

  it("melepas kunci dengan p_succeeded=false dan token lease saat tarikan gagal, serta tidak menutupi galat utama bila RPC unlock gagal", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "data_pull_begin") return { data: { state: "started", lease_token: "tok-fail" }, error: null };
      throw new Error("Koneksi DB terputus saat unlock");
    });
    mocks.syncAllSheets.mockRejectedValueOnce(new Error("Google Sheets tidak bisa diunduh"));
    asUser("yudi");
    const res = await syncSheetsNow();
    expect(res).toEqual({ ok: false, error: "Google Sheets tidak bisa diunduh" });
    expect(rpcCallsNamed("data_pull_finish")[0][1]).toEqual({
      p_property: "prop-1",
      p_allow_rerun: false,
      p_lease_token: "tok-fail",
      p_succeeded: false,
      p_error: "Google Sheets tidak bisa diunduh",
      p_vhp_sync: null,
    });
  });

  it("melaporkan p_succeeded=false ke data_pull_finish ketika pullOnce mengembalikan error non-throwing (VHP Cloud atau DML gagal) agar antrean akun lain tidak mendapat sukses palsu", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started", lease_token: "tok-err" } : { state: "failed", pending: true },
      error: null,
    }));
    mocks.syncAllSheets.mockResolvedValueOnce([{ source: "dml", label: "DML", status: "unchanged", message: "ok" }]);
    mocks.triggerVhpCloudSyncForDataSheets.mockResolvedValueOnce({
      result: {
        source: "vhp_cloud",
        label: "Stok & Transaksi VHP Cloud",
        status: "error",
        message: "GitHub Actions gagal dipicu (HTTP 502).",
      },
      vhpSync: { state: "error", beforeLastSyncedAt: "2026-12-10T04:01:00Z" },
    });
    asUser("ajo");
    const res = await syncSheetsNow();
    expect(res.ok).toBe(true);
    if (res.ok && !res.queued) {
      expect(res.vhpSync.state).toBe("error");
      expect(res.results[0].status).toBe("error");
    }
    expect(rpcCallsNamed("data_pull_finish")).toHaveLength(1);
    expect(rpcCallsNamed("data_pull_finish")[0][1]).toEqual({
      p_property: "prop-1",
      p_allow_rerun: false,
      p_lease_token: "tok-err",
      p_succeeded: false,
      p_error: "Stok & Transaksi VHP Cloud: GitHub Actions gagal dipicu (HTTP 502).",
      p_vhp_sync: null,
    });
  });

  it("meneruskan recentDispatch ke putaran rerun agar tidak men-dispatch workflow VHP Cloud ganda saat GitHub API belum mengindeks run baru", async () => {
    let finishCalls = 0;
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "data_pull_begin") return { data: { state: "started", lease_token: "tok-rr" }, error: null };
      finishCalls += 1;
      return { data: { state: finishCalls === 1 ? "rerun" : "done" }, error: null };
    });
    mocks.syncAllSheets.mockResolvedValue([]);
    mocks.triggerVhpCloudSyncForDataSheets
      .mockResolvedValueOnce({
        result: { source: "vhp_cloud", label: "VHP", status: "changed", message: "dimulai" },
        vhpSync: { state: "queued", beforeRunId: 500, beforeLastSyncedAt: "2026-12-10T04:01:00Z" },
      })
      .mockResolvedValueOnce({
        result: { source: "vhp_cloud", label: "VHP", status: "unchanged", message: "ikut run baru" },
        vhpSync: { state: "queued", beforeRunId: 500, beforeLastSyncedAt: "2026-12-10T04:01:00Z" },
      });

    asUser("ajo");
    const res = await syncSheetsNow();
    expect(res.ok).toBe(true);
    expect(mocks.triggerVhpCloudSyncForDataSheets).toHaveBeenCalledTimes(2);
    expect(mocks.triggerVhpCloudSyncForDataSheets.mock.calls[0][1]).toBeUndefined();
    expect(mocks.triggerVhpCloudSyncForDataSheets.mock.calls[1][1]).toMatchObject({
      recentDispatch: {
        beforeRunId: 500,
        beforeLastSyncedAt: "2026-12-10T04:01:00Z",
      },
    });
  });

  it("berhenti bersih bila data_pull_finish melaporkan stale_lease (kunci sudah diambil alih sesi baru)", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "data_pull_begin" ? { state: "started", lease_token: "tok-old" } : { state: "stale_lease" },
      error: null,
    }));
    mocks.syncAllSheets.mockResolvedValueOnce([]);
    asUser("ridwan");
    const res = await syncSheetsNow();
    expect(res.ok).toBe(true);
    expect(mocks.syncAllSheets).toHaveBeenCalledTimes(1);
  });

  it("melaporkan status antrean dengan nama tampilan akun yang sedang menarik serta konteks lastVhpSync yang masih segar", async () => {
    mocks.queueRow = {
      running_since: new Date().toISOString(),
      running_by: "ridwan",
      pending: true,
      last_finished_at: null,
      last_vhp_sync: null,
    };
    asUser("ajo");
    expect(await dataPullQueueStatus()).toEqual({
      ok: true,
      status: { running: true, runningBy: "Ridwan Yusuf", pending: true, lastVhpSync: null },
    });
    // Selesai baru saja dengan dispatch VHP Cloud: lastVhpSync disertakan agar akun antrean tetap menunggu run baru meski GitHub API terlambat mengindeks.
    mocks.queueRow = {
      running_since: null,
      running_by: null,
      pending: false,
      last_finished_at: new Date().toISOString(),
      last_vhp_sync: { state: "queued", runId: null, beforeRunId: 500, beforeLastSyncedAt: "2026-12-12T03:00:00Z" },
    };
    expect(await dataPullQueueStatus()).toEqual({
      ok: true,
      status: {
        running: false,
        runningBy: null,
        pending: false,
        lastVhpSync: { state: "queued", runId: null, beforeRunId: 500, beforeLastSyncedAt: "2026-12-12T03:00:00Z" },
      },
    });
    // A pull that has held the lock past the lease counts as stuck, so the waiting account presses again itself.
    mocks.queueRow = {
      running_since: new Date(Date.now() - 300_000).toISOString(),
      running_by: "ridwan",
      pending: true,
      last_finished_at: new Date(Date.now() - 600_000).toISOString(),
      last_vhp_sync: { state: "queued", runId: null, beforeRunId: 400, beforeLastSyncedAt: null },
    };
    expect(await dataPullQueueStatus()).toMatchObject({ ok: true, status: { running: false, pending: true, lastVhpSync: null } });
    mocks.queueRow = null;
    expect(await dataPullQueueStatus()).toEqual({
      ok: true,
      status: { running: false, runningBy: null, pending: false, lastVhpSync: null },
    });
  });
});
