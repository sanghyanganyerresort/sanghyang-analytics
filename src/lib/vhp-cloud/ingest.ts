import "server-only";

import { Prisma, type PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { buildWeeklyComparison, type PreviousMeetingBaseline } from "@/lib/comparison/weekly-aggregator";
import { printedDay, supersededProvisional } from "@/lib/dashboard/data-status";
import { NO_FILE } from "@/lib/dashboard/range-report";
import {
  computeFoTurnoverFingerprint,
  computeOperationalContentHash,
  computePayloadContentHash,
  computePnlContentHash,
  computeReceivingContentHash,
  isMissingSyncStateTableError,
  type PnlEntryInput,
  type PnlStream,
  type VhpCloudIngestPayload,
} from "./schema";
import {
  extractPhysicalVhpInventoryInputs,
  parseVhpStoreMapping,
  resolveVhpPurchaseFilename,
  transformFoJournalStream,
  transformFoTurnoverStream,
  transformPosJournalStream,
  transformReceivingStream,
  type TransformedSalesLine,
} from "./transform";
import type { ReceivingStream } from "./schema";
import type { WebStockStore } from "@/lib/sheets/hk-web-input";

export const VHP_CLOUD_PROVENANCE = "vhp_cloud_readonly" as const;

export type VhpStreamName =
  | "all"
  | "fo-turnover"
  | "pos-journal"
  | "fo-journal"
  | "receiving"
  | "occupancy"
  | "finance"
  | "pnl";

export type VhpCloudIngestResult =
  | {
      ok: true;
      status: 200;
      propertyId: string;
      source: typeof VHP_CLOUD_PROVENANCE;
      version: number;
      contentHash: string;
      idempotentHit: boolean;
      dryRun: boolean;
      meetingId: string | null;
      pnlChanged?: boolean;
      replacedMeetings: number;
      streamsApplied: VhpStreamName[];
      counts: {
        outlets: number;
        posSalesLines: number;
        foSalesLines: number;
        purchaseLines: number;
        excludedFixedAssets: number;
        pnlEntries?: number;
      };
      warnings: string[];
    }
  | {
      ok: false;
      status: 403 | 409 | 422 | 500 | 503;
      error: string;
      currentVersion?: number;
    };

/** Galat OCC khusus agar Prisma $transaction melakukan ROLLBACK atomik, bukan COMMIT parsial. */
class OccConflictError extends Error {
  readonly currentVersion: number;
  constructor(message: string, currentVersion: number) {
    super(message);
    this.name = "OccConflictError";
    this.currentVersion = currentVersion;
  }
}

/** Menormalkan nilai timestamp (Date atau teks Postgres) menjadi RFC 3339 ketat (aman di Safari/WebKit). */
export function toIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const normalized = trimmed
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, "$1T$2")
    .replace(/([+-]\d{2})$/, "$1:00");
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
}

function isExpectedVersionMismatch(currentVersion: number, expectedVersion: number | undefined): boolean {
  if (expectedVersion === undefined) return false;
  if (currentVersion > 0) return currentVersion !== expectedVersion;
  return expectedVersion !== 1;
}

export interface VhpCloudSyncOverview {
  propertyId: string;
  source: typeof VHP_CLOUD_PROVENANCE;
  status: "ok" | "partial" | "error" | "never_synced";
  version: number;
  businessDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  lastSyncedAt: string | null;
  lastChangedAt: string | null;
  error: string | null;
  streams: Record<
    string,
    {
      status: string;
      businessDate: string | null;
      periodStart: string | null;
      periodEnd: string | null;
      lastSyncedAt: string;
      version: number;
      summary: Record<string, unknown>;
    }
  >;
}

const INSERT_CHUNK = 500;

/** Serialisasi JSON deterministik dengan kunci objek terurut agar perbandingan tidak peka urutan kunci JSONB Postgres. */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Menghilangkan metadata heartbeat `last_backfill` sebelum membandingkan perubahan ringkasan aktif stream. */
function stripBackfillMetadata(summary: Record<string, unknown>): Record<string, unknown> {
  if (!("last_backfill" in summary)) return summary;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(summary)) {
    if (k !== "last_backfill") copy[k] = v;
  }
  return copy;
}

function streamFilename(stream: string, start: string, end: string): string {
  return `${VHP_CLOUD_PROVENANCE}:${stream}:${start}_${end}`;
}

function addOneDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Untuk data NiteHist yang sudah tutup hari (periodEnd < businessDate), pastikan cap `exported_at`
 * jatuh setelah `periodEnd` di zona WIB agar dasbor mengakui hari tersebut final, bukan "belum tutup".
 */
function resolveExportedAtIso(fetchedAtIso: string, periodEnd: string, businessDate?: string): string {
  if (businessDate && businessDate > periodEnd) {
    const pDay = printedDay(fetchedAtIso);
    if (pDay && pDay <= periodEnd) {
      return `${addOneDay(periodEnd)}T00:05:00+07:00`;
    }
  }
  return fetchedAtIso;
}

async function insertSalesLinesChunked(
  tx: Prisma.TransactionClient,
  propertyId: string,
  meetingId: string,
  lines: TransformedSalesLine[],
): Promise<void> {
  for (let i = 0; i < lines.length; i += INSERT_CHUNK) {
    const batch = lines.slice(i, i + INSERT_CHUNK);
    const values = batch.map(
      (r) =>
        Prisma.sql`(
          ${propertyId}::uuid,
          ${meetingId}::uuid,
          ${r.sale_date}::date,
          ${r.outlet_name},
          ${r.art_no},
          ${r.description},
          ${r.qty}::numeric,
          ${r.sales_amount}::numeric,
          ${r.coupon_amount}::numeric,
          ${r.source},
          ${r.category},
          ${r.segment},
          ${r.room_no},
          ${r.bill_no}
        )`,
    );
    await tx.$executeRaw`
      INSERT INTO public.weekly_sales_lines (
        property_id, meeting_id, sale_date, outlet_name, art_no, description,
        qty, sales_amount, coupon_amount, source, category, segment, room_no, bill_no
      )
      VALUES ${Prisma.join(values)}
    `;
  }
}

async function insertPurchaseLinesChunked(
  tx: Prisma.TransactionClient,
  propertyId: string,
  meetingId: string,
  rows: {
    receive_date: string;
    supplier_name: string;
    art_no: string | null;
    description: string;
    unit: string | null;
    qty: number;
    amount: number;
  }[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const batch = rows.slice(i, i + INSERT_CHUNK);
    const values = batch.map(
      (r) =>
        Prisma.sql`(
          ${propertyId}::uuid,
          ${meetingId}::uuid,
          ${r.receive_date}::date,
          ${r.supplier_name},
          ${r.art_no},
          ${r.description},
          ${r.unit},
          ${r.qty}::numeric,
          ${r.amount}::numeric
        )`,
    );
    await tx.$executeRaw`
      INSERT INTO public.weekly_purchase_lines (
        property_id, meeting_id, receive_date, supplier_name, art_no, description, unit, qty, amount
      )
      VALUES ${Prisma.join(values)}
    `;
  }
}

