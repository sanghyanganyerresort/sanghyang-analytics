import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import {
  CAMPAIGN_CATEGORY_INFO,
  classifyCampaignCategory,
  isCampaignCategory,
  resolveCampaignGroupKind,
  type CampaignCategoryKey,
} from "./campaign-category";
import type {
  AdoptSocialParentInput,
  CreateScheduleItemInput,
  MarketingScheduleItem,
  ScheduleItemKind,
  ScheduleOutletKey,
  ScheduleSourcePlatform,
  ScheduleSourceType,
  ScheduleStatus,
  ScheduleVhpTarget,
  UpdateScheduleItemInput,
} from "./types";
import { parseStoredVhpTargets } from "./vhp-catalog-core";

export type ScheduleDbClient = PrismaClient | Prisma.TransactionClient;

export class ScheduleConflictError extends Error {
  readonly status = 409;
  readonly code = "SCHEDULE_CONFLICT";

  constructor(message = "Jadwal ini sudah diubah oleh pengguna lain. Muat ulang halaman lalu coba lagi.") {
    super(message);
    this.name = "ScheduleConflictError";
  }
}

export class ScheduleNotFoundError extends Error {
  readonly status = 404;
  readonly code = "SCHEDULE_NOT_FOUND";

  constructor(message = "Item jadwal marketing tidak ditemukan.") {
    super(message);
    this.name = "ScheduleNotFoundError";
  }
}

export class ScheduleValidationError extends Error {
  readonly status = 400;
  readonly code = "SCHEDULE_VALIDATION";

  constructor(message: string) {
    super(message);
    this.name = "ScheduleValidationError";
  }
}

export type AdoptSocialScheduleInput = Omit<AdoptSocialParentInput, "vhpTargets"> & {
  vhpTargets?: ScheduleVhpTarget[];
};

export type CreateScheduleItemRepoInput = Omit<
  CreateScheduleItemInput,
  "vhpTargets" | "adoptParent" | "adoptDependsOn"
> & {
  vhpTargets?: ScheduleVhpTarget[];
  adoptParent?: AdoptSocialScheduleInput;
  adoptDependsOn?: AdoptSocialScheduleInput;
};

/**
 * Varian input PATCH agar bidang nullable yang tidak dikirim klien tetap bernilai `undefined`
 * (mempertahankan nilai lama di DB) sementara nilai eksplisit `null` menghapus relasi/URL.
 */
export type ScheduleItemPatchInput = Omit<
  UpdateScheduleItemInput,
  "parentId" | "dependsOnId" | "sourceUrl" | "adoptParent" | "adoptDependsOn"
> & {
  parentId?: string | null;
  dependsOnId?: string | null;
  sourceUrl?: string | null;
  vhpTargets?: ScheduleVhpTarget[];
  adoptParent?: AdoptSocialScheduleInput;
  adoptDependsOn?: AdoptSocialScheduleInput;
};

