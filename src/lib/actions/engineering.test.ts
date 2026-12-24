import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "u-1", username: "devita", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" } as {
    id: string;
    username: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
  } | null,
  canCreateWo: true,
  canEngineer: true,
  jobRow: null as Record<string, unknown> | null,
  spkRows: [] as Record<string, unknown>[],
  mrRows: [] as Record<string, unknown>[],
  stockRows: [] as Record<string, unknown>[],
  usageRows: [] as Record<string, unknown>[],
  fromCalls: [] as string[],
  orderCalls: [] as { table: string; column: string; ascending?: boolean }[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  revalidated: [] as { path: string; type?: "layout" | "page" }[],
  rpcError: null as { code?: string; message: string } | null,
  uploadCalled: false,
  driveConfigured: false,
  driveUploads: [] as Record<string, unknown>[],
  driveDeleted: [] as string[][],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn((path: string, type?: "layout" | "page") => {
    state.revalidated.push({ path, type });
  }),
}));
vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: vi.fn(),
}));
vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: vi.fn(),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => state.user,
}));
vi.mock("@/lib/engineering/queries", () => ({
  ENGINEERING_BUCKET: "engineering-files",
  getEngAccess: async () => ({ schemaReady: true, isAdmin: false, canCreateWo: state.canCreateWo, canEngineer: state.canEngineer, canView: true }),
}));
vi.mock("@/lib/engineering/gdrive", () => ({
  isGoogleDriveBappConfigured: () => state.driveConfigured,
  uploadBappPhotosToGoogleDrive: async (input: Record<string, unknown>) => {
    state.driveUploads.push(input);
    const prop = String(input.propertyId);
    const job = String(input.jobId);
    const photos = (input.photos as { slot: "before" | "after" }[]) ?? [];
    const uploadedFileIds: string[] = [];
    const paths: Partial<Record<"before" | "after", string>> = {};
    for (const p of photos) {
      const fid = p.slot === "before" ? "1DriveBeforeFile12345" : "1DriveAfterFile67890";
      uploadedFileIds.push(fid);
      paths[p.slot] = `gdrive:${prop}/${job}/${fid}`;
    }
    return { folderId: "1DriveBappFolder12345", monthFolderId: "1DriveMonthFolder123", uploadedFileIds, paths };
  },
  deleteDriveItems: async (ids: string[]) => {
    if (ids.length > 0) state.driveDeleted.push(ids);
  },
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
      state.fromCalls.push(table);
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: (column: string, opts?: { ascending?: boolean }) => {
          state.orderCalls.push({ table, column, ascending: opts?.ascending });
          return chain;
        },
        limit: () => chain,
        in: async () => ({ data: table === "sheet_hk_items" ? state.stockRows : [], error: null }),
        maybeSingle: async () => {
          if (table === "eng_jobs") return { data: state.jobRow, error: null };
          if (table === "eng_spk") return { data: state.spkRows[0] ?? null, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (val: unknown) => unknown) =>
          Promise.resolve({
            data:
              table === "eng_material_requests"
                ? state.mrRows
                : table === "eng_spk"
                  ? state.spkRows
                  : table === "eng_stock_usage"
                    ? state.usageRows
                    : [],
            error: null,
          }).then(resolve),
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
  approveEngMr,
  consumeEngStock,
  createDeptMaterialRequest,
  createEngBapp,
  createEngJob,
  createEngMr,
  createEngSpk,
  receiveEngJob,
  setEngUserAccess,
  startEngWork,
  startEngWorkWithoutMaterial,
} from "./engineering";

const JOB_ID = "11111111-1111-4111-8111-111111111111";

describe("engineering server actions: penjagaan logika dan OCC", () => {
  beforeEach(() => {
    state.user = { id: "u-1", username: "devita", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    state.canCreateWo = true;
    state.canEngineer = true;
    state.jobRow = { id: JOB_ID, kind: "wo", status: "dikerjakan", job_date: "2026-12-02", executor: "sendiri", version: 3 };
    state.spkRows = [];
    state.mrRows = [];
    state.stockRows = [];
    state.usageRows = [];
    state.fromCalls = [];
    state.orderCalls = [];
    state.rpcCalls = [];
    state.revalidated = [];
    state.rpcError = null;
    state.uploadCalled = false;
    state.driveConfigured = false;
    state.driveUploads = [];
    state.driveDeleted = [];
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
    state.spkRows = [{ id: "22222222-2222-4222-8222-222222222222" }];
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

    const fracDays = await createEngSpk(JOB_ID, 2, { spkDate: "2026-12-03", workDays: 2.5, paymentDays: 7 });
    expect(fracDays.ok).toBe(false);
    if (!fracDays.ok) expect(fracDays.error).toMatch(/bilangan bulat/);

    const emptyPayDays = await createEngSpk(JOB_ID, 2, { spkDate: "2026-12-03", workDays: 3, paymentDays: "" });
    expect(emptyPayDays.ok).toBe(false);
    if (!emptyPayDays.ok) expect(emptyPayDays.error).toMatch(/Tempo pembayaran/);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("menolak BAPP sebelum tanggal WO/SPK/MR, mematikan PPh 23 pada total Rp 0, dan memblokir unggah foto palsu", async () => {
    state.jobRow = { status: "dikerjakan", job_date: "2026-12-02", executor: "vendor", version: 3 };
    state.spkRows = [{ id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-04", eng_spk_lines: [{ quantity: 1, unit_price: 500000 }] }];
    const beforeSpk = new FormData();
    beforeSpk.set("jobId", JOB_ID);
    beforeSpk.set("version", "3");
    beforeSpk.set("completedDate", "2026-12-03");
    beforeSpk.set("workDone", "Selesai");
    beforeSpk.set("workerName", "CV Uji");
    const r1 = await createEngBapp(beforeSpk);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toMatch(/SPK/);

    // BAPP sebelum tanggal MR ditolak sebelum unggah foto
    state.jobRow = { kind: "wo", status: "dikerjakan", job_date: "2026-12-01", executor: "sendiri", version: 3, no_material_reason: "Hanya setel ulang panel" };
    state.spkRows = [];
    state.mrRows = [{ mr_date: "2026-12-04", status: "barang_datang" }];
    const beforeMr = new FormData();
    beforeMr.set("jobId", JOB_ID);
    beforeMr.set("version", "3");
    beforeMr.set("completedDate", "2026-12-02");
    beforeMr.set("workDone", "Ganti lampu");
    beforeMr.set("workerName", "Team Engineering");
    beforeMr.set("photoBefore", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "ok.jpg", { type: "image/jpeg" }));
    const rMr = await createEngBapp(beforeMr);
    expect(rMr.ok).toBe(false);
    if (!rMr.ok) expect(rMr.error).toMatch(/MR/);
    expect(state.uploadCalled).toBe(false);

    // File menyamar image/jpeg tetapi isi bukan JPEG ditolak oleh magic bytes
    state.mrRows = [];
    const fakeImg = new FormData();
    fakeImg.set("jobId", JOB_ID);
    fakeImg.set("version", "3");
    fakeImg.set("completedDate", "2026-12-04");
    fakeImg.set("workDone", "Reset panel listrik");
    fakeImg.set("workerName", "Team Engineering");
    fakeImg.set("photoBefore", new File(["<html>not-jpeg</html>"], "fake.jpg", { type: "image/jpeg" }));
    const rFake = await createEngBapp(fakeImg);
    expect(rFake.ok).toBe(false);
    if (!rFake.ok) expect(rFake.error).toMatch(/format JPG, PNG, atau WEBP/);
    expect(state.uploadCalled).toBe(false);

    // Baris harga Rp 0 + pph23=true tetap disimpan pph23=false
    const zeroCost = new FormData();
    zeroCost.set("jobId", JOB_ID);
    zeroCost.set("version", "3");
    zeroCost.set("completedDate", "2026-12-04");
    zeroCost.set("workDone", "Reset panel listrik");
    zeroCost.set("workerName", "Team Engineering");
    zeroCost.set("pph23", "true");
    zeroCost.set("lines", JSON.stringify([{ scope: "Cek panel", quantity: 1, unit: "ls", unitPrice: 0 }]));
    const r2 = await createEngBapp(zeroCost);
    expect(r2.ok).toBe(true);
    expect((state.rpcCalls[0]?.args.p_payload as Record<string, unknown>).pph23).toBe(false);
  });

  it("consumeEngStock menolak non-engineer sebelum membaca stok gudang", async () => {
    state.canEngineer = false;
    state.stockRows = [{ item_code: "ENG-01", item_name: "Lampu LED", stock_akhir: 2 }];
    const res = await consumeEngStock(JOB_ID, 2, [{ itemCode: "ENG-01", qty: 99 }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/hak untuk langkah ini/);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("consumeEngStock menolak pekerjaan RAB sebelum membaca stok gudang Daily Inventory", async () => {
    state.jobRow = { id: JOB_ID, kind: "rab", status: "diterima", job_date: "2026-12-02", executor: null, version: 2 };
    state.stockRows = [{ item_code: "ENG-01", item_name: "Lampu LED", stock_akhir: 1 }];
    const res = await consumeEngStock(JOB_ID, 2, [{ itemCode: "ENG-01", qty: 99 }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/RAB tidak boleh memakai stok gudang/);
    expect(state.fromCalls).toEqual(["eng_jobs"]);
    expect(state.rpcCalls).toHaveLength(0);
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

  it("setEngUserAccess selalu menyalakan canView bila canCreateWo atau canEngineer aktif dan merevalidasi rute Engineering serta layout", async () => {
    state.user = { id: "u-admin", username: "farras", role: "admin", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    const res = await setEngUserAccess({ username: "devita", canCreateWo: false, canEngineer: true, canView: false });
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0]?.args.p_can_view).toBe(true);
    expect(state.revalidated).toEqual(
      expect.arrayContaining([
        { path: "/pengaturan", type: undefined },
        { path: "/data-sheets", type: undefined },
        { path: "/engineering", type: undefined },
        { path: "/engineering/baru", type: undefined },
        { path: "/", type: "layout" },
      ]),
    );
  });

  it("createEngBapp menolak rincian atau teks melebihi batas panjang DB sebelum mengunggah foto", async () => {
    state.jobRow = { status: "dikerjakan", job_date: "2026-12-01", executor: "sendiri", version: 3 };
    state.spkRows = [];
    state.mrRows = [];

    const overScope = new FormData();
    overScope.set("jobId", JOB_ID);
    overScope.set("version", "3");
    overScope.set("completedDate", "2026-12-04");
    overScope.set("workDone", "Perbaikan pipa utama");
    overScope.set("workerName", "Team Engineering");
    overScope.set("lines", JSON.stringify([{ scope: "A".repeat(201), quantity: 1, unit: "pcs", unitPrice: 10000 }]));
    overScope.set("photoBefore", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "ok.jpg", { type: "image/jpeg" }));

    const rScope = await createEngBapp(overScope);
    expect(rScope.ok).toBe(false);
    if (!rScope.ok) expect(rScope.error).toMatch(/batas panjang/);
    expect(state.uploadCalled).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);

    const overSigner = new FormData();
    overSigner.set("jobId", JOB_ID);
    overSigner.set("version", "3");
    overSigner.set("completedDate", "2026-12-04");
    overSigner.set("workDone", "Perbaikan pipa utama");
    overSigner.set("workerName", "Team Engineering");
    overSigner.set("makerTitle", "J".repeat(81));
    overSigner.set("photoBefore", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "ok.jpg", { type: "image/jpeg" }));

    const rSigner = await createEngBapp(overSigner);
    expect(rSigner.ok).toBe(false);
    if (!rSigner.ok) expect(rSigner.error).toMatch(/batas panjang/);
    expect(state.uploadCalled).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("menolak akun tanpa hak Buat WO / Engineering di awal sebelum membaca tabel pekerjaan atau memanggil RPC", async () => {
    state.canCreateWo = false;
    state.canEngineer = false;

    const rWo = await createEngJob("wo", { jobDate: "2026-12-04", department: "ROOM", location: "101", title: "AC", classification: "normal" });
    expect(rWo.ok).toBe(false);
    if (!rWo.ok) expect(rWo.error).toMatch(/hak untuk langkah ini/);

    const rRab = await createEngJob("rab", {
      jobDate: "2026-12-04",
      location: "Dapur",
      title: "Renovasi",
      lines: [{ section: "A", description: "Semen", volume: 1, unit: "zak", unitPrice: 75000 }],
    });
    expect(rRab.ok).toBe(false);
    if (!rRab.ok) expect(rRab.error).toMatch(/hak untuk langkah ini/);

    const rMr = await createEngMr(JOB_ID, 3, { mrDate: "2026-12-04", requestedBy: "awi", lines: [{ description: "Pipa", quantity: 1, unit: "pcs" }] });
    expect(rMr.ok).toBe(false);
    if (!rMr.ok) expect(rMr.error).toMatch(/hak untuk langkah ini/);

    const rSpk = await createEngSpk(JOB_ID, 3, { spkDate: "2026-12-04", workDays: 3, paymentDays: 7, lines: [{ scope: "A", quantity: 1, unit: "ls", unitPrice: 1000 }] });
    expect(rSpk.ok).toBe(false);
    if (!rSpk.ok) expect(rSpk.error).toMatch(/hak untuk langkah ini/);

    const fd = new FormData();
    fd.set("jobId", JOB_ID);
    fd.set("version", "3");
    fd.set("completedDate", "2026-12-04");
    fd.set("workDone", "Perbaikan selesai");
    fd.set("workerName", "Tim");
    const rBapp = await createEngBapp(fd);
    expect(rBapp.ok).toBe(false);
    if (!rBapp.ok) expect(rBapp.error).toMatch(/hak untuk langkah ini/);

    expect(state.fromCalls).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.uploadCalled).toBe(false);
  });

  it("akun baca-saja (gm, owner, direksi) tidak bisa membuat WO walau hak Engineering terbaca terbuka", async () => {
    state.canCreateWo = true;
    for (const username of ["gm", "owner", "direksi"]) {
      state.user = { id: `u-${username}`, username, role: "admin", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
      const res = await createEngJob("wo", { jobDate: "2026-12-04", department: "ROOM", location: "101", title: "AC bocor", classification: "normal" });
      expect(res.ok, username).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/read-only/);
    }
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("akun staf biasa (awi) bisa meminta WO tanpa rincian barang dan Riwayat WO ikut diperbarui", async () => {
    state.user = { id: "u-awi", username: "awi", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    state.canEngineer = false;
    const res = await createEngJob("wo", { jobDate: "2026-12-04", department: "ROOM", location: "101", title: "AC bocor", classification: "normal" });
    expect(res.ok).toBe(true);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0].fn).toBe("eng_create_job");
    expect(state.rpcCalls[0].args.p_payload).not.toHaveProperty("lines");
    expect(state.revalidated.map((r) => r.path)).toContain("/engineering/saya");
  });

  it("menolak RAB >200 baris, MR >50 baris, SPK >100 baris, dan pemakaian stok >50 barang sebelum RPC", async () => {
    const rabLines = Array.from({ length: 201 }, (_, i) => ({ section: "A", description: `Item ${i}`, volume: 1, unit: "pcs", unitPrice: 1000 }));
    const rRab = await createEngJob("rab", { jobDate: "2026-12-04", location: "Dapur", title: "Banyak", lines: rabLines });
    expect(rRab.ok).toBe(false);
    if (!rRab.ok) expect(rRab.error).toMatch(/terlalu banyak/);

    const mrLines = Array.from({ length: 51 }, (_, i) => ({ description: `Item ${i}`, quantity: 1, unit: "pcs" }));
    const rMr = await createEngMr(JOB_ID, 3, { mrDate: "2026-12-04", requestedBy: "devita", lines: mrLines });
    expect(rMr.ok).toBe(false);
    if (!rMr.ok) expect(rMr.error).toMatch(/terlalu banyak/);

    const spkLines = Array.from({ length: 101 }, (_, i) => ({ scope: `Scope ${i}`, quantity: 1, unit: "ls", unitPrice: 1000 }));
    const rSpk = await createEngSpk(JOB_ID, 3, { spkDate: "2026-12-04", workDays: 3, paymentDays: 7, lines: spkLines });
    expect(rSpk.ok).toBe(false);
    if (!rSpk.ok) expect(rSpk.error).toMatch(/terlalu banyak/);

    const stockEntries = Array.from({ length: 51 }, (_, i) => ({ itemCode: `ENG-${i}`, qty: 1 }));
    const rStock = await consumeEngStock(JOB_ID, 3, stockEntries);
    expect(rStock.ok).toBe(false);
    if (!rStock.ok) expect(rStock.error).toMatch(/terlalu banyak/);

    expect(state.rpcCalls).toHaveLength(0);
  });

  it("ACC MR cukup ditekan tanpa foto lembar (pemilik, 7 Des 2026)", async () => {
    const MR_ID = "22222222-2222-4222-8222-222222222222";
    const res = await approveEngMr(MR_ID, JOB_ID);
    expect(res.ok).toBe(true);
    expect(state.uploadCalled).toBe(false);
    expect(state.rpcCalls).toEqual([{ fn: "eng_mr_approved", args: { p_mr: MR_ID, p_photo_path: null } }]);
  });

  it("ACC MR menolak id tidak sah tanpa memanggil database", async () => {
    const res = await approveEngMr("bukan-id", JOB_ID);
    expect(res.ok).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("WO & RAB menolak departemen Other tanpa keterangan, serta rincian barang dari peminta WO dibuang sebelum RPC", async () => {
    const missingOtherWo = await createEngJob("wo", {
      jobDate: "2026-12-07",
      department: "OTHER",
      departmentOther: "   ",
      location: "Pos Security",
      title: "TES - Ganti lampu pos",
      classification: "normal",
    });
    expect(missingOtherWo.ok).toBe(false);
    if (!missingOtherWo.ok) expect(missingOtherWo.error).toMatch(/departemen lain/i);

    const missingOtherRab = await createEngJob("rab", {
      jobDate: "2026-12-07",
      department: "OTHER",
      departmentOther: "",
      location: "Kantor",
      title: "Renovasi kantor",
      lines: [{ section: "A", description: "Cat", volume: 1, unit: "kaleng", unitPrice: 100000 }],
    });
    expect(missingOtherRab.ok).toBe(false);

    expect(state.rpcCalls).toHaveLength(0);

    const woWithLines = await createEngJob("wo", {
      jobDate: "2026-12-07",
      department: "OTHER",
      departmentOther: "Security",
      location: "Pos Depan",
      title: "TES - Lampu pos",
      classification: "urgent",
      lines: [
        { description: "Lampu LED 12W", quantity: 2, unit: "pcs", unitPrice: 35000 },
        { description: "Fitting E27", quantity: 0, unit: "pcs", unitPrice: -1 },
      ],
    });
    expect(woWithLines.ok).toBe(true);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0]?.args.p_payload).toMatchObject({ department: "OTHER", departmentOther: "Security" });
    expect(state.rpcCalls[0]?.args.p_payload).not.toHaveProperty("lines");
  });

  it("createEngJob WO Normal mengirim batas hari pilihan peminta dan menolak di luar 1-14 hari", async () => {
    const base = { jobDate: "2026-12-07", department: "ROOM", location: "101", title: "AC bocor" };
    const tooMany = await createEngJob("wo", { ...base, classification: "normal", normalDays: 15 });
    expect(tooMany.ok).toBe(false);
    const zero = await createEngJob("wo", { ...base, classification: "normal", normalDays: 0 });
    expect(zero.ok).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);

    const seven = await createEngJob("wo", { ...base, classification: "normal", normalDays: 7 });
    expect(seven.ok).toBe(true);
    expect(state.rpcCalls[0]?.args.p_payload).toMatchObject({ classification: "normal", normalDays: 7 });

    const urgent = await createEngJob("wo", { ...base, classification: "urgent", normalDays: 7 });
    expect(urgent.ok).toBe(true);
    expect(state.rpcCalls[1]?.args.p_payload).not.toHaveProperty("normalDays");
  });

  it("createEngBapp memeriksa tanggal SPK terakhir dan menjumlahkan biaya dari seluruh SPK pada RAB multi-SPK", async () => {
    state.jobRow = { kind: "rab", status: "dikerjakan", job_date: "2026-12-01", executor: "vendor", version: 4 };
    state.spkRows = [
      { id: "22222222-2222-4222-8222-222222222221", spk_date: "2026-12-03", eng_spk_lines: [{ quantity: 1, unit_price: 0 }] },
      { id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-06", eng_spk_lines: [{ quantity: 2, unit_price: 250000 }] },
    ];

    const beforeSecondSpk = new FormData();
    beforeSecondSpk.set("jobId", JOB_ID);
    beforeSecondSpk.set("version", "4");
    beforeSecondSpk.set("completedDate", "2026-12-05");
    beforeSecondSpk.set("workDone", "Renovasi selesai");
    beforeSecondSpk.set("workerName", "CV A, CV B");
    const rBad = await createEngBapp(beforeSecondSpk);
    expect(rBad.ok).toBe(false);
    if (!rBad.ok) expect(rBad.error).toMatch(/SPK/);
    expect(state.rpcCalls).toHaveLength(0);

    const valid = new FormData();
    valid.set("jobId", JOB_ID);
    valid.set("version", "4");
    valid.set("completedDate", "2026-12-06");
    valid.set("workDone", "Renovasi selesai");
    valid.set("workerName", "CV A, CV B");
    valid.set("pph23", "true");
    const rOk = await createEngBapp(valid);
    expect(rOk.ok).toBe(true);
    expect((state.rpcCalls[0]?.args.p_payload as Record<string, unknown>).pph23).toBe(true);
  });

  it("startEngWorkWithoutMaterial mewajibkan alasan 3-300 huruf dan hak Engineering sebelum memanggil database", async () => {
    for (const bad of ["", "  ", "ok", "a".repeat(301)]) {
      const res = await startEngWorkWithoutMaterial(JOB_ID, 2, bad);
      expect(res.ok, JSON.stringify(bad.length)).toBe(false);
    }
    const short = await startEngWorkWithoutMaterial(JOB_ID, 2, "ok");
    if (!short.ok) expect(short.error).toMatch(/alasan/i);
    const long = await startEngWorkWithoutMaterial(JOB_ID, 2, "a".repeat(301));
    if (!long.ok) expect(long.error).toMatch(/300/);
    expect(await startEngWorkWithoutMaterial("bukan-uuid", 2, "Ganti sekring")).toMatchObject({ ok: false });
    expect(await startEngWorkWithoutMaterial(JOB_ID, 0, "Ganti sekring")).toMatchObject({ ok: false });
    state.canEngineer = false;
    expect(await startEngWorkWithoutMaterial(JOB_ID, 2, "Ganti sekring")).toMatchObject({ ok: false });
    expect(state.rpcCalls).toHaveLength(0);

    state.canEngineer = true;
    const ok = await startEngWorkWithoutMaterial(JOB_ID, 2, "  Hanya   setel ulang MCB  ");
    expect(ok.ok).toBe(true);
    expect(state.rpcCalls).toEqual([
      { fn: "eng_start_without_material", args: { p_job: JOB_ID, p_version: 2, p_reason: "Hanya setel ulang MCB" } },
    ]);
    expect(state.revalidated.map((r) => r.path)).toContain(`/engineering/${JOB_ID}`);

    state.rpcCalls = [];
    state.user = { id: "u-2", username: "gm", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1", propertyName: "Sanghyang" };
    expect(await startEngWorkWithoutMaterial(JOB_ID, 2, "Ganti sekring")).toMatchObject({ ok: false });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("startEngWork tidak lagi bisa memulai WO diterima tanpa barang atau menyerahkan ke vendor tanpa SPK (pemilik, 11 Des 2026)", async () => {
    state.jobRow = { status: "diterima", executor: null };
    const self = await startEngWork(JOB_ID, 2, "sendiri");
    expect(self.ok).toBe(false);
    if (!self.ok) expect(self.error).toMatch(/Tidak perlu barang/);
    const vendor = await startEngWork(JOB_ID, 2, "vendor");
    expect(vendor.ok).toBe(false);
    if (!vendor.ok) expect(vendor.error).toMatch(/SPK/);
    state.jobRow = { status: "dikerjakan", executor: "sendiri" };
    expect(await startEngWork(JOB_ID, 2, "sendiri")).toMatchObject({ ok: false });
    expect(state.rpcCalls).toHaveLength(0);

    // WO lama yang tercatat vendor tanpa SPK tetap bisa kembali ke tim sendiri.
    state.jobRow = { status: "dikerjakan", executor: "vendor" };
    const back = await startEngWork(JOB_ID, 2, "sendiri");
    expect(back.ok).toBe(true);
    expect(state.rpcCalls[0]).toEqual({ fn: "eng_start_work", args: { p_job: JOB_ID, p_version: 2, p_executor: "sendiri" } });
  });

  it("createEngBapp WO menolak bila belum ada stok, MR datang, SPK, atau alasan tanpa barang", async () => {
    const bapp = () => {
      const fd = new FormData();
      fd.set("jobId", JOB_ID);
      fd.set("version", "3");
      fd.set("completedDate", "2026-12-04");
      fd.set("workDone", "Ganti lampu koridor");
      fd.set("workerName", "Team Engineering");
      fd.set("lines", JSON.stringify([{ scope: "Lampu LED", quantity: 1, unit: "pcs", unitPrice: 45000 }]));
      return fd;
    };
    const bare = await createEngBapp(bapp());
    expect(bare.ok).toBe(false);
    if (!bare.ok) expect(bare.error).toMatch(/Tidak perlu barang/);
    expect(state.rpcCalls).toHaveLength(0);

    state.usageRows = [{ id: "u-1" }];
    expect(await createEngBapp(bapp())).toMatchObject({ ok: true });

    state.usageRows = [];
    state.rpcCalls = [];
    state.mrRows = [{ mr_date: "2026-12-03", status: "barang_datang" }];
    expect(await createEngBapp(bapp())).toMatchObject({ ok: true });

    state.mrRows = [];
    state.jobRow = { ...state.jobRow, no_material_reason: "Hanya setel ulang MCB" };
    expect(await createEngBapp(bapp())).toMatchObject({ ok: true });
    expect(state.fromCalls).toContain("eng_stock_usage");
  });

  it("createEngBapp dengan SPK: barang hotel disusun dari stok dan MR, formulir hanya mengirim harga, PPh 23 hanya dari jasa SPK", async () => {
    state.jobRow = { kind: "wo", status: "dikerjakan", job_date: "2026-12-01", executor: "vendor", version: 3 };
    state.spkRows = [{ id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-02", eng_spk_lines: [{ quantity: 1, unit_price: 0 }] }];
    state.mrRows = [
      {
        id: "mr-1",
        mr_date: "2026-12-02",
        status: "barang_datang",
        created_at: "2026-12-02T02:00:00Z",
        eng_mr_lines: [{ id: "mrl-1", line_no: 1, description: "Pipa AC 1/4", quantity: "3", unit: "m" }],
      },
    ];
    state.usageRows = [{ item_code: "ENG-7", item_name: "Freon R32", unit: "kg", quantity: "2", created_at: "2026-12-03T02:00:00Z" }];
    const bapp = (prices: unknown) => {
      const fd = new FormData();
      fd.set("jobId", JOB_ID);
      fd.set("version", "3");
      fd.set("completedDate", "2026-12-04");
      fd.set("workDone", "Pasang AC kamar 101");
      fd.set("workerName", "CV Dingin");
      fd.set("pph23", "true");
      if (prices !== undefined) fd.set("materialPrices", typeof prices === "string" ? prices : JSON.stringify(prices));
      fd.set("lines", JSON.stringify([{ scope: "Diabaikan karena ada SPK", quantity: 1, unit: "ls", unitPrice: 1 }]));
      return fd;
    };
    const prices = [
      { key: "stock:ENG-7", unitPrice: 185000 },
      { key: "mr:mrl-1", unitPrice: 20000 },
    ];
    const res = await createEngBapp(bapp(prices));
    expect(res.ok).toBe(true);
    const payload = state.rpcCalls[0]?.args.p_payload as Record<string, unknown>;
    // Hanya kunci dan harga yang dikirim, dalam urutan database; uraian, jumlah, dan satuan tidak berasal dari formulir.
    expect(payload.materialPrices).toEqual([
      { key: "mr:mrl-1", unitPrice: 20000 },
      { key: "stock:ENG-7", unitPrice: 185000 },
    ]);
    expect(payload).not.toHaveProperty("lines");
    expect(payload).not.toHaveProperty("materialLines");
    // SPK Rp 0: barang hotel Rp 430.000 tidak dibayarkan ke vendor, jadi PPh 23 tetap mati walau dicentang.
    expect(payload.pph23).toBe(false);

    state.spkRows = [{ id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-02", eng_spk_lines: [{ quantity: 1, unit_price: 750000 }] }];
    state.rpcCalls = [];
    expect(await createEngBapp(bapp(prices))).toMatchObject({ ok: true });
    expect((state.rpcCalls[0]?.args.p_payload as Record<string, unknown>).pph23).toBe(true);

    state.rpcCalls = [];
    // Harga barang kurang: nomor baris melanjutkan 1 baris SPK (MR = baris 2, gudang = baris 3).
    const missing = await createEngBapp(bapp([{ key: "mr:mrl-1", unitPrice: 20000 }]));
    expect(missing).toEqual({ ok: false, error: "Baris 3: isi harga satuan barangnya." });
    const negative = await createEngBapp(bapp([{ key: "mr:mrl-1", unitPrice: -1 }, { key: "stock:ENG-7", unitPrice: 1 }]));
    expect(negative.ok).toBe(false);
    if (!negative.ok) expect(negative.error).toMatch(/Baris 2/);
    const unknown = await createEngBapp(bapp([...prices, { key: "stock:LAIN", unitPrice: 1 }]));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toMatch(/Muat ulang halaman/);
    expect(await createEngBapp(bapp(undefined))).toMatchObject({ ok: false });
    expect(await createEngBapp(bapp("{rusak"))).toMatchObject({ ok: false });
    // Formulir lama yang masih mengirim materialLines tidak bisa mengisi barang sendiri.
    const legacy = bapp(undefined);
    legacy.set("materialLines", JSON.stringify([{ scope: "Barang karangan", quantity: 1, unit: "pcs", unitPrice: 1 }]));
    expect(await createEngBapp(legacy)).toMatchObject({ ok: false });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("startEngWork menolak akun tanpa hak Engineering sebelum membaca pekerjaan", async () => {
    state.canEngineer = false;
    state.jobRow = { status: "dikerjakan", executor: "vendor" };
    const res = await startEngWork(JOB_ID, 2, "sendiri");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/hak/);
    expect(state.fromCalls).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("startEngWorkWithoutMaterial memberi pesan sederhana bila pembaruan database 0119 belum dipasang", async () => {
    state.rpcError = { code: "PGRST202", message: "Could not find the function public.eng_start_without_material(p_job, p_reason, p_version) in the schema cache" };
    expect(await startEngWorkWithoutMaterial(JOB_ID, 2, "Ganti sekring")).toEqual({ ok: false, error: "Pembaruan database Engineering belum dipasang." });
    state.rpcError = { message: "ERROR: REASON_REQUIRED" };
    const other = await startEngWorkWithoutMaterial(JOB_ID, 2, "Ganti sekring");
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error).toMatch(/alasan/i);
  });

  it("createEngBapp mengurutkan kueri eng_stock_usage secara deterministik (created_at asc, id asc) agar selaras dengan SQL 0119", async () => {
    state.jobRow = { kind: "wo", status: "dikerjakan", job_date: "2026-12-01", executor: "vendor", version: 3 };
    state.spkRows = [{ id: "22222222-2222-4222-8222-222222222222", spk_date: "2026-12-02", eng_spk_lines: [{ quantity: 1, unit_price: 500000 }] }];
    state.usageRows = [
      { id: "u-1", item_code: "ENG-7", item_name: "Freon R32", unit: "kg", quantity: "2", created_at: "2026-12-03T02:00:00Z" },
    ];
    const fd = new FormData();
    fd.set("jobId", JOB_ID);
    fd.set("version", "3");
    fd.set("completedDate", "2026-12-04");
    fd.set("workDone", "Pasang AC");
    fd.set("workerName", "CV Dingin");
    fd.set("materialPrices", JSON.stringify([{ key: "stock:ENG-7", unitPrice: 185000 }]));

    const res = await createEngBapp(fd);
    expect(res.ok).toBe(true);
    expect(state.orderCalls.filter((o) => o.table === "eng_stock_usage")).toEqual([
      { table: "eng_stock_usage", column: "created_at", ascending: true },
      { table: "eng_stock_usage", column: "id", ascending: true },
    ]);
  });

  it("setEngUserAccess menolak akun dataSheetsOnly (devita) walaupun kolom role di DB adalah admin", async () => {
    state.user = {
      id: "u-devita",
      username: "devita",
      role: "admin",
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      propertyName: "Sanghyang",
    };
    const res = await setEngUserAccess({ username: "awi", canCreateWo: true, canEngineer: true, canView: true });
    expect(res).toEqual({ ok: false, error: "Hanya admin yang bisa mengatur hak akses." });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("createEngBapp mengunggah foto sebelum & sesudah ke Google Drive Pilihan A saat aktif, dan membersihkan folder Drive bila RPC gagal", async () => {
    state.driveConfigured = true;
    state.jobRow = {
      id: JOB_ID,
      kind: "wo",
      number: "WO/2026/12/0007",
      title: "Perbaikan AC Kamar 207",
      status: "dikerjakan",
      job_date: "2026-12-01",
      executor: "sendiri",
      no_material_reason: "Pengencangan baut",
      version: 3,
    };
    const makeForm = () => {
      const fd = new FormData();
      fd.set("jobId", JOB_ID);
      fd.set("version", "3");
      fd.set("completedDate", "2026-12-14");
      fd.set("workDone", "AC sudah dingin kembali");
      fd.set("workerName", "Team Engineering");
      fd.set("photoBefore", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "before.jpg", { type: "image/jpeg" }));
      fd.set(
        "photoAfter",
        new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "after.png", { type: "image/png" }),
      );
      return fd;
    };

    const ok = await createEngBapp(makeForm());
    expect(ok.ok).toBe(true);
    expect(state.uploadCalled).toBe(false);
    expect(state.driveUploads).toHaveLength(1);
    expect(state.driveUploads[0]).toMatchObject({
      jobId: JOB_ID,
      jobNumber: "WO/2026/12/0007",
      jobTitle: "Perbaikan AC Kamar 207",
      completedDate: "2026-12-14",
    });
    expect(state.rpcCalls[0]?.args.p_payload).toMatchObject({
      photoBeforePath: `gdrive:2e439433-e59f-4e56-93eb-32f6ee129bf1/${JOB_ID}/1DriveBeforeFile12345`,
      photoAfterPath: `gdrive:2e439433-e59f-4e56-93eb-32f6ee129bf1/${JOB_ID}/1DriveAfterFile67890`,
    });
    expect(state.driveDeleted).toHaveLength(0);

    // Rollback saat RPC eng_create_bapp gagal: file dan folder BAPP Drive ikut dihapus
    state.rpcError = { message: "JOB_CONFLICT" };
    const failed = await createEngBapp(makeForm());
    expect(failed.ok).toBe(false);
    expect(state.driveDeleted).toEqual([["1DriveBeforeFile12345", "1DriveAfterFile67890", "1DriveBappFolder12345"]]);
  });

  it("menolak departemen AUDITOR yang sudah dihapus pada WO, RAB, dan MR mandiri sebelum memanggil RPC", async () => {
    const woAuditor = await createEngJob("wo", {
      jobDate: "2026-12-24",
      department: "AUDITOR",
      location: "Ruang Uji",
      title: "WO Auditor harus ditolak",
      classification: "normal",
    });
    expect(woAuditor.ok).toBe(false);
    if (!woAuditor.ok) expect(woAuditor.error).toMatch(/Pilih departemen/i);

    const rabAuditor = await createEngJob("rab", {
      jobDate: "2026-12-24",
      department: "auditor",
      location: "Ruang Uji",
      title: "RAB Auditor harus ditolak",
      lines: [{ section: "A", description: "Cat", volume: 1, unit: "kaleng", unitPrice: 100000 }],
    });
    expect(rabAuditor.ok).toBe(false);
    if (!rabAuditor.ok) expect(rabAuditor.error).toMatch(/Pilih departemen/i);

    const mrAuditor = await createDeptMaterialRequest({
      department: "AUDITOR",
      mrDate: "2026-12-24",
      requestedBy: "devita",
      location: "Ruang Uji",
      purpose: "MR Auditor harus ditolak",
      lines: [{ description: "Kertas A4", quantity: 1, unit: "Rim" }],
    });
    expect(mrAuditor.ok).toBe(false);
    if (!mrAuditor.ok) expect(mrAuditor.error).toMatch(/Pilih departemen/i);

    for (const nonStringDept of [["AUDITOR"], 123, { id: "AUDITOR" }, true] as unknown[]) {
      const rabNonString = await createEngJob("rab", {
        jobDate: "2026-12-24",
        department: nonStringDept,
        location: "Ruang Uji",
        title: "RAB departemen non-string harus ditolak",
        lines: [{ section: "A", description: "Cat", volume: 1, unit: "kaleng", unitPrice: 100000 }],
      });
      expect(rabNonString.ok, String(nonStringDept)).toBe(false);
      if (!rabNonString.ok) expect(rabNonString.error).toMatch(/Pilih departemen/i);
    }

    expect(state.rpcCalls).toHaveLength(0);

    // Departemen string sah dinormalisasi (trim + uppercase) sebelum diteruskan ke RPC eng_create_job
    const woNormalized = await createEngJob("wo", {
      jobDate: "2026-12-24",
      department: "  spa  ",
      location: "Area SPA",
      title: "Perbaikan keran",
      classification: "normal",
    });
    expect(woNormalized.ok).toBe(true);
    expect(state.rpcCalls[0]?.args.p_payload).toMatchObject({ department: "SPA" });

    // RAB dengan departemen kosong/whitespace tetap sah dan dinormalisasi ke string kosong
    const rabBlankDept = await createEngJob("rab", {
      jobDate: "2026-12-24",
      department: "   ",
      location: "Area Umum",
      title: "RAB umum",
      lines: [{ section: "A", description: "Cat", volume: 1, unit: "kaleng", unitPrice: 100000 }],
    });
    expect(rabBlankDept.ok).toBe(true);
    expect(state.rpcCalls[1]?.args.p_payload).toMatchObject({ department: "" });
  });
});
