import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import type { VhpCampaignCatalog } from "./types";
import {
  buildVhpCampaignCatalog,
  type RawVhpArrangementRow,
  type RawVhpFoBillingArticleRow,
  type RawVhpLiveRoomCounts,
  type RawVhpPosArticleRow,
  type RawVhpRateCodeRow,
  type RawVhpRoomCategoryRow,
} from "./vhp-catalog-core";

export type VhpCatalogDbClient = PrismaClient | Prisma.TransactionClient;

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SqlPosArticleRow {
  dept_no: number;
  dept_name: string | null;
  art_no: number;
  item_name: string;
  subgroup_no: number;
  subgroup_name: string | null;
  unit_price: number | null;
  art_type: number;
  recipe_no: number | null;
  is_open_item: boolean;
  is_active: boolean;
}

interface SqlSyncStateRow {
  stream: string;
  business_date: string | null;
  last_synced_at: Date | string | null;
  summary: unknown;
}

interface SqlSalesAuditQtyRow {
  dept_no: number;
  art_no: number;
  qty_sold: number | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function extractNumericRecord(raw: unknown): Partial<Record<string, number>> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Partial<Record<string, number>> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw)) {
    const n = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
    if (Number.isFinite(n)) {
      out[key] = n;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown } };
  return err.meta?.code === "42P01" || err.code === "42P01";
}

async function queryOrEmptyOnMissingTable<T>(query: () => Promise<T[]>): Promise<T[]> {
  try {
    return await query();
  } catch (error) {
    if (isMissingRelationError(error)) {
      // ZERO-FALLBACK: tabel VHP opsional belum tersedia pada lingkungan uji minimal (PG 42P01);
      // galat koneksi, izin, atau SQL lainnya tetap dilempar jujur ke pemanggil.
      return [];
    }
    throw error;
  }
}

function extractOccupancySummary(summary: unknown): {
  roomCategories: RawVhpRoomCategoryRow[];
  liveRoomCounts: RawVhpLiveRoomCounts | null;
} {
  if (!isPlainRecord(summary)) {
    return { roomCategories: [], liveRoomCounts: null };
  }

  const roomCategories: RawVhpRoomCategoryRow[] = [];
  if (Array.isArray(summary.categories)) {
    for (const rawEntry of summary.categories) {
      if (!isPlainRecord(rawEntry)) continue;
      const zikatnr = Number(rawEntry.zikatnr);
      const code = typeof rawEntry.code === "string" ? rawEntry.code : "";
      const description = typeof rawEntry.description === "string" ? rawEntry.description : "";
      const maxRooms = Number(rawEntry.max_rooms ?? 0);
      if (!Number.isFinite(zikatnr) || !code.trim() || !description.trim()) continue;
      roomCategories.push({
        zikatnr: Math.trunc(zikatnr),
        code,
        description,
        maxRooms: Number.isFinite(maxRooms) && maxRooms >= 0 ? Math.trunc(maxRooms) : 0,
      });
    }
  }

  let liveRoomCounts: RawVhpLiveRoomCounts | null = null;
  if (isPlainRecord(summary.live_room_day)) {
    const availableByType = extractNumericRecord(summary.live_room_day.available_by_type);
    const saleableByType = extractNumericRecord(summary.live_room_day.saleable_by_type);
    const oooByType = extractNumericRecord(summary.live_room_day.ooo_by_type);
    if (availableByType || saleableByType || oooByType) {
      liveRoomCounts = { availableByType, saleableByType, oooByType };
    }
  }

  return { roomCategories, liveRoomCounts };
}

