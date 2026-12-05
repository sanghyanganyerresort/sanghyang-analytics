import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "u-1", username: "devita", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" } as {
    id: string;
    username: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
  } | null,
  jobRow: null as Record<string, unknown> | null,
  spkRow: null as Record<string, unknown> | null,
  stockRows: [] as Record<string, unknown>[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  rpcError: null as { message: string } | null,
  uploadCalled: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: vi.fn(),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/engineering/queries", () => ({
  ENGINEERING_BUCKET: "engineering-files",
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        upload: async () => {
          state.uploadCalled = true;
          return { error: null };
        },
        remove: async () => ({ error: null }),
      }),
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: async () => ({ data: table === "sheet_hk_items" ? state.stockRows : [], error: null }),
        maybeSingle: async () => {
          if (table === "eng_jobs") return { data: state.jobRow, error: null };
          if (table === "eng_spk") return { data: state.spkRow, error: null };
          return { data: null, error: null };
        },
      };
      return chain;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      if (state.rpcError) return { data: null, error: state.rpcError };
      return { data: { id: "11111111-1111-4111-8111-111111111111", number: "DOC/2026/12/0001" }, error: null };
    },
  }),
}));

import {
  consumeEngStock,
  createEngBapp,
  createEngJob,
  createEngSpk,
  receiveEngJob,
  setEngUserAccess,
  startEngWork,
} from "./engineering";

const JOB_ID = "11111111-1111-4111-8111-111111111111";

describe("engineering server actions: penjagaan logika dan OCC", () => {
  beforeEach(() => {
    state.user = { id: "u-1", username: "devita", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    state.jobRow = { id: JOB_ID, kind: "wo", status: "dikerjakan", job_date: "2026-12-02" };
    state.spkRow = null;
    state.stockRows = [];
    state.rpcCalls = [];
    state.rpcError = null;
    state.uploadCalled = false;
  });

  it("menolak version tidak valid (NaN/0/negatif) agar OCC tidak bisa dilewati", async () => {
    for (const badVersion of [Number.NaN, 0, -1, 1.5]) {
      const res = await receiveEngJob(JOB_ID, badVersion);
      expect(res.ok).toBe(false);
    }
    const fd = new FormData();
    fd.set("jobId", JOB_ID);
    fd.set("version", "bukan-angka");
    fd.set("workDone", "Perbaikan lampu");
    fd.set("workerName", "Team Engineering");
    const bappRes = await createEngBapp(fd);
    expect(bappRes.ok).toBe(false);
    expect(state.uploadCalled).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("menolak mengubah pelaksana ke sendiri bila SPK sudah terbit", async () => {
    state.spkRow = { id: "22222222-2222-4222-8222-222222222222" };
    const res = await startEngWork(JOB_ID, 2, "sendiri");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/SPK/);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("menggabungkan itemCode ganda pada consumeEngStock dan menolak bila melebihi stock_akhir", async () => {
    state.stockRows = [{ item_code: "ENG-01", item_name: "Lampu LED", stock_akhir: 5 }];
    const over = await consumeEngStock(JOB_ID, 2, [
      { itemCode: "ENG-01", qty: 3 },
      { itemCode: "ENG-01", qty: 3 },
    ]);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain("Stok Lampu LED tinggal 5");
    expect(state.rpcCalls).toHaveLength(0);

    const ok = await consumeEngStock(JOB_ID, 2, [
      { itemCode: "ENG-01", qty: 2 },
      { itemCode: "ENG-01", qty: 3 },
    ]);
    expect(ok.ok).toBe(true);
    expect(state.rpcCalls[0]?.args.p_entries).toEqual([{ itemCode: "ENG-01", qty: 5 }]);
  });

  it("menolak SPK pada tahap masuk / menunggu ACC MR, tanggal sebelum WO, dan rentang hari tidak sah", async () => {
    state.jobRow = { kind: "rab", status: "masuk", job_date: "2026-12-02" };
    const rabMasuk = await createEngSpk(JOB_ID, 1, { spkDate: "2026-12-03", workDays: 3, paymentDays: 7 });
    expect(rabMasuk.ok).toBe(false);

    state.jobRow = { kind: "wo", status: "menunggu_acc_mr", job_date: "2026-12-02" };
    const waitingMr = await createEngSpk(JOB_ID, 2, { spkDate: "2026-12-03", workDays: 3, paymentDays: 7 });
    expect(waitingMr.ok).toBe(false);

    state.jobRow = { kind: "wo", status: "dikerjakan", job_date: "2026-12-02" };
    const beforeJob = await createEngSpk(JOB_ID, 2, { spkDate: "2026-12-01", workDays: 3, paymentDays: 7 });
    expect(beforeJob.ok).toBe(false);
    if (!beforeJob.ok) expect(beforeJob.error).toMatch(/SPK/);

    const badDays = await createEngSpk(JOB_ID, 2, { spkDate: "2026-12-03", workDays: 500, paymentDays: 7 });
    expect(badDays.ok).toBe(false);
    if (!badDays.ok) expect(badDays.error).toMatch(/365/);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("menolak BAPP sebelum tanggal WO atau sebelum tanggal SPK, dan mematikan PPh 23 pada BAPP tanpa biaya", async () => {
    state.jobRow = { status: "dikerjakan", job_date: "2026-12-02" };
    state.spkRow = { id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-04" };
    const beforeSpk = new FormData();
    beforeSpk.set("jobId", JOB_ID);
    beforeSpk.set("version", "3");
    beforeSpk.set("completedDate", "2026-12-03");
    beforeSpk.set("workDone", "Selesai");
    beforeSpk.set("workerName", "CV Uji");
    const r1 = await createEngBapp(beforeSpk);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toMatch(/SPK/);

    state.spkRow = null;
    const noCost = new FormData();
    noCost.set("jobId", JOB_ID);
    noCost.set("version", "3");
    noCost.set("completedDate", "2026-12-04");
    noCost.set("workDone", "Reset panel listrik");
    noCost.set("workerName", "Team Engineering");
    noCost.set("pph23", "true");
    noCost.set("lines", "[]");
    const r2 = await createEngBapp(noCost);
    expect(r2.ok).toBe(true);
    expect((state.rpcCalls[0]?.args.p_payload as Record<string, unknown>).pph23).toBe(false);
  });

  it("menolak RAB dengan volume <= 0 sebelum memanggil RPC", async () => {
    const res = await createEngJob("rab", {
      jobDate: "2026-12-04",
      location: "Dapur",
      title: "Meja cuci",
      lines: [{ section: "A", description: "Semen", volume: 0, unit: "zak", unitPrice: 75000 }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("Baris 1");
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("setEngUserAccess selalu menyalakan canView bila canCreateWo atau canEngineer aktif", async () => {
    state.user = { id: "u-admin", username: "farras", role: "admin", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    const res = await setEngUserAccess({ username: "devita", canCreateWo: false, canEngineer: true, canView: false });
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0]?.args.p_can_view).toBe(true);
  });
});