async function postPhysicalReceivingToDailyInventory(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: ReceivingStream,
  periodStart: string,
  periodEnd: string,
): Promise<{ posted: number; skippedSchemaNotReady: boolean }> {
  // Cek kesiapan penuh skema 0112 lewat katalog sistem sebelum menyentuh tabel stok agar transaksi utama tidak pernah batal.
  const schemaCheck = await tx.$queryRaw<
    {
      mov_col_count: number;
      item_col_count: number;
      has_items: string | null;
      has_months: string | null;
      has_hash_idx: string | null;
      has_recalc_fn: string | null;
      has_audit_fn: string | null;
      has_deleted_tbl: string | null;
    }[]
  >`
    SELECT
      (
        SELECT count(*)::int
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sheet_hk_movements'
          AND column_name IN ('movement_kind', 'vhp_source_hash', 'vhp_doc_no', 'vhp_delivery_note', 'vhp_supplier')
      ) AS mov_col_count,
      (
        SELECT count(*)::int
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sheet_hk_items'
          AND column_name IN ('total_transfer_in', 'total_transfer_out')
      ) AS item_col_count,
      to_regclass('public.sheet_hk_items')::text AS has_items,
      to_regclass('public.sheet_hk_months')::text AS has_months,
      to_regclass('public.idx_sheet_hk_movements_vhp_hash')::text AS has_hash_idx,
      to_regprocedure('public.recalc_web_stock_month(uuid,text,date)')::text AS has_recalc_fn,
      to_regprocedure('public._append_sheet_audit_log(uuid,text,text,text,text,text,text,text,text,text,text,jsonb,jsonb,text)')::text AS has_audit_fn,
      to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl
  `;
  const sc = schemaCheck[0];
  const ready =
    (sc?.mov_col_count ?? 0) >= 5 &&
    (sc?.item_col_count ?? 0) >= 2 &&
    Boolean(sc?.has_items) &&
    Boolean(sc?.has_months) &&
    Boolean(sc?.has_hash_idx) &&
    Boolean(sc?.has_recalc_fn) &&
    Boolean(sc?.has_audit_fn);
  if (!ready) {
    return { posted: 0, skippedSchemaNotReady: true };
  }
  const hasDeletedItemsTable = Boolean(sc?.has_deleted_tbl);

  // Muat peta tambahan gudang VHP dari env dan (jika kolom tersedia) dari property_settings.vhp_store_mapping.
  let customMapping: Record<string, WebStockStore> = parseVhpStoreMapping(process.env.VHP_STORE_MAPPING_JSON);
  const propMapCol = await tx.$queryRaw<{ has_col: boolean }[]>`
    SELECT exists (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'property_settings'
        AND column_name = 'vhp_store_mapping'
    ) AS has_col
  `;
  if (propMapCol[0]?.has_col) {
    const mapRows = await tx.$queryRaw<{ vhp_store_mapping: unknown }[]>`
      SELECT vhp_store_mapping
      FROM public.property_settings
      WHERE property_id = ${propertyId}::uuid
      LIMIT 1
    `;
    const dbMap = parseVhpStoreMapping(mapRows[0]?.vhp_store_mapping);
    customMapping = { ...customMapping, ...dbMap };
  }

  const candidates = extractPhysicalVhpInventoryInputs(stream, periodStart, periodEnd, customMapping);
  if (candidates.length === 0) {
    return { posted: 0, skippedSchemaNotReady: false };
  }

  // Kelompokkan per (store, periodMonth) lalu urutkan deterministik untuk mencegah deadlock advisory lock.
  const grouped = new Map<string, { store: WebStockStore; periodMonth: string; items: typeof candidates }>();
  for (const c of candidates) {
    const key = `${c.store}|${c.periodMonth}`;
    let g = grouped.get(key);
    if (!g) {
      g = { store: c.store, periodMonth: c.periodMonth, items: [] };
      grouped.set(key, g);
    }
    g.items.push(c);
  }
  const orderedGroups = [...grouped.values()].sort(
    (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
  );

  let totalPosted = 0;
  for (const group of orderedGroups) {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${group.store}:${propertyId}`}))
    `;

    const monthRows = await tx.$queryRaw<{ input_mode: string }[]>`
      SELECT input_mode
      FROM public.sheet_hk_months
      WHERE property_id = ${propertyId}::uuid
        AND store = ${group.store}
        AND period_month = ${group.periodMonth}::date
    `;
    const existingMode = monthRows[0]?.input_mode ?? null;
    if (existingMode !== null && existingMode !== "web") {
      // Jangan pernah menulis ke bulan arsip Google Sheet yang terkunci.
      continue;
    }
    if (existingMode === null) {
      const fnCheck = await tx.$queryRaw<{ has_fn: string | null }[]>`
        SELECT to_regprocedure('public._ensure_web_stock_month_internal(uuid,text,date,text,text)')::text AS has_fn
      `;
      if (!fnCheck[0]?.has_fn) continue;
      await tx.$executeRaw`
        SELECT public._ensure_web_stock_month_internal(
          ${propertyId}::uuid,
          ${group.store},
          ${group.periodMonth}::date,
          ${`Pembukaan otomatis bulan stok saat sinkron Receiving VHP (${group.store})`},
          'system:vhp-receiving'
        )
      `;
    }

    let groupInserted = 0;
    for (const c of group.items) {
      const existingItem = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id
        FROM public.sheet_hk_items
        WHERE property_id = ${propertyId}::uuid
          AND store = ${group.store}
          AND period_month = ${group.periodMonth}::date
          AND item_code = ${c.itemCode}
        LIMIT 1
      `;
      if (existingItem.length === 0) {
        await tx.$executeRaw`
          INSERT INTO public.sheet_hk_items (
            property_id, store, period_month, row_no, item_code, item_name, unit,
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
            ${c.itemCode},
            ${c.itemName},
            ${c.unit},
            0, 0, 0, 0, 0, 0,
            ${c.unitPrice}::numeric,
            ${c.unitPrice}::numeric,
            NULL,
            1,
            false,
            false,
            false
          )
          ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
        `;
        if (hasDeletedItemsTable) {
          await tx.$executeRaw`
            DELETE FROM public.sheet_hk_deleted_items
            WHERE property_id = ${propertyId}::uuid
              AND store = ${group.store}
              AND period_month = ${group.periodMonth}::date
              AND item_code = ${c.itemCode}
          `;
        }
      }

      const noteParts = [c.docNo ? `Dok: ${c.docNo}` : null, c.supplier ? `Supplier: ${c.supplier}` : null].filter(Boolean);
      const noteText = noteParts.length > 0 ? noteParts.join(" | ").slice(0, 300) : "Receiving VHP otomatis";

      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO public.sheet_hk_movements (
          property_id, store, period_month, movement_date, item_code, day,
          qty_in, qty_out, location, note, created_by,
          movement_kind, vhp_doc_no, vhp_delivery_note, vhp_supplier, vhp_source_hash
        )
        VALUES (
          ${propertyId}::uuid,
          ${group.store},
          ${group.periodMonth}::date,
          ${c.movementDate}::date,
          ${c.itemCode},
          ${c.day}::smallint,
          ${c.qty}::numeric,
          NULL,
          NULL,
          ${noteText},
          NULL,
          'in_vhp',
          ${c.docNo},
          ${c.deliveryNote},
          ${c.supplier},
          ${c.sourceHash}
        )
        ON CONFLICT (property_id, store, vhp_source_hash) WHERE vhp_source_hash IS NOT NULL
        DO NOTHING
        RETURNING id::text AS id
      `;
      if (inserted.length > 0) {
        groupInserted += 1;
        totalPosted += 1;
      }
    }

    if (groupInserted > 0) {
      await tx.$executeRaw`
        SELECT public.recalc_web_stock_month(
          ${propertyId}::uuid,
          ${group.store},
          ${group.periodMonth}::date
        )
      `;
      await tx.$executeRaw`
        SELECT public._append_sheet_audit_log(
          ${propertyId}::uuid,
          'stock',
          ${group.store},
          ${group.periodMonth},
          'vhp_receiving_sync',
          'month',
          ${group.periodMonth},
          NULL,
          ${`Receiving VHP ${periodStart} s.d. ${periodEnd}`},
          ${`Sinkron otomatis ${groupInserted} baris Receiving VHP ke Daily Inventory (${group.store})`},
          ${`Sinkron otomatis Receiving VHP ${periodStart} s.d. ${periodEnd}`},
          NULL,
          ${JSON.stringify({ posted_rows: groupInserted, period_start: periodStart, period_end: periodEnd })}::jsonb,
          'system:vhp-receiving'
        )
      `;
    }
  }

  return { posted: totalPosted, skippedSchemaNotReady: false };
}

async function persistPnlStream(
  tx: Prisma.TransactionClient,
  propertyId: string,
  pnl: PnlStream,
): Promise<void> {
  // 1. Upsert status tutup buku per bulan secara idempoten.
  for (const ms of pnl.month_statuses) {
    await tx.$executeRaw`
      INSERT INTO public.vhp_pnl_month_status (
        property_id, period_month, status,
        has_close_month, has_out_to_gl, has_jv_inv, has_rcv_to_gl, has_payroll,
        accounting_close_date, inventory_gl_date, rcv_gl_date, data_through,
        version, synced_at
      )
      VALUES (
        ${propertyId}::uuid,
        ${ms.period_month},
        ${ms.status},
        ${ms.has_close_month},
        ${ms.has_out_to_gl},
        ${ms.has_jv_inv},
        ${ms.has_rcv_to_gl},
        ${ms.has_payroll},
        ${ms.accounting_close_date ?? null}::date,
        ${ms.inventory_gl_date ?? null}::date,
        ${ms.rcv_gl_date ?? null}::date,
        ${ms.data_through ?? null}::date,
        1,
        now()
      )
      ON CONFLICT (property_id, period_month) DO UPDATE SET
        status = EXCLUDED.status,
        has_close_month = EXCLUDED.has_close_month,
        has_out_to_gl = EXCLUDED.has_out_to_gl,
        has_jv_inv = EXCLUDED.has_jv_inv,
        has_rcv_to_gl = EXCLUDED.has_rcv_to_gl,
        has_payroll = EXCLUDED.has_payroll,
        accounting_close_date = EXCLUDED.accounting_close_date,
        inventory_gl_date = EXCLUDED.inventory_gl_date,
        rcv_gl_date = EXCLUDED.rcv_gl_date,
        data_through = EXCLUDED.data_through,
        version = public.vhp_pnl_month_status.version + 1,
        synced_at = now()
    `;
  }

  // 2. Ganti baris fakta secara penuh untuk setiap bulan yang dikirim (mencegah baris hantu bila semua voucher/stock-out
  //    dibatalkan menjadi 0 baris), serta bersihkan stock_out/store_transfer lama pada bulan yang sudah tutup buku.
  const replaceKeys = new Set<string>();
  for (const e of pnl.entries) {
    replaceKeys.add(`${e.period_month}|${e.source_kind}`);
  }
  for (const ms of pnl.month_statuses) {
    if (ms.has_close_month) {
      replaceKeys.add(`${ms.period_month}|closed_gl`);
      replaceKeys.add(`${ms.period_month}|stock_out`);
      replaceKeys.add(`${ms.period_month}|store_transfer`);
    } else {
      replaceKeys.add(`${ms.period_month}|gl_journal`);
      replaceKeys.add(`${ms.period_month}|stock_out`);
      replaceKeys.add(`${ms.period_month}|store_transfer`);
    }
  }
  for (const key of replaceKeys) {
    const [periodMonth, sourceKind] = key.split("|");
    await tx.$executeRaw`
      DELETE FROM public.vhp_pnl_entries
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${periodMonth}
        AND source_kind = ${sourceKind}
    `;
  }

  // 3. Sisipkan baris P&L terbaru secara chunked.
  const rows: PnlEntryInput[] = pnl.entries;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const batch = rows.slice(i, i + INSERT_CHUNK);
    const values = batch.map(
      (r) =>
        Prisma.sql`(
          ${propertyId}::uuid,
          ${r.period_month},
          ${r.entry_date}::date,
          ${r.source_kind},
          ${r.jtype}::integer,
          ${r.dept_no}::integer,
          ${r.dept_name},
          ${r.fs_type}::integer,
          ${r.fibukonto},
          ${r.account_name},
          ${r.outlet_hint ?? null},
          ${r.amount}::numeric,
          now()
        )`,
    );
    await tx.$executeRaw`
      INSERT INTO public.vhp_pnl_entries (
        property_id, period_month, entry_date, source_kind, jtype,
        dept_no, dept_name, fs_type, fibukonto, account_name, outlet_hint, amount, synced_at
      )
      VALUES ${Prisma.join(values)}
    `;
  }
}

