import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: null as { can_create_wo: boolean; can_engineer: boolean; can_view: boolean } | null,
  error: null as { code?: string; message: string } | null,
  eqCalls: [] as [string, unknown][],
  inCalls: [] as [string, unknown[]][],
  hkItems: [] as Array<{
    period_month: string;
    item_code: string;
    item_name: string;
    unit: string | null;
    stock_akhir: number | null;
    average_price: unknown;
  }>,
  monthModes: {} as Record<string, "web" | "sheet">,
  selects: [] as string[],
  jobRows: [] as Record<string, unknown>[],
  missingReceivedAt: false,
  tables: [] as string[],
  jobRow: null as Record<string, unknown> | null,
  eventRows: [] as Record<string, unknown>[],
  bappRow: null as Record<string, unknown> | null,
  signedUrlPaths: [] as string[][],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => {
          state.signedUrlPaths.push(paths);
          return { data: paths.map((p) => ({ path: p, signedUrl: `https://signed.example/${p}` })), error: null };
        },
      }),
    },
  }),
}));
vi.mock("@/lib/sheets/queries", () => ({
  getHkItems: vi.fn(async () => state.hkItems),
  getStoreWebMeta: vi.fn(async () => ({ monthModes: state.monthModes })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      state.tables.push(table);
      let cols = "";
      const chain = {
        select: (c: string) => {
          cols = c;
          state.selects.push(c);
          return chain;
        },
        eq: (col: string, val: unknown) => {
          state.eqCalls.push([col, val]);
          return chain;
        },
        in: (col: string, vals: unknown[]) => {
          state.inCalls.push([col, vals]);
          return chain;
        },
        order: () => chain,
        limit: async () =>
          state.missingReceivedAt && cols.includes("received_at")
            ? { data: null, error: { code: "42703", message: "column eng_jobs.received_at does not exist" } }
            : { data: state.jobRows, error: null },
        maybeSingle: async () =>
          table === "eng_jobs"
            ? { data: state.jobRow, error: null }
            : table === "eng_bapp"
              ? { data: state.bappRow, error: null }
              : { data: state.row, error: state.error },
        then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
          resolve({ data: table === "eng_job_events" ? state.eventRows : [], error: null }),
      };
      return chain;
    },
  }),
}));

import { getEngAccess, getEngStockSnapshot, getJobDetail, getMyWorkOrderDetail, listAllWorkOrders, listMyWorkOrders } from "./queries";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