interface RawScheduleRow {
  id: string;
  property_id: string;
  parent_id: string | null;
  depends_on_id: string | null;
  outlet_key: string;
  item_kind: string;
  campaign_category: string;
  vhp_targets: unknown;
  title: string;
  description: string;
  start_date: string;
  end_date: string;
  status: string;
  progress_pct: number;
  pic_name: string;
  channel: string;
  source_type: string;
  source_platform: string | null;
  source_ref: string | null;
  source_url: string | null;
  user_edited: boolean;
  sort_order: number;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawScheduleRowWithArchive extends RawScheduleRow {
  is_archived: boolean;
}

async function runInTx<T>(
  client: ScheduleDbClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if ("$transaction" in client && typeof client.$transaction === "function") {
    return client.$transaction(fn);
  }
  return fn(client);
}

function toIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function mapRowToItem(row: RawScheduleRow): MarketingScheduleItem {
  return {
    id: row.id,
    propertyId: row.property_id,
    parentId: row.parent_id,
    dependsOnId: row.depends_on_id,
    outletKey: row.outlet_key as ScheduleOutletKey,
    itemKind: row.item_kind as ScheduleItemKind,
    campaignCategory: isCampaignCategory(row.campaign_category) ? (row.campaign_category as CampaignCategoryKey) : "",
    vhpTargets: parseStoredVhpTargets(row.vhp_targets),
    title: row.title,
    description: row.description,
    startDate: row.start_date,
    endDate: row.end_date,
    status: row.status as ScheduleStatus,
    progressPct: Number(row.progress_pct),
    picName: row.pic_name,
    channel: row.channel,
    sourceType: row.source_type as ScheduleSourceType,
    sourcePlatform: (row.source_platform as ScheduleSourcePlatform | null) ?? null,
    sourceRef: row.source_ref,
    sourceUrl: row.source_url,
    userEdited: Boolean(row.user_edited),
    sortOrder: Number(row.sort_order),
    version: Number(row.version),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

function extractPgErrorDetails(error: unknown): { pgCode: string; message: string } {
  if (!error || typeof error !== "object") return { pgCode: "", message: "" };
  const err = error as {
    code?: unknown;
    message?: unknown;
    meta?: { code?: unknown; message?: unknown };
  };
  const pgCode =
    typeof err.meta?.code === "string"
      ? err.meta.code
      : typeof err.code === "string" && /^[0-9A-Z]{5}$/.test(err.code) && !/^P[12]/.test(err.code)
        ? err.code
        : "";
  const message = `${typeof err.meta?.message === "string" ? err.meta.message : ""} ${typeof err.message === "string" ? err.message : ""}`.trim();
  return { pgCode, message };
}

export function rethrowMappedPgError(error: unknown): never {
  if (
    error instanceof ScheduleConflictError ||
    error instanceof ScheduleNotFoundError ||
    error instanceof ScheduleValidationError
  ) {
    throw error;
  }

  const { pgCode, message } = extractPgErrorDetails(error);

  if (pgCode === "23505") {
    throw new ScheduleConflictError(
      "Jadwal dengan referensi sumber yang sama sudah tersimpan. Muat ulang halaman lalu coba lagi.",
    );
  }

  if (pgCode === "40P01" || pgCode === "40001") {
    throw new ScheduleConflictError();
  }

  if (pgCode === "23503") {
    if (/depends_on_id|pendahulu/i.test(message)) {
      throw new ScheduleValidationError("Tugas pendahulu yang dipilih tidak ditemukan.");
    }
    if (/parent_id|induk/i.test(message)) {
      throw new ScheduleValidationError("Induk jadwal yang dipilih tidak ditemukan.");
    }
    throw new ScheduleValidationError("Referensi jadwal tidak ditemukan.");
  }

  if (pgCode === "23514") {
    if (/ketergantungan/i.test(message) && /siklus|loop/i.test(message)) {
      throw new ScheduleValidationError("Ketergantungan jadwal tidak boleh membentuk siklus (loop).");
    }
    if (/siklus|loop/i.test(message)) {
      throw new ScheduleValidationError("Hierarki jadwal tidak boleh membentuk siklus (loop).");
    }
    if (/maksimal 4 tingkat|kedalaman/i.test(message)) {
      throw new ScheduleValidationError("Kedalaman breakdown jadwal maksimal 4 tingkat.");
    }
    if (/properti yang sama/i.test(message)) {
      throw new ScheduleValidationError("Induk atau tugas pendahulu harus berada pada properti yang sama.");
    }
    if (/no_self_parent/i.test(message)) {
      throw new ScheduleValidationError("Item jadwal tidak boleh menjadi induk bagi dirinya sendiri.");
    }
    if (/no_self_dep/i.test(message)) {
      throw new ScheduleValidationError("Item jadwal tidak boleh bergantung pada dirinya sendiri.");
    }
    if (/date_order/i.test(message)) {
      throw new ScheduleValidationError("Tanggal selesai harus sama dengan atau setelah tanggal mulai.");
    }
    if (/source_url/i.test(message)) {
      throw new ScheduleValidationError("URL sumber harus berupa tautan http:// atau https:// yang valid.");
    }
    if (/campaign_category/i.test(message)) {
      throw new ScheduleValidationError("Kategori kampanye harus menggunakan kode kategori kanonis yang valid.");
    }
    if (/vhp_targets/i.test(message)) {
      throw new ScheduleValidationError("Target menu atau jenis kamar VHP maksimal 30 item dengan format valid.");
    }
    throw new ScheduleValidationError("Data jadwal tidak memenuhi aturan validasi basis data.");
  }

  if (pgCode === "22P02") {
    throw new ScheduleValidationError("Format parameter UUID atau tanggal tidak valid.");
  }

  throw error;
}

function adoptedParentDefaultProgress(status: ScheduleStatus): number {
  if (status === "completed") return 100;
  if (status === "active") return 50;
  return 0;
}

async function acquireScheduleTreeLock(tx: Prisma.TransactionClient, propertyId: string): Promise<void> {
  await tx.$queryRaw<{ locked: string }[]>`
    select pg_advisory_xact_lock(hashtext('marketing_schedule_tree:' || (${propertyId}::uuid)::text))::text as locked
  `;
}

async function assertActiveScheduleRef(
  tx: Prisma.TransactionClient,
  propertyId: string,
  refId: string,
  errorMessage: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    select id::text as id
    from public.marketing_schedule_items
    where id = ${refId}::uuid
      and property_id = ${propertyId}::uuid
      and is_archived = false
  `;
  if (rows.length === 0) {
    throw new ScheduleValidationError(errorMessage);
  }
}

/**
 * Mengadopsi item promo sosmed secara idempoten di dalam transaksi aktif:
 * - Sisipan baru melalui `ON CONFLICT DO NOTHING RETURNING *`.
 * - Bila sudah ada dan `is_archived = true`, pulihkan `is_archived = false` (+ bump versi).
 * - Bila sudah ada dan aktif, kembalikan langsung tanpa menulis ulang `updated_at`.
 */
async function adoptSocialRowInTx(
  tx: Prisma.TransactionClient,
  propertyId: string,
  input: AdoptSocialScheduleInput,
  actor: string,
): Promise<{ item: MarketingScheduleItem; insertedNew: boolean; restoredArchived: boolean }> {
  if (input.endDate < input.startDate) {
    throw new ScheduleValidationError("Tanggal selesai induk harus sama dengan atau setelah tanggal mulai.");
  }
  const progress = adoptedParentDefaultProgress(input.status);
  const vhpTargetsJson = JSON.stringify(input.vhpTargets ?? []);

  const insertedRows = await tx.$queryRaw<RawScheduleRow[]>`
    insert into public.marketing_schedule_items (
      property_id,
      outlet_key,
      item_kind,
      campaign_category,
      vhp_targets,
      title,
      description,
      start_date,
      end_date,
      status,
      progress_pct,
      pic_name,
      channel,
      source_type,
      source_platform,
      source_ref,
      source_url,
      is_archived,
      user_edited,
      sort_order,
      created_by,
      updated_by
    )
    values (
      ${propertyId}::uuid,
      ${input.outletKey},
      ${input.itemKind},
      ${input.campaignCategory ?? ""},
      ${vhpTargetsJson}::jsonb,
      ${input.title},
      ${input.description},
      ${input.startDate}::date,
      ${input.endDate}::date,
      ${input.status},
      ${progress},
      '',
      ${input.channel},
      'social_sync',
      ${input.sourcePlatform},
      ${input.sourceRef},
      ${input.sourceUrl ?? null},
      false,
      false,
      0,
      ${actor},
      ${actor}
    )
    on conflict (property_id, source_ref) where source_ref is not null
    do nothing
    returning
      id::text as id,
      property_id::text as property_id,
      parent_id::text as parent_id,
      depends_on_id::text as depends_on_id,
      outlet_key,
      item_kind,
      campaign_category,
      vhp_targets,
      title,
      description,
      to_char(start_date, 'YYYY-MM-DD') as start_date,
      to_char(end_date, 'YYYY-MM-DD') as end_date,
      status,
      progress_pct,
      pic_name,
      channel,
      source_type,
      source_platform,
      source_ref,
      source_url,
      user_edited,
      sort_order,
      version,
      created_by,
      updated_by,
      created_at,
      updated_at
  `;

  if (insertedRows.length > 0) {
    return { item: mapRowToItem(insertedRows[0]), insertedNew: true, restoredArchived: false };
  }

  // Ambil advisory lock pohon sebelum FOR UPDATE agar urutan penguncian selalu seragam dengan
  // deleteScheduleItem/updateScheduleItem/trigger 0138 (mencegah AB-BA deadlock saat restore konkuren).
  await acquireScheduleTreeLock(tx, propertyId);

  const existingRows = await tx.$queryRaw<RawScheduleRowWithArchive[]>`
    select
      id::text as id,
      property_id::text as property_id,
      parent_id::text as parent_id,
      depends_on_id::text as depends_on_id,
      outlet_key,
      item_kind,
      campaign_category,
      vhp_targets,
      title,
      description,
      to_char(start_date, 'YYYY-MM-DD') as start_date,
      to_char(end_date, 'YYYY-MM-DD') as end_date,
      status,
      progress_pct,
      pic_name,
      channel,
      source_type,
      source_platform,
      source_ref,
      source_url,
      is_archived,
      user_edited,
      sort_order,
      version,
      created_by,
      updated_by,
      created_at,
      updated_at
    from public.marketing_schedule_items
    where property_id = ${propertyId}::uuid
      and source_ref = ${input.sourceRef}
    for update
  `;

  const existing = existingRows[0];
  if (!existing) {
    throw new ScheduleConflictError("Gagal mengadopsi induk promo media sosial.");
  }

  if (existing.is_archived) {
    const restoredRows = await tx.$queryRaw<RawScheduleRow[]>`
      update public.marketing_schedule_items
      set
        is_archived = false,
        parent_id = null,
        depends_on_id = null,
        version = version + 1,
        updated_by = ${actor},
        updated_at = now()
      where id = ${existing.id}::uuid
        and property_id = ${propertyId}::uuid
        and version = ${Number(existing.version)}
      returning
        id::text as id,
        property_id::text as property_id,
        parent_id::text as parent_id,
        depends_on_id::text as depends_on_id,
        outlet_key,
        item_kind,
        campaign_category,
        vhp_targets,
        title,
        description,
        to_char(start_date, 'YYYY-MM-DD') as start_date,
        to_char(end_date, 'YYYY-MM-DD') as end_date,
        status,
        progress_pct,
        pic_name,
        channel,
        source_type,
        source_platform,
        source_ref,
        source_url,
        user_edited,
        sort_order,
        version,
        created_by,
        updated_by,
        created_at,
        updated_at
    `;
    if (restoredRows.length === 0) {
      throw new ScheduleConflictError("Gagal memulihkan induk promo media sosial.");
    }
    return { item: mapRowToItem(restoredRows[0]), insertedNew: false, restoredArchived: true };
  }

  return { item: mapRowToItem(existing), insertedNew: false, restoredArchived: false };
}

export async function listScheduleItems(
  propertyId: string,
  client: ScheduleDbClient = db,
): Promise<MarketingScheduleItem[]> {
  const rows = await client.$queryRaw<RawScheduleRow[]>`
    select
      id::text as id,
      property_id::text as property_id,
      parent_id::text as parent_id,
      depends_on_id::text as depends_on_id,
      outlet_key,
      item_kind,
      campaign_category,
      vhp_targets,
      title,
      description,
      to_char(start_date, 'YYYY-MM-DD') as start_date,
      to_char(end_date, 'YYYY-MM-DD') as end_date,
      status,
      progress_pct,
      pic_name,
      channel,
      source_type,
      source_platform,
      source_ref,
      source_url,
      user_edited,
      sort_order,
      version,
      created_by,
      updated_by,
      created_at,
      updated_at
    from public.marketing_schedule_items
    where property_id = ${propertyId}::uuid
      and is_archived = false
    order by sort_order asc, start_date asc, end_date asc, created_at asc, id asc
  `;
  return rows.map(mapRowToItem);
}

/**
 * Mengembalikan himpunan seluruh `source_ref` milik properti (termasuk yang `is_archived = true`)
 * agar loader tidak pernah menghidupkan kembali item `social_sync` yang sudah dihapus/diarsipkan.
 */
export async function listAllSourceRefs(
  propertyId: string,
  client: ScheduleDbClient = db,
): Promise<Set<string>> {
  const rows = await client.$queryRaw<{ source_ref: string }[]>`
    select source_ref
    from public.marketing_schedule_items
    where property_id = ${propertyId}::uuid
      and source_ref is not null
  `;
  return new Set(rows.map((r) => r.source_ref));
}

/**
 * Membaca seluruh item aktif (`is_archived = false`) beserta himpunan penuh `source_ref`
 * (termasuk yang `is_archived = true`) dalam satu kueri SQL / snapshot MVCC atomik
 * agar loader bebas celah balapan saat mutasi konkuren berlangsung.
 */
export async function listScheduleItemsAndSourceRefs(
  propertyId: string,
  client: ScheduleDbClient = db,
): Promise<{ items: MarketingScheduleItem[]; knownSourceRefs: Set<string> }> {
  const rows = await client.$queryRaw<RawScheduleRowWithArchive[]>`
    select
      id::text as id,
      property_id::text as property_id,
      parent_id::text as parent_id,
      depends_on_id::text as depends_on_id,
      outlet_key,
      item_kind,
      campaign_category,
      case when is_archived then '[]'::jsonb else vhp_targets end as vhp_targets,
      title,
      case when is_archived then '' else description end as description,
      to_char(start_date, 'YYYY-MM-DD') as start_date,
      to_char(end_date, 'YYYY-MM-DD') as end_date,
      status,
      progress_pct,
      pic_name,
      channel,
      source_type,
      source_platform,
      source_ref,
      source_url,
      is_archived,
      user_edited,
      sort_order,
      version,
      created_by,
      updated_by,
      created_at,
      updated_at
    from public.marketing_schedule_items
    where property_id = ${propertyId}::uuid
      and (is_archived = false or source_ref is not null)
    order by sort_order asc, start_date asc, end_date asc, created_at asc, id asc
  `;

  const items: MarketingScheduleItem[] = [];
  const knownSourceRefs = new Set<string>();
  for (const row of rows) {
    if (row.source_ref) {
      knownSourceRefs.add(row.source_ref);
    }
    if (!row.is_archived) {
      items.push(mapRowToItem(row));
    }
  }
  return { items, knownSourceRefs };
}

export async function adoptSocialScheduleItem(
  propertyId: string,
  input: AdoptSocialScheduleInput,
  actorUsername: string,
  client: ScheduleDbClient = db,
): Promise<MarketingScheduleItem> {
  const actor = actorUsername.trim().slice(0, 120);
  try {
    return await runInTx(client, async (tx) => {
      const adopted = await adoptSocialRowInTx(tx, propertyId, input, actor);
      return adopted.item;
    });
  } catch (error) {
    rethrowMappedPgError(error);
  }
}

export async function createScheduleItem(
  propertyId: string,
  input: CreateScheduleItemRepoInput,
  actorUsername: string,
  client: ScheduleDbClient = db,
): Promise<{
  item: MarketingScheduleItem;
  adoptedParent?: MarketingScheduleItem;
  adoptedDependsOn?: MarketingScheduleItem;
}> {
  const actor = actorUsername.trim().slice(0, 120);
  if (input.endDate < input.startDate) {
    throw new ScheduleValidationError("Tanggal selesai harus sama dengan atau setelah tanggal mulai.");
  }
  if (input.parentId && input.adoptParent) {
    throw new ScheduleValidationError("Gunakan salah satu: parentId yang sudah tersimpan atau adoptParent.");
  }
  if (input.dependsOnId && input.adoptDependsOn) {
    throw new ScheduleValidationError("Gunakan salah satu: dependsOnId yang sudah tersimpan atau adoptDependsOn.");
  }

  try {
    return await runInTx(client, async (tx) => {
      if (input.parentId || input.dependsOnId || input.adoptParent || input.adoptDependsOn) {
        await acquireScheduleTreeLock(tx, propertyId);
      }

      let effectiveParentId: string | null = input.parentId ?? null;
      let adoptedParent: MarketingScheduleItem | undefined;
      let shouldBumpParent = Boolean(effectiveParentId);

      if (input.adoptParent) {
        const adopted = await adoptSocialRowInTx(tx, propertyId, input.adoptParent, actor);
        adoptedParent = adopted.item;
        effectiveParentId = adopted.item.id;
        // Naikkan versi induk bila induk sudah aktif sebelum transaksi ini agar DELETE konkuren berbasis versi lama mendapat 409.
        shouldBumpParent = !adopted.insertedNew && !adopted.restoredArchived;
      }

      let effectiveDependsOnId: string | null = input.dependsOnId ?? null;
      let adoptedDependsOn: MarketingScheduleItem | undefined;

      if (input.adoptDependsOn) {
        const adoptedDep = await adoptSocialRowInTx(tx, propertyId, input.adoptDependsOn, actor);
        adoptedDependsOn = adoptedDep.item;
        effectiveDependsOnId = adoptedDep.item.id;
      }

      if (effectiveParentId && effectiveDependsOnId && effectiveParentId === effectiveDependsOnId) {
        throw new ScheduleValidationError("Induk dan tugas pendahulu tidak boleh merujuk item yang sama.");
      }

      if (effectiveParentId && !input.adoptParent) {
        await assertActiveScheduleRef(
          tx,
          propertyId,
          effectiveParentId,
          "Induk jadwal yang dipilih tidak ditemukan.",
        );
      }
      if (effectiveDependsOnId && !input.adoptDependsOn) {
        await assertActiveScheduleRef(
          tx,
          propertyId,
          effectiveDependsOnId,
          "Tugas pendahulu yang dipilih tidak ditemukan.",
        );
      }

      if (effectiveParentId && shouldBumpParent) {
        const bumpedParentRows = await tx.$queryRaw<RawScheduleRow[]>`
          update public.marketing_schedule_items
          set
            version = version + 1,
            updated_at = now()
          where id = ${effectiveParentId}::uuid
            and property_id = ${propertyId}::uuid
            and is_archived = false
          returning
            id::text as id,
            property_id::text as property_id,
            parent_id::text as parent_id,
            depends_on_id::text as depends_on_id,
            outlet_key,
            item_kind,
            campaign_category,
            vhp_targets,
            title,
            description,
            to_char(start_date, 'YYYY-MM-DD') as start_date,
            to_char(end_date, 'YYYY-MM-DD') as end_date,
            status,
            progress_pct,
            pic_name,
            channel,
            source_type,
            source_platform,
            source_ref,
            source_url,
            user_edited,
            sort_order,
            version,
            created_by,
            updated_by,
            created_at,
            updated_at
        `;
        if (bumpedParentRows.length === 0) {
          throw new ScheduleValidationError("Induk jadwal yang dipilih tidak ditemukan.");
        }
        if (adoptedParent) {
          adoptedParent = mapRowToItem(bumpedParentRows[0]);
        }
      }

      const vhpTargetsJson = JSON.stringify(input.vhpTargets ?? []);

      const insertedRows = await tx.$queryRaw<RawScheduleRow[]>`
        insert into public.marketing_schedule_items (
          property_id,
          parent_id,
          depends_on_id,
          outlet_key,
          item_kind,
          campaign_category,
          vhp_targets,
          title,
          description,
          start_date,
          end_date,
          status,
          progress_pct,
          pic_name,
          channel,
          source_type,
          source_platform,
          source_ref,
          source_url,
          is_archived,
          user_edited,
          sort_order,
          created_by,
          updated_by
        )
        values (
          ${propertyId}::uuid,
          ${effectiveParentId}::uuid,
          ${effectiveDependsOnId}::uuid,
          ${input.outletKey},
          ${input.itemKind},
          ${input.campaignCategory ?? ""},
          ${vhpTargetsJson}::jsonb,
          ${input.title},
          ${input.description ?? ""},
          ${input.startDate}::date,
          ${input.endDate}::date,
          ${input.status},
          ${input.progressPct},
          ${input.picName ?? ""},
          ${input.channel ?? ""},
          'manual',
          null,
          null,
          ${input.sourceUrl ?? null},
          false,
          true,
          ${input.sortOrder ?? 0},
          ${actor},
          ${actor}
        )
        returning
          id::text as id,
          property_id::text as property_id,
          parent_id::text as parent_id,
          depends_on_id::text as depends_on_id,
          outlet_key,
          item_kind,
          campaign_category,
          vhp_targets,
          title,
          description,
          to_char(start_date, 'YYYY-MM-DD') as start_date,
          to_char(end_date, 'YYYY-MM-DD') as end_date,
          status,
          progress_pct,
          pic_name,
          channel,
          source_type,
          source_platform,
          source_ref,
          source_url,
          user_edited,
          sort_order,
          version,
          created_by,
          updated_by,
          created_at,
          updated_at
      `;

      const item = mapRowToItem(insertedRows[0]);
      const result: {
        item: MarketingScheduleItem;
        adoptedParent?: MarketingScheduleItem;
        adoptedDependsOn?: MarketingScheduleItem;
      } = { item };
      if (adoptedParent) result.adoptedParent = adoptedParent;
      if (adoptedDependsOn) result.adoptedDependsOn = adoptedDependsOn;
      return result;
    });
  } catch (error) {
    rethrowMappedPgError(error);
  }
}

export async function updateScheduleItem(
  propertyId: string,
  id: string,
  input: ScheduleItemPatchInput,
  actorUsername: string,
  client: ScheduleDbClient = db,
): Promise<MarketingScheduleItem> {
  const actor = actorUsername.trim().slice(0, 120);
  if (input.parentId && input.adoptParent) {
    throw new ScheduleValidationError("Gunakan salah satu: parentId yang sudah tersimpan atau adoptParent.");
  }
  if (input.dependsOnId && input.adoptDependsOn) {
    throw new ScheduleValidationError("Gunakan salah satu: dependsOnId yang sudah tersimpan atau adoptDependsOn.");
  }

  try {
    return await runInTx(client, async (tx) => {
      await acquireScheduleTreeLock(tx, propertyId);

      const existingRows = await tx.$queryRaw<RawScheduleRow[]>`
        select
          id::text as id,
          property_id::text as property_id,
          parent_id::text as parent_id,
          depends_on_id::text as depends_on_id,
          outlet_key,
          item_kind,
          campaign_category,
          vhp_targets,
          title,
          description,
          to_char(start_date, 'YYYY-MM-DD') as start_date,
          to_char(end_date, 'YYYY-MM-DD') as end_date,
          status,
          progress_pct,
          pic_name,
          channel,
          source_type,
          source_platform,
          source_ref,
          source_url,
          user_edited,
          sort_order,
          version,
          created_by,
          updated_by,
          created_at,
          updated_at
        from public.marketing_schedule_items
        where id = ${id}::uuid
          and property_id = ${propertyId}::uuid
          and is_archived = false
        for update
      `;

      const existing = existingRows[0];
      if (!existing) {
        throw new ScheduleNotFoundError();
      }
      if (Number(existing.version) !== input.version) {
        throw new ScheduleConflictError();
      }

      let nextParentId = input.parentId === undefined ? existing.parent_id : input.parentId;
      let adoptedParentWasNewOrRestored = false;
      if (input.adoptParent) {
        const adoptedParent = await adoptSocialRowInTx(tx, propertyId, input.adoptParent, actor);
        nextParentId = adoptedParent.item.id;
        adoptedParentWasNewOrRestored = adoptedParent.insertedNew || adoptedParent.restoredArchived;
      }

      let nextDependsOnId = input.dependsOnId === undefined ? existing.depends_on_id : input.dependsOnId;
      if (input.adoptDependsOn) {
        const adoptedDep = await adoptSocialRowInTx(tx, propertyId, input.adoptDependsOn, actor);
        nextDependsOnId = adoptedDep.item.id;
      }

      const nextOutletKey = input.outletKey ?? existing.outlet_key;
      const nextItemKind = (input.itemKind ?? existing.item_kind) as ScheduleItemKind;
      const nextTitle = input.title ?? existing.title;
      const nextDescription = input.description ?? existing.description;
      const nextChannel = input.channel ?? existing.channel;
      let nextCampaignCategory =
        input.campaignCategory === undefined ? existing.campaign_category : input.campaignCategory;
      if (nextItemKind === "promo" || nextItemKind === "program" || nextItemKind === "event") {
        const expectedGroupKind = resolveCampaignGroupKind(nextItemKind);
        if (isCampaignCategory(nextCampaignCategory) && CAMPAIGN_CATEGORY_INFO[nextCampaignCategory].kind !== expectedGroupKind) {
          if (input.campaignCategory !== undefined) {
            throw new ScheduleValidationError(
              "Kategori kampanye harus sesuai dengan jenis kampanye (Promo atau Event).",
            );
          }
          nextCampaignCategory = classifyCampaignCategory({
            itemKind: nextItemKind,
            title: nextTitle,
            description: nextDescription,
            channel: nextChannel,
            outletKey: nextOutletKey,
            sourcePlatform: existing.source_platform,
          });
        }
      }
      const nextStartDate = input.startDate ?? existing.start_date;
      const nextEndDate = input.endDate ?? existing.end_date;
      const nextStatus = input.status ?? existing.status;
      const nextProgressPct = input.progressPct ?? Number(existing.progress_pct);
      const nextPicName = input.picName ?? existing.pic_name;
      const nextSourceUrl = input.sourceUrl === undefined ? existing.source_url : input.sourceUrl;
      const nextSortOrder = input.sortOrder ?? Number(existing.sort_order);

      if (nextEndDate < nextStartDate) {
        throw new ScheduleValidationError("Tanggal selesai harus sama dengan atau setelah tanggal mulai.");
      }
      if (nextParentId === id) {
        throw new ScheduleValidationError("Item jadwal tidak boleh menjadi induk bagi dirinya sendiri.");
      }
      if (nextDependsOnId === id) {
        throw new ScheduleValidationError("Item jadwal tidak boleh bergantung pada dirinya sendiri.");
      }
      if (nextParentId && nextDependsOnId && nextParentId === nextDependsOnId) {
        throw new ScheduleValidationError("Induk dan tugas pendahulu tidak boleh merujuk item yang sama.");
      }

      if (nextParentId && !input.adoptParent) {
        await assertActiveScheduleRef(tx, propertyId, nextParentId, "Induk jadwal yang dipilih tidak ditemukan.");
      }
      if (nextDependsOnId && !input.adoptDependsOn) {
        await assertActiveScheduleRef(
          tx,
          propertyId,
          nextDependsOnId,
          "Tugas pendahulu yang dipilih tidak ditemukan.",
        );
      }

      // Bila induk berubah, naikkan versi induk lama & induk baru dalam transaksi yang sama
      // agar penghapusan konkuren pada induk dengan versi basi selalu mendapat 409 Conflict.
      if (nextParentId !== existing.parent_id) {
        const parentsToBump = [...new Set([existing.parent_id, nextParentId].filter((p): p is string => Boolean(p)))].sort();
        for (const parentUuid of parentsToBump) {
          if (parentUuid === nextParentId && adoptedParentWasNewOrRestored) continue;
          const bumped = await tx.$queryRaw<{ id: string }[]>`
            update public.marketing_schedule_items
            set
              version = version + 1,
              updated_at = now()
            where id = ${parentUuid}::uuid
              and property_id = ${propertyId}::uuid
              and is_archived = false
            returning id::text as id
          `;
          if (parentUuid === nextParentId && bumped.length === 0) {
            throw new ScheduleValidationError("Induk jadwal yang dipilih tidak ditemukan.");
          }
        }
      }

      const hasVhpTargetsUpdate = input.vhpTargets !== undefined;
      const vhpTargetsPayload = hasVhpTargetsUpdate ? JSON.stringify(input.vhpTargets) : "[]";

      const updatedRows = await tx.$queryRaw<RawScheduleRow[]>`
        update public.marketing_schedule_items
        set
          parent_id = ${nextParentId}::uuid,
          depends_on_id = ${nextDependsOnId}::uuid,
          outlet_key = ${nextOutletKey},
          item_kind = ${nextItemKind},
          campaign_category = ${nextCampaignCategory},
          vhp_targets = case when ${hasVhpTargetsUpdate} then ${vhpTargetsPayload}::jsonb else vhp_targets end,
          title = ${nextTitle},
          description = ${nextDescription},
          start_date = ${nextStartDate}::date,
          end_date = ${nextEndDate}::date,
          status = ${nextStatus},
          progress_pct = ${nextProgressPct},
          pic_name = ${nextPicName},
          channel = ${nextChannel},
          source_url = ${nextSourceUrl},
          sort_order = ${nextSortOrder},
          user_edited = true,
          version = version + 1,
          updated_by = ${actor},
          updated_at = now()
        where id = ${id}::uuid
          and property_id = ${propertyId}::uuid
          and is_archived = false
          and version = ${input.version}
        returning
          id::text as id,
          property_id::text as property_id,
          parent_id::text as parent_id,
          depends_on_id::text as depends_on_id,
          outlet_key,
          item_kind,
          campaign_category,
          vhp_targets,
          title,
          description,
          to_char(start_date, 'YYYY-MM-DD') as start_date,
          to_char(end_date, 'YYYY-MM-DD') as end_date,
          status,
          progress_pct,
          pic_name,
          channel,
          source_type,
          source_platform,
          source_ref,
          source_url,
          user_edited,
          sort_order,
          version,
          created_by,
          updated_by,
          created_at,
          updated_at
      `;

      if (updatedRows.length === 0) {
        throw new ScheduleConflictError();
      }
      return mapRowToItem(updatedRows[0]);
    });
  } catch (error) {
    rethrowMappedPgError(error);
  }
}

export async function deleteScheduleItem(
  propertyId: string,
  id: string,
  version: number,
  actorUsername = "",
  client: ScheduleDbClient = db,
): Promise<{ deletedId: string; archived: boolean }> {
  if (!Number.isInteger(version) || version < 1) {
    throw new ScheduleValidationError("Versi OCC wajib berupa bilangan bulat >= 1.");
  }
  const actor = actorUsername.trim().slice(0, 120);

  try {
    return await runInTx(client, async (tx) => {
      await acquireScheduleTreeLock(tx, propertyId);

      const existingRows = await tx.$queryRaw<
        { id: string; parent_id: string | null; version: number; source_type: string; source_ref: string | null }[]
      >`
        select id::text as id, parent_id::text as parent_id, version, source_type, source_ref
        from public.marketing_schedule_items
        where id = ${id}::uuid
          and property_id = ${propertyId}::uuid
          and is_archived = false
        for update
      `;

      const existing = existingRows[0];
      if (!existing) {
        throw new ScheduleNotFoundError();
      }
      if (Number(existing.version) !== version) {
        throw new ScheduleConflictError();
      }

      const subtreeRows = await tx.$queryRaw<
        { id: string; source_type: string; source_ref: string | null }[]
      >`
        with recursive subtree(id, source_type, source_ref) as (
          select id, source_type, source_ref
          from public.marketing_schedule_items
          where id = ${id}::uuid
            and property_id = ${propertyId}::uuid
            and is_archived = false
          union all
          select m.id, m.source_type, m.source_ref
          from public.marketing_schedule_items m
          join subtree s on m.parent_id = s.id
          where m.property_id = ${propertyId}::uuid
            and m.is_archived = false
        ) cycle id set is_cycle using path
        select id::text as id, source_type, source_ref
        from subtree
        where not is_cycle
      `;

      const subtreeIds = subtreeRows.map((r) => r.id);
      const isSocialRow = (r: { source_type: string; source_ref: string | null }) =>
        r.source_type === "social_sync" || r.source_ref !== null;
      const rootIsSocial = isSocialRow(existing);
      const socialDescendantIds = subtreeRows.filter((r) => r.id !== id && isSocialRow(r)).map((r) => r.id);

      const bumpActiveParent = async () => {
        if (!existing.parent_id) return;
        await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items
          set
            version = version + 1,
            updated_at = now()
          where id = ${existing.parent_id}::uuid
            and property_id = ${propertyId}::uuid
            and is_archived = false
          returning id::text as id
        `;
      };

      const clearExternalDependents = async () => {
        await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items
          set
            depends_on_id = null,
            version = version + 1,
            updated_by = ${actor},
            updated_at = now()
          where property_id = ${propertyId}::uuid
            and is_archived = false
            and depends_on_id = any(${subtreeIds}::uuid[])
            and not (id = any(${subtreeIds}::uuid[]))
          returning id::text as id
        `;
      };

      if (rootIsSocial) {
        const archivedRows = await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items
          set
            is_archived = true,
            parent_id = case when id = ${id}::uuid then null else parent_id end,
            depends_on_id = null,
            version = version + 1,
            updated_by = ${actor},
            updated_at = now()
          where property_id = ${propertyId}::uuid
            and is_archived = false
            and id = any(${subtreeIds}::uuid[])
          returning id::text as id
        `;

        if (!archivedRows.some((r) => r.id === id)) {
          throw new ScheduleConflictError();
        }
        await clearExternalDependents();
        await bumpActiveParent();
        return { deletedId: id, archived: true };
      }

      if (socialDescendantIds.length > 0) {
        await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items
          set
            is_archived = true,
            parent_id = null,
            depends_on_id = null,
            version = version + 1,
            updated_by = ${actor},
            updated_at = now()
          where property_id = ${propertyId}::uuid
            and is_archived = false
            and id = any(${socialDescendantIds}::uuid[])
          returning id::text as id
        `;

        await clearExternalDependents();

        const manualSubtreeIds = subtreeRows.filter((r) => !isSocialRow(r)).map((r) => r.id);
        await tx.$queryRaw<{ id: string }[]>`
          update public.marketing_schedule_items
          set parent_id = null
          where property_id = ${propertyId}::uuid
            and is_archived = true
            and parent_id = any(${manualSubtreeIds}::uuid[])
          returning id::text as id
        `;

        const deletedRootRows = await tx.$queryRaw<{ id: string }[]>`
          delete from public.marketing_schedule_items
          where id = ${id}::uuid
            and property_id = ${propertyId}::uuid
            and is_archived = false
            and version = ${version}
          returning id::text as id
        `;
        if (deletedRootRows.length === 0) {
          throw new ScheduleConflictError();
        }

        const remainingManualIds = manualSubtreeIds.filter((mid) => mid !== id);
        if (remainingManualIds.length > 0) {
          await tx.$queryRaw<{ id: string }[]>`
            delete from public.marketing_schedule_items
            where property_id = ${propertyId}::uuid
              and is_archived = false
              and id = any(${remainingManualIds}::uuid[])
            returning id::text as id
          `;
        }

        await bumpActiveParent();
        return { deletedId: deletedRootRows[0].id, archived: false };
      }

      await tx.$queryRaw<{ id: string }[]>`
        update public.marketing_schedule_items
        set parent_id = null
        where property_id = ${propertyId}::uuid
          and is_archived = true
          and parent_id = any(${subtreeIds}::uuid[])
        returning id::text as id
      `;

      const deletedRows = await tx.$queryRaw<{ id: string }[]>`
        delete from public.marketing_schedule_items
        where id = ${id}::uuid
          and property_id = ${propertyId}::uuid
          and is_archived = false
          and version = ${version}
        returning id::text as id
      `;

      if (deletedRows.length === 0) {
        throw new ScheduleConflictError();
      }
      await bumpActiveParent();
      return { deletedId: deletedRows[0].id, archived: false };
    });
  } catch (error) {
    rethrowMappedPgError(error);
  }
}