async function upsertSyncStateRow(
  tx: Prisma.TransactionClient,
  input: {
    propertyId: string;
    stream: VhpStreamName;
    status: "ok" | "partial" | "error";
    businessDate: string | null;
    periodStart: string | null;
    periodEnd: string | null;
    contentHash: string;
    changed?: boolean;
    summary: Record<string, unknown>;
    error: string | null;
    expectedVersion?: number;
    forceHistoricalBackfill?: boolean;
  },
): Promise<{ ok: true; version: number; stateChanged: boolean } | { ok: false; currentVersion: number }> {
  const existing = await tx.$queryRaw<
    {
      version: number;
      status: string;
      business_date: string | null;
      period_start: string | null;
      period_end: string | null;
      content_hash: string | null;
      summary: Record<string, unknown> | null;
      error: string | null;
    }[]
  >`
    SELECT version::int AS version,
           status,
           business_date::text,
           period_start::text,
           period_end::text,
           content_hash,
           summary,
           error
    FROM public.vhp_cloud_sync_state
    WHERE property_id = ${input.propertyId}::uuid AND stream = ${input.stream}
    FOR UPDATE
  `;

  const row = existing[0];
  const currentVersion = row?.version ?? 0;
  if (isExpectedVersionMismatch(currentVersion, input.expectedVersion)) {
    return { ok: false, currentVersion };
  }

  const summaryJson = JSON.stringify(input.summary);
  if (currentVersion === 0) {
    const effectiveChanged = input.changed ?? true;
    await tx.$executeRaw`
      INSERT INTO public.vhp_cloud_sync_state (
        property_id, stream, source, status, business_date, period_start, period_end,
        content_hash, last_synced_at, last_changed_at, summary, error, version, created_at, updated_at
      )
      VALUES (
        ${input.propertyId}::uuid,
        ${input.stream},
        ${VHP_CLOUD_PROVENANCE},
        ${input.status},
        ${input.businessDate}::date,
        ${input.periodStart}::date,
        ${input.periodEnd}::date,
        ${input.contentHash},
        now(),
        CASE WHEN ${effectiveChanged} THEN now() ELSE NULL END,
        ${summaryJson}::jsonb,
        ${input.error},
        1,
        now(),
        now()
      )
    `;
    return { ok: true, version: 1, stateChanged: true };
  }

  // Backfill periode historis (periodEnd lebih lama dari head aktif) tidak boleh memundurkan
  // period_end / content_hash / latest_audit_date yang sudah melangkah lebih maju.
  const prevStatus = row?.status ?? null;
  const prevPeriodStart = row?.period_start ? row.period_start.slice(0, 10) : null;
  const prevPeriodEnd = row?.period_end ? row.period_end.slice(0, 10) : null;
  const prevBusinessDate = row?.business_date ? row.business_date.slice(0, 10) : null;
  const prevError = row?.error ?? null;
  const isOlderPeriod = Boolean(prevPeriodEnd && input.periodEnd && input.periodEnd < prevPeriodEnd);
  // Stream pnl selalu membawa snapshot penuh tahun fiskal + bulan terbuka (forceHistoricalBackfill === false),
  // sehingga content_hash dan summary wajib tetap diperbarui tanpa memundurkan period_start/period_end head aktif.
  const isHistoricalBackfill =
    input.forceHistoricalBackfill === false ? false : Boolean(input.forceHistoricalBackfill || isOlderPeriod);
  const preserveHeadPeriod = isHistoricalBackfill || isOlderPeriod;
  const nextBusinessDate =
    input.businessDate && prevBusinessDate
      ? input.businessDate > prevBusinessDate
        ? input.businessDate
        : prevBusinessDate
      : input.businessDate ?? prevBusinessDate;

  const effectiveStatus = isHistoricalBackfill ? (row?.status ?? input.status) : input.status;
  const effectivePeriodStart = preserveHeadPeriod ? prevPeriodStart : input.periodStart;
  const effectivePeriodEnd = preserveHeadPeriod ? prevPeriodEnd : input.periodEnd;
  const effectiveContentHash = isHistoricalBackfill ? (row?.content_hash ?? input.contentHash) : input.contentHash;
  const existingSummary = row?.summary && typeof row.summary === "object" ? row.summary : {};
  const existingBackfill =
    existingSummary.last_backfill && typeof existingSummary.last_backfill === "object"
      ? (existingSummary.last_backfill as Record<string, unknown>)
      : null;
  const sameBackfillPeriod = Boolean(
    existingBackfill &&
      existingBackfill.period_start === input.periodStart &&
      existingBackfill.period_end === input.periodEnd,
  );
  const nextBackfill: Record<string, unknown> = {
    ...(sameBackfillPeriod ? existingBackfill : {}),
    period_start: input.periodStart,
    period_end: input.periodEnd,
    synced_at: new Date().toISOString(),
  };
  if (typeof input.summary.receiving_hash === "string") {
    nextBackfill.receiving_hash = input.summary.receiving_hash;
  }
  if (typeof input.summary.receiving_source === "string") {
    nextBackfill.receiving_source = input.summary.receiving_source;
  }
  if (typeof input.summary.gl_posted === "boolean") {
    nextBackfill.gl_posted = input.summary.gl_posted;
  }
  if (typeof input.summary.fo_fingerprint === "string") {
    nextBackfill.fo_fingerprint = input.summary.fo_fingerprint;
  }
  const preservedBackfill = existingBackfill ? { last_backfill: existingBackfill } : {};
  const effectiveSummary = isHistoricalBackfill
    ? {
        ...existingSummary,
        last_backfill: nextBackfill,
      }
    : {
        ...preservedBackfill,
        ...input.summary,
      };
  const effectiveSummaryJson = JSON.stringify(effectiveSummary);
  const rowStateChanged = isHistoricalBackfill
    ? false
    : prevStatus !== effectiveStatus ||
      prevBusinessDate !== nextBusinessDate ||
      prevPeriodStart !== effectivePeriodStart ||
      prevPeriodEnd !== effectivePeriodEnd ||
      prevError !== input.error ||
      canonicalJson(stripBackfillMetadata(existingSummary)) !== canonicalJson(stripBackfillMetadata(effectiveSummary));
  const effectiveChanged = input.changed ?? rowStateChanged;

  const updated = await tx.$queryRaw<{ version: number }[]>`
    UPDATE public.vhp_cloud_sync_state
    SET status = ${effectiveStatus},
        business_date = COALESCE(${nextBusinessDate}::date, business_date),
        period_start = COALESCE(${effectivePeriodStart}::date, period_start),
        period_end = COALESCE(${effectivePeriodEnd}::date, period_end),
        content_hash = ${effectiveContentHash},
        last_synced_at = now(),
        last_changed_at = CASE WHEN ${effectiveChanged} THEN now() ELSE last_changed_at END,
        summary = ${effectiveSummaryJson}::jsonb,
        error = ${input.error},
        version = version + 1,
        updated_at = now()
    WHERE property_id = ${input.propertyId}::uuid
      AND stream = ${input.stream}
      AND version = ${currentVersion}
    RETURNING version::int AS version
  `;

  if (updated.length === 0) {
    return { ok: false, currentVersion };
  }
  return { ok: true, version: updated[0].version, stateChanged: rowStateChanged };
}

/**
 * Menyimpan stream baca-saja VHP Cloud secara atomik, idempoten, dan dilindungi OCC
 * ke tabel operasional `weekly_*` + `vhp_cloud_sync_state` tanpa merusak riwayat manual.
 */
