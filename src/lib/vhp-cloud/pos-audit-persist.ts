import { Prisma } from "@prisma/client";
import { todayISO } from "@/lib/format-date";
import {
  isVhpAutoSyncPeriodOpen,
  isWebStockStore,
  WEB_STOCK_STORES,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { aggregateObsoleteAlertMenus, flattenAggregatedMenuBreakdowns } from "./inventory-audit";
import { formatVhpPosOutNote } from "./pos-out-note";
import {
  posArticleKey,
  resolveCostBasisFromParam1024,
  type PosMenuConsumptionPart,
  type PosOutBuildResult,
  type VhpMasterItemEntry,
  type VhpPosArticleEntry,
  type VhpRecipeCatalogs,
  type VhpRecipeEntry,
  type VhpRecipeLineEntry,
} from "./recipe-cogs";
import { normalizeVhpArticleCode } from "./transform";

const INSERT_CHUNK = 500;
const OBSOLETE_QTY_EPS = 0.005;

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function fmtObsoleteQty(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return rounded.toLocaleString("id-ID", { maximumFractionDigits: 3 });
}

interface BulkOutPostRow {
  saleDate: string;
  deptNo: number;
  outletName: string;
  targetStore: WebStockStore;
  itemCode: string;
  itemName: string;
  unit: string | null;
  contentSnapshot: number;
  qtyConsumed: number;
  unitCostSnapshot: number;
  menuBreakdown?: unknown;
  menuCount: number;
  sourceHash: string;
}

/**
 * Menghapus daftar `sheet_hk_movements` bertipe `out_vhp` secara massal (bebas N+1)
 * sekaligus membersihkan baris `sheet_hk_items` hantu 0-stok yang murni terbuat otomatis
 * tanpa mutasi/transfer lain (tidak pernah menyentuh barang ber-stok awal, terkunci, atau pernah diedit staf).
 */
async function bulkRevokeOutMovementsTx(
  tx: Prisma.TransactionClient,
  params: {
    propertyId: string;
    store: string;
    periodMonth: string;
    movementIds: readonly string[];
    itemCodes: readonly string[];
    hasTransfersTable: boolean;
  },
): Promise<number> {
  const uniqueIds = [...new Set(params.movementIds.filter(Boolean))];
  if (uniqueIds.length === 0) return 0;

  for (let i = 0; i < uniqueIds.length; i += INSERT_CHUNK) {
    const chunk = uniqueIds.slice(i, i + INSERT_CHUNK);
    await tx.$executeRaw`
      DELETE FROM public.sheet_hk_movements
      WHERE id = ANY(${chunk}::uuid[])
        AND property_id = ${params.propertyId}::uuid
        AND movement_kind = 'out_vhp'
    `;
  }

  const uniqueCodes = [...new Set(params.itemCodes.map((c) => normalizeVhpArticleCode(c)).filter(Boolean))];
  if (uniqueCodes.length > 0) {
    if (params.hasTransfersTable) {
      await tx.$executeRaw`
        DELETE FROM public.sheet_hk_items i
        WHERE i.property_id = ${params.propertyId}::uuid
          AND i.store = ${params.store}
          AND i.period_month = ${params.periodMonth}::date
          AND i.item_code = ANY(${uniqueCodes}::text[])
          AND coalesce(i.stock_awal, 0) = 0
          AND i.opening_locked = false
          AND i.price_locked = false
          AND i.metadata_locked = false
          AND i.version = 1
          AND NOT EXISTS (
            SELECT 1
            FROM public.sheet_hk_movements mv
            WHERE mv.property_id = i.property_id
              AND mv.store = i.store
              AND mv.period_month = i.period_month
              AND mv.item_code = i.item_code
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.sheet_stock_transfers tr
            WHERE tr.property_id = i.property_id
              AND tr.period_month = i.period_month
              AND tr.item_code = i.item_code
              AND (tr.from_store = i.store OR tr.to_store = i.store)
          )
      `;
    } else {
      await tx.$executeRaw`
        DELETE FROM public.sheet_hk_items i
        WHERE i.property_id = ${params.propertyId}::uuid
          AND i.store = ${params.store}
          AND i.period_month = ${params.periodMonth}::date
          AND i.item_code = ANY(${uniqueCodes}::text[])
          AND coalesce(i.stock_awal, 0) = 0
          AND i.opening_locked = false
          AND i.price_locked = false
          AND i.metadata_locked = false
          AND i.version = 1
          AND NOT EXISTS (
            SELECT 1
            FROM public.sheet_hk_movements mv
            WHERE mv.property_id = i.property_id
              AND mv.store = i.store
              AND mv.period_month = i.period_month
              AND mv.item_code = i.item_code
          )
      `;
    }
  }

  return uniqueIds.length;
}

/**
 * Memposting satu kelompok `(store, periodMonth)` baris pemakaian bahan POS ke `sheet_hk_items`,
 * `sheet_hk_movements` (`out_vhp`), dan memperbarui `vhp_pos_daily_consumption` memakai kueri massal
 * berpotongan (`INSERT_CHUNK = 500`) agar ratusan hingga ribuan baris tuntas dalam < 1 detik tanpa timeout transaksi.
 */
async function bulkPostConsumptionGroupTx(
  tx: Prisma.TransactionClient,
  params: {
    propertyId: string;
    store: WebStockStore;
    periodMonth: string;
    dateFrom?: string;
    dateTo?: string;
    rows: readonly BulkOutPostRow[];
    hasDeletedItemsTable: boolean;
    openingHintMap?: ReadonlyMap<string, number>;
    alreadyLinkedHashes?: ReadonlySet<string>;
  },
): Promise<{ postedCount: number; itemsInsertedCount: number }> {
  const dedupedByHash = new Map<string, BulkOutPostRow>();
  for (const row of params.rows) {
    if (row.qtyConsumed <= 0 || !row.sourceHash) continue;
    if (!dedupedByHash.has(row.sourceHash)) {
      dedupedByHash.set(row.sourceHash, row);
    }
  }
  const rows = [...dedupedByHash.values()];
  if (rows.length === 0) return { postedCount: 0, itemsInsertedCount: 0 };

  // 1. Pastikan seluruh item_code yang belum ada di sheet_hk_items disisipkan massal tanpa menyentuh harga barang yang sudah ada.
  const firstByItemCode = new Map<string, BulkOutPostRow>();
  for (const row of rows) {
    if (!firstByItemCode.has(row.itemCode)) {
      firstByItemCode.set(row.itemCode, row);
    }
  }
  const uniqueCodes = [...firstByItemCode.keys()];
  const existingItemRows = await tx.$queryRaw<{ item_code: string }[]>`
    SELECT item_code
    FROM public.sheet_hk_items
    WHERE property_id = ${params.propertyId}::uuid
      AND store = ${params.store}
      AND period_month = ${params.periodMonth}::date
      AND item_code = ANY(${uniqueCodes}::text[])
  `;
  const existingCodeSet = new Set(existingItemRows.map((r) => r.item_code).filter(Boolean));
  const missingItems = uniqueCodes
    .filter((code) => !existingCodeSet.has(code))
    .map((code) => firstByItemCode.get(code)!);

  let itemsInsertedCount = 0;
  if (missingItems.length > 0) {
    const maxRowRes = await tx.$queryRaw<{ max_row_no: number }[]>`
      SELECT coalesce(max(row_no), 0)::int AS max_row_no
      FROM public.sheet_hk_items
      WHERE property_id = ${params.propertyId}::uuid
        AND store = ${params.store}
        AND period_month = ${params.periodMonth}::date
    `;
    let nextRowNo = Number(maxRowRes[0]?.max_row_no ?? 0);

    for (let i = 0; i < missingItems.length; i += INSERT_CHUNK) {
      const batch = missingItems.slice(i, i + INSERT_CHUNK);
      const itemVals = batch.map((item) => {
        nextRowNo += 1;
        const initOpening = Math.round((params.openingHintMap?.get(`${params.store}|${item.itemCode}`) ?? 0) * 10_000) / 10_000;
        return Prisma.sql`(
          ${params.propertyId}::uuid,
          ${params.store},
          ${params.periodMonth}::date,
          ${nextRowNo}::int,
          ${item.itemCode},
          ${item.itemName},
          ${item.unit},
          ${item.contentSnapshot}::numeric,
          ${initOpening}::numeric, 0, 0, 0, 0, ${initOpening}::numeric,
          ${item.unitCostSnapshot > 0 ? item.unitCostSnapshot : null}::numeric,
          ${item.unitCostSnapshot > 0 ? item.unitCostSnapshot : null}::numeric,
          NULL,
          1,
          ${initOpening !== 0}::boolean, false, false
        )`;
      });
      itemsInsertedCount += await tx.$executeRaw`
        INSERT INTO public.sheet_hk_items (
          property_id, store, period_month, row_no, item_code, item_name, unit, content,
          stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
          average_price, last_price, stock_value, version,
          opening_locked, price_locked, metadata_locked
        )
        VALUES ${Prisma.join(itemVals)}
        ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
      `;
    }

    if (params.hasDeletedItemsTable) {
      const missingCodes = missingItems.map((m) => m.itemCode);
      await tx.$executeRaw`
        DELETE FROM public.sheet_hk_deleted_items
        WHERE property_id = ${params.propertyId}::uuid
          AND store = ${params.store}
          AND period_month = ${params.periodMonth}::date
          AND item_code = ANY(${missingCodes}::text[])
      `;
    }
  }

  // 2. Upsert massal sheet_hk_movements (out_vhp) & tautkan kembali ke vhp_pos_daily_consumption dalam potongan 500 baris.
  let postedCount = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const batch = rows.slice(i, i + INSERT_CHUNK);
    const movVals = batch.map((row) => {
      const dayNum = Number(row.saleDate.slice(8, 10));
      const noteText = formatVhpPosOutNote({
        outletName: row.outletName,
        menuBreakdown: row.menuBreakdown,
        fallbackMenuCount: row.menuCount,
      });
      return Prisma.sql`(
        ${params.propertyId}::uuid,
        ${params.store},
        ${params.periodMonth}::date,
        ${row.saleDate}::date,
        ${row.itemCode},
        ${dayNum}::smallint,
        NULL,
        ${row.qtyConsumed}::numeric,
        ${`POS ${row.outletName}`},
        ${noteText},
        NULL,
        'out_vhp',
        ${row.sourceHash}
      )`;
    });
    const inserted = await tx.$queryRaw<{ id: string; vhp_source_hash?: string | null }[]>`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day,
        qty_in, qty_out, location, note, created_by,
        movement_kind, vhp_source_hash
      )
      VALUES ${Prisma.join(movVals)}
      ON CONFLICT (property_id, store, vhp_source_hash) WHERE vhp_source_hash IS NOT NULL
      DO UPDATE SET qty_out = EXCLUDED.qty_out, location = EXCLUDED.location, note = EXCLUDED.note, updated_at = now()
      WHERE public.sheet_hk_movements.qty_out IS DISTINCT FROM EXCLUDED.qty_out
         OR public.sheet_hk_movements.location IS DISTINCT FROM EXCLUDED.location
         OR public.sheet_hk_movements.note IS DISTINCT FROM EXCLUDED.note
      RETURNING id::text AS id, vhp_source_hash
    `;
    const linkPairs: Array<{ sourceHash: string; movementId: string }> = [];
    const returnedHashes = new Set<string>();
    const canFallbackPositionalHash = inserted.length === batch.length;
    for (let idx = 0; idx < inserted.length; idx++) {
      const ret = inserted[idx];
      const hash = ret.vhp_source_hash ?? (canFallbackPositionalHash ? batch[idx]?.sourceHash : undefined);
      if (ret?.id && hash) {
        returnedHashes.add(hash);
        linkPairs.push({ sourceHash: hash, movementId: ret.id });
      }
    }
    const unlinkedHashes = batch
      .map((row) => row.sourceHash)
      .filter((hash) => !returnedHashes.has(hash) && !params.alreadyLinkedHashes?.has(hash));
    if (unlinkedHashes.length > 0) {
      const existingMovs = await tx.$queryRaw<{ id: string; vhp_source_hash: string | null }[]>`
        SELECT id::text AS id, vhp_source_hash
        FROM public.sheet_hk_movements
        WHERE property_id = ${params.propertyId}::uuid
          AND store = ${params.store}
          AND vhp_source_hash = ANY(${unlinkedHashes}::text[])
      `;
      for (const m of existingMovs) {
        if (m.id && m.vhp_source_hash) {
          linkPairs.push({ sourceHash: m.vhp_source_hash, movementId: m.id });
        }
      }
    }
    if (linkPairs.length > 0) {
      const linkVals = linkPairs.map((p) => Prisma.sql`(${p.sourceHash}::text, ${p.movementId}::uuid)`);
      if (params.dateFrom && params.dateTo) {
        await tx.$executeRaw`
          UPDATE public.vhp_pos_daily_consumption AS c
          SET posted_movement_id = v.mov_id,
              posted_status = 'posted',
              updated_at = now()
          FROM (VALUES ${Prisma.join(linkVals)}) AS v(source_hash, mov_id)
          WHERE c.property_id = ${params.propertyId}::uuid
            AND c.target_store = ${params.store}
            AND c.period_month = ${params.periodMonth}::date
            AND c.sale_date >= ${params.dateFrom}::date
            AND c.sale_date <= ${params.dateTo}::date
            AND c.source_hash = v.source_hash
            AND (c.posted_movement_id IS DISTINCT FROM v.mov_id OR c.posted_status IS DISTINCT FROM 'posted')
        `;
      } else {
        await tx.$executeRaw`
          UPDATE public.vhp_pos_daily_consumption AS c
          SET posted_movement_id = v.mov_id,
              posted_status = 'posted',
              updated_at = now()
          FROM (VALUES ${Prisma.join(linkVals)}) AS v(source_hash, mov_id)
          WHERE c.property_id = ${params.propertyId}::uuid
            AND c.target_store = ${params.store}
            AND c.period_month = ${params.periodMonth}::date
            AND c.source_hash = v.source_hash
            AND (c.posted_movement_id IS DISTINCT FROM v.mov_id OR c.posted_status IS DISTINCT FROM 'posted')
        `;
      }
      postedCount += linkPairs.length;
    }
  }

  return { postedCount, itemsInsertedCount };
}

