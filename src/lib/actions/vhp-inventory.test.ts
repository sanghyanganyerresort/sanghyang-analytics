import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
  searchVhpMasterItems: vi.fn(),
  getVhpMasterGroups: vi.fn(),
  getVhpPosDailyAuditSummary: vi.fn(),
  getVhpPosDailyConsumption: vi.fn(),
  getReceivingHistorySummary: vi.fn(),
  getVhpInventoryAuditAlerts: vi.fn(),
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
  dbTransaction: vi.fn(),
  dbQueryRaw: vi.fn(),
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

vi.mock("@/lib/sheets/vhp-master-queries", () => ({
  searchVhpMasterItems: mocks.searchVhpMasterItems,
  getVhpMasterGroups: mocks.getVhpMasterGroups,
  getVhpPosDailyAuditSummary: mocks.getVhpPosDailyAuditSummary,
  getVhpPosDailyConsumption: mocks.getVhpPosDailyConsumption,
  getReceivingHistorySummary: mocks.getReceivingHistorySummary,
  getVhpInventoryAuditAlerts: mocks.getVhpInventoryAuditAlerts,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: mocks.maybeSingle,
          }),
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: mocks.dbTransaction,
    $queryRaw: mocks.dbQueryRaw,
  },
}));

import { CACHE_TAGS } from "@/lib/cache/tags";
import {
  addItemFromVhpMasterAction,
  getManualMenuOutDailyAction,
  getReceivingHistorySummaryAction,
  getVhpInventoryAuditAlertsAction,
  getVhpMasterGroupsAction,
  getVhpPosDailyAuditAction,
  getVhpPosDailyConsumptionAction,
  recalculateVhpPosAuditAction,
  reconcileManualOutWithVhpAction,
  searchVhpMasterItemsAction,
} from "./vhp-inventory";