export async function ingestVhpCloudPayload(
  payload: VhpCloudIngestPayload,
  defaultPropertyId: string,
  client: PrismaClient = db,
): Promise<VhpCloudIngestResult> {
  const propertyId = payload.property_id ?? defaultPropertyId;
  const contentHash = computePayloadContentHash(payload);
  const operationalHash = computeOperationalContentHash(payload);
  const receivingHash = computeReceivingContentHash(payload);
  const pnlHash = computePnlContentHash(payload);
  const foFingerprint = payload.streams.fo_turnover
    ? computeFoTurnoverFingerprint(payload.streams.fo_turnover)
    : null;
  const fetchedAt = payload.fetched_at ?? new Date().toISOString();
  const { period_start: periodStart, period_end: periodEnd, streams } = payload;

  const warnings: string[] = [];
  const streamsApplied: VhpStreamName[] = [];

  const foParsed = streams.fo_turnover
    ? transformFoTurnoverStream(streams.fo_turnover, periodStart, periodEnd)
    : null;
  if (foParsed?.fatal) {
    return { ok: false, status: 422, error: foParsed.error ?? "Stream fo-turnover tidak valid." };
  }
  if (foParsed) {
    streamsApplied.push("fo-turnover");
    warnings.push(...foParsed.warnings);
  }

  const existingOutletsRows = await client.$queryRaw<{ outlet_name: string }[]>`
    SELECT DISTINCT m.outlet_name
    FROM public.weekly_outlet_metrics m
    INNER JOIN public.weekly_meetings w ON w.id = m.meeting_id
    WHERE w.property_id = ${propertyId}::uuid
  `;
  const knownOutlets = foParsed
    ? foParsed.departments.map((d) => d.departmentName)
    : existingOutletsRows.map((r) => r.outlet_name);

  const posTransformed = streams.pos_journal
    ? transformPosJournalStream(streams.pos_journal, periodStart, periodEnd, knownOutlets)
    : null;
  if (posTransformed) {
    streamsApplied.push("pos-journal");
  }

  const foJournalTransformed = streams.fo_journal
    ? transformFoJournalStream(streams.fo_journal, periodStart, periodEnd, knownOutlets)
    : null;
  if (foJournalTransformed) {
    streamsApplied.push("fo-journal");
  }

  const receivingTransformed = streams.receiving
    ? transformReceivingStream(streams.receiving, periodStart, periodEnd)
    : null;
  if (receivingTransformed) {
    streamsApplied.push("receiving");
    warnings.push(...receivingTransformed.warnings);
  }

  if (streams.occupancy) streamsApplied.push("occupancy");
  if (streams.finance) streamsApplied.push("finance");
  if (streams.pnl) streamsApplied.push("pnl");

  const hasOperationalData = Boolean(
    foParsed ||
      posTransformed ||
      foJournalTransformed ||
      (receivingTransformed &&
        (receivingTransformed.purchaseRows.length > 0 || receivingTransformed.fullPeriodCovered)),
  );

  // Hitung perbandingan mingguan/periode persis seperti saveWeeklyMeeting.
  const prevRows = await client.$queryRaw<
    {
      id: string;
      meeting_date: string;
      period_start: string;
      period_end: string;
      total_revenue: string;
      total_purchase: string;
      total_inventory: string;
    }[]
  >`
    SELECT id::text, meeting_date::text, period_start::text, period_end::text,
           total_revenue::text, total_purchase::text, total_inventory::text
    FROM public.weekly_meetings
    WHERE property_id = ${propertyId}::uuid AND period_end < ${periodStart}::date
    ORDER BY period_end DESC, (revenue_source IS NOT NULL) DESC, created_at DESC
    LIMIT 1
  `;

  let previousMeeting: PreviousMeetingBaseline | null = null;
  if (prevRows[0]) {
    const prev = prevRows[0];
    const prevOutlets = await client.$queryRaw<{ outlet_name: string; revenue_amount: string }[]>`
      SELECT outlet_name, revenue_amount::text
      FROM public.weekly_outlet_metrics
      WHERE meeting_id = ${prev.id}::uuid
    `;
    const outletRevenues: Record<string, number> = {};
    for (const o of prevOutlets) outletRevenues[o.outlet_name] = Number(o.revenue_amount);
    previousMeeting = {
      meetingDate: prev.meeting_date.slice(0, 10),
      periodStart: prev.period_start.slice(0, 10),
      periodEnd: prev.period_end.slice(0, 10),
      totalRevenue: Number(prev.total_revenue),
      totalPurchase: Number(prev.total_purchase),
      totalInventory: Number(prev.total_inventory),
      outletRevenues,
    };
  }

  const report = hasOperationalData
    ? buildWeeklyComparison({
        periodStart,
        periodEnd,
        foTurnover: foParsed,
        journalRows: foParsed
          ? []
          : [
              ...(posTransformed?.salesLines ?? []).map((r, i) => ({
                lineNo: i + 1,
                saleDate: r.sale_date,
                billNo: r.bill_no ?? "",
                department: r.outlet_name,
                artNo: r.art_no ?? "",
                description: r.description,
                qty: r.qty,
                sales: r.sales_amount,
                payment: r.coupon_amount > 0 ? -r.coupon_amount : 0,
                isComplimentary: r.coupon_amount > 0,
              })),
              ...(foJournalTransformed?.salesLines ?? []).map((r, i) => ({
                lineNo: i + 1,
                saleDate: r.sale_date,
                billNo: r.bill_no ?? "",
                department: r.outlet_name,
                artNo: r.art_no ?? "",
                description: r.description,
                qty: 0,
                sales: r.sales_amount,
                payment: 0,
                isComplimentary: false,
              })),
            ],
        knownOutlets,
        purchaseRows: receivingTransformed?.purchaseRows ?? [],
        inventoryResult: null,
        previousMeeting,
      })
    : null;

  const counts = {
    outlets: report?.outlets.length ?? 0,
    posSalesLines: posTransformed?.salesLines.length ?? 0,
    foSalesLines: foJournalTransformed?.salesLines.length ?? 0,
    purchaseLines: receivingTransformed?.purchaseRows.length ?? 0,
    excludedFixedAssets: receivingTransformed?.excludedFixedAssets ?? 0,
    ...(streams.pnl ? { pnlEntries: streams.pnl.entries.length } : {}),
  };

  if (payload.dry_run) {
    const existingAll = await client.$queryRaw<{ version: number }[]>`
      SELECT version::int AS version
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    const curVer = existingAll[0]?.version ?? 0;
    if (isExpectedVersionMismatch(curVer, payload.expected_version)) {
      return {
        ok: false,
        status: 409,
        error: `OCC Conflict (409): versi sinkronisasi saat ini ${curVer}, bukan ${payload.expected_version}.`,
        currentVersion: curVer,
      };
    }
    return {
      ok: true,
      status: 200,
      propertyId,
      source: VHP_CLOUD_PROVENANCE,
      version: curVer,
      contentHash,
      idempotentHit: false,
      dryRun: true,
      meetingId: null,
      replacedMeetings: 0,
      streamsApplied,
      counts,
      warnings,
    };
  }

  try {
    return await client.$transaction(
      async (tx) => {
        const prevState = await tx.$queryRaw<
          {
            version: number;
            status: string;
            business_date: string | null;
            period_start: string | null;
            period_end: string | null;
            content_hash: string | null;
            summary: Record<string, unknown> | null;
            error: string | null;
          }[]
        >`
          SELECT version::int AS version, status, business_date::text, period_start::text, period_end::text, content_hash, summary, error
          FROM public.vhp_cloud_sync_state
          WHERE property_id = ${propertyId}::uuid AND stream = 'all'
          FOR UPDATE
        `;
        const curVersion = prevState[0]?.version ?? 0;
        if (isExpectedVersionMismatch(curVersion, payload.expected_version)) {
          throw new OccConflictError(
            `OCC Conflict (409): versi sinkronisasi saat ini ${curVersion}, bukan ${payload.expected_version}.`,
            curVersion,
          );
        }

        const prevHeadPeriodEnd = prevState[0]?.period_end ? prevState[0].period_end.slice(0, 10) : null;
        const isHistoricalPeriod = Boolean(prevHeadPeriodEnd && periodEnd < prevHeadPeriodEnd);
        const isSameContent = !isHistoricalPeriod && prevState[0]?.content_hash === contentHash;
        const prevOperationalHash =
          typeof prevState[0]?.summary?.operational_hash === "string"
            ? prevState[0].summary.operational_hash
            : null;
        const prevReceivingHash =
          typeof prevState[0]?.summary?.receiving_hash === "string"
            ? prevState[0].summary.receiving_hash
            : null;
        const prevLastBackfill =
          prevState[0]?.summary?.last_backfill && typeof prevState[0].summary.last_backfill === "object"
            ? (prevState[0].summary.last_backfill as Record<string, unknown>)
            : null;
        const prevBackfillReceivingHash =
          prevLastBackfill &&
          prevLastBackfill.period_start === periodStart &&
          prevLastBackfill.period_end === periodEnd &&
          typeof prevLastBackfill.receiving_hash === "string"
            ? prevLastBackfill.receiving_hash
            : null;
        const isReceivingOnlyOp = Boolean(!foParsed && !posTransformed && !foJournalTransformed && receivingHash);
        const isSameOperational = isReceivingOnlyOp
          ? isHistoricalPeriod
            ? Boolean(prevBackfillReceivingHash && prevBackfillReceivingHash === receivingHash)
            : Boolean(prevReceivingHash && prevReceivingHash === receivingHash)
          : !isHistoricalPeriod &&
            Boolean(operationalHash && prevOperationalHash === operationalHash) &&
            (!receivingHash || prevReceivingHash === receivingHash);
        let meetingId: string | null = null;
        let replacedMeetings = 0;

        if (hasOperationalData && report && !isSameContent && !isSameOperational) {
          const exportedAtIso = resolveExportedAtIso(fetchedAt, periodEnd, payload.business_date);
          const hasPurchases = Boolean(receivingTransformed && receivingTransformed.purchaseRows.length > 0);
          const fullPeriodCovered = Boolean(receivingTransformed?.fullPeriodCovered);
          const revFilename = foParsed ? streamFilename("fo-turnover", periodStart, periodEnd) : NO_FILE;
          const purFilename =
            receivingTransformed
              ? (resolveVhpPurchaseFilename(periodStart, periodEnd, receivingTransformed) ?? NO_FILE)
              : NO_FILE;
          const jnlFilename = posTransformed ? streamFilename("pos-journal", periodStart, periodEnd) : null;
          const foJnlFilename = foJournalTransformed ? streamFilename("fo-journal", periodStart, periodEnd) : null;
          const revenueSource = foParsed ? "fo" : posTransformed ? "journal" : null;
          const revenueOpenDay = foParsed?.lastDayLodging === 0;
          const provenanceNote = JSON.stringify({
            source: VHP_CLOUD_PROVENANCE,
            business_date: payload.business_date ?? null,
            streams: streamsApplied,
            content_hash: contentHash,
          });
          const title = `VHP Cloud Auto-Sync ${periodStart} s.d. ${periodEnd}`;

          // Pada smart-pulse khusus receiving, perbarui baris VHP Cloud yang sudah ada untuk periode persis sama
          // secara in-place agar tidak melahirkan baris weekly_meetings duplikat ber-total_revenue = 0.
          const existingVhpPeriod =
            isReceivingOnlyOp && (hasPurchases || fullPeriodCovered)
              ? await tx.$queryRaw<{ id: string; total_revenue: string }[]>`
                  SELECT id::text AS id, total_revenue::text AS total_revenue
                  FROM public.weekly_meetings
                  WHERE property_id = ${propertyId}::uuid
                    AND period_start = ${periodStart}::date
                    AND period_end = ${periodEnd}::date
                    AND (
                      revenue_filename LIKE ${`${VHP_CLOUD_PROVENANCE}:%`}
                      OR purchase_filename LIKE ${`${VHP_CLOUD_PROVENANCE}:%`}
                    )
                  ORDER BY (revenue_source IS NOT NULL) DESC, created_at DESC
                  LIMIT 1
                `
              : [];

          if (existingVhpPeriod[0] && receivingTransformed) {
            meetingId = existingVhpPeriod[0].id;
            const existingRev = Number(existingVhpPeriod[0].total_revenue ?? 0);
            const purPct = existingRev > 0 ? Math.round((report.totalPurchase / existingRev) * 10000) / 100 : 0;

            await tx.$executeRaw`
              UPDATE public.weekly_meetings
              SET purchase_filename = ${purFilename},
                  purchase_exported_at = ${exportedAtIso}::timestamptz,
                  total_purchase = ${report.totalPurchase}::numeric,
                  purchase_to_revenue_pct = ${purPct}::numeric,
                  version = version + 1
              WHERE id = ${meetingId}::uuid
                AND property_id = ${propertyId}::uuid
            `;
            await tx.$executeRaw`DELETE FROM public.weekly_purchase_suppliers WHERE meeting_id = ${meetingId}::uuid`;
            await tx.$executeRaw`DELETE FROM public.weekly_purchase_items WHERE meeting_id = ${meetingId}::uuid`;
            // Hapus baris pembelian lama milik meeting VHP Cloud ini sendiri agar tanggal yang dibatalkan tidak yatim,
            // lalu bersihkan tanggal yang tergantikan pada meeting lain (seluruh rentang jika fullPeriodCovered,
            // atau hanya coveredDates untuk payload parsial lama).
            await tx.$executeRaw`
              DELETE FROM public.weekly_purchase_lines
              WHERE property_id = ${propertyId}::uuid
                AND meeting_id = ${meetingId}::uuid
            `;
            if (fullPeriodCovered) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_purchase_lines
                WHERE property_id = ${propertyId}::uuid
                  AND meeting_id <> ${meetingId}::uuid
                  AND receive_date >= ${periodStart}::date
                  AND receive_date <= ${periodEnd}::date
              `;
            } else if (receivingTransformed.coveredDates.length > 0) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_purchase_lines
                WHERE property_id = ${propertyId}::uuid
                  AND meeting_id <> ${meetingId}::uuid
                  AND receive_date = ANY(${receivingTransformed.coveredDates}::date[])
              `;
            }

            if (report.suppliers.length > 0) {
              const vals = report.suppliers.map(
                (s) =>
                  Prisma.sql`(${meetingId}::uuid, ${s.supplierName}, ${s.purchaseAmount}::numeric, ${s.lineCount}::int)`,
              );
              await tx.$executeRaw`
                INSERT INTO public.weekly_purchase_suppliers (meeting_id, supplier_name, purchase_amount, line_count)
                VALUES ${Prisma.join(vals)}
              `;
            }
            if (report.topPurchaseItems.length > 0) {
              const vals = report.topPurchaseItems.map(
                (it) =>
                  Prisma.sql`(${meetingId}::uuid, ${it.ingredientCode}, ${it.description}, ${it.unit}, ${it.totalQty}::numeric, ${it.totalAmount}::numeric)`,
              );
              await tx.$executeRaw`
                INSERT INTO public.weekly_purchase_items (meeting_id, ingredient_code, description, unit, total_qty, total_amount)
                VALUES ${Prisma.join(vals)}
              `;
            }
            if (receivingTransformed.purchaseRows.length > 0) {
              const purchaseLines = receivingTransformed.purchaseRows.map((r) => ({
                receive_date: r.businessDate,
                supplier_name: r.supplier?.trim() || "Supplier Tidak Tercatat",
                art_no: r.ingredientCode || null,
                description: r.description,
                unit: r.unit || null,
                qty: r.qty,
                amount: r.value ?? r.price * r.qty,
              }));
              await insertPurchaseLinesChunked(tx, propertyId, meetingId, purchaseLines);
            }
          } else {
          const inserted = await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO public.weekly_meetings (
              property_id, meeting_date, period_start, period_end, title, notes,
              revenue_filename, purchase_filename, inventory_filename, journal_filename,
              revenue_source, revenue_exported_at, revenue_open_day,
              journal_exported_at, purchase_exported_at,
              fo_journal_filename, fo_journal_exported_at,
              total_revenue, total_purchase, total_inventory,
              purchase_to_revenue_pct, inventory_to_revenue_ratio, has_outlet_inventory,
              version, created_by
            )
            VALUES (
              ${propertyId}::uuid,
              ${periodEnd}::date,
              ${periodStart}::date,
              ${periodEnd}::date,
              ${title},
              ${provenanceNote},
              ${revFilename},
              ${purFilename},
              ${NO_FILE},
              ${jnlFilename},
              ${revenueSource},
              ${foParsed ? exportedAtIso : null}::timestamptz,
              ${revenueOpenDay},
              ${posTransformed ? exportedAtIso : null}::timestamptz,
              ${hasPurchases || fullPeriodCovered ? exportedAtIso : null}::timestamptz,
              ${foJnlFilename},
              ${foJournalTransformed ? exportedAtIso : null}::timestamptz,
              ${report.totalRevenue}::numeric,
              ${report.totalPurchase}::numeric,
              0::numeric,
              ${report.purchaseToRevenuePct}::numeric,
              0::numeric,
              false,
              1,
              NULL
            )
            RETURNING id::text AS id
          `;
          meetingId = inserted[0].id;

          if (report.outlets.length > 0) {
            const vals = report.outlets.map((o) => {
              const nett = foParsed?.departments.find((d) => d.departmentName === o.outletName)?.mtdNett ?? null;
              return Prisma.sql`(
                ${meetingId}::uuid,
                ${o.outletName},
                ${o.revenueAmount}::numeric,
                ${nett}::numeric,
                ${o.revenueQty}::numeric,
                ${o.revenueSharePct}::numeric,
                NULL
              )`;
            });
            await tx.$executeRaw`
              INSERT INTO public.weekly_outlet_metrics (
                meeting_id, outlet_name, revenue_amount, revenue_nett, revenue_qty, revenue_share_pct, inventory_amount
              )
              VALUES ${Prisma.join(vals)}
            `;
          }

          if (report.suppliers.length > 0) {
            const vals = report.suppliers.map(
              (s) =>
                Prisma.sql`(${meetingId}::uuid, ${s.supplierName}, ${s.purchaseAmount}::numeric, ${s.lineCount}::int)`,
            );
            await tx.$executeRaw`
              INSERT INTO public.weekly_purchase_suppliers (meeting_id, supplier_name, purchase_amount, line_count)
              VALUES ${Prisma.join(vals)}
            `;
          }

          if (report.topPurchaseItems.length > 0) {
            const vals = report.topPurchaseItems.map(
              (it) =>
                Prisma.sql`(${meetingId}::uuid, ${it.ingredientCode}, ${it.description}, ${it.unit}, ${it.totalQty}::numeric, ${it.totalAmount}::numeric)`,
            );
            await tx.$executeRaw`
              INSERT INTO public.weekly_purchase_items (meeting_id, ingredient_code, description, unit, total_qty, total_amount)
              VALUES ${Prisma.join(vals)}
            `;
          }

          if (foParsed) {
            const foItems = foParsed.departments.flatMap((d) =>
              (d.articles ?? []).map((a) => ({
                outlet_name: d.departmentName,
                art_no: a.artNo,
                description: a.description,
                total_qty: 0,
                total_amount: a.mtdGros,
              })),
            );
            for (let i = 0; i < foItems.length; i += INSERT_CHUNK) {
              const batch = foItems.slice(i, i + INSERT_CHUNK);
              const vals = batch.map(
                (it) =>
                  Prisma.sql`(${meetingId}::uuid, ${it.outlet_name}, ${it.art_no}, ${it.description}, ${it.total_qty}::numeric, ${it.total_amount}::numeric)`,
              );
              await tx.$executeRaw`
                INSERT INTO public.weekly_outlet_items (meeting_id, outlet_name, art_no, description, total_qty, total_amount)
                VALUES ${Prisma.join(vals)}
              `;
            }
          }

          if (posTransformed && posTransformed.salesLines.length > 0) {
            await insertSalesLinesChunked(tx, propertyId, meetingId, posTransformed.salesLines);
          }
          if (foJournalTransformed && foJournalTransformed.salesLines.length > 0) {
            await insertSalesLinesChunked(tx, propertyId, meetingId, foJournalTransformed.salesLines);
          }
          if (hasPurchases && receivingTransformed) {
            const purchaseLines = receivingTransformed.purchaseRows.map((r) => ({
              receive_date: r.businessDate,
              supplier_name: r.supplier?.trim() || "Supplier Tidak Tercatat",
              art_no: r.ingredientCode || null,
              description: r.description,
              unit: r.unit || null,
              qty: r.qty,
              amount: r.value ?? r.price * r.qty,
            }));
            await insertPurchaseLinesChunked(tx, propertyId, meetingId, purchaseLines);
          }

          // Penggantian baris harian secara ketat pada rentang tanggal yang disinkronkan (tanpa menyentuh riwayat Jan–Okt).
          if (posTransformed && streams.pos_journal) {
            const posFrom = streams.pos_journal.date_from > periodStart ? streams.pos_journal.date_from : periodStart;
            const posTo = streams.pos_journal.date_to < periodEnd ? streams.pos_journal.date_to : periodEnd;
            await tx.$executeRaw`
              DELETE FROM public.weekly_sales_lines
              WHERE property_id = ${propertyId}::uuid
                AND meeting_id <> ${meetingId}::uuid
                AND source = 'pos'
                AND sale_date >= ${posFrom}::date
                AND sale_date <= ${posTo}::date
            `;
          }
          if (foJournalTransformed && streams.fo_journal) {
            const foFrom = streams.fo_journal.date_from > periodStart ? streams.fo_journal.date_from : periodStart;
            const foTo = streams.fo_journal.date_to < periodEnd ? streams.fo_journal.date_to : periodEnd;
            await tx.$executeRaw`
              DELETE FROM public.weekly_sales_lines
              WHERE property_id = ${propertyId}::uuid
                AND meeting_id <> ${meetingId}::uuid
                AND source = 'fo'
                AND sale_date >= ${foFrom}::date
                AND sale_date <= ${foTo}::date
            `;
          }
          const vhpPrefix = `${VHP_CLOUD_PROVENANCE}:%`;
          const priorVhpMeetings = await tx.$queryRaw<
            {
              id: string;
              revenue_filename: string | null;
              journal_filename: string | null;
              purchase_filename: string | null;
              fo_journal_filename: string | null;
              inventory_filename: string | null;
            }[]
          >`
            SELECT id::text, revenue_filename, journal_filename, purchase_filename, fo_journal_filename, inventory_filename
            FROM public.weekly_meetings
            WHERE property_id = ${propertyId}::uuid
              AND id <> ${meetingId}::uuid
              AND period_start = ${periodStart}::date
              AND period_end <= ${periodEnd}::date
              AND (
                revenue_filename LIKE ${vhpPrefix}
                OR purchase_filename LIKE ${vhpPrefix}
                OR journal_filename LIKE ${vhpPrefix}
                OR fo_journal_filename LIKE ${vhpPrefix}
              )
          `;
          if ((hasPurchases || fullPeriodCovered) && receivingTransformed) {
            // Hapus baris pembelian lama milik sesi VHP Cloud bulan yang sama agar tanggal yang dibatalkan
            // tidak tertinggal sebagai data hantu, lalu ganti rentang [periodStart, periodEnd] penuh jika
            // fullPeriodCovered=true (atau hanya coveredDates pada payload parsial lama).
            const priorVhpIds = priorVhpMeetings.map((m) => m.id);
            if (priorVhpIds.length > 0) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_purchase_lines
                WHERE property_id = ${propertyId}::uuid
                  AND meeting_id = ANY(${priorVhpIds}::uuid[])
              `;
            }
            if (fullPeriodCovered) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_purchase_lines
                WHERE property_id = ${propertyId}::uuid
                  AND meeting_id <> ${meetingId}::uuid
                  AND receive_date >= ${periodStart}::date
                  AND receive_date <= ${periodEnd}::date
              `;
            } else if (receivingTransformed.coveredDates.length > 0) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_purchase_lines
                WHERE property_id = ${propertyId}::uuid
                  AND meeting_id <> ${meetingId}::uuid
                  AND receive_date = ANY(${receivingTransformed.coveredDates}::date[])
              `;
            }
          }

          // Ganti sesi periode yang persis sama yang sudah dicakup penuh oleh sinkronisasi ini (idempoten),
          // serta ganti sesi VHP Cloud kumulatif bulan berjalan yang lebih pendek (mencegah penumpukan 30 baris/bulan),
          // tanpa pernah menghapus sesi manual yang membawa data inventory spreadsheet ATAU masih memiliki
          // baris weekly_sales_lines / weekly_purchase_lines yang bertahan (mencegah kehilangan data akibat ON DELETE CASCADE).
          const kinds = (m: {
            revenue_filename: string | null;
            journal_filename: string | null;
            purchase_filename: string | null;
            fo_journal_filename: string | null;
          }) => ({
            revenue: Boolean(m.revenue_filename && m.revenue_filename !== NO_FILE),
            journal: Boolean(m.journal_filename && m.journal_filename !== NO_FILE),
            purchase: Boolean(m.purchase_filename && m.purchase_filename !== NO_FILE),
            foJournal: Boolean(m.fo_journal_filename && m.fo_journal_filename !== NO_FILE),
          });
          const hasInventory = (name: string | null) => Boolean(name && name !== NO_FILE);
          const mine = kinds({
            revenue_filename: revFilename,
            journal_filename: jnlFilename,
            purchase_filename: purFilename,
            fo_journal_filename: foJnlFilename,
          });
          const priorVhpSuperseded = priorVhpMeetings
            .filter((m) => {
              if (hasInventory(m.inventory_filename)) return false;
              const mk = kinds(m);
              return (
                Object.entries(mk).every(([k, has]) => !has || mine[k as keyof typeof mine]) ||
                (mine.revenue && mk.revenue)
              );
            })
            .map((m) => m.id);
          const samePeriod = await tx.$queryRaw<
            {
              id: string;
              revenue_filename: string | null;
              journal_filename: string | null;
              purchase_filename: string | null;
              fo_journal_filename: string | null;
              inventory_filename: string | null;
            }[]
          >`
            SELECT id::text, revenue_filename, journal_filename, purchase_filename, fo_journal_filename, inventory_filename
            FROM public.weekly_meetings
            WHERE property_id = ${propertyId}::uuid
              AND id <> ${meetingId}::uuid
              AND period_start = ${periodStart}::date
              AND period_end = ${periodEnd}::date
          `;
          const superseded = samePeriod
            .filter(
              (m) =>
                !hasInventory(m.inventory_filename) &&
                Object.entries(kinds(m)).every(([k, has]) => !has || mine[k as keyof typeof mine]),
            )
            .map((m) => m.id);

          const shorter = await tx.$queryRaw<
            {
              id: string;
              period_start: string;
              period_end: string;
              revenue_filename: string | null;
              journal_filename: string | null;
              purchase_filename: string | null;
              fo_journal_filename: string | null;
              inventory_filename: string | null;
              revenue_exported_at: string | null;
              journal_exported_at: string | null;
              purchase_exported_at: string | null;
              fo_journal_exported_at: string | null;
              revenue_open_day: boolean;
            }[]
          >`
            SELECT id::text, period_start::text, period_end::text,
                   revenue_filename, journal_filename, purchase_filename, fo_journal_filename, inventory_filename,
                   revenue_exported_at::text, journal_exported_at::text, purchase_exported_at::text,
                   fo_journal_exported_at::text, revenue_open_day
            FROM public.weekly_meetings
            WHERE property_id = ${propertyId}::uuid
              AND id <> ${meetingId}::uuid
              AND period_start = ${periodStart}::date
              AND period_end < ${periodEnd}::date
          `;
          const firstPrinted = (days: (string | null | undefined)[]) =>
            days
              .map(printedDay)
              .filter((d): d is string => Boolean(d))
              .sort()[0] ?? null;
          const provisional = supersededProvisional(
            {
              start: periodStart,
              end: periodEnd,
              printed: firstPrinted([exportedAtIso]),
              kinds: mine,
            },
            shorter
              .filter((m) => !hasInventory(m.inventory_filename))
              .map((m) => ({
                id: m.id,
                start: m.period_start.slice(0, 10),
                end: m.period_end.slice(0, 10),
                printed: firstPrinted([m.revenue_exported_at, m.journal_exported_at, m.purchase_exported_at, m.fo_journal_exported_at]),
                kinds: kinds(m),
                open: Boolean(m.revenue_open_day),
              })),
          );

          const candidateDeletes = [...new Set([...priorVhpSuperseded, ...superseded, ...provisional])];
          if (candidateDeletes.length > 0) {
            // Lindungi baris weekly_purchase_lines / weekly_sales_lines yang belum dicakup tanggal RCV To GL
            // dari penghapusan berantai (ON DELETE CASCADE) saat induk weekly_meetings diganti.
            const lineCounts = await tx.$queryRaw<{ id: string; sales_cnt: number; purchase_cnt: number }[]>`
              SELECT m.id::text AS id,
                     (SELECT count(*)::int FROM public.weekly_sales_lines s WHERE s.meeting_id = m.id) AS sales_cnt,
                     (SELECT count(*)::int FROM public.weekly_purchase_lines p WHERE p.meeting_id = m.id) AS purchase_cnt
              FROM public.weekly_meetings m
              WHERE m.property_id = ${propertyId}::uuid
                AND m.id = ANY(${candidateDeletes}::uuid[])
            `;
            const safeToDelete = lineCounts
              .filter((r) => r.sales_cnt === 0 && r.purchase_cnt === 0)
              .map((r) => r.id);
            const preserveWithRemainingLines = mine.revenue
              ? lineCounts.filter((r) => r.sales_cnt > 0 || r.purchase_cnt > 0).map((r) => r.id)
              : [];

            if (safeToDelete.length > 0) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_meetings
                WHERE property_id = ${propertyId}::uuid
                  AND id = ANY(${safeToDelete}::uuid[])
              `;
              replacedMeetings = safeToDelete.length;
            }
            if (preserveWithRemainingLines.length > 0) {
              await tx.$executeRaw`
                DELETE FROM public.weekly_outlet_metrics
                WHERE meeting_id = ANY(${preserveWithRemainingLines}::uuid[])
              `;
              await tx.$executeRaw`
                DELETE FROM public.weekly_outlet_items
                WHERE meeting_id = ANY(${preserveWithRemainingLines}::uuid[])
              `;
              await tx.$executeRaw`
                UPDATE public.weekly_meetings
                SET revenue_filename = ${NO_FILE},
                    revenue_source = NULL,
                    revenue_exported_at = NULL,
                    revenue_open_day = false,
                    journal_filename = CASE WHEN ${mine.journal} THEN NULL ELSE journal_filename END,
                    journal_exported_at = CASE WHEN ${mine.journal} THEN NULL ELSE journal_exported_at END,
                    fo_journal_filename = CASE WHEN ${mine.foJournal} THEN NULL ELSE fo_journal_filename END,
                    fo_journal_exported_at = CASE WHEN ${mine.foJournal} THEN NULL ELSE fo_journal_exported_at END,
                    total_revenue = 0,
                    purchase_to_revenue_pct = 0
                WHERE property_id = ${propertyId}::uuid
                  AND id = ANY(${preserveWithRemainingLines}::uuid[])
              `;
            }
          }
          }
        }

        // Posting fisik Receiving VHP ke Daily Inventory (opsional & tahan-gagal lewat SAVEPOINT agar tidak pernah
        // membatalkan ingest weekly_purchase_lines, dan tetap mem-backfill idempoten saat re-sync pasca migrasi 0112).
        let dailyInventoryPosted = 0;
        if (streams.receiving && streams.receiving.items.length > 0) {
          await tx.$executeRawUnsafe("SAVEPOINT vhp_daily_inv_post");
          try {
            const invRes = await postPhysicalReceivingToDailyInventory(
              tx,
              propertyId,
              streams.receiving,
              periodStart,
              periodEnd,
            );
            dailyInventoryPosted = invRes.posted;
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_daily_inv_post");
          } catch (invErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_daily_inv_post");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_daily_inv_post");
            const msg = invErr instanceof Error ? invErr.message : String(invErr);
            warnings.push(`Posting otomatis Receiving VHP ke Daily Inventory dilewati: ${msg.slice(0, 200)}`);
          }
        }

        let pnlChanged = false;
        if (streams.pnl && pnlHash) {
          const prevPnlState = await tx.$queryRaw<{ content_hash: string | null }[]>`
            SELECT content_hash
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid AND stream = 'pnl'
          `;
          const prevPnlHash = prevPnlState[0]?.content_hash ?? null;
          if (prevPnlHash !== pnlHash) {
            await persistPnlStream(tx, propertyId, streams.pnl);
            pnlChanged = true;
          }
        }

        // Perbarui status per-stream pada vhp_cloud_sync_state (termasuk occupancy, finance & pnl bebas PII)
        const streamSummaries: Array<{
          stream: VhpStreamName;
          status: "ok" | "partial";
          summary: Record<string, unknown>;
        }> = [];
        if (foParsed) {
          streamSummaries.push({
            stream: "fo-turnover",
            status: foParsed.warnings.length > 0 ? "partial" : "ok",
            summary: {
              report_date: streams.fo_turnover!.report_date,
              departments_count: foParsed.departments.length,
              revenue_open_day: foParsed.lastDayLodging === 0,
              warnings_count: foParsed.warnings.length,
              ...(foFingerprint ? { fo_fingerprint: foFingerprint } : {}),
            },
          });
        }
        if (posTransformed) {
          streamSummaries.push({
            stream: "pos-journal",
            status: "ok",
            summary: {
              date_from: streams.pos_journal!.date_from,
              date_to: streams.pos_journal!.date_to,
              rows_ingested: posTransformed.salesLines.length,
              cancellations_applied: posTransformed.cancellationCount,
              excluded_transfers: posTransformed.excludedTransferCount,
            },
          });
        }
        if (foJournalTransformed) {
          streamSummaries.push({
            stream: "fo-journal",
            status: "ok",
            summary: {
              date_from: streams.fo_journal!.date_from,
              date_to: streams.fo_journal!.date_to,
              rows_ingested: foJournalTransformed.salesLines.length,
              cancellations_applied: foJournalTransformed.cancellationCount,
              excluded_transfers: foJournalTransformed.excludedTransferCount,
            },
          });
        }
        if (receivingTransformed) {
          streamSummaries.push({
            stream: "receiving",
            status: receivingTransformed.warnings.length > 0 ? "partial" : "ok",
            summary: {
              date_from: streams.receiving!.date_from ?? periodStart,
              date_to: streams.receiving!.date_to ?? periodEnd,
              min_receive_date: receivingTransformed.coveredDates[0] ?? null,
              max_receive_date: receivingTransformed.coveredDates.at(-1) ?? null,
              inventory_rows: receivingTransformed.purchaseRows.length,
              covered_days: receivingTransformed.coveredDates.length,
              excluded_fixed_assets: receivingTransformed.excludedFixedAssets,
              reconciled: streams.receiving!.summary?.reconciled ?? null,
              receiving_source: receivingTransformed.receivingSource,
              gl_posted: receivingTransformed.glPosted,
              gl_max_date: receivingTransformed.glMaxDate,
              full_period_covered: receivingTransformed.fullPeriodCovered,
              qty_is_physical: receivingTransformed.qtyIsPhysical,
              ...(receivingHash ? { receiving_hash: receivingHash } : {}),
            },
          });
        }
        if (streams.occupancy) {
          streamSummaries.push({
            stream: "occupancy",
            status: "ok",
            summary: {
              pii_masked: true,
              business_date: streams.occupancy.business_date,
              ...streams.occupancy.summary,
              categories: streams.occupancy.categories ?? [],
            },
          });
        }
        if (streams.finance) {
          streamSummaries.push({
            stream: "finance",
            status: "ok",
            summary: {
              pii_masked: true,
              business_date: streams.finance.business_date,
              ar_report_date: streams.finance.ar_report_date ?? null,
              ...streams.finance.summary,
            },
          });
        }
        if (streams.pnl) {
          streamSummaries.push({
            stream: "pnl",
            status: "ok",
            summary: {
              pii_masked: true,
              business_date: streams.pnl.business_date,
              closing_dates: streams.pnl.closing_dates ?? null,
              closed_months: streams.pnl.summary?.closed_months ?? [],
              unclosed_months: streams.pnl.summary?.unclosed_months ?? [],
              total_entries: streams.pnl.entries.length,
              month_status_count: streams.pnl.month_statuses.length,
              ...(pnlHash ? { pnl_hash: pnlHash } : {}),
            },
          });
        }

        const effectiveStatus: "ok" | "partial" = warnings.length > 0 ? "partial" : "ok";
        let anyStreamStateChanged = false;
        for (const item of streamSummaries) {
          const streamRes = await upsertSyncStateRow(tx, {
            propertyId,
            stream: item.stream,
            status: item.status,
            businessDate: payload.business_date ?? null,
            periodStart,
            periodEnd,
            contentHash: item.stream === "pnl" && pnlHash ? pnlHash : contentHash,
            changed: item.stream === "pnl" ? pnlChanged : meetingId !== null ? true : undefined,
            summary: item.summary,
            error: null,
            // Stream pnl selalu mencakup snapshot penuh tahun fiskal aktif + bulan terbuka, bukan backfill satu bulan lama.
            forceHistoricalBackfill: item.stream === "pnl" ? false : isHistoricalPeriod ? true : undefined,
          });
          if (streamRes.ok && streamRes.stateChanged) {
            anyStreamStateChanged = true;
          }
        }

        const prevLatestAudit =
          typeof prevState[0]?.summary?.latest_audit_date === "string"
            ? prevState[0].summary.latest_audit_date
            : null;
        const incomingAudit = streams.fo_turnover?.report_date ?? null;
        const nextLatestAudit = incomingAudit
          ? prevLatestAudit && prevLatestAudit > incomingAudit
            ? prevLatestAudit
            : incomingAudit
          : prevLatestAudit;
        const prevAllBusinessDate = prevState[0]?.business_date ? prevState[0].business_date.slice(0, 10) : null;
        const nextAllBusinessDate =
          payload.business_date && prevAllBusinessDate
            ? payload.business_date > prevAllBusinessDate
              ? payload.business_date
              : prevAllBusinessDate
            : payload.business_date ?? prevAllBusinessDate;
        const prevAllPeriodStart = prevState[0]?.period_start ? prevState[0].period_start.slice(0, 10) : null;
        const prevAllWarnings = Array.isArray(prevState[0]?.summary?.warnings) ? prevState[0].summary.warnings : [];
        const allHeaderChanged =
          curVersion === 0 ||
          prevAllBusinessDate !== nextAllBusinessDate ||
          (!isHistoricalPeriod &&
            (prevState[0]?.status !== effectiveStatus ||
              prevAllPeriodStart !== periodStart ||
              prevHeadPeriodEnd !== periodEnd ||
              prevLatestAudit !== nextLatestAudit ||
              canonicalJson(prevAllWarnings) !== canonicalJson(warnings) ||
              (prevState[0]?.error ?? null) !== null));
        // No-op sejati: 0 mutasi tabel weekly_*, 0 perubahan ringkasan aktif stream (termasuk smart-pulse
        // dengan subset stream lebih kecil maupun backfill historis yang hanya memperbarui last_backfill),
        // serta 0 perubahan status/tanggal/warning pada baris 'all'.
        const isNoOp = meetingId === null && dailyInventoryPosted === 0 && !pnlChanged && !anyStreamStateChanged && !allHeaderChanged;
        const effectiveOperationalHash =
          !isReceivingOnlyOp && operationalHash ? operationalHash : prevOperationalHash;
        const effectiveReceivingHash = streams.receiving !== undefined ? receivingHash : prevReceivingHash;
        const prevFoFingerprint =
          typeof prevState[0]?.summary?.fo_fingerprint === "string"
            ? prevState[0].summary.fo_fingerprint
            : null;
        const effectiveFoFingerprint = foFingerprint ?? prevFoFingerprint;
        // Untuk backfill historis, hanya teruskan hash/fingerprint yang benar-benar berasal dari payload historis ini
        // agar last_backfill bulan lalu tidak pernah tercemari hash milik head bulan berjalan.
        const allSummaryReceivingHash = isHistoricalPeriod ? receivingHash : effectiveReceivingHash;
        const allSummaryFoFingerprint = isHistoricalPeriod ? foFingerprint : effectiveFoFingerprint;
        const prevReceivingSource =
          typeof prevState[0]?.summary?.receiving_source === "string"
            ? prevState[0].summary.receiving_source
            : null;
        const prevGlPosted =
          typeof prevState[0]?.summary?.gl_posted === "boolean"
            ? prevState[0].summary.gl_posted
            : null;
        const allSummaryReceivingSource = receivingTransformed
          ? receivingTransformed.receivingSource
          : isHistoricalPeriod
            ? null
            : prevReceivingSource;
        const allSummaryGlPosted = receivingTransformed
          ? receivingTransformed.glPosted
          : isHistoricalPeriod
            ? null
            : prevGlPosted;
        const allUpsert = await upsertSyncStateRow(tx, {
          propertyId,
          stream: "all",
          status: effectiveStatus,
          businessDate: payload.business_date ?? null,
          periodStart,
          periodEnd,
          contentHash,
          changed: !isNoOp,
          summary: {
            streams_applied: streamsApplied,
            counts,
            latest_audit_date: nextLatestAudit,
            operational_hash: effectiveOperationalHash,
            receiving_hash: allSummaryReceivingHash,
            ...(allSummaryReceivingSource ? { receiving_source: allSummaryReceivingSource } : {}),
            ...(typeof allSummaryGlPosted === "boolean" ? { gl_posted: allSummaryGlPosted } : {}),
            ...(allSummaryFoFingerprint ? { fo_fingerprint: allSummaryFoFingerprint } : {}),
            warnings,
          },
          error: null,
          expectedVersion: payload.expected_version,
        });
        if (!allUpsert.ok) {
          throw new OccConflictError(
            `OCC Conflict (409): versi sinkronisasi saat ini ${allUpsert.currentVersion}.`,
            allUpsert.currentVersion,
          );
        }

        return {
          ok: true as const,
          status: 200 as const,
          propertyId,
          source: VHP_CLOUD_PROVENANCE,
          version: allUpsert.version,
          contentHash,
          idempotentHit: isNoOp,
          dryRun: false,
          meetingId,
          pnlChanged,
          replacedMeetings,
          streamsApplied,
          counts,
          warnings,
        };
      },
      { maxWait: 10_000, timeout: 45_000 },
    );
  } catch (err) {
    if (err instanceof OccConflictError) {
      return {
        ok: false,
        status: 409,
        error: err.message,
        currentVersion: err.currentVersion,
      };
    }
    if (isMissingSyncStateTableError(err)) {
      return {
        ok: false,
        status: 503,
        error: "Tabel vhp_cloud_sync_state belum tersedia di basis data (migrasi 0103 belum diterapkan).",
      };
    }
    console.error("[vhp-cloud] Gagal menyimpan sinkronisasi:", err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      status: 500,
      error: "Gagal menyimpan sinkronisasi VHP Cloud.",
    };
  }
}