function extractFinanceDomainCatalog(summary: unknown): {
  arrangements: RawVhpArrangementRow[];
  rateCodes: RawVhpRateCodeRow[];
  foBillingArticles: RawVhpFoBillingArticleRow[];
} {
  if (!isPlainRecord(summary) || !isPlainRecord(summary.domain_catalog)) {
    return { arrangements: [], rateCodes: [], foBillingArticles: [] };
  }
  const dc = summary.domain_catalog;

  const arrangements: RawVhpArrangementRow[] = [];
  if (Array.isArray(dc.arrangements_samples)) {
    for (const rawEntry of dc.arrangements_samples) {
      if (!isPlainRecord(rawEntry)) continue;
      const code = typeof rawEntry.code === "string" ? rawEntry.code : "";
      const description = typeof rawEntry.description === "string" ? rawEntry.description : "";
      const category = typeof rawEntry.category === "string" ? rawEntry.category : "";
      if (!code.trim() || !description.trim()) continue;
      arrangements.push({ code, description, category });
    }
  }

  const rateCodes: RawVhpRateCodeRow[] = [];
  if (Array.isArray(dc.rate_codes)) {
    for (const rawEntry of dc.rate_codes) {
      if (!isPlainRecord(rawEntry)) continue;
      const code = typeof rawEntry.code === "string" ? rawEntry.code : "";
      const description = typeof rawEntry.description === "string" ? rawEntry.description : "";
      const segmentHint = typeof rawEntry.segment_hint === "string" ? rawEntry.segment_hint : null;
      if (!code.trim() || !description.trim()) continue;
      rateCodes.push({ code, description, segmentHint });
    }
  }

  const foBillingArticles: RawVhpFoBillingArticleRow[] = [];
  if (Array.isArray(dc.fo_billing_articles)) {
    for (const rawEntry of dc.fo_billing_articles) {
      if (!isPlainRecord(rawEntry)) continue;
      const artNo = Number(rawEntry.art_no);
      const name = typeof rawEntry.name === "string" ? rawEntry.name : "";
      const artType = Number(rawEntry.art_type ?? 0);
      if (!Number.isFinite(artNo) || !name.trim() || !Number.isFinite(artType)) continue;
      foBillingArticles.push({
        artNo: Math.trunc(artNo),
        name,
        artType: Math.trunc(artType),
      });
    }
  }

  return { arrangements, rateCodes, foBillingArticles };
}

/**
 * Membaca katalog menu POS, jenis kamar, paket kamar, rate code, dan layanan tambahan
 * secara 100% BACA-SAJA dari PostgreSQL hasil sinkronisasi VHP Cloud (tanpa penulisan apa pun).
 */
