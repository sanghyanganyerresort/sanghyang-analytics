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
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
  dbTransaction: vi.fn(),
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
  },
}));

import { CACHE_TAGS } from "@/lib/cache/tags";
import {
  addItemFromVhpMasterAction,
  getReceivingHistorySummaryAction,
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

  it("getReceivingHistorySummaryAction membatasi devita ke hk/eng dan mengizinkan direksi membaca semua divisi", async () => {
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
      allowedStores: ["hk", "eng"],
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
      id: "u-direksi",
      role: "viewer",
      propertyId: "prop-1",
      username: "direksi",
    });
    const direksiRes = await getReceivingHistorySummaryAction({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-09",
      store: "main",
    });
    expect(direksiRes.ok).toBe(true);
  });

  it("recalculateVhpPosAuditAction menegakkan RBAC (hanya trian/demon/farras) dan validasi rentang tanggal (maks 31 hari & bukan masa depan)", async () => {
    for (const denied of [
      { username: "gm", role: "viewer", pattern: /read-only/i },
      { username: "owner", role: "viewer", pattern: /read-only/i },
      { username: "direksi", role: "viewer", pattern: /read-only/i },
      { username: "devita", role: "staff", pattern: /izin/i },
      { username: "awi", role: "staff", pattern: /editor/i },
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

  it("recalculateVhpPosAuditAction mengembalikan pesan ramah bila belum ada baris audit POS, dan menghitung ulang + menginvalidasi sheets & vhpSales bila ada data", async () => {
    const prevAutoPost = process.env.VHP_POS_AUTO_POST_OUT;
    delete process.env.VHP_POS_AUTO_POST_OUT;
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
              return [{ id: "existing-item-dec-1100013" }];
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
});
