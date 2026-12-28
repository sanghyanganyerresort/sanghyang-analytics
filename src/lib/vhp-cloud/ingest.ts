import "server-only";

import crypto from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { buildWeeklyComparison, type PreviousMeetingBaseline } from "@/lib/comparison/weekly-aggregator";
import { printedDay, supersededProvisional } from "@/lib/dashboard/data-status";
import { NO_FILE } from "@/lib/dashboard/range-report";
import {
  computeFoTurnoverFingerprint,
  computeGuestDemographicsHash,
  computeInventoryAuditContentHash,
  computeInventoryMasterHash,
  computeInventoryTransfersContentHash,
  computeOperationalContentHash,
  computePayloadContentHash,
  computePnlContentHash,
  computePosRecipesHash,
  computeReceivingContentHash,
  computeReportArchiveContentHash,
  isMissingSyncStateTableError,
  type GuestDemographicsDay,
  type GuestDemographicsStream,
  type InventoryAuditStream,
  type InventoryMasterStream,
  type InventoryTransfersStream,
  type PnlEntryInput,
  type PnlStream,
  type PosJournalStream,
  type PosRecipesStream,
  type ReceivingStream,
  type ReportArchiveStream,
  type VhpCloudIngestPayload,
} from "./schema";
import { OUTLET_PLACE_IDS } from "@/lib/market/outlet-filters";
import {
  VHP_DEMOGRAPHICS_KEY_PREFIX,
  VHP_DEMOGRAPHICS_KIND,
  VHP_DEMOGRAPHICS_SECTION,
  type VhpResortDemographicsMonthDoc,
} from "@/lib/marketing/resort-demographics";
import {
  extractPhysicalVhpInventoryInputs,
  extractVhpTransferInputs,
  mapVhpStoreToDailyInventoryStore,
  normalizeVhpArticleCode,
  parseVhpStoreMapping,
  resolveVhpPurchaseFilename,
  transformFoJournalStream,
  transformFoTurnoverStream,
  transformPosJournalStream,
  transformReceivingStream,
  type TransformedSalesLine,
} from "./transform";
import {
  buildPosDailySalesAuditAndConsumption,
  computePosAuditAndConsumptionHash,
  computeRecipeBatchAndUnitCost,
  isDept3PackageHeader,
  isVhpPosAutoPostOutEnabled,
  recomputePosAuditAndConsumptionFromStoredAudit,
  resolveCostBasisFromParam1024,
  type StoredPosAuditSeedRow,
  type VhpMasterItemEntry,
  type VhpRecipeEntry,
  type VhpRecipeLineEntry,
} from "./recipe-cogs";
import {
  checkPosAuditSchemaReady,
  ensureProactiveWebStockMonthsTx,
  loadVhpRecipeCatalogsTx,
  persistPosAuditAndConsumptionTx,
  reconcilePosOutWithObsoleteAlertsTx,
  syncObsoleteRecipeAlertsFromConsumptionTx,
} from "./pos-audit-persist";
import {
  computeNightlyInventoryAuditAlerts,
  flattenAggregatedMenuBreakdowns,
  OPENING_SYNC_EPS,
  planVhpOpeningBalanceSync,
  type VhpOpeningBalanceUpdatePlan,
} from "./inventory-audit";
import { todayISO } from "@/lib/format-date";
import {
  isVhpAutoSyncPeriodOpen,
  isWebStockStore,
  previousPeriodMonthIso,
  WEB_STOCK_STORES,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";

export const VHP_CLOUD_PROVENANCE = "vhp_cloud_readonly" as const;

export type VhpStreamName =
  | "all"
  | "fo-turnover"
  | "pos-journal"
  | "fo-journal"
  | "receiving"
  | "occupancy"
  | "finance"
  | "pnl"
  | "inventory-master"
  | "pos-recipes"
  | "report-archive"
  | "inventory-transfers"
  | "inventory-audit";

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
      catalogMutated?: boolean;
      dailyInventoryPosted: number;
      posAuditMutated?: boolean;
      inventoryTransfersMutated?: boolean;
      inventoryAuditMutated?: boolean;
      occupancyChanged?: boolean;
      demographicsChanged?: boolean;
      reportArchiveChanged?: boolean;
      replacedMeetings: number;
      streamsApplied: VhpStreamName[];
      counts: {
        outlets: number;
        posSalesLines: number;
        foSalesLines: number;
        purchaseLines: number;
        excludedFixedAssets: number;
        pnlEntries?: number;
        masterItems?: number;
        posArticles?: number;
        recipes?: number;
        posAuditRows?: number;
        posConsumptionRows?: number;
        posOutPosted?: number;
        posOutDeleted?: number;
        transfersPosted?: number;
        transfersPruned?: number;
        auditAlertsCount?: number;
        auditNewItemsPulled?: number;
        auditOpeningUpdated?: number;
        reportArchiveDays?: number;
        demographicsDays?: number;
        demographicsGuests?: number;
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
const CATALOG_BULK_CHUNK = 4000;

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
const TRANSIENT_SUMMARY_KEYS: ReadonlySet<string> = new Set([
  "last_backfill",
  "new_items_pulled",
  "opening_balances_updated",
]);

function stripBackfillMetadata(summary: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(summary)) {
    if (!TRANSIENT_SUMMARY_KEYS.has(k)) copy[k] = v;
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

async function loadVhpStoreCustomMappingTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
): Promise<Record<string, WebStockStore>> {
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
  return customMapping;
}

function normalizeActiveVhpInventoryPeriodMonth(
  candidate: string | null | undefined,
  todayIso: string,
): string | null {
  if (!candidate || !/^\d{4}-\d{2}-01$/.test(candidate)) return null;
  const prevMonth = previousPeriodMonthIso(todayIso);
  const currentMonthWib = `${todayIso.slice(0, 7)}-01`;
  if (!prevMonth || candidate < prevMonth || candidate > currentMonthWib) return null;
  return candidate;
}

async function loadActiveVhpInventoryPeriodMonthTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  todayIso: string,
  inventoryAuditStream?: InventoryAuditStream | null,
): Promise<string | null> {
  if (inventoryAuditStream?.full_vhp_snapshot) {
    const fromPayload = normalizeActiveVhpInventoryPeriodMonth(inventoryAuditStream.period_month, todayIso);
    if (fromPayload) return fromPayload;
  }
  const rows = await tx.$queryRaw<{ period_month: string | null }[]>`
    SELECT summary ->> 'period_month' AS period_month
    FROM public.vhp_cloud_sync_state
    WHERE property_id = ${propertyId}::uuid
      AND stream = 'inventory-audit'
      AND status = 'ok'
    LIMIT 1
  `;
  return normalizeActiveVhpInventoryPeriodMonth(rows[0]?.period_month ?? null, todayIso);
}

async function postPhysicalReceivingToDailyInventory(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: ReceivingStream,
  periodStart: string,
  periodEnd: string,
  openingHintMap?: ReadonlyMap<string, number>,
  activeVhpInventoryPeriodMonth?: string | null,
): Promise<{ posted: number; pruned: number; skippedSchemaNotReady: boolean }> {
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
      has_master_tbl: string | null;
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
      to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl,
      to_regclass('public.vhp_master_items')::text AS has_master_tbl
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
    return { posted: 0, pruned: 0, skippedSchemaNotReady: true };
  }
  const hasDeletedItemsTable = Boolean(sc?.has_deleted_tbl);
  const hasMasterItemsTable = Boolean(sc?.has_master_tbl);

  const customMapping = await loadVhpStoreCustomMappingTx(tx, propertyId);
  const effectiveStart = stream.date_from ?? periodStart;
  const effectiveEnd = stream.date_to ?? periodEnd;
  if (effectiveStart > effectiveEnd) {
    return { posted: 0, pruned: 0, skippedSchemaNotReady: false };
  }
  const today = todayISO();
  const rcvTargetMonths = [...new Set([`${effectiveStart.slice(0, 7)}-01`, `${effectiveEnd.slice(0, 7)}-01`])].sort();
  for (const pm of rcvTargetMonths) {
    await ensureProactiveWebStockMonthsTx(tx, propertyId, pm, {
      todayIso: today,
      actorLabel: "system:vhp-receiving",
      reasonPrefix: "Pembukaan otomatis bulan stok saat sinkron Receiving VHP",
      activeVhpInventoryPeriodMonth: activeVhpInventoryPeriodMonth ?? null,
    });
  }
  const canPruneVoided =
    stream.summary?.full_period_covered === true ||
    (stream.summary?.full_period_covered !== false && Boolean(stream.date_from && stream.date_to));

  const candidates = extractPhysicalVhpInventoryInputs(stream, effectiveStart, effectiveEnd, customMapping);
  if (candidates.length === 0 && !canPruneVoided) {
    return { posted: 0, pruned: 0, skippedSchemaNotReady: false };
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

  // Bila cakupan periode penuh tersedia, sertakan juga (store, periodMonth) yang memiliki in_vhp lama
  // agar baris Receiving yang di-void (loeschflag=2) di VHP ikut dibersihkan secara aman pada bulan web terbuka.
  if (canPruneVoided) {
    const existingStoreMonths = await tx.$queryRaw<{ store: string; period_month: string }[]>`
      SELECT DISTINCT store, period_month::text AS period_month
      FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid
        AND movement_kind = 'in_vhp'
        AND movement_date >= ${effectiveStart}::date
        AND movement_date <= ${effectiveEnd}::date
    `;
    for (const row of existingStoreMonths) {
      if (!isWebStockStore(row.store)) continue;
      const pm = row.period_month.slice(0, 10);
      const key = `${row.store}|${pm}`;
      if (!grouped.has(key)) {
        grouped.set(key, { store: row.store, periodMonth: pm, items: [] });
      }
    }
  }

  const orderedGroups = [...grouped.values()].sort(
    (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
  );

  let totalPosted = 0;
  let totalPruned = 0;
  for (const group of orderedGroups) {
    // Lindungi bulan tertutup / bulan masa depan agar data arsip tidak pernah berubah oleh sinkronisasi ulang.
    if (!isVhpAutoSyncPeriodOpen(group.periodMonth, today, undefined, activeVhpInventoryPeriodMonth ?? null)) {
      continue;
    }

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
      if (group.items.length === 0) continue;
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
        let masterContent: number | null = null;
        if (hasMasterItemsTable) {
          const masterRows = await tx.$queryRaw<{ content: string | null }[]>`
            SELECT content::text AS content
            FROM public.vhp_master_items
            WHERE property_id = ${propertyId}::uuid
              AND item_code = ${c.itemCode}
            LIMIT 1
          `;
          const parsedContent = Number(masterRows[0]?.content ?? 0);
          if (Number.isFinite(parsedContent) && parsedContent > 0) {
            masterContent = parsedContent;
          }
        }
        const initOpening = Math.round((openingHintMap?.get(`${group.store}|${c.itemCode}`) ?? 0) * 10_000) / 10_000;
        if (initOpening === 0) {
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
              ${c.itemCode},
              ${c.itemName},
              ${c.unit},
              ${masterContent}::numeric,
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
        } else {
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
              ${c.itemCode},
              ${c.itemName},
              ${c.unit},
              ${masterContent}::numeric,
              ${initOpening}::numeric, 0, 0, 0, 0, ${initOpening}::numeric,
              ${c.unitPrice}::numeric,
              ${c.unitPrice}::numeric,
              NULL,
              1,
              true,
              false,
              false
            )
            ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
          `;
        }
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

    let groupPruned = 0;
    if (canPruneVoided) {
      const activeHashes = group.items.map((c) => c.sourceHash);
      const deletedRows =
        activeHashes.length > 0
          ? await tx.$queryRaw<{ id: string }[]>`
              DELETE FROM public.sheet_hk_movements
              WHERE property_id = ${propertyId}::uuid
                AND store = ${group.store}
                AND period_month = ${group.periodMonth}::date
                AND movement_kind = 'in_vhp'
                AND movement_date >= ${effectiveStart}::date
                AND movement_date <= ${effectiveEnd}::date
                AND (vhp_source_hash IS NULL OR NOT (vhp_source_hash = ANY(${activeHashes}::text[])))
              RETURNING id::text AS id
            `
          : await tx.$queryRaw<{ id: string }[]>`
              DELETE FROM public.sheet_hk_movements
              WHERE property_id = ${propertyId}::uuid
                AND store = ${group.store}
                AND period_month = ${group.periodMonth}::date
                AND movement_kind = 'in_vhp'
                AND movement_date >= ${effectiveStart}::date
                AND movement_date <= ${effectiveEnd}::date
              RETURNING id::text AS id
            `;
      groupPruned = deletedRows.length;
      totalPruned += groupPruned;
    }

    if (groupInserted > 0 || groupPruned > 0) {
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
          ${`Receiving VHP ${effectiveStart} s.d. ${effectiveEnd}`},
          ${`Sinkron otomatis Receiving VHP (${group.store}): +${groupInserted} baru, -${groupPruned} dibatalkan/usang`},
          ${`Sinkron otomatis Receiving VHP ${effectiveStart} s.d. ${effectiveEnd}`},
          NULL,
          ${JSON.stringify({ posted_rows: groupInserted, pruned_rows: groupPruned, period_start: effectiveStart, period_end: effectiveEnd })}::jsonb,
          'system:vhp-receiving'
        )
      `;
    }
  }

  return { posted: totalPosted, pruned: totalPruned, skippedSchemaNotReady: false };
}

/**
 * Menyinkronkan mutasi transfer antar-gudang aktif dari VHP (`op-art = 4`, `loeschflag = 0`)
 * ke `sheet_stock_transfers` (`source = 'vhp_sync'`) + pasangan `transfer_out` & `transfer_in` di `sheet_hk_movements`.
 * - Menggunakan kunci advisory alfabetis lintas seluruh gudang terlibat agar bebas deadlock.
 * - Tidak pernah menimpa `average_price` barang yang sudah ada, dan melewati bulan arsip Google Sheet / bulan terkunci.
 */
async function postVhpTransfersToDailyInventory(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: InventoryTransfersStream,
  periodStart: string,
  periodEnd: string,
  openingHintMap?: ReadonlyMap<string, number>,
  activeVhpInventoryPeriodMonth?: string | null,
): Promise<{
  posted: number;
  pruned: number;
  autoReconciled: number;
  stagingMutated: boolean;
  skippedSchemaNotReady: boolean;
}> {
  const schemaCheck = await tx.$queryRaw<
    {
      tr_col_count: number;
      has_hash_idx: string | null;
      has_items: string | null;
      has_months: string | null;
      has_recalc_fn: string | null;
      has_audit_fn: string | null;
      has_deleted_tbl: string | null;
      has_master_tbl: string | null;
      has_staging_tbl?: string | null;
    }[]
  >`
    SELECT
      (
        SELECT count(*)::int
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sheet_stock_transfers'
          AND column_name IN ('vhp_source_hash', 'reconciled_by_transfer_id')
      ) AS tr_col_count,
      to_regclass('public.idx_sheet_stock_transfers_vhp_hash')::text AS has_hash_idx,
      to_regclass('public.sheet_hk_items')::text AS has_items,
      to_regclass('public.sheet_hk_months')::text AS has_months,
      to_regprocedure('public.recalc_web_stock_month(uuid,text,date)')::text AS has_recalc_fn,
      to_regprocedure('public._append_sheet_audit_log(uuid,text,text,text,text,text,text,text,text,text,text,jsonb,jsonb,text)')::text AS has_audit_fn,
      to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted_tbl,
      to_regclass('public.vhp_master_items')::text AS has_master_tbl,
      to_regclass('public.vhp_transfer_staging')::text AS has_staging_tbl
  `;
  const sc = schemaCheck[0];
  const ready =
    (sc?.tr_col_count ?? 0) >= 2 &&
    Boolean(sc?.has_hash_idx) &&
    Boolean(sc?.has_items) &&
    Boolean(sc?.has_months) &&
    Boolean(sc?.has_recalc_fn) &&
    Boolean(sc?.has_audit_fn);
  if (!ready) {
    return { posted: 0, pruned: 0, autoReconciled: 0, stagingMutated: false, skippedSchemaNotReady: true };
  }
  const hasDeletedItemsTable = Boolean(sc?.has_deleted_tbl);
  const hasMasterItemsTable = Boolean(sc?.has_master_tbl);
  const hasStagingTable = Boolean(sc?.has_staging_tbl);

  const customMapping = await loadVhpStoreCustomMappingTx(tx, propertyId);
  const effectiveStart = stream.date_from ?? periodStart;
  const effectiveEnd = stream.date_to ?? periodEnd;
  if (effectiveStart > effectiveEnd) {
    return { posted: 0, pruned: 0, autoReconciled: 0, stagingMutated: false, skippedSchemaNotReady: false };
  }
  const today = todayISO();
  const trTargetMonths = [...new Set([`${effectiveStart.slice(0, 7)}-01`, `${effectiveEnd.slice(0, 7)}-01`])].sort();
  for (const pm of trTargetMonths) {
    await ensureProactiveWebStockMonthsTx(tx, propertyId, pm, {
      todayIso: today,
      actorLabel: "system:vhp-transfer",
      reasonPrefix: "Pembukaan otomatis bulan stok saat sinkron Transfer VHP",
      activeVhpInventoryPeriodMonth: activeVhpInventoryPeriodMonth ?? null,
    });
  }
  const canPruneVoided = stream.full_period_covered !== false;

  const allCandidates = extractVhpTransferInputs(stream, effectiveStart, effectiveEnd, customMapping);
  const openCandidates = allCandidates.filter((c) =>
    isVhpAutoSyncPeriodOpen(c.periodMonth, today, undefined, activeVhpInventoryPeriodMonth ?? null),
  );

  const masterByCode = new Map<string, { itemName: string; unit: string | null; content: number | null }>();
  if (hasMasterItemsTable && openCandidates.length > 0) {
    const codes = [...new Set(openCandidates.map((c) => c.itemCode))];
    const masterRows = await tx.$queryRaw<
      { item_code: string; item_name: string; unit: string | null; content: string | null }[]
    >`
      SELECT item_code, item_name, unit, content::text AS content
      FROM public.vhp_master_items
      WHERE property_id = ${propertyId}::uuid
        AND item_code = ANY(${codes}::text[])
    `;
    for (const r of masterRows) {
      const parsedContent = Number(r.content ?? 0);
      masterByCode.set(normalizeVhpArticleCode(r.item_code), {
        itemName: r.item_name.trim() || r.item_code,
        unit: r.unit?.trim() || null,
        content: Number.isFinite(parsedContent) && parsedContent > 0 ? parsedContent : null,
      });
    }
  }

  // 1. Cerminkan seluruh transfer VHP Cloud ke vhp_transfer_staging untuk rekonsiliasi lonceng tgl 9+ (tanpa pernah menimpa Outgoing manual tgl 1-8).
  let stagingMutatedCount = 0;
  if (hasStagingTable) {
    const incomingStageHashes = [...new Set(openCandidates.map((c) => c.sourceHash))];
    for (let i = 0; i < openCandidates.length; i += INSERT_CHUNK) {
      const batch = openCandidates.slice(i, i + INSERT_CHUNK);
      const vals = batch.map((c) => {
        const masterInfo = masterByCode.get(c.itemCode);
        const stageName = masterInfo?.itemName ?? c.itemCode;
        const stageUnit = masterInfo?.unit ?? null;
        return Prisma.sql`(
          ${propertyId}::uuid,
          ${c.periodMonth}::date,
          ${c.transferDate}::date,
          ${c.fromStore},
          ${c.toStore},
          ${c.itemCode},
          ${stageName},
          ${stageUnit},
          ${c.qty}::numeric,
          ${c.unitPrice}::numeric,
          ${c.docNo},
          ${c.sourceHash},
          now()
        )`;
      });
      stagingMutatedCount += await tx.$executeRaw`
        INSERT INTO public.vhp_transfer_staging (
          property_id, period_month, transfer_date, from_store, to_store,
          item_code, item_name, unit, qty, unit_price, doc_no, vhp_source_hash, vhp_synced_at
        )
        VALUES ${Prisma.join(vals)}
        ON CONFLICT (property_id, vhp_source_hash)
        DO UPDATE SET
          qty = EXCLUDED.qty,
          unit_price = EXCLUDED.unit_price,
          item_name = EXCLUDED.item_name,
          unit = EXCLUDED.unit,
          doc_no = EXCLUDED.doc_no,
          vhp_synced_at = now()
        WHERE public.vhp_transfer_staging.qty IS DISTINCT FROM EXCLUDED.qty
           OR public.vhp_transfer_staging.unit_price IS DISTINCT FROM EXCLUDED.unit_price
           OR public.vhp_transfer_staging.item_name IS DISTINCT FROM EXCLUDED.item_name
           OR public.vhp_transfer_staging.unit IS DISTINCT FROM EXCLUDED.unit
           OR public.vhp_transfer_staging.doc_no IS DISTINCT FROM EXCLUDED.doc_no
      `;
    }
    if (canPruneVoided) {
      if (incomingStageHashes.length > 0) {
        stagingMutatedCount += await tx.$executeRaw`
          DELETE FROM public.vhp_transfer_staging
          WHERE property_id = ${propertyId}::uuid
            AND transfer_date >= ${effectiveStart}::date
            AND transfer_date <= ${effectiveEnd}::date
            AND NOT (vhp_source_hash = ANY(${incomingStageHashes}::text[]))
        `;
      } else {
        stagingMutatedCount += await tx.$executeRaw`
          DELETE FROM public.vhp_transfer_staging
          WHERE property_id = ${propertyId}::uuid
            AND transfer_date >= ${effectiveStart}::date
            AND transfer_date <= ${effectiveEnd}::date
        `;
      }
    }
  }

  // 2. Kebijakan tanggal 1-8 vs tanggal 9+ (ADR-015 §3.2):
  // - Pada tanggal 1-8 bulan berjalan (todayDayNum <= 8): guard melindungi Outgoing manual tgl 1-8; data VHP hanya masuk staging.
  // - Mulai tanggal 9 ke atas (todayDayNum >= 9) atau bulan terbuka lampau: VHP menjadi acuan tunggal untuk seluruh periode berjalan;
  //   transfer VHP tgl 1-8 maupun 9+ diposting sebagai vhp_sync, dan baris web_manual yang cocok pada kunci (tanggal, asal, tujuan, kode)
  //   otomatis ditandai reconciled_by_transfer_id agar 0 hitung ganda tanpa pernah menghapus catatan inputan admin.
  const todayYm = today.slice(0, 7);
  const todayDayNum = Number(today.slice(8, 10));
  const isProtectedDay1To8 = (periodMonth: string, transferDate: string): boolean =>
    Number(transferDate.slice(8, 10)) <= 8 && periodMonth.slice(0, 7) === todayYm && todayDayNum <= 8;

  const existingTransfers = await tx.$queryRaw<
    {
      id: string;
      from_store: string;
      to_store: string;
      period_month: string;
      vhp_source_hash: string | null;
      transfer_date?: string | null;
      item_code?: string | null;
      qty?: string | null;
      doc_no?: string | null;
    }[]
  >`
    SELECT id::text AS id,
           from_store,
           to_store,
           period_month::text AS period_month,
           vhp_source_hash,
           transfer_date::text AS transfer_date,
           item_code,
           qty::text AS qty,
           doc_no
    FROM public.sheet_stock_transfers
    WHERE property_id = ${propertyId}::uuid
      AND source = 'vhp_sync'
      AND status = 'posted'
      AND transfer_date >= ${effectiveStart}::date
      AND transfer_date <= ${effectiveEnd}::date
  `;

  const openExisting = existingTransfers.filter((row) => {
    const pm = row.period_month.slice(0, 10);
    return (
      isWebStockStore(row.from_store) &&
      isWebStockStore(row.to_store) &&
      isVhpAutoSyncPeriodOpen(pm, today, undefined, activeVhpInventoryPeriodMonth ?? null)
    );
  });

  const existingHashes = new Set<string>();
  for (const ex of openExisting) {
    if (ex.vhp_source_hash) existingHashes.add(ex.vhp_source_hash);
  }

  const postableCandidates = openCandidates.filter((c) => {
    if (isProtectedDay1To8(c.periodMonth, c.transferDate)) {
      return existingHashes.has(c.sourceHash);
    }
    return true;
  });

  if (!canPruneVoided && postableCandidates.length > 0) {
    const candidateHashes = [...new Set(postableCandidates.map((c) => c.sourceHash))];
    const alreadySynced = await tx.$queryRaw<{ vhp_source_hash: string }[]>`
      SELECT vhp_source_hash
      FROM public.sheet_stock_transfers
      WHERE property_id = ${propertyId}::uuid
        AND vhp_source_hash = ANY(${candidateHashes}::text[])
    `;
    for (const row of alreadySynced) {
      if (row.vhp_source_hash) existingHashes.add(row.vhp_source_hash);
    }
  }

  const incomingHashes = new Set(postableCandidates.map((c) => c.sourceHash));
  const newCandidates = postableCandidates.filter((c) => !existingHashes.has(c.sourceHash));
  const toPrune = canPruneVoided
    ? openExisting.filter((ex) => !(ex.vhp_source_hash && incomingHashes.has(ex.vhp_source_hash)))
    : [];
  const prunedIds = new Set(toPrune.map((ex) => ex.id));
  const prunedIdList = [...prunedIds];
  const manualReconcileFilter =
    prunedIdList.length > 0
      ? Prisma.sql`(reconciled_by_transfer_id IS NULL OR reconciled_by_transfer_id = ANY(${prunedIdList}::uuid[]))`
      : Prisma.sql`reconciled_by_transfer_id IS NULL`;

  // Muat transfer web_manual aktif (termasuk yang akan terlepas oleh ON DELETE SET NULL saat pasangan vhp_sync lamanya
  // dipangkas karena diedit/diganti) agar langsung direkonsiliasi ulang pada transaksi yang sama tanpa hitung ganda.
  const activeManualRows = await tx.$queryRaw<
    {
      id: string;
      period_month: string;
      transfer_date: string;
      from_store: string;
      to_store: string;
      item_code: string;
      item_name: string | null;
      qty: string;
      created_by_username: string | null;
    }[]
  >`
    SELECT id::text AS id,
           period_month::text AS period_month,
           transfer_date::text AS transfer_date,
           from_store,
           to_store,
           item_code,
           item_name,
           qty::text AS qty,
           created_by_username
    FROM public.sheet_stock_transfers
    WHERE property_id = ${propertyId}::uuid
      AND source = 'web_manual'
      AND status = 'posted'
      AND ${manualReconcileFilter}
      AND transfer_date >= ${effectiveStart}::date
      AND transfer_date <= ${effectiveEnd}::date
    ORDER BY transfer_date ASC, id ASC
  `;

  const vhpCandidateKeys = new Set<string>();
  for (const c of postableCandidates) {
    if (!isProtectedDay1To8(c.periodMonth, c.transferDate)) {
      vhpCandidateKeys.add(`${c.transferDate}|${c.fromStore}|${c.toStore}|${c.itemCode}`);
    }
  }
  for (const ex of openExisting) {
    if (prunedIds.has(ex.id)) continue;
    if (!ex.transfer_date || !ex.item_code) continue;
    const pm = ex.period_month.slice(0, 10);
    const td = ex.transfer_date.slice(0, 10);
    if (!isProtectedDay1To8(pm, td)) {
      vhpCandidateKeys.add(`${td}|${ex.from_store}|${ex.to_store}|${normalizeVhpArticleCode(ex.item_code)}`);
    }
  }

  const reconcilableManualRows = activeManualRows.filter((m) => {
    const pm = m.period_month.slice(0, 10);
    const td = m.transfer_date.slice(0, 10);
    if (!isWebStockStore(m.from_store) || !isWebStockStore(m.to_store)) return false;
    if (
      !isVhpAutoSyncPeriodOpen(pm, today, undefined, activeVhpInventoryPeriodMonth ?? null) ||
      isProtectedDay1To8(pm, td)
    ) {
      return false;
    }
    const key = `${td}|${m.from_store}|${m.to_store}|${normalizeVhpArticleCode(m.item_code)}`;
    return vhpCandidateKeys.has(key);
  });

  if (newCandidates.length === 0 && toPrune.length === 0 && reconcilableManualRows.length === 0) {
    return {
      posted: 0,
      pruned: 0,
      autoReconciled: 0,
      stagingMutated: stagingMutatedCount > 0,
      skippedSchemaNotReady: false,
    };
  }

  // Kunci seluruh gudang yang benar-benar berubah dalam urutan alfabetis agar bebas deadlock lintas transaksi.
  const involvedStores = new Set<WebStockStore>();
  for (const c of newCandidates) {
    involvedStores.add(c.fromStore);
    involvedStores.add(c.toStore);
  }
  for (const ex of toPrune) {
    if (isWebStockStore(ex.from_store)) involvedStores.add(ex.from_store);
    if (isWebStockStore(ex.to_store)) involvedStores.add(ex.to_store);
  }
  for (const m of reconcilableManualRows) {
    if (isWebStockStore(m.from_store)) involvedStores.add(m.from_store);
    if (isWebStockStore(m.to_store)) involvedStores.add(m.to_store);
  }
  for (const store of [...involvedStores].sort((a, b) => a.localeCompare(b))) {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${store}:${propertyId}`}))
    `;
  }

  const monthModeCache = new Map<string, string | null>();
  const getMonthMode = async (store: WebStockStore, periodMonth: string): Promise<string | null> => {
    const key = `${store}|${periodMonth}`;
    if (monthModeCache.has(key)) return monthModeCache.get(key) ?? null;
    const rows = await tx.$queryRaw<{ input_mode: string }[]>`
      SELECT input_mode
      FROM public.sheet_hk_months
      WHERE property_id = ${propertyId}::uuid
        AND store = ${store}
        AND period_month = ${periodMonth}::date
    `;
    const mode = rows[0]?.input_mode ?? null;
    monthModeCache.set(key, mode);
    return mode;
  };

  let hasEnsureMonthFn: boolean | null = null;
  const ensureWebMonth = async (store: WebStockStore, periodMonth: string): Promise<boolean> => {
    const cur = await getMonthMode(store, periodMonth);
    if (cur === "web") return true;
    if (cur !== null) return false;
    if (hasEnsureMonthFn === null) {
      const fnCheck = await tx.$queryRaw<{ has_fn: string | null }[]>`
        SELECT to_regprocedure('public._ensure_web_stock_month_internal(uuid,text,date,text,text)')::text AS has_fn
      `;
      hasEnsureMonthFn = Boolean(fnCheck[0]?.has_fn);
    }
    if (!hasEnsureMonthFn) return false;
    await tx.$executeRaw`
      SELECT public._ensure_web_stock_month_internal(
        ${propertyId}::uuid,
        ${store},
        ${periodMonth}::date,
        ${`Pembukaan otomatis bulan stok saat sinkron Transfer VHP (${store})`},
        'system:vhp-transfer'
      )
    `;
    monthModeCache.set(`${store}|${periodMonth}`, "web");
    return true;
  };

  const ensuredItems = new Set<string>();
  const ensureStoreItem = async (
    store: WebStockStore,
    periodMonth: string,
    itemCode: string,
    itemName: string,
    unit: string | null,
    content: number | null,
  ): Promise<void> => {
    const cacheKey = `${store}|${periodMonth}|${itemCode}`;
    if (ensuredItems.has(cacheKey)) return;
    const existingItem = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id
      FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid
        AND store = ${store}
        AND period_month = ${periodMonth}::date
        AND item_code = ${itemCode}
      LIMIT 1
    `;
    if (existingItem.length > 0) {
      ensuredItems.add(cacheKey);
      return;
    }

    const initOpening = Math.round((openingHintMap?.get(`${store}|${itemCode}`) ?? 0) * 10_000) / 10_000;
    if (initOpening === 0) {
      await tx.$executeRaw`
      INSERT INTO public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      VALUES (
        ${propertyId}::uuid,
        ${store},
        ${periodMonth}::date,
        COALESCE((
          SELECT max(row_no)
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND store = ${store}
            AND period_month = ${periodMonth}::date
        ), 0) + 1,
        ${itemCode},
        ${itemName},
        ${unit},
        ${content}::numeric,
        0, 0, 0, 0, 0, 0,
        NULL,
        NULL,
        NULL,
        1,
        false,
        false,
        false
      )
      ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
    `;
    } else {
      await tx.$executeRaw`
      INSERT INTO public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version,
        opening_locked, price_locked, metadata_locked
      )
      VALUES (
        ${propertyId}::uuid,
        ${store},
        ${periodMonth}::date,
        COALESCE((
          SELECT max(row_no)
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND store = ${store}
            AND period_month = ${periodMonth}::date
        ), 0) + 1,
        ${itemCode},
        ${itemName},
        ${unit},
        ${content}::numeric,
        ${initOpening}::numeric, 0, 0, 0, 0, ${initOpening}::numeric,
        NULL,
        NULL,
        NULL,
        1,
        true,
        false,
        false
      )
      ON CONFLICT (property_id, store, period_month, item_code) DO NOTHING
    `;
    }
    if (hasDeletedItemsTable) {
      await tx.$executeRaw`
        DELETE FROM public.sheet_hk_deleted_items
        WHERE property_id = ${propertyId}::uuid
          AND store = ${store}
          AND period_month = ${periodMonth}::date
          AND item_code = ${itemCode}
      `;
    }
    ensuredItems.add(cacheKey);
  };

  const mutatedStats = new Map<
    string,
    { store: WebStockStore; periodMonth: string; posted: number; pruned: number; reconciled: number }
  >();
  const bumpStat = (store: WebStockStore, periodMonth: string, field: "posted" | "pruned" | "reconciled") => {
    const key = `${store}|${periodMonth}`;
    let st = mutatedStats.get(key);
    if (!st) {
      st = { store, periodMonth, posted: 0, pruned: 0, reconciled: 0 };
      mutatedStats.set(key, st);
    }
    st[field] += 1;
  };

  interface PostedVhpBucket {
    primaryId: string;
    totalQty: number;
    docNos: string[];
  }
  const postedVhpByKey = new Map<string, PostedVhpBucket>();
  const registerPostedVhp = (
    transferDate: string,
    fromStore: string,
    toStore: string,
    itemCode: string,
    id: string,
    qty: number,
    docNo: string | null,
  ) => {
    const key = `${transferDate.slice(0, 10)}|${fromStore}|${toStore}|${normalizeVhpArticleCode(itemCode)}`;
    const existing = postedVhpByKey.get(key);
    if (!existing) {
      postedVhpByKey.set(key, {
        primaryId: id,
        totalQty: qty,
        docNos: docNo ? [docNo] : [],
      });
    } else {
      existing.totalQty += qty;
      if (docNo && !existing.docNos.includes(docNo)) existing.docNos.push(docNo);
    }
  };

  for (const ex of openExisting) {
    if (prunedIds.has(ex.id)) continue;
    if (!ex.transfer_date || !ex.item_code) continue;
    registerPostedVhp(
      ex.transfer_date,
      ex.from_store,
      ex.to_store,
      ex.item_code,
      ex.id,
      Number(ex.qty ?? 0) || 0,
      ex.doc_no ?? null,
    );
  }

  let totalPosted = 0;
  for (const c of newCandidates) {
    const fromMode = await getMonthMode(c.fromStore, c.periodMonth);
    const toMode = await getMonthMode(c.toStore, c.periodMonth);
    if ((fromMode !== null && fromMode !== "web") || (toMode !== null && toMode !== "web")) {
      continue;
    }
    const fromOk = await ensureWebMonth(c.fromStore, c.periodMonth);
    const toOk = await ensureWebMonth(c.toStore, c.periodMonth);
    if (!fromOk || !toOk) continue;

    const masterInfo = masterByCode.get(c.itemCode);
    const itemName = masterInfo?.itemName ?? c.itemCode;
    const unit = masterInfo?.unit ?? null;
    const content = masterInfo?.content ?? null;

    await ensureStoreItem(c.fromStore, c.periodMonth, c.itemCode, itemName, unit, content);
    await ensureStoreItem(c.toStore, c.periodMonth, c.itemCode, itemName, unit, content);

    const noteText = c.docNo ? `Outgoing VHP | Dok: ${c.docNo}`.slice(0, 300) : "Outgoing VHP otomatis";
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO public.sheet_stock_transfers (
        property_id, period_month, transfer_date, from_store, to_store,
        item_code, item_name, unit, content, qty, unit_price, doc_no, note,
        status, source, version, created_by, created_by_username, vhp_source_hash
      )
      VALUES (
        ${propertyId}::uuid,
        ${c.periodMonth}::date,
        ${c.transferDate}::date,
        ${c.fromStore},
        ${c.toStore},
        ${c.itemCode},
        ${itemName},
        ${unit},
        ${content}::numeric,
        ${c.qty}::numeric,
        ${c.unitPrice}::numeric,
        ${c.docNo},
        ${noteText},
        'posted',
        'vhp_sync',
        1,
        NULL,
        'system:vhp-transfer',
        ${c.sourceHash}
      )
      ON CONFLICT (property_id, vhp_source_hash) WHERE vhp_source_hash IS NOT NULL
      DO NOTHING
      RETURNING id::text AS id
    `;

    if (inserted.length > 0) {
      const transferId = inserted[0].id;
      const transferOutLoc = `Outgoing ke ${c.toStore}`;
      await tx.$executeRaw`
        INSERT INTO public.sheet_hk_movements (
          property_id, store, period_month, movement_date, item_code, day,
          qty_in, qty_out, location, note, created_by,
          movement_kind, transfer_id, counterparty_store, vhp_doc_no
        )
        VALUES (
          ${propertyId}::uuid,
          ${c.fromStore},
          ${c.periodMonth}::date,
          ${c.transferDate}::date,
          ${c.itemCode},
          ${c.day}::smallint,
          NULL,
          ${c.qty}::numeric,
          ${transferOutLoc},
          ${noteText},
          NULL,
          'transfer_out',
          ${transferId}::uuid,
          ${c.toStore},
          ${c.docNo}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public.sheet_hk_movements (
          property_id, store, period_month, movement_date, item_code, day,
          qty_in, qty_out, location, note, created_by,
          movement_kind, transfer_id, counterparty_store, vhp_doc_no
        )
        VALUES (
          ${propertyId}::uuid,
          ${c.toStore},
          ${c.periodMonth}::date,
          ${c.transferDate}::date,
          ${c.itemCode},
          ${c.day}::smallint,
          ${c.qty}::numeric,
          NULL,
          NULL,
          ${noteText},
          NULL,
          'transfer_in',
          ${transferId}::uuid,
          ${c.fromStore},
          ${c.docNo}
        )
      `;
      totalPosted += 1;
      registerPostedVhp(c.transferDate, c.fromStore, c.toStore, c.itemCode, transferId, c.qty, c.docNo);
      bumpStat(c.fromStore, c.periodMonth, "posted");
      bumpStat(c.toStore, c.periodMonth, "posted");
    }
  }

  let totalPruned = 0;
  if (toPrune.length > 0) {
    for (const ex of toPrune) {
      if (!isWebStockStore(ex.from_store) || !isWebStockStore(ex.to_store)) continue;
      const pm = ex.period_month.slice(0, 10);
      const fromMode = await getMonthMode(ex.from_store, pm);
      const toMode = await getMonthMode(ex.to_store, pm);
      if (fromMode !== "web" || toMode !== "web") continue;

      await tx.$executeRaw`
        DELETE FROM public.sheet_hk_movements
        WHERE property_id = ${propertyId}::uuid
          AND transfer_id = ${ex.id}::uuid
      `;
      await tx.$executeRaw`
        DELETE FROM public.sheet_stock_transfers
        WHERE property_id = ${propertyId}::uuid
          AND id = ${ex.id}::uuid
      `;
      totalPruned += 1;
      bumpStat(ex.from_store, pm, "pruned");
      bumpStat(ex.to_store, pm, "pruned");
    }
  }

  // 3. Auto-rekonsiliasi web_manual terhadap vhp_sync pada kunci (tanggal, asal, tujuan, kode) (ADR-015 §3.2):
  //    menandai reconciled_by_transfer_id + reconciled_by_movement_id (0 hitung ganda, 0 hapus inputan admin)
  //    dan mencatat penyesuaian qty + nama penginput pada sheet_audit_logs.
  let totalAutoReconciled = 0;
  if (reconcilableManualRows.length > 0) {
    const vhpMovPairCache = new Map<string, { outMovId: string | null; inMovId: string | null }>();
    const getVhpMovPair = async (vhpTransferId: string) => {
      if (vhpMovPairCache.has(vhpTransferId)) return vhpMovPairCache.get(vhpTransferId)!;
      const movs = await tx.$queryRaw<{ id: string; movement_kind: string }[]>`
        SELECT id::text AS id, movement_kind
        FROM public.sheet_hk_movements
        WHERE property_id = ${propertyId}::uuid
          AND transfer_id = ${vhpTransferId}::uuid
          AND movement_kind IN ('transfer_out', 'transfer_in')
      `;
      const pair = {
        outMovId: movs.find((mv) => mv.movement_kind === "transfer_out")?.id ?? null,
        inMovId: movs.find((mv) => mv.movement_kind === "transfer_in")?.id ?? null,
      };
      vhpMovPairCache.set(vhpTransferId, pair);
      return pair;
    };

    const manualQtyByKey = new Map<string, number>();
    for (const m of reconcilableManualRows) {
      const k = `${m.transfer_date.slice(0, 10)}|${m.from_store}|${m.to_store}|${normalizeVhpArticleCode(m.item_code)}`;
      manualQtyByKey.set(k, (manualQtyByKey.get(k) ?? 0) + (Number(m.qty) || 0));
    }

    for (const m of reconcilableManualRows) {
      if (!isWebStockStore(m.from_store) || !isWebStockStore(m.to_store)) continue;
      const pm = m.period_month.slice(0, 10);
      const td = m.transfer_date.slice(0, 10);
      const normCode = normalizeVhpArticleCode(m.item_code);
      const key = `${td}|${m.from_store}|${m.to_store}|${normCode}`;
      const vhpBucket = postedVhpByKey.get(key);
      if (!vhpBucket) continue;

      const fromMode = await getMonthMode(m.from_store, pm);
      const toMode = await getMonthMode(m.to_store, pm);
      if (fromMode !== "web" || toMode !== "web") continue;

      const movPair = await getVhpMovPair(vhpBucket.primaryId);
      if (!movPair.outMovId || !movPair.inMovId) continue;

      const updatedTr = await tx.$executeRaw`
        UPDATE public.sheet_stock_transfers
        SET reconciled_by_transfer_id = ${vhpBucket.primaryId}::uuid,
            version = version + 1,
            updated_at = now()
        WHERE id = ${m.id}::uuid
          AND property_id = ${propertyId}::uuid
          AND reconciled_by_transfer_id IS NULL
      `;
      if (updatedTr <= 0) continue;

      await tx.$executeRaw`
        UPDATE public.sheet_hk_movements
        SET reconciled_by_movement_id = ${movPair.outMovId}::uuid,
            updated_at = now()
        WHERE property_id = ${propertyId}::uuid
          AND transfer_id = ${m.id}::uuid
          AND movement_kind = 'transfer_out'
          AND reconciled_by_movement_id IS NULL
      `;
      await tx.$executeRaw`
        UPDATE public.sheet_hk_movements
        SET reconciled_by_movement_id = ${movPair.inMovId}::uuid,
            updated_at = now()
        WHERE property_id = ${propertyId}::uuid
          AND transfer_id = ${m.id}::uuid
          AND movement_kind = 'transfer_in'
          AND reconciled_by_movement_id IS NULL
      `;

      const rowManualQty = Math.round((Number(m.qty) || 0) * 10_000) / 10_000;
      const totalManualQty = Math.round((manualQtyByKey.get(key) ?? rowManualQty) * 10_000) / 10_000;
      const vhpQty = Math.round(vhpBucket.totalQty * 10_000) / 10_000;
      const qtyDiff = Math.round((totalManualQty - vhpQty) * 10_000) / 10_000;
      const docLabel = vhpBucket.docNos.length > 0 ? vhpBucket.docNos.join(", ") : vhpBucket.primaryId;
      const actorTag = m.created_by_username?.trim() || "staf";
      const reasonText =
        Math.abs(qtyDiff) > 1e-4
          ? `Auto-rekonsiliasi Outgoing VHP (acuan VHP, selisih qty manual ${totalManualQty} vs VHP ${vhpQty}, penginput: ${actorTag})`.slice(0, 300)
          : `Auto-rekonsiliasi Outgoing manual (${actorTag}) cocok dengan transfer VHP ${docLabel}`.slice(0, 300);
      const beforeObj = {
        manual_transfer_id: m.id,
        manual_qty: rowManualQty,
        manual_actor_username: m.created_by_username,
        reconciled_by_transfer_id: null,
      };
      const afterObj = {
        auto_reconcile: true,
        manual_transfer_id: m.id,
        manual_qty: rowManualQty,
        manual_key_total_qty: totalManualQty,
        manual_actor_username: m.created_by_username,
        vhp_transfer_id: vhpBucket.primaryId,
        vhp_doc_nos: vhpBucket.docNos,
        vhp_qty: vhpQty,
        qty_diff: qtyDiff,
      };
      const itemLabel = m.item_name?.trim() || normCode;
      for (const auditStore of [m.from_store, m.to_store] as const) {
        const dirWord = auditStore === m.from_store ? "keluar" : "masuk";
        await tx.$executeRaw`
          SELECT public._append_sheet_audit_log(
            ${propertyId}::uuid,
            'stock',
            ${auditStore},
            ${pm},
            'transfer_reconcile',
            'transfer',
            ${m.id},
            ${normCode},
            ${itemLabel},
            ${`Auto-rekonsiliasi transfer ${dirWord} manual tgl ${td} (${rowManualQty}, oleh ${actorTag}) -> VHP ${docLabel} (${vhpQty})`.slice(0, 300)},
            ${reasonText},
            ${JSON.stringify(beforeObj)}::jsonb,
            ${JSON.stringify(afterObj)}::jsonb,
            'system:vhp-transfer'
          )
        `;
      }

      totalAutoReconciled += 1;
      bumpStat(m.from_store, pm, "reconciled");
      bumpStat(m.to_store, pm, "reconciled");
    }
  }

  const orderedMutated = [...mutatedStats.values()].sort(
    (a, b) => a.store.localeCompare(b.store) || a.periodMonth.localeCompare(b.periodMonth),
  );
  for (const st of orderedMutated) {
    await tx.$executeRaw`
      SELECT public.recalc_web_stock_month(
        ${propertyId}::uuid,
        ${st.store},
        ${st.periodMonth}::date
      )
    `;
    await tx.$executeRaw`
      SELECT public._append_sheet_audit_log(
        ${propertyId}::uuid,
        'stock',
        ${st.store},
        ${st.periodMonth},
        'vhp_transfer_sync',
        'month',
        ${st.periodMonth},
        NULL,
        ${`Transfer VHP ${effectiveStart} s.d. ${effectiveEnd}`},
        ${`Sinkron otomatis Transfer VHP (${st.store}): +${st.posted} baru, -${st.pruned} dibatalkan/usang${st.reconciled > 0 ? `, ${st.reconciled} auto-rekonsiliasi` : ""}`},
        ${`Sinkron otomatis Transfer VHP ${effectiveStart} s.d. ${effectiveEnd}`},
        NULL,
        ${JSON.stringify({ posted_rows: st.posted, pruned_rows: st.pruned, auto_reconciled_rows: st.reconciled, period_start: effectiveStart, period_end: effectiveEnd })}::jsonb,
        'system:vhp-transfer'
      )
    `;
  }

  return {
    posted: totalPosted,
    pruned: totalPruned,
    autoReconciled: totalAutoReconciled,
    stagingMutated: stagingMutatedCount > 0,
    skippedSchemaNotReady: false,
  };
}