describe("getEngAccess lintas seluruh akun dan peran", () => {
  beforeEach(() => {
    state.row = null;
    state.error = null;
    state.eqCalls = [];
    state.inCalls = [];
    state.hkItems = [];
    state.monthModes = {};
    state.selects = [];
    state.jobRows = [];
    state.missingReceivedAt = false;
    state.tables = [];
    state.jobRow = null;
    state.eventRows = [];
    state.bappRow = null;
    state.signedUrlPaths = [];
  });

  it("admin hanya memantau: langkah Engineering mengikuti centang di Pengaturan, bukan peran admin (pemilik, 7 Des 2026)", async () => {
    // demon: Buat WO tercentang untuk uji developer, tanpa hak Engineering -> tombol Terima WO tidak muncul.
    state.row = { can_create_wo: true, can_engineer: false, can_view: true };
    expect(await getEngAccess({ username: "demon", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: true,
      canCreateWo: true,
      canEngineer: false,
      canView: true,
    });

    // Admin tanpa baris hak tetap bisa melihat semua WO/RAB dan meminta WO, tetapi tidak menjalankan langkah Engineering.
    state.row = null;
    expect(await getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: true,
      canCreateWo: true,
      canEngineer: false,
      canView: true,
    });
  });

  it("Buat WO terbuka untuk semua akun non-baca-saja (pemilik, 10 Des 2026); langkah Engineering dan hak lihat tetap dari eng_user_access", async () => {
    // Centang Buat WO yang mati di Pengaturan tidak lagi menutup permintaan WO.
    state.row = { can_create_wo: false, can_engineer: true, can_view: true };
    expect(await getEngAccess({ username: "devita", role: "staff", propertyId: PROP })).toEqual({
      schemaReady: true,
      isAdmin: false,
      canCreateWo: true,
      canEngineer: true,
      canView: true,
    });

    state.row = null;
    for (const username of ["awi", "trian", "farhan", "gita", "staf_baru"]) {
      expect(await getEngAccess({ username, role: "staff", propertyId: PROP }), username).toEqual({
        schemaReady: true,
        isAdmin: false,
        canCreateWo: true,
        canEngineer: false,
        canView: false,
      });
    }

    // Akun khusus Marketing tidak boleh meminta WO (pemilik, 11 Des 2026; sama dengan _eng_access di 0121), walau tabel tercentang.
    for (const row of [null, { can_create_wo: true, can_engineer: false, can_view: false }]) {
      state.row = row;
      expect((await getEngAccess({ username: "fadil", role: "staff", propertyId: PROP })).canCreateWo, JSON.stringify(row)).toBe(false);
    }
    state.row = null;

    // Tanpa properti tidak ada tempat menyimpan WO, sama dengan _eng_access di database.
    expect((await getEngAccess({ username: "awi", role: "staff", propertyId: null })).canCreateWo).toBe(false);
  });

  it("mengunci gm sebagai baca-saja (canView=true saja) dan memblokir penuh Direksi (owner/direksi: canView=false) meski role admin atau tabel terubah", async () => {
    state.row = { can_create_wo: true, can_engineer: true, can_view: true };
    for (const username of ["gm", " GM "]) {
      expect(await getEngAccess({ username, role: "admin", propertyId: PROP }), username).toEqual({
        schemaReady: true,
        isAdmin: false,
        canCreateWo: false,
        canEngineer: false,
        canView: true,
      });
    }

    state.tables = [];
    for (const username of ["owner", "direksi", " Owner "]) {
      expect(await getEngAccess({ username, role: "admin", propertyId: PROP }), username).toEqual({
        schemaReady: true,
        isAdmin: false,
        canCreateWo: false,
        canEngineer: false,
        canView: false,
      });
    }
    expect(state.tables).toHaveLength(0);
  });

  it("mengembalikan schemaReady=false saat migrasi 0098 belum terpasang dan melempar galat nyata bila query DB gagal", async () => {
    state.error = { code: "42P01", message: 'relation "public.eng_user_access" does not exist' };
    expect(await getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).toEqual({
      schemaReady: false,
      isAdmin: true,
      canCreateWo: false,
      canEngineer: false,
      canView: false,
    });

    state.error = { code: "08006", message: "connection failure" };
    await expect(getEngAccess({ username: "farras", role: "admin", propertyId: PROP })).rejects.toThrow("connection failure");
  });

  it("menormalisasi huruf besar/spasi username saat membaca eng_user_access", async () => {
    state.row = { can_create_wo: false, can_engineer: true, can_view: true };
    const access = await getEngAccess({ username: " Devita ", role: "staff", propertyId: PROP });
    expect(access.canEngineer).toBe(true);
    expect(state.eqCalls).toContainEqual(["username", "devita"]);
  });

  it("getEngStockSnapshot mengabaikan average_price string kosong/negatif agar tidak berubah menjadi Rp 0 palsu", async () => {
    state.monthModes = { "2026-12-01": "web" };
    state.hkItems = [
      { period_month: "2026-12-01", item_code: "ENG-1", item_name: "Lampu", unit: "Pcs", stock_akhir: 5, average_price: 25000 },
      { period_month: "2026-12-01", item_code: "ENG-EMPTY", item_name: "Kabel", unit: "Mtr", stock_akhir: 10, average_price: "" },
      { period_month: "2026-12-01", item_code: "ENG-NEG", item_name: "Pipa", unit: "Btg", stock_akhir: 3, average_price: -100 },
    ];
    const snap = await getEngStockSnapshot(PROP, "2026-12-07");
    expect(snap.priceByCode).toEqual({ "ENG-1": 25000 });
    expect(snap.items.find((i) => i.item_code === "ENG-EMPTY")?.average_price).toBeNull();
    expect(snap.items.find((i) => i.item_code === "ENG-NEG")?.average_price).toBeNull();
  });

  it("listMyWorkOrders hanya membaca WO buatan akun ini dan tetap jalan di database tanpa kolom received_at (0119)", async () => {
    state.jobRows = [{ id: "j-1", kind: "wo", number: "WO/2026/12/0001", department_other: undefined, received_at: "2026-12-10T02:00:00Z" }];
    const mine = await listMyWorkOrders(PROP, " Awi ");
    expect(state.eqCalls).toEqual([
      ["property_id", PROP],
      ["kind", "wo"],
      ["created_by", "awi"],
    ]);
    expect(state.selects[0]).toContain("received_at");
    expect(state.selects[0]).toContain("no_material_reason");
    expect(mine[0]).toMatchObject({
      number: "WO/2026/12/0001",
      department_other: null,
      received_at: "2026-12-10T02:00:00Z",
      no_material_reason: null,
    });

    state.eqCalls = [];
    state.selects = [];
    state.missingReceivedAt = true;
    state.jobRows = [{ id: "j-2", kind: "wo", number: "WO/2026/12/0002", department_other: "Kantor" }];
    const old = await listMyWorkOrders(PROP, "awi");
    expect(state.selects).toHaveLength(2);
    expect(state.selects[1]).not.toContain("received_at");
    expect(state.selects[1]).not.toContain("no_material_reason");
    expect(state.selects[1]).toContain("department_other");
    expect(old[0]).toMatchObject({ number: "WO/2026/12/0002", department_other: "Kantor", received_at: null, no_material_reason: null });

    state.selects = [];
    expect(await listMyWorkOrders(PROP, "  ")).toEqual([]);
    expect(state.selects).toHaveLength(0);
  });

  it("getMyWorkOrderDetail hanya membaca WO buatan akun ini dan riwayatnya, tanpa rincian barang, MR, SPK, BAPP, atau stok", async () => {
    const WO_ID = "55555555-5555-4555-8555-555555555551";
    state.jobRow = { id: WO_ID, kind: "wo", number: "WO/2026/12/0009", created_by: "awi", received_at: null };
    state.eventRows = [{ id: "e1", message: "WO dibuat", username: "awi", created_at: "2026-12-10T02:00:00Z" }];
    const own = await getMyWorkOrderDetail(PROP, WO_ID, " Awi ");
    expect(state.tables).toEqual(["eng_jobs", "eng_job_events"]);
    expect(state.eqCalls).toEqual([
      ["property_id", PROP],
      ["id", WO_ID],
      ["kind", "wo"],
      ["created_by", "awi"],
      ["property_id", PROP],
      ["job_id", WO_ID],
    ]);
    expect(own).toMatchObject({ job: { number: "WO/2026/12/0009", department_other: null }, events: [{ message: "WO dibuat" }] });

    state.tables = [];
    state.jobRow = null;
    expect(await getMyWorkOrderDetail(PROP, WO_ID, "awi")).toBeNull();
    expect(state.tables).toEqual(["eng_jobs"]);

    state.tables = [];
    expect(await getMyWorkOrderDetail(PROP, "bukan-uuid", "awi")).toBeNull();
    expect(await getMyWorkOrderDetail(PROP, WO_ID, "  ")).toBeNull();
    expect(state.tables).toHaveLength(0);
  });

  it("listMyWorkOrders dan getMyWorkOrderDetail membaca WO rekan sedivisi memakai .in('created_by', peers)", async () => {
    const WO_ID = "55555555-5555-4555-8555-555555555552";
    state.jobRows = [{ id: WO_ID, kind: "wo", number: "WO/2026/12/0012", created_by: "gita", received_at: null }];
    const kitchenJobs = await listMyWorkOrders(PROP, " Dian ");
    expect(state.eqCalls).toEqual([
      ["property_id", PROP],
      ["kind", "wo"],
    ]);
    expect(state.inCalls).toEqual([["created_by", ["gita", "dian"]]]);
    expect(kitchenJobs).toHaveLength(1);

    state.eqCalls = [];
    state.inCalls = [];
    await listMyWorkOrders(PROP, "ridwan");
    expect(state.inCalls).toEqual([["created_by", ["rahadika", "ajo", "ridwan"]]]);

    state.eqCalls = [];
    state.inCalls = [];
    state.tables = [];
    state.jobRow = { id: WO_ID, kind: "wo", number: "WO/2026/12/0012", created_by: "gita", received_at: null };
    state.eventRows = [{ id: "e1", message: "WO dibuat", username: "gita", created_at: "2026-12-10T02:00:00Z" }];
    const peerDetail = await getMyWorkOrderDetail(PROP, WO_ID, "dian");
    expect(state.tables).toEqual(["eng_jobs", "eng_job_events"]);
    expect(state.inCalls).toEqual([["created_by", ["gita", "dian"]]]);
    expect(peerDetail?.job.created_by).toBe("gita");
  });

  it("listAllWorkOrders membaca seluruh WO lintas departemen tanpa filter created_by dan tahan tanpa kolom received_at", async () => {
    state.jobRows = [
      { id: "j-a", kind: "wo", number: "WO/2026/12/0020", created_by: "gita", department: "KITCHEN", received_at: null },
      { id: "j-b", kind: "wo", number: "WO/2026/12/0019", created_by: "meli", department: "SPA", received_at: "2026-12-12T04:00:00Z" },
    ];
    const all = await listAllWorkOrders(PROP);
    expect(state.eqCalls).toEqual([
      ["property_id", PROP],
      ["kind", "wo"],
    ]);
    expect(state.inCalls).toEqual([]);
    expect(all.map((j) => j.number)).toEqual(["WO/2026/12/0020", "WO/2026/12/0019"]);

    state.selects = [];
    state.missingReceivedAt = true;
    await listAllWorkOrders(PROP);
    expect(state.selects).toHaveLength(2);
    expect(state.selects[1]).not.toContain("received_at");
  });

  it("getJobDetail mengarahkan foto BAPP Google Drive ke /api/engineering/photo tanpa memanggil signedUrl Supabase, dan tetap mendukung jalur Supabase lama", async () => {
    const JOB_ID = "55555555-5555-4555-8555-555555555553";
    state.jobRow = { id: JOB_ID, kind: "wo", number: "WO/2026/12/0030", created_by: "devita", received_at: null };
    state.bappRow = {
      id: "b-1",
      number: "BAPP/2026/12/0001",
      completed_date: "2026-12-14",
      work_done: "Selesai",
      executor: "sendiri",
      worker_name: "Team Engineering",
      requester_signer: null,
      engineering_signer: null,
      photo_before_path: `gdrive:${PROP}/${JOB_ID}/1DriveBeforeFile12345`,
      photo_after_path: `gdrive:${PROP}/${JOB_ID}/1DriveAfterFile67890`,
      pph23: false,
      maker_name: null,
      maker_title: null,
      checker_name: null,
      checker_title: null,
      manager_name: null,
      manager_title: null,
      eng_bapp_lines: [],
    };
    const driveDetail = await getJobDetail(PROP, JOB_ID);
    expect(driveDetail?.bapp?.photoBeforeUrl).toBe(`/api/engineering/photo/${JOB_ID}/before`);
    expect(driveDetail?.bapp?.photoAfterUrl).toBe(`/api/engineering/photo/${JOB_ID}/after`);
    expect(state.signedUrlPaths).toHaveLength(0);

    // Jalur Supabase lama tetap mendapat signed URL, sedangkan jalur gdrive pekerjaan lain ditolak (null)
    state.bappRow = {
      ...state.bappRow,
      photo_before_path: `${PROP}/${JOB_ID}/bapp-sebelum-11111111-1111-4111-8111-111111111111.jpg`,
      photo_after_path: `gdrive:${PROP}/99999999-9999-4999-8999-999999999999/1OtherJobFile12345`,
    };
    const mixedDetail = await getJobDetail(PROP, JOB_ID);
    expect(mixedDetail?.bapp?.photoBeforeUrl).toBe(
      `https://signed.example/${PROP}/${JOB_ID}/bapp-sebelum-11111111-1111-4111-8111-111111111111.jpg`,
    );
    expect(mixedDetail?.bapp?.photoAfterUrl).toBeNull();
    expect(state.signedUrlPaths).toHaveLength(1);
  });
});
