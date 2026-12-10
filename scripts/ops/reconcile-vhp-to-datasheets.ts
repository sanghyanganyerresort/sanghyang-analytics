/**
 * Menyelaraskan stok awal ("Stok 30 Nov" / `stock_awal`) `/data-sheets` terhadap saldo live VHP Cloud
 * secara 100% baca-saja di sisi VHP Cloud:
 * 1. Menghapus seluruh baris mutasi penyesuaian lama (`vhp_source_hash LIKE 'vhp_adj:%'`) tanpa menyentuh
 *    mutasi berjalan (`in_vhp`, `in_manual` non-adj, `transfer_in`, `transfer_out`, `out_vhp`, `out_usage` non-adj).
 * 2. Menarik barang aktif VHP terpetakan yang belum ada di `/data-sheets` memakai Stok Awal VHP
 *    (gudang `'02' GENERAL STORE (JKT)` tetap dikecualikan).
 * 3. Memperbarui kolom `"Stok 30 Nov"` (`stock_awal`) barang non-manual agar sama dengan `opening_qty` VHP,
 *    serta mengunci `opening_locked = true` agar tidak tertimpa rollover bulan sebelumnya.
 * 4. Mempertahankan stok item kode manual (`*W-*`) agar tidak dinolkan.
 * 5. Tidak pernah menimpa mutasi periode berjalan atau membuat mutasi penyeimbangan palsu; bila masih
 *    ada selisih saldo di periode berjalan, dilaporkan sebagai peringatan (warning) agar ditinjau manual.
 *
 * Bawaan: dry-run (hanya audit & cetak rencana). Gunakan `--apply` untuk menulis.
 * Pada DB produksi wajib menyertakan `ALLOW_PRODUCTION_WRITE=1` (dijaga oleh src/lib/db.ts).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { db, getDatabaseTarget } from "@/lib/db";
import {
  isWebStockStore,
  validateStockPeriodNotLocked,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { mapVhpStoreToDailyInventoryStore, normalizeVhpArticleCode, parseVhpStoreMapping } from "@/lib/vhp-cloud/transform";
import { todayISO } from "@/lib/format-date";

const QTY_EPS = 0.005;
const INSERT_CHUNK = 500;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface VhpAuditBalanceInput {
  store_no: string;
  item_code: string;
  opening_qty: number;
  in_qty: number;
  out_qty: number;
  actual_qty: number;
}

export interface VhpAuditSnapshotInput {
  business_date: string;
  period_month: string;
  balances: VhpAuditBalanceInput[];
}

export interface SheetItemSnapshotRow {
  store: WebStockStore;
  item_code: string;
  item_name: string;
  unit: string | null;
  stock_awal: number;
  stock_akhir: number;
  opening_locked: boolean;
}

export interface MasterItemMeta {
  item_name: string;
  unit: string | null;
  content: number;
  avgPrice: number | null;
  lastPrice: number | null;
}

export interface MissingItemInsertPlan {
  store: WebStockStore;
  itemCode: string;
  itemName: string;
  unit: string | null;
  content: number;
  openingQty: number;
  avgPrice: number | null;
  lastPrice: number | null;
}

export interface OpeningBalanceUpdatePlan {
  store: WebStockStore;
  itemCode: string;
  itemName: string;
  currentStockAwal: number;
  vhpOpeningQty: number;
  deltaQty: number;
}

export interface RunningPeriodBalanceWarning {
  store: WebStockStore;
  itemCode: string;
  itemName: string;
  effectiveSheetBalance: number;
  vhpActualQty: number;
  deltaQty: number;
}

export interface ReconcilePlanResult {
  newItemsToInsert: MissingItemInsertPlan[];
  openingUpdates: OpeningBalanceUpdatePlan[];
  runningPeriodWarnings: RunningPeriodBalanceWarning[];
  preservedManualCodes: Array<{ store: WebStockStore; itemCode: string; stockAkhir: number }>;
  excludedUnmappedCount: number;
}

const MANUAL_WEB_CODE_RE = /^[A-Z]{2,4}W-/i;

export function isManualWebItemCode(itemCode: string, vhpKnownCodes?: ReadonlySet<string>): boolean {
  const code = normalizeVhpArticleCode(itemCode);
  if (!code) return false;
  if (MANUAL_WEB_CODE_RE.test(code)) return true;
  if (!/^\d+$/.test(code) && !(vhpKnownCodes && vhpKnownCodes.has(code))) {
    return true;
  }
  return false;
}

export function buildVhpToAppReconcilePlan(params: {
  snapshot: VhpAuditSnapshotInput;
  openWebStores: ReadonlySet<WebStockStore>;
  sheetItems: ReadonlyArray<SheetItemSnapshotRow>;
  deletedKeys: ReadonlySet<string>;
  masterByCode: ReadonlyMap<string, MasterItemMeta>;
  vhpKnownCodes?: ReadonlySet<string>;
  outVhpByStoreItem?: ReadonlyMap<string, number>;
  customMapping?: Readonly<Record<string, WebStockStore>>;
}): ReconcilePlanResult {
  const {
    snapshot,
    openWebStores,
    sheetItems,
    deletedKeys,
    masterByCode,
    vhpKnownCodes,
    outVhpByStoreItem,
    customMapping,
  } = params;

  const vhpByStoreItem = new Map<
    string,
    { store: WebStockStore; itemCode: string; openingQty: number; inQty: number; outQty: number; actualQty: number }
  >();
  let excludedUnmappedCount = 0;

  for (const b of snapshot.balances) {
    const mapped = mapVhpStoreToDailyInventoryStore(b.store_no, b.item_code, customMapping);
    if (!mapped || !openWebStores.has(mapped)) {
      if (!mapped) excludedUnmappedCount += 1;
      continue;
    }
    const code = normalizeVhpArticleCode(b.item_code);
    if (!code) continue;
    const key = `${mapped}|${code}`;
    const prev = vhpByStoreItem.get(key) ?? {
      store: mapped,
      itemCode: code,
      openingQty: 0,
      inQty: 0,
      outQty: 0,
      actualQty: 0,
    };
    prev.openingQty += Number(b.opening_qty) || 0;
    prev.inQty += Number(b.in_qty) || 0;
    prev.outQty += Number(b.out_qty) || 0;
    prev.actualQty += Number(b.actual_qty) || 0;
    vhpByStoreItem.set(key, prev);
  }

  const sheetByKey = new Map<string, SheetItemSnapshotRow>();
  for (const row of sheetItems) {
    if (!openWebStores.has(row.store)) continue;
    const code = normalizeVhpArticleCode(row.item_code);
    if (!code) continue;
    sheetByKey.set(`${row.store}|${code}`, { ...row, item_code: code });
  }

  const newItemsToInsert: MissingItemInsertPlan[] = [];
  for (const [key, vhp] of [...vhpByStoreItem.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (sheetByKey.has(key) || deletedKeys.has(key)) continue;
    const isActive =
      Math.abs(vhp.openingQty) > QTY_EPS ||
      Math.abs(vhp.inQty) > QTY_EPS ||
      Math.abs(vhp.outQty) > QTY_EPS ||
      Math.abs(vhp.actualQty) > QTY_EPS;
    if (!isActive) continue;
    const meta = masterByCode.get(vhp.itemCode);
    const openingQty = round4(vhp.openingQty);
    newItemsToInsert.push({
      store: vhp.store,
      itemCode: vhp.itemCode,
      itemName: meta?.item_name ?? vhp.itemCode,
      unit: meta?.unit ?? null,
      content: meta?.content ?? 1,
      openingQty,
      avgPrice: meta?.avgPrice ?? null,
      lastPrice: meta?.lastPrice ?? null,
    });
  }

  const openingUpdates: OpeningBalanceUpdatePlan[] = [];
  const runningPeriodWarnings: RunningPeriodBalanceWarning[] = [];
  const preservedManualCodes: Array<{ store: WebStockStore; itemCode: string; stockAkhir: number }> = [];

  for (const [key, sheet] of [...sheetByKey.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isManualWebItemCode(sheet.item_code, vhpKnownCodes)) {
      preservedManualCodes.push({
        store: sheet.store,
        itemCode: sheet.item_code,
        stockAkhir: round4(sheet.stock_akhir),
      });
      continue;
    }

    const vhp = vhpByStoreItem.get(key);
    const vhpOpening = round4(vhp?.openingQty ?? 0);
    const curOpening = round4(sheet.stock_awal);
    const openingDelta = round4(vhpOpening - curOpening);

    if (Math.abs(openingDelta) > QTY_EPS) {
      openingUpdates.push({
        store: sheet.store,
        itemCode: sheet.item_code,
        itemName: sheet.item_name,
        currentStockAwal: curOpening,
        vhpOpeningQty: vhpOpening,
        deltaQty: openingDelta,
      });
    }

    // Proyeksi saldo efektif setelah Stok 30 Nov diperbarui (dengan out_vhp dikecualikan karena VHP baru memotong resep saat tutup bulan).
    const outVhp = round4(outVhpByStoreItem?.get(key) ?? 0);
    const projectedEffectiveBalance = round4(sheet.stock_akhir + openingDelta + outVhp);
    const vhpActual = round4(vhp?.actualQty ?? 0);
    const balanceDelta = round4(projectedEffectiveBalance - vhpActual);
    if (Math.abs(balanceDelta) > QTY_EPS) {
      runningPeriodWarnings.push({
        store: sheet.store,
        itemCode: sheet.item_code,
        itemName: sheet.item_name,
        effectiveSheetBalance: projectedEffectiveBalance,
        vhpActualQty: vhpActual,
        deltaQty: balanceDelta,
      });
    }
  }

  return {
    newItemsToInsert,
    openingUpdates,
    runningPeriodWarnings,
    preservedManualCodes,
    excludedUnmappedCount,
  };
}

function fetchLiveVhpAuditFromPython(): VhpAuditSnapshotInput {
  const venvPy = path.join(process.cwd(), "vhp-linux", ".venv", "bin", "python");
  const pyBin = fs.existsSync(venvPy) ? venvPy : "python3";
  const vhpLinuxDir = path.join(process.cwd(), "vhp-linux");
  const script = `
import json
from pathlib import Path
from vhp_linux.config import load_settings
from vhp_linux.db import connect_db
from vhp_linux.cloud_client import fetch_cloud_inventory_audit

settings = load_settings(env_file=Path(".env.local") if Path(".env.local").exists() else None)
if not getattr(settings, "cloud_readonly", False):
    raise SystemExit("VHP_CLOUD_READONLY must be true")
conn = connect_db(settings.db_path)
try:
    aud = fetch_cloud_inventory_audit(conn, settings, period_month=None)
    print(json.dumps(aud))
finally:
    conn.close()
`;
  const existingPyPath = process.env.PYTHONPATH ? `:${process.env.PYTHONPATH}` : "";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONPATH: `${vhpLinuxDir}${existingPyPath}`,
    VHP_HEADLESS_MODE: "true",
    VHP_DATA_MODE: "cloud_readonly_pure",
    VHP_CLOUD_READONLY: "true",
  };
  const out = execFileSync(pyBin, ["-c", script], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out.trim()) as VhpAuditSnapshotInput;
}

export async function runReconcileCli() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has("--apply");
  const jsonIdx = process.argv.indexOf("--audit-json");
  const auditJsonPath = jsonIdx !== -1 ? process.argv[jsonIdx + 1] : null;

  const propertyId = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!propertyId) throw new Error("SHEETS_PROPERTY_ID wajib diisi.");

  const snapshot = auditJsonPath
    ? (JSON.parse(fs.readFileSync(auditJsonPath, "utf8")) as VhpAuditSnapshotInput)
    : fetchLiveVhpAuditFromPython();

  if (validateStockPeriodNotLocked(snapshot.period_month, todayISO()) !== null) {
    throw new Error(`Periode ${snapshot.period_month} sudah terkunci.`);
  }

  const dbTarget = getDatabaseTarget();
  console.log(
    `Target DB: ${dbTarget} | Mode: ${apply ? "APPLY" : "DRY-RUN"} | VHP bdate=${snapshot.business_date} period=${snapshot.period_month}`,
  );

  const monthRows = await db.$queryRaw<{ store: string; input_mode: string }[]>`
    SELECT store, input_mode
    FROM public.sheet_hk_months
    WHERE property_id = ${propertyId}::uuid
      AND period_month = ${snapshot.period_month}::date
  `;
  const openWebStores = new Set<WebStockStore>();
  for (const r of monthRows) {
    if (isWebStockStore(r.store) && r.input_mode === "web") openWebStores.add(r.store);
  }

  const loadSheetItems = async (): Promise<SheetItemSnapshotRow[]> => {
    const raw = await db.$queryRaw<
      {
        store: string;
        item_code: string;
        item_name: string;
        unit: string | null;
        stock_awal: string;
        stock_akhir: string;
        opening_locked: boolean;
      }[]
    >`
      SELECT store, item_code, item_name, unit,
             coalesce(stock_awal, 0)::text AS stock_awal,
             coalesce(stock_akhir, 0)::text AS stock_akhir,
             opening_locked
      FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${snapshot.period_month}::date
    `;
    return raw
      .filter((r) => isWebStockStore(r.store))
      .map((r) => ({
        store: r.store as WebStockStore,
        item_code: r.item_code,
        item_name: r.item_name,
        unit: r.unit,
        stock_awal: Number(r.stock_awal) || 0,
        stock_akhir: Number(r.stock_akhir) || 0,
        opening_locked: Boolean(r.opening_locked),
      }));
  };

  const loadOutVhpMap = async (): Promise<Map<string, number>> => {
    const rows = await db.$queryRaw<{ store: string; item_code: string; qty_out: string }[]>`
      SELECT store, item_code, coalesce(sum(coalesce(qty_out, 0)), 0)::text AS qty_out
      FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${snapshot.period_month}::date
        AND movement_kind = 'out_vhp'
        AND reconciled_by_movement_id IS NULL
      GROUP BY store, item_code
    `;
    const map = new Map<string, number>();
    for (const r of rows) {
      if (!isWebStockStore(r.store)) continue;
      const code = normalizeVhpArticleCode(r.item_code);
      if (code) map.set(`${r.store}|${code}`, Number(r.qty_out) || 0);
    }
    return map;
  };

  const loadLegacyAdjRows = async () =>
    db.$queryRaw<{ store: string; cnt: number }[]>`
      SELECT store, count(*)::int AS cnt
      FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${snapshot.period_month}::date
        AND vhp_source_hash LIKE 'vhp_adj:%'
      GROUP BY store
      ORDER BY store
    `;

  const deletedRows = await db.$queryRaw<{ store: string; item_code: string }[]>`
    SELECT store, item_code
    FROM public.sheet_hk_deleted_items
    WHERE property_id = ${propertyId}::uuid
      AND period_month = ${snapshot.period_month}::date
  `;
  const deletedKeys = new Set(deletedRows.map((d) => `${d.store}|${normalizeVhpArticleCode(d.item_code)}`));

  const masterRows = await db.$queryRaw<
    {
      item_code: string;
      item_name: string;
      unit: string | null;
      content: string;
      vk_preis: string;
      ek_aktuell: string;
      ek_letzter: string;
    }[]
  >`
    SELECT item_code, item_name, unit, content::text, vk_preis::text, ek_aktuell::text, ek_letzter::text
    FROM public.vhp_master_items
    WHERE property_id = ${propertyId}::uuid
  `;
  const masterByCode = new Map<string, MasterItemMeta>();
  const vhpKnownCodes = new Set<string>();
  for (const m of masterRows) {
    const code = normalizeVhpArticleCode(m.item_code);
    if (!code) continue;
    vhpKnownCodes.add(code);
    const c = Number(m.content) || 1;
    const vk = Number(m.vk_preis) || 0;
    const ek = Number(m.ek_aktuell) || 0;
    const ekl = Number(m.ek_letzter) || 0;
    const avgPrice = vk > 0 ? vk : ek > 0 ? ek : null;
    const lastPrice = ek > 0 ? ek : ekl > 0 ? ekl : avgPrice;
    masterByCode.set(code, {
      item_name: m.item_name.trim() || code,
      unit: m.unit?.trim() || null,
      content: c > 0 ? c : 1,
      avgPrice,
      lastPrice,
    });
  }
  for (const b of snapshot.balances) {
    const code = normalizeVhpArticleCode(b.item_code);
    if (code) vhpKnownCodes.add(code);
  }

  const customSettingRows = await db.$queryRaw<{ value: unknown }[]>`
    SELECT value FROM public.property_settings
    WHERE property_id = ${propertyId}::uuid AND key = 'vhp_store_mapping'
    LIMIT 1
  `;
  const customMapping = parseVhpStoreMapping(customSettingRows[0]?.value ?? process.env.VHP_STORE_MAPPING_JSON);

  const [initialItems, outVhpMap, legacyAdjSummary] = await Promise.all([
    loadSheetItems(),
    loadOutVhpMap(),
    loadLegacyAdjRows(),
  ]);
  const legacyAdjTotal = legacyAdjSummary.reduce((sum, r) => sum + Number(r.cnt), 0);

  const initialPlan = buildVhpToAppReconcilePlan({
    snapshot,
    openWebStores,
    sheetItems: initialItems,
    deletedKeys,
    masterByCode,
    vhpKnownCodes,
    outVhpByStoreItem: outVhpMap,
    customMapping,
  });

  console.log(
    JSON.stringify(
      {
        legacy_vhp_adj_to_delete: legacyAdjTotal,
        excluded_unmapped_vhp_rows: initialPlan.excludedUnmappedCount,
        preserved_manual_items: initialPlan.preservedManualCodes.length,
        missing_vhp_items_to_insert: initialPlan.newItemsToInsert.length,
        opening_balance_updates: initialPlan.openingUpdates.length,
        running_period_balance_warnings_before_cleanup: initialPlan.runningPeriodWarnings.length,
      },
      null,
      2,
    ),
  );

  if (!apply) return;

  const today = snapshot.business_date;

  await db.$transaction(
    async (tx) => {
      const sortedStores = [...openWebStores].sort((a, b) => a.localeCompare(b));
      await tx.$executeRaw`
        WITH ordered AS MATERIALIZED (
          SELECT s
          FROM unnest(${sortedStores}::text[]) WITH ORDINALITY AS t(s, ord)
          ORDER BY ord ASC
        )
        SELECT pg_advisory_xact_lock(hashtext('sheet_sync:' || s || ':' || ${propertyId}))
        FROM ordered
      `;

      const touchedStores = new Set<WebStockStore>();

      // Tahap 1: Hapus seluruh mutasi penyesuaian lama (`vhp_adj:%`) agar kolom IN/OUT bersih kembali ke transaksi VHP & manual asli.
      const deletedAdjRows = await tx.$queryRaw<{ store: string; item_code: string }[]>`
        DELETE FROM public.sheet_hk_movements
        WHERE property_id = ${propertyId}::uuid
          AND period_month = ${snapshot.period_month}::date
          AND vhp_source_hash LIKE 'vhp_adj:%'
        RETURNING store, item_code
      `;
      const deletedAdjByStore = new Map<WebStockStore, number>();
      for (const row of deletedAdjRows) {
        if (!isWebStockStore(row.store)) continue;
        touchedStores.add(row.store);
        deletedAdjByStore.set(row.store, (deletedAdjByStore.get(row.store) ?? 0) + 1);
      }
      for (const [store, count] of [...deletedAdjByStore.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        await tx.$executeRaw`
          SELECT public._append_sheet_audit_log(
            ${propertyId}::uuid, 'stock', ${store}, ${snapshot.period_month}, 'movement_delete', 'month',
            ${snapshot.period_month}, NULL, ${`Hapus penyesuaian vhp_adj (${store})`},
            ${`Menghapus ${count} mutasi penyesuaian vhp_adj agar IN/OUT hanya berisi transaksi VHP dan input manual asli`},
            ${`Koreksi aturan pemilik: selisih awal diselesaikan di Stok 30 Nov (${today})`}, NULL,
            ${JSON.stringify({ deleted_adj_count: count })}::jsonb, 'system:vhp-reconcile'
          )
        `;
      }

      // Tahap 2: Sisipkan barang aktif VHP yang belum ada memakai Stok Awal VHP (`opening_locked = true`).
      const byStoreNew = new Map<WebStockStore, MissingItemInsertPlan[]>();
      for (const ni of initialPlan.newItemsToInsert) {
        const list = byStoreNew.get(ni.store) ?? [];
        list.push(ni);
        byStoreNew.set(ni.store, list);
      }

      for (const store of [...byStoreNew.keys()].sort((a, b) => a.localeCompare(b))) {
        const list = byStoreNew.get(store)!;
        const maxRes = await tx.$queryRaw<{ max_row_no: number }[]>`
          SELECT coalesce(max(row_no), 0)::int AS max_row_no
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid AND store = ${store} AND period_month = ${snapshot.period_month}::date
        `;
        let nextRow = Number(maxRes[0]?.max_row_no ?? 0);
        let insertedStoreCount = 0;

        for (let i = 0; i < list.length; i += INSERT_CHUNK) {
          const batch = list.slice(i, i + INSERT_CHUNK);
          const vals = batch.map((c) => {
            nextRow += 1;
            const stockVal = c.avgPrice !== null && c.avgPrice >= 0 && c.openingQty >= 0 ? round4(c.openingQty * c.avgPrice) : null;
            return Prisma.sql`(
              ${propertyId}::uuid, ${store}, ${snapshot.period_month}::date, ${nextRow}::int,
              ${c.itemCode}, ${c.itemName}, ${c.unit}, ${c.content}::numeric,
              ${c.openingQty}::numeric, 0, 0, 0, 0, ${c.openingQty}::numeric,
              ${c.avgPrice}::numeric, ${c.lastPrice}::numeric, ${stockVal}::numeric, 1,
              true, false, false
            )`;
          });
          const ins = await tx.$queryRaw<{ item_code: string }[]>`
            INSERT INTO public.sheet_hk_items (
              property_id, store, period_month, row_no, item_code, item_name, unit, content,
              stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
              average_price, last_price, stock_value, version,
              opening_locked, price_locked, metadata_locked
            )
            VALUES ${Prisma.join(vals)}
            ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
            RETURNING item_code
          `;
          insertedStoreCount += ins.length;
        }
        if (insertedStoreCount > 0) {
          touchedStores.add(store);
          await tx.$executeRaw`
            SELECT public._append_sheet_audit_log(
              ${propertyId}::uuid, 'stock', ${store}, ${snapshot.period_month}, 'item_create', 'month',
              ${snapshot.period_month}, NULL, ${`Sinkron barang baru VHP (${store})`},
              ${`Menarik ${insertedStoreCount} barang aktif VHP dengan Stok Awal VHP`},
              ${`Penarikan barang aktif VHP (${today})`}, NULL,
              ${JSON.stringify({ inserted_count: insertedStoreCount })}::jsonb, 'system:vhp-reconcile'
            )
          `;
        }
      }

      // Tahap 3: Perbarui kolom "Stok 30 Nov" (`stock_awal`) barang non-manual agar sama dengan `opening_qty` VHP.
      const updatesByStore = new Map<WebStockStore, OpeningBalanceUpdatePlan[]>();
      for (const upd of initialPlan.openingUpdates) {
        const list = updatesByStore.get(upd.store) ?? [];
        list.push(upd);
        updatesByStore.set(upd.store, list);
      }

      let updatedOpeningTotal = 0;
      for (const store of [...updatesByStore.keys()].sort((a, b) => a.localeCompare(b))) {
        const list = updatesByStore.get(store)!;
        let updatedStoreCount = 0;
        for (let i = 0; i < list.length; i += INSERT_CHUNK) {
          const batch = list.slice(i, i + INSERT_CHUNK);
          const vals = batch.map((u) => Prisma.sql`(${u.itemCode}::text, ${u.vhpOpeningQty}::numeric)`);
          const updated = await tx.$queryRaw<{ item_code: string }[]>`
            UPDATE public.sheet_hk_items AS i
            SET stock_awal = v.vhp_opening,
                opening_locked = true,
                version = i.version + 1,
                updated_at = now()
            FROM (VALUES ${Prisma.join(vals)}) AS v(item_code, vhp_opening)
            WHERE i.property_id = ${propertyId}::uuid
              AND i.store = ${store}
              AND i.period_month = ${snapshot.period_month}::date
              AND i.item_code = v.item_code
            RETURNING i.item_code
          `;
          updatedStoreCount += updated.length;
        }
        updatedOpeningTotal += updatedStoreCount;
        if (updatedStoreCount > 0) {
          touchedStores.add(store);
          await tx.$executeRaw`
            SELECT public._append_sheet_audit_log(
              ${propertyId}::uuid, 'stock', ${store}, ${snapshot.period_month}, 'item_update', 'month',
              ${snapshot.period_month}, NULL, ${`Selaraskan Stok 30 Nov ke VHP (${store})`},
              ${`Memperbarui Stok 30 Nov (stock_awal) pada ${updatedStoreCount} barang non-manual sesuai saldo awal VHP tanpa membuat mutasi penyesuaian`},
              ${`Penyelarasan Stok 30 Nov ke VHP (${today})`}, NULL,
              ${JSON.stringify({ updated_opening_count: updatedStoreCount, sample_codes: list.slice(0, 50).map((u) => u.itemCode) })}::jsonb,
              'system:vhp-reconcile'
            )
          `;
        }
      }

      // Tahap 4: Hitung ulang total bulanan seluruh gudang yang disentuh (mempertahankan seluruh mutasi VHP & manual asli).
      const orderedTouched = [...touchedStores].sort((a, b) => a.localeCompare(b));
      for (const store of orderedTouched) {
        await tx.$executeRaw`SELECT public.recalc_web_stock_month(${propertyId}::uuid, ${store}, ${snapshot.period_month}::date)`;
      }

      console.log(
        JSON.stringify(
          {
            applied: true,
            deleted_vhp_adj_total: deletedAdjRows.length,
            updated_opening_total: updatedOpeningTotal,
            touched_stores: orderedTouched,
          },
          null,
          2,
        ),
      );
    },
    { maxWait: 10_000, timeout: 120_000 },
  );

  // Verifikasi akhir pasca commit: pastikan 0 vhp_adj tersisa, 0 barang aktif VHP hilang, 0 selisih opening non-manual.
  // Selisih periode berjalan (bila ada) dilaporkan sebagai warning — tidak pernah ditimpa!
  const [finalItems, finalOutVhp, finalAdjSummary] = await Promise.all([
    loadSheetItems(),
    loadOutVhpMap(),
    loadLegacyAdjRows(),
  ]);
  const remainingAdj = finalAdjSummary.reduce((sum, r) => sum + Number(r.cnt), 0);
  const verifyPlan = buildVhpToAppReconcilePlan({
    snapshot,
    openWebStores,
    sheetItems: finalItems,
    deletedKeys,
    masterByCode,
    vhpKnownCodes,
    outVhpByStoreItem: finalOutVhp,
    customMapping,
  });

  console.log(
    JSON.stringify(
      {
        post_verify_remaining_vhp_adj: remainingAdj,
        post_verify_remaining_missing: verifyPlan.newItemsToInsert.length,
        post_verify_remaining_opening_diffs: verifyPlan.openingUpdates.length,
        post_verify_preserved_manual: verifyPlan.preservedManualCodes.length,
        post_verify_running_period_warnings: verifyPlan.runningPeriodWarnings.length,
        running_period_warning_samples: verifyPlan.runningPeriodWarnings.slice(0, 20),
      },
      null,
      2,
    ),
  );

  if (remainingAdj > 0 || verifyPlan.newItemsToInsert.length > 0 || verifyPlan.openingUpdates.length > 0) {
    throw new Error("Verifikasi pasca-penyelarasan masih menyisakan vhp_adj, barang hilang, atau selisih Stok 30 Nov!");
  }
}

const isEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.basename(process.argv[1]) === "reconcile-vhp-to-datasheets.ts";

if (isEntry) {
  runReconcileCli()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await db.$disconnect();
    });
}
