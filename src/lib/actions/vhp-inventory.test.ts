import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
  searchVhpMasterItems: vi.fn(),
  getVhpMasterGroups: vi.fn(),
  getVhpPosDailyAuditSummary: vi.fn(),
  getVhpPosDailyConsumption: vi.fn(),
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

vi.mock("@/lib/sheets/vhp-master-queries", () => ({
  searchVhpMasterItems: mocks.searchVhpMasterItems,
  getVhpMasterGroups: mocks.getVhpMasterGroups,
  getVhpPosDailyAuditSummary: mocks.getVhpPosDailyAuditSummary,
  getVhpPosDailyConsumption: mocks.getVhpPosDailyConsumption,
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

import {
  addItemFromVhpMasterAction,
  getVhpPosDailyAuditAction,
  getVhpPosDailyConsumptionAction,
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
});
