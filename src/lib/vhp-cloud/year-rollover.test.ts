import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ingestVhpCloudPayload } from "./ingest";
import { planVhpOpeningBalanceSync } from "./inventory-audit";
import {
  ensureProactiveWebStockMonthsTx,
  loadObsoleteRecipeIngredientKeysTx,
  loadVhpRecipeCatalogsTx,
  persistPosAuditAndConsumptionTx,
  reconcilePosOutWithObsoleteAlertsTx,
} from "./pos-audit-persist";
import { buildPosDailySalesAuditAndConsumption } from "./recipe-cogs";
import { vhpCloudIngestPayloadSchema } from "./schema";

const PROP_ID = "11111111-2222-4333-8444-555555555555";

function extractSql(args: unknown[]): { sql: string; values: unknown[] } {
  const first = args[0];
  if (Array.isArray(first)) {
    return { sql: first.join(" ? "), values: args.slice(1) };
  }
  if (first && typeof first === "object" && "strings" in first && Array.isArray((first as { strings: unknown }).strings)) {
    const q = first as { strings: string[]; values?: unknown[] };
    return { sql: q.strings.join(" ? "), values: q.values ?? [] };
  }
  return { sql: String(first ?? ""), values: args.slice(1) };
}

describe("Rollover lintas tahun VHP Cloud (S1 2027-01-01, S2 pra-Close Year, S3 pasca-Close Year)", () => {
  it("schema.ts menerima opening_balance null maupun undefined tanpa memaksanya menjadi 0", () => {
    const parsed = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2027-01-01",
      period_end: "2027-01-10",
      business_date: "2027-01-10",
      fetched_at: "2027-01-10T03:07:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2027-01-10",
          accounting_close_date: "2026-12-31",
          date_from: "2027-01-01",
          date_to: "2027-01-10",
          gl_bs_accounts: [
            {
              fiscal_year: 2027,
              fibukonto: "11001001",
              account_name: "Cash",
              fs_type: 1,
              opening_balance: 210_000_000,
              actual_months: Array(12).fill(0),
            },
            {
              fiscal_year: 2026,
              fibukonto: "11001001",
              account_name: "Cash",
              fs_type: 1,
              opening_balance: null,
              actual_months: Array(12).fill(100_000_000),
            },
            {
              fiscal_year: 2026,
              fibukonto: "11001002",
              account_name: "Bank",
              fs_type: 1,
              actual_months: Array(12).fill(50_000_000),
            },
          ],
          gl_bs_movements: [],
          gl_vouchers: [],
          daily_archives: [],
          master_snapshot: null,
        },
      },
    });

    const accts = parsed.streams.report_archive!.gl_bs_accounts;
    expect(accts[0].opening_balance).toBe(210_000_000);
    expect(accts[1].opening_balance).toBeNull();
    expect(accts[2].opening_balance).toBeUndefined();
  });

  it("persistReportArchiveStream: dukung banyak fiscal_year, guard anti-zeroing per tahun, lestarikan opening_balance saat null/undefined, dan ON CONFLICT (property_id, entry_date, jnr) untuk voucher lintas tahun", async () => {
    const executedSql: string[] = [];
    const bsAccountSqls: string[] = [];
    let voucherUpsertSql = "";
    let voucherValuesFlat: unknown[] = [];

    const queryRaw = async (...args: unknown[]) => {
      const { sql } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state")) return [];
      if (sql.includes("jsonb_array_elements_text") && sql.includes("vhp_report_gl_bs_accounts")) {
        // Simulasikan tahun 2027 SUDAH memiliki saldo non-nol di DB -> payload all-zero 2027 tidak boleh menimpa actual_months!
        return [{ has_nonzero: true }];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) return [{ version: 1 }];
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      executedSql.push(sql);
      if (sql.includes("INSERT INTO public.vhp_report_gl_bs_accounts")) {
        bsAccountSqls.push(sql);
      }
      if (sql.includes("INSERT INTO public.vhp_report_gl_vouchers")) {
        voucherUpsertSql = sql;
        const joined = values[0] as { values?: unknown[] } | undefined;
        voucherValuesFlat = Array.isArray(joined?.values) ? joined.values : [];
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-31",
      period_end: "2027-01-10",
      business_date: "2027-01-10",
      fetched_at: "2027-01-10T03:07:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2027-01-10",
          accounting_close_date: "2026-12-31",
          date_from: "2026-12-31",
          date_to: "2027-01-10",
          daily_archives: [],
          gl_bs_accounts: [
            // Tahun 2026 dari last-yr: non-nol, opening_balance = null (harus melestarikan opening_balance DB!)
            {
              fiscal_year: 2026,
              fibukonto: "11001001",
              account_name: "Cash",
              fs_type: 1,
              opening_balance: null,
              actual_months: [100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210],
            },
            // Tahun 2027 seluruhnya nol sementara DB sudah punya saldo non-nol -> guard anti-zeroing!
            {
              fiscal_year: 2027,
              fibukonto: "11001001",
              account_name: "Cash",
              fs_type: 1,
              opening_balance: 210,
              actual_months: Array(12).fill(0),
            },
          ],
          gl_bs_movements: [],
          covered_movement_months: ["2026-12", "2027-01"],
          gl_vouchers: [
            // Dua voucher lintas tahun dengan jnr sama (jnr = 1), plus 1 duplikat identik (2027-01-02, 1)
            { jnr: 1, entry_date: "2026-12-31", jtype: 5, refno: "GC-26", description: "Des", debit: 1000, credit: 1000 },
            { jnr: 1, entry_date: "2027-01-02", jtype: 5, refno: "GC-27-OLD", description: "Dup", debit: 1500, credit: 1500 },
            { jnr: 1, entry_date: "2027-01-02", jtype: 5, refno: "GC-27", description: "Jan", debit: 2000, credit: 2000 },
          ],
          master_snapshot: null,
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Anti-zeroing warning tercatat untuk tahun 2027
    expect(res.warnings.some((w) => w.includes("anti-zeroing") && w.includes("2027"))).toBe(true);
    // 2 batch INSERT terpisah: tahun 2026 (withoutOpening -> COALESCE(NULL::numeric, existing) + actual_months)
    // dan tahun 2027 (withOpening + preserveExistingActualMonths -> TIDAK menimpa actual_months)
    expect(bsAccountSqls).toHaveLength(2);
    expect(bsAccountSqls[0]).toContain("COALESCE(NULL::numeric, public.vhp_report_gl_bs_accounts.opening_balance)");
    expect(bsAccountSqls[0]).toContain("actual_months = EXCLUDED.actual_months");
    expect(bsAccountSqls[1]).toContain("COALESCE(EXCLUDED.opening_balance, public.vhp_report_gl_bs_accounts.opening_balance)");
    expect(bsAccountSqls[1]).not.toContain("actual_months = EXCLUDED.actual_months");

    // Voucher lintas tahun memakai ON CONFLICT (property_id, entry_date, jnr) dan dedup 3 -> 2 baris unik (8 parameter per baris)
    expect(voucherUpsertSql).toContain("ON CONFLICT (property_id, entry_date, jnr) DO UPDATE");
    expect(voucherValuesFlat.length).toBe(16);
    expect(voucherValuesFlat).toContain("GC-26");
    expect(voucherValuesFlat).toContain("GC-27");
    expect(voucherValuesFlat).not.toContain("GC-27-OLD");
  });

  it("persistPnlStream: guard anti-downgrade menolak penurunan bulan closed_gl (2026-12) kembali ke live_provisional", async () => {
    const statusUpsertedMonths: string[] = [];
    const deletedPnlKeys: string[] = [];

    const queryRaw = async (...args: unknown[]) => {
      const { sql } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state")) return [];
      if (sql.includes("FROM public.vhp_pnl_month_status ms") && sql.includes("ms.status = 'closed_gl'")) {
        return [{ period_month: "2026-12", accounting_close_date: "2026-12-31" }];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) return [{ version: 1 }];
      return [];
    };

    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("INSERT INTO public.vhp_pnl_month_status")) {
        statusUpsertedMonths.push(String(values[1] ?? ""));
      }
      if (sql.includes("DELETE FROM public.vhp_pnl_entries")) {
        deletedPnlKeys.push(`${String(values[1] ?? "")}|${String(values[2] ?? "")}`);
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
    const client = {
      ...tx,
      $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    const payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2027-01-10",
      business_date: "2027-01-10",
      fetched_at: "2027-01-10T03:07:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2027-01-10",
          closing_dates: { accounting_close: "2026-12-31" },
          month_statuses: [
            // Payload keliru mencoba menurunkan 2026-12 ke live_provisional karena ada 1 voucher sisa
            {
              period_month: "2026-12",
              status: "live_provisional",
              has_close_month: false,
              has_out_to_gl: false,
              has_jv_inv: false,
              has_rcv_to_gl: false,
              has_payroll: false,
              accounting_close_date: "2026-12-31",
            },
            {
              period_month: "2027-01",
              status: "live_provisional",
              has_close_month: false,
              has_out_to_gl: false,
              has_jv_inv: false,
              has_rcv_to_gl: false,
              has_payroll: false,
              accounting_close_date: "2026-12-31",
            },
          ],
          entries: [
            {
              period_month: "2027-01",
              entry_date: "2027-01-05",
              source_kind: "gl_journal",
              jtype: 1,
              dept_no: 11,
              dept_name: "FRONT OFFICE",
              fs_type: 7,
              fibukonto: "40011001",
              account_name: "Room Revenue",
              amount: 15_000_000,
            },
          ],
        },
      },
    });

    const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(statusUpsertedMonths).toEqual(["2027-01"]);
    expect(deletedPnlKeys).not.toContain("2026-12|closed_gl");
    expect(res.warnings.some((w) => w.includes("anti-downgrade") && w.includes("2026-12"))).toBe(true);
  });

  it("S1 2027-01-01 03:07 WIB: ensureProactiveWebStockMonthsTx & persistPosAuditAndConsumptionTx otomatis membuka bulan 2027-01-01 dan memposting out_vhp tanpa opening_locked=true", async () => {
    const ensuredCalls: Array<{ store: string; month: string }> = [];
    const insertedItemSqls: string[] = [];
    let postedMovements = 0;

    const queryRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("to_regprocedure('public._ensure_web_stock_month_internal")) {
        return [{ has_fn: "public._ensure_web_stock_month_internal(uuid,text,date,text,text)" }];
      }
      if (sql.includes("SELECT DISTINCT prev.store") && sql.includes("FROM public.sheet_hk_months prev")) {
        return [{ store: "kitchen" }, { store: "bar" }];
      }
      if (sql.includes("SELECT public._ensure_web_stock_month_internal(")) {
        ensuredCalls.push({ store: String(values[1] ?? ""), month: String(values[2] ?? "") });
        return [{ ensured: { input_mode: "web", created: true } }];
      }
      if (sql.includes("FROM public.sheet_hk_months") && sql.includes("SELECT input_mode")) {
        // Simulasikan 2027-01-01 belum ada baris di sheet_hk_months pada saat pertama cek
        return [];
      }
      if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) return [{ has_alerts: null }];
      if (sql.includes("to_regclass('public.sheet_hk_deleted_items')")) return [{ has_deleted_tbl: null, has_transfers_tbl: null }];
      if (sql.includes("FROM public.sheet_hk_items") && sql.includes("max(row_no)")) return [{ max_row_no: 0 }];
      if (sql.includes("INSERT INTO public.sheet_hk_movements")) {
        postedMovements += 1;
        return [{ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", vhp_source_hash: "h-jan-1" }];
      }
      return [];
    };

    const insertedItemPayloads: Array<{ sql: string; values: unknown[] }> = [];
    const executeRaw = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("SELECT public._ensure_web_stock_month_internal(")) {
        ensuredCalls.push({ store: String(values[1] ?? ""), month: String(values[2] ?? "") });
      }
      if (sql.includes("INSERT INTO public.sheet_hk_items")) {
        const joined = values[0] as { strings?: string[]; values?: unknown[] } | undefined;
        const innerSql = Array.isArray(joined?.strings) ? joined.strings.join(" ? ") : sql;
        const innerVals = Array.isArray(joined?.values) ? joined.values : values;
        insertedItemSqls.push(innerSql);
        insertedItemPayloads.push({ sql: innerSql, values: innerVals });
      }
      return 1;
    };

    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw } as unknown as Parameters<typeof ensureProactiveWebStockMonthsTx>[0];

    // 1. Pembukaan bulan proaktif menolak bulan masa depan (2027-02-01 pada 2027-01-01), namun membuka 2027-01-01
    const futureOpened = await ensureProactiveWebStockMonthsTx(tx, PROP_ID, "2027-02-01", {
      todayIso: "2027-01-01",
      actorLabel: "system:vhp-pos-out",
      reasonPrefix: "Uji",
    });
    expect(futureOpened).toEqual([]);

    const opened = await ensureProactiveWebStockMonthsTx(tx, PROP_ID, "2027-01-01", {
      todayIso: "2027-01-01",
      actorLabel: "system:vhp-pos-out",
      reasonPrefix: "Pembukaan otomatis bulan stok",
    });
    expect(opened).toEqual(["bar", "kitchen"]);

    // 2. persistPosAuditAndConsumptionTx saat mode===null pada 2027-01-01 otomatis membuka bulan & memposting out_vhp
    ensuredCalls.length = 0;
    const persistRes = await persistPosAuditAndConsumptionTx(tx, {
      propertyId: PROP_ID,
      dateFrom: "2027-01-01",
      dateTo: "2027-01-01",
      built: {
        auditRows: [],
        consumptionRows: [
          {
            saleDate: "2027-01-01",
            periodMonth: "2027-01-01",
            deptNo: 1,
            outletName: "d'Bistro",
            targetStore: "kitchen",
            itemCode: "1100001",
            itemName: "Ayam Fillet",
            unit: "Kg",
            contentSnapshot: 1,
            qtyConsumed: 2.5,
            unitCostSnapshot: 55_000,
            totalCogs: 137_500,
            menuBreakdown: [
              { artNo: 101, itemName: "Ayam Bakar", recipeNo: 5001, qtySold: 5, qtyConsumed: 2.5, cogs: 137_500 },
            ],
            sourceHash: "h-jan-1",
          },
        ],
      },
      autoPostOut: true,
      todayIso: "2027-01-01",
      actorLabel: "system:vhp-pos-out",
      openingHintMap: new Map([["kitchen|1100001", 10]]),
    });

    expect(ensuredCalls).toEqual([{ store: "kitchen", month: "2027-01-01" }]);
    expect(persistRes.outPostedCount).toBe(1);
    expect(postedMovements).toBe(1);
    // Insert otomatis sheet_hk_items memakai opening_locked = (initOpening !== 0):
    // melindungi stok awal VHP non-nol dari rollover mundur, sementara item tanpa opening VHP (0) tetap false
    expect(insertedItemPayloads.length).toBeGreaterThan(0);
    expect(insertedItemPayloads[0].sql).toContain("::boolean, false, false");
    expect(insertedItemPayloads[0].values).toContain(true);
  });

  it("loadVhpRecipeCatalogsTx pada 2027-01-01 fallback membaca wip_recipe_no dari 2026-12-01 bila bulan target belum punya sheet_hk_items sehingga WIP-* tidak meledak menjadi bahan mentah", async () => {
    const queryRaw = async (...args: unknown[]) => {
      const { sql } = extractSql(args);
      if (sql.includes("FROM public.vhp_pos_articles")) {
        return [
          {
            dept_no: 1,
            dept_name: "d'Bistro",
            art_no: 101,
            item_name: "Nasi Goreng Spesial",
            subgroup_no: 1,
            subgroup_name: "Food",
            main_group_no: 1,
            unit_price: "65000",
            art_type: 0,
            recipe_no: 5001,
            stock_art_no: 0,
            vhp_store_no: "03",
            is_open_item: false,
            is_active: true,
          },
        ];
      }
      if (sql.includes("FROM public.vhp_master_items")) {
        return [
          {
            item_code: "1104002",
            item_name: "Bawang Merah",
            main_group_no: 1,
            subgroup_no: 104,
            unit: "Kg",
            content: "1000",
            vk_preis: "40000",
            ek_aktuell: "40000",
          },
        ];
      }
      if (sql.includes("FROM public.vhp_recipes")) {
        return [
          { recipe_no: 5001, recipe_name: "Nasi Goreng Spesial", category_no: 1, portion: 1, raw_portion: 1, batch_cost_vhp: "10000", unit_cost_vhp: "10000" },
          { recipe_no: 103066, recipe_name: "Bumbu Dasar Merah", category_no: 1, portion: 1, raw_portion: 1, batch_cost_vhp: "8000", unit_cost_vhp: "8000" },
        ];
      }
      if (sql.includes("FROM public.vhp_recipe_lines")) {
        return [
          { recipe_no: 5001, component_code: "103066", qty: "1", is_subrecipe: true, lost_pct: "0" },
          { recipe_no: 103066, component_code: "1104002", qty: "200", is_subrecipe: false, lost_pct: "0" },
        ];
      }
      if (sql.includes("FROM public.vhp_cloud_sync_state")) return [{ param_1024: "0" }];
      if (sql.includes("information_schema.columns")) return [{ has_wip_col: 2 }];
      if (sql.includes("wip_recipe_no IS NOT NULL")) {
        return [{ store: "kitchen", period_month: "2026-12-01", wip_recipe_no: 103066 }];
      }
      if (sql.includes("SELECT DISTINCT store, period_month::text AS period_month")) {
        // 2027-01-01 belum punya baris sheet_hk_items sama sekali
        return [];
      }
      return [];
    };

    const tx = { $queryRaw: queryRaw } as unknown as Parameters<typeof loadVhpRecipeCatalogsTx>[0];
    const catalogs = await loadVhpRecipeCatalogsTx(tx, PROP_ID, {
      targetPeriodMonths: ["2027-01-01"],
    });
    expect(catalogs).not.toBeNull();
    expect(catalogs!.trackedWipByStoreMonth?.get("kitchen|2027-01-01")?.has(103066)).toBe(true);

    const built = buildPosDailySalesAuditAndConsumption(
      {
        date_from: "2027-01-01",
        date_to: "2027-01-01",
        cancellations: [],
        items: [
          {
            tx_date: "2027-01-01",
            dept_no: 1,
            department: "d'Bistro",
            room_no: "",
            table_no: "1",
            bill_no: "B001",
            art_no: "101",
            qty: 3,
            description: "Nasi Goreng Spesial",
            amount: 195_000,
          },
        ],
      },
      "2027-01-01",
      "2027-01-01",
      catalogs!,
    );

    // Harus memotong WIP-103066 secara langsung, BUKAN meledak ke bahan mentah 1104002!
    expect(built.consumptionRows.map((c) => c.itemCode)).toEqual(["WIP-103066"]);
    expect(built.consumptionRows[0].qtyConsumed).toBe(3);
  });

  it("planVhpOpeningBalanceSync: acuan tunggal VHP menyelaraskan kode resmi (termasuk 0-balance absen & opening_locked=true) sambil melindungi WIP, *W-*, gudang bev, dan partial snapshot", () => {
    const plan = planVhpOpeningBalanceSync({
      fullVhpSnapshot: true,
      editableWebStores: new Set(["main", "kitchen", "hk", "bev"]),
      masterItems: [{ item_code: "1100001" }, { item_code: "1100002" }, { item_code: "1100003" }],
      vhpBalances: [
        { store_no: "01", item_code: "1100001", opening_qty: 12 },
        { store_no: "01", item_code: "1100002", opening_qty: 0 },
      ],
      sheetItems: [
        // 1100001 di main opening_locked=true (seed PDF) -> WAJIB selaras ke VHP (12)
        { store: "main", item_code: "1100001", item_name: "Ayam Seed", stock_awal: 9, opening_locked: true },
        // 1100002 di main eksplisit opening_qty=0 di VHP -> selaraskan ke 0
        { store: "main", item_code: "1100002", item_name: "Bebek", stock_awal: 4, opening_locked: false },
        // 1100003 di kitchen kode resmi VHP absen dari l-bestand pada fullVhpSnapshot -> selaraskan ke 0
        { store: "kitchen", item_code: "1100003", item_name: "Ikan Adjust 0", stock_awal: 7.5, opening_locked: true },
        // Proteksi semi_finished WIP, manual *W-*, dan gudang non-VHP bev
        { store: "kitchen", item_code: "9900001", item_name: "Kaldu WIP", stock_awal: 3, item_section: "semi_finished", opening_locked: true },
        { store: "hk", item_code: "HKW-SAPU-01", item_name: "Sapu Manual", stock_awal: 5, opening_locked: true },
        { store: "bev", item_code: "1100003", item_name: "Non-VHP Store", stock_awal: 6, opening_locked: true },
      ],
    });

    expect(plan).toEqual([
      {
        store: "kitchen",
        rawItemCode: "1100003",
        itemCode: "1100003",
        itemName: "Ikan Adjust 0",
        currentStockAwal: 7.5,
        vhpOpeningQty: 0,
        deltaQty: -7.5,
      },
      {
        store: "main",
        rawItemCode: "1100001",
        itemCode: "1100001",
        itemName: "Ayam Seed",
        currentStockAwal: 9,
        vhpOpeningQty: 12,
        deltaQty: 3,
      },
      {
        store: "main",
        rawItemCode: "1100002",
        itemCode: "1100002",
        itemName: "Bebek",
        currentStockAwal: 4,
        vhpOpeningQty: 0,
        deltaQty: -4,
      },
    ]);

    // Snapshot parsial wajib mengembalikan array kosong (0 perubahan)
    expect(
      planVhpOpeningBalanceSync({
        fullVhpSnapshot: false,
        editableWebStores: new Set(["main", "kitchen"]),
        masterItems: [{ item_code: "1100001" }],
        vhpBalances: [{ store_no: "01", item_code: "1100001", opening_qty: 12 }],
        sheetItems: [{ store: "main", item_code: "1100001", item_name: "Ayam", stock_awal: 9, opening_locked: true }],
      }),
    ).toEqual([]);
  });

  it("persistPnlStream: kecualikan blockedDowngradeMonths dari replaceKeys/insert, kumpulkan incomingMonths dari entries, dan izinkan re-open sah saat accounting_close mundur", async () => {
    // 1. Downgrade tidak sah dengan entri gl_journal/stock_out pada 2026-12 tidak boleh menghapus atau menyisipkan baris 2026-12
    const deletedBlocked: string[] = [];
    const insertedBlockedMonths: string[] = [];
    const queryBlocked = async (...args: unknown[]) => {
      const { sql } = extractSql(args);
      if (sql.includes("FROM public.vhp_cloud_sync_state")) return [];
      if (sql.includes("FROM public.vhp_pnl_month_status ms") && sql.includes("ms.status = 'closed_gl'")) {
        return [{ period_month: "2026-12", accounting_close_date: "2026-12-31" }];
      }
      if (sql.includes("UPDATE public.vhp_cloud_sync_state")) return [{ version: 1 }];
      return [];
    };
    const executeBlocked = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("DELETE FROM public.vhp_pnl_entries")) {
        deletedBlocked.push(`${String(values[1] ?? "")}|${String(values[2] ?? "")}`);
      }
      if (sql.includes("INSERT INTO public.vhp_pnl_entries")) {
        const joined = values[0] as { values?: unknown[] } | undefined;
        const flat = Array.isArray(joined?.values) ? joined.values : [];
        for (let i = 1; i < flat.length; i += 12) {
          insertedBlockedMonths.push(String(flat[i] ?? ""));
        }
      }
      return 1;
    };
    const txBlocked = { $queryRaw: queryBlocked, $executeRaw: executeBlocked, $executeRawUnsafe: async () => 0 };
    const clientBlocked = {
      ...txBlocked,
      $transaction: async <T>(fn: (t: typeof txBlocked) => Promise<T>) => fn(txBlocked),
    } as unknown as PrismaClient;

    const blockedPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2027-01-10",
      business_date: "2027-01-10",
      fetched_at: "2027-01-10T03:07:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2027-01-10",
          closing_dates: { accounting_close: "2026-12-31" },
          month_statuses: [
            { period_month: "2026-12", status: "live_provisional", has_close_month: false, has_out_to_gl: false, has_jv_inv: false, has_rcv_to_gl: false, has_payroll: false, accounting_close_date: "2026-12-31" },
          ],
          entries: [
            { period_month: "2026-12", entry_date: "2026-12-29", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", amount: 5_000_000 },
            { period_month: "2027-01", entry_date: "2027-01-05", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", amount: 12_000_000 },
          ],
        },
      },
    });
    const resBlocked = await ingestVhpCloudPayload(blockedPayload, PROP_ID, clientBlocked);
    expect(resBlocked.ok).toBe(true);
    expect(deletedBlocked).not.toContain("2026-12|gl_journal");
    expect(deletedBlocked).toContain("2027-01|gl_journal");
    expect(insertedBlockedMonths).toEqual(["2027-01"]);

    // 2. Re-open sah saat accounting_close VHP mundur ke 2026-11-30 -> 2026-12 diizinkan kembali ke live_provisional tanpa diblokir SQL WHERE
    const reopenStatusSqls: string[] = [];
    const reopenDeleted: string[] = [];
    const executeReopen = async (...args: unknown[]) => {
      const { sql, values } = extractSql(args);
      if (sql.includes("INSERT INTO public.vhp_pnl_month_status")) {
        reopenStatusSqls.push(sql);
      }
      if (sql.includes("DELETE FROM public.vhp_pnl_entries")) {
        reopenDeleted.push(`${String(values[1] ?? "")}|${String(values[2] ?? "")}`);
      }
      return 1;
    };
    const txReopen = { $queryRaw: queryBlocked, $executeRaw: executeReopen, $executeRawUnsafe: async () => 0 };
    const clientReopen = {
      ...txReopen,
      $transaction: async <T>(fn: (t: typeof txReopen) => Promise<T>) => fn(txReopen),
    } as unknown as PrismaClient;

    const reopenPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      period_start: "2026-12-01",
      period_end: "2027-01-10",
      business_date: "2027-01-10",
      fetched_at: "2027-01-10T03:07:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2027-01-10",
          closing_dates: { accounting_close: "2026-11-30" },
          month_statuses: [
            { period_month: "2026-12", status: "live_provisional", has_close_month: false, has_out_to_gl: true, has_jv_inv: false, has_rcv_to_gl: true, has_payroll: false, accounting_close_date: "2026-11-30" },
          ],
          entries: [
            { period_month: "2026-12", entry_date: "2026-12-29", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", amount: 5_000_000 },
          ],
        },
      },
    });
    const resReopen = await ingestVhpCloudPayload(reopenPayload, PROP_ID, clientReopen);
    expect(resReopen.ok).toBe(true);
    if (!resReopen.ok) return;
    expect(resReopen.warnings.some((w) => w.includes("anti-downgrade"))).toBe(false);
    expect(reopenStatusSqls).toHaveLength(1);
    expect(reopenStatusSqls[0]).not.toContain("status <> 'closed_gl'");
    expect(reopenDeleted).toContain("2026-12|closed_gl");
    expect(reopenDeleted).toContain("2026-12|gl_journal");
  });

  it("loadObsoleteRecipeIngredientKeysTx memakai r.pm <= summary.period_month (SELECT r.pm) & reconcilePosOutWithObsoleteAlertsTx meneruskan activeVhpInventoryPeriodMonth pasca tgl 8", async () => {
    let capturedObsoleteSql = "";
    const txObs = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("to_regclass('public.vhp_inventory_audit_alerts')")) {
          return [{ has_alerts: "vhp_inventory_audit_alerts", has_sync: "vhp_cloud_sync_state" }];
        }
        if (sql.includes("WITH req_months AS")) {
          capturedObsoleteSql = sql;
          return [];
        }
        return [];
      },
    } as unknown as Parameters<typeof loadObsoleteRecipeIngredientKeysTx>[0];

    await loadObsoleteRecipeIngredientKeysTx(txObs, PROP_ID, ["2026-12-01"]);
    expect(capturedObsoleteSql).toContain("SELECT r.pm AS pm");
    expect(capturedObsoleteSql).toContain("r.pm <= (s.summary ->> 'period_month')::date");

    // reconcilePosOutWithObsoleteAlertsTx pada 2027-01-12 (> tgl 8): tanpa activeVhpInventoryPeriodMonth skip 2026-12-01,
    // dengan activeVhpInventoryPeriodMonth="2026-12-01" tetap mengeksekusi kueri penyelarasan untuk 2026-12-01!
    let mismatchQueries = 0;
    const txRec = {
      $queryRaw: async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("FROM public.vhp_pos_daily_consumption c")) mismatchQueries += 1;
        return [];
      },
      $executeRaw: async () => 1,
    } as unknown as Parameters<typeof reconcilePosOutWithObsoleteAlertsTx>[0];

    await reconcilePosOutWithObsoleteAlertsTx(txRec, {
      propertyId: PROP_ID,
      periodMonth: "2026-12-01",
      todayIso: "2027-01-12",
      actorLabel: "system:vhp-audit-reconcile",
    });
    expect(mismatchQueries).toBe(0);

    await reconcilePosOutWithObsoleteAlertsTx(txRec, {
      propertyId: PROP_ID,
      periodMonth: "2026-12-01",
      todayIso: "2027-01-12",
      actorLabel: "system:vhp-audit-reconcile",
      activeVhpInventoryPeriodMonth: "2026-12-01",
    });
    expect(mismatchQueries).toBe(1);
  });

  it("1-stream pos_recipes recalc tidak hardcode locksAlreadyHeld=true (mengambil advisory lock sheet_sync:* saat membuka bulan proaktif) dan meneruskan activeVhpInventoryPeriodMonth dari vhp_cloud_sync_state", async () => {
    vi.useFakeTimers();
    try {
      // 2027-01-12 (> tgl 8), sementara inventory-audit VHP masih di 2026-12-01
      vi.setSystemTime(new Date("2027-01-12T03:07:00Z"));
      let proactiveLockExecuted = false;
      const ensuredMonths: string[] = [];

      const queryRaw = async (...args: unknown[]) => {
        const { sql } = extractSql(args);
        if (sql.includes("SELECT summary ->> 'period_month' AS period_month") && sql.includes("stream = 'inventory-audit'")) {
          return [{ period_month: "2026-12-01" }];
        }
        if (sql.includes("FROM public.vhp_cloud_sync_state")) return [];
        if (sql.includes("to_regclass('public.vhp_pos_daily_sales_audit')")) {
          return [{
            has_audit: "vhp_pos_daily_sales_audit",
            has_cons: "vhp_pos_daily_consumption",
            has_art: "vhp_pos_articles",
            has_rez: "vhp_recipes",
            has_lin: "vhp_recipe_lines",
            has_master: "vhp_master_items",
          }];
        }
        if (sql.includes("to_regclass('public.vhp_pos_articles')")) {
          return [{ has_art: "vhp_pos_articles", has_rez: "vhp_recipes", has_lin: "vhp_recipe_lines", has_master: "vhp_master_items" }];
        }
        if (sql.includes("FROM public.vhp_pos_daily_sales_audit") && sql.includes("GROUP BY date_trunc('month', sale_date)")) {
          return [{ period_month: "2026-12-01", min_date: "2026-12-01", max_date: "2026-12-31" }];
        }
        if (sql.includes("to_regprocedure('public._ensure_web_stock_month_internal")) {
          return [{ has_fn: "public._ensure_web_stock_month_internal(uuid,text,date,text,text)" }];
        }
        if (sql.includes("SELECT DISTINCT prev.store") && sql.includes("FROM public.sheet_hk_months prev")) {
          return [{ store: "kitchen" }];
        }
        if (sql.includes("FROM public.vhp_pos_articles")) {
          // Kembalikan kosong setelah ensureProactiveWebStockMonthsTx berjalan agar fokus uji tepat pada lock & activeVhpInventoryPeriodMonth
          return [];
        }
        if (sql.includes("UPDATE public.vhp_cloud_sync_state")) return [{ version: 1 }];
        return [];
      };

      const executeRaw = async (...args: unknown[]) => {
        const { sql, values } = extractSql(args);
        if (sql.includes("pg_advisory_xact_lock") && sql.includes("WITH ordered AS MATERIALIZED")) {
          proactiveLockExecuted = true;
        }
        if (sql.includes("SELECT public._ensure_web_stock_month_internal(")) {
          ensuredMonths.push(String(values[2] ?? ""));
        }
        return 1;
      };

      const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw, $executeRawUnsafe: async () => 0 };
      const client = {
        ...tx,
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      } as unknown as PrismaClient;

      const payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2027-01-11",
        period_end: "2027-01-11",
        business_date: "2027-01-12",
        fetched_at: "2027-01-12T03:07:00Z",
        streams: {
          pos_recipes: {
            cost_basis_param_1024: 0,
            departments: [{ dept_no: 1, name: "d'Bistro" }],
            pos_subgroups: [{ dept_no: 1, subgroup_no: 1, name: "Food" }],
            pos_articles: [
              {
                dept_no: 1,
                art_no: 101,
                name: "Nasi Goreng",
                subgroup_no: 1,
                main_group_no: 1,
                unit_price: 50_000,
                art_type: 0,
                recipe_no: 5001,
                stock_art_no: 0,
                store_no: "03",
                is_open_item: false,
                is_active: true,
              },
            ],
            recipes: [
              { recipe_no: 5001, name: "Nasi Goreng", category_no: 1, portion: 1, raw_portion: 1, batch_cost_vhp: 10_000, unit_cost_vhp: 10_000 },
            ],
            recipe_lines: [[5001, "1100001", 200, false, 0]],
          },
        },
      });

      const res = await ingestVhpCloudPayload(payload, PROP_ID, client);
      expect(res.ok).toBe(true);
      // 1-stream pos_recipes (preLockedAllStores = false) WAJIB mengambil advisory lock saat membuka 2026-12-01 secara proaktif,
      // dan 2026-12-01 WAJIB diakui terbuka pada 2027-01-12 berkat activeVhpInventoryPeriodMonth = "2026-12-01" dari vhp_cloud_sync_state!
      expect(proactiveLockExecuted).toBe(true);
      expect(ensuredMonths).toEqual(["2026-12-01"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