/**
 * Memuat daftar `(period_month|item_code)` yang saat ini ditandai `obsolete_recipe_ingredient`
 * di `vhp_inventory_audit_alerts` (fail-open ke Set kosong bila migrasi 0117 belum terpasang).
 * Untuk bulan kalender baru yang belum pernah diaudit oleh `inventory-audit` (mis. hari ke-1 awal bulan),
 * daftar kode bahan lama dari bulan teraudit terakhir sebelumnya otomatis diteruskan sementara
 * agar tidak sempat menyisipkan baris hantu 0-stok sebelum audit malam pertama bulan tersebut berjalan.
 */
export async function loadObsoleteRecipeIngredientKeysTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  periodMonths: readonly string[],
): Promise<Set<string>> {
  const uniqueMonths = [...new Set(periodMonths.filter((m) => /^\d{4}-\d{2}-01$/.test(m)))];
  if (uniqueMonths.length === 0) return new Set();

  const tblCheck = await tx.$queryRaw<{ has_alerts: string | null; has_sync?: string | null }[]>`
    SELECT to_regclass('public.vhp_inventory_audit_alerts')::text AS has_alerts,
           to_regclass('public.vhp_cloud_sync_state')::text AS has_sync
  `;
  if (!tblCheck[0]?.has_alerts) return new Set();

  const rows = tblCheck[0]?.has_sync
    ? await tx.$queryRaw<{ period_month: string; item_code: string | null }[]>`
        WITH req_months AS (
          SELECT unnest(${uniqueMonths}::date[]) AS pm
        ),
        audited_months AS (
          SELECT DISTINCT period_month AS pm
          FROM public.vhp_inventory_audit_alerts
          WHERE property_id = ${propertyId}::uuid
            AND period_month = ANY(${uniqueMonths}::date[])
          UNION
          SELECT r.pm AS pm
          FROM public.vhp_cloud_sync_state s
          INNER JOIN req_months r ON r.pm <= (s.summary ->> 'period_month')::date
          WHERE s.property_id = ${propertyId}::uuid
            AND s.stream = 'inventory-audit'
            AND s.status = 'ok'
            AND s.summary ->> 'period_month' ~ '^\d{4}-\d{2}-01$'
        ),
        resolved AS (
          SELECT r.pm AS target_month,
                 CASE
                   WHEN am.pm IS NOT NULL THEN r.pm
                   ELSE (
                     SELECT max(prev.period_month)
                     FROM public.vhp_inventory_audit_alerts prev
                     WHERE prev.property_id = ${propertyId}::uuid
                       AND prev.period_month < r.pm
                       AND prev.category = 'obsolete_recipe_ingredient'
                   )
                 END AS source_month
          FROM req_months r
          LEFT JOIN audited_months am ON am.pm = r.pm
        )
        SELECT res.target_month::text AS period_month, a.item_code
        FROM resolved res
        INNER JOIN public.vhp_inventory_audit_alerts a
          ON a.property_id = ${propertyId}::uuid
         AND a.period_month = res.source_month
         AND a.category = 'obsolete_recipe_ingredient'
         AND a.item_code IS NOT NULL
      `
    : await tx.$queryRaw<{ period_month: string; item_code: string | null }[]>`
        WITH req_months AS (
          SELECT unnest(${uniqueMonths}::date[]) AS pm
        ),
        audited_months AS (
          SELECT DISTINCT period_month AS pm
          FROM public.vhp_inventory_audit_alerts
          WHERE property_id = ${propertyId}::uuid
            AND period_month = ANY(${uniqueMonths}::date[])
        ),
        resolved AS (
          SELECT r.pm AS target_month,
                 CASE
                   WHEN am.pm IS NOT NULL THEN r.pm
                   ELSE (
                     SELECT max(prev.period_month)
                     FROM public.vhp_inventory_audit_alerts prev
                     WHERE prev.property_id = ${propertyId}::uuid
                       AND prev.period_month < r.pm
                       AND prev.category = 'obsolete_recipe_ingredient'
                   )
                 END AS source_month
          FROM req_months r
          LEFT JOIN audited_months am ON am.pm = r.pm
        )
        SELECT res.target_month::text AS period_month, a.item_code
        FROM resolved res
        INNER JOIN public.vhp_inventory_audit_alerts a
          ON a.property_id = ${propertyId}::uuid
         AND a.period_month = res.source_month
         AND a.category = 'obsolete_recipe_ingredient'
         AND a.item_code IS NOT NULL
      `;

  const out = new Set<string>();
  for (const r of rows) {
    const code = normalizeVhpArticleCode(r.item_code);
    if (!code) continue;
    out.add(`${r.period_month.slice(0, 10)}|${code}`);
  }
  return out;
}

