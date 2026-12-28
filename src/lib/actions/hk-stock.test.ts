import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  rpc: vi.fn(),
  masterLookup: vi.fn(),
  syncSingleStoreSheet: vi.fn(),
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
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
  syncSingleStoreSheet: mocks.syncSingleStoreSheet,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    rpc: mocks.rpc,
    from: (table: string) => ({
      select: () => ({
        eq: (_col1: string, propId: string) => ({
          eq: (_col2: string, itemCode: string) => ({
            maybeSingle: () => mocks.masterLookup(table, propId, itemCode),
          }),
        }),
      }),
    }),
  })),
}));

import {
  createWebStockTransfer,
  deleteHkMovement,
  deleteHkWebItem,
  ensureCurrentWebStockMonths,
  openHkWebMonth,
  pullStoreSheetAndRefreshOpening,
  reconcileManualInWithVhp,
  recordHkDailyMovements,
  recordWipProductionAction,
  registerWipItemAction,
  saveHkWebItem,
  saveManualMenuOutAction,
  updateHkMovement,
  updateOrCancelWebStockTransfer,
} from "./hk-stock";

describe("hk-stock server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockReset();
    mocks.masterLookup.mockReset();
    mocks.masterLookup.mockResolvedValue({ data: null, error: null });
    vi.useFakeTimers();
    // Tetapkan tanggal WIB 2026-12-03 10:00 WIB agar seluruh uji masa tenggang deterministik
    vi.setSystemTime(new Date("2026-12-03T03:00:00Z"));
    mocks.currentUser.mockResolvedValue({
      id: "u-trian",
      role: "staff",
      propertyId: "prop-1",
      username: "trian",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("openHkWebMonth menerima catatan kosong opsional dengan teks bawaan, menolak >300 karakter, dan menolak arsip sheet", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { created: true, copied_items: 42, input_mode: "web" },
      error: null,
    });
    const ok = await openHkWebMonth("2026-12-01", "hk", "   ");
    expect(ok.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("open_web_stock_month", {
      p_store: "hk",
      p_target_month: "2026-12-01",
      p_change_note: "Pembukaan bulan stok web HK Housekeeping 2026-12",
    });

    const tooLong = await openHkWebMonth("2026-12-01", "hk", "a".repeat(301));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.error).toMatch(/maksimal 300/i);

    mocks.rpc.mockResolvedValueOnce({
      data: { created: false, copied_items: 0, input_mode: "sheet" },
      error: null,
    });
    const archiveRes = await openHkWebMonth("2026-11-01", "hk");
    expect(archiveRes.ok).toBe(false);
    if (!archiveRes.ok) expect(archiveRes.error).toMatch(/arsip Google Sheet/i);
  });

  it("recordHkDailyMovements menerima catatan opsional kosong dan meneruskan batch atomik ke RPC", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { inserted: 1, period_month: "2026-12-01" },
      error: null,
    });
    const res = await recordHkDailyMovements({
      store: "main",
      movementDate: "2026-12-02",
      entries: [{ itemCode: "1102001", qtyIn: 5, qtyOut: 0, location: "", note: null }],
    });
    expect(res.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("record_web_stock_movements", {
      p_store: "main",
      p_movement_date: "2026-12-02",
      p_entries: [{ itemCode: "1102001", qtyIn: 5, qtyOut: 0, location: null, note: null }],
    });
  });

  it("saveHkWebItem mewajibkan Master Barang VHP pada mode create, menolak kode kosong/non-VHP, menolak update tanpa alasan, dan menerjemahkan NO_CHANGES & ITEM_CODE_EXISTS", async () => {
    const emptyCode = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "create",
      itemCode: "",
      itemName: "Sabun Baru",
      unit: "Pcs",
      stockAwal: 10,
      averagePrice: 5000,
      changeNote: null,
    });
    expect(emptyCode.ok).toBe(false);
    if (!emptyCode.ok) expect(emptyCode.error).toMatch(/Master Barang VHP/i);

    const unknownCode = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "create",
      itemCode: "HKW-SABUN-BARU",
      itemName: "Sabun Baru",
      unit: "Pcs",
      stockAwal: 10,
      averagePrice: 5000,
      changeNote: null,
    });
    expect(unknownCode.ok).toBe(false);
    if (!unknownCode.ok) expect(unknownCode.error).toMatch(/belum terdaftar di Master Barang VHP/i);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.masterLookup.mockResolvedValueOnce({
      data: { item_code: "3301010", item_name: "Sabun Cair VHP 500ml", unit: "Btl", content: 500 },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: { created: true, item_code: "3301010" },
      error: null,
    });
    const created = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "create",
      itemCode: "003301010",
      itemName: "Nama Ketikan Bebas",
      unit: "Pcs",
      stockAwal: 10,
      averagePrice: 5000,
      changeNote: null,
    });
    expect(created.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "upsert_web_stock_item",
      expect.objectContaining({
        p_item_code: "3301010",
        p_item_name: "Sabun Cair VHP 500ml",
        p_unit: "Btl",
        p_content: 500,
        p_mode: "create",
        p_change_note: null,
      }),
    );

    const noReason = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "update",
      itemCode: "2200003",
      itemName: "Air Mineral",
      unit: "Carton",
      stockAwal: 21,
      averagePrice: 1354,
      expectedVersion: 1,
      changeNote: "",
    });
    expect(noReason.ok).toBe(false);
    if (!noReason.ok) expect(noReason.error).toMatch(/wajib diisi/i);

    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "NO_CHANGES" },
    });
    const noChanges = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "update",
      itemCode: "2200003",
      itemName: "Air Mineral",
      unit: "Carton",
      stockAwal: 21,
      averagePrice: 1354,
      expectedVersion: 1,
      changeNote: "Uji tanpa ubah",
    });
    expect(noChanges.ok).toBe(false);
    if (!noChanges.ok) expect(noChanges.error).toMatch(/Tidak ada perubahan/i);

    mocks.masterLookup.mockResolvedValueOnce({
      data: { item_code: "2200003", item_name: "Air Mineral", unit: "Carton", content: 1 },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "ITEM_CODE_EXISTS:2200003" },
    });
    const dupCode = await saveHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      mode: "create",
      itemCode: "2200003",
      itemName: "Air Mineral",
      unit: "Carton",
      stockAwal: 1,
      averagePrice: 1000,
    });
    expect(dupCode.ok).toBe(false);
    if (!dupCode.ok) expect(dupCode.error).toMatch(/ikon pensil/i);
  });

  it("deleteHkWebItem mewajibkan alasan >= 3 karakter dan mengembalikan hasMovementsCount bila ada transaksi", async () => {
    const missingReason = await deleteHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      changeNote: "ok",
    });
    expect(missingReason.ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "ITEM_HAS_MOVEMENTS:3" },
    });
    const hasMov = await deleteHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      changeNote: "Duplikat kode barang",
    });
    expect(hasMov.ok).toBe(false);
    if (!hasMov.ok) {
      expect(hasMov.hasMovementsCount).toBe(3);
      expect(hasMov.error).toContain("3 catatan");
    }
  });

  it("membuka backdate tanpa batas hari, menolak tanggal masa depan, dan membatasi input IN manual khusus General Store (Main)", async () => {
    // 1. Input IN manual di departemen selain Main Store (mis. HK) ditolak
    vi.setSystemTime(new Date("2027-01-10T03:00:00Z"));
    const hkManualIn = await recordHkDailyMovements({
      store: "hk",
      movementDate: "2027-01-06",
      entries: [{ itemCode: "2200003", qtyIn: 2, qtyOut: 0, location: "" }],
    });
    expect(hkManualIn.ok).toBe(false);
    if (!hkManualIn.ok) expect(hkManualIn.error).toMatch(/General Store \(Main\)/i);
    expect(mocks.rpc).not.toHaveBeenCalled();

    // 2. Backdate tanpa batas 3 hari: tanggal lama (mis. 06 Jan atau 01 Des bulan sebelumnya) diizinkan untuk Main Store IN & HK OUT
    mocks.rpc.mockResolvedValueOnce({ data: { inserted: 1, period_month: "2027-01-01" }, error: null });
    const mainBackdate = await recordHkDailyMovements({
      store: "main",
      movementDate: "2027-01-01",
      entries: [{ itemCode: "2200003", qtyIn: 2, qtyOut: 0, location: "" }],
    });
    expect(mainBackdate.ok).toBe(true);

    mocks.rpc.mockResolvedValueOnce({ data: { inserted: 1, period_month: "2026-12-01" }, error: null });
    const prevMonthBackdate = await recordHkDailyMovements({
      store: "hk",
      movementDate: "2026-12-15",
      entries: [{ itemCode: "2200003", qtyIn: 0, qtyOut: 2, location: "SRD" }],
    });
    expect(prevMonthBackdate.ok).toBe(true);
    mocks.rpc.mockClear();

    // 3. Tanggal masa depan tetap ditolak sebelum RPC
    vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
    const future = await recordHkDailyMovements({
      store: "main",
      movementDate: "2026-12-11",
      entries: [{ itemCode: "2200003", qtyIn: 2, qtyOut: 0, location: "" }],
    });
    expect(future.ok).toBe(false);
    if (!future.ok) expect(future.error).toMatch(/tidak boleh melebihi hari ini/i);
    expect(mocks.rpc).not.toHaveBeenCalled();

    // 4. Terjemahan galat IN_ONLY_MAIN_STORE dari RPC database
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "IN_ONLY_MAIN_STORE" } });
    const rpcInOnly = await recordHkDailyMovements({
      store: "main",
      movementDate: "2026-12-10",
      entries: [{ itemCode: "2200003", qtyIn: 1, qtyOut: 0, location: "" }],
    });
    expect(rpcInOnly.ok).toBe(false);
    if (!rpcInOnly.ok) expect(rpcInOnly.error).toMatch(/General Store \(Main\)/i);
  });

  it("membatasi akun devita hanya HK & Engineering, boleh tambah barang/input harian OUT, dan menolak edit/hapus bagi non-editor", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });

    // Devita boleh input harian OUT & tambah barang di HK dan Engineering (IN manual khusus Main Store)
    mocks.rpc.mockResolvedValueOnce({ data: { inserted: 1, period_month: "2026-12-01" }, error: null });
    const devitaEngOut = await recordHkDailyMovements({
      store: "eng",
      movementDate: "2026-12-02",
      entries: [{ itemCode: "ENW-LAMPU", qtyIn: 0, qtyOut: 4, location: "Kamar 101" }],
    });
    expect(devitaEngOut.ok).toBe(true);

    mocks.masterLookup.mockResolvedValueOnce({
      data: { item_code: "4401001", item_name: "Kabel NYM 2x1.5", unit: "Roll", content: 1 },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: { created: true, item_code: "4401001" }, error: null });
    const devitaAdd = await saveHkWebItem({
      store: "eng",
      periodMonth: "2026-12-01",
      mode: "create",
      itemCode: "4401001",
      itemName: "Kabel NYM 2x1.5",
      unit: "Roll",
      stockAwal: 2,
      averagePrice: 120000,
    });
    expect(devitaAdd.ok).toBe(true);

    // Devita ditolak di Main Store dan Minuman
    const devitaMain = await recordHkDailyMovements({
      store: "main",
      movementDate: "2026-12-02",
      entries: [{ itemCode: "1102001", qtyIn: 1, qtyOut: 0, location: "" }],
    });
    expect(devitaMain.ok).toBe(false);
    if (!devitaMain.ok) expect(devitaMain.error).toMatch(/tidak memiliki izin/i);

    // Devita dan staf biasa ditolak saat edit barang (ikon pensil), hapus barang, atau ubah/hapus riwayat transaksi
    for (const nonEditor of ["devita", "staf_baru", "staf_lain"]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${nonEditor}`,
        role: "staff",
        propertyId: "prop-1",
        username: nonEditor,
      });

      const editItem = await saveHkWebItem({
        store: "hk",
        periodMonth: "2026-12-01",
        mode: "update",
        itemCode: "2200003",
        itemName: "Air Mineral",
        unit: "Carton",
        stockAwal: 25,
        averagePrice: 1354,
        expectedVersion: 1,
        changeNote: "Coba ubah",
      });
      expect(editItem.ok, `editItem ${nonEditor}`).toBe(false);
      if (!editItem.ok) expect(editItem.error).toMatch(/Trian, Hera, Amy, Demon, dan Farras/i);

      const delItem = await deleteHkWebItem({
        store: "hk",
        periodMonth: "2026-12-01",
        itemCode: "2200003",
        changeNote: "Coba hapus",
      });
      expect(delItem.ok, `delItem ${nonEditor}`).toBe(false);

      const editMov = await updateHkMovement({
        id: "mov-1",
        movementDate: "2026-12-02",
        qtyIn: 3,
        qtyOut: 0,
        location: "",
        changeNote: "Coba edit",
      });
      expect(editMov.ok, `editMov ${nonEditor}`).toBe(false);

      const delMov = await deleteHkMovement("mov-1", "Coba hapus");
      expect(delMov.ok, `delMov ${nonEditor}`).toBe(false);
    }

    // Editor berizin (awi, trian, hera, demon, farras) lolos pengecekan RBAC edit
    for (const editor of ["awi", "trian", "hera", "demon", "farras"]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${editor}`,
        role: editor === "trian" || editor === "awi" || editor === "hera" ? "staff" : "admin",
        propertyId: "prop-1",
        username: editor,
      });
      mocks.rpc.mockResolvedValueOnce({ data: { updated: true }, error: null });
      const okEdit = await updateHkMovement({
        id: "mov-1",
        movementDate: "2026-12-01",
        qtyIn: 3,
        qtyOut: 0,
        location: "",
        changeNote: "Koreksi bon gudang",
      });
      expect(okEdit.ok, `editor ${editor}`).toBe(true);
    }
  });

  it("menolak pembukaan/mutasi bulan masa depan pada seluruh server action stok dan menerjemahkan FUTURE_MONTH_NOT_ALLOWED", async () => {
    // Hari ini 2026-12-03 -> 2027-01-01 adalah bulan masa depan
    const openFuture = await openHkWebMonth("2027-01-01", "hk");
    expect(openFuture.ok).toBe(false);
    if (!openFuture.ok) expect(openFuture.error).toMatch(/belum memasuki bulan berjalan/i);

    const autoFuture = await ensureCurrentWebStockMonths("2027-01-01", ["hk", "eng"]);
    expect(autoFuture.ok).toBe(false);
    if (!autoFuture.ok) expect(autoFuture.error).toMatch(/belum memasuki bulan berjalan/i);

    const saveFuture = await saveHkWebItem({
      store: "hk",
      periodMonth: "2027-01-01",
      mode: "create",
      itemCode: "",
      itemName: "Barang Masa Depan",
      unit: "Pcs",
      stockAwal: 5,
      averagePrice: 1000,
    });
    expect(saveFuture.ok).toBe(false);
    if (!saveFuture.ok) expect(saveFuture.error).toMatch(/belum memasuki bulan berjalan/i);

    const delFuture = await deleteHkWebItem({
      store: "hk",
      periodMonth: "2027-01-01",
      itemCode: "2200003",
      changeNote: "Uji hapus bulan depan",
    });
    expect(delFuture.ok).toBe(false);
    if (!delFuture.ok) expect(delFuture.error).toMatch(/belum memasuki bulan berjalan/i);
    expect(mocks.rpc).not.toHaveBeenCalled();

    // Uji penerjemahan error RPC FUTURE_MONTH_NOT_ALLOWED bila lolos validasi jam klien/server
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "FUTURE_MONTH_NOT_ALLOWED:2026-12-01" },
    });
    const translated = await openHkWebMonth("2026-12-01", "hk");
    expect(translated.ok).toBe(false);
    if (!translated.ok) expect(translated.error).toMatch(/bulan masa depan/i);
  });

  it("membatasi pullStoreSheetAndRefreshOpening khusus editor (awi, trian, hera, demon, farras) dan menolak devita, staf_baru, fadil", async () => {
    const prevTarget = process.env.SHEETS_PROPERTY_ID;
    process.env.SHEETS_PROPERTY_ID = "prop-1";
    try {
      for (const blocked of ["devita", "staf_baru", "fadil"]) {
        mocks.currentUser.mockResolvedValue({
          id: `u-${blocked}`,
          role: "staff",
          propertyId: "prop-1",
          username: blocked,
        });
        const res = await pullStoreSheetAndRefreshOpening("hk");
        expect(res.ok, blocked).toBe(false);
        if (!res.ok) expect(res.error).toMatch(/Trian, Hera, Amy, Demon, dan Farras/i);
      }
      expect(mocks.syncSingleStoreSheet).not.toHaveBeenCalled();

      for (const editor of ["awi", "trian", "hera"]) {
        mocks.currentUser.mockResolvedValue({
          id: `u-${editor}`,
          role: "staff",
          propertyId: "prop-1",
          username: editor,
        });
        mocks.syncSingleStoreSheet.mockResolvedValueOnce({
          source: "hk",
          label: "HK",
          status: "unchanged",
          message: "ok",
          carryOver: [],
        });
        const ok = await pullStoreSheetAndRefreshOpening("hk");
        expect(ok.ok, editor).toBe(true);
      }
      expect(mocks.syncSingleStoreSheet).toHaveBeenCalledWith("prop-1", "hk");
      expect(mocks.syncSingleStoreSheet).toHaveBeenCalledTimes(3);
    } finally {
      if (prevTarget === undefined) delete process.env.SHEETS_PROPERTY_ID;
      else process.env.SHEETS_PROPERTY_ID = prevTarget;
    }
  });

  it("menolak tanggal kalender mustahil (mis. 2026-11-31) pada updateHkMovement sebelum memanggil RPC", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-trian",
      role: "staff",
      propertyId: "prop-1",
      username: "trian",
    });
    const bad = await updateHkMovement({
      id: "mov-1",
      movementDate: "2026-11-31",
      qtyIn: 2,
      qtyOut: 0,
      location: "",
      changeNote: "Koreksi tanggal salah",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/Tanggal catatan tidak valid/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("menerjemahkan INVALID_STORE ke pesan migrasi 0096 dan menegakkan RBAC devita untuk 6 outlet Daily Inventory", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });
    // Laundry termasuk gudang devita sejak 11 Des 2026, jadi tidak ada di daftar tolak ini.
    for (const outlet of ["kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro", "security", "spa", "banquet", "hrd", "souvenir", "sport", "admin", "sales", "front_office"] as const) {
      const blocked = await openHkWebMonth("2026-12-01", outlet);
      expect(blocked.ok, outlet).toBe(false);
      if (!blocked.ok) expect(blocked.error).toMatch(/tidak memiliki izin/i);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.currentUser.mockResolvedValue({
      id: "u-trian",
      role: "staff",
      propertyId: "prop-1",
      username: "trian",
    });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "INVALID_STORE" } });
    const missing0096 = await openHkWebMonth("2026-12-01", "kitchen");
    expect(missing0096.ok).toBe(false);
    if (!missing0096.ok) {
      expect(missing0096.error).toMatch(/0096_daily_inventory_outlet_stores\.sql/);
      expect(missing0096.error).toMatch(/0110_inventory_pdf_divisions\.sql/);
    }

    for (const pdfStore of ["security", "spa", "banquet", "laundry", "hrd", "souvenir", "sport", "admin", "sales", "front_office"] as const) {
      mocks.rpc.mockResolvedValueOnce({ data: { created: true, copied_items: 0, input_mode: "web" }, error: null });
      const opened = await openHkWebMonth("2026-12-01", pdfStore);
      expect(opened.ok, pdfStore).toBe(true);
    }
  });

  it("createWebStockTransfer mengizinkan devita kirim dari hk/eng ke divisi aktif lain, menolak bev/divisi sama/read-only gm & owner", async () => {
    // Devita boleh kirim dari hk ke kitchen (Opsi A + aturan akun terbatas)
    mocks.currentUser.mockResolvedValue({ id: "u-devita", role: "staff", propertyId: "prop-1", username: "devita" });
    mocks.rpc.mockResolvedValueOnce({ data: { id: "tr-1", item_name: "Sabun Cair", period_month: "2026-12-01" }, error: null });
    const devitaOk = await createWebStockTransfer({
      fromStore: "hk",
      toStore: "kitchen",
      transferDate: "2026-12-03",
      itemCode: "3304051",
      qty: 3,
      docNo: "BON-01",
      note: "Kirim ke kitchen",
    });
    expect(devitaOk.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("create_web_stock_transfer", {
      p_from_store: "hk",
      p_to_store: "kitchen",
      p_transfer_date: "2026-12-03",
      p_item_code: "3304051",
      p_qty: 3,
      p_doc_no: "BON-01",
      p_note: "Kirim ke kitchen",
    });

    // Devita tidak boleh kirim dari divisi bukan miliknya (main)
    const devitaWrongOrigin = await createWebStockTransfer({
      fromStore: "main",
      toStore: "kitchen",
      transferDate: "2026-12-03",
      itemCode: "1100001",
      qty: 2,
    });
    expect(devitaWrongOrigin.ok).toBe(false);
    if (!devitaWrongOrigin.ok) expect(devitaWrongOrigin.error).toMatch(/tidak memiliki izin/i);

    // Tujuan bev (disembunyikan) & divisi sama wajib ditolak
    mocks.currentUser.mockResolvedValue({ id: "u-trian", role: "staff", propertyId: "prop-1", username: "trian" });
    const toBev = await createWebStockTransfer({
      fromStore: "main",
      toStore: "bev",
      transferDate: "2026-12-03",
      itemCode: "2200001",
      qty: 2,
    });
    expect(toBev.ok).toBe(false);
    const sameStore = await createWebStockTransfer({
      fromStore: "hk",
      toStore: "hk",
      transferDate: "2026-12-03",
      itemCode: "3304051",
      qty: 1,
    });
    expect(sameStore.ok).toBe(false);

    // Akun read-only (gm & direksi) diblokir total
    for (const ro of ["gm", "direksi"]) {
      mocks.currentUser.mockResolvedValue({ id: `u-${ro}`, role: "staff", propertyId: "prop-1", username: ro });
      const blocked = await createWebStockTransfer({
        fromStore: "hk",
        toStore: "kitchen",
        transferDate: "2026-12-03",
        itemCode: "3304051",
        qty: 1,
      });
      expect(blocked.ok, ro).toBe(false);
      if (!blocked.ok) expect(blocked.error).toMatch(/read-only/i);
    }
  });

  it("updateOrCancelWebStockTransfer hanya untuk editor ber-OCC & alasan wajib; reconcileManualInWithVhp menegakkan RBAC & read-only", async () => {
    for (const nonEditor of ["devita", "staf_baru", "fadil", "gm", "direksi"]) {
      mocks.currentUser.mockResolvedValue({ id: `u-${nonEditor}`, role: "staff", propertyId: "prop-1", username: nonEditor });
      const blocked = await updateOrCancelWebStockTransfer({
        transferId: "tr-1",
        expectedVersion: 1,
        action: "cancel",
        changeNote: "Salah kirim",
      });
      expect(blocked.ok, nonEditor).toBe(false);
    }

    mocks.currentUser.mockResolvedValue({ id: "u-farras", role: "admin", propertyId: "prop-1", username: "farras" });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "TRANSFER_CONFLICT" } });
    const conflict = await updateOrCancelWebStockTransfer({
      transferId: "tr-1",
      expectedVersion: 1,
      action: "update",
      qty: 5,
      changeNote: "Koreksi jumlah bon",
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error).toMatch(/baru saja diubah/i);

    mocks.rpc.mockResolvedValueOnce({ data: { reconciled: true }, error: null });
    const recOk = await reconcileManualInWithVhp({
      store: "sg_food",
      manualMovementId: "man-1",
      vhpMovementId: "vhp-1",
    });
    expect(recOk.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("reconcile_manual_in_with_vhp", {
      p_store: "sg_food",
      p_manual_movement_id: "man-1",
      p_vhp_movement_id: "vhp-1",
      p_change_note: "Cocokkan masuk manual dengan data Receiving VHP",
    });

    // Akun read-only ditolak rekonsiliasi
    mocks.currentUser.mockResolvedValue({ id: "u-direksi", role: "staff", propertyId: "prop-1", username: "direksi" });
    const recBlocked = await reconcileManualInWithVhp({
      store: "sg_food",
      manualMovementId: "man-1",
      vhpMovementId: "vhp-1",
    });
    expect(recBlocked.ok).toBe(false);
    if (!recBlocked.ok) expect(recBlocked.error).toMatch(/read-only/i);

    // Terjemahan error guard 0112 pada edit/hapus movement & item
    mocks.currentUser.mockResolvedValue({ id: "u-trian", role: "staff", propertyId: "prop-1", username: "trian" });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "USE_TRANSFER_RPC" } });
    const transferGuard = await deleteHkMovement("mov-tr", "Hapus transfer");
    expect(transferGuard.ok).toBe(false);
    if (!transferGuard.ok) expect(transferGuard.error).toMatch(/Outgoing|Kirim Transfer/i);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "VHP_MOVEMENT_READONLY" } });
    const vhpGuard = await deleteHkMovement("mov-vhp", "Hapus VHP");
    expect(vhpGuard.ok).toBe(false);
    if (!vhpGuard.ok) expect(vhpGuard.error).toMatch(/Receiving VHP/i);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "ITEM_HAS_LINKED_TRANSFERS" } });
    const itemGuard = await deleteHkWebItem({
      store: "hk",
      periodMonth: "2026-12-01",
      itemCode: "2200003",
      forceWithMovements: true,
      changeNote: "Coba hapus paksa",
    });
    expect(itemGuard.ok).toBe(false);
    if (!itemGuard.ok) expect(itemGuard.error).toMatch(/Outgoing\/Ingoing|transaksi VHP|Barang Setengah Jadi/i);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "WIP_IN_ONLY_QTY_IN" } });
    const wipInErr = await updateHkMovement({
      id: "mov-wip-in",
      movementDate: "2026-12-03",
      qtyIn: 0,
      qtyOut: 2,
      location: "Kitchen",
      changeNote: "Coba ubah arah WIP IN",
    });
    expect(wipInErr.ok).toBe(false);
    if (!wipInErr.ok) expect(wipInErr.error).toMatch(/WIP IN/i);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "WIP_OUT_ONLY_QTY_OUT" } });
    const wipOutErr = await updateHkMovement({
      id: "mov-wip-out",
      movementDate: "2026-12-03",
      qtyIn: 2,
      qtyOut: 0,
      location: "",
      changeNote: "Coba ubah arah WIP OUT",
    });
    expect(wipOutErr.ok).toBe(false);
    if (!wipOutErr.ok) expect(wipOutErr.error).toMatch(/WIP OUT/i);
  });

  it("registerWipItemAction & recordWipProductionAction khusus F&B (Kitchen/Bistro/SG), serta saveManualMenuOutAction khusus Breakfast FIT & Banquet", async () => {
    // Non-F&B store (hk/eng) ditolak untuk Barang Setengah Jadi
    const badWip = await registerWipItemAction({
      store: "hk",
      periodMonth: "2026-12-01",
      recipeNo: 103066,
      itemName: "DOUGH PIZZA NEW",
      stockAwal: 5,
    });
    expect(badWip.ok).toBe(false);
    if (!badWip.ok) expect(badWip.error).toMatch(/F&B/i);

    // Kitchen diterima dan memanggil RPC register_wip_item & record_wip_production
    mocks.rpc.mockResolvedValueOnce({ data: { item_code: "WIP-103066" }, error: null });
    const okWip = await registerWipItemAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      recipeNo: 103066,
      itemName: "DOUGH PIZZA NEW",
      stockAwal: 5,
    });
    expect(okWip.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("register_wip_item", expect.objectContaining({ p_store: "kitchen", p_recipe_no: 103066 }));

    mocks.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    const okProd = await recordWipProductionAction({
      store: "kitchen",
      movementDate: "2026-12-03",
      recipeNo: 103066,
      itemName: "DOUGH PIZZA NEW",
      qtyProduced: 5,
      ingredients: [{ itemCode: "1107030", qtyOut: 0.75, itemName: "Tepung Terigu", unit: "Kg" }],
    });
    expect(okProd.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("record_wip_production", expect.objectContaining({ p_store: "kitchen", p_qty_produced: 5 }));

    // Menu bukan Breakfast FIT / Banquet ditolak
    const badMenu = await saveManualMenuOutAction({
      saleDate: "2026-12-03",
      deptNo: 1,
      artNo: 101,
      menuName: "Nasi Goreng",
      qtySold: 5,
      lines: [{ targetStore: "kitchen", itemCode: "1107030", qtyPerPortion: 0.2 }],
    });
    expect(badMenu.ok).toBe(false);
    if (!badMenu.ok) expect(badMenu.error).toMatch(/Breakfast FIT dan Banquet/i);

    // Breakfast FIT (termasuk varian "Breakfast Package FIT") diterima dan memanggil RPC save_pos_manual_menu_out
    mocks.rpc.mockResolvedValueOnce({ data: { lines_saved: 1 }, error: null });
    const okMenu = await saveManualMenuOutAction({
      saleDate: "2026-12-03",
      deptNo: 1,
      artNo: 1603,
      menuName: "Breakfast Package FIT",
      qtySold: 20,
      lines: [{ targetStore: "kitchen", itemCode: "1101001", itemName: "Telur Ayam", unit: "Kg", qtyPerPortion: 0.1 }],
    });
    expect(okMenu.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "save_pos_manual_menu_out",
      expect.objectContaining({ p_menu_name: "Breakfast Package FIT", p_qty_sold: 20 }),
    );

    // deleteHkMovement menerjemahkan guard USE_MANUAL_MENU_RPC dari migrasi 0126
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "USE_MANUAL_MENU_RPC" } });
    const manualGuard = await deleteHkMovement("mov-manual-menu", "Coba hapus langsung");
    expect(manualGuard.ok).toBe(false);
    if (!manualGuard.ok) expect(manualGuard.error).toMatch(/Breakfast FIT & Banquet/i);

    // Akun non-F&B (marketing fadil & security andri) tetap ditolak oleh saveManualMenuOutAction bahkan saat lines: []
    for (const blockedUser of ["fadil", "andri"]) {
      mocks.currentUser.mockResolvedValue({ id: `u-${blockedUser}`, role: "staff", propertyId: "prop-1", username: blockedUser });
      const blockedRes = await saveManualMenuOutAction({
        saleDate: "2026-12-03",
        deptNo: 1,
        artNo: 1603,
        menuName: "Breakfast FIT",
        qtySold: 10,
        lines: [],
      });
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) expect(blockedRes.error).toMatch(/tidak memiliki izin/i);
    }

    // Akun kitchen (gita) diizinkan menyimpan bahan kitchen untuk Breakfast FIT
    mocks.currentUser.mockResolvedValue({ id: "u-gita", role: "staff", propertyId: "prop-1", username: "gita" });
    mocks.rpc.mockResolvedValueOnce({ data: { lines_saved: 1 }, error: null });
    const gitaRes = await saveManualMenuOutAction({
      saleDate: "2026-12-03",
      deptNo: 1,
      artNo: 1603,
      menuName: "Breakfast FIT",
      qtySold: 10,
      lines: [{ targetStore: "kitchen", itemCode: "1101001", itemName: "Telur Ayam", unit: "Kg", qtyPerPortion: 0.1 }],
    });
    expect(gitaRes.ok).toBe(true);
  });

  it("mengunci input OUT manual untuk seluruh departemen kecuali Engineering, Housekeeping, Kitchen, dan Spa serta menerjemahkan galat OUT_MANUAL_LOCKED_STORE", async () => {
    vi.setSystemTime(new Date("2026-12-15T03:00:00Z"));
    mocks.currentUser.mockResolvedValue({ id: "u-farras", role: "staff", propertyId: "prop-1", username: "farras" });

    // Departemen terkunci (mis. DBC, Bar, SG Food, SG Bev, Bistro, Main Store): ditolak sebelum RPC
    for (const lockedStore of ["dbc", "bar", "sg_food", "sg_bev", "bistro", "main"] as const) {
      const res = await recordHkDailyMovements({
        store: lockedStore,
        movementDate: "2026-12-15",
        entries: [{ itemCode: "2201200", qtyIn: 0, qtyOut: 1, location: "Pemakaian", movementKind: "out_sales" }],
      });
      expect(res.ok, lockedStore).toBe(false);
      if (!res.ok) {
        expect(res.error).toMatch(/dikunci/i);
        expect(res.error).toMatch(/Outgoing/i);
      }
    }
    expect(mocks.rpc).not.toHaveBeenCalled();

    // Main Store masih tetap bisa input IN manual (Receiving)
    mocks.rpc.mockResolvedValueOnce({ data: { inserted: 1, period_month: "2026-12-01" }, error: null });
    const mainInOk = await recordHkDailyMovements({
      store: "main",
      movementDate: "2026-12-15",
      entries: [{ itemCode: "2200003", qtyIn: 5, qtyOut: 0, location: "", movementKind: "in_manual" }],
    });
    expect(mainInOk.ok).toBe(true);

    // Engineering, HK, Kitchen, dan Spa tetap diizinkan input OUT manual
    for (const allowedStore of ["eng", "hk", "kitchen", "spa"] as const) {
      mocks.rpc.mockResolvedValueOnce({ data: { inserted: 1, period_month: "2026-12-01" }, error: null });
      const res = await recordHkDailyMovements({
        store: allowedStore,
        movementDate: "2026-12-15",
        entries: [{ itemCode: "2200003", qtyIn: 0, qtyOut: 2, location: "Pemakaian" }],
      });
      expect(res.ok, allowedStore).toBe(true);
    }

    // Terjemahan galat OUT_MANUAL_LOCKED_STORE dari RPC database (record & update)
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "OUT_MANUAL_LOCKED_STORE" } });
    const rpcLocked = await updateHkMovement({
      id: "mov-dbc-1",
      movementDate: "2026-12-15",
      qtyIn: 0,
      qtyOut: 1,
      location: "Pemakaian",
      changeNote: "Coba ubah OUT di departemen terkunci",
    });
    expect(rpcLocked.ok).toBe(false);
    if (!rpcLocked.ok) {
      expect(rpcLocked.error).toMatch(/OUT manual untuk departemen ini dikunci/i);
      expect(rpcLocked.error).toMatch(/Engineering, Housekeeping, Kitchen, dan Spa/i);
    }
  });
});