export async function queryVhpCampaignCatalog(
  propertyId: string,
  client: VhpCatalogDbClient = db,
): Promise<VhpCampaignCatalog> {
  const [posRows, stateRows, auditRows] = await Promise.all([
    queryOrEmptyOnMissingTable(() =>
      client.$queryRaw<SqlPosArticleRow[]>`
        select
          dept_no::int as dept_no,
          dept_name,
          art_no::int as art_no,
          item_name,
          subgroup_no::int as subgroup_no,
          subgroup_name,
          unit_price::float8 as unit_price,
          art_type::int as art_type,
          recipe_no::int as recipe_no,
          is_open_item,
          is_active
        from public.vhp_pos_articles
        where property_id = ${propertyId}::uuid
          and is_active = true
          and art_type = 0
          and subgroup_no < 700
          and art_no < 9800
        order by dept_no asc, subgroup_no asc, art_no asc
      `,
    ),
    queryOrEmptyOnMissingTable(() =>
      client.$queryRaw<SqlSyncStateRow[]>`
        select
          stream,
          business_date::text as business_date,
          last_synced_at,
          summary
        from public.vhp_cloud_sync_state
        where property_id = ${propertyId}::uuid
          and stream in ('occupancy', 'finance', 'pos-recipes')
      `,
    ),
    queryOrEmptyOnMissingTable(() =>
      client.$queryRaw<SqlSalesAuditQtyRow[]>`
        select
          dept_no::int as dept_no,
          art_no::int as art_no,
          coalesce(sum(qty_sold), 0)::float8 as qty_sold
        from public.vhp_pos_daily_sales_audit
        where property_id = ${propertyId}::uuid
          and sale_date >= (current_date - interval '30 days')::date
        group by dept_no, art_no
      `,
    ),
  ]);

  const posArticles: RawVhpPosArticleRow[] = posRows.map((row) => ({
    deptNo: Number(row.dept_no),
    deptName: row.dept_name ?? null,
    artNo: Number(row.art_no),
    itemName: String(row.item_name ?? ""),
    subgroupNo: Number(row.subgroup_no),
    subgroupName: row.subgroup_name ?? null,
    unitPrice: Number(row.unit_price ?? 0),
    artType: Number(row.art_type),
    recipeNo: Number(row.recipe_no ?? 0),
    isOpenItem: Boolean(row.is_open_item),
    isActive: Boolean(row.is_active),
  }));

  let syncedAt: string | null = null;
  let latestSyncedMs = -Infinity;
  let businessDate: string | null = null;
  let roomCategories: RawVhpRoomCategoryRow[] = [];
  let liveRoomCounts: RawVhpLiveRoomCounts | null = null;
  let arrangements: RawVhpArrangementRow[] = [];
  let rateCodes: RawVhpRateCodeRow[] = [];
  let foBillingArticles: RawVhpFoBillingArticleRow[] = [];

  for (const row of stateRows) {
    const isoSynced = toIsoTimestamp(row.last_synced_at);
    if (isoSynced) {
      const ms = Date.parse(isoSynced);
      if (Number.isFinite(ms) && ms > latestSyncedMs) {
        latestSyncedMs = ms;
        syncedAt = isoSynced;
      }
    }

    const summaryBizDate =
      isPlainRecord(row.summary) && typeof row.summary.business_date === "string"
        ? row.summary.business_date.trim()
        : "";
    const rowBizDate =
      row.business_date && ISO_DAY_RE.test(row.business_date.trim())
        ? row.business_date.trim()
        : ISO_DAY_RE.test(summaryBizDate)
          ? summaryBizDate
          : null;
    if (rowBizDate && (!businessDate || rowBizDate > businessDate)) {
      businessDate = rowBizDate;
    }

    if (row.stream === "occupancy") {
      const occ = extractOccupancySummary(row.summary);
      roomCategories = occ.roomCategories;
      liveRoomCounts = occ.liveRoomCounts;
    } else if (row.stream === "finance") {
      const fin = extractFinanceDomainCatalog(row.summary);
      arrangements = fin.arrangements;
      rateCodes = fin.rateCodes;
      foBillingArticles = fin.foBillingArticles;
    }
  }

  const recentSoldQtyByKey = new Map<string, number>();
  for (const row of auditRows) {
    const qty = Number(row.qty_sold ?? 0);
    if (Number.isFinite(qty) && qty > 0) {
      recentSoldQtyByKey.set(`${Number(row.dept_no)}:${Number(row.art_no)}`, qty);
    }
  }

  return buildVhpCampaignCatalog({
    syncedAt,
    businessDate,
    posArticles,
    roomCategories,
    liveRoomCounts,
    arrangements,
    rateCodes,
    foBillingArticles,
    recentSoldQtyByKey,
  });
}

/**
 * Memuat katalog kampanye VHP Cloud (100% baca-saja) melalui Next.js Data Cache per properti.
 */
export async function loadVhpCampaignCatalog(propertyId: string): Promise<VhpCampaignCatalog> {
  return withCache(
    () => queryVhpCampaignCatalog(propertyId),
    ["vhp-marketing-campaign-catalog-v1", propertyId],
    {
      tags: [
        CACHE_TAGS.vhpSyncState(propertyId),
        CACHE_TAGS.vhpOccupancy(propertyId),
        CACHE_TAGS.vhpDashboard(propertyId),
      ],
      revalidate: CACHE_TTL.vhp,
    },
  );
}