describe("vhp-inventory server actions (Master Barang, Audit POS/COGS, & Rekonsiliasi OUT)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T03:00:00Z"));
    mocks.currentUser.mockResolvedValue({
      id: "u-farras",
      role: "admin",
      propertyId: "prop-1",
      username: "farras",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("addItemFromVhpMasterAction membawa kode, satuan, content, & harga VHP ke upsert_web_stock_item dan menginvalidasi cache", async () => {
    mocks.maybeSingle.mockResolvedValueOnce({
      data: {
        item_code: "1100001",
        item_name: "Ayam",
        unit: "Kg",
        content: 1000,
        vk_preis: 34789.93,
        ek_aktuell: 34500,
      },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: { created: true, item_code: "1100001" }, error: null });

    const res = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "1100001",
      stockAwal: 5,
    });

    expect(res.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("upsert_web_stock_item", {
      p_store: "kitchen",
      p_period_month: "2026-12-01",
      p_item_code: "1100001",
      p_item_name: "Ayam",
      p_unit: "Kg",
      p_stock_awal: 5,
      p_average_price: 34789.93,
      p_expected_version: null,
      p_mode: "create",
      p_change_note: "Tambah dari Master Barang VHP (1100001)",
      p_content: 1000,
      p_last_price: 34500,
    });
    expect(mocks.invalidateTags).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
  });

  it("addItemFromVhpMasterAction dengan priceSource='none' tidak mengisi harga stok dan memblokir akun direksi baca-saja", async () => {
    mocks.maybeSingle.mockResolvedValueOnce({
      data: {
        item_code: "1100001",
        item_name: "Ayam",
        unit: "Kg",
        content: 1000,
        vk_preis: 34789.93,
        ek_aktuell: 34500,
      },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: { created: true, item_code: "1100001" }, error: null });

    const res = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "001100001",
      stockAwal: 0,
      priceSource: "none",
    });

    expect(res.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("upsert_web_stock_item", {
      p_store: "kitchen",
      p_period_month: "2026-12-01",
      p_item_code: "1100001",
      p_item_name: "Ayam",
      p_unit: "Kg",
      p_stock_awal: 0,
      p_average_price: null,
      p_expected_version: null,
      p_mode: "create",
      p_change_note: "Tambah dari Master Barang VHP (1100001)",
      p_content: 1000,
      p_last_price: null,
    });

    mocks.currentUser.mockResolvedValueOnce({
      id: "u-direksi",
      role: "viewer",
      propertyId: "prop-1",
      username: "direksi",
    });
    const direksiAdd = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "1100001",
      stockAwal: 1,
      priceSource: "none",
    });
    expect(direksiAdd.ok).toBe(false);
    if (!direksiAdd.ok) expect(direksiAdd.error).toMatch(/read-only/i);
  });

  it("menegakkan RBAC ketat: gm/owner baca-saja, devita khusus hk/eng dan ditolak dari Audit POS/COGS", async () => {
    // 1. Akun baca-saja (gm)
    mocks.currentUser.mockResolvedValue({
      id: "u-gm",
      role: "viewer",
      propertyId: "prop-1",
      username: "gm",
    });
    mocks.searchVhpMasterItems.mockResolvedValueOnce({ schemaReady: true, items: [], total: 0 });
    const gmSearch = await searchVhpMasterItemsAction({ query: "ayam" });
    expect(gmSearch.ok).toBe(true);

    const gmAdd = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "1100001",
      stockAwal: 1,
    });
    expect(gmAdd.ok).toBe(false);
    if (!gmAdd.ok) expect(gmAdd.error).toMatch(/read-only/i);

    const gmReconcile = await reconcileManualOutWithVhpAction({
      store: "sg_food",
      manualMovementId: "m1",
      vhpMovementId: "v1",
    });
    expect(gmReconcile.ok).toBe(false);
    if (!gmReconcile.ok) expect(gmReconcile.error).toMatch(/read-only/i);

    // 2. Akun terbatas Data Sheets (devita: hanya hk & eng)
    mocks.currentUser.mockResolvedValue({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });
    const devitaPosAudit = await getVhpPosDailyAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
    expect(devitaPosAudit.ok).toBe(false);

    const devitaKitchenAdd = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "1100001",
      stockAwal: 1,
    });
    expect(devitaKitchenAdd.ok).toBe(false);
    if (!devitaKitchenAdd.ok) expect(devitaKitchenAdd.error).toMatch(/izin/i);

    const devitaAllCons = await getVhpPosDailyConsumptionAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
    expect(devitaAllCons.ok).toBe(false);

    // Meski devita punya akses gudang hk/eng, ia tetap WAJIB ditolak membaca rekap COGS/OUT POS kasir
    const devitaHkCons = await getVhpPosDailyConsumptionAction({
      store: "hk",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-08",
    });
    expect(devitaHkCons.ok).toBe(false);
    if (!devitaHkCons.ok) expect(devitaHkCons.error).toMatch(/izin/i);
    expect(mocks.getVhpPosDailyConsumption).not.toHaveBeenCalled();
  });

  it("reconcileManualOutWithVhpAction memanggil RPC reconcile_manual_out_with_vhp dan menyegarkan cache", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { reconciled: true }, error: null });
    const res = await reconcileManualOutWithVhpAction({
      store: "sg_food",
      manualMovementId: "mov-manual-1",
      vhpMovementId: "mov-vhp-1",
      changeNote: "Sesuai resep POS 8 Des",
    });
    expect(res.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("reconcile_manual_out_with_vhp", {
      p_store: "sg_food",
      p_manual_movement_id: "mov-manual-1",
      p_vhp_movement_id: "mov-vhp-1",
      p_change_note: "Sesuai resep POS 8 Des",
    });
    expect(mocks.invalidateTags).toHaveBeenCalledTimes(1);
  });

  it("menormalkan nol di depan pada addItemFromVhpMasterAction dan menerjemahkan RECONCILE_MONTH_MISMATCH", async () => {
    mocks.maybeSingle.mockResolvedValueOnce({
      data: {
        item_code: "1100001",
        item_name: "Ayam",
        unit: "Kg",
        content: 1000,
        vk_preis: 34789.93,
        ek_aktuell: 34500,
      },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: { created: true, item_code: "1100001" }, error: null });
    const addRes = await addItemFromVhpMasterAction({
      store: "kitchen",
      periodMonth: "2026-12-01",
      itemCode: "001100001",
      stockAwal: 2,
    });
    expect(addRes.ok).toBe(true);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "RECONCILE_MONTH_MISMATCH" } });
    const badMonth = await reconcileManualOutWithVhpAction({
      store: "sg_food",
      manualMovementId: "mov-dec",
      vhpMovementId: "mov-nov",
    });
    expect(badMonth.ok).toBe(false);
    if (!badMonth.ok) expect(badMonth.error).toMatch(/bulan stok yang sama/i);
  });

  it("getReceivingHistorySummaryAction membatasi devita ke hk/laundry/eng, mengizinkan gm semua divisi, dan menolak Direksi (owner/direksi) di semua aksi baca Daily Inventory", async () => {
    mocks.getReceivingHistorySummary.mockResolvedValue({
      schemaReady: true,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      allowedStores: ["hk", "eng"],
      counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
      receivings: [],
      transfers: [],
    });

    mocks.currentUser.mockResolvedValueOnce({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });
    const devitaAll = await getReceivingHistorySummaryAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" });
    expect(devitaAll.ok).toBe(true);
    expect(mocks.getReceivingHistorySummary).toHaveBeenCalledWith("prop-1", {
      allowedStores: ["hk", "laundry", "eng"],
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      storeFilter: null,
    });

    mocks.currentUser.mockResolvedValueOnce({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });
    const devitaMain = await getReceivingHistorySummaryAction({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      store: "main",
    });
    expect(devitaMain.ok).toBe(false);
    if (!devitaMain.ok) expect(devitaMain.error).toMatch(/izin/i);

    mocks.currentUser.mockResolvedValueOnce({
      id: "u-gm",
      role: "viewer",
      propertyId: "prop-1",
      username: "gm",
    });
    const gmRes = await getReceivingHistorySummaryAction({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      store: "main",
    });
    expect(gmRes.ok).toBe(true);

    // Direksi (owner / direksi) dan Marketing (fadil) tidak punya akses Daily Inventory dan WAJIB ditolak di semua aksi baca Daily Inventory / Master / Audit POS
    mocks.getReceivingHistorySummary.mockClear();
    for (const username of ["owner", "direksi", "fadil"]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${username}`,
        role: username === "fadil" ? "staff" : "viewer",
        propertyId: "prop-1",
        username,
      });
      const rcv = await getReceivingHistorySummaryAction({
        dateFrom: "2026-12-01",
        dateTo: "2026-12-09",
        store: "main",
      });
      expect(rcv.ok, `${username} receiving`).toBe(false);
      const search = await searchVhpMasterItemsAction({ query: "ayam" });
      expect(search.ok, `${username} searchMaster`).toBe(false);
      const groups = await getVhpMasterGroupsAction();
      expect(groups.ok, `${username} masterGroups`).toBe(false);
      const posAudit = await getVhpPosDailyAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" });
      expect(posAudit.ok, `${username} posAudit`).toBe(false);
      const posCons = await getVhpPosDailyConsumptionAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" });
      expect(posCons.ok, `${username} posCons`).toBe(false);
      const alerts = await getVhpInventoryAuditAlertsAction({ periodMonth: "2026-12-01" });
      expect(alerts.ok, `${username} auditAlerts`).toBe(false);
    }
    expect(mocks.getReceivingHistorySummary).not.toHaveBeenCalled();
    expect(mocks.searchVhpMasterItems).not.toHaveBeenCalled();
    expect(mocks.getVhpMasterGroups).not.toHaveBeenCalled();
    expect(mocks.getVhpPosDailyAuditSummary).not.toHaveBeenCalled();
    expect(mocks.getVhpPosDailyConsumption).not.toHaveBeenCalled();
    expect(mocks.getVhpInventoryAuditAlerts).not.toHaveBeenCalled();

    // Akun departemen (gita: kitchen) dan engineering (farhan: eng) hanya boleh baca Master (utk +Tambah Barang) & Peringatan selisih gudangnya
    for (const staff of [
      { username: "gita", allowedStore: "kitchen" as const, deniedStore: "bar" as const },
      { username: "farhan", allowedStore: "eng" as const, deniedStore: "hk" as const },
    ]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${staff.username}`,
        role: "staff",
        propertyId: "prop-1",
        username: staff.username,
      });
      mocks.searchVhpMasterItems.mockResolvedValueOnce({ schemaReady: true, items: [], total: 0 });
      expect((await searchVhpMasterItemsAction({ query: "air" })).ok, `${staff.username} searchMaster`).toBe(true);
      expect((await getVhpPosDailyAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" })).ok, `${staff.username} posAudit`).toBe(false);
      expect((await getVhpPosDailyConsumptionAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" })).ok, `${staff.username} posCons`).toBe(false);
      expect(
        (await getReceivingHistorySummaryAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09", store: staff.deniedStore })).ok,
        `${staff.username} deniedStore`,
      ).toBe(false);
      mocks.getReceivingHistorySummary.mockResolvedValueOnce({
        schemaReady: true,
        dateFrom: "2026-12-01",
        dateTo: "2026-12-09",
        allowedStores: [staff.allowedStore],
        counts: { vhpInCount: 0, manualInCount: 0, transferCount: 0 },
        receivings: [],
        transfers: [],
      });
      expect(
        (await getReceivingHistorySummaryAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09", store: staff.allowedStore })).ok,
        `${staff.username} allowedStore`,
      ).toBe(true);
    }

    // Akun all_in (awi) dapat mengakses POS Daily Audit sebagaimana trian/demon/farras
    mocks.currentUser.mockResolvedValueOnce({
      id: "u-awi",
      role: "staff",
      propertyId: "prop-1",
      username: "awi",
    });
    mocks.getVhpPosDailyAuditSummary.mockResolvedValueOnce({
      schemaReady: true,
      rows: [],
      totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
    });
    expect((await getVhpPosDailyAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-09" })).ok, "awi posAudit").toBe(true);
  });

  it("getVhpInventoryAuditAlertsAction menyaring kategori selisih stok secara ketat di server untuk devita dan mengizinkan gm", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-devita",
      role: "staff",
      propertyId: "prop-1",
      username: "devita",
    });

    // Kategori di luar selisih stok wajib ditolak sebelum menyentuh DB
    for (const blockedCat of ["unmatched_code", "master_name_mismatch", "obsolete_recipe_ingredient"] as const) {
      const denied = await getVhpInventoryAuditAlertsAction({ periodMonth: "2026-12-01", category: blockedCat });
      expect(denied.ok, blockedCat).toBe(false);
      if (!denied.ok) expect(denied.error, blockedCat).toMatch(/izin/i);
    }
    expect(mocks.getVhpInventoryAuditAlerts).not.toHaveBeenCalled();

    // Tanpa parameter category, server WAJIB menyaring keluaran hanya ke 4 kategori STOCK_DIFFERENCE_CATEGORIES
    mocks.getVhpInventoryAuditAlerts.mockResolvedValueOnce({
      schemaReady: true,
      periodMonth: "2026-12-01",
      alerts: [
        { id: "a1", store: "hk", category: "balance_drift", severity: "error", item_code: "2200001", item_name: "Sabun" },
        { id: "a2", store: "eng", category: "unmatched_code", severity: "warning", item_code: "ENG-01", item_name: "Lampu" },
        { id: "a3", store: "hk", category: "master_name_mismatch", severity: "warning", item_code: "2200002", item_name: "Shampoo" },
        { id: "a4", store: "eng", category: "receiving_mismatch", severity: "warning", item_code: "4400001", item_name: "Kabel" },
      ],
    });
    const devitaAlerts = await getVhpInventoryAuditAlertsAction({ periodMonth: "2026-12-01" });
    expect(devitaAlerts.ok).toBe(true);
    if (devitaAlerts.ok) {
      expect(devitaAlerts.data.alerts.map((a) => a.id)).toEqual(["a1", "a4"]);
    }

    // GM tetap dapat membaca semua kategori & peringatan global (baca-saja)
    mocks.currentUser.mockResolvedValue({
      id: "u-gm",
      role: "viewer",
      propertyId: "prop-1",
      username: "gm",
    });
    mocks.getVhpInventoryAuditAlerts.mockResolvedValueOnce({
      schemaReady: true,
      periodMonth: "2026-12-01",
      alerts: [{ id: "g1", store: null, category: "obsolete_recipe_ingredient", severity: "warning" }],
    });
    const gmAlerts = await getVhpInventoryAuditAlertsAction({
      periodMonth: "2026-12-01",
      category: "obsolete_recipe_ingredient",
    });
    expect(gmAlerts.ok).toBe(true);
    if (gmAlerts.ok) {
      expect(gmAlerts.data.alerts.map((a) => a.id)).toEqual(["g1"]);
    }
  });

  it("recalculateVhpPosAuditAction menegakkan RBAC (hanya awi/trian/demon/farras) dan validasi rentang tanggal (maks 31 hari & bukan masa depan)", async () => {
    for (const denied of [
      { username: "gm", role: "viewer", pattern: /read-only/i },
      { username: "owner", role: "viewer", pattern: /read-only/i },
      { username: "direksi", role: "viewer", pattern: /read-only/i },
      { username: "devita", role: "staff", pattern: /izin/i },
      { username: "farhan", role: "staff", pattern: /izin/i },
      { username: "gita", role: "staff", pattern: /izin/i },
      { username: "staf_baru", role: "staff", pattern: /editor/i },
      { username: "fadil", role: "staff", pattern: /editor/i },
    ]) {
      mocks.currentUser.mockResolvedValueOnce({
        id: `u-${denied.username}`,
        role: denied.role,
        propertyId: "prop-1",
        username: denied.username,
      });
      const r = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
      expect(r.ok, denied.username).toBe(false);
      if (!r.ok) expect(r.error, denied.username).toMatch(denied.pattern);
      expect(mocks.dbTransaction).not.toHaveBeenCalled();
    }

    // Akun editor all_in (awi) lolos RBAC hingga menyentuh transaksi database
    mocks.currentUser.mockResolvedValueOnce({
      id: "u-awi",
      role: "staff",
      propertyId: "prop-1",
      username: "awi",
    });
    mocks.dbTransaction.mockResolvedValueOnce({ ok: false, error: "Belum ada data penjualan kasir dari VHP untuk rentang tanggal ini" });
    const awiAllowed = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
    expect(awiAllowed.ok).toBe(false);
    expect(mocks.dbTransaction).toHaveBeenCalledTimes(1);

    // Tanggal masa depan (hari ini 2026-12-09 WIB)
    const futureRes = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-08", dateTo: "2026-12-10" });
    expect(futureRes.ok).toBe(false);
    if (!futureRes.ok) expect(futureRes.error).toMatch(/melebihi hari ini/i);

    // Lebih dari 31 hari inklusif (Nov 1 s.d. Des 9 = 39 hari)
    const tooWide = await recalculateVhpPosAuditAction({ dateFrom: "2026-11-01", dateTo: "2026-12-09" });
    expect(tooWide.ok).toBe(false);
    if (!tooWide.ok) expect(tooWide.error).toMatch(/maksimal 31 hari/i);

    // Tanggal terbalik
    const reversed = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-08", dateTo: "2026-12-05" });
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) expect(reversed.error).toMatch(/tidak valid/i);
  });

  it("recalculateVhpPosAuditAction mengembalikan pesan ramah bila belum ada baris audit POS, dan menghitung ulang dalam mode pratinjau (VHP_POS_AUTO_POST_OUT='0') + menginvalidasi sheets & vhpSales", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "0";
    try {
      const sqlText = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) return first.join(" ? ");
        if (first && typeof first === "object" && "strings" in first) {
          return ((first as { strings: string[] }).strings ?? []).join(" ? ");
        }
        return String(first ?? "");
      };

      // 1. 0 baris audit tersimpan -> pesan Bahasa Indonesia ramah tanpa mutasi cache
      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const sql = sqlText(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [
                {
                  has_audit: "ok",
                  has_cons: "ok",
                  has_art: "ok",
                  has_rez: "ok",
                  has_lin: "ok",
                  has_master: "ok",
                },
              ];
            }
            return [];
          },
          $executeRaw: async () => 0,
        }),
      );
      const emptyRes = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
      expect(emptyRes.ok).toBe(false);
      if (!emptyRes.ok) expect(emptyRes.error).toMatch(/Belum ada data penjualan kasir dari VHP/i);
      expect(mocks.invalidateTags).not.toHaveBeenCalled();

      // 2. Ada baris audit tersimpan -> hitung ulang dalam mode preview (tanpa menyentuh sheet_hk_movements) + invalidasi sheets & vhpSales
      const executedSqls: string[] = [];
      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const sql = sqlText(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [
                {
                  has_audit: "ok",
                  has_cons: "ok",
                  has_art: "ok",
                  has_rez: "ok",
                  has_lin: "ok",
                  has_master: "ok",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                {
                  sale_date: "2026-12-08",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "160000",
                  is_complimentary_or_zero: false,
                },
                {
                  sale_date: "2026-12-08",
                  dept_no: 1,
                  outlet_name: "d'Bistro",
                  art_no: 2974,
                  item_name: "Ayam Geprek",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "38000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 103072,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
                {
                  dept_no: 1,
                  dept_name: "d'Bistro",
                  art_no: 2974,
                  item_name: "Ayam Geprek",
                  subgroup_no: 45,
                  subgroup_name: "FOOD",
                  main_group_no: 1,
                  unit_price: "38000",
                  art_type: 0,
                  recipe_no: 0,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  main_group_no: 1,
                  subgroup_no: 100,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "60000",
                  ek_aktuell: "58000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipes")) {
              return [
                {
                  recipe_no: 103072,
                  recipe_name: "BBQ CHICKEN PIZZA",
                  category_no: 103,
                  portion: 1,
                  raw_portion: 1,
                  batch_cost_vhp: "6000",
                  unit_cost_vhp: "6000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipe_lines")) {
              return [
                {
                  recipe_no: 103072,
                  component_code: "1100013",
                  qty: "100",
                  is_subrecipe: false,
                  lost_pct: "0",
                },
              ];
            }
            if (sql.includes("cost_basis_param_1024")) {
              return [{ param_1024: "0" }];
            }
            return [];
          },
          $executeRaw: async (...args: unknown[]) => {
            executedSqls.push(sqlText(args));
            return 1;
          },
        }),
      );

      const okRes = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-01", dateTo: "2026-12-08" });
      expect(okRes.ok).toBe(true);
      if (!okRes.ok) return;
      expect(okRes.auditCount).toBe(2);
      expect(okRes.consumptionCount).toBe(1);
      expect(okRes.missingRecipeCount).toBe(1);
      expect(okRes.outPostedCount).toBe(0);
      expect(okRes.autoPostOut).toBe(false);
      expect(executedSqls.some((s) => s.includes("sheet_hk_movements"))).toBe(false);
      expect(mocks.invalidateTags).toHaveBeenCalledTimes(1);
      const tagsArg = mocks.invalidateTags.mock.calls[0][0] as string[];
      expect(tagsArg).toContain(CACHE_TAGS.sheets("prop-1"));
      expect(tagsArg).toContain(CACHE_TAGS.vhpSales("prop-1"));
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("recalculateVhpPosAuditAction dengan VHP_POS_AUTO_POST_OUT='1' hanya memposting out_vhp ke bulan web terbuka tanpa mengubah harga stok, serta menandai skipped_month_readonly untuk bulan terkunci/sheet", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const sqlText = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) return first.join(" ? ");
        if (first && typeof first === "object" && "strings" in first) {
          return ((first as { strings: string[] }).strings ?? []).join(" ? ");
        }
        return String(first ?? "");
      };

      const executedSqls: string[] = [];
      const queriedSqls: string[] = [];

      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const sql = sqlText(args);
            queriedSqls.push(sql);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [
                {
                  has_audit: "ok",
                  has_cons: "ok",
                  has_art: "ok",
                  has_rez: "ok",
                  has_lin: "ok",
                  has_master: "ok",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                {
                  sale_date: "2026-12-08",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "160000",
                  is_complimentary_or_zero: false,
                },
                {
                  sale_date: "2026-11-30",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "80000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 103072,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  main_group_no: 1,
                  subgroup_no: 100,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "60000",
                  ek_aktuell: "58000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipes")) {
              return [
                {
                  recipe_no: 103072,
                  recipe_name: "BBQ CHICKEN PIZZA",
                  category_no: 103,
                  portion: 1,
                  raw_portion: 1,
                  batch_cost_vhp: "6000",
                  unit_cost_vhp: "6000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipe_lines")) {
              return [
                {
                  recipe_no: 103072,
                  component_code: "1100013",
                  qty: "100",
                  is_subrecipe: false,
                  lost_pct: "0",
                },
              ];
            }
            if (sql.includes("cost_basis_param_1024")) {
              return [{ param_1024: "0" }];
            }
            if (sql.includes("FROM public.sheet_hk_months")) {
              return [{ input_mode: "web" }];
            }
            if (sql.includes("FROM public.sheet_hk_items")) {
              // Item sudah ada di stok Des 2026 -> harga lama tidak boleh tersentuh
              return [{ item_code: "1100013" }];
            }
            if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
              return [{ id: "mov-out-vhp-1" }];
            }
            return [];
          },
          $executeRaw: async (...args: unknown[]) => {
            executedSqls.push(sqlText(args));
            return 1;
          },
        }),
      );

      // Rentang 2026-11-30 s.d. 2026-12-08 (hari ini 2026-12-09 WIB -> Nov 2026 sudah terkunci, Des 2026 masih terbuka)
      const res = await recalculateVhpPosAuditAction({ dateFrom: "2026-11-30", dateTo: "2026-12-08" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.autoPostOut).toBe(true);
      expect(res.consumptionCount).toBe(2);
      expect(res.outPostedCount).toBe(1);
      // Advisory lock, recalc, audit log, dan skipped_month_readonly (untuk Nov) keduanya tereksekusi
      expect(executedSqls.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("recalc_web_stock_month"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("_append_sheet_audit_log"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("posted_status = 'skipped_month_readonly'"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("posted_status = 'posted'"))).toBe(true);
      // Tidak pernah mengubah sheet_hk_items yang sudah ada (harga stok Des 2026 utuh)
      expect(executedSqls.some((s) => s.includes("INSERT INTO public.sheet_hk_items"))).toBe(false);
      expect(executedSqls.some((s) => s.includes("UPDATE public.sheet_hk_items"))).toBe(false);
      // Hanya 1 movement out_vhp yang diposting (Des 2026 saja, bukan Nov 2026)
      expect(queriedSqls.filter((s) => s.includes("INSERT INTO public.sheet_hk_movements"))).toHaveLength(1);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("recalculateVhpPosAuditAction dengan VHP_POS_AUTO_POST_OUT='1' tidak menyebut 'Mode Pratinjau' saat 0 baris diposting (bulan terkunci)", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const sqlText = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) return first.join(" ? ");
        if (first && typeof first === "object" && "strings" in first) {
          return ((first as { strings: string[] }).strings ?? []).join(" ? ");
        }
        return String(first ?? "");
      };

      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const sql = sqlText(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                {
                  sale_date: "2026-11-30",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "80000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 103072,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  main_group_no: 1,
                  subgroup_no: 100,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "60000",
                  ek_aktuell: "58000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipes")) {
              return [
                {
                  recipe_no: 103072,
                  recipe_name: "BBQ CHICKEN PIZZA",
                  category_no: 103,
                  portion: 1,
                  raw_portion: 1,
                  batch_cost_vhp: "6000",
                  unit_cost_vhp: "6000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipe_lines")) {
              return [{ recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" }];
            }
            if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
            if (sql.includes("FROM public.sheet_hk_months")) return [{ input_mode: "web" }];
            return [];
          },
          $executeRaw: async () => 1,
        }),
      );

      const res = await recalculateVhpPosAuditAction({ dateFrom: "2026-11-30", dateTo: "2026-11-30" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.autoPostOut).toBe(true);
      expect(res.outPostedCount).toBe(0);
      expect(res.outDeletedCount).toBe(0);
      expect(res.message).not.toContain("Mode Pratinjau");
      expect(res.message).toContain("tidak ada baris OUT baru yang dipotong ke stok harian");
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
      expect(mocks.revalidatePath).not.toHaveBeenCalledWith("/");
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("recalculateVhpPosAuditAction mengambil advisory lock vhp_pos_audit, membersihkan/menyelaraskan pos_audit_hash di vhp_cloud_sync_state, dan mengaudit pembersihan out_vhp usang + tombstone", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    process.env.VHP_POS_AUTO_POST_OUT = "1";
    try {
      const sqlInfo = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) {
          return { sql: first.join(" ? "), values: args.slice(1) };
        }
        if (first && typeof first === "object" && "strings" in first) {
          return {
            sql: ((first as { strings: string[] }).strings ?? []).join(" ? "),
            values: (first as { values?: unknown[] }).values ?? [],
          };
        }
        return { sql: String(first ?? ""), values: args.slice(1) };
      };

      const executedSqls: string[] = [];
      let updatedSyncSummaryJson: string | null = null;

      // Skenario: menu kehilangan resep -> 0 baris konsumsi baru, tetapi 1 baris out_vhp usang di bulan web terbuka harus dibersihkan,
      // log audit + revalidatePath("/") harus jalan, dan pos_audit_hash pada vhp_cloud_sync_state yang bertumpuk harus dibersihkan.
      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const { sql } = sqlInfo(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                {
                  sale_date: "2026-12-08",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "160000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 0,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) return [];
            if (sql.includes("FROM public.vhp_recipes")) return [];
            if (sql.includes("FROM public.vhp_recipe_lines")) return [];
            if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
            if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("posted_movement_id IS NOT NULL")) {
              return [
                {
                  source_hash: "stale-hash-1",
                  posted_movement_id: "00000000-0000-4000-8000-000000000111",
                  posted_status: "posted",
                  target_store: "sg_food",
                  period_month: "2026-12-01",
                },
              ];
            }
            if (sql.includes("FROM public.sheet_hk_months")) return [{ input_mode: "web" }];
            if (sql.includes("to_regclass('public.vhp_cloud_sync_state')")) {
              return [{ has_sync: "vhp_cloud_sync_state" }];
            }
            if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("FOR UPDATE")) {
              return [
                {
                  summary: {
                    date_from: "2026-12-01",
                    date_to: "2026-12-08",
                    pos_audit_hash: "old-hash-v1",
                    pos_audit_from: "2026-12-01",
                    pos_audit_to: "2026-12-08",
                  },
                },
              ];
            }
            return [];
          },
          $executeRaw: async (...args: unknown[]) => {
            const { sql, values } = sqlInfo(args);
            executedSqls.push(sql);
            if (sql.includes("UPDATE public.vhp_cloud_sync_state")) {
              updatedSyncSummaryJson = String(values[0] ?? "");
            }
            return 1;
          },
        }),
      );

      // Hitung Ulang hanya subrentang 2026-12-08..2026-12-08 (bertumpuk dengan 2026-12-01..2026-12-08) -> pos_audit_hash WAJIB dikosongkan
      const res = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-08", dateTo: "2026-12-08" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.outPostedCount).toBe(0);
      expect(res.outDeletedCount).toBe(1);
      expect(res.message).toContain("1 baris OUT usang dibersihkan");
      expect(executedSqls.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("DELETE FROM public.sheet_hk_movements"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("recalc_web_stock_month"))).toBe(true);
      expect(executedSqls.some((s) => s.includes("_append_sheet_audit_log"))).toBe(true);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
      expect(updatedSyncSummaryJson).not.toBeNull();
      const parsedSummary = JSON.parse(updatedSyncSummaryJson!) as Record<string, unknown>;
      expect(parsedSummary.pos_audit_hash).toBeUndefined();
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("recalculateVhpPosAuditAction aktif otomatis saat env kosong, menahan bahan kode lama, menghitung menu unik tanpa resep, dan langsung membersihkan peringatan kode lama yang resepnya diperbarui", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
    try {
      const sqlInfo = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) {
          return { sql: first.join(" ? "), values: args.slice(1) };
        }
        if (first && typeof first === "object" && "strings" in first) {
          return {
            sql: ((first as { strings: string[] }).strings ?? []).join(" ? "),
            values: (first as { values?: unknown[] }).values ?? [],
          };
        }
        return { sql: String(first ?? ""), values: args.slice(1) };
      };

      const executedSqls: Array<{ sql: string; values: unknown[] }> = [];
      const insertedMovementCodes: string[] = [];
      const deletedAlertIds: string[] = [];
      const updatedAlertIds: string[] = [];
      let clearedInventoryAuditSummary: Record<string, unknown> | null = null;

      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const { sql, values } = sqlInfo(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
            }
            if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
              return [{ has_alerts: "vhp_inventory_audit_alerts" }];
            }
            if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
              return [{ has_deleted_tbl: "sheet_hk_deleted_items" }];
            }
            if (sql.includes("to_regclass('public.vhp_cloud_sync_state')")) {
              return [{ has_sync: "vhp_cloud_sync_state" }];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                // Menu sama terjual 2 hari berbeda tanpa resep -> wajib dihitung 1 menu unik, bukan 2!
                {
                  sale_date: "2026-12-07",
                  dept_no: 1,
                  outlet_name: "d'Bistro",
                  art_no: 2974,
                  item_name: "Ayam Geprek",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "38000",
                  is_complimentary_or_zero: false,
                },
                {
                  sale_date: "2026-12-08",
                  dept_no: 1,
                  outlet_name: "d'Bistro",
                  art_no: 2974,
                  item_name: "Ayam Geprek",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "76000",
                  is_complimentary_or_zero: false,
                },
                // Menu beresep dengan 1 bahan valid (1100013) + 1 bahan kode lama (2201020)
                {
                  sale_date: "2026-12-08",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "160000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 103072,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
                {
                  dept_no: 1,
                  dept_name: "d'Bistro",
                  art_no: 2974,
                  item_name: "Ayam Geprek",
                  subgroup_no: 45,
                  subgroup_name: "FOOD",
                  main_group_no: 1,
                  unit_price: "38000",
                  art_type: 0,
                  recipe_no: 0,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  main_group_no: 1,
                  subgroup_no: 100,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "60000",
                  ek_aktuell: "58000",
                },
                {
                  item_code: "2201020",
                  item_name: "Tequilla Jose Cuervo 750Ml",
                  main_group_no: 2,
                  subgroup_no: 201,
                  unit: "Btl",
                  content: "750",
                  vk_preis: "400000",
                  ek_aktuell: "400000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipes")) {
              return [
                {
                  recipe_no: 103072,
                  recipe_name: "BBQ CHICKEN PIZZA",
                  category_no: 103,
                  portion: 1,
                  raw_portion: 1,
                  batch_cost_vhp: "6000",
                  unit_cost_vhp: "6000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipe_lines")) {
              return [
                { recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" },
                { recipe_no: 103072, component_code: "2201020", qty: "75", is_subrecipe: false, lost_pct: "0" },
              ];
            }
            if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
            if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("period_month = ANY")) {
              return [
                { period_month: "2026-12-01", item_code: "2201020" },
                { period_month: "2026-12-01", item_code: "1104047" },
              ];
            }
            if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("id::text AS id")) {
              return [
                {
                  id: "alert-obs-still",
                  item_code: "2201020",
                  item_name: "Tequilla Jose Cuervo 750Ml",
                  sheet_qty: "5.0000",
                  details: { unit: "Btl", outlets: ["Sunset Grill"], target_stores: ["sg_bev"], total_cogs_preview: 2000000 },
                },
                {
                  id: "alert-obs-resolved",
                  item_code: "1104047",
                  item_name: "xxx Tahu Putih",
                  sheet_qty: "10.0000",
                  details: { unit: "Pcs", outlets: ["d'Bistro"], target_stores: ["kitchen"], total_cogs_preview: 50000 },
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("GROUP BY item_code")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  unit: "Kg",
                  target_store: "sg_food",
                  outlet_name: "Sunset Grill",
                  qty_consumed: "0.2",
                  total_cogs: "12000",
                },
                {
                  item_code: "2201020",
                  item_name: "Tequilla Jose Cuervo 750Ml",
                  unit: "Btl",
                  target_store: "sg_bev",
                  outlet_name: "Sunset Grill",
                  qty_consumed: "0.2",
                  total_cogs: "80000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("posted_movement_id IS NOT NULL")) {
              return [];
            }
            if (sql.includes("FROM public.sheet_hk_months")) return [{ input_mode: "web" }];
            if (sql.includes("FROM public.sheet_hk_items")) return [{ item_code: "1100013" }];
            if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
              const joined = values[0] as { values?: unknown[] } | undefined;
              const flatVals = Array.isArray(joined?.values) ? joined.values : values;
              // Setiap baris movement dalam bulk VALUES memiliki 10 parameter terikat (item_code pada indeks 4)
              for (let i = 4; i < flatVals.length; i += 10) {
                insertedMovementCodes.push(String(flatVals[i] ?? ""));
              }
              return [{ id: "mov-valid-1" }];
            }
            if (sql.includes("FROM public.vhp_cloud_sync_state") && sql.includes("stream = 'inventory-audit'")) {
              return [{ summary: { alerts_hash: "stale-audit-hash", alerts_count: 72 } }];
            }
            return [];
          },
          $executeRaw: async (...args: unknown[]) => {
            const info = sqlInfo(args);
            executedSqls.push(info);
            if (info.sql.includes("DELETE FROM public.vhp_inventory_audit_alerts")) {
              const arg = info.values[1];
              if (Array.isArray(arg)) {
                deletedAlertIds.push(...arg.map(String));
              } else {
                deletedAlertIds.push(String(info.values[0] ?? ""));
              }
            } else if (info.sql.includes("UPDATE public.vhp_inventory_audit_alerts")) {
              updatedAlertIds.push(String(info.values[5] ?? ""));
            } else if (info.sql.includes("UPDATE public.vhp_cloud_sync_state") && info.sql.includes("stream = 'inventory-audit'")) {
              clearedInventoryAuditSummary = JSON.parse(String(info.values[0] ?? "{}")) as Record<string, unknown>;
            }
            return 1;
          },
        }),
      );

      const res = await recalculateVhpPosAuditAction({ dateFrom: "2026-12-07", dateTo: "2026-12-08" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.autoPostOut).toBe(true);
      expect(res.missingRecipeCount).toBe(1);
      expect(res.consumptionCount).toBe(2);
      expect(res.outPostedCount).toBe(1);
      expect(res.skippedObsoleteCount).toBe(1);
      expect(res.obsoleteAlertsRemoved).toBe(1);
      expect(res.obsoleteAlertsRemaining).toBe(1);
      // Hanya bahan valid (1100013) yang dipotong ke sheet_hk_movements; kode lama (2201020) ditahan
      expect(insertedMovementCodes).toEqual(["1100013"]);
      expect(executedSqls.some((e) => e.sql.includes("INSERT INTO public.sheet_hk_items"))).toBe(false);
      // Peringatan kode lama 1104047 dihapus, 2201020 diperbarui qty-nya, dan alerts_hash direset
      expect(deletedAlertIds).toEqual(["alert-obs-resolved"]);
      expect(updatedAlertIds).toEqual(["alert-obs-still"]);
      expect(clearedInventoryAuditSummary).not.toBeNull();
      expect((clearedInventoryAuditSummary as Record<string, unknown> | null)?.alerts_hash).toBeUndefined();
      expect(res.message).toContain("1 menu belum punya resep");
      expect(res.message).toContain("1 kode bahan lama selesai dibereskan");
      expect(res.message).toContain("1 baris bahan kode lama ditahan");
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("memposting banyak baris pemakaian bahan dalam 1 batch massal (bebas N+1) dan mempertahankan posted_movement_id pada bulan terkunci saat kode menjadi usang", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
    try {
      let itemSelectCalls = 0;
      let movementInsertCalls = 0;
      let consumptionUpdateCalls = 0;
      let insertedConsumptionSqlValues: unknown[] = [];

      const sqlInfo = (args: unknown[]) => {
        const first = args[0];
        if (Array.isArray(first)) {
          return { sql: first.join(" ? "), values: args.slice(1) };
        }
        if (first && typeof first === "object" && "strings" in first) {
          return {
            sql: ((first as { strings: string[] }).strings ?? []).join(" ? "),
            values: (first as { values?: unknown[] }).values ?? [],
          };
        }
        return { sql: String(first ?? ""), values: args.slice(1) };
      };

      mocks.dbTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async (...args: unknown[]) => {
            const { sql, values } = sqlInfo(args);
            if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
              return [{ has_audit: "ok", has_cons: "ok", has_art: "ok", has_rez: "ok", has_lin: "ok", has_master: "ok" }];
            }
            if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
              return [{ has_alerts: "vhp_inventory_audit_alerts", has_sync: "vhp_cloud_sync_state" }];
            }
            if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) {
              return [{ has_deleted_tbl: "sheet_hk_deleted_items", has_transfers_tbl: "sheet_stock_transfers" }];
            }
            if (sql.includes("FROM public.vhp_pos_daily_sales_audit")) {
              return [
                // Bulan terkunci (Nov 2026) yang memakai kode lama 2201020 -> movement lama tidak boleh dicabut & tautan wajib dipertahankan!
                {
                  sale_date: "2026-11-30",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "80000",
                  is_complimentary_or_zero: false,
                },
                // Bulan terbuka (Des 2026) 2 tanggal berbeda x 2 bahan valid = 4 baris konsumsi pada sg_food -> WAJIB 1 bulk INSERT movement!
                {
                  sale_date: "2026-12-07",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "2",
                  qty_cancelled: "0",
                  sales_amount: "160000",
                  is_complimentary_or_zero: false,
                },
                {
                  sale_date: "2026-12-08",
                  dept_no: 4,
                  outlet_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  qty_sold: "1",
                  qty_cancelled: "0",
                  sales_amount: "80000",
                  is_complimentary_or_zero: false,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_pos_articles")) {
              return [
                {
                  dept_no: 4,
                  dept_name: "Sunset Grill",
                  art_no: 1430,
                  item_name: "BBQ Chicken Pizza",
                  subgroup_no: 35,
                  subgroup_name: "PIZZA",
                  main_group_no: 1,
                  unit_price: "80000",
                  art_type: 0,
                  recipe_no: 103072,
                  stock_art_no: 0,
                  vhp_store_no: null,
                  is_open_item: false,
                  is_active: true,
                },
              ];
            }
            if (sql.includes("FROM public.vhp_master_items")) {
              return [
                {
                  item_code: "1100013",
                  item_name: "Dada Ayam Fillet",
                  main_group_no: 1,
                  subgroup_no: 100,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "60000",
                  ek_aktuell: "58000",
                },
                {
                  item_code: "1107009",
                  item_name: "Tepung Terigu",
                  main_group_no: 1,
                  subgroup_no: 107,
                  unit: "Kg",
                  content: "1000",
                  vk_preis: "12000",
                  ek_aktuell: "12000",
                },
                {
                  item_code: "2201020",
                  item_name: "Tequilla Lama",
                  main_group_no: 2,
                  subgroup_no: 201,
                  unit: "Btl",
                  content: "750",
                  vk_preis: "400000",
                  ek_aktuell: "400000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipes")) {
              return [
                {
                  recipe_no: 103072,
                  recipe_name: "BBQ CHICKEN PIZZA",
                  category_no: 103,
                  portion: 1,
                  raw_portion: 1,
                  batch_cost_vhp: "7000",
                  unit_cost_vhp: "7000",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_recipe_lines")) {
              return [
                { recipe_no: 103072, component_code: "1100013", qty: "100", is_subrecipe: false, lost_pct: "0" },
                { recipe_no: 103072, component_code: "1107009", qty: "200", is_subrecipe: false, lost_pct: "0" },
                { recipe_no: 103072, component_code: "2201020", qty: "30", is_subrecipe: false, lost_pct: "0" },
              ];
            }
            if (sql.includes("cost_basis_param_1024")) return [{ param_1024: "0" }];
            if (sql.includes("FROM public.vhp_pos_daily_consumption") && sql.includes("posted_movement_id IS NOT NULL")) {
              // Baris Nov 2026 untuk 2201020 sudah pernah terposting sebelum bulan terkunci
              const { computeVhpPosOutSourceHash } = await import("@/lib/vhp-cloud/recipe-cogs");
              return [
                {
                  source_hash: computeVhpPosOutSourceHash({
                    saleDate: "2026-11-30",
                    deptNo: 4,
                    targetStore: "sg_bev",
                    itemCode: "2201020",
                  }),
                  posted_movement_id: "mov-nov-locked-preserve",
                  posted_status: "posted",
                  target_store: "sg_bev",
                  period_month: "2026-11-01",
                  item_code: "2201020",
                },
              ];
            }
            if (sql.includes("FROM public.vhp_inventory_audit_alerts") && sql.includes("period_month = ANY")) {
              return [
                { period_month: "2026-11-01", item_code: "2201020" },
                { period_month: "2026-12-01", item_code: "2201020" },
              ];
            }
            if (sql.includes("FROM public.sheet_hk_months")) return [{ input_mode: "web" }];
            if (sql.includes("FROM public.sheet_hk_items") && sql.includes("SELECT item_code")) {
              itemSelectCalls += 1;
              return [{ item_code: "1100013" }, { item_code: "1107009" }];
            }
            if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
              movementInsertCalls += 1;
              const joined = values[0] as { values?: unknown[] } | undefined;
              const flatVals = Array.isArray(joined?.values) ? joined.values : values;
              const ret: Array<{ id: string; vhp_source_hash: string }> = [];
              let seq = 1;
              for (let i = 9; i < flatVals.length; i += 10) {
                ret.push({
                  id: `00000000-0000-4000-8000-00000000000${seq++}`,
                  vhp_source_hash: String(flatVals[i] ?? ""),
                });
              }
              return ret;
            }
            return [];
          },
          $executeRaw: async (...args: unknown[]) => {
            const info = sqlInfo(args);
            if (info.sql.includes("INSERT INTO public.vhp_pos_daily_consumption")) {
              const joined = info.values[0] as { values?: unknown[] } | undefined;
              insertedConsumptionSqlValues = Array.isArray(joined?.values) ? joined.values : info.values;
            } else if (info.sql.includes("UPDATE public.vhp_pos_daily_consumption") && info.sql.includes("posted_status = 'posted'")) {
              consumptionUpdateCalls += 1;
            }
            return 1;
          },
        }),
      );

      const res = await recalculateVhpPosAuditAction({ dateFrom: "2026-11-30", dateTo: "2026-12-08" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // 4 baris valid di Des 2026 (2 tanggal x 2 bahan) harus selesai dalam TEPAT 1 kueri masing-masing, bukan 4x!
      expect(res.outPostedCount).toBe(4);
      expect(itemSelectCalls).toBe(1);
      expect(movementInsertCalls).toBe(1);
      expect(consumptionUpdateCalls).toBe(1);
      // Tautan posted_movement_id pada bulan terkunci Nov 2026 (mov-nov-locked-preserve) WAJIB tetap utuh!
      expect(insertedConsumptionSqlValues).toContain("mov-nov-locked-preserve");
    } finally {
      if (prevAutoPost === undefined) delete process.env.VHP_POS_AUTO_POST_OUT;
      else process.env.VHP_POS_AUTO_POST_OUT = prevAutoPost;
    }
  });

  it("getManualMenuOutDailyAction menyertakan savedQtySoldSnapshot saat porsi POS bertambah dan menyaring baris tersimpan per hak gudang", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "u-gita",
      role: "staff",
      propertyId: "prop-1",
      username: "gita",
    });

    mocks.dbQueryRaw
      // 1. salesRows (Breakfast FIT naik dari 10 porsi -> 25 porsi; Banquet belum pernah diisi)
      .mockResolvedValueOnce([
        { sale_date: "2026-12-10", dept_no: 1, outlet_name: "d'Bistro", art_no: 1603, item_name: "Breakfast FIT", qty_sold: 25 },
        { sale_date: "2026-12-10", dept_no: 11, outlet_name: "Banquet", art_no: 1622, item_name: "Banquet - Lunch Package", qty_sold: 40 },
      ])
      // 2. catalogRows
      .mockResolvedValueOnce([])
      // 3. recentDateRows
      .mockResolvedValueOnce([{ sale_date: "2026-12-10" }])
      // 4. savedRows (1 baris kitchen milik gita + 1 baris bistro milik lantita -> bistro harus tersaring keluar untuk gita)
      .mockResolvedValueOnce([
        {
          id: "line-kitchen",
          dept_no: 1,
          art_no: 1603,
          menu_name: "Breakfast FIT",
          qty_sold_snapshot: 10,
          target_store: "kitchen",
          item_code: "1100001",
          item_name: "Telur Ayam",
          unit: "Kg",
          qty_per_portion: 0.1,
          total_qty_out: 1,
          note: "Buffet pagi",
        },
        {
          id: "line-bistro",
          dept_no: 1,
          art_no: 1603,
          menu_name: "Breakfast FIT",
          qty_sold_snapshot: 10,
          target_store: "bistro",
          item_code: "2200001",
          item_name: "Kopi Bubuk",
          unit: "Kg",
          qty_per_portion: 0.02,
          total_qty_out: 0.2,
          note: "Minuman buffet",
        },
      ]);

    const res = await getManualMenuOutDailyAction({ saleDate: "2026-12-10" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const bf = res.items.find((i) => i.artNo === 1603)!;
    expect(bf.qtySold).toBe(25);
    expect(bf.savedQtySoldSnapshot).toBe(10);
    expect(bf.savedLines).toHaveLength(1);
    expect(bf.savedLines[0].targetStore).toBe("kitchen");

    const bq = res.items.find((i) => i.artNo === 1622)!;
    expect(bq.qtySold).toBe(40);
    expect(bq.savedQtySoldSnapshot).toBeNull();
    expect(bq.savedLines).toEqual([]);
  });
});
