import { Prisma } from "@prisma/client";
import { todayISO } from "@/lib/format-date";
import { validateStockPeriodNotLocked, type WebStockStore } from "@/lib/sheets/hk-web-input";
import {
  posArticleKey,
  resolveCostBasisFromParam1024,
  type PosOutBuildResult,
  type VhpMasterItemEntry,
  type VhpPosArticleEntry,
  type VhpRecipeCatalogs,
  type VhpRecipeEntry,
  type VhpRecipeLineEntry,
} from "./recipe-cogs";

const INSERT_CHUNK = 500;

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

/** Memuat katalog Artikel POS, Master Barang, Header/Baris Resep, & parameter harga `htparam 1024` dari database. */
export async function loadVhpRecipeCatalogsTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  options?: { costBasisParam1024Override?: number | null },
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

  return {
    masterItemsByCode,
    posArticlesByKey,
    recipesByNo,
    recipeLinesByNo,
    deptNameByNo,
    costBasis: resolveCostBasisFromParam1024(resolvedParam1024),
  };
}

/**
 * Menyimpan hasil audit penjualan POS & ledakan resep bahan baku (`vhp_pos_daily_sales_audit`
 * dan `vhp_pos_daily_consumption`) secara atomik di dalam transaksi yang aktif.
 * - Mode bawaan (`autoPostOut = false`): menyimpan sebagai `posted_status = 'preview'` tanpa menyentuh `sheet_hk_movements`.
 * - Mode `autoPostOut = true`: hanya memposting/membersihkan `out_vhp` pada bulan `web` yang masih terbuka
 *   (tidak melewati masa tenggang 3 hari dan bukan arsip sheet) dengan advisory lock + `recalc_web_stock_month`,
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
  },
): Promise<{ auditCount: number; consumptionCount: number; outPostedCount: number; outDeletedCount: number }> {
  const { propertyId, dateFrom, dateTo, built, autoPostOut, actorLabel } = params;
  const today = params.todayIso ?? todayISO();
  const auditTitlePrefix = params.auditTitlePrefix ?? "OUT Resep POS VHP";

  // Serialisasi penulisan audit POS per properti agar Hitung Ulang & ingest tidak saling menabrak (PG 23505 / deadlock).
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext(${`vhp_pos_audit:${propertyId}`}))
  `;

  await tx.$executeRaw`
    DELETE FROM public.vhp_pos_daily_sales_audit
    WHERE property_id = ${propertyId}::uuid
      AND sale_date >= ${dateFrom}::date
      AND sale_date <= ${dateTo}::date
  `;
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
    `;
  }

  // Pertahankan tautan posted_movement_id sebelum mengganti rekap konsumsi.
  const existingPosted = await tx.$queryRaw<
    { source_hash: string; posted_movement_id: string; posted_status: string; target_store: string; period_month: string }[]
  >`
    SELECT source_hash,
           posted_movement_id::text AS posted_movement_id,
           posted_status,
           target_store,
           period_month::text AS period_month
    FROM public.vhp_pos_daily_consumption
    WHERE property_id = ${propertyId}::uuid
      AND sale_date >= ${dateFrom}::date
      AND sale_date <= ${dateTo}::date
      AND posted_movement_id IS NOT NULL
  `;
  const existingPostedByHash = new Map(existingPosted.map((r) => [r.source_hash, r]));
  const activeHashes = new Set(built.consumptionRows.filter((r) => r.qtyConsumed > 0).map((r) => r.sourceHash));

  await tx.$executeRaw`
    DELETE FROM public.vhp_pos_daily_consumption
    WHERE property_id = ${propertyId}::uuid
      AND sale_date >= ${dateFrom}::date
      AND sale_date <= ${dateTo}::date
  `;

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
  if (autoPostOut) {
    for (const prev of existingPosted) {
      if (!activeHashes.has(prev.source_hash)) {
        const pm = prev.period_month.slice(0, 10);
        if (validateStockPeriodNotLocked(pm, today) !== null) continue;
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
      if (validateStockPeriodNotLocked(g.periodMonth, today) === null) {
        lockStores.add(g.store);
      }
    }
    for (const store of [...lockStores].sort((a, b) => a.localeCompare(b))) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${store}:${propertyId}`}))
      `;
    }
  }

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
      let bucketDeleted = 0;
      for (const prev of bucket.items) {
        await tx.$executeRaw`
          DELETE FROM public.sheet_hk_movements
          WHERE id = ${prev.posted_movement_id}::uuid
            AND property_id = ${propertyId}::uuid
            AND movement_kind = 'out_vhp'
        `;
        deletedHashes.add(prev.source_hash);
        bucketDeleted += 1;
        outDeletedCount += 1;
      }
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

  for (let i = 0; i < built.consumptionRows.length; i += INSERT_CHUNK) {
    const batch = built.consumptionRows.slice(i, i + INSERT_CHUNK);
    const vals = batch.map((row) => {
      const prev = existingPostedByHash.get(row.sourceHash);
      const canReusePrev = Boolean(prev && row.qtyConsumed > 0 && !deletedHashes.has(row.sourceHash));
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
        ${canReusePrev ? prev!.posted_status : "preview"},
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
    `;
  }

  let outPostedCount = 0;
  if (autoPostOut && activeGrouped.size > 0) {
    const deletedTblCheck = await tx.$queryRaw<{ has_deleted_tbl: string | null }[]>`
      SELECT to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl
    `;
    const hasDeletedItemsTable = Boolean(deletedTblCheck[0]?.has_deleted_tbl);
    const orderedGroups = [...activeGrouped.values()].sort(
      (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
    );

    for (const group of orderedGroups) {
      const monthRows = await tx.$queryRaw<{ input_mode: string }[]>`
        SELECT input_mode
        FROM public.sheet_hk_months
        WHERE property_id = ${propertyId}::uuid
          AND store = ${group.store}
          AND period_month = ${group.periodMonth}::date
      `;
      const mode = monthRows[0]?.input_mode ?? null;
      const periodOpen = mode === "web" && validateStockPeriodNotLocked(group.periodMonth, today) === null;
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
        `;
        continue;
      }

      let groupInserted = 0;
      for (const row of group.rows) {
        const existingItem = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND store = ${group.store}
            AND period_month = ${group.periodMonth}::date
            AND item_code = ${row.itemCode}
          LIMIT 1
        `;
        if (existingItem.length === 0) {
          await tx.$executeRaw`
            INSERT INTO public.sheet_hk_items (
              property_id, store, period_month, row_no, item_code, item_name, unit, content,
              stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
              average_price, last_price, stock_value, version,
              opening_locked, price_locked, metadata_locked
            )
            VALUES (
              ${propertyId}::uuid,
              ${group.store},
              ${group.periodMonth}::date,
              COALESCE((
                SELECT max(row_no)
                FROM public.sheet_hk_items
                WHERE property_id = ${propertyId}::uuid
                  AND store = ${group.store}
                  AND period_month = ${group.periodMonth}::date
              ), 0) + 1,
              ${row.itemCode},
              ${row.itemName},
              ${row.unit},
              ${row.contentSnapshot}::numeric,
              0, 0, 0, 0, 0, 0,
              ${row.unitCostSnapshot > 0 ? row.unitCostSnapshot : null}::numeric,
              ${row.unitCostSnapshot > 0 ? row.unitCostSnapshot : null}::numeric,
              NULL,
              1,
              false, false, false
            )
            ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
          `;
          if (hasDeletedItemsTable) {
            await tx.$executeRaw`
              DELETE FROM public.sheet_hk_deleted_items
              WHERE property_id = ${propertyId}::uuid
                AND store = ${group.store}
                AND period_month = ${group.periodMonth}::date
                AND item_code = ${row.itemCode}
            `;
          }
        }

        const dayNum = Number(row.saleDate.slice(8, 10));
        const noteText = `OUT otomatis resep POS (${row.outletName}, ${row.menuBreakdown.length} menu)`.slice(0, 300);
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.sheet_hk_movements (
            property_id, store, period_month, movement_date, item_code, day,
            qty_in, qty_out, location, note, created_by,
            movement_kind, vhp_source_hash
          )
          VALUES (
            ${propertyId}::uuid,
            ${group.store},
            ${group.periodMonth}::date,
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
          )
          ON CONFLICT (property_id, store, vhp_source_hash) WHERE vhp_source_hash IS NOT NULL
          DO UPDATE SET qty_out = EXCLUDED.qty_out, location = EXCLUDED.location, note = EXCLUDED.note, updated_at = now()
          RETURNING id::text AS id
        `;
        if (inserted[0]?.id) {
          await tx.$executeRaw`
            UPDATE public.vhp_pos_daily_consumption
            SET posted_movement_id = ${inserted[0].id}::uuid,
                posted_status = 'posted',
                updated_at = now()
            WHERE property_id = ${propertyId}::uuid
              AND sale_date = ${row.saleDate}::date
              AND dept_no = ${row.deptNo}::int
              AND target_store = ${group.store}
              AND item_code = ${row.itemCode}
          `;
          groupInserted += 1;
          outPostedCount += 1;
        }
      }

      const groupDeleted = deletedCountByStoreMonth.get(`${group.store}|${group.periodMonth}`) ?? 0;
      if (groupInserted > 0 || groupDeleted > 0) {
        if (groupInserted > 0) {
          await tx.$executeRaw`
            SELECT public.recalc_web_stock_month(
              ${propertyId}::uuid,
              ${group.store},
              ${group.periodMonth}::date
            )
          `;
        }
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

  return {
    auditCount: built.auditRows.length,
    consumptionCount: built.consumptionRows.length,
    outPostedCount,
    outDeletedCount,
  };
}