/** Memeriksa apakah 6 tabel katalog & audit POS/COGS (migrasi 0114) sudah tersedia di database. */
export async function checkPosAuditSchemaReady(tx: Prisma.TransactionClient): Promise<boolean> {
  const check = await tx.$queryRaw<
    {
      has_audit: string | null;
      has_cons: string | null;
      has_art: string | null;
      has_rez: string | null;
      has_lin: string | null;
      has_master: string | null;
    }[]
  >`
    SELECT to_regclass('public.vhp_pos_daily_sales_audit')::text AS has_audit,
           to_regclass('public.vhp_pos_daily_consumption')::text AS has_cons,
           to_regclass('public.vhp_pos_articles')::text AS has_art,
           to_regclass('public.vhp_recipes')::text AS has_rez,
           to_regclass('public.vhp_recipe_lines')::text AS has_lin,
           to_regclass('public.vhp_master_items')::text AS has_master
  `;
  const c = check[0];
  return Boolean(c?.has_audit && c?.has_cons && c?.has_art && c?.has_rez && c?.has_lin && c?.has_master);
}

/**
 * Membuka bulan stok `periodMonth` (`<= currentMonthWib`) secara proaktif via `public._ensure_web_stock_month_internal`
 * untuk seluruh gudang Daily Inventory yang sudah memiliki bulan sebelumnya (`period_month < periodMonth`)
 * tetapi belum memiliki baris pada `periodMonth`. Menjamin Night Audit pergantian bulan/tahun (mis. 1 Jan 03:07 WIB)
 * tidak pernah melewatkan carry-over stok, definisi WIP, atau potongan `out_vhp`.
 */
export async function ensureProactiveWebStockMonthsTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  periodMonth: string,
  options: {
    todayIso?: string;
    actorLabel: string;
    reasonPrefix: string;
    targetStores?: readonly WebStockStore[];
    locksAlreadyHeld?: boolean;
    activeVhpInventoryPeriodMonth?: string | null;
  },
): Promise<WebStockStore[]> {
  if (!/^\d{4}-\d{2}-01$/.test(periodMonth)) return [];
  const today = options.todayIso ?? todayISO();
  const currentMonthWib = `${today.slice(0, 7)}-01`;
  const activeVhpMonth = options.activeVhpInventoryPeriodMonth ?? null;
  if (periodMonth > currentMonthWib || !isVhpAutoSyncPeriodOpen(periodMonth, today, undefined, activeVhpMonth)) {
    return [];
  }

  const fnCheck = await tx.$queryRaw<{ has_fn: string | null }[]>`
    SELECT to_regprocedure('public._ensure_web_stock_month_internal(uuid,text,date,text,text)')::text AS has_fn
  `;
  if (!fnCheck[0]?.has_fn) return [];

  const missingRows = await tx.$queryRaw<{ store: string }[]>`
    SELECT DISTINCT prev.store
    FROM public.sheet_hk_months prev
    WHERE prev.property_id = ${propertyId}::uuid
      AND prev.period_month < ${periodMonth}::date
      AND NOT EXISTS (
        SELECT 1
        FROM public.sheet_hk_months cur
        WHERE cur.property_id = prev.property_id
          AND cur.store = prev.store
          AND cur.period_month = ${periodMonth}::date
      )
    ORDER BY prev.store ASC
  `;
  const allowedTargets = options.targetStores ? new Set(options.targetStores) : null;
  const storesToOpen = missingRows
    .map((r) => r.store)
    .filter((s): s is WebStockStore => isWebStockStore(s) && (!allowedTargets || allowedTargets.has(s)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (storesToOpen.length === 0) return [];

  if (!options.locksAlreadyHeld) {
    // Ambil seluruh kunci sheet_sync:* secara alfabetis penuh agar bebas deadlock dengan penulis stok lain dalam transaksi sama.
    const allStoresSorted = [...WEB_STOCK_STORES].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    await tx.$executeRaw`
      WITH ordered AS MATERIALIZED (
        SELECT s
        FROM unnest(${allStoresSorted}::text[]) WITH ORDINALITY AS t(s, ord)
        ORDER BY ord ASC
      )
      SELECT pg_advisory_xact_lock(hashtext('sheet_sync:' || s || ':' || ${propertyId}))
      FROM ordered
    `;
  }

  const opened: WebStockStore[] = [];
  for (const store of storesToOpen) {
    await tx.$executeRaw`
      SELECT public._ensure_web_stock_month_internal(
        ${propertyId}::uuid,
        ${store},
        ${periodMonth}::date,
        ${`${options.reasonPrefix} (${store})`},
        ${options.actorLabel}
      )
    `;
    opened.push(store);
  }
  return opened;
}

/** Memuat katalog Artikel POS, Master Barang, Header/Baris Resep, & parameter harga `htparam 1024` dari database. */
export async function loadVhpRecipeCatalogsTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  options?: {
    costBasisParam1024Override?: number | null;
    targetPeriodMonths?: readonly string[];
  },
): Promise<VhpRecipeCatalogs | null> {
  const artRows = await tx.$queryRaw<
    {
      dept_no: number;
      dept_name: string | null;
      art_no: number;
      item_name: string;
      subgroup_no: number;
      subgroup_name: string | null;
      main_group_no: number;
      unit_price: string;
      art_type: number;
      recipe_no: number;
      stock_art_no: number;
      vhp_store_no: string | null;
      is_open_item: boolean;
      is_active: boolean;
    }[]
  >`
    SELECT dept_no::int, dept_name, art_no::int, item_name, subgroup_no::int, subgroup_name,
           main_group_no::int, unit_price::text, art_type::int, recipe_no::int, stock_art_no::int,
           vhp_store_no, is_open_item, is_active
    FROM public.vhp_pos_articles
    WHERE property_id = ${propertyId}::uuid
  `;
  if (artRows.length === 0) return null;

  const [masterRows, recipeRows, lineRows, costBasisRows] = await Promise.all([
    tx.$queryRaw<
      {
        item_code: string;
        item_name: string;
        main_group_no: number;
        subgroup_no: number;
        unit: string | null;
        content: string;
        vk_preis: string;
        ek_aktuell: string;
      }[]
    >`
      SELECT item_code, item_name, main_group_no::int, subgroup_no::int, unit,
             content::text, vk_preis::text, ek_aktuell::text
      FROM public.vhp_master_items
      WHERE property_id = ${propertyId}::uuid
    `,
    tx.$queryRaw<
      {
        recipe_no: number;
        recipe_name: string;
        category_no: number;
        portion: number;
        raw_portion: number;
        batch_cost_vhp: string;
        unit_cost_vhp: string;
      }[]
    >`
      SELECT recipe_no::int, recipe_name, category_no::int, portion::int, raw_portion::int,
             batch_cost_vhp::text, unit_cost_vhp::text
      FROM public.vhp_recipes
      WHERE property_id = ${propertyId}::uuid
    `,
    tx.$queryRaw<
      {
        recipe_no: number;
        component_code: string;
        qty: string;
        is_subrecipe: boolean;
        lost_pct: string;
      }[]
    >`
      SELECT recipe_no::int, component_code, qty::text, is_subrecipe, lost_pct::text
      FROM public.vhp_recipe_lines
      WHERE property_id = ${propertyId}::uuid
      ORDER BY recipe_no ASC, line_no ASC
    `,
    tx.$queryRaw<{ param_1024: string | null }[]>`
      SELECT summary ->> 'cost_basis_param_1024' AS param_1024
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid
        AND stream IN ('inventory-master', 'pos-recipes')
        AND summary ->> 'cost_basis_param_1024' IS NOT NULL
      ORDER BY updated_at DESC
      LIMIT 1
    `,
  ]);

  const masterItemsByCode = new Map<string, VhpMasterItemEntry>();
  for (const r of masterRows) {
    masterItemsByCode.set(r.item_code, {
      itemCode: r.item_code,
      itemName: r.item_name,
      mainGroupNo: r.main_group_no,
      subgroupNo: r.subgroup_no,
      unit: r.unit,
      content: Number(r.content) > 0 ? Number(r.content) : 1,
      vkPreis: Number(r.vk_preis) || 0,
      ekAktuell: Number(r.ek_aktuell) || 0,
    });
  }

  const posArticlesByKey = new Map<string, VhpPosArticleEntry>();
  const deptNameByNo = new Map<number, string>();
  for (const a of artRows) {
    if (a.dept_name && !deptNameByNo.has(a.dept_no)) {
      deptNameByNo.set(a.dept_no, a.dept_name);
    }
    posArticlesByKey.set(posArticleKey(a.dept_no, a.art_no), {
      deptNo: a.dept_no,
      deptName: a.dept_name,
      artNo: a.art_no,
      itemName: a.item_name,
      subgroupNo: a.subgroup_no,
      subgroupName: a.subgroup_name,
      mainGroupNo: a.main_group_no,
      unitPrice: Number(a.unit_price) || 0,
      artType: a.art_type,
      recipeNo: a.recipe_no,
      stockArtNo: a.stock_art_no,
      vhpStoreNo: a.vhp_store_no,
      isOpenItem: a.is_open_item,
      isActive: a.is_active,
    });
  }

  const recipesByNo = new Map<number, VhpRecipeEntry>();
  for (const r of recipeRows) {
    recipesByNo.set(r.recipe_no, {
      recipeNo: r.recipe_no,
      recipeName: r.recipe_name,
      categoryNo: r.category_no,
      portion: r.portion,
      rawPortion: r.raw_portion,
      batchCostVhp: Number(r.batch_cost_vhp) || 0,
      unitCostVhp: Number(r.unit_cost_vhp) || 0,
    });
  }

  const recipeLinesByNo = new Map<number, VhpRecipeLineEntry[]>();
  for (const l of lineRows) {
    let arr = recipeLinesByNo.get(l.recipe_no);
    if (!arr) {
      arr = [];
      recipeLinesByNo.set(l.recipe_no, arr);
    }
    arr.push({
      recipeNo: l.recipe_no,
      componentCode: l.component_code,
      qty: Number(l.qty) || 0,
      isSubrecipe: l.is_subrecipe,
      lostPct: Number(l.lost_pct) || 0,
    });
  }

  const resolvedParam1024 =
    options?.costBasisParam1024Override !== undefined && options.costBasisParam1024Override !== null
      ? options.costBasisParam1024Override
      : Number(costBasisRows[0]?.param_1024 ?? 0);

  let trackedWipByStoreMonth: Map<string, Set<number>> | undefined;
  try {
    const wipColCheck = await tx.$queryRaw<{ has_wip_col: number }[]>`
      SELECT count(*)::int AS has_wip_col
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'sheet_hk_items'
        AND column_name IN ('item_section', 'wip_recipe_no')
    `;
    if ((wipColCheck[0]?.has_wip_col ?? 0) >= 2) {
      const wipRows = await tx.$queryRaw<{ store: string; period_month: string; wip_recipe_no: number }[]>`
        SELECT DISTINCT store, period_month::text AS period_month, wip_recipe_no::int AS wip_recipe_no
        FROM public.sheet_hk_items
        WHERE property_id = ${propertyId}::uuid
          AND item_section = 'semi_finished'
          AND wip_recipe_no IS NOT NULL
      `;
      if (wipRows.length > 0) {
        trackedWipByStoreMonth = new Map();
        const wipMonthsByStore = new Map<string, string[]>();
        for (const w of wipRows) {
          const pm = w.period_month.slice(0, 10);
          const key = `${w.store}|${pm}`;
          let set = trackedWipByStoreMonth.get(key);
          if (!set) {
            set = new Set();
            trackedWipByStoreMonth.set(key, set);
            const months = wipMonthsByStore.get(w.store) ?? [];
            months.push(pm);
            wipMonthsByStore.set(w.store, months);
          }
          set.add(w.wip_recipe_no);
        }

        // Bila bulan target masih belum punya baris sheet_hk_items sama sekali (mis. awal tahun sebelum buka bulan),
        // jatuhkan pembacaan wip_recipe_no ke max(period_month) < target_month agar resep WIP-* tidak meledak jadi bahan mentah.
        const targetMonths = [
          ...new Set(
            (options?.targetPeriodMonths && options.targetPeriodMonths.length > 0
              ? options.targetPeriodMonths
              : [`${todayISO().slice(0, 7)}-01`]
            ).filter((m) => /^\d{4}-\d{2}-01$/.test(m)),
          ),
        ];
        if (targetMonths.length > 0) {
          const existingStoreMonths = await tx.$queryRaw<{ store: string; period_month: string }[]>`
            SELECT DISTINCT store, period_month::text AS period_month
            FROM public.sheet_hk_items
            WHERE property_id = ${propertyId}::uuid
              AND period_month = ANY(${targetMonths}::date[])
          `;
          const populatedSet = new Set(
            existingStoreMonths.map((r) => `${r.store}|${r.period_month.slice(0, 10)}`),
          );
          for (const [store, knownMonths] of wipMonthsByStore.entries()) {
            const sortedMonths = [...knownMonths].sort();
            for (const tm of targetMonths) {
              const targetKey = `${store}|${tm}`;
              if (trackedWipByStoreMonth.has(targetKey) || populatedSet.has(targetKey)) continue;
              let latestPrior: string | null = null;
              for (const pm of sortedMonths) {
                if (pm < tm) latestPrior = pm;
              }
              if (latestPrior) {
                const priorSet = trackedWipByStoreMonth.get(`${store}|${latestPrior}`);
                if (priorSet && priorSet.size > 0) {
                  trackedWipByStoreMonth.set(targetKey, new Set(priorSet));
                }
              }
            }
          }
        }
      }
    }
  } catch {
    // Fail-open jika lingkungan uji/mock belum memiliki kolom WIP migrasi 0126.
  }

  return {
    masterItemsByCode,
    posArticlesByKey,
    recipesByNo,
    recipeLinesByNo,
    deptNameByNo,
    costBasis: resolveCostBasisFromParam1024(resolvedParam1024),
    trackedWipByStoreMonth,
  };
}

/**
 * Menyimpan hasil audit penjualan POS & ledakan resep bahan baku (`vhp_pos_daily_sales_audit`
 * dan `vhp_pos_daily_consumption`) secara atomik di dalam transaksi yang aktif.
 * - Mode Pratinjau (`autoPostOut = false`): menyimpan sebagai `posted_status = 'preview'` tanpa menyentuh `sheet_hk_movements`.
 * - Mode Aktif (`autoPostOut = true`): memposting/membersihkan `out_vhp` pada bulan `web` yang masih terbuka
 *   (tidak melewati masa tenggang 3 hari dan bukan arsip sheet) dengan advisory lock + `recalc_web_stock_month`,
 *   menahan bahan berkode lama (`obsolete_recipe_ingredient`) agar tetap di `preview` tanpa mencemari `sheet_hk_items`,
 *   serta tidak pernah mengubah harga barang (`sheet_hk_items.average_price`) yang sudah ada.
 */
export async function persistPosAuditAndConsumptionTx(
  tx: Prisma.TransactionClient,
  params: {
    propertyId: string;
    dateFrom: string;
    dateTo: string;
    built: Pick<PosOutBuildResult, "auditRows" | "consumptionRows">;
    autoPostOut: boolean;
    todayIso?: string;
    actorLabel: string;
    auditTitlePrefix?: string;
    openingHintMap?: ReadonlyMap<string, number>;
    activeVhpInventoryPeriodMonth?: string | null;
  },
): Promise<{
  auditCount: number;
  consumptionCount: number;
  outPostedCount: number;
  outDeletedCount: number;
  skippedObsoleteCount: number;
}> {
  const { propertyId, dateFrom, dateTo, built, autoPostOut, actorLabel } = params;
  const today = params.todayIso ?? todayISO();
  const activeVhpMonth = params.activeVhpInventoryPeriodMonth ?? null;
  const auditTitlePrefix = params.auditTitlePrefix ?? "OUT Resep POS VHP";

  // Serialisasi penulisan audit POS per properti agar Hitung Ulang & ingest tidak saling menabrak (PG 23505 / deadlock).
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext(${`vhp_pos_audit:${propertyId}`}))
  `;

  const incomingAuditKeys = built.auditRows.map((a) => `${a.saleDate}|${a.deptNo}|${a.artNo}`);
  if (incomingAuditKeys.length === 0) {
    await tx.$executeRaw`
      DELETE FROM public.vhp_pos_daily_sales_audit
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${dateFrom}::date
        AND sale_date <= ${dateTo}::date
    `;
  } else {
    await tx.$executeRaw`
      DELETE FROM public.vhp_pos_daily_sales_audit
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${dateFrom}::date
        AND sale_date <= ${dateTo}::date
        AND NOT ((sale_date::text || '|' || dept_no::text || '|' || art_no::text) = ANY(${incomingAuditKeys}::text[]))
    `;
  }
  for (let i = 0; i < built.auditRows.length; i += INSERT_CHUNK) {
    const batch = built.auditRows.slice(i, i + INSERT_CHUNK);
    const vals = batch.map(
      (a) =>
        Prisma.sql`(
          ${propertyId}::uuid,
          ${a.saleDate}::date,
          ${a.deptNo}::int,
          ${a.outletName},
          ${a.artNo}::int,
          ${a.itemName},
          ${a.subgroupNo}::int,
          ${a.subgroupName},
          ${a.qtySold}::numeric,
          ${a.qtyCancelled}::numeric,
          ${a.salesAmount}::numeric,
          ${a.isComplimentaryOrZero},
          ${a.isPackageHeader},
          ${a.isOpenItem},
          ${a.recipeNoSnapshot}::int,
          ${a.unitCostSnapshot}::numeric,
          ${a.totalCogs}::numeric,
          ${a.costStatus},
          ${a.targetStore}
        )`,
    );
    await tx.$executeRaw`
      INSERT INTO public.vhp_pos_daily_sales_audit (
        property_id, sale_date, dept_no, outlet_name, art_no, item_name, subgroup_no, subgroup_name,
        qty_sold, qty_cancelled, sales_amount, is_complimentary_or_zero, is_package_header, is_open_item,
        recipe_no_snapshot, unit_cost_snapshot, total_cogs, cost_status, target_store
      )
      VALUES ${Prisma.join(vals)}
      ON CONFLICT (property_id, sale_date, dept_no, art_no) DO UPDATE
      SET outlet_name = EXCLUDED.outlet_name,
          item_name = EXCLUDED.item_name,
          subgroup_no = EXCLUDED.subgroup_no,
          subgroup_name = EXCLUDED.subgroup_name,
          qty_sold = EXCLUDED.qty_sold,
          qty_cancelled = EXCLUDED.qty_cancelled,
          sales_amount = EXCLUDED.sales_amount,
          is_complimentary_or_zero = EXCLUDED.is_complimentary_or_zero,
          is_package_header = EXCLUDED.is_package_header,
          is_open_item = EXCLUDED.is_open_item,
          recipe_no_snapshot = EXCLUDED.recipe_no_snapshot,
          unit_cost_snapshot = EXCLUDED.unit_cost_snapshot,
          total_cogs = EXCLUDED.total_cogs,
          cost_status = EXCLUDED.cost_status,
          target_store = EXCLUDED.target_store,
          updated_at = now()
      WHERE public.vhp_pos_daily_sales_audit.outlet_name IS DISTINCT FROM EXCLUDED.outlet_name
         OR public.vhp_pos_daily_sales_audit.item_name IS DISTINCT FROM EXCLUDED.item_name
         OR public.vhp_pos_daily_sales_audit.subgroup_no IS DISTINCT FROM EXCLUDED.subgroup_no
         OR public.vhp_pos_daily_sales_audit.subgroup_name IS DISTINCT FROM EXCLUDED.subgroup_name
         OR public.vhp_pos_daily_sales_audit.qty_sold IS DISTINCT FROM EXCLUDED.qty_sold
         OR public.vhp_pos_daily_sales_audit.qty_cancelled IS DISTINCT FROM EXCLUDED.qty_cancelled
         OR public.vhp_pos_daily_sales_audit.sales_amount IS DISTINCT FROM EXCLUDED.sales_amount
         OR public.vhp_pos_daily_sales_audit.is_complimentary_or_zero IS DISTINCT FROM EXCLUDED.is_complimentary_or_zero
         OR public.vhp_pos_daily_sales_audit.is_package_header IS DISTINCT FROM EXCLUDED.is_package_header
         OR public.vhp_pos_daily_sales_audit.is_open_item IS DISTINCT FROM EXCLUDED.is_open_item
         OR public.vhp_pos_daily_sales_audit.recipe_no_snapshot IS DISTINCT FROM EXCLUDED.recipe_no_snapshot
         OR public.vhp_pos_daily_sales_audit.unit_cost_snapshot IS DISTINCT FROM EXCLUDED.unit_cost_snapshot
         OR public.vhp_pos_daily_sales_audit.total_cogs IS DISTINCT FROM EXCLUDED.total_cogs
         OR public.vhp_pos_daily_sales_audit.cost_status IS DISTINCT FROM EXCLUDED.cost_status
         OR public.vhp_pos_daily_sales_audit.target_store IS DISTINCT FROM EXCLUDED.target_store
    `;
  }

  // Pertahankan tautan posted_movement_id sebelum mengganti rekap konsumsi.
  const existingPosted = await tx.$queryRaw<
    {
      source_hash: string;
      posted_movement_id: string;
      posted_status: string;
      target_store: string;
      period_month: string;
      item_code?: string | null;
    }[]
  >`
    SELECT source_hash,
           posted_movement_id::text AS posted_movement_id,
           posted_status,
           target_store,
           period_month::text AS period_month,
           item_code
    FROM public.vhp_pos_daily_consumption
    WHERE property_id = ${propertyId}::uuid
      AND sale_date >= ${dateFrom}::date
      AND sale_date <= ${dateTo}::date
      AND posted_movement_id IS NOT NULL
  `;
  const existingPostedByHash = new Map(existingPosted.map((r) => [r.source_hash, r]));

  // Muat daftar bahan kode lama (stok 0 di seluruh VHP) agar tidak ikut dipotong atau menyisipkan baris hantu di sheet_hk_items.
  const obsoleteKeys = autoPostOut
    ? await loadObsoleteRecipeIngredientKeysTx(
        tx,
        propertyId,
        built.consumptionRows.map((r) => r.periodMonth),
      )
    : new Set<string>();
  const isObsoleteRow = (row: (typeof built.consumptionRows)[number]): boolean =>
    obsoleteKeys.has(`${row.periodMonth}|${normalizeVhpArticleCode(row.itemCode)}`);

  const activeHashes = new Set(
    built.consumptionRows
      .filter((r) => r.qtyConsumed > 0 && !(autoPostOut && isObsoleteRow(r)))
      .map((r) => r.sourceHash),
  );

  const incomingConsHashes = built.consumptionRows.map((r) => r.sourceHash);
  if (incomingConsHashes.length === 0) {
    await tx.$executeRaw`
      DELETE FROM public.vhp_pos_daily_consumption
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${dateFrom}::date
        AND sale_date <= ${dateTo}::date
    `;
  } else {
    await tx.$executeRaw`
      DELETE FROM public.vhp_pos_daily_consumption
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${dateFrom}::date
        AND sale_date <= ${dateTo}::date
        AND NOT (source_hash = ANY(${incomingConsHashes}::text[]))
    `;
  }

  // Siapkan daftar stale & grup aktif untuk autoPostOut, lalu ambil advisory lock per gudang
  // secara alfabetis seragam di awal agar tidak pernah terjadi deadlock urutan kunci antar-transaksi.
  const staleByStoreMonth = new Map<
    string,
    { store: string; periodMonth: string; items: typeof existingPosted }
  >();
  const activeGrouped = new Map<
    string,
    { store: WebStockStore; periodMonth: string; rows: typeof built.consumptionRows }
  >();
  let skippedObsoleteCount = 0;
  if (autoPostOut) {
    for (const prev of existingPosted) {
      if (!activeHashes.has(prev.source_hash)) {
        const pm = prev.period_month.slice(0, 10);
        if (!isVhpAutoSyncPeriodOpen(pm, today, undefined, activeVhpMonth)) continue;
        const key = `${prev.target_store}|${pm}`;
        let bucket = staleByStoreMonth.get(key);
        if (!bucket) {
          bucket = { store: prev.target_store, periodMonth: pm, items: [] };
          staleByStoreMonth.set(key, bucket);
        }
        bucket.items.push(prev);
      }
    }
    for (const row of built.consumptionRows) {
      if (row.qtyConsumed <= 0) continue;
      if (isObsoleteRow(row)) {
        skippedObsoleteCount += 1;
        continue;
      }
      const key = `${row.targetStore}|${row.periodMonth}`;
      let g = activeGrouped.get(key);
      if (!g) {
        g = { store: row.targetStore, periodMonth: row.periodMonth, rows: [] };
        activeGrouped.set(key, g);
      }
      g.rows.push(row);
    }
    const lockStores = new Set<string>();
    for (const b of staleByStoreMonth.values()) lockStores.add(b.store);
    for (const g of activeGrouped.values()) {
      if (isVhpAutoSyncPeriodOpen(g.periodMonth, today, undefined, activeVhpMonth)) {
        lockStores.add(g.store);
      }
    }
    for (const store of [...lockStores].sort((a, b) => a.localeCompare(b))) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${store}:${propertyId}`}))
      `;
    }
  }

  // Cek tabel bantu sekali saja sebelum penghapusan/posting massal.
  const auxTblCheck =
    autoPostOut && (staleByStoreMonth.size > 0 || activeGrouped.size > 0)
      ? await tx.$queryRaw<{ has_deleted_tbl?: string | null; has_transfers_tbl?: string | null }[]>`
          SELECT to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl,
                 to_regclass('public.sheet_stock_transfers')::text AS has_transfers_tbl
        `
      : [];
  const hasDeletedItemsTable = Boolean(auxTblCheck[0]?.has_deleted_tbl);
  const hasTransfersTable = Boolean(auxTblCheck[0]?.has_transfers_tbl);

  // Bersihkan baris out_vhp yatim hanya bila autoPostOut aktif dan bulan masih mode 'web' & belum terkunci.
  const deletedHashes = new Set<string>();
  const deletedCountByStoreMonth = new Map<string, number>();
  let outDeletedCount = 0;
  if (autoPostOut && staleByStoreMonth.size > 0) {
    const orderedStale = [...staleByStoreMonth.values()].sort(
      (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
    );
    for (const bucket of orderedStale) {
      const modeRows = await tx.$queryRaw<{ input_mode: string }[]>`
        SELECT input_mode
        FROM public.sheet_hk_months
        WHERE property_id = ${propertyId}::uuid
          AND store = ${bucket.store}
          AND period_month = ${bucket.periodMonth}::date
      `;
      if (modeRows[0]?.input_mode !== "web") {
        continue;
      }
      const bucketDeleted = await bulkRevokeOutMovementsTx(tx, {
        propertyId,
        store: bucket.store,
        periodMonth: bucket.periodMonth,
        movementIds: bucket.items.map((p) => p.posted_movement_id),
        itemCodes: bucket.items.map((p) => p.item_code ?? "").filter(Boolean),
        hasTransfersTable,
      });
      for (const prev of bucket.items) {
        deletedHashes.add(prev.source_hash);
      }
      outDeletedCount += bucketDeleted;
      if (bucketDeleted > 0) {
        const key = `${bucket.store}|${bucket.periodMonth}`;
        deletedCountByStoreMonth.set(key, (deletedCountByStoreMonth.get(key) ?? 0) + bucketDeleted);
        await tx.$executeRaw`
          SELECT public.recalc_web_stock_month(${propertyId}::uuid, ${bucket.store}, ${bucket.periodMonth}::date)
        `;
        if (!activeGrouped.has(key)) {
          await tx.$executeRaw`
            SELECT public._append_sheet_audit_log(
              ${propertyId}::uuid,
              'stock',
              ${bucket.store},
              ${bucket.periodMonth},
              'vhp_pos_out_sync',
              'month',
              ${bucket.periodMonth},
              NULL,
              ${`${auditTitlePrefix} ${dateFrom} s.d. ${dateTo}`},
              ${`Bersihkan ${bucketDeleted} baris OUT resep POS usang pada Daily Inventory (${bucket.store})`},
              ${`Pembersihan otomatis ${auditTitlePrefix} ${dateFrom} s.d. ${dateTo}`},
              NULL,
              ${JSON.stringify({ posted_rows: 0, deleted_rows: bucketDeleted, period_start: dateFrom, period_end: dateTo })}::jsonb,
              ${actorLabel}
            )
          `;
        }
      }
    }
  }

  // Evaluasi status terbuka/baca-saja per (store, periodMonth) SEBELUM upsert konsumsi agar baris pada
  // bulan baca-saja langsung memakai 'skipped_month_readonly' tanpa ping-pong tulis ('preview' -> 'skipped_month_readonly').
  const orderedGroups =
    autoPostOut && activeGrouped.size > 0
      ? [...activeGrouped.values()].sort(
          (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
        )
      : [];
  const periodOpenByGroupKey = new Map<string, boolean>();
  const readonlyGroupKeys = new Set<string>();
  let hasEnsureWebMonthFn: boolean | null = null;
  for (const group of orderedGroups) {
    const groupKey = `${group.store}|${group.periodMonth}`;
    const monthRows = await tx.$queryRaw<{ input_mode: string }[]>`
      SELECT input_mode
      FROM public.sheet_hk_months
      WHERE property_id = ${propertyId}::uuid
        AND store = ${group.store}
        AND period_month = ${group.periodMonth}::date
    `;
    let mode = monthRows[0]?.input_mode ?? null;
    if (mode === null && isVhpAutoSyncPeriodOpen(group.periodMonth, today, undefined, activeVhpMonth)) {
      if (hasEnsureWebMonthFn === null) {
        const fnCheck = await tx.$queryRaw<{ has_fn: string | null }[]>`
          SELECT to_regprocedure('public._ensure_web_stock_month_internal(uuid,text,date,text,text)')::text AS has_fn
        `;
        hasEnsureWebMonthFn = Boolean(fnCheck[0]?.has_fn);
      }
      if (hasEnsureWebMonthFn) {
        const ensuredRows = await tx.$queryRaw<{ ensured?: { input_mode?: string } | null }[]>`
          SELECT public._ensure_web_stock_month_internal(
            ${propertyId}::uuid,
            ${group.store},
            ${group.periodMonth}::date,
            ${`Pembukaan otomatis bulan stok saat sinkron OUT Resep POS VHP (${group.store})`},
            ${actorLabel}
          ) AS ensured
        `;
        mode = ensuredRows[0]?.ensured?.input_mode ?? "web";
      }
    }
    const periodOpen = mode === "web" && isVhpAutoSyncPeriodOpen(group.periodMonth, today, undefined, activeVhpMonth);
    periodOpenByGroupKey.set(groupKey, periodOpen);
    if (!periodOpen) {
      readonlyGroupKeys.add(groupKey);
    }
  }

  const alreadyLinkedHashes = new Set<string>();
  for (let i = 0; i < built.consumptionRows.length; i += INSERT_CHUNK) {
    const batch = built.consumptionRows.slice(i, i + INSERT_CHUNK);
    const vals = batch.map((row) => {
      const prev = existingPostedByHash.get(row.sourceHash);
      // Pertahankan tautan posted_movement_id bila movement lama tidak dihapus (mis. bulan terkunci/sheet atau masih aktif)
      // agar relasi ke sheet_hk_movements tidak pernah terputus diam-diam.
      const canReusePrev = Boolean(prev && row.qtyConsumed > 0 && !deletedHashes.has(row.sourceHash));
      if (canReusePrev && prev!.posted_status === "posted") {
        alreadyLinkedHashes.add(row.sourceHash);
      }
      const isReadonlyActiveRow =
        !canReusePrev &&
        autoPostOut &&
        row.qtyConsumed > 0 &&
        !isObsoleteRow(row) &&
        readonlyGroupKeys.has(`${row.targetStore}|${row.periodMonth}`);
      const initialStatus = canReusePrev
        ? prev!.posted_status
        : isReadonlyActiveRow
          ? "skipped_month_readonly"
          : "preview";
      return Prisma.sql`(
        ${propertyId}::uuid,
        ${row.saleDate}::date,
        ${row.periodMonth}::date,
        ${row.deptNo}::int,
        ${row.outletName},
        ${row.targetStore},
        ${row.itemCode},
        ${row.itemName},
        ${row.unit},
        ${row.contentSnapshot}::numeric,
        ${row.qtyConsumed}::numeric,
        ${row.unitCostSnapshot}::numeric,
        ${row.totalCogs}::numeric,
        ${JSON.stringify(row.menuBreakdown)}::jsonb,
        ${canReusePrev ? prev!.posted_movement_id : null}::uuid,
        ${initialStatus},
        ${row.sourceHash}
      )`;
    });
    await tx.$executeRaw`
      INSERT INTO public.vhp_pos_daily_consumption (
        property_id, sale_date, period_month, dept_no, outlet_name, target_store,
        item_code, item_name, unit, content_snapshot, qty_consumed, unit_cost_snapshot, total_cogs,
        menu_breakdown, posted_movement_id, posted_status, source_hash
      )
      VALUES ${Prisma.join(vals)}
      ON CONFLICT (property_id, sale_date, dept_no, target_store, item_code) DO UPDATE
      SET period_month = EXCLUDED.period_month,
          outlet_name = EXCLUDED.outlet_name,
          item_name = EXCLUDED.item_name,
          unit = EXCLUDED.unit,
          content_snapshot = EXCLUDED.content_snapshot,
          qty_consumed = EXCLUDED.qty_consumed,
          unit_cost_snapshot = EXCLUDED.unit_cost_snapshot,
          total_cogs = EXCLUDED.total_cogs,
          menu_breakdown = EXCLUDED.menu_breakdown,
          posted_movement_id = EXCLUDED.posted_movement_id,
          posted_status = EXCLUDED.posted_status,
          source_hash = EXCLUDED.source_hash,
          updated_at = now()
      WHERE public.vhp_pos_daily_consumption.period_month IS DISTINCT FROM EXCLUDED.period_month
         OR public.vhp_pos_daily_consumption.outlet_name IS DISTINCT FROM EXCLUDED.outlet_name
         OR public.vhp_pos_daily_consumption.item_name IS DISTINCT FROM EXCLUDED.item_name
         OR public.vhp_pos_daily_consumption.unit IS DISTINCT FROM EXCLUDED.unit
         OR public.vhp_pos_daily_consumption.content_snapshot IS DISTINCT FROM EXCLUDED.content_snapshot
         OR public.vhp_pos_daily_consumption.qty_consumed IS DISTINCT FROM EXCLUDED.qty_consumed
         OR public.vhp_pos_daily_consumption.unit_cost_snapshot IS DISTINCT FROM EXCLUDED.unit_cost_snapshot
         OR public.vhp_pos_daily_consumption.total_cogs IS DISTINCT FROM EXCLUDED.total_cogs
         OR public.vhp_pos_daily_consumption.menu_breakdown IS DISTINCT FROM EXCLUDED.menu_breakdown
         OR public.vhp_pos_daily_consumption.posted_movement_id IS DISTINCT FROM EXCLUDED.posted_movement_id
         OR public.vhp_pos_daily_consumption.posted_status IS DISTINCT FROM EXCLUDED.posted_status
         OR public.vhp_pos_daily_consumption.source_hash IS DISTINCT FROM EXCLUDED.source_hash
    `;
  }

  let outPostedCount = 0;
  if (orderedGroups.length > 0) {
    for (const group of orderedGroups) {
      const groupKey = `${group.store}|${group.periodMonth}`;
      const periodOpen = periodOpenByGroupKey.get(groupKey) === true;
      if (!periodOpen) {
        await tx.$executeRaw`
          UPDATE public.vhp_pos_daily_consumption
          SET posted_status = 'skipped_month_readonly', updated_at = now()
          WHERE property_id = ${propertyId}::uuid
            AND target_store = ${group.store}
            AND period_month = ${group.periodMonth}::date
            AND sale_date >= ${dateFrom}::date
            AND sale_date <= ${dateTo}::date
            AND qty_consumed > 0
            AND posted_movement_id IS NULL
            AND posted_status IS DISTINCT FROM 'skipped_month_readonly'
        `;
        continue;
      }

      const groupPostRes = await bulkPostConsumptionGroupTx(tx, {
        propertyId,
        store: group.store,
        periodMonth: group.periodMonth,
        dateFrom,
        dateTo,
        rows: group.rows.map((r) => ({
          saleDate: r.saleDate,
          deptNo: r.deptNo,
          outletName: r.outletName,
          targetStore: r.targetStore,
          itemCode: r.itemCode,
          itemName: r.itemName,
          unit: r.unit,
          contentSnapshot: r.contentSnapshot,
          qtyConsumed: r.qtyConsumed,
          unitCostSnapshot: r.unitCostSnapshot,
          menuBreakdown: r.menuBreakdown,
          menuCount: r.menuBreakdown.length,
          sourceHash: r.sourceHash,
        })),
        hasDeletedItemsTable,
        openingHintMap: params.openingHintMap,
        alreadyLinkedHashes,
      });
      const groupInserted = groupPostRes.postedCount;
      outPostedCount += groupInserted;

      const groupDeleted = deletedCountByStoreMonth.get(groupKey) ?? 0;
      if (groupInserted > 0 || groupPostRes.itemsInsertedCount > 0 || groupDeleted > 0) {
        if (groupInserted > 0 || groupPostRes.itemsInsertedCount > 0) {
          await tx.$executeRaw`
            SELECT public.recalc_web_stock_month(
              ${propertyId}::uuid,
              ${group.store},
              ${group.periodMonth}::date
            )
          `;
        }
        if (groupInserted > 0 || groupDeleted > 0) {
          await tx.$executeRaw`
            SELECT public._append_sheet_audit_log(
              ${propertyId}::uuid,
              'stock',
              ${group.store},
              ${group.periodMonth},
              'vhp_pos_out_sync',
              'month',
              ${group.periodMonth},
              NULL,
              ${`${auditTitlePrefix} ${dateFrom} s.d. ${dateTo}`},
              ${`Sinkron otomatis ${groupInserted} baris pemakaian bahan resep POS ke Daily Inventory (${group.store})${groupDeleted > 0 ? ` (${groupDeleted} baris usang dibersihkan)` : ""}`},
              ${`Sinkron otomatis ${auditTitlePrefix} ${dateFrom} s.d. ${dateTo}`},
              NULL,
              ${JSON.stringify({ posted_rows: groupInserted, deleted_rows: groupDeleted, period_start: dateFrom, period_end: dateTo })}::jsonb,
              ${actorLabel}
            )
          `;
        }
      }
    }
  }

  return {
    auditCount: built.auditRows.length,
    consumptionCount: built.consumptionRows.length,
    outPostedCount,
    outDeletedCount,
    skippedObsoleteCount,
  };
}

/**
 * Menyelaraskan baris `out_vhp` pada bulan `web` terbuka tepat setelah `inventory-audit` memperbarui
 * daftar `obsolete_recipe_ingredient` di `vhp_inventory_audit_alerts`:
 * - Mencabut `out_vhp` (+ membersihkan baris hantu 0-stok) untuk bahan yang baru terdeteksi stok 0 di VHP.
 * - Langsung memposting `out_vhp` untuk baris `preview` yang bahannya kini aktif/tersedia stok di VHP
 *   (termasuk transisi perdana dari Mode Pratinjau ke Mode Aktif).
 * Idempoten 100%: bila seluruh baris sudah selaras, berhenti setelah 1 kueri baca tanpa menulis apa pun.
 */
export async function reconcilePosOutWithObsoleteAlertsTx(
  tx: Prisma.TransactionClient,
  params: {
    propertyId: string;
    periodMonth: string;
    todayIso?: string;
    actorLabel: string;
    openingHintMap?: ReadonlyMap<string, number>;
    activeVhpInventoryPeriodMonth?: string | null;
  },
): Promise<{ outPostedCount: number; outDeletedCount: number }> {
  const { propertyId, periodMonth, actorLabel } = params;
  const today = params.todayIso ?? todayISO();
  const activeVhpMonth = params.activeVhpInventoryPeriodMonth ?? null;
  if (!/^\d{4}-\d{2}-01$/.test(periodMonth) || !isVhpAutoSyncPeriodOpen(periodMonth, today, undefined, activeVhpMonth)) {
    return { outPostedCount: 0, outDeletedCount: 0 };
  }

  const mismatched = await tx.$queryRaw<
    {
      action: "post" | "revoke";
      id: string;
      sale_date: Date | string;
      period_month: Date | string;
      dept_no: number;
      outlet_name: string;
      target_store: string;
      item_code: string;
      item_name: string;
      unit: string | null;
      content_snapshot: string;
      qty_consumed: string;
      unit_cost_snapshot: string;
      menu_breakdown: unknown;
      posted_movement_id: string | null;
      source_hash: string;
    }[]
  >`
    SELECT
      CASE WHEN c.posted_movement_id IS NOT NULL THEN 'revoke' ELSE 'post' END AS action,
      c.id::text AS id,
      c.sale_date::text AS sale_date,
      c.period_month::text AS period_month,
      c.dept_no::int AS dept_no,
      c.outlet_name,
      c.target_store,
      c.item_code,
      c.item_name,
      c.unit,
      c.content_snapshot::text AS content_snapshot,
      c.qty_consumed::text AS qty_consumed,
      c.unit_cost_snapshot::text AS unit_cost_snapshot,
      c.menu_breakdown,
      c.posted_movement_id::text AS posted_movement_id,
      c.source_hash
    FROM public.vhp_pos_daily_consumption c
    INNER JOIN public.sheet_hk_months m
      ON m.property_id = c.property_id
     AND m.store = c.target_store
     AND m.period_month = c.period_month
    WHERE c.property_id = ${propertyId}::uuid
      AND c.period_month = ${periodMonth}::date
      AND c.qty_consumed > 0
      AND m.input_mode = 'web'
      AND (
        (
          c.posted_movement_id IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM public.vhp_inventory_audit_alerts a
            WHERE a.property_id = c.property_id
              AND a.period_month = c.period_month
              AND a.category = 'obsolete_recipe_ingredient'
              AND a.item_code = c.item_code
          )
        )
        OR (
          c.posted_movement_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.vhp_inventory_audit_alerts a
            WHERE a.property_id = c.property_id
              AND a.period_month = c.period_month
              AND a.category = 'obsolete_recipe_ingredient'
              AND a.item_code = c.item_code
          )
        )
      )
    ORDER BY c.target_store ASC, c.sale_date ASC, c.dept_no ASC, c.item_code ASC
  `;
  if (mismatched.length === 0) {
    return { outPostedCount: 0, outDeletedCount: 0 };
  }

  const revokeByStore = new Map<WebStockStore, { consIds: string[]; movementIds: string[]; itemCodes: string[] }>();
  const postByStore = new Map<WebStockStore, BulkOutPostRow[]>();
  const involvedStores = new Set<WebStockStore>();
  let minSaleDate: string | null = null;
  let maxSaleDate: string | null = null;

  for (const r of mismatched) {
    if (!isWebStockStore(r.target_store)) continue;
    const saleDate =
      r.sale_date instanceof Date ? r.sale_date.toISOString().slice(0, 10) : String(r.sale_date).slice(0, 10);
    if (!minSaleDate || saleDate < minSaleDate) minSaleDate = saleDate;
    if (!maxSaleDate || saleDate > maxSaleDate) maxSaleDate = saleDate;
    involvedStores.add(r.target_store);

    if (r.action === "revoke" && r.posted_movement_id) {
      let bucket = revokeByStore.get(r.target_store);
      if (!bucket) {
        bucket = { consIds: [], movementIds: [], itemCodes: [] };
        revokeByStore.set(r.target_store, bucket);
      }
      bucket.consIds.push(r.id);
      bucket.movementIds.push(r.posted_movement_id);
      bucket.itemCodes.push(r.item_code);
    } else if (r.action === "post") {
      let list = postByStore.get(r.target_store);
      if (!list) {
        list = [];
        postByStore.set(r.target_store, list);
      }
      list.push({
        saleDate,
        deptNo: Number(r.dept_no),
        outletName: String(r.outlet_name),
        targetStore: r.target_store,
        itemCode: normalizeVhpArticleCode(r.item_code) || String(r.item_code),
        itemName: String(r.item_name),
        unit: r.unit ? String(r.unit) : null,
        contentSnapshot: Number(r.content_snapshot) > 0 ? Number(r.content_snapshot) : 1,
        qtyConsumed: Number(r.qty_consumed) || 0,
        unitCostSnapshot: Number(r.unit_cost_snapshot) || 0,
        menuBreakdown: r.menu_breakdown,
        menuCount: Array.isArray(r.menu_breakdown) ? r.menu_breakdown.length : 0,
        sourceHash: String(r.source_hash),
      });
    }
  }

  if (involvedStores.size === 0) {
    return { outPostedCount: 0, outDeletedCount: 0 };
  }

  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext(${`vhp_pos_audit:${propertyId}`}))
  `;
  const sortedStores = [...involvedStores].sort((a, b) => a.localeCompare(b));
  for (const store of sortedStores) {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${store}:${propertyId}`}))
    `;
  }

  const auxTblCheck = await tx.$queryRaw<{ has_deleted_tbl?: string | null; has_transfers_tbl?: string | null }[]>`
    SELECT to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl,
           to_regclass('public.sheet_stock_transfers')::text AS has_transfers_tbl
  `;
  const hasDeletedItemsTable = Boolean(auxTblCheck[0]?.has_deleted_tbl);
  const hasTransfersTable = Boolean(auxTblCheck[0]?.has_transfers_tbl);

  let outPostedCount = 0;
  let outDeletedCount = 0;
  const rangeLabel = minSaleDate && maxSaleDate ? `${minSaleDate} s.d. ${maxSaleDate}` : periodMonth;

  for (const store of sortedStores) {
    let storeDeleted = 0;
    const revBucket = revokeByStore.get(store);
    if (revBucket && revBucket.movementIds.length > 0) {
      storeDeleted = await bulkRevokeOutMovementsTx(tx, {
        propertyId,
        store,
        periodMonth,
        movementIds: revBucket.movementIds,
        itemCodes: revBucket.itemCodes,
        hasTransfersTable,
      });
      for (let i = 0; i < revBucket.consIds.length; i += INSERT_CHUNK) {
        const chunk = revBucket.consIds.slice(i, i + INSERT_CHUNK);
        await tx.$executeRaw`
          UPDATE public.vhp_pos_daily_consumption
          SET posted_movement_id = NULL,
              posted_status = 'preview',
              updated_at = now()
          WHERE property_id = ${propertyId}::uuid
            AND id = ANY(${chunk}::uuid[])
        `;
      }
      outDeletedCount += storeDeleted;
    }

    let storePosted = 0;
    let storeItemsInserted = 0;
    const postRows = postByStore.get(store);
    if (postRows && postRows.length > 0) {
      const postRes = await bulkPostConsumptionGroupTx(tx, {
        propertyId,
        store,
        periodMonth,
        rows: postRows,
        hasDeletedItemsTable,
        openingHintMap: params.openingHintMap,
      });
      storePosted = postRes.postedCount;
      storeItemsInserted = postRes.itemsInsertedCount;
      outPostedCount += storePosted;
    }

    if (storePosted > 0 || storeItemsInserted > 0 || storeDeleted > 0) {
      await tx.$executeRaw`
        SELECT public.recalc_web_stock_month(${propertyId}::uuid, ${store}, ${periodMonth}::date)
      `;
      if (storePosted > 0 || storeDeleted > 0) {
        await tx.$executeRaw`
          SELECT public._append_sheet_audit_log(
            ${propertyId}::uuid,
            'stock',
            ${store},
            ${periodMonth},
            'vhp_pos_out_sync',
            'month',
            ${periodMonth},
            NULL,
            ${`Penyelarasan OUT POS vs Audit Malam ${rangeLabel}`},
            ${`Selaraskan OUT resep POS pasca audit malam (${store}): +${storePosted} dipotong, -${storeDeleted} kode lama ditahan`},
            ${`Penyelarasan otomatis OUT POS vs Audit Malam VHP (${rangeLabel})`},
            NULL,
            ${JSON.stringify({ posted_rows: storePosted, deleted_rows: storeDeleted, period_month: periodMonth })}::jsonb,
            ${actorLabel}
          )
        `;
      }
    }
  }

  return { outPostedCount, outDeletedCount };
}