/** Membaca status sinkronisasi terakhir dari `vhp_cloud_sync_state` (bebas PII, bebas nominal rupiah). */
export async function getVhpCloudSyncOverview(
  propertyId: string,
  client: PrismaClient = db,
): Promise<VhpCloudSyncOverview> {
  const rows = await client.$queryRaw<
    {
      stream: string;
      status: string;
      business_date: string | null;
      period_start: string | null;
      period_end: string | null;
      last_synced_at: Date | string;
      last_changed_at: Date | string | null;
      summary: Record<string, unknown>;
      error: string | null;
      version: number;
    }[]
  >`
    SELECT stream, status,
           business_date::text, period_start::text, period_end::text,
           last_synced_at, last_changed_at,
           summary, error, version::int AS version
    FROM public.vhp_cloud_sync_state
    WHERE property_id = ${propertyId}::uuid
    ORDER BY stream ASC
  `;

  const allRow = rows.find((r) => r.stream === "all");
  const streams: VhpCloudSyncOverview["streams"] = {};
  for (const r of rows) {
    if (r.stream === "all") continue;
    streams[r.stream] = {
      status: r.status,
      businessDate: r.business_date ? r.business_date.slice(0, 10) : null,
      periodStart: r.period_start ? r.period_start.slice(0, 10) : null,
      periodEnd: r.period_end ? r.period_end.slice(0, 10) : null,
      lastSyncedAt: toIsoTimestamp(r.last_synced_at) ?? "",
      version: r.version,
      summary: (r.summary && typeof r.summary === "object" ? r.summary : {}) as Record<string, unknown>,
    };
  }

  return {
    propertyId,
    source: VHP_CLOUD_PROVENANCE,
    status: (allRow?.status as "ok" | "partial" | "error") ?? "never_synced",
    version: allRow?.version ?? 0,
    businessDate: allRow?.business_date ? allRow.business_date.slice(0, 10) : null,
    periodStart: allRow?.period_start ? allRow.period_start.slice(0, 10) : null,
    periodEnd: allRow?.period_end ? allRow.period_end.slice(0, 10) : null,
    lastSyncedAt: toIsoTimestamp(allRow?.last_synced_at),
    lastChangedAt: toIsoTimestamp(allRow?.last_changed_at),
    error: allRow?.error ?? null,
    streams,
  };
}