function posRangesOverlap(aFrom: string | null, aTo: string | null, bFrom: string, bTo: string): boolean {
  if (!aFrom || !aTo) return true;
  return aFrom <= bTo && aTo >= bFrom;
}

/**
 * Memeriksa apakah pada rentang `[dateFrom, dateTo]` masih ada baris `vhp_pos_daily_consumption`
 * pada bulan `web` terbuka yang belum terposting (`posted_movement_id IS NULL` non-obsolete)
 * atau baris bahan kode lama yang masih terposting (`posted_movement_id IS NOT NULL` obsolete).
 */
async function hasPendingOpenWebPosOutTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  dateFrom: string,
  dateTo: string,
  today: string,
  activeVhpInventoryPeriodMonth?: string | null,
): Promise<boolean> {
  const hasAlertsTbl = Boolean(
    (
      await tx.$queryRaw<{ has_alerts: string | null }[]>`
        SELECT to_regclass('public.vhp_inventory_audit_alerts')::text AS has_alerts
      `
    )[0]?.has_alerts,
  );
  const pendingOpenWebMonths = hasAlertsTbl
    ? await tx.$queryRaw<{ period_month: string }[]>`
        WITH target_months AS (
          SELECT DISTINCT c.period_month AS pm
          FROM public.vhp_pos_daily_consumption c
          WHERE c.property_id = ${propertyId}::uuid
            AND c.sale_date >= ${dateFrom}::date
            AND c.sale_date <= ${dateTo}::date
        ),
        audited_months AS (
          SELECT DISTINCT a.period_month AS pm
          FROM public.vhp_inventory_audit_alerts a
          INNER JOIN target_months tm ON tm.pm = a.period_month
          WHERE a.property_id = ${propertyId}::uuid
          UNION
          SELECT tm.pm AS pm
          FROM public.vhp_cloud_sync_state s
          INNER JOIN target_months tm ON tm.pm <= (s.summary ->> 'period_month')::date
          WHERE s.property_id = ${propertyId}::uuid
            AND s.stream = 'inventory-audit'
            AND s.status = 'ok'
            AND s.summary ->> 'period_month' ~ '^\d{4}-\d{2}-01$'
        ),
        resolved_months AS (
          SELECT tm.pm AS target_month,
                 CASE
                   WHEN am.pm IS NOT NULL THEN tm.pm
                   ELSE (
                     SELECT max(prev.period_month)
                     FROM public.vhp_inventory_audit_alerts prev
                     WHERE prev.property_id = ${propertyId}::uuid
                       AND prev.period_month < tm.pm
                       AND prev.category = 'obsolete_recipe_ingredient'
                   )
                 END AS source_month
          FROM target_months tm
          LEFT JOIN audited_months am ON am.pm = tm.pm
        ),
        effective_obsolete AS (
          SELECT rm.target_month AS period_month, a.item_code
          FROM resolved_months rm
          INNER JOIN public.vhp_inventory_audit_alerts a
            ON a.property_id = ${propertyId}::uuid
           AND a.period_month = rm.source_month
           AND a.category = 'obsolete_recipe_ingredient'
           AND a.item_code IS NOT NULL
        )
        SELECT DISTINCT c.period_month::text AS period_month
        FROM public.vhp_pos_daily_consumption c
        INNER JOIN public.sheet_hk_months m
          ON m.property_id = c.property_id
         AND m.store = c.target_store
         AND m.period_month = c.period_month
        WHERE c.property_id = ${propertyId}::uuid
          AND c.sale_date >= ${dateFrom}::date
          AND c.sale_date <= ${dateTo}::date
          AND c.qty_consumed > 0
          AND m.input_mode = 'web'
          AND (
            (
              c.posted_movement_id IS NULL
              AND NOT EXISTS (
                SELECT 1
                FROM effective_obsolete eo
                WHERE eo.period_month = c.period_month
                  AND eo.item_code = c.item_code
              )
            )
            OR (
              c.posted_movement_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM effective_obsolete eo
                WHERE eo.period_month = c.period_month
                  AND eo.item_code = c.item_code
              )
            )
          )
      `
    : await tx.$queryRaw<{ period_month: string }[]>`
        SELECT DISTINCT c.period_month::text AS period_month
        FROM public.vhp_pos_daily_consumption c
        INNER JOIN public.sheet_hk_months m
          ON m.property_id = c.property_id
         AND m.store = c.target_store
         AND m.period_month = c.period_month
        WHERE c.property_id = ${propertyId}::uuid
          AND c.sale_date >= ${dateFrom}::date
          AND c.sale_date <= ${dateTo}::date
          AND c.qty_consumed > 0
          AND c.posted_movement_id IS NULL
          AND m.input_mode = 'web'
      `;
  return pendingOpenWebMonths.some((r) =>
    isVhpAutoSyncPeriodOpen(r.period_month.slice(0, 10), today, undefined, activeVhpInventoryPeriodMonth ?? null),
  );
}