/**
 * Menyelaraskan peringatan `obsolete_recipe_ingredient` pada `vhp_inventory_audit_alerts` terhadap
 * isi terbaru `vhp_pos_daily_consumption` setelah pembaruan resep VHP atau tombol `Hitung Ulang`:
 * - Menghapus peringatan kode bahan lama yang sudah tidak lagi dipakai resep terjual pada bulan tersebut.
 * - Memperbarui qty, outlet, departemen tujuan, dan perkiraan COGS untuk kode lama yang masih terpakai.
 * - Mengosongkan `alerts_hash` pada `vhp_cloud_sync_state (stream = 'inventory-audit')` bila ada perubahan
 *   agar audit malam berikutnya tidak pernah melewati penyegaran.
 */
export async function syncObsoleteRecipeAlertsFromConsumptionTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  periodMonths: readonly string[],
): Promise<{
  ready: boolean;
  removedCount: number;
  updatedCount: number;
  remainingCount: number;
}> {
  const uniqueMonths = [...new Set(periodMonths.filter((m) => /^\d{4}-\d{2}-01$/.test(m)))].sort();
  if (uniqueMonths.length === 0) {
    return { ready: true, removedCount: 0, updatedCount: 0, remainingCount: 0 };
  }

  const tblCheck = await tx.$queryRaw<{ has_alerts: string | null }[]>`
    SELECT to_regclass('public.vhp_inventory_audit_alerts')::text AS has_alerts
  `;
  if (!tblCheck[0]?.has_alerts) {
    return { ready: false, removedCount: 0, updatedCount: 0, remainingCount: 0 };
  }

  let removedCount = 0;
  let updatedCount = 0;
  let remainingCount = 0;

  for (const pm of uniqueMonths) {
    const existingAlerts = await tx.$queryRaw<
      {
        id: string;
        item_code: string | null;
        item_name: string | null;
        sheet_qty: string | null;
        details: Record<string, unknown> | null;
      }[]
    >`
      SELECT id::text AS id,
             item_code,
             item_name,
             sheet_qty::text AS sheet_qty,
             details
      FROM public.vhp_inventory_audit_alerts
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${pm}::date
        AND category = 'obsolete_recipe_ingredient'
    `;
    if (existingAlerts.length === 0) continue;

    const consRows = await tx.$queryRaw<
      {
        item_code: string;
        item_name: string;
        unit: string | null;
        target_store: string;
        outlet_name: string;
        qty_consumed: string;
        total_cogs: string;
        menu_breakdowns?: unknown;
      }[]
    >`
      SELECT item_code,
             min(item_name) AS item_name,
             min(unit) AS unit,
             target_store,
             outlet_name,
             coalesce(sum(qty_consumed), 0)::text AS qty_consumed,
             coalesce(sum(total_cogs), 0)::text AS total_cogs,
             jsonb_agg(menu_breakdown) AS menu_breakdowns
      FROM public.vhp_pos_daily_consumption
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${pm}::date
      GROUP BY item_code, target_store, outlet_name
    `;

    const consumedByCode = new Map<
      string,
      {
        itemName: string;
        unit: string | null;
        totalQty: number;
        totalCogs: number;
        outlets: Set<string>;
        stores: Set<WebStockStore>;
        menuParts: PosMenuConsumptionPart[];
      }
    >();
    for (const r of consRows) {
      const code = normalizeVhpArticleCode(r.item_code);
      const qty = Number(r.qty_consumed) || 0;
      if (!code || !Number.isFinite(qty) || qty <= OBSOLETE_QTY_EPS) continue;
      let agg = consumedByCode.get(code);
      if (!agg) {
        agg = {
          itemName: r.item_name,
          unit: r.unit,
          totalQty: 0,
          totalCogs: 0,
          outlets: new Set(),
          stores: new Set(),
          menuParts: [],
        };
        consumedByCode.set(code, agg);
      }
      agg.totalQty += qty;
      agg.totalCogs += Number(r.total_cogs) || 0;
      if (r.outlet_name?.trim()) agg.outlets.add(r.outlet_name.trim());
      if (isWebStockStore(r.target_store)) agg.stores.add(r.target_store);
      const flatMenus = flattenAggregatedMenuBreakdowns(r.menu_breakdowns);
      if (flatMenus.length > 0) agg.menuParts.push(...flatMenus);
    }

    const alertIdsToDelete: string[] = [];
    for (const alert of existingAlerts) {
      const code = normalizeVhpArticleCode(alert.item_code);
      const agg = code ? consumedByCode.get(code) : undefined;
      if (!agg) {
        alertIdsToDelete.push(alert.id);
        continue;
      }

      remainingCount += 1;
      const nextQty = round4(agg.totalQty);
      const nextDelta = round4(-agg.totalQty);
      const nextOutlets = [...agg.outlets].sort();
      const nextStores = [...agg.stores].sort();
      const nextCogs = Math.round(agg.totalCogs * 100) / 100;
      const nextName = agg.itemName || alert.item_name || code;
      const nextMenus = aggregateObsoleteAlertMenus(agg.menuParts);
      const prevDetails =
        alert.details && typeof alert.details === "object" && !Array.isArray(alert.details) ? alert.details : {};
      const prevQty = alert.sheet_qty !== null ? round4(Number(alert.sheet_qty)) : null;
      const prevOutlets = Array.isArray(prevDetails.outlets) ? prevDetails.outlets.map(String) : [];
      const prevStores = Array.isArray(prevDetails.target_stores) ? prevDetails.target_stores.map(String) : [];
      const prevCogs = Number(prevDetails.total_cogs_preview ?? NaN);
      const prevMenus = Array.isArray(prevDetails.menus) ? prevDetails.menus : [];

      const changed =
        prevQty !== nextQty ||
        (alert.item_name ?? "") !== nextName ||
        JSON.stringify(prevOutlets) !== JSON.stringify(nextOutlets) ||
        JSON.stringify(prevStores) !== JSON.stringify(nextStores) ||
        (Number.isFinite(prevCogs) ? prevCogs !== nextCogs : nextCogs > 0) ||
        (nextMenus.length > 0 && JSON.stringify(prevMenus) !== JSON.stringify(nextMenus));
      if (changed) {
        const unitLabel = agg.unit ? ` ${agg.unit}` : "";
        const nextSummary = `Bahan resep "${nextName}" (${code}) terpakai ${fmtObsoleteQty(agg.totalQty)}${unitLabel} dari penjualan kasir, tetapi stoknya 0 di seluruh gudang VHP (kemungkinan kode lama).`;
        const nextDetails: Record<string, unknown> = {
          ...prevDetails,
          unit: agg.unit,
          outlets: nextOutlets,
          target_stores: nextStores,
          total_cogs_preview: nextCogs,
          ...(nextMenus.length > 0 ? { menus: nextMenus } : {}),
        };
        await tx.$executeRaw`
          UPDATE public.vhp_inventory_audit_alerts
          SET item_name = ${nextName},
              sheet_qty = ${nextQty}::numeric,
              delta_qty = ${nextDelta}::numeric,
              summary_text = ${nextSummary},
              details = ${JSON.stringify(nextDetails)}::jsonb,
              vhp_synced_at = now()
          WHERE id = ${alert.id}::uuid
            AND property_id = ${propertyId}::uuid
        `;
        updatedCount += 1;
      }
    }

    if (alertIdsToDelete.length > 0) {
      for (let i = 0; i < alertIdsToDelete.length; i += INSERT_CHUNK) {
        const chunk = alertIdsToDelete.slice(i, i + INSERT_CHUNK);
        await tx.$executeRaw`
          DELETE FROM public.vhp_inventory_audit_alerts
          WHERE property_id = ${propertyId}::uuid
            AND id = ANY(${chunk}::uuid[])
        `;
      }
      removedCount += alertIdsToDelete.length;
    }
  }

  if (removedCount > 0 || updatedCount > 0) {
    const syncTblCheck = await tx.$queryRaw<{ has_sync: string | null }[]>`
      SELECT to_regclass('public.vhp_cloud_sync_state')::text AS has_sync
    `;
    if (syncTblCheck[0]?.has_sync) {
      const syncRows = await tx.$queryRaw<{ summary: Record<string, unknown> | null }[]>`
        SELECT summary
        FROM public.vhp_cloud_sync_state
        WHERE property_id = ${propertyId}::uuid
          AND stream = 'inventory-audit'
        FOR UPDATE
      `;
      const curSummary = syncRows[0]?.summary;
      if (curSummary && typeof curSummary === "object" && "alerts_hash" in curSummary) {
        const nextSummary: Record<string, unknown> = { ...curSummary };
        delete nextSummary.alerts_hash;
        await tx.$executeRaw`
          UPDATE public.vhp_cloud_sync_state
          SET summary = ${JSON.stringify(nextSummary)}::jsonb,
              version = version + 1,
              updated_at = now()
          WHERE property_id = ${propertyId}::uuid
            AND stream = 'inventory-audit'
        `;
      }
    }
  }

  return { ready: true, removedCount, updatedCount, remainingCount };
}