/**
 * Menghitung ulang COGS, status resep, dan pemakaian bahan POS untuk seluruh bulan terbuka
 * yang sudah memiliki baris di `vhp_pos_daily_sales_audit` tepat setelah Master Barang / Resep VHP berubah,
 * sekaligus menyelaraskan `pos_audit_hash` pada `vhp_cloud_sync_state (stream = 'pos-journal')`.
 */
async function recalculateOpenMonthsAfterCatalogUpdateTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  payloadParam1024?: number | null,
  excludeRange?: { from: string; to: string } | null,
  options?: {
    locksAlreadyHeld?: boolean;
    activeVhpInventoryPeriodMonth?: string | null;
  },
): Promise<{
  ready: boolean;
  mutated: boolean;
  auditCount: number;
  consumptionCount: number;
  outPostedCount: number;
  outDeletedCount: number;
  monthsRecalculated: string[];
}> {
  const ready = await checkPosAuditSchemaReady(tx);
  if (!ready) {
    return {
      ready: false,
      mutated: false,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      monthsRecalculated: [],
    };
  }

  const today = todayISO();
  const monthSpans = await tx.$queryRaw<
    { period_month: string; min_date: string; max_date: string }[]
  >`
    SELECT date_trunc('month', sale_date)::date::text AS period_month,
           min(sale_date)::text AS min_date,
           max(sale_date)::text AS max_date
    FROM public.vhp_pos_daily_sales_audit
    WHERE property_id = ${propertyId}::uuid
    GROUP BY date_trunc('month', sale_date)
    ORDER BY period_month ASC
  `;

  const locksAlreadyHeld = options?.locksAlreadyHeld ?? false;
  const activeVhpInventoryPeriodMonth = options?.activeVhpInventoryPeriodMonth ?? null;
  const openSpans = monthSpans.filter((m) => {
    if (!isVhpAutoSyncPeriodOpen(m.period_month.slice(0, 10), today, undefined, activeVhpInventoryPeriodMonth)) {
      return false;
    }
    if (excludeRange) {
      const spanFrom = m.min_date.slice(0, 10);
      const spanTo = m.max_date.slice(0, 10);
      if (spanFrom >= excludeRange.from && spanTo <= excludeRange.to) {
        return false;
      }
    }
    return true;
  });
  if (openSpans.length === 0) {
    return {
      ready: true,
      mutated: false,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      monthsRecalculated: [],
    };
  }

  const targetPeriodMonths = [...new Set(openSpans.map((s) => s.period_month.slice(0, 10)))];
  for (const pm of targetPeriodMonths) {
    await ensureProactiveWebStockMonthsTx(tx, propertyId, pm, {
      todayIso: today,
      actorLabel: "system:vhp-pos-out",
      reasonPrefix: "Pembukaan otomatis bulan stok saat hitung ulang katalog VHP",
      locksAlreadyHeld,
      activeVhpInventoryPeriodMonth,
    });
  }

  const catalogs = await loadVhpRecipeCatalogsTx(tx, propertyId, {
    costBasisParam1024Override: payloadParam1024,
    targetPeriodMonths,
  });
  if (!catalogs) {
    return {
      ready: true,
      mutated: false,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      monthsRecalculated: [],
    };
  }

  const autoPostOut = isVhpPosAutoPostOutEnabled();
  let auditCount = 0;
  let consumptionCount = 0;
  let outPostedCount = 0;
  let outDeletedCount = 0;
  const monthsRecalculated: string[] = [];

  for (const span of openSpans) {
    const pm = span.period_month.slice(0, 10);
    const dateFrom = span.min_date.slice(0, 10);
    const dateTo = span.max_date.slice(0, 10);
    const existingRows = await tx.$queryRaw<
      {
        sale_date: Date | string;
        dept_no: number;
        outlet_name: string;
        art_no: number;
        item_name: string;
        qty_sold: string;
        qty_cancelled: string;
        sales_amount: string;
        is_complimentary_or_zero: boolean;
      }[]
    >`
      SELECT sale_date::text AS sale_date,
             dept_no::int AS dept_no,
             outlet_name,
             art_no::int AS art_no,
             item_name,
             qty_sold::text AS qty_sold,
             qty_cancelled::text AS qty_cancelled,
             sales_amount::text AS sales_amount,
             is_complimentary_or_zero
      FROM public.vhp_pos_daily_sales_audit
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${dateFrom}::date
        AND sale_date <= ${dateTo}::date
      ORDER BY sale_date ASC, dept_no ASC, art_no ASC
    `;
    if (existingRows.length === 0) continue;

    const seeds: StoredPosAuditSeedRow[] = existingRows.map((r) => ({
      saleDate:
        r.sale_date instanceof Date ? r.sale_date.toISOString().slice(0, 10) : String(r.sale_date).slice(0, 10),
      deptNo: Number(r.dept_no),
      outletName: String(r.outlet_name),
      artNo: Number(r.art_no),
      itemName: String(r.item_name),
      qtySold: Number(r.qty_sold) || 0,
      qtyCancelled: Number(r.qty_cancelled) || 0,
      salesAmount: Number(r.sales_amount) || 0,
      isComplimentaryOrZero: Boolean(r.is_complimentary_or_zero),
    }));

    const rebuilt = recomputePosAuditAndConsumptionFromStoredAudit(seeds, catalogs);
    const newPosAuditHash = computePosAuditAndConsumptionHash(rebuilt, autoPostOut);

    // Cek baca-saja tanpa kunci (jaga urutan kunci global all -> vhp_pos_audit -> sheet_sync:* -> pos-journal):
    // lewati tulis ulang penuh bila hasil hitung ulang identik 100% dengan pos_audit_hash & jumlah baris tersimpan.
    const prevPosState = await tx.$queryRaw<
      {
        prev_hash: string | null;
        prev_from: string | null;
        prev_to: string | null;
        prev_bf_hash: string | null;
        prev_bf_from: string | null;
        prev_bf_to: string | null;
      }[]
    >`
      SELECT summary ->> 'pos_audit_hash' AS prev_hash,
             COALESCE(summary ->> 'pos_audit_from', summary ->> 'date_from') AS prev_from,
             COALESCE(summary ->> 'pos_audit_to', summary ->> 'date_to') AS prev_to,
             summary -> 'last_backfill' ->> 'pos_audit_hash' AS prev_bf_hash,
             COALESCE(summary -> 'last_backfill' ->> 'pos_audit_from', summary -> 'last_backfill' ->> 'period_start') AS prev_bf_from,
             COALESCE(summary -> 'last_backfill' ->> 'pos_audit_to', summary -> 'last_backfill' ->> 'period_end') AS prev_bf_to
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid
        AND stream = 'pos-journal'
      LIMIT 1
    `;
    const prevPos = prevPosState[0];
    const headHashMatched =
      Boolean(prevPos?.prev_hash && prevPos.prev_hash === newPosAuditHash) &&
      prevPos?.prev_from === dateFrom &&
      prevPos?.prev_to === dateTo;
    const bfHashMatched =
      Boolean(prevPos?.prev_bf_hash && prevPos.prev_bf_hash === newPosAuditHash) &&
      prevPos?.prev_bf_from === dateFrom &&
      prevPos?.prev_bf_to === dateTo;
    if ((headHashMatched || bfHashMatched) && existingRows.length === rebuilt.auditRows.length) {
      const existingCons = await tx.$queryRaw<{ cnt: number }[]>`
        SELECT count(*)::int AS cnt
        FROM public.vhp_pos_daily_consumption
        WHERE property_id = ${propertyId}::uuid
          AND sale_date >= ${dateFrom}::date
          AND sale_date <= ${dateTo}::date
      `;
      if ((existingCons[0]?.cnt ?? -1) === rebuilt.consumptionRows.length) {
        const hasPendingOut = autoPostOut
          ? await hasPendingOpenWebPosOutTx(tx, propertyId, dateFrom, dateTo, today, activeVhpInventoryPeriodMonth)
          : false;
        if (!hasPendingOut) {
          continue;
        }
      }
    }

    const persisted = await persistPosAuditAndConsumptionTx(tx, {
      propertyId,
      dateFrom,
      dateTo,
      built: rebuilt,
      autoPostOut,
      todayIso: today,
      actorLabel: "system:vhp-catalog-recalc",
      auditTitlePrefix: "Hitung Ulang Otomatis Pasca Update Resep/Master VHP",
      activeVhpInventoryPeriodMonth,
    });

    auditCount += persisted.auditCount;
    consumptionCount += persisted.consumptionCount;
    outPostedCount += persisted.outPostedCount;
    outDeletedCount += persisted.outDeletedCount;
    monthsRecalculated.push(pm);

    const syncRows = await tx.$queryRaw<{ summary: Record<string, unknown> | null }[]>`
      SELECT summary
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid
        AND stream = 'pos-journal'
      FOR UPDATE
    `;
    const curSummary = syncRows[0]?.summary;
    if (curSummary && typeof curSummary === "object") {
      const nextSummary: Record<string, unknown> = { ...curSummary };
      let syncSummaryChanged = false;

      if (typeof nextSummary.pos_audit_hash === "string") {
        const headFrom =
          typeof nextSummary.pos_audit_from === "string"
            ? nextSummary.pos_audit_from
            : typeof nextSummary.date_from === "string"
              ? nextSummary.date_from
              : null;
        const headTo =
          typeof nextSummary.pos_audit_to === "string"
            ? nextSummary.pos_audit_to
            : typeof nextSummary.date_to === "string"
              ? nextSummary.date_to
              : null;
        if (headFrom === dateFrom && headTo === dateTo) {
          if (nextSummary.pos_audit_hash !== newPosAuditHash) {
            nextSummary.pos_audit_hash = newPosAuditHash;
            syncSummaryChanged = true;
          }
        } else if (posRangesOverlap(headFrom, headTo, dateFrom, dateTo)) {
          delete nextSummary.pos_audit_hash;
          syncSummaryChanged = true;
        }
      }

      if (nextSummary.last_backfill && typeof nextSummary.last_backfill === "object") {
        const bf = { ...(nextSummary.last_backfill as Record<string, unknown>) };
        if (typeof bf.pos_audit_hash === "string") {
          const bfFrom =
            typeof bf.pos_audit_from === "string"
              ? bf.pos_audit_from
              : typeof bf.period_start === "string"
                ? bf.period_start
                : null;
          const bfTo =
            typeof bf.pos_audit_to === "string"
              ? bf.pos_audit_to
              : typeof bf.period_end === "string"
                ? bf.period_end
                : null;
          if (bfFrom === dateFrom && bfTo === dateTo) {
            if (bf.pos_audit_hash !== newPosAuditHash) {
              bf.pos_audit_hash = newPosAuditHash;
              nextSummary.last_backfill = bf;
              syncSummaryChanged = true;
            }
          } else if (posRangesOverlap(bfFrom, bfTo, dateFrom, dateTo)) {
            delete bf.pos_audit_hash;
            nextSummary.last_backfill = bf;
            syncSummaryChanged = true;
          }
        }
      }

      if (syncSummaryChanged) {
        await tx.$executeRaw`
          UPDATE public.vhp_cloud_sync_state
          SET summary = ${JSON.stringify(nextSummary)}::jsonb,
              version = version + 1,
              updated_at = now()
          WHERE property_id = ${propertyId}::uuid
            AND stream = 'pos-journal'
        `;
      }
    }

    await syncObsoleteRecipeAlertsFromConsumptionTx(tx, propertyId, [pm]);
  }

  return {
    ready: true,
    mutated: monthsRecalculated.length > 0,
    auditCount,
    consumptionCount,
    outPostedCount,
    outDeletedCount,
    monthsRecalculated,
  };
}

/**
 * Menjalankan audit malam stok `/data-sheets` vs saldo VHP (`l-bestand` + `l-op`) dan mengganti penuh
 * baris peringatan pada `vhp_inventory_audit_alerts` untuk `(property_id, period_month)`.
 */
const roundAuditQty = (n: number) => Math.round(n * 10_000) / 10_000;
const AUDIT_QTY_EPS = 0.005;

interface PersistInventoryAuditResult {
  ready: boolean;
  mutated: boolean;
  alertsCount: number;
  newItemsInserted: number;
  openingBalancesUpdated: number;
  byCategory: Record<string, number>;
  alertsHash: string | null;
}

async function persistInventoryAuditAlertsTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: InventoryAuditStream,
  activeVhpInventoryPeriodMonth?: string | null,
): Promise<PersistInventoryAuditResult> {
  const tblCheck = await tx.$queryRaw<
    {
      has_alerts: string | null;
      has_items: string | null;
      has_months: string | null;
      has_master: string | null;
      has_cons: string | null;
      has_deleted?: string | null;
      has_recalc_fn?: string | null;
      has_audit_fn?: string | null;
      has_item_section?: boolean | null;
    }[]
  >`
    SELECT to_regclass('public.vhp_inventory_audit_alerts')::text AS has_alerts,
           to_regclass('public.sheet_hk_items')::text AS has_items,
           to_regclass('public.sheet_hk_months')::text AS has_months,
           to_regclass('public.vhp_master_items')::text AS has_master,
           to_regclass('public.vhp_pos_daily_consumption')::text AS has_cons,
           to_regclass('public.sheet_hk_deleted_items')::text AS has_deleted,
           to_regprocedure('public.recalc_web_stock_month(uuid,text,date)')::text AS has_recalc_fn,
           to_regprocedure('public._append_sheet_audit_log(uuid,text,text,text,text,text,text,text,text,text,text,jsonb,jsonb,text)')::text AS has_audit_fn,
           EXISTS (
             SELECT 1
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'sheet_hk_items'
               AND column_name = 'item_section'
           ) AS has_item_section
  `;
  const sc = tblCheck[0];
  if (!sc?.has_alerts || !sc?.has_items || !sc?.has_months) {
    return {
      ready: false,
      mutated: false,
      alertsCount: 0,
      newItemsInserted: 0,
      openingBalancesUpdated: 0,
      byCategory: {},
      alertsHash: null,
    };
  }

  const customMapping = await loadVhpStoreCustomMappingTx(tx, propertyId);
  const auditTodayIso = todayISO();
  const activeVhpAuditMonth =
    activeVhpInventoryPeriodMonth ??
    (stream.full_vhp_snapshot ? normalizeActiveVhpInventoryPeriodMonth(stream.period_month, auditTodayIso) : null);

  // Buka bulan target secara proaktif untuk seluruh gudang yang sudah memiliki bulan sebelumnya (mis. 1 Jan 03:07 WIB).
  await ensureProactiveWebStockMonthsTx(tx, propertyId, stream.period_month, {
    todayIso: auditTodayIso,
    actorLabel: "system:vhp-audit-sync",
    reasonPrefix: "Pembukaan otomatis bulan stok saat audit malam VHP",
    activeVhpInventoryPeriodMonth: activeVhpAuditMonth,
  });

  const monthRows = await tx.$queryRaw<{ store: string; input_mode?: string }[]>`
    SELECT store, input_mode
    FROM public.sheet_hk_months
    WHERE property_id = ${propertyId}::uuid
      AND period_month = ${stream.period_month}::date
  `;
  const openWebStores = new Set<WebStockStore>();
  const editableWebStores = new Set<WebStockStore>();
  for (const r of monthRows) {
    if (!isWebStockStore(r.store)) continue;
    openWebStores.add(r.store);
    if (r.input_mode === "web") {
      editableWebStores.add(r.store);
    }
  }

  type RawSheetItemRow = {
    store: string;
    item_code: string;
    item_name: string;
    unit: string | null;
    item_section?: string | null;
    opening_locked?: boolean | null;
    stock_awal: string;
    total_in: string;
    total_transfer_in: string;
    total_out: string;
    total_transfer_out: string;
    stock_akhir: string;
  };

  const loadRawSheetItems = () =>
    sc.has_item_section
      ? tx.$queryRaw<RawSheetItemRow[]>`
          SELECT store,
                 item_code,
                 item_name,
                 unit,
                 item_section,
                 coalesce(opening_locked, false) AS opening_locked,
                 coalesce(stock_awal, 0)::text AS stock_awal,
                 coalesce(total_in, 0)::text AS total_in,
                 coalesce(total_transfer_in, 0)::text AS total_transfer_in,
                 coalesce(total_out, 0)::text AS total_out,
                 coalesce(total_transfer_out, 0)::text AS total_transfer_out,
                 coalesce(stock_akhir, 0)::text AS stock_akhir
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND period_month = ${stream.period_month}::date
        `
      : tx.$queryRaw<RawSheetItemRow[]>`
          SELECT store,
                 item_code,
                 item_name,
                 unit,
                 coalesce(opening_locked, false) AS opening_locked,
                 coalesce(stock_awal, 0)::text AS stock_awal,
                 coalesce(total_in, 0)::text AS total_in,
                 coalesce(total_transfer_in, 0)::text AS total_transfer_in,
                 coalesce(total_out, 0)::text AS total_out,
                 coalesce(total_transfer_out, 0)::text AS total_transfer_out,
                 coalesce(stock_akhir, 0)::text AS stock_akhir
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND period_month = ${stream.period_month}::date
        `;

  let rawSheetItems = await loadRawSheetItems();

  const rawMasterItems = sc.has_master
    ? await tx.$queryRaw<
        {
          item_code: string;
          item_name: string;
          unit: string | null;
          subgroup_no?: number | null;
          content?: string | null;
          vk_preis?: string | null;
          ek_aktuell?: string | null;
          ek_letzter?: string | null;
        }[]
      >`
        SELECT item_code,
               item_name,
               unit,
               subgroup_no::int AS subgroup_no,
               content::text AS content,
               vk_preis::text AS vk_preis,
               ek_aktuell::text AS ek_aktuell,
               ek_letzter::text AS ek_letzter
        FROM public.vhp_master_items
        WHERE property_id = ${propertyId}::uuid
      `
    : [];

  let newItemsInserted = 0;
  let openingBalancesUpdated = 0;
  if (
    editableWebStores.size > 0 &&
    stream.balances.length > 0 &&
    isVhpAutoSyncPeriodOpen(stream.period_month, auditTodayIso, undefined, activeVhpAuditMonth)
  ) {
    const existingStoreItemKeys = new Set<string>();
    for (const r of rawSheetItems) {
      if (!isWebStockStore(r.store)) continue;
      const code = normalizeVhpArticleCode(r.item_code);
      if (code) existingStoreItemKeys.add(`${r.store}|${code}`);
    }

    const deletedStoreItemKeys = new Set<string>();
    if (sc.has_deleted) {
      const deletedRows = await tx.$queryRaw<{ store: string; item_code: string }[]>`
        SELECT store, item_code
        FROM public.sheet_hk_deleted_items
        WHERE property_id = ${propertyId}::uuid
          AND period_month = ${stream.period_month}::date
      `;
      for (const d of deletedRows) {
        if (!isWebStockStore(d.store)) continue;
        const code = normalizeVhpArticleCode(d.item_code);
        if (code) deletedStoreItemKeys.add(`${d.store}|${code}`);
      }
    }

    const masterMetaByCode = new Map<
      string,
      { itemName: string; unit: string | null; content: number; avgPrice: number | null; lastPrice: number | null }
    >();
    for (const m of rawMasterItems) {
      const code = normalizeVhpArticleCode(m.item_code);
      if (!code) continue;
      const parsedContent = Number(m.content ?? 1);
      const vk = Number(m.vk_preis ?? 0);
      const ek = Number(m.ek_aktuell ?? 0);
      const ekLast = Number(m.ek_letzter ?? 0);
      const avgPrice = Number.isFinite(vk) && vk > 0 ? vk : Number.isFinite(ek) && ek > 0 ? ek : null;
      const lastPrice =
        Number.isFinite(ek) && ek > 0 ? ek : Number.isFinite(ekLast) && ekLast > 0 ? ekLast : avgPrice;
      masterMetaByCode.set(code, {
        itemName: m.item_name.trim() || code,
        unit: m.unit?.trim() || null,
        content: Number.isFinite(parsedContent) && parsedContent > 0 ? parsedContent : 1,
        avgPrice,
        lastPrice,
      });
    }

    const aggMissing = new Map<
      string,
      { store: WebStockStore; itemCode: string; openingQty: number; inQty: number; outQty: number; actualQty: number }
    >();
    for (const b of stream.balances) {
      const targetStore = mapVhpStoreToDailyInventoryStore(b.store_no, b.item_code, customMapping);
      // Gudang tak terpetakan (mis. 02 GENERAL STORE (JKT)) dikecualikan secara ketat dari /data-sheets.
      if (!targetStore || !editableWebStores.has(targetStore)) continue;
      const code = normalizeVhpArticleCode(b.item_code);
      if (!code) continue;
      const key = `${targetStore}|${code}`;
      if (existingStoreItemKeys.has(key) || deletedStoreItemKeys.has(key)) continue;
      const prev = aggMissing.get(key) ?? {
        store: targetStore,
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
      aggMissing.set(key, prev);
    }

    const byStore = new Map<WebStockStore, Array<{ store: WebStockStore; itemCode: string; openingQty: number }>>();
    for (const entry of aggMissing.values()) {
      const isActive =
        Math.abs(entry.openingQty) > AUDIT_QTY_EPS ||
        Math.abs(entry.inQty) > AUDIT_QTY_EPS ||
        Math.abs(entry.outQty) > AUDIT_QTY_EPS ||
        Math.abs(entry.actualQty) > AUDIT_QTY_EPS;
      if (!isActive) continue;
      const list = byStore.get(entry.store) ?? [];
      list.push({ store: entry.store, itemCode: entry.itemCode, openingQty: roundAuditQty(entry.openingQty) });
      byStore.set(entry.store, list);
    }

    const plannedOpeningUpdates = planVhpOpeningBalanceSync({
      fullVhpSnapshot: stream.full_vhp_snapshot,
      editableWebStores,
      vhpBalances: stream.balances,
      sheetItems: rawSheetItems
        .filter((r) => isWebStockStore(r.store))
        .map((r) => ({
          store: r.store as WebStockStore,
          item_code: r.item_code,
          item_name: r.item_name,
          stock_awal: Number(r.stock_awal) || 0,
          item_section: r.item_section ?? null,
          opening_locked: Boolean(r.opening_locked),
        })),
      masterItems: rawMasterItems,
      customMapping,
    });
    const openingUpdatesByStore = new Map<WebStockStore, VhpOpeningBalanceUpdatePlan[]>();
    for (const upd of plannedOpeningUpdates) {
      const list = openingUpdatesByStore.get(upd.store) ?? [];
      list.push(upd);
      openingUpdatesByStore.set(upd.store, list);
    }

    // Kunci seluruh gudang yang akan menerima barang baru atau penyesuaian stok awal secara alfabetis ketat agar bebas deadlock.
    const orderedStores = [...new Set<WebStockStore>([...byStore.keys(), ...openingUpdatesByStore.keys()])].sort(
      (a, b) => (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const store of orderedStores) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`sheet_sync:${store}:${propertyId}`}))
      `;
    }

    for (const store of orderedStores) {
      const candidates = (byStore.get(store) ?? []).sort((a, b) =>
        a.itemCode < b.itemCode ? -1 : a.itemCode > b.itemCode ? 1 : 0,
      );
      const openingUpdates = openingUpdatesByStore.get(store) ?? [];
      let storeInserted = 0;
      let storeOpeningUpdated = 0;
      const actuallyUpdatedOpeningCodes = new Set<string>();

      if (candidates.length > 0) {
        const maxRowRes = await tx.$queryRaw<{ max_row_no: number }[]>`
          SELECT coalesce(max(row_no), 0)::int AS max_row_no
          FROM public.sheet_hk_items
          WHERE property_id = ${propertyId}::uuid
            AND store = ${store}
            AND period_month = ${stream.period_month}::date
        `;
        let nextRowNo = Number(maxRowRes[0]?.max_row_no ?? 0);

        for (let i = 0; i < candidates.length; i += INSERT_CHUNK) {
          const batch = candidates.slice(i, i + INSERT_CHUNK);
          const vals = batch.map((c) => {
            nextRowNo += 1;
            const meta = masterMetaByCode.get(c.itemCode);
            const itemName = meta?.itemName ?? c.itemCode;
            const unit = meta?.unit ?? null;
            const content = meta?.content ?? 1;
            const avgPrice = meta?.avgPrice ?? null;
            const lastPrice = meta?.lastPrice ?? null;
            const stockVal =
              avgPrice !== null && avgPrice >= 0 && c.openingQty >= 0 ? roundAuditQty(c.openingQty * avgPrice) : null;
            return Prisma.sql`(
              ${propertyId}::uuid,
              ${store},
              ${stream.period_month}::date,
              ${nextRowNo}::int,
              ${c.itemCode},
              ${itemName},
              ${unit},
              ${content}::numeric,
              ${c.openingQty}::numeric,
              0, 0, 0, 0,
              ${c.openingQty}::numeric,
              ${avgPrice}::numeric,
              ${lastPrice}::numeric,
              ${stockVal}::numeric,
              1,
              ${c.openingQty !== 0}::boolean, false, false
            )`;
          });
          const insertedRows = await tx.$queryRaw<{ item_code: string }[]>`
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
          storeInserted += insertedRows.length;
          newItemsInserted += insertedRows.length;
        }
      }

      if (openingUpdates.length > 0) {
        const nonWipGuard = sc.has_item_section
          ? Prisma.sql`AND coalesce(i.item_section, 'standard') <> 'semi_finished'`
          : Prisma.empty;
        for (let i = 0; i < openingUpdates.length; i += INSERT_CHUNK) {
          const batch = openingUpdates.slice(i, i + INSERT_CHUNK);
          const vals = batch.map((u) => Prisma.sql`(${u.rawItemCode}::text, ${u.vhpOpeningQty}::numeric)`);
          const updatedRows = await tx.$queryRaw<{ item_code: string }[]>`
            UPDATE public.sheet_hk_items AS i
            SET stock_awal = v.vhp_opening,
                stock_akhir = coalesce(v.vhp_opening, 0)
                  + coalesce(i.total_in, 0)
                  + coalesce(i.total_transfer_in, 0)
                  - coalesce(i.total_out, 0)
                  - coalesce(i.total_transfer_out, 0),
                stock_value = CASE
                  WHEN i.average_price IS NOT NULL
                    AND i.average_price >= 0
                    AND (
                      coalesce(v.vhp_opening, 0)
                      + coalesce(i.total_in, 0)
                      + coalesce(i.total_transfer_in, 0)
                      - coalesce(i.total_out, 0)
                      - coalesce(i.total_transfer_out, 0)
                    ) >= 0
                  THEN (
                    coalesce(v.vhp_opening, 0)
                    + coalesce(i.total_in, 0)
                    + coalesce(i.total_transfer_in, 0)
                    - coalesce(i.total_out, 0)
                    - coalesce(i.total_transfer_out, 0)
                  ) * i.average_price
                  ELSE NULL
                END,
                version = i.version + 1,
                updated_at = now()
            FROM (VALUES ${Prisma.join(vals)}) AS v(item_code, vhp_opening)
            WHERE abs(coalesce(i.stock_awal, 0) - v.vhp_opening) > ${OPENING_SYNC_EPS}::numeric
              ${nonWipGuard}
              AND i.property_id = ${propertyId}::uuid
              AND i.store = ${store}
              AND i.period_month = ${stream.period_month}::date
              AND i.item_code = v.item_code
            RETURNING i.item_code
          `;
          for (const r of updatedRows) {
            actuallyUpdatedOpeningCodes.add(r.item_code);
          }
          storeOpeningUpdated += updatedRows.length;
          openingBalancesUpdated += updatedRows.length;
        }
      }

      if (storeInserted > 0 || storeOpeningUpdated > 0) {
        if (sc.has_recalc_fn) {
          await tx.$executeRaw`
            SELECT public.recalc_web_stock_month(
              ${propertyId}::uuid,
              ${store},
              ${stream.period_month}::date
            )
          `;
        }
        if (sc.has_audit_fn) {
          if (storeInserted > 0) {
            await tx.$executeRaw`
              SELECT public._append_sheet_audit_log(
                ${propertyId}::uuid,
                'stock',
                ${store},
                ${stream.period_month},
                'item_create',
                'month',
                ${stream.period_month},
                NULL,
                ${`Tarik barang baru VHP (${store})`},
                ${`Menarik otomatis ${storeInserted} barang aktif VHP dengan stok awal VHP`},
                ${`Sinkron otomatis barang aktif VHP (${stream.business_date})`},
                NULL,
                ${JSON.stringify({ inserted_count: storeInserted, item_codes: candidates.slice(0, 50).map((c) => c.itemCode) })}::jsonb,
                'system:vhp-audit-sync'
              )
            `;
          }
          if (storeOpeningUpdated > 0) {
            const appliedOpeningUpdates = openingUpdates.filter((u) => actuallyUpdatedOpeningCodes.has(u.rawItemCode));
            await tx.$executeRaw`
              SELECT public._append_sheet_audit_log(
                ${propertyId}::uuid,
                'stock',
                ${store},
                ${stream.period_month},
                'item_update',
                'month',
                ${stream.period_month},
                NULL,
                ${`Selaraskan stok awal ke VHP (${store})`},
                ${`Menyesuaikan otomatis stok awal ${storeOpeningUpdated} barang sesuai saldo awal VHP (akhir bulan sebelumnya)`},
                ${`Sinkron otomatis stok awal VHP (${stream.business_date})`},
                NULL,
                ${JSON.stringify({
                  updated_opening_count: storeOpeningUpdated,
                  changes: appliedOpeningUpdates.slice(0, 50).map((u) => ({
                    item_code: u.itemCode,
                    from: u.currentStockAwal,
                    to: u.vhpOpeningQty,
                  })),
                })}::jsonb,
                'system:vhp-audit-sync'
              )
            `;
          }
        }
      }
    }

    if (newItemsInserted > 0 || openingBalancesUpdated > 0) {
      rawSheetItems = await loadRawSheetItems();
    }
  }

  const sheetItems = rawSheetItems
    .filter((r) => isWebStockStore(r.store))
    .map((r) => ({
      store: r.store as WebStockStore,
      item_code: r.item_code,
      item_name: r.item_name,
      unit: r.unit,
      stock_awal: Number(r.stock_awal) || 0,
      total_in: Number(r.total_in) || 0,
      total_transfer_in: Number(r.total_transfer_in) || 0,
      total_out: Number(r.total_out) || 0,
      total_transfer_out: Number(r.total_transfer_out) || 0,
      stock_akhir: Number(r.stock_akhir) || 0,
    }));

  const rawOutVhp = await tx.$queryRaw<{ store: string; item_code: string; qty_out: string }[]>`
    SELECT store,
           item_code,
           coalesce(sum(coalesce(qty_out, 0)), 0)::text AS qty_out
    FROM public.sheet_hk_movements
    WHERE property_id = ${propertyId}::uuid
      AND period_month = ${stream.period_month}::date
      AND movement_kind = 'out_vhp'
      AND reconciled_by_movement_id IS NULL
    GROUP BY store, item_code
  `;
  const sheetOutVhpByStoreItem = new Map<string, number>();
  for (const r of rawOutVhp) {
    if (!isWebStockStore(r.store)) continue;
    const code = normalizeVhpArticleCode(r.item_code);
    if (!code) continue;
    sheetOutVhpByStoreItem.set(`${r.store}|${code}`, Number(r.qty_out) || 0);
  }

  const masterItems = rawMasterItems.map((m) => ({
    item_code: m.item_code,
    item_name: m.item_name,
    unit: m.unit,
    subgroup_no: m.subgroup_no ?? null,
  }));

  const rawPosCons = sc.has_cons
    ? await tx.$queryRaw<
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
          AND period_month = ${stream.period_month}::date
        GROUP BY item_code, target_store, outlet_name
      `
    : [];

  const posConsumption = rawPosCons
    .filter((r) => isWebStockStore(r.target_store))
    .map((r) => {
      const flatMenus = flattenAggregatedMenuBreakdowns(r.menu_breakdowns);
      return {
        item_code: r.item_code,
        item_name: r.item_name,
        unit: r.unit,
        target_store: r.target_store as WebStockStore,
        outlet_name: r.outlet_name,
        qty_consumed: Number(r.qty_consumed) || 0,
        total_cogs: Number(r.total_cogs) || 0,
        ...(flatMenus.length > 0 ? { menu_breakdown: flatMenus } : {}),
      };
    });

  const alerts = computeNightlyInventoryAuditAlerts({
    auditDate: stream.business_date,
    periodMonth: stream.period_month,
    fullVhpSnapshot: stream.full_vhp_snapshot,
    vhpBalances: stream.balances,
    sheetItems,
    sheetOutVhpByStoreItem,
    masterItems,
    posConsumption,
    customMapping,
    openWebStores: openWebStores.size > 0 ? openWebStores : undefined,
  });

  const byCategory: Record<string, number> = {};
  for (const a of alerts) {
    byCategory[a.category] = (byCategory[a.category] ?? 0) + 1;
  }

  const alertsHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        alerts.map((a) => [
          a.auditDate,
          a.periodMonth,
          a.store,
          a.category,
          a.severity,
          a.itemCode,
          a.itemName,
          a.sheetQty,
          a.vhpQty,
          a.deltaQty,
          a.summaryText,
          canonicalJson(a.details),
        ]),
      ),
    )
    .digest("hex");

  const prevAuditState = await tx.$queryRaw<{ summary: Record<string, unknown> | null }[]>`
    SELECT summary
    FROM public.vhp_cloud_sync_state
    WHERE property_id = ${propertyId}::uuid
      AND stream = 'inventory-audit'
      AND status = 'ok'
    LIMIT 1
  `;
  const prevSummary = prevAuditState[0]?.summary;
  if (
    prevSummary &&
    typeof prevSummary === "object" &&
    prevSummary.alerts_hash === alertsHash &&
    prevSummary.business_date === stream.business_date &&
    prevSummary.period_month === stream.period_month &&
    Number(prevSummary.alerts_count) === alerts.length &&
    newItemsInserted === 0 &&
    openingBalancesUpdated === 0
  ) {
    return {
      ready: true,
      mutated: false,
      alertsCount: alerts.length,
      newItemsInserted,
      openingBalancesUpdated,
      byCategory,
      alertsHash,
    };
  }

  await tx.$executeRaw`
    DELETE FROM public.vhp_inventory_audit_alerts
    WHERE property_id = ${propertyId}::uuid
      AND period_month = ${stream.period_month}::date
  `;

  for (let i = 0; i < alerts.length; i += INSERT_CHUNK) {
    const batch = alerts.slice(i, i + INSERT_CHUNK);
    const values = batch.map(
      (a) =>
        Prisma.sql`(
          ${propertyId}::uuid,
          ${a.auditDate}::date,
          ${a.periodMonth}::date,
          ${a.store},
          ${a.category},
          ${a.severity},
          ${a.itemCode},
          ${a.itemName},
          ${a.sheetQty}::numeric,
          ${a.vhpQty}::numeric,
          ${a.deltaQty}::numeric,
          ${a.summaryText},
          ${JSON.stringify(a.details)}::jsonb,
          now()
        )`,
    );
    await tx.$executeRaw`
      INSERT INTO public.vhp_inventory_audit_alerts (
        property_id, audit_date, period_month, store, category, severity,
        item_code, item_name, sheet_qty, vhp_qty, delta_qty, summary_text, details, vhp_synced_at
      )
      VALUES ${Prisma.join(values)}
    `;
  }

  return {
    ready: true,
    mutated: true,
    alertsCount: alerts.length,
    newItemsInserted,
    openingBalancesUpdated,
    byCategory,
    alertsHash,
  };
}

async function persistPnlStream(
  tx: Prisma.TransactionClient,
  propertyId: string,
  pnl: PnlStream,
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];

  // 0. Guard anti-downgrade: bulan yang sudah tutup buku (status='closed_gl' dengan data closed_gl non-nol)
  //    tidak boleh diturunkan kembali ke live_provisional/gl_with_inv secara tidak sah saat batas tutup buku
  //    payload (incomingMaxClosedYm) masih mencakup bulan tersebut (atau kosong), tetapi tetap mengizinkan
  //    pembukaan ulang sah bila accounting_close VHP benar-benar mundur di bawah bulan tersebut.
  const incomingMonths = [
    ...new Set([
      ...pnl.month_statuses.map((ms) => ms.period_month),
      ...pnl.entries.map((e) => e.period_month),
    ]),
  ];
  const incomingClosedGlNonZeroMonths = new Set<string>();
  for (const e of pnl.entries) {
    if (e.source_kind === "closed_gl" && Math.abs(Number(e.amount) || 0) >= 0.005) {
      incomingClosedGlNonZeroMonths.add(e.period_month);
    }
  }

  const protectedClosedMonths = new Set<string>();
  const existingClosedSet = new Set<string>();
  const incomingClosedYmCandidates: string[] = [];
  if (pnl.closing_dates?.accounting_close) {
    incomingClosedYmCandidates.push(pnl.closing_dates.accounting_close.slice(0, 7));
  }
  for (const ms of pnl.month_statuses) {
    if (ms.accounting_close_date) incomingClosedYmCandidates.push(ms.accounting_close_date.slice(0, 7));
    if (ms.status === "closed_gl" || ms.has_close_month) incomingClosedYmCandidates.push(ms.period_month);
  }
  for (const ym of incomingClosedGlNonZeroMonths) {
    incomingClosedYmCandidates.push(ym);
  }
  const incomingMaxClosedYm =
    incomingClosedYmCandidates.length > 0 ? [...incomingClosedYmCandidates].sort().at(-1)! : null;

  if (incomingMonths.length > 0) {
    const existingClosed = await tx.$queryRaw<
      { period_month: string; accounting_close_date: string | null }[]
    >`
      SELECT ms.period_month,
             ms.accounting_close_date::text AS accounting_close_date
      FROM public.vhp_pnl_month_status ms
      WHERE ms.property_id = ${propertyId}::uuid
        AND ms.period_month = ANY(${incomingMonths}::text[])
        AND ms.status = 'closed_gl'
        AND EXISTS (
          SELECT 1
          FROM public.vhp_pnl_entries e
          WHERE e.property_id = ms.property_id
            AND e.period_month = ms.period_month
            AND e.source_kind = 'closed_gl'
            AND abs(e.amount) >= 0.005
        )
    `;
    for (const row of existingClosed) {
      existingClosedSet.add(row.period_month);
      if (!incomingMaxClosedYm || row.period_month <= incomingMaxClosedYm) {
        protectedClosedMonths.add(row.period_month);
      }
    }
  }

  // 1. Upsert status tutup buku per bulan secara idempoten (tahan anti-downgrade).
  const blockedDowngradeMonths = new Set<string>();
  for (const ms of pnl.month_statuses) {
    if (protectedClosedMonths.has(ms.period_month) && ms.status !== "closed_gl") {
      blockedDowngradeMonths.add(ms.period_month);
      warnings.push(
        `Guard anti-downgrade P&L: status closed_gl bulan ${ms.period_month} dipertahankan (menolak penurunan ke ${ms.status}).`,
      );
      continue;
    }
    const guardNotDowngradingClosed =
      ms.status !== "closed_gl" && protectedClosedMonths.has(ms.period_month)
        ? Prisma.sql`AND public.vhp_pnl_month_status.status <> 'closed_gl'`
        : Prisma.empty;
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
      WHERE (
        public.vhp_pnl_month_status.status IS DISTINCT FROM EXCLUDED.status
        OR public.vhp_pnl_month_status.has_close_month IS DISTINCT FROM EXCLUDED.has_close_month
        OR public.vhp_pnl_month_status.has_out_to_gl IS DISTINCT FROM EXCLUDED.has_out_to_gl
        OR public.vhp_pnl_month_status.has_jv_inv IS DISTINCT FROM EXCLUDED.has_jv_inv
        OR public.vhp_pnl_month_status.has_rcv_to_gl IS DISTINCT FROM EXCLUDED.has_rcv_to_gl
        OR public.vhp_pnl_month_status.has_payroll IS DISTINCT FROM EXCLUDED.has_payroll
        OR public.vhp_pnl_month_status.accounting_close_date IS DISTINCT FROM EXCLUDED.accounting_close_date
        OR public.vhp_pnl_month_status.inventory_gl_date IS DISTINCT FROM EXCLUDED.inventory_gl_date
        OR public.vhp_pnl_month_status.rcv_gl_date IS DISTINCT FROM EXCLUDED.rcv_gl_date
        OR public.vhp_pnl_month_status.data_through IS DISTINCT FROM EXCLUDED.data_through
      )
      ${guardNotDowngradingClosed}
    `;
  }

  // 2. Ganti baris fakta secara penuh untuk setiap bulan yang dikirim (mencegah baris hantu bila semua voucher/stock-out
  //    dibatalkan menjadi 0 baris), sambil melindungi baris closed_gl bulan tertutup agar tidak terhapus oleh payload kosong.
  const replaceKeys = new Set<string>();
  for (const e of pnl.entries) {
    if (blockedDowngradeMonths.has(e.period_month)) {
      continue;
    }
    if (
      e.source_kind === "closed_gl" &&
      protectedClosedMonths.has(e.period_month) &&
      !incomingClosedGlNonZeroMonths.has(e.period_month)
    ) {
      continue;
    }
    replaceKeys.add(`${e.period_month}|${e.source_kind}`);
  }
  for (const ms of pnl.month_statuses) {
    if (blockedDowngradeMonths.has(ms.period_month)) {
      continue;
    }
    if (ms.has_close_month) {
      if (!protectedClosedMonths.has(ms.period_month) || incomingClosedGlNonZeroMonths.has(ms.period_month)) {
        replaceKeys.add(`${ms.period_month}|closed_gl`);
      }
      replaceKeys.add(`${ms.period_month}|stock_out`);
      replaceKeys.add(`${ms.period_month}|store_transfer`);
    } else {
      if (existingClosedSet.has(ms.period_month) && !protectedClosedMonths.has(ms.period_month)) {
        replaceKeys.add(`${ms.period_month}|closed_gl`);
      }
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
  const rows: PnlEntryInput[] = pnl.entries.filter(
    (r) =>
      !blockedDowngradeMonths.has(r.period_month) &&
      !(
        r.source_kind === "closed_gl" &&
        protectedClosedMonths.has(r.period_month) &&
        !incomingClosedGlNonZeroMonths.has(r.period_month)
      ),
  );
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

  return { warnings };
}

/**
 * Menyimpan katalog Master Gudang (`vhp_stores`) dan Master Barang (`vhp_master_items`)
 * secara atomik & idempoten. Dilewati bersih bila migrasi 0114 belum diterapkan.
 */
async function upsertVhpInventoryMaster(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: InventoryMasterStream,
): Promise<{
  ready: boolean;
  storesCount: number;
  itemsCount: number;
  mutatedStoresCount: number;
  mutatedItemCodes: string[];
}> {
  const check = await tx.$queryRaw<{ has_stores: string | null; has_items: string | null }[]>`
    SELECT to_regclass('public.vhp_stores')::text AS has_stores,
           to_regclass('public.vhp_master_items')::text AS has_items
  `;
  if (!check[0]?.has_stores || !check[0]?.has_items) {
    return { ready: false, storesCount: 0, itemsCount: 0, mutatedStoresCount: 0, mutatedItemCodes: [] };
  }

  const customMapping = parseVhpStoreMapping(process.env.VHP_STORE_MAPPING_JSON);
  const storeDedup = new Map<string, { store_no: string; store_name: string; daily_store: string | null }>();
  for (const s of stream.stores) {
    const sno = s.store_no.trim();
    if (!sno) continue;
    storeDedup.set(sno, {
      store_no: sno,
      store_name: s.name.trim(),
      daily_store: mapVhpStoreToDailyInventoryStore(sno, null, customMapping),
    });
  }
  const uniqueStores = [...storeDedup.values()];
  let mutatedStoresCount = 0;
  if (uniqueStores.length > 0) {
    mutatedStoresCount = await tx.$executeRaw`
      INSERT INTO public.vhp_stores (property_id, store_no, store_name, daily_store, vhp_synced_at, updated_at)
      SELECT ${propertyId}::uuid, x.store_no, x.store_name, x.daily_store, now(), now()
      FROM jsonb_to_recordset(${JSON.stringify(uniqueStores)}::jsonb)
        AS x(store_no text, store_name text, daily_store text)
      ON CONFLICT (property_id, store_no) DO UPDATE
      SET store_name = EXCLUDED.store_name,
          daily_store = EXCLUDED.daily_store,
          vhp_synced_at = now(),
          updated_at = now()
      WHERE public.vhp_stores.store_name IS DISTINCT FROM EXCLUDED.store_name
         OR public.vhp_stores.daily_store IS DISTINCT FROM EXCLUDED.daily_store
    `;
  }

  const groupNameByNo = new Map<number, string>(stream.main_groups.map((g) => [g.group_no, g.name.trim()]));
  const subNameByNo = new Map<number, string>(stream.subgroups.map((s) => [s.subgroup_no, s.name.trim()]));

  // Deduplikasi berdasarkan kode barang ternormalisasi agar ON CONFLICT DO UPDATE tidak pernah gagal (PG 21000).
  const itemDedup = new Map<
    string,
    {
      item_code: string;
      item_name: string;
      main_group_no: number;
      main_group_name: string | null;
      subgroup_no: number;
      subgroup_name: string | null;
      unit: string | null;
      delivery_unit: string | null;
      content: number;
      delivery_factor: number | null;
      vk_preis: number;
      ek_aktuell: number;
      ek_letzter: number;
      min_stock: number | null;
    }
  >();
  for (const it of stream.items) {
    const code = normalizeVhpArticleCode(it.item_code);
    if (!code) continue;
    const content = Number.isFinite(it.content) && it.content > 0 ? it.content : 1;
    itemDedup.set(code, {
      item_code: code,
      item_name: it.name.trim(),
      main_group_no: it.main_group_no,
      main_group_name: groupNameByNo.get(it.main_group_no) ?? null,
      subgroup_no: it.subgroup_no,
      subgroup_name: subNameByNo.get(it.subgroup_no) ?? null,
      unit: it.unit?.trim() || null,
      delivery_unit: it.delivery_unit?.trim() || null,
      content,
      delivery_factor: it.delivery_factor ?? null,
      vk_preis: it.vk_preis,
      ek_aktuell: it.ek_aktuell,
      ek_letzter: it.ek_letzter,
      min_stock: it.min_stock ?? null,
    });
  }
  const uniqueItems = [...itemDedup.values()];
  const mutatedItemCodes: string[] = [];
  for (let i = 0; i < uniqueItems.length; i += CATALOG_BULK_CHUNK) {
    const batch = uniqueItems.slice(i, i + CATALOG_BULK_CHUNK);
    const mutatedRows = await tx.$queryRaw<{ item_code: string }[]>`
      INSERT INTO public.vhp_master_items (
        property_id, item_code, item_name, main_group_no, main_group_name, subgroup_no, subgroup_name,
        unit, delivery_unit, content, delivery_factor, vk_preis, ek_aktuell, ek_letzter, min_stock,
        is_active, vhp_synced_at, updated_at
      )
      SELECT ${propertyId}::uuid, x.item_code, x.item_name, x.main_group_no, x.main_group_name,
             x.subgroup_no, x.subgroup_name, x.unit, x.delivery_unit, x.content, x.delivery_factor,
             x.vk_preis, x.ek_aktuell, x.ek_letzter, x.min_stock, true, now(), now()
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
        item_code text, item_name text, main_group_no int, main_group_name text,
        subgroup_no int, subgroup_name text, unit text, delivery_unit text,
        content numeric, delivery_factor numeric, vk_preis numeric, ek_aktuell numeric,
        ek_letzter numeric, min_stock numeric
      )
      ON CONFLICT (property_id, item_code) DO UPDATE
      SET item_name = EXCLUDED.item_name,
          main_group_no = EXCLUDED.main_group_no,
          main_group_name = EXCLUDED.main_group_name,
          subgroup_no = EXCLUDED.subgroup_no,
          subgroup_name = EXCLUDED.subgroup_name,
          unit = EXCLUDED.unit,
          delivery_unit = EXCLUDED.delivery_unit,
          content = EXCLUDED.content,
          delivery_factor = EXCLUDED.delivery_factor,
          vk_preis = EXCLUDED.vk_preis,
          ek_aktuell = EXCLUDED.ek_aktuell,
          ek_letzter = EXCLUDED.ek_letzter,
          min_stock = EXCLUDED.min_stock,
          is_active = true,
          vhp_synced_at = now(),
          updated_at = now()
      WHERE public.vhp_master_items.item_name IS DISTINCT FROM EXCLUDED.item_name
         OR public.vhp_master_items.main_group_no IS DISTINCT FROM EXCLUDED.main_group_no
         OR public.vhp_master_items.main_group_name IS DISTINCT FROM EXCLUDED.main_group_name
         OR public.vhp_master_items.subgroup_no IS DISTINCT FROM EXCLUDED.subgroup_no
         OR public.vhp_master_items.subgroup_name IS DISTINCT FROM EXCLUDED.subgroup_name
         OR public.vhp_master_items.unit IS DISTINCT FROM EXCLUDED.unit
         OR public.vhp_master_items.delivery_unit IS DISTINCT FROM EXCLUDED.delivery_unit
         OR public.vhp_master_items.content IS DISTINCT FROM EXCLUDED.content
         OR public.vhp_master_items.delivery_factor IS DISTINCT FROM EXCLUDED.delivery_factor
         OR public.vhp_master_items.vk_preis IS DISTINCT FROM EXCLUDED.vk_preis
         OR public.vhp_master_items.ek_aktuell IS DISTINCT FROM EXCLUDED.ek_aktuell
         OR public.vhp_master_items.ek_letzter IS DISTINCT FROM EXCLUDED.ek_letzter
         OR public.vhp_master_items.min_stock IS DISTINCT FROM EXCLUDED.min_stock
         OR public.vhp_master_items.is_active IS DISTINCT FROM true
      RETURNING item_code
    `;
    for (const r of mutatedRows) {
      if (r.item_code) mutatedItemCodes.push(r.item_code);
    }
  }

  return {
    ready: true,
    storesCount: uniqueStores.length,
    itemsCount: uniqueItems.length,
    mutatedStoresCount,
    mutatedItemCodes,
  };
}

/**
 * Memeriksa apakah kode barang Master VHP yang berubah dipakai oleh resep POS (`vhp_recipe_lines`),
 * artikel POS stok langsung tanpa resep (`vhp_pos_articles.stock_art_no`, mis. minuman botol/retail),
 * atau baris konsumsi POS (`vhp_pos_daily_consumption`), sehingga barang non-POS (mis. Engineering/HK)
 * tetap hemat tanpa pernah melewatkan perubahan harga/satuan item jualan kasir.
 */
async function hasRecipeOrConsumptionImpactTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  itemCodes: readonly string[],
): Promise<boolean> {
  if (itemCodes.length === 0) return false;
  const check = await tx.$queryRaw<{ has_lin: string | null; has_cons: string | null; has_art?: string | null }[]>`
    SELECT to_regclass('public.vhp_recipe_lines')::text AS has_lin,
           to_regclass('public.vhp_pos_daily_consumption')::text AS has_cons,
           to_regclass('public.vhp_pos_articles')::text AS has_art
  `;
  const hasLin = Boolean(check[0]?.has_lin);
  const hasCons = Boolean(check[0]?.has_cons);
  const hasArt = Boolean(check[0]?.has_art);
  if (!hasLin && !hasCons && !hasArt) return false;

  const codes = [...new Set(itemCodes.filter(Boolean))];
  if (codes.length === 0) return false;

  if (hasLin && hasCons && hasArt) {
    const hit = await tx.$queryRaw<{ hit: boolean }[]>`
      SELECT (
        EXISTS (
          SELECT 1
          FROM public.vhp_recipe_lines rl
          WHERE rl.property_id = ${propertyId}::uuid
            AND rl.is_subrecipe = false
            AND rl.component_code = ANY(${codes}::text[])
        )
        OR EXISTS (
          SELECT 1
          FROM public.vhp_pos_daily_consumption c
          WHERE c.property_id = ${propertyId}::uuid
            AND c.item_code = ANY(${codes}::text[])
        )
        OR EXISTS (
          SELECT 1
          FROM public.vhp_pos_articles pa
          WHERE pa.property_id = ${propertyId}::uuid
            AND pa.stock_art_no > 0
            AND (
              pa.stock_art_no::text = ANY(${codes}::text[])
              OR lpad(pa.stock_art_no::text, 7, '0') = ANY(${codes}::text[])
            )
        )
      ) AS hit
    `;
    return Boolean(hit[0]?.hit);
  }
  if (hasLin && hasCons) {
    const hit = await tx.$queryRaw<{ hit: boolean }[]>`
      SELECT (
        EXISTS (
          SELECT 1
          FROM public.vhp_recipe_lines rl
          WHERE rl.property_id = ${propertyId}::uuid
            AND rl.is_subrecipe = false
            AND rl.component_code = ANY(${codes}::text[])
        )
        OR EXISTS (
          SELECT 1
          FROM public.vhp_pos_daily_consumption c
          WHERE c.property_id = ${propertyId}::uuid
            AND c.item_code = ANY(${codes}::text[])
        )
      ) AS hit
    `;
    return Boolean(hit[0]?.hit);
  }
  if (hasLin) {
    const hit = await tx.$queryRaw<{ hit: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM public.vhp_recipe_lines rl
        WHERE rl.property_id = ${propertyId}::uuid
          AND rl.is_subrecipe = false
          AND rl.component_code = ANY(${codes}::text[])
      ) AS hit
    `;
    if (hit[0]?.hit) return true;
  }
  if (hasCons) {
    const hit = await tx.$queryRaw<{ hit: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM public.vhp_pos_daily_consumption c
        WHERE c.property_id = ${propertyId}::uuid
          AND c.item_code = ANY(${codes}::text[])
      ) AS hit
    `;
    if (hit[0]?.hit) return true;
  }
  if (hasArt) {
    const hit = await tx.$queryRaw<{ hit: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM public.vhp_pos_articles pa
        WHERE pa.property_id = ${propertyId}::uuid
          AND pa.stock_art_no > 0
          AND (
            pa.stock_art_no::text = ANY(${codes}::text[])
            OR lpad(pa.stock_art_no::text, 7, '0') = ANY(${codes}::text[])
          )
      ) AS hit
    `;
    if (hit[0]?.hit) return true;
  }
  return false;
}

/**
 * Menyimpan katalog Artikel POS (`vhp_pos_articles`), Header Resep (`vhp_recipes`), dan Baris Resep (`vhp_recipe_lines`),
 * sekaligus menghitung silang `computed_unit_cost` & `cost_delta_vhp` terhadap `vhp_master_items`.
 */
async function upsertVhpPosRecipes(
  tx: Prisma.TransactionClient,
  propertyId: string,
  stream: PosRecipesStream,
): Promise<{ ready: boolean; articlesCount: number; recipesCount: number; linesCount: number; mutatedRowsCount: number }> {
  const check = await tx.$queryRaw<
    { has_art: string | null; has_rez: string | null; has_lin: string | null; has_master: string | null }[]
  >`
    SELECT to_regclass('public.vhp_pos_articles')::text AS has_art,
           to_regclass('public.vhp_recipes')::text AS has_rez,
           to_regclass('public.vhp_recipe_lines')::text AS has_lin,
           to_regclass('public.vhp_master_items')::text AS has_master
  `;
  if (!check[0]?.has_art || !check[0]?.has_rez || !check[0]?.has_lin || !check[0]?.has_master) {
    return { ready: false, articlesCount: 0, recipesCount: 0, linesCount: 0, mutatedRowsCount: 0 };
  }

  const masterRows = await tx.$queryRaw<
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
  `;
  const masterMap = new Map<string, VhpMasterItemEntry>();
  for (const r of masterRows) {
    masterMap.set(r.item_code, {
      itemCode: r.item_code,
      itemName: r.item_name,
      mainGroupNo: r.main_group_no,
      subgroupNo: r.subgroup_no,
      unit: r.unit,
      content: Number(r.content) || 1,
      vkPreis: Number(r.vk_preis) || 0,
      ekAktuell: Number(r.ek_aktuell) || 0,
    });
  }

  const recipesMap = new Map<number, VhpRecipeEntry>();
  for (const r of stream.recipes) {
    const effPortion = Math.max(Math.trunc(r.portion || 0), 1);
    recipesMap.set(r.recipe_no, {
      recipeNo: r.recipe_no,
      recipeName: r.name.trim(),
      categoryNo: r.category_no,
      portion: effPortion,
      rawPortion: r.raw_portion,
      batchCostVhp: r.batch_cost_vhp,
      unitCostVhp: r.unit_cost_vhp,
    });
  }

  const linesByRecipe = new Map<number, VhpRecipeLineEntry[]>();
  for (const ln of stream.recipe_lines) {
    const [rno, comp, qty, isSub, lost] = ln;
    let arr = linesByRecipe.get(rno);
    if (!arr) {
      arr = [];
      linesByRecipe.set(rno, arr);
    }
    arr.push({
      recipeNo: rno,
      componentCode: normalizeVhpArticleCode(comp),
      qty,
      isSubrecipe: isSub,
      lostPct: lost,
    });
  }

  const deptNameByNo = new Map<number, string>(stream.departments.map((d) => [d.dept_no, d.name.trim()]));
  const subNameByKey = new Map<string, string>(
    stream.pos_subgroups.map((s) => [`${s.dept_no}:${s.subgroup_no}`, s.name.trim()]),
  );

  const artDedup = new Map<
    string,
    {
      dept_no: number;
      dept_name: string | null;
      art_no: number;
      item_name: string;
      subgroup_no: number;
      subgroup_name: string | null;
      main_group_no: number;
      unit_price: number;
      art_type: number;
      recipe_no: number;
      stock_art_no: number;
      vhp_store_no: string | null;
      is_open_item: boolean;
      is_package_header: boolean;
      is_active: boolean;
    }
  >();
  for (const a of stream.pos_articles) {
    const isPkg = isDept3PackageHeader({
      deptNo: a.dept_no,
      subgroupNo: a.subgroup_no,
      recipeNo: a.recipe_no,
      unitPrice: a.unit_price,
      itemName: a.name,
    });
    artDedup.set(`${a.dept_no}:${a.art_no}`, {
      dept_no: a.dept_no,
      dept_name: deptNameByNo.get(a.dept_no) ?? null,
      art_no: a.art_no,
      item_name: a.name.trim(),
      subgroup_no: a.subgroup_no,
      subgroup_name: subNameByKey.get(`${a.dept_no}:${a.subgroup_no}`) ?? null,
      main_group_no: a.main_group_no,
      unit_price: a.unit_price,
      art_type: a.art_type,
      recipe_no: a.recipe_no,
      stock_art_no: a.stock_art_no,
      vhp_store_no: a.store_no ?? null,
      is_open_item: a.is_open_item,
      is_package_header: isPkg,
      is_active: a.is_active,
    });
  }
  const uniqueArticles = [...artDedup.values()];
  let mutatedArticlesCount = 0;
  for (let i = 0; i < uniqueArticles.length; i += CATALOG_BULK_CHUNK) {
    const batch = uniqueArticles.slice(i, i + CATALOG_BULK_CHUNK);
    mutatedArticlesCount += await tx.$executeRaw`
      INSERT INTO public.vhp_pos_articles (
        property_id, dept_no, dept_name, art_no, item_name, subgroup_no, subgroup_name, main_group_no,
        unit_price, art_type, recipe_no, stock_art_no, vhp_store_no, is_open_item, is_package_header, is_active,
        vhp_synced_at, updated_at
      )
      SELECT ${propertyId}::uuid, x.dept_no, x.dept_name, x.art_no, x.item_name, x.subgroup_no, x.subgroup_name,
             x.main_group_no, x.unit_price, x.art_type, x.recipe_no, x.stock_art_no, x.vhp_store_no,
             x.is_open_item, x.is_package_header, x.is_active, now(), now()
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
        dept_no int, dept_name text, art_no int, item_name text, subgroup_no int, subgroup_name text,
        main_group_no int, unit_price numeric, art_type int, recipe_no int, stock_art_no int,
        vhp_store_no text, is_open_item boolean, is_package_header boolean, is_active boolean
      )
      ON CONFLICT (property_id, dept_no, art_no) DO UPDATE
      SET dept_name = EXCLUDED.dept_name,
          item_name = EXCLUDED.item_name,
          subgroup_no = EXCLUDED.subgroup_no,
          subgroup_name = EXCLUDED.subgroup_name,
          main_group_no = EXCLUDED.main_group_no,
          unit_price = EXCLUDED.unit_price,
          art_type = EXCLUDED.art_type,
          recipe_no = EXCLUDED.recipe_no,
          stock_art_no = EXCLUDED.stock_art_no,
          vhp_store_no = EXCLUDED.vhp_store_no,
          is_open_item = EXCLUDED.is_open_item,
          is_package_header = EXCLUDED.is_package_header,
          is_active = EXCLUDED.is_active,
          vhp_synced_at = now(),
          updated_at = now()
      WHERE public.vhp_pos_articles.dept_name IS DISTINCT FROM EXCLUDED.dept_name
         OR public.vhp_pos_articles.item_name IS DISTINCT FROM EXCLUDED.item_name
         OR public.vhp_pos_articles.subgroup_no IS DISTINCT FROM EXCLUDED.subgroup_no
         OR public.vhp_pos_articles.subgroup_name IS DISTINCT FROM EXCLUDED.subgroup_name
         OR public.vhp_pos_articles.main_group_no IS DISTINCT FROM EXCLUDED.main_group_no
         OR public.vhp_pos_articles.unit_price IS DISTINCT FROM EXCLUDED.unit_price
         OR public.vhp_pos_articles.art_type IS DISTINCT FROM EXCLUDED.art_type
         OR public.vhp_pos_articles.recipe_no IS DISTINCT FROM EXCLUDED.recipe_no
         OR public.vhp_pos_articles.stock_art_no IS DISTINCT FROM EXCLUDED.stock_art_no
         OR public.vhp_pos_articles.vhp_store_no IS DISTINCT FROM EXCLUDED.vhp_store_no
         OR public.vhp_pos_articles.is_open_item IS DISTINCT FROM EXCLUDED.is_open_item
         OR public.vhp_pos_articles.is_package_header IS DISTINCT FROM EXCLUDED.is_package_header
         OR public.vhp_pos_articles.is_active IS DISTINCT FROM EXCLUDED.is_active
    `;
  }

  const costBasis = resolveCostBasisFromParam1024(stream.cost_basis_param_1024);
  const catalogsForCost = {
    masterItemsByCode: masterMap,
    recipesByNo: recipesMap,
    recipeLinesByNo: linesByRecipe,
    costBasis,
  };

  const recipeDedup = new Map<
    number,
    {
      recipe_no: number;
      recipe_name: string;
      category_no: number;
      portion: number;
      raw_portion: number;
      batch_cost_vhp: number;
      unit_cost_vhp: number;
      computed_unit_cost: number;
      cost_delta_vhp: number;
      max_nesting_depth: number;
      line_count: number;
      has_zero_cost_ingredient: boolean;
      vhp_created_date: string | null;
      vhp_modified_date: string | null;
    }
  >();
  for (const r of stream.recipes) {
    const effPortion = Math.max(Math.trunc(r.portion || 0), 1);
    const calc =
      masterMap.size > 0
        ? computeRecipeBatchAndUnitCost(r.recipe_no, catalogsForCost)
        : { unitCost: r.unit_cost_vhp, maxDepth: 1, hasZeroCostIngredient: false };
    const delta = Math.round((calc.unitCost - r.unit_cost_vhp) * 1_000_000) / 1_000_000;
    const lineCnt = (linesByRecipe.get(r.recipe_no) ?? []).length;
    recipeDedup.set(r.recipe_no, {
      recipe_no: r.recipe_no,
      recipe_name: r.name.trim(),
      category_no: r.category_no,
      portion: effPortion,
      raw_portion: r.raw_portion,
      batch_cost_vhp: r.batch_cost_vhp,
      unit_cost_vhp: r.unit_cost_vhp,
      computed_unit_cost: calc.unitCost,
      cost_delta_vhp: delta,
      max_nesting_depth: Math.max(calc.maxDepth, 1),
      line_count: lineCnt,
      has_zero_cost_ingredient: calc.hasZeroCostIngredient,
      vhp_created_date: r.created_date,
      vhp_modified_date: r.modified_date,
    });
  }
  const uniqueRecipes = [...recipeDedup.values()];
  let mutatedRecipesCount = 0;
  for (let i = 0; i < uniqueRecipes.length; i += CATALOG_BULK_CHUNK) {
    const batch = uniqueRecipes.slice(i, i + CATALOG_BULK_CHUNK);
    mutatedRecipesCount += await tx.$executeRaw`
      INSERT INTO public.vhp_recipes (
        property_id, recipe_no, recipe_name, category_no, portion, raw_portion,
        batch_cost_vhp, unit_cost_vhp, computed_unit_cost, cost_delta_vhp,
        max_nesting_depth, line_count, has_zero_cost_ingredient,
        vhp_created_date, vhp_modified_date, vhp_synced_at, updated_at
      )
      SELECT ${propertyId}::uuid, x.recipe_no, x.recipe_name, x.category_no, x.portion, x.raw_portion,
             x.batch_cost_vhp, x.unit_cost_vhp, x.computed_unit_cost, x.cost_delta_vhp,
             x.max_nesting_depth, x.line_count, x.has_zero_cost_ingredient,
             x.vhp_created_date, x.vhp_modified_date, now(), now()
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
        recipe_no int, recipe_name text, category_no int, portion int, raw_portion int,
        batch_cost_vhp numeric, unit_cost_vhp numeric, computed_unit_cost numeric, cost_delta_vhp numeric,
        max_nesting_depth int, line_count int, has_zero_cost_ingredient boolean,
        vhp_created_date date, vhp_modified_date date
      )
      ON CONFLICT (property_id, recipe_no) DO UPDATE
      SET recipe_name = EXCLUDED.recipe_name,
          category_no = EXCLUDED.category_no,
          portion = EXCLUDED.portion,
          raw_portion = EXCLUDED.raw_portion,
          batch_cost_vhp = EXCLUDED.batch_cost_vhp,
          unit_cost_vhp = EXCLUDED.unit_cost_vhp,
          computed_unit_cost = EXCLUDED.computed_unit_cost,
          cost_delta_vhp = EXCLUDED.cost_delta_vhp,
          max_nesting_depth = EXCLUDED.max_nesting_depth,
          line_count = EXCLUDED.line_count,
          has_zero_cost_ingredient = EXCLUDED.has_zero_cost_ingredient,
          vhp_created_date = EXCLUDED.vhp_created_date,
          vhp_modified_date = EXCLUDED.vhp_modified_date,
          vhp_synced_at = now(),
          updated_at = now()
      WHERE public.vhp_recipes.recipe_name IS DISTINCT FROM EXCLUDED.recipe_name
         OR public.vhp_recipes.category_no IS DISTINCT FROM EXCLUDED.category_no
         OR public.vhp_recipes.portion IS DISTINCT FROM EXCLUDED.portion
         OR public.vhp_recipes.raw_portion IS DISTINCT FROM EXCLUDED.raw_portion
         OR public.vhp_recipes.batch_cost_vhp IS DISTINCT FROM EXCLUDED.batch_cost_vhp
         OR public.vhp_recipes.unit_cost_vhp IS DISTINCT FROM EXCLUDED.unit_cost_vhp
         OR public.vhp_recipes.computed_unit_cost IS DISTINCT FROM EXCLUDED.computed_unit_cost
         OR public.vhp_recipes.cost_delta_vhp IS DISTINCT FROM EXCLUDED.cost_delta_vhp
         OR public.vhp_recipes.max_nesting_depth IS DISTINCT FROM EXCLUDED.max_nesting_depth
         OR public.vhp_recipes.line_count IS DISTINCT FROM EXCLUDED.line_count
         OR public.vhp_recipes.has_zero_cost_ingredient IS DISTINCT FROM EXCLUDED.has_zero_cost_ingredient
         OR public.vhp_recipes.vhp_created_date IS DISTINCT FROM EXCLUDED.vhp_created_date
         OR public.vhp_recipes.vhp_modified_date IS DISTINCT FROM EXCLUDED.vhp_modified_date
    `;
  }

  // Diff-upsert komposisi baris resep dengan penjaga IS DISTINCT FROM + pangkas hanya baris yang hilang/terhapus di VHP
  // agar perubahan 1 resep tidak menghapus & menyisipkan ulang puluhan ribu baris vhp_recipe_lines yang identik.
  const flatLines: Array<{
    recipe_no: number;
    line_no: number;
    component_code: string;
    qty: number;
    is_subrecipe: boolean;
    lost_pct: number;
  }> = [];
  const recipeMaxLines: Array<{ recipe_no: number; max_line_no: number }> = [];
  for (const [rno, arr] of linesByRecipe.entries()) {
    const sortedArr = [...arr].sort(
      (a, b) =>
        (a.componentCode < b.componentCode ? -1 : a.componentCode > b.componentCode ? 1 : 0) ||
        Number(a.isSubrecipe) - Number(b.isSubrecipe) ||
        a.qty - b.qty ||
        a.lostPct - b.lostPct,
    );
    recipeMaxLines.push({ recipe_no: rno, max_line_no: sortedArr.length });
    sortedArr.forEach((ln, idx) => {
      flatLines.push({
        recipe_no: rno,
        line_no: idx + 1,
        component_code: ln.componentCode,
        qty: ln.qty,
        is_subrecipe: ln.isSubrecipe,
        lost_pct: ln.lostPct,
      });
    });
  }

  let mutatedLinesCount = 0;
  for (let i = 0; i < flatLines.length; i += CATALOG_BULK_CHUNK) {
    const batch = flatLines.slice(i, i + CATALOG_BULK_CHUNK);
    mutatedLinesCount += await tx.$executeRaw`
      INSERT INTO public.vhp_recipe_lines (
        property_id, recipe_no, line_no, component_code, qty, is_subrecipe, lost_pct, updated_at
      )
      SELECT ${propertyId}::uuid, x.recipe_no, x.line_no, x.component_code, x.qty, x.is_subrecipe, x.lost_pct, now()
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
        recipe_no int, line_no int, component_code text, qty numeric, is_subrecipe boolean, lost_pct numeric
      )
      ON CONFLICT (property_id, recipe_no, line_no) DO UPDATE
      SET component_code = EXCLUDED.component_code,
          qty = EXCLUDED.qty,
          is_subrecipe = EXCLUDED.is_subrecipe,
          lost_pct = EXCLUDED.lost_pct,
          updated_at = now()
      WHERE public.vhp_recipe_lines.component_code IS DISTINCT FROM EXCLUDED.component_code
         OR public.vhp_recipe_lines.qty IS DISTINCT FROM EXCLUDED.qty
         OR public.vhp_recipe_lines.is_subrecipe IS DISTINCT FROM EXCLUDED.is_subrecipe
         OR public.vhp_recipe_lines.lost_pct IS DISTINCT FROM EXCLUDED.lost_pct
    `;
  }
  if (recipeMaxLines.length === 0) {
    mutatedLinesCount += await tx.$executeRaw`
      DELETE FROM public.vhp_recipe_lines WHERE property_id = ${propertyId}::uuid
    `;
  } else {
    mutatedLinesCount += await tx.$executeRaw`
      WITH incoming AS MATERIALIZED (
        SELECT x.recipe_no, x.max_line_no
        FROM jsonb_to_recordset(${JSON.stringify(recipeMaxLines)}::jsonb)
          AS x(recipe_no int, max_line_no int)
      )
      DELETE FROM public.vhp_recipe_lines rl
      WHERE rl.property_id = ${propertyId}::uuid
        AND NOT EXISTS (
          SELECT 1
          FROM incoming i
          WHERE i.recipe_no = rl.recipe_no
            AND rl.line_no >= 1
            AND rl.line_no <= i.max_line_no
        )
    `;
  }

  return {
    ready: true,
    articlesCount: uniqueArticles.length,
    recipesCount: uniqueRecipes.length,
    linesCount: flatLines.length,
    mutatedRowsCount: mutatedArticlesCount + mutatedRecipesCount + mutatedLinesCount,
  };
}

/**
 * Mengolah stream mentah `pos_journal` (termasuk anak paket Rp 0 & Officer Check) menjadi
 * `vhp_pos_daily_sales_audit` dan `vhp_pos_daily_consumption`.
 * Secara bawaan pemotongan otomatis ke `sheet_hk_movements` (`movement_kind = 'out_vhp'`) aktif
 * untuk bahan beresep valid, sementara bahan berkode lama (`obsolete_recipe_ingredient`) ditahan di `preview`
 * hingga resep VHP diperbarui. Dapat dialihkan ke Mode Pratinjau penuh dengan `VHP_POS_AUTO_POST_OUT=0`.
 */
async function processPosSalesAuditAndConsumption(
  tx: Prisma.TransactionClient,
  propertyId: string,
  posStream: PosJournalStream,
  periodStart: string,
  periodEnd: string,
  costBasisParam1024Override?: number | null,
  openingHintMap?: ReadonlyMap<string, number>,
  activeVhpInventoryPeriodMonth?: string | null,
): Promise<{
  ready: boolean;
  mutated: boolean;
  posAuditHash: string | null;
  posAuditFrom: string | null;
  posAuditTo: string | null;
  auditCount: number;
  consumptionCount: number;
  outPostedCount: number;
  outDeletedCount: number;
  warnings: string[];
}> {
  const schemaReady = await checkPosAuditSchemaReady(tx);
  if (!schemaReady) {
    return {
      ready: false,
      mutated: false,
      posAuditHash: null,
      posAuditFrom: null,
      posAuditTo: null,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      warnings: [],
    };
  }

  const posFrom = posStream.date_from > periodStart ? posStream.date_from : periodStart;
  const posTo = posStream.date_to < periodEnd ? posStream.date_to : periodEnd;
  if (posFrom > posTo) {
    return {
      ready: true,
      mutated: false,
      posAuditHash: null,
      posAuditFrom: null,
      posAuditTo: null,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      warnings: [],
    };
  }

  const today = todayISO();
  const targetPeriodMonths = [...new Set([`${posFrom.slice(0, 7)}-01`, `${posTo.slice(0, 7)}-01`])].sort();
  for (const pm of targetPeriodMonths) {
    await ensureProactiveWebStockMonthsTx(tx, propertyId, pm, {
      todayIso: today,
      actorLabel: "system:vhp-pos-out",
      reasonPrefix: "Pembukaan otomatis bulan stok saat sinkron POS VHP",
      activeVhpInventoryPeriodMonth: activeVhpInventoryPeriodMonth ?? null,
    });
  }

  const catalogs = await loadVhpRecipeCatalogsTx(tx, propertyId, {
    costBasisParam1024Override,
    targetPeriodMonths,
  });
  if (!catalogs) {
    return {
      ready: true,
      mutated: false,
      posAuditHash: null,
      posAuditFrom: null,
      posAuditTo: null,
      auditCount: 0,
      consumptionCount: 0,
      outPostedCount: 0,
      outDeletedCount: 0,
      warnings: [],
    };
  }

  const built = buildPosDailySalesAuditAndConsumption(posStream, posFrom, posTo, catalogs);
  const autoPostOut = isVhpPosAutoPostOutEnabled();
  const posAuditHash = computePosAuditAndConsumptionHash(built, autoPostOut);

  // Lewati penulisan ulang hanya bila hash hasil audit + konsumsi identik untuk rentang [posFrom, posTo],
  // jumlah baris aktual di kedua tabel audit & konsumsi cocok, serta (saat autoPostOut aktif) tidak ada
  // baris konsumsi valid tertunda atau baris bahan kode lama yang masih terposting pada bulan 'web' terbuka.
  const [prevAuditState, existingAuditCount, existingConsumptionCount, hasPendingOpenWebAutoPost] = await Promise.all([
    tx.$queryRaw<
      {
        prev_hash: string | null;
        prev_from: string | null;
        prev_to: string | null;
        prev_bf_hash: string | null;
        prev_bf_from: string | null;
        prev_bf_to: string | null;
      }[]
    >`
      SELECT summary ->> 'pos_audit_hash' AS prev_hash,
             COALESCE(summary ->> 'pos_audit_from', summary ->> 'date_from') AS prev_from,
             COALESCE(summary ->> 'pos_audit_to', summary ->> 'date_to') AS prev_to,
             summary -> 'last_backfill' ->> 'pos_audit_hash' AS prev_bf_hash,
             COALESCE(summary -> 'last_backfill' ->> 'pos_audit_from', summary -> 'last_backfill' ->> 'period_start') AS prev_bf_from,
             COALESCE(summary -> 'last_backfill' ->> 'pos_audit_to', summary -> 'last_backfill' ->> 'period_end') AS prev_bf_to
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid
        AND stream = 'pos-journal'
      LIMIT 1
    `,
    tx.$queryRaw<{ cnt: number }[]>`
      SELECT count(*)::int AS cnt
      FROM public.vhp_pos_daily_sales_audit
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${posFrom}::date
        AND sale_date <= ${posTo}::date
    `,
    tx.$queryRaw<{ cnt: number }[]>`
      SELECT count(*)::int AS cnt
      FROM public.vhp_pos_daily_consumption
      WHERE property_id = ${propertyId}::uuid
        AND sale_date >= ${posFrom}::date
        AND sale_date <= ${posTo}::date
    `,
    autoPostOut
      ? hasPendingOpenWebPosOutTx(tx, propertyId, posFrom, posTo, today, activeVhpInventoryPeriodMonth ?? null)
      : Promise.resolve(false),
  ]);
  const prevAudit = prevAuditState[0];
  const headMatched =
    Boolean(prevAudit?.prev_hash && prevAudit.prev_hash === posAuditHash) &&
    prevAudit?.prev_from === posFrom &&
    prevAudit?.prev_to === posTo;
  const backfillMatched =
    Boolean(prevAudit?.prev_bf_hash && prevAudit.prev_bf_hash === posAuditHash) &&
    prevAudit?.prev_bf_from === posFrom &&
    prevAudit?.prev_bf_to === posTo;
  const auditAlreadyPersisted =
    (headMatched || backfillMatched) &&
    (existingAuditCount[0]?.cnt ?? 0) === built.auditRows.length &&
    (existingConsumptionCount[0]?.cnt ?? 0) === built.consumptionRows.length &&
    !hasPendingOpenWebAutoPost;
  if (auditAlreadyPersisted) {
    return {
      ready: true,
      mutated: false,
      posAuditHash,
      posAuditFrom: posFrom,
      posAuditTo: posTo,
      auditCount: built.auditRows.length,
      consumptionCount: built.consumptionRows.length,
      outPostedCount: 0,
      outDeletedCount: 0,
      warnings: built.warnings.slice(0, 20),
    };
  }

  const persisted = await persistPosAuditAndConsumptionTx(tx, {
    propertyId,
    dateFrom: posFrom,
    dateTo: posTo,
    built,
    autoPostOut,
    todayIso: today,
    actorLabel: "system:vhp-pos-out",
    openingHintMap,
    activeVhpInventoryPeriodMonth: activeVhpInventoryPeriodMonth ?? null,
  });

  const affectedMonths = [
    ...new Set([
      `${posFrom.slice(0, 7)}-01`,
      `${posTo.slice(0, 7)}-01`,
      ...built.consumptionRows.map((c) => c.periodMonth),
    ]),
  ];
  await syncObsoleteRecipeAlertsFromConsumptionTx(tx, propertyId, affectedMonths);

  return {
    ready: true,
    mutated: true,
    posAuditHash,
    posAuditFrom: posFrom,
    posAuditTo: posTo,
    auditCount: persisted.auditCount,
    consumptionCount: persisted.consumptionCount,
    outPostedCount: persisted.outPostedCount,
    outDeletedCount: persisted.outDeletedCount,
    warnings: built.warnings.slice(0, 20),
  };
}

async function persistReportArchiveStream(
  tx: Prisma.TransactionClient,
  propertyId: string,
  ra: ReportArchiveStream,
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];

  // 1. Arsip harian NiteHist, OOO, dan resplan (upsert per tanggal secara idempoten).
  for (const day of ra.daily_archives) {
    const nhJson = JSON.stringify(day.nitehist_reports ?? {});
    const oooJson = JSON.stringify(day.out_of_order ?? []);
    const rpJson = JSON.stringify(day.resplan_rows ?? []);
    await tx.$executeRaw`
      INSERT INTO public.vhp_report_daily_archive (
        property_id, report_date, nitehist_reports, out_of_order, resplan_rows, synced_at
      )
      VALUES (
        ${propertyId}::uuid,
        ${day.report_date}::date,
        ${nhJson}::jsonb,
        ${oooJson}::jsonb,
        ${rpJson}::jsonb,
        now()
      )
      ON CONFLICT (property_id, report_date) DO UPDATE SET
        nitehist_reports = EXCLUDED.nitehist_reports,
        out_of_order = EXCLUDED.out_of_order,
        resplan_rows = EXCLUDED.resplan_rows,
        synced_at = now()
      WHERE public.vhp_report_daily_archive.nitehist_reports IS DISTINCT FROM EXCLUDED.nitehist_reports
         OR public.vhp_report_daily_archive.out_of_order IS DISTINCT FROM EXCLUDED.out_of_order
         OR public.vhp_report_daily_archive.resplan_rows IS DISTINCT FROM EXCLUDED.resplan_rows
    `;
  }

  // 2. Master COA GL & saldo bulanan actual[0..11] + opening_balance (last-yr[11]) per tahun fiskal.
  //    Mendukung banyak fiscal_year dalam satu payload, guard anti-zeroing per tahun fiskal, serta pelestarian
  //    opening_balance lama ketika payload mengirim opening_balance = null/undefined (mis. baris last-yr tahun lalu).
  if (ra.gl_bs_accounts.length > 0) {
    const byFiscalYear = new Map<number, Map<string, ReportArchiveStream["gl_bs_accounts"][number]>>();
    for (const a of ra.gl_bs_accounts) {
      let fyMap = byFiscalYear.get(a.fiscal_year);
      if (!fyMap) {
        fyMap = new Map();
        byFiscalYear.set(a.fiscal_year, fyMap);
      }
      fyMap.set(a.fibukonto, a);
    }

    for (const fiscalYear of [...byFiscalYear.keys()].sort((a, b) => a - b)) {
      const fyAccounts = [...byFiscalYear.get(fiscalYear)!.values()];
      const payloadActualAbsSum = fyAccounts.reduce(
        (sum, a) => sum + (a.actual_months ?? []).reduce((s, v) => s + Math.abs(Number(v) || 0), 0),
        0,
      );
      let preserveExistingActualMonths = false;
      if (payloadActualAbsSum < 0.005) {
        const existingNonZero = await tx.$queryRaw<{ has_nonzero: boolean }[]>`
          SELECT EXISTS (
            SELECT 1
            FROM public.vhp_report_gl_bs_accounts a,
                 LATERAL jsonb_array_elements_text(
                   CASE WHEN jsonb_typeof(a.actual_months) = 'array' THEN a.actual_months ELSE '[]'::jsonb END
                 ) AS elem(val)
            WHERE a.property_id = ${propertyId}::uuid
              AND a.fiscal_year = ${fiscalYear}::integer
              AND abs(elem.val::numeric) >= 0.005
          ) AS has_nonzero
        `;
        if (existingNonZero[0]?.has_nonzero) {
          preserveExistingActualMonths = true;
          warnings.push(
            `Guard anti-zeroing GL BS: payload actual_months tahun fiskal ${fiscalYear} seluruhnya nol sementara saldo non-nol sudah tersimpan; saldo bulanan tahun ${fiscalYear} dipertahankan.`,
          );
        }
      }

      const withOpening = fyAccounts.filter((a) => a.opening_balance !== null && a.opening_balance !== undefined);
      const withoutOpening = fyAccounts.filter((a) => a.opening_balance === null || a.opening_balance === undefined);

      // Batch A: baris dengan opening_balance eksplisit (angka) -> perbarui opening_balance via COALESCE.
      for (let i = 0; i < withOpening.length; i += INSERT_CHUNK) {
        const batch = withOpening.slice(i, i + INSERT_CHUNK);
        const values = batch.map(
          (a) =>
            Prisma.sql`(
              ${propertyId}::uuid,
              ${a.fiscal_year}::integer,
              ${a.fibukonto},
              ${a.account_name},
              ${a.fs_type}::integer,
              ${a.dept_no}::integer,
              ${a.dept_name},
              ${a.opening_balance}::numeric,
              ${JSON.stringify(a.actual_months ?? [])}::jsonb,
              now()
            )`,
        );
        if (preserveExistingActualMonths) {
          await tx.$executeRaw`
            INSERT INTO public.vhp_report_gl_bs_accounts (
              property_id, fiscal_year, fibukonto, account_name, fs_type, dept_no, dept_name, opening_balance, actual_months, synced_at
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT (property_id, fiscal_year, fibukonto) DO UPDATE SET
              account_name = EXCLUDED.account_name,
              fs_type = EXCLUDED.fs_type,
              dept_no = EXCLUDED.dept_no,
              dept_name = EXCLUDED.dept_name,
              opening_balance = COALESCE(EXCLUDED.opening_balance, public.vhp_report_gl_bs_accounts.opening_balance),
              synced_at = now()
            WHERE public.vhp_report_gl_bs_accounts.account_name IS DISTINCT FROM EXCLUDED.account_name
               OR public.vhp_report_gl_bs_accounts.fs_type IS DISTINCT FROM EXCLUDED.fs_type
               OR public.vhp_report_gl_bs_accounts.dept_no IS DISTINCT FROM EXCLUDED.dept_no
               OR public.vhp_report_gl_bs_accounts.dept_name IS DISTINCT FROM EXCLUDED.dept_name
               OR public.vhp_report_gl_bs_accounts.opening_balance IS DISTINCT FROM COALESCE(EXCLUDED.opening_balance, public.vhp_report_gl_bs_accounts.opening_balance)
          `;
        } else {
          await tx.$executeRaw`
            INSERT INTO public.vhp_report_gl_bs_accounts (
              property_id, fiscal_year, fibukonto, account_name, fs_type, dept_no, dept_name, opening_balance, actual_months, synced_at
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT (property_id, fiscal_year, fibukonto) DO UPDATE SET
              account_name = EXCLUDED.account_name,
              fs_type = EXCLUDED.fs_type,
              dept_no = EXCLUDED.dept_no,
              dept_name = EXCLUDED.dept_name,
              opening_balance = COALESCE(EXCLUDED.opening_balance, public.vhp_report_gl_bs_accounts.opening_balance),
              actual_months = EXCLUDED.actual_months,
              synced_at = now()
            WHERE public.vhp_report_gl_bs_accounts.account_name IS DISTINCT FROM EXCLUDED.account_name
               OR public.vhp_report_gl_bs_accounts.fs_type IS DISTINCT FROM EXCLUDED.fs_type
               OR public.vhp_report_gl_bs_accounts.dept_no IS DISTINCT FROM EXCLUDED.dept_no
               OR public.vhp_report_gl_bs_accounts.dept_name IS DISTINCT FROM EXCLUDED.dept_name
               OR public.vhp_report_gl_bs_accounts.opening_balance IS DISTINCT FROM COALESCE(EXCLUDED.opening_balance, public.vhp_report_gl_bs_accounts.opening_balance)
               OR public.vhp_report_gl_bs_accounts.actual_months IS DISTINCT FROM EXCLUDED.actual_months
          `;
        }
      }

      // Batch B: baris dengan opening_balance = null/undefined -> sisipkan 0 untuk baris baru (kolom NOT NULL),
      // namun JANGAN pernah menimpa opening_balance yang sudah tersimpan saat konflik (setara COALESCE(NULL, existing)).
      for (let i = 0; i < withoutOpening.length; i += INSERT_CHUNK) {
        const batch = withoutOpening.slice(i, i + INSERT_CHUNK);
        const values = batch.map(
          (a) =>
            Prisma.sql`(
              ${propertyId}::uuid,
              ${a.fiscal_year}::integer,
              ${a.fibukonto},
              ${a.account_name},
              ${a.fs_type}::integer,
              ${a.dept_no}::integer,
              ${a.dept_name},
              0::numeric,
              ${JSON.stringify(a.actual_months ?? [])}::jsonb,
              now()
            )`,
        );
        if (preserveExistingActualMonths) {
          await tx.$executeRaw`
            INSERT INTO public.vhp_report_gl_bs_accounts (
              property_id, fiscal_year, fibukonto, account_name, fs_type, dept_no, dept_name, opening_balance, actual_months, synced_at
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT (property_id, fiscal_year, fibukonto) DO UPDATE SET
              account_name = EXCLUDED.account_name,
              fs_type = EXCLUDED.fs_type,
              dept_no = EXCLUDED.dept_no,
              dept_name = EXCLUDED.dept_name,
              opening_balance = COALESCE(NULL::numeric, public.vhp_report_gl_bs_accounts.opening_balance),
              synced_at = now()
            WHERE public.vhp_report_gl_bs_accounts.account_name IS DISTINCT FROM EXCLUDED.account_name
               OR public.vhp_report_gl_bs_accounts.fs_type IS DISTINCT FROM EXCLUDED.fs_type
               OR public.vhp_report_gl_bs_accounts.dept_no IS DISTINCT FROM EXCLUDED.dept_no
               OR public.vhp_report_gl_bs_accounts.dept_name IS DISTINCT FROM EXCLUDED.dept_name
          `;
        } else {
          await tx.$executeRaw`
            INSERT INTO public.vhp_report_gl_bs_accounts (
              property_id, fiscal_year, fibukonto, account_name, fs_type, dept_no, dept_name, opening_balance, actual_months, synced_at
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT (property_id, fiscal_year, fibukonto) DO UPDATE SET
              account_name = EXCLUDED.account_name,
              fs_type = EXCLUDED.fs_type,
              dept_no = EXCLUDED.dept_no,
              dept_name = EXCLUDED.dept_name,
              opening_balance = COALESCE(NULL::numeric, public.vhp_report_gl_bs_accounts.opening_balance),
              actual_months = EXCLUDED.actual_months,
              synced_at = now()
            WHERE public.vhp_report_gl_bs_accounts.account_name IS DISTINCT FROM EXCLUDED.account_name
               OR public.vhp_report_gl_bs_accounts.fs_type IS DISTINCT FROM EXCLUDED.fs_type
               OR public.vhp_report_gl_bs_accounts.dept_no IS DISTINCT FROM EXCLUDED.dept_no
               OR public.vhp_report_gl_bs_accounts.dept_name IS DISTINCT FROM EXCLUDED.dept_name
               OR public.vhp_report_gl_bs_accounts.actual_months IS DISTINCT FROM EXCLUDED.actual_months
          `;
        }
      }
    }
  }

  // 3. Mutasi debit/kredit GL harian (ganti penuh per bulan yang dikirim / dicakup agar bulan yang seluruh vouchernya
  //    dibatalkan menjadi 0 baris tetap bersih tanpa baris hantu).
  const movementMonths = new Set<string>(ra.covered_movement_months ?? []);
  for (const m of ra.gl_bs_movements) {
    movementMonths.add(m.period_month);
  }
  if (movementMonths.size > 0) {
    const monthArr = [...movementMonths];
    await tx.$executeRaw`
      DELETE FROM public.vhp_report_gl_bs_movements
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ANY(${monthArr}::text[])
    `;
    for (let i = 0; i < ra.gl_bs_movements.length; i += INSERT_CHUNK) {
      const batch = ra.gl_bs_movements.slice(i, i + INSERT_CHUNK);
      const values = batch.map(
        (m) =>
          Prisma.sql`(
            ${propertyId}::uuid,
            ${m.period_month},
            ${m.entry_date}::date,
            ${m.jtype}::integer,
            ${m.fibukonto},
            ${m.debit}::numeric,
            ${m.credit}::numeric,
            now()
          )`,
      );
      await tx.$executeRaw`
        INSERT INTO public.vhp_report_gl_bs_movements (
          property_id, period_month, entry_date, jtype, fibukonto, debit, credit, synced_at
        )
        VALUES ${Prisma.join(values)}
        ON CONFLICT (property_id, entry_date, jtype, fibukonto) DO UPDATE SET
          period_month = EXCLUDED.period_month,
          debit = EXCLUDED.debit,
          credit = EXCLUDED.credit,
          synced_at = now()
      `;
    }
  }

  // 4. Header voucher GL aktif (termasuk General Cashier jtype=5 untuk R177), PK (property_id, entry_date, jnr) sesuai migrasi 0142.
  const voucherByKey = new Map<string, ReportArchiveStream["gl_vouchers"][number]>();
  for (const v of ra.gl_vouchers) {
    voucherByKey.set(`${v.entry_date}|${v.jnr}`, v);
  }
  const dedupedVouchers = [...voucherByKey.values()];
  const voucherMonths = new Set<string>(ra.covered_movement_months ?? []);
  for (const v of dedupedVouchers) {
    voucherMonths.add(v.entry_date.slice(0, 7));
  }
  if (voucherMonths.size > 0) {
    const vMonthArr = [...voucherMonths];
    await tx.$executeRaw`
      DELETE FROM public.vhp_report_gl_vouchers
      WHERE property_id = ${propertyId}::uuid
        AND to_char(entry_date, 'YYYY-MM') = ANY(${vMonthArr}::text[])
    `;
    for (let i = 0; i < dedupedVouchers.length; i += INSERT_CHUNK) {
      const batch = dedupedVouchers.slice(i, i + INSERT_CHUNK);
      const values = batch.map(
        (v) =>
          Prisma.sql`(
            ${propertyId}::uuid,
            ${v.jnr}::integer,
            ${v.entry_date}::date,
            ${v.jtype}::integer,
            ${v.refno},
            ${v.description},
            ${v.debit}::numeric,
            ${v.credit}::numeric,
            now()
          )`,
      );
      await tx.$executeRaw`
        INSERT INTO public.vhp_report_gl_vouchers (
          property_id, jnr, entry_date, jtype, refno, description, debit, credit, synced_at
        )
        VALUES ${Prisma.join(values)}
        ON CONFLICT (property_id, entry_date, jnr) DO UPDATE SET
          jtype = EXCLUDED.jtype,
          refno = EXCLUDED.refno,
          description = EXCLUDED.description,
          debit = EXCLUDED.debit,
          credit = EXCLUDED.credit,
          synced_at = now()
      `;
    }
  }

  // 5. Snapshot metadata hotel, htparam, departemen, gudang, pemasok, open bills, & forecast 12 bulan (OCC version + 1).
  if (ra.master_snapshot) {
    const ms = ra.master_snapshot;
    await tx.$executeRaw`
      INSERT INTO public.vhp_report_master_snapshot (
        property_id, business_date, accounting_close_date,
        hotel_info, htparams, gl_departments, gl_fstypes, stores, suppliers,
        fixed_assets, open_bills, resplan_12m, h_rezept_count, inventory_articles_count,
        version, synced_at
      )
      VALUES (
        ${propertyId}::uuid,
        ${ms.business_date ?? ra.business_date}::date,
        ${ms.accounting_close_date ?? ra.accounting_close_date ?? null}::date,
        ${JSON.stringify(ms.hotel_info ?? {})}::jsonb,
        ${JSON.stringify(ms.htparams ?? {})}::jsonb,
        ${JSON.stringify(ms.gl_departments ?? [])}::jsonb,
        ${JSON.stringify(ms.gl_fstypes ?? [])}::jsonb,
        ${JSON.stringify(ms.stores ?? [])}::jsonb,
        ${JSON.stringify(ms.suppliers ?? [])}::jsonb,
        ${JSON.stringify(ms.fixed_assets ?? [])}::jsonb,
        ${JSON.stringify(ms.open_bills ?? [])}::jsonb,
        ${JSON.stringify(ms.resplan_12m ?? [])}::jsonb,
        ${ms.h_rezept_count}::integer,
        ${ms.inventory_articles_count}::integer,
        1,
        now()
      )
      ON CONFLICT (property_id) DO UPDATE SET
        business_date = EXCLUDED.business_date,
        accounting_close_date = EXCLUDED.accounting_close_date,
        hotel_info = EXCLUDED.hotel_info,
        htparams = EXCLUDED.htparams,
        gl_departments = EXCLUDED.gl_departments,
        gl_fstypes = EXCLUDED.gl_fstypes,
        stores = EXCLUDED.stores,
        suppliers = EXCLUDED.suppliers,
        fixed_assets = EXCLUDED.fixed_assets,
        open_bills = EXCLUDED.open_bills,
        resplan_12m = EXCLUDED.resplan_12m,
        h_rezept_count = EXCLUDED.h_rezept_count,
        inventory_articles_count = EXCLUDED.inventory_articles_count,
        version = public.vhp_report_master_snapshot.version + 1,
        synced_at = now()
      WHERE public.vhp_report_master_snapshot.business_date IS DISTINCT FROM EXCLUDED.business_date
         OR public.vhp_report_master_snapshot.accounting_close_date IS DISTINCT FROM EXCLUDED.accounting_close_date
         OR public.vhp_report_master_snapshot.hotel_info IS DISTINCT FROM EXCLUDED.hotel_info
         OR public.vhp_report_master_snapshot.htparams IS DISTINCT FROM EXCLUDED.htparams
         OR public.vhp_report_master_snapshot.gl_departments IS DISTINCT FROM EXCLUDED.gl_departments
         OR public.vhp_report_master_snapshot.gl_fstypes IS DISTINCT FROM EXCLUDED.gl_fstypes
         OR public.vhp_report_master_snapshot.stores IS DISTINCT FROM EXCLUDED.stores
         OR public.vhp_report_master_snapshot.suppliers IS DISTINCT FROM EXCLUDED.suppliers
         OR public.vhp_report_master_snapshot.fixed_assets IS DISTINCT FROM EXCLUDED.fixed_assets
         OR public.vhp_report_master_snapshot.open_bills IS DISTINCT FROM EXCLUDED.open_bills
         OR public.vhp_report_master_snapshot.resplan_12m IS DISTINCT FROM EXCLUDED.resplan_12m
         OR public.vhp_report_master_snapshot.h_rezept_count IS DISTINCT FROM EXCLUDED.h_rezept_count
         OR public.vhp_report_master_snapshot.inventory_articles_count IS DISTINCT FROM EXCLUDED.inventory_articles_count
    `;
  }

  return { warnings };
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
  if (typeof input.summary.operational_hash === "string") {
    nextBackfill.operational_hash = input.summary.operational_hash;
  }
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
  if (typeof input.summary.pos_audit_hash === "string") {
    nextBackfill.pos_audit_hash = input.summary.pos_audit_hash;
  }
  if (typeof input.summary.pos_audit_from === "string") {
    nextBackfill.pos_audit_from = input.summary.pos_audit_from;
  }
  if (typeof input.summary.pos_audit_to === "string") {
    nextBackfill.pos_audit_to = input.summary.pos_audit_to;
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

function enumerateMonthsInRange(dateFrom: string, dateTo: string): string[] {
  const startY = Number(dateFrom.slice(0, 4));
  const startM = Number(dateFrom.slice(5, 7));
  const endY = Number(dateTo.slice(0, 4));
  const endM = Number(dateTo.slice(5, 7));
  if (!Number.isFinite(startY) || !Number.isFinite(startM) || !Number.isFinite(endY) || !Number.isFinite(endM)) {
    return [];
  }
  const months: string[] = [];
  let y = startY;
  let m = startM;
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (months.length > 36) break;
  }
  return months;
}

/**
 * Menyimpan agregat demografi tamu harian (bebas PII & rupiah) per bulan ke `public."CompetitorFact"`
 * (`section = 'segmen'`, `key = 'vhp_resort_demographics_month:YYYY-MM'`) dengan OCC dan range-merge idempoten.
 * Memakai tabel produksi yang sudah ada agar langsung bekerja tanpa migrasi tambahan.
 */
async function persistGuestDemographicsTx(
  tx: Prisma.TransactionClient,
  stream: GuestDemographicsStream,
  fetchedAtIso: string,
): Promise<{ ready: boolean; mutated: boolean; daysSaved: number; guestsTotal: number; warning?: string }> {
  if (!tx.competitor || typeof tx.competitor.findFirst !== "function" || !tx.competitorFact) {
    return {
      ready: false,
      mutated: false,
      daysSaved: 0,
      guestsTotal: 0,
      warning: "Model CompetitorFact tidak tersedia pada klien transaksi; demografi tamu VHP dilewati.",
    };
  }
  const resortComp =
    (await tx.competitor.findFirst({
      where: { placeId: OUTLET_PLACE_IDS.resort, active: true },
      select: { id: true },
    })) ??
    (await tx.competitor.findFirst({
      where: { name: "Sanghyang Indah Spa Resort", active: true },
      select: { id: true },
    }));

  if (!resortComp) {
    return {
      ready: false,
      mutated: false,
      daysSaved: 0,
      guestsTotal: 0,
      warning: "Entitas Sanghyang Indah Spa Resort di tabel Competitor belum tersedia; demografi tamu VHP dilewati.",
    };
  }

  const incomingByMonth = new Map<string, Map<string, GuestDemographicsDay>>();
  for (const ym of enumerateMonthsInRange(stream.date_from, stream.date_to)) {
    incomingByMonth.set(ym, new Map());
  }
  let guestsTotal = 0;
  for (const day of stream.daily) {
    if (day.date < stream.date_from || day.date > stream.date_to) continue;
    const ym = day.date.slice(0, 7);
    const bucket = incomingByMonth.get(ym) ?? new Map<string, GuestDemographicsDay>();
    bucket.set(day.date, day);
    incomingByMonth.set(ym, bucket);
    guestsTotal += day.guests;
  }

  const now = new Date(fetchedAtIso);
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const sourceUrl = "vhp://cloud-readonly/guest-demographics";
  let mutated = false;

  for (const [ym, dayMap] of incomingByMonth.entries()) {
    const key = `${VHP_DEMOGRAPHICS_KEY_PREFIX}${ym}`;
    const existing = await tx.competitorFact.findUnique({
      where: {
        competitorId_section_key: {
          competitorId: resortComp.id,
          section: VHP_DEMOGRAPHICS_SECTION,
          key,
        },
      },
      select: { id: true, version: true, value: true },
    });

    const prevDoc =
      existing?.value && typeof existing.value === "object"
        ? (existing.value as Partial<VhpResortDemographicsMonthDoc>)
        : null;
    const prevDays =
      prevDoc?.kind === VHP_DEMOGRAPHICS_KIND && prevDoc.days && typeof prevDoc.days === "object"
        ? prevDoc.days
        : {};

    const mergedDays: Record<string, GuestDemographicsDay> = {};
    for (const [dayIso, dayVal] of Object.entries(prevDays)) {
      if (dayIso < stream.date_from || dayIso > stream.date_to) {
        mergedDays[dayIso] = dayVal as GuestDemographicsDay;
      }
    }
    for (const [dayIso, dayVal] of dayMap.entries()) {
      mergedDays[dayIso] = dayVal;
    }

    const sortedDays = Object.fromEntries(
      Object.entries(mergedDays).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );

    if (existing) {
      const daysChanged = canonicalJson(prevDays) !== canonicalJson(sortedDays);
      if (!daysChanged) continue;
      const nextDoc: VhpResortDemographicsMonthDoc = {
        kind: VHP_DEMOGRAPHICS_KIND,
        version: 1,
        month: ym,
        piiMasked: true,
        source: VHP_CLOUD_PROVENANCE,
        businessDate: stream.business_date,
        updatedAt: safeNow.toISOString(),
        days: sortedDays,
      };
      const res = await tx.competitorFact.updateMany({
        where: { id: existing.id, version: existing.version },
        data: {
          value: nextDoc as unknown as Prisma.InputJsonValue,
          sourceUrl,
          observedAt: safeNow,
          verifiedAt: safeNow,
          version: { increment: 1 },
        },
      });
      if (res.count !== 1) {
        throw new OccConflictError(
          `OCC Conflict (409): konflik versi saat menyimpan demografi tamu bulan ${ym}.`,
          existing.version,
        );
      }
      mutated = true;
    } else if (Object.keys(sortedDays).length > 0) {
      const nextDoc: VhpResortDemographicsMonthDoc = {
        kind: VHP_DEMOGRAPHICS_KIND,
        version: 1,
        month: ym,
        piiMasked: true,
        source: VHP_CLOUD_PROVENANCE,
        businessDate: stream.business_date,
        updatedAt: safeNow.toISOString(),
        days: sortedDays,
      };
      try {
        await tx.competitorFact.create({
          data: {
            competitorId: resortComp.id,
            section: VHP_DEMOGRAPHICS_SECTION,
            key,
            value: nextDoc as unknown as Prisma.InputJsonValue,
            sourceUrl,
            observedAt: safeNow,
            verifiedAt: safeNow,
            version: 1,
          },
          select: { id: true },
        });
      } catch (err) {
        if (typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2002") {
          throw new OccConflictError(
            `OCC Conflict (409): konflik penulisan serentak saat membuat demografi tamu bulan ${ym}.`,
            0,
          );
        }
        throw err;
      }
      mutated = true;
    }
  }

  return {
    ready: true,
    mutated,
    daysSaved: stream.daily.filter((d) => d.date >= stream.date_from && d.date <= stream.date_to).length,
    guestsTotal,
  };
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
  const reportArchiveHash = computeReportArchiveContentHash(payload);
  const foFingerprint = payload.streams.fo_turnover
    ? computeFoTurnoverFingerprint(payload.streams.fo_turnover)
    : null;
  const inventoryMasterHash = payload.streams.inventory_master
    ? computeInventoryMasterHash(payload.streams.inventory_master)
    : null;
  const posRecipesHash = payload.streams.pos_recipes
    ? computePosRecipesHash(payload.streams.pos_recipes)
    : null;
  const inventoryTransfersHash = payload.streams.inventory_transfers
    ? computeInventoryTransfersContentHash(payload.streams.inventory_transfers)
    : null;
  const inventoryAuditHash = payload.streams.inventory_audit
    ? computeInventoryAuditContentHash(payload.streams.inventory_audit)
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
  if (streams.inventory_master) streamsApplied.push("inventory-master");
  if (streams.pos_recipes) streamsApplied.push("pos-recipes");
  if (streams.report_archive) streamsApplied.push("report-archive");
  if (streams.inventory_transfers) streamsApplied.push("inventory-transfers");
  if (streams.inventory_audit) streamsApplied.push("inventory-audit");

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

  const counts: {
    outlets: number;
    posSalesLines: number;
    foSalesLines: number;
    purchaseLines: number;
    excludedFixedAssets: number;
    pnlEntries?: number;
    masterItems?: number;
    posArticles?: number;
    recipes?: number;
    posAuditRows?: number;
    posConsumptionRows?: number;
    posOutPosted?: number;
    posOutDeleted?: number;
    transfersPosted?: number;
    transfersPruned?: number;
    auditAlertsCount?: number;
    auditNewItemsPulled?: number;
    auditOpeningUpdated?: number;
    reportArchiveDays?: number;
    demographicsDays?: number;
    demographicsGuests?: number;
  } = {
    outlets: report?.outlets.length ?? 0,
    posSalesLines: posTransformed?.salesLines.length ?? 0,
    foSalesLines: foJournalTransformed?.salesLines.length ?? 0,
    purchaseLines: receivingTransformed?.purchaseRows.length ?? 0,
    excludedFixedAssets: receivingTransformed?.excludedFixedAssets ?? 0,
    ...(streams.pnl ? { pnlEntries: streams.pnl.entries.length } : {}),
    ...(streams.inventory_master ? { masterItems: streams.inventory_master.items.length } : {}),
    ...(streams.pos_recipes
      ? { posArticles: streams.pos_recipes.pos_articles.length, recipes: streams.pos_recipes.recipes.length }
      : {}),
    ...(streams.report_archive ? { reportArchiveDays: streams.report_archive.daily_archives.length } : {}),
    ...(streams.occupancy?.guest_demographics
      ? {
          demographicsDays: streams.occupancy.guest_demographics.daily.filter(
            (d) =>
              d.date >= streams.occupancy!.guest_demographics!.date_from &&
              d.date <= streams.occupancy!.guest_demographics!.date_to,
          ).length,
          demographicsGuests: streams.occupancy.guest_demographics.daily
            .filter(
              (d) =>
                d.date >= streams.occupancy!.guest_demographics!.date_from &&
                d.date <= streams.occupancy!.guest_demographics!.date_to,
            )
            .reduce((sum, d) => sum + d.guests, 0),
        }
      : {}),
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
      dailyInventoryPosted: 0,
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
        const prevBackfillOperationalHash =
          prevLastBackfill &&
          prevLastBackfill.period_start === periodStart &&
          prevLastBackfill.period_end === periodEnd &&
          typeof prevLastBackfill.operational_hash === "string"
            ? prevLastBackfill.operational_hash
            : null;
        const prevBackfillReceivingHash =
          prevLastBackfill &&
          prevLastBackfill.period_start === periodStart &&
          prevLastBackfill.period_end === periodEnd &&
          typeof prevLastBackfill.receiving_hash === "string"
            ? prevLastBackfill.receiving_hash
            : null;
        const isReceivingOnlyOp = Boolean(!foParsed && !posTransformed && !foJournalTransformed && receivingHash);
        // Intraday tanggal 1 bulan baru sebelum Night Audit tanggal 2 berjalan (mis. 1 Jan ketika head masih 31 Des):
        // receiving & transfer tetap diposting ke Daily Inventory, tetapi tidak boleh membuat baris weekly_meetings
        // ber-total_revenue=0 atau memajukan head `all.period_end` melampaui Night Audit terakhir.
        const isNewMonthIntradayReceivingOnly = Boolean(
          isReceivingOnlyOp && curVersion > 0 && prevHeadPeriodEnd && periodStart > prevHeadPeriodEnd,
        );
        const isSameOperational = isReceivingOnlyOp
          ? isHistoricalPeriod
            ? Boolean(prevBackfillReceivingHash && prevBackfillReceivingHash === receivingHash)
            : Boolean(prevReceivingHash && prevReceivingHash === receivingHash)
          : isHistoricalPeriod
            ? Boolean(operationalHash && prevBackfillOperationalHash === operationalHash) &&
              (!receivingHash || prevBackfillReceivingHash === receivingHash)
            : Boolean(operationalHash && prevOperationalHash === operationalHash) &&
              (!receivingHash || prevReceivingHash === receivingHash);
        let meetingId: string | null = null;
        let replacedMeetings = 0;

        if (hasOperationalData && report && !isSameContent && !isSameOperational && !isNewMonthIntradayReceivingOnly) {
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

        // Sinkronisasi katalog Master Barang & Artikel/Resep POS (0114, tahan-gagal via SAVEPOINT).
        // Selalu jalankan diff-upsert PostgreSQL (`WHERE ... IS DISTINCT FROM ...`) tanpa skip hash di depan:
        // - Baris yang tidak berubah tidak ditulis ulang (0 mutasi -> tetap idempoten).
        // - Perubahan harga bahan di `inventory_master` otomatis langsung menyelaraskan `vhp_recipes.computed_unit_cost`
        //   & `cost_delta_vhp` pada POST `pos_recipes` meskipun baris resep mentah di VHP tidak berubah.
        let catalogMutated = false;
        let posCatalogAffected = false;
        let masterSyncResult: {
          ready: boolean;
          storesCount: number;
          itemsCount: number;
          mutatedStoresCount: number;
          mutatedItemCodes: string[];
        } | null = null;
        if (streams.inventory_master) {
          const prevMasterState = await tx.$queryRaw<{ prev_hash: string | null; prev_param_1024?: string | null }[]>`
            SELECT summary ->> 'stream_hash' AS prev_hash,
                   summary ->> 'cost_basis_param_1024' AS prev_param_1024
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid
              AND stream = 'inventory-master'
              AND status = 'ok'
            LIMIT 1
          `;
          await tx.$executeRawUnsafe("SAVEPOINT vhp_inventory_master_sync");
          try {
            masterSyncResult = await upsertVhpInventoryMaster(tx, propertyId, streams.inventory_master);
            if (masterSyncResult.ready) {
              const prevParam1024 = prevMasterState[0]?.prev_param_1024;
              const param1024Changed =
                prevMasterState.length === 0
                  ? true
                  : prevParam1024 !== null && prevParam1024 !== undefined
                    ? Number(prevParam1024) !== streams.inventory_master.cost_basis_param_1024
                    : false;
              const masterRowsChanged =
                masterSyncResult.mutatedItemCodes.length > 0 ||
                masterSyncResult.mutatedStoresCount > 0 ||
                param1024Changed;
              if (masterRowsChanged) {
                catalogMutated = true;
                if (param1024Changed) {
                  posCatalogAffected = true;
                } else if (
                  masterSyncResult.mutatedItemCodes.length > 0 &&
                  (await hasRecipeOrConsumptionImpactTx(tx, propertyId, masterSyncResult.mutatedItemCodes))
                ) {
                  posCatalogAffected = true;
                }
              }
            } else {
              warnings.push("Tabel vhp_master_items / vhp_stores belum tersedia (migrasi 0114 belum diterapkan).");
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_master_sync");
          } catch (mErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_inventory_master_sync");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_master_sync");
            const msg = mErr instanceof Error ? mErr.message : String(mErr);
            warnings.push(`Sinkron Master Barang VHP dilewati: ${msg.slice(0, 200)}`);
          }
        }

        let recipesSyncResult: {
          ready: boolean;
          articlesCount: number;
          recipesCount: number;
          linesCount: number;
          mutatedRowsCount: number;
        } | null = null;
        if (streams.pos_recipes) {
          const prevRecipesState = await tx.$queryRaw<{ prev_hash: string | null; prev_param_1024?: string | null }[]>`
            SELECT summary ->> 'stream_hash' AS prev_hash,
                   summary ->> 'cost_basis_param_1024' AS prev_param_1024
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid
              AND stream = 'pos-recipes'
              AND status = 'ok'
            LIMIT 1
          `;
          await tx.$executeRawUnsafe("SAVEPOINT vhp_pos_recipes_sync");
          try {
            recipesSyncResult = await upsertVhpPosRecipes(tx, propertyId, streams.pos_recipes);
            if (recipesSyncResult.ready) {
              const prevParam1024 = prevRecipesState[0]?.prev_param_1024;
              const param1024Changed =
                prevRecipesState.length === 0
                  ? true
                  : prevParam1024 !== null && prevParam1024 !== undefined
                    ? Number(prevParam1024) !== streams.pos_recipes.cost_basis_param_1024
                    : false;
              if (recipesSyncResult.mutatedRowsCount > 0 || param1024Changed) {
                catalogMutated = true;
                posCatalogAffected = true;
              }
            } else {
              warnings.push("Tabel vhp_pos_articles / vhp_recipes belum tersedia (migrasi 0114 belum diterapkan).");
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_pos_recipes_sync");
          } catch (rErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_pos_recipes_sync");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_pos_recipes_sync");
            const msg = rErr instanceof Error ? rErr.message : String(rErr);
            warnings.push(`Sinkron Artikel & Resep POS VHP dilewati: ${msg.slice(0, 200)}`);
          }
        }

        // Urutan kunci global: all -> vhp_pos_audit -> sheet_sync:* (alfabetis ketat lintas seluruh penulis stok) -> pos-journal
        // agar bebas deadlock dengan Hitung Ulang maupun mutasi transfer pengguna di /data-sheets.
        const autoPostOutActive = isVhpPosAutoPostOutEnabled();
        if (streams.pos_journal || posCatalogAffected || (autoPostOutActive && streams.inventory_audit)) {
          await tx.$executeRaw`
            SELECT pg_advisory_xact_lock(hashtext(${`vhp_pos_audit:${propertyId}`}))
          `;
        }

        const willWriteReceiving = Boolean(
          streams.receiving &&
            (streams.receiving.items.length > 0 || streams.receiving.summary?.full_period_covered === true),
        );
        const willWriteTransfers = Boolean(streams.inventory_transfers);
        const willWritePosOut =
          autoPostOutActive &&
          Boolean(
            streams.pos_journal ||
              posCatalogAffected ||
              (streams.inventory_audit && streams.inventory_audit.full_vhp_snapshot),
          );
        const willWriteInventoryAudit = Boolean(streams.inventory_audit);
        // Hitung setiap penulis stok sebagai entitas terpisah (termasuk persistInventoryAuditAlertsTx + reconcilePosOutWithObsoleteAlertsTx
        // pada POST mandiri inventory_audit) agar kunci sheet_sync:* selalu diambil alfabetis penuh dan bebas deadlock AB-BA.
        const preLockedAllStores =
          Number(willWriteReceiving) +
            Number(willWriteTransfers) +
            Number(willWritePosOut) +
            Number(willWriteInventoryAudit) >=
          2;
        if (preLockedAllStores) {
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

        const needsActiveVhpInventoryPeriod =
          willWriteReceiving ||
          Boolean(streams.inventory_transfers) ||
          Boolean(streams.pos_journal) ||
          posCatalogAffected ||
          Boolean(streams.inventory_audit);
        const activeVhpInventoryPeriodMonth = needsActiveVhpInventoryPeriod
          ? await loadActiveVhpInventoryPeriodMonthTx(tx, propertyId, todayISO(), streams.inventory_audit)
          : null;

        let openingHintMap: Map<string, number> | undefined;
        if (payload.opening_hints && payload.opening_hints.length > 0) {
          const hintMapping = await loadVhpStoreCustomMappingTx(tx, propertyId);
          openingHintMap = new Map<string, number>();
          for (const h of payload.opening_hints) {
            const targetStore = mapVhpStoreToDailyInventoryStore(h.store_no, h.item_code, hintMapping);
            if (!targetStore) continue;
            const code = normalizeVhpArticleCode(h.item_code);
            if (!code) continue;
            const k = `${targetStore}|${code}`;
            openingHintMap.set(k, (openingHintMap.get(k) ?? 0) + (Number(h.opening_qty) || 0));
          }
        }

        // Posting fisik Receiving VHP ke Daily Inventory (opsional & tahan-gagal lewat SAVEPOINT agar tidak pernah
        // membatalkan ingest weekly_purchase_lines, termasuk pruning voided in_vhp saat cakupan periode penuh).
        let dailyInventoryPosted = 0;
        if (willWriteReceiving && streams.receiving) {
          await tx.$executeRawUnsafe("SAVEPOINT vhp_daily_inv_post");
          try {
            const invRes = await postPhysicalReceivingToDailyInventory(
              tx,
              propertyId,
              streams.receiving,
              periodStart,
              periodEnd,
              openingHintMap,
              activeVhpInventoryPeriodMonth,
            );
            dailyInventoryPosted += invRes.posted + invRes.pruned;
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_daily_inv_post");
          } catch (invErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_daily_inv_post");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_daily_inv_post");
            const msg = invErr instanceof Error ? invErr.message : String(invErr);
            warnings.push(`Posting otomatis Receiving VHP ke Daily Inventory dilewati: ${msg.slice(0, 200)}`);
          }
        }

        // Posting otomatis transfer antar-gudang VHP ke Daily Inventory (tahan-gagal via SAVEPOINT).
        let inventoryTransfersMutated = false;
        let transfersSyncResult: {
          posted: number;
          pruned: number;
          autoReconciled: number;
          stagingMutated: boolean;
          skippedSchemaNotReady: boolean;
        } | null = null;
        if (streams.inventory_transfers) {
          await tx.$executeRawUnsafe("SAVEPOINT vhp_transfers_post");
          try {
            transfersSyncResult = await postVhpTransfersToDailyInventory(
              tx,
              propertyId,
              streams.inventory_transfers,
              periodStart,
              periodEnd,
              openingHintMap,
              activeVhpInventoryPeriodMonth,
            );
            if (transfersSyncResult.skippedSchemaNotReady) {
              warnings.push("Kolom/indeks sinkron transfer VHP belum tersedia (migrasi 0117 belum diterapkan).");
            } else {
              counts.transfersPosted = transfersSyncResult.posted;
              counts.transfersPruned = transfersSyncResult.pruned;
              if (
                transfersSyncResult.posted > 0 ||
                transfersSyncResult.pruned > 0 ||
                transfersSyncResult.autoReconciled > 0 ||
                transfersSyncResult.stagingMutated
              ) {
                inventoryTransfersMutated = true;
              }
              if (
                transfersSyncResult.posted > 0 ||
                transfersSyncResult.pruned > 0 ||
                transfersSyncResult.autoReconciled > 0
              ) {
                dailyInventoryPosted +=
                  transfersSyncResult.posted + transfersSyncResult.pruned + transfersSyncResult.autoReconciled;
              }
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_transfers_post");
          } catch (trErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_transfers_post");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_transfers_post");
            const msg = trErr instanceof Error ? trErr.message : String(trErr);
            warnings.push(`Posting otomatis Transfer VHP ke Daily Inventory dilewati: ${msg.slice(0, 200)}`);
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
            const pnlPersistRes = await persistPnlStream(tx, propertyId, streams.pnl);
            if (pnlPersistRes.warnings.length > 0) {
              warnings.push(...pnlPersistRes.warnings);
            }
            pnlChanged = true;
          }
        }

        // Audit harian POS & ledakan resep bahan baku (potong OUT otomatis aktif bawaan untuk bahan valid; VHP_POS_AUTO_POST_OUT=0 untuk Pratinjau).
        let posAuditMutated = false;
        let posAuditResult: {
          ready: boolean;
          mutated: boolean;
          posAuditHash: string | null;
          posAuditFrom: string | null;
          posAuditTo: string | null;
          auditCount: number;
          consumptionCount: number;
          outPostedCount: number;
          outDeletedCount: number;
          warnings: string[];
        } | null = null;
        if (streams.pos_journal) {
          await tx.$executeRawUnsafe("SAVEPOINT vhp_pos_out_audit");
          try {
            const payloadParam1024 =
              (recipesSyncResult?.ready ? streams.pos_recipes?.cost_basis_param_1024 : null) ??
              (masterSyncResult?.ready ? streams.inventory_master?.cost_basis_param_1024 : null) ??
              null;
            posAuditResult = await processPosSalesAuditAndConsumption(
              tx,
              propertyId,
              streams.pos_journal,
              periodStart,
              periodEnd,
              payloadParam1024,
              openingHintMap,
              activeVhpInventoryPeriodMonth,
            );
            if (posAuditResult.ready) {
              if (posAuditResult.mutated) posAuditMutated = true;
              if (posAuditResult.auditCount > 0) counts.posAuditRows = posAuditResult.auditCount;
              if (posAuditResult.consumptionCount > 0) counts.posConsumptionRows = posAuditResult.consumptionCount;
              if (posAuditResult.outPostedCount > 0) {
                counts.posOutPosted = posAuditResult.outPostedCount;
                dailyInventoryPosted += posAuditResult.outPostedCount;
              }
              if (posAuditResult.outDeletedCount > 0) {
                counts.posOutDeleted = posAuditResult.outDeletedCount;
              }
              if (posAuditResult.warnings.length > 0) {
                warnings.push(...posAuditResult.warnings);
              }
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_pos_out_audit");
          } catch (pErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_pos_out_audit");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_pos_out_audit");
            const msg = pErr instanceof Error ? pErr.message : String(pErr);
            warnings.push(`Audit resep & OUT POS VHP dilewati: ${msg.slice(0, 200)}`);
          }
        }

        if (posCatalogAffected) {
          // Saat Master Barang terpakai resep atau Resep POS baru diperbarui, hitung ulang otomatis seluruh bulan terbuka
          // yang belum tercakup penuh oleh stream pos_journal pada POST ini (termasuk tanggal awal bulan
          // atau bulan lalu yang masih berada dalam masa tenggang).
          await tx.$executeRawUnsafe("SAVEPOINT vhp_catalog_pos_recalc");
          try {
            const payloadParam1024 =
              (recipesSyncResult?.ready ? streams.pos_recipes?.cost_basis_param_1024 : null) ??
              (masterSyncResult?.ready ? streams.inventory_master?.cost_basis_param_1024 : null) ??
              null;
            const coveredRange =
              posAuditResult?.ready && posAuditResult.posAuditFrom && posAuditResult.posAuditTo
                ? { from: posAuditResult.posAuditFrom, to: posAuditResult.posAuditTo }
                : null;
            const recalcRes = await recalculateOpenMonthsAfterCatalogUpdateTx(
              tx,
              propertyId,
              payloadParam1024,
              coveredRange,
              {
                locksAlreadyHeld: preLockedAllStores,
                activeVhpInventoryPeriodMonth,
              },
            );
            if (recalcRes.ready && recalcRes.mutated) {
              posAuditMutated = true;
              if (recalcRes.auditCount > 0) {
                counts.posAuditRows = (counts.posAuditRows ?? 0) + recalcRes.auditCount;
              }
              if (recalcRes.consumptionCount > 0) {
                counts.posConsumptionRows = (counts.posConsumptionRows ?? 0) + recalcRes.consumptionCount;
              }
              if (recalcRes.outPostedCount > 0) {
                counts.posOutPosted = (counts.posOutPosted ?? 0) + recalcRes.outPostedCount;
                dailyInventoryPosted += recalcRes.outPostedCount;
              }
              if (recalcRes.outDeletedCount > 0) {
                counts.posOutDeleted = (counts.posOutDeleted ?? 0) + recalcRes.outDeletedCount;
              }
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_catalog_pos_recalc");
          } catch (recErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_catalog_pos_recalc");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_catalog_pos_recalc");
            const msg = recErr instanceof Error ? recErr.message : String(recErr);
            warnings.push(`Hitung ulang otomatis pasca pembaruan katalog VHP dilewati: ${msg.slice(0, 200)}`);
          }
        }

        // Audit malam stok /data-sheets vs saldo VHP (dijalankan paling akhir setelah Receiving, Transfer & POS selesai).
        let inventoryAuditMutated = false;
        let inventoryAuditResult: PersistInventoryAuditResult | null = null;
        if (streams.inventory_audit) {
          await tx.$executeRawUnsafe("SAVEPOINT vhp_inventory_audit_persist");
          try {
            inventoryAuditResult = await persistInventoryAuditAlertsTx(
              tx,
              propertyId,
              streams.inventory_audit,
              activeVhpInventoryPeriodMonth,
            );
            if (!inventoryAuditResult.ready) {
              warnings.push("Tabel vhp_inventory_audit_alerts belum tersedia (migrasi 0117 belum diterapkan).");
            } else {
              counts.auditAlertsCount = inventoryAuditResult.alertsCount;
              if (inventoryAuditResult.newItemsInserted > 0) {
                counts.auditNewItemsPulled = inventoryAuditResult.newItemsInserted;
                dailyInventoryPosted += inventoryAuditResult.newItemsInserted;
              }
              if (inventoryAuditResult.openingBalancesUpdated > 0) {
                counts.auditOpeningUpdated = inventoryAuditResult.openingBalancesUpdated;
                dailyInventoryPosted += inventoryAuditResult.openingBalancesUpdated;
              }
              inventoryAuditMutated = inventoryAuditResult.mutated;
            }
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_audit_persist");
          } catch (audErr) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_inventory_audit_persist");
            await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_audit_persist");
            const msg = audErr instanceof Error ? audErr.message : String(audErr);
            warnings.push(`Audit malam stok vs VHP dilewati: ${msg.slice(0, 200)}`);
          }

          if (autoPostOutActive && inventoryAuditResult?.ready && streams.inventory_audit.full_vhp_snapshot) {
            await tx.$executeRawUnsafe("SAVEPOINT vhp_inventory_audit_out_reconcile");
            try {
              const recRes = await reconcilePosOutWithObsoleteAlertsTx(tx, {
                propertyId,
                periodMonth: streams.inventory_audit.period_month,
                todayIso: todayISO(),
                actorLabel: "system:vhp-audit-reconcile",
                openingHintMap,
                activeVhpInventoryPeriodMonth,
              });
              if (recRes.outPostedCount > 0 || recRes.outDeletedCount > 0) {
                posAuditMutated = true;
                if (recRes.outPostedCount > 0) {
                  counts.posOutPosted = (counts.posOutPosted ?? 0) + recRes.outPostedCount;
                  dailyInventoryPosted += recRes.outPostedCount;
                }
                if (recRes.outDeletedCount > 0) {
                  counts.posOutDeleted = (counts.posOutDeleted ?? 0) + recRes.outDeletedCount;
                }
              }
              await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_audit_out_reconcile");
            } catch (recErr) {
              await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT vhp_inventory_audit_out_reconcile");
              await tx.$executeRawUnsafe("RELEASE SAVEPOINT vhp_inventory_audit_out_reconcile");
              const msg = recErr instanceof Error ? recErr.message : String(recErr);
              warnings.push(`Penyelarasan OUT POS pasca audit malam dilewati: ${msg.slice(0, 200)}`);
            }
          }
        }

        // Perbarui status per-stream pada vhp_cloud_sync_state (termasuk occupancy, finance, pnl & katalog bebas PII)
        let reportArchiveChanged = false;
        let reportArchiveWarnings: string[] = [];
        let prevRaSummary: Record<string, unknown> = {};
        let prevRaContentHash: string | null = null;
        const prevRaDailyChunkHashes: Record<string, string> = {};
        if (streams.report_archive && reportArchiveHash) {
          const prevRaState = await tx.$queryRaw<
            {
              content_hash: string | null;
              period_start: string | null;
              period_end: string | null;
              summary: Record<string, unknown> | null;
            }[]
          >`
            SELECT content_hash, period_start::text, period_end::text, summary
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid AND stream = 'report-archive'
          `;
          prevRaContentHash = prevRaState[0]?.content_hash ?? null;
          prevRaSummary =
            prevRaState[0]?.summary && typeof prevRaState[0].summary === "object" ? prevRaState[0].summary : {};
          const rawChunkMap =
            prevRaSummary.daily_chunk_hashes && typeof prevRaSummary.daily_chunk_hashes === "object" && !Array.isArray(prevRaSummary.daily_chunk_hashes)
              ? (prevRaSummary.daily_chunk_hashes as Record<string, unknown>)
              : null;
          if (rawChunkMap) {
            for (const [k, v] of Object.entries(rawChunkMap)) {
              if (typeof v === "string" && v.length > 0) prevRaDailyChunkHashes[k] = v;
            }
          }
          const hasDaily = streams.report_archive.daily_archives.length > 0;
          const hasGlMaster =
            streams.report_archive.gl_bs_accounts.length > 0 ||
            streams.report_archive.gl_bs_movements.length > 0 ||
            streams.report_archive.master_snapshot !== null;
          const dailyChunkKey = `${streams.report_archive.date_from ?? periodStart}..${streams.report_archive.date_to ?? periodEnd}`;
          const prevRaStart = prevRaState[0]?.period_start ? prevRaState[0].period_start.slice(0, 10) : null;
          const prevRaEnd = prevRaState[0]?.period_end ? prevRaState[0].period_end.slice(0, 10) : null;
          const legacyDailyHash =
            Object.keys(prevRaDailyChunkHashes).length === 0 &&
            typeof prevRaSummary.daily_hash === "string" &&
            (!prevRaStart || prevRaStart === (streams.report_archive.date_from ?? periodStart)) &&
            (!prevRaEnd || prevRaEnd === (streams.report_archive.date_to ?? periodEnd))
              ? prevRaSummary.daily_hash
              : null;
          const prevMatchingHash =
            hasDaily && !hasGlMaster
              ? (prevRaDailyChunkHashes[dailyChunkKey] ?? legacyDailyHash)
              : !hasDaily && hasGlMaster
                ? typeof prevRaSummary.gl_master_hash === "string"
                  ? prevRaSummary.gl_master_hash
                  : null
                : prevRaState[0]?.content_hash ?? null;
          if (prevMatchingHash !== reportArchiveHash) {
            const raPersistRes = await persistReportArchiveStream(tx, propertyId, streams.report_archive);
            reportArchiveWarnings = raPersistRes.warnings;
            if (reportArchiveWarnings.length > 0) {
              warnings.push(...reportArchiveWarnings);
            }
            reportArchiveChanged = true;
          }
        }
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
              ...(posAuditResult?.ready && posAuditResult.posAuditHash
                ? {
                    pos_audit_hash: posAuditResult.posAuditHash,
                    ...(posAuditResult.posAuditFrom ? { pos_audit_from: posAuditResult.posAuditFrom } : {}),
                    ...(posAuditResult.posAuditTo ? { pos_audit_to: posAuditResult.posAuditTo } : {}),
                  }
                : {}),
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
        let demographicsChanged = false;
        if (streams.occupancy) {
          const prevOccState = await tx.$queryRaw<{ summary: Record<string, unknown> | null }[]>`
            SELECT summary
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid AND stream = 'occupancy'
          `;
          const prevOccSummary =
            prevOccState[0]?.summary && typeof prevOccState[0].summary === "object" ? prevOccState[0].summary : {};
          const prevDemoFrom =
            typeof prevOccSummary.demographics_date_from === "string" ? prevOccSummary.demographics_date_from : null;
          const prevDemoTo =
            typeof prevOccSummary.demographics_date_to === "string" ? prevOccSummary.demographics_date_to : null;
          const prevDemoHash =
            typeof prevOccSummary.demographics_hash === "string" ? prevOccSummary.demographics_hash : null;
          const prevDemoDays =
            typeof prevOccSummary.demographics_days === "number" ? prevOccSummary.demographics_days : undefined;
          const prevDemoGuests =
            typeof prevOccSummary.demographics_guests === "number" ? prevOccSummary.demographics_guests : undefined;

          let nextDemoFrom = prevDemoFrom;
          let nextDemoTo = prevDemoTo;
          let nextDemoHash = prevDemoHash;
          let demoDaysCount: number | undefined = prevDemoDays;
          let demoGuestsTotal: number | undefined = prevDemoGuests;

          if (streams.occupancy.guest_demographics) {
            const gd = streams.occupancy.guest_demographics;
            const demoRes = await persistGuestDemographicsTx(tx, gd, fetchedAt);
            if (demoRes.warning) warnings.push(demoRes.warning);
            if (demoRes.mutated) demographicsChanged = true;
            if (demoRes.ready) {
              nextDemoFrom = prevDemoFrom && prevDemoFrom < gd.date_from ? prevDemoFrom : gd.date_from;
              nextDemoTo = prevDemoTo && prevDemoTo > gd.date_to ? prevDemoTo : gd.date_to;
              nextDemoHash = computeGuestDemographicsHash(gd);
              demoDaysCount = demoRes.daysSaved;
              demoGuestsTotal = demoRes.guestsTotal;
              counts.demographicsDays = demoRes.daysSaved;
              counts.demographicsGuests = demoRes.guestsTotal;
            }
          }

          streamSummaries.push({
            stream: "occupancy",
            status: "ok",
            summary: {
              pii_masked: true,
              business_date: streams.occupancy.business_date,
              ...streams.occupancy.summary,
              categories: streams.occupancy.categories ?? [],
              ...(streams.occupancy.live_room_day ? { live_room_day: streams.occupancy.live_room_day } : {}),
              ...(nextDemoFrom ? { demographics_date_from: nextDemoFrom } : {}),
              ...(nextDemoTo ? { demographics_date_to: nextDemoTo } : {}),
              ...(nextDemoHash ? { demographics_hash: nextDemoHash } : {}),
              ...(demoDaysCount !== undefined ? { demographics_days: demoDaysCount } : {}),
              ...(demoGuestsTotal !== undefined ? { demographics_guests: demoGuestsTotal } : {}),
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
              ...(streams.finance.domain_catalog ? { domain_catalog: streams.finance.domain_catalog } : {}),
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
        if (streams.inventory_master) {
          streamSummaries.push({
            stream: "inventory-master",
            status: masterSyncResult?.ready ? "ok" : "partial",
            summary: {
              business_date: streams.inventory_master.business_date ?? payload.business_date ?? null,
              cost_basis_param_1024: streams.inventory_master.cost_basis_param_1024,
              stores_count: streams.inventory_master.stores.length,
              main_groups_count: streams.inventory_master.main_groups.length,
              subgroups_count: streams.inventory_master.subgroups.length,
              items_count: streams.inventory_master.items.length,
              // Hanya simpan stream_hash bila penulisan ke DB benar-benar sukses agar kegagalan/pra-0114 tidak meracuni skip-on-unchanged.
              ...(masterSyncResult?.ready && inventoryMasterHash ? { stream_hash: inventoryMasterHash } : {}),
            },
          });
        }
        if (streams.pos_recipes) {
          streamSummaries.push({
            stream: "pos-recipes",
            status: recipesSyncResult?.ready ? "ok" : "partial",
            summary: {
              business_date: streams.pos_recipes.business_date ?? payload.business_date ?? null,
              cost_basis_param_1024: streams.pos_recipes.cost_basis_param_1024,
              departments_count: streams.pos_recipes.departments.length,
              pos_subgroups_count: streams.pos_recipes.pos_subgroups.length,
              pos_articles_count: streams.pos_recipes.pos_articles.length,
              recipes_count: streams.pos_recipes.recipes.length,
              recipe_lines_count: streams.pos_recipes.recipe_lines.length,
              ...(recipesSyncResult?.ready && posRecipesHash ? { stream_hash: posRecipesHash } : {}),
            },
          });
        }
        if (streams.report_archive) {
          const hasDaily = streams.report_archive.daily_archives.length > 0;
          const hasGlMaster =
            streams.report_archive.gl_bs_accounts.length > 0 ||
            streams.report_archive.gl_bs_movements.length > 0 ||
            streams.report_archive.master_snapshot !== null;
          const prevDailyPeriodEnd =
            typeof prevRaSummary.daily_synced_period_end === "string" ? prevRaSummary.daily_synced_period_end : null;
          const prevDailyBizDate =
            typeof prevRaSummary.daily_synced_business_date === "string" ? prevRaSummary.daily_synced_business_date : null;
          const prevGlPeriodEnd =
            typeof prevRaSummary.gl_master_synced_period_end === "string"
              ? prevRaSummary.gl_master_synced_period_end
              : null;
          const prevGlBizDate =
            typeof prevRaSummary.gl_master_synced_business_date === "string"
              ? prevRaSummary.gl_master_synced_business_date
              : null;
          const isDailyHeadOrNewer = !prevDailyPeriodEnd || periodEnd >= prevDailyPeriodEnd;
          const prevDailyHash = typeof prevRaSummary.daily_hash === "string" ? prevRaSummary.daily_hash : null;
          const prevGlMasterHash = typeof prevRaSummary.gl_master_hash === "string" ? prevRaSummary.gl_master_hash : null;
          const nextDailyHash = hasDaily && !hasGlMaster && isDailyHeadOrNewer ? reportArchiveHash : prevDailyHash;
          const nextGlMasterHash = !hasDaily && hasGlMaster ? reportArchiveHash : prevGlMasterHash;
          const dailyChunkKey = `${streams.report_archive.date_from ?? periodStart}..${streams.report_archive.date_to ?? periodEnd}`;
          const mergedChunkHashes: Record<string, string> = { ...prevRaDailyChunkHashes };
          if (hasDaily && !hasGlMaster && reportArchiveHash) {
            mergedChunkHashes[dailyChunkKey] = reportArchiveHash;
          }
          const prunedChunkEntries = Object.entries(mergedChunkHashes)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .slice(-12);
          const nextDailyChunkHashes =
            prunedChunkEntries.length > 0 ? Object.fromEntries(prunedChunkEntries) : null;
          const nextDailyPeriodEnd = hasDaily
            ? prevDailyPeriodEnd && prevDailyPeriodEnd > periodEnd
              ? prevDailyPeriodEnd
              : periodEnd
            : prevDailyPeriodEnd;
          const nextDailyBizDate = hasDaily
            ? prevDailyBizDate && prevDailyBizDate > streams.report_archive.business_date
              ? prevDailyBizDate
              : streams.report_archive.business_date
            : prevDailyBizDate;
          const nextGlPeriodEnd = hasGlMaster
            ? prevGlPeriodEnd && prevGlPeriodEnd > periodEnd
              ? prevGlPeriodEnd
              : periodEnd
            : prevGlPeriodEnd;
          const nextGlBizDate = hasGlMaster
            ? prevGlBizDate && prevGlBizDate > streams.report_archive.business_date
              ? prevGlBizDate
              : streams.report_archive.business_date
            : prevGlBizDate;
          streamSummaries.push({
            stream: "report-archive",
            status: reportArchiveWarnings.length > 0 ? "partial" : "ok",
            summary: {
              private_archive_only: true,
              business_date: streams.report_archive.business_date,
              accounting_close_date:
                streams.report_archive.accounting_close_date ??
                (typeof prevRaSummary.accounting_close_date === "string" ? prevRaSummary.accounting_close_date : null),
              daily_days:
                hasDaily && isDailyHeadOrNewer
                  ? streams.report_archive.daily_archives.length
                  : Number(prevRaSummary.daily_days ?? 0),
              coa_count: hasGlMaster ? streams.report_archive.gl_bs_accounts.length : Number(prevRaSummary.coa_count ?? 0),
              bs_movement_rows: hasGlMaster
                ? streams.report_archive.gl_bs_movements.length
                : Number(prevRaSummary.bs_movement_rows ?? 0),
              voucher_rows: hasGlMaster ? streams.report_archive.gl_vouchers.length : Number(prevRaSummary.voucher_rows ?? 0),
              has_master: hasGlMaster ? streams.report_archive.master_snapshot !== null : Boolean(prevRaSummary.has_master),
              ...(reportArchiveWarnings.length > 0 ? { anti_zeroing_warnings: reportArchiveWarnings } : {}),
              ...(nextDailyHash ? { daily_hash: nextDailyHash } : {}),
              ...(nextDailyChunkHashes ? { daily_chunk_hashes: nextDailyChunkHashes } : {}),
              ...(nextGlMasterHash ? { gl_master_hash: nextGlMasterHash } : {}),
              ...(nextDailyPeriodEnd ? { daily_synced_period_end: nextDailyPeriodEnd } : {}),
              ...(nextDailyBizDate ? { daily_synced_business_date: nextDailyBizDate } : {}),
              ...(nextGlPeriodEnd ? { gl_master_synced_period_end: nextGlPeriodEnd } : {}),
              ...(nextGlBizDate ? { gl_master_synced_business_date: nextGlBizDate } : {}),
              ...(hasDaily && hasGlMaster && reportArchiveHash ? { report_archive_hash: reportArchiveHash } : {}),
            },
          });
        }
        if (streams.inventory_transfers) {
          streamSummaries.push({
            stream: "inventory-transfers",
            status: transfersSyncResult?.skippedSchemaNotReady ? "partial" : "ok",
            summary: {
              date_from: streams.inventory_transfers.date_from ?? periodStart,
              date_to: streams.inventory_transfers.date_to ?? periodEnd,
              full_period_covered: streams.inventory_transfers.full_period_covered,
              items_count: streams.inventory_transfers.items.length,
              posted_rows: transfersSyncResult?.posted ?? 0,
              pruned_rows: transfersSyncResult?.pruned ?? 0,
              ...(!transfersSyncResult?.skippedSchemaNotReady && inventoryTransfersHash
                ? { stream_hash: inventoryTransfersHash }
                : {}),
            },
          });
        }
        if (streams.inventory_audit) {
          streamSummaries.push({
            stream: "inventory-audit",
            status: inventoryAuditResult?.ready ? "ok" : "partial",
            summary: {
              business_date: streams.inventory_audit.business_date,
              period_month: streams.inventory_audit.period_month,
              balances_count: streams.inventory_audit.balances.length,
              alerts_count: inventoryAuditResult?.alertsCount ?? 0,
              new_items_pulled: inventoryAuditResult?.newItemsInserted ?? 0,
              opening_balances_updated: inventoryAuditResult?.openingBalancesUpdated ?? 0,
              by_category: inventoryAuditResult?.byCategory ?? {},
              ...(inventoryAuditResult?.ready && inventoryAuditResult.alertsHash
                ? { alerts_hash: inventoryAuditResult.alertsHash }
                : {}),
              ...(inventoryAuditResult?.ready && inventoryAuditHash ? { stream_hash: inventoryAuditHash } : {}),
            },
          });
        }

        const effectiveStatus: "ok" | "partial" = warnings.length > 0 ? "partial" : "ok";
        let anyStreamStateChanged = false;
        let occupancyChanged = false;
        for (const item of streamSummaries) {
          const isCatalogStream = item.stream === "inventory-master" || item.stream === "pos-recipes";
          const itemHash =
            item.stream === "pnl" && pnlHash
              ? pnlHash
              : item.stream === "report-archive" && reportArchiveHash
                ? reportArchiveHash
                : item.stream === "inventory-transfers" && inventoryTransfersHash
                  ? inventoryTransfersHash
                  : item.stream === "inventory-audit" && inventoryAuditHash
                    ? inventoryAuditHash
                    : contentHash;
          const itemChanged =
            item.stream === "pnl"
              ? pnlChanged
              : item.stream === "report-archive"
                ? reportArchiveChanged
                : item.stream === "inventory-transfers"
                  ? inventoryTransfersMutated
                  : item.stream === "inventory-audit"
                    ? inventoryAuditMutated
                    : meetingId !== null ||
                        (isCatalogStream && catalogMutated) ||
                        (item.stream === "pos-journal" && posAuditMutated)
                      ? true
                      : undefined;
          const streamRes = await upsertSyncStateRow(tx, {
            propertyId,
            stream: item.stream,
            status: item.status,
            businessDate: payload.business_date ?? null,
            periodStart: isCatalogStream ? null : periodStart,
            periodEnd: isCatalogStream ? null : periodEnd,
            contentHash:
              item.stream === "report-archive" && isHistoricalPeriod && prevRaContentHash
                ? prevRaContentHash
                : itemHash,
            changed: itemChanged,
            summary: item.summary,
            error: null,
            // Stream pnl, finance, report-archive, katalog & inventory-audit selalu memelihara summary aktif/per-chunk
            // (preserveHeadPeriod di upsertSyncStateRow tetap menjaga period_start/period_end agar tidak mundur).
            forceHistoricalBackfill:
              item.stream === "pnl" ||
              item.stream === "finance" ||
              item.stream === "report-archive" ||
              item.stream === "inventory-audit" ||
              (item.stream === "occupancy" && Boolean(streams.occupancy?.guest_demographics)) ||
              isCatalogStream
                ? false
                : isHistoricalPeriod
                  ? true
                  : undefined,
          });
          if (streamRes.ok && streamRes.stateChanged) {
            anyStreamStateChanged = true;
            if (item.stream === "occupancy") occupancyChanged = true;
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
        const isCatalogOnlyPayload = Boolean(
          (streams.inventory_master || streams.pos_recipes) &&
            !hasOperationalData &&
            !streams.occupancy &&
            !streams.finance &&
            !streams.pnl &&
            !streams.report_archive &&
            !streams.inventory_transfers &&
            !streams.inventory_audit,
        );
        const isFinanceOnlyPayload = Boolean(
          streams.finance &&
            !hasOperationalData &&
            !streams.occupancy &&
            !streams.pnl &&
            !streams.report_archive &&
            !streams.inventory_master &&
            !streams.pos_recipes &&
            !streams.inventory_transfers &&
            !streams.inventory_audit,
        );
        const prevAllPeriodStart = prevState[0]?.period_start ? prevState[0].period_start.slice(0, 10) : null;
        const prevAllWarnings = Array.isArray(prevState[0]?.summary?.warnings) ? prevState[0].summary.warnings : [];
        const isAuxiliaryOnly = Boolean(
          !hasOperationalData &&
            (streams.report_archive ||
              streams.pnl ||
              streams.occupancy ||
              streams.finance ||
              streams.inventory_master ||
              streams.pos_recipes ||
              streams.inventory_transfers ||
              streams.inventory_audit),
        );
        const preserveAllHead = isAuxiliaryOnly || isNewMonthIntradayReceivingOnly;
        // POST khusus stream bantu/katalog ATAU intraday receiving tanggal 1 bulan baru tanpa fo-turnover
        // tidak boleh memaju-mundurkan `all.period_start`/`all.period_end` maupun menimpa `all.summary.counts` operasional.
        const effectiveAllPeriodStart =
          preserveAllHead && curVersion > 0 && prevAllPeriodStart ? prevAllPeriodStart : periodStart;
        const effectiveAllPeriodEnd =
          preserveAllHead && curVersion > 0 && prevHeadPeriodEnd ? prevHeadPeriodEnd : periodEnd;
        const prevAllCounts =
          prevState[0]?.summary?.counts && typeof prevState[0].summary.counts === "object"
            ? (prevState[0].summary.counts as Record<string, unknown>)
            : null;
        const basePrevAllCounts =
          preserveAllHead && prevAllCounts
            ? Object.fromEntries(
                Object.entries(prevAllCounts).filter(
                  ([k]) =>
                    !(streams.inventory_audit && (k === "auditNewItemsPulled" || k === "auditOpeningUpdated")),
                ),
              )
            : null;
        const effectiveAllCounts =
          basePrevAllCounts
            ? {
                ...basePrevAllCounts,
                ...(streams.pnl ? { pnlEntries: counts.pnlEntries } : {}),
                ...(streams.report_archive ? { reportArchiveDays: counts.reportArchiveDays } : {}),
                ...(counts.masterItems !== undefined ? { masterItems: counts.masterItems } : {}),
                ...(counts.posArticles !== undefined ? { posArticles: counts.posArticles } : {}),
                ...(counts.recipes !== undefined ? { recipes: counts.recipes } : {}),
                ...(counts.transfersPosted !== undefined ? { transfersPosted: counts.transfersPosted } : {}),
                ...(counts.transfersPruned !== undefined ? { transfersPruned: counts.transfersPruned } : {}),
                ...(counts.auditAlertsCount !== undefined ? { auditAlertsCount: counts.auditAlertsCount } : {}),
                ...(counts.auditNewItemsPulled !== undefined ? { auditNewItemsPulled: counts.auditNewItemsPulled } : {}),
                ...(counts.auditOpeningUpdated !== undefined ? { auditOpeningUpdated: counts.auditOpeningUpdated } : {}),
              }
            : counts;
        const allHeaderChanged =
          curVersion === 0 ||
          prevAllBusinessDate !== nextAllBusinessDate ||
          (!isHistoricalPeriod &&
            !preserveAllHead &&
            (prevState[0]?.status !== effectiveStatus ||
              prevAllPeriodStart !== effectiveAllPeriodStart ||
              prevHeadPeriodEnd !== effectiveAllPeriodEnd ||
              prevLatestAudit !== nextLatestAudit ||
              canonicalJson(prevAllWarnings) !== canonicalJson(warnings) ||
              (prevState[0]?.error ?? null) !== null));
        // No-op sejati: 0 mutasi tabel weekly_*, 0 perubahan ringkasan aktif stream (termasuk smart-pulse
        // dengan subset stream lebih kecil maupun backfill historis yang hanya memperbarui last_backfill),
        // serta 0 perubahan status/tanggal/warning pada baris 'all'.
        const isNoOp =
          meetingId === null &&
          dailyInventoryPosted === 0 &&
          !pnlChanged &&
          !catalogMutated &&
          !posAuditMutated &&
          !inventoryTransfersMutated &&
          !inventoryAuditMutated &&
          !demographicsChanged &&
          !reportArchiveChanged &&
          !anyStreamStateChanged &&
          !allHeaderChanged;
        const effectiveOperationalHash =
          !isReceivingOnlyOp && operationalHash ? operationalHash : prevOperationalHash;
        const effectiveReceivingHash =
          streams.receiving !== undefined && !isNewMonthIntradayReceivingOnly ? receivingHash : prevReceivingHash;
        const prevFoFingerprint =
          typeof prevState[0]?.summary?.fo_fingerprint === "string"
            ? prevState[0].summary.fo_fingerprint
            : null;
        const effectiveFoFingerprint = foFingerprint ?? prevFoFingerprint;
        // Untuk backfill historis, hanya teruskan hash/fingerprint yang benar-benar berasal dari payload historis ini
        // agar last_backfill bulan lalu tidak pernah tercemari hash milik head bulan berjalan.
        const allSummaryOperationalHash = isHistoricalPeriod
          ? !isReceivingOnlyOp
            ? operationalHash
            : null
          : effectiveOperationalHash;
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
        const allSummaryReceivingSource =
          receivingTransformed && !isNewMonthIntradayReceivingOnly
            ? receivingTransformed.receivingSource
            : isHistoricalPeriod
              ? null
              : prevReceivingSource;
        const allSummaryGlPosted =
          receivingTransformed && !isNewMonthIntradayReceivingOnly
            ? receivingTransformed.glPosted
            : isHistoricalPeriod
              ? null
              : prevGlPosted;
        const prevAllStreams = Array.isArray(prevState[0]?.summary?.streams_applied)
          ? (prevState[0].summary.streams_applied as string[])
          : [];
        const allStreamsApplied =
          preserveAllHead
            ? [...new Set([...prevAllStreams, ...streamsApplied])]
            : streamsApplied;
        const preserveAllStatusAndWarnings =
          curVersion > 0 && (isNewMonthIntradayReceivingOnly || (preserveAllHead && warnings.length === 0));
        const allUpsertStatus: "ok" | "partial" =
          preserveAllStatusAndWarnings && (prevState[0]?.status === "ok" || prevState[0]?.status === "partial")
            ? prevState[0].status
            : effectiveStatus;
        const allUpsertWarnings = preserveAllStatusAndWarnings ? prevAllWarnings : warnings;
        const preserveAllContentHash =
          isCatalogOnlyPayload || isFinanceOnlyPayload || isNewMonthIntradayReceivingOnly;
        const allUpsert = await upsertSyncStateRow(tx, {
          propertyId,
          stream: "all",
          status: allUpsertStatus,
          businessDate: payload.business_date ?? null,
          periodStart: effectiveAllPeriodStart,
          periodEnd: effectiveAllPeriodEnd,
          contentHash:
            preserveAllContentHash && prevState[0]?.content_hash
              ? prevState[0].content_hash
              : contentHash,
          changed: !isNoOp,
          summary: {
            streams_applied: allStreamsApplied,
            counts: effectiveAllCounts,
            latest_audit_date: nextLatestAudit,
            ...(allSummaryOperationalHash ? { operational_hash: allSummaryOperationalHash } : {}),
            receiving_hash: allSummaryReceivingHash,
            ...(allSummaryReceivingSource ? { receiving_source: allSummaryReceivingSource } : {}),
            ...(typeof allSummaryGlPosted === "boolean" ? { gl_posted: allSummaryGlPosted } : {}),
            ...(allSummaryFoFingerprint ? { fo_fingerprint: allSummaryFoFingerprint } : {}),
            warnings: allUpsertWarnings,
          },
          error: null,
          expectedVersion: payload.expected_version,
          forceHistoricalBackfill: preserveAllContentHash ? false : undefined,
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
          catalogMutated,
          dailyInventoryPosted,
          posAuditMutated,
          inventoryTransfersMutated,
          inventoryAuditMutated,
          occupancyChanged,
          demographicsChanged,
          reportArchiveChanged,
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
    const rawSummary = (r.summary && typeof r.summary === "object" ? r.summary : {}) as Record<string, unknown>;
    let safeSummary: Record<string, unknown> = rawSummary;
    // Pastikan endpoint overview status bebas nominal rupiah (room_revenue_local hanya dibaca server-side /data-sheets).
    if (
      r.stream === "occupancy" &&
      rawSummary.live_room_day &&
      typeof rawSummary.live_room_day === "object" &&
      !Array.isArray(rawSummary.live_room_day)
    ) {
      const liveCopy = { ...(rawSummary.live_room_day as Record<string, unknown>) };
      delete liveCopy.room_revenue_local;
      safeSummary = { ...rawSummary, live_room_day: liveCopy };
    }
    streams[r.stream] = {
      status: r.status,
      businessDate: r.business_date ? r.business_date.slice(0, 10) : null,
      periodStart: r.period_start ? r.period_start.slice(0, 10) : null,
      periodEnd: r.period_end ? r.period_end.slice(0, 10) : null,
      lastSyncedAt: toIsoTimestamp(r.last_synced_at) ?? "",
      version: r.version,
      summary: safeSummary,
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
